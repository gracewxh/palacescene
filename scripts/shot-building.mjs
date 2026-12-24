/**
 * 古建渲染 / 面板截图 diff 脚本（Playwright + 本机 Edge，无额外图像依赖）
 * ---------------------------------------------------------------------------
 * 用法：
 *   node scripts/shot-building.mjs                 # 渲染截图对比 + 面板并排图
 *   node scripts/shot-building.mjs --render        # 仅古建 3D 渲染截图 / diff
 *   node scripts/shot-building.mjs --panels        # 仅 4 个 Inspector 面板并排截图
 *   node scripts/shot-building.mjs --update-baseline
 *   node scripts/shot-building.mjs --threshold=0.002 --out-dir=screenshots
 *
 * 行为：
 *   1. 用 Vite JS API 起一个临时开发服务器（可用 BUILDING_SHOT_URL 指向已有服务）；
 *   2. Edge 无头 + SwiftShader WebGL 打开编辑器，走真实 UI 流程：
 *      · 渲染：Build → 古建 → 点画布放置，等叠加层注册根后对画布区域截图；
 *      · 面板：建墙并依次选中墙 / 开窗 / 放门 / 放古建，截 Inspector 面板；
 *   3. 与基线 screenshots/baseline/building-render.png 逐像素对比（在浏览器 2D canvas
 *      里解码 PNG 求差异），输出差异比例与红色高亮 diff 图；超过阈值退出码 1。
 *
 * 说明：截图只截编辑器画布区域（不含时钟 / 保存状态等会变化的 UI），连续两次截图
 * 稳定后才采信，避免 WebGL 还在补帧导致误报。
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import * as THREE from 'three';
import { createServer } from 'vite';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const hasFlag = (name) => args.includes(`--${name}`);
const argValue = (name, fallback) => {
  const hit = args.find((item) => item.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
};

const wantRender = hasFlag('render') || (!hasFlag('render') && !hasFlag('panels'));
const wantPanels = hasFlag('panels') || (!hasFlag('render') && !hasFlag('panels'));
const updateBaseline = hasFlag('update-baseline');
const threshold = Number(argValue('threshold', '0.005'));
const outDir = path.resolve(ROOT, argValue('out-dir', 'screenshots'));
const baselinePath = path.join(outDir, 'baseline', 'building-render.png');
const currentDir = path.join(outDir, 'current');
const panelsDir = path.join(outDir, 'panels');

const EDGE_ARGS = [
  '--use-angle=swiftshader',
  '--enable-unsafe-swiftshader',
  '--ignore-gpu-blocklist',
];
const VIEWPORT = { width: 1400, height: 1000 };

/** 与 SceneManager 初始相机一致，用于把世界坐标投影为屏幕像素（同 e2e/editor.spec.ts） */
const CAMERA_FOV = 55;
const CAMERA_NEAR = 0.1;
const CAMERA_FAR = 600;
const CAMERA_START = new THREE.Vector3(11, 9.5, 14);
const ORBIT_TARGET = new THREE.Vector3(0, 1, 0);

function screenPoint(box, x, y, z) {
  const camera = new THREE.PerspectiveCamera(
    CAMERA_FOV,
    box.width / box.height,
    CAMERA_NEAR,
    CAMERA_FAR,
  );
  camera.position.copy(CAMERA_START);
  camera.lookAt(ORBIT_TARGET);
  camera.updateMatrixWorld();
  camera.updateProjectionMatrix();
  const ndc = new THREE.Vector3(x, y, z).project(camera);
  return {
    x: box.x + ((ndc.x + 1) / 2) * box.width,
    y: box.y + ((1 - ndc.y) / 2) * box.height,
  };
}

function log(...parts) {
  console.log('[shot-building]', ...parts);
}

async function launch() {
  const noExternal = !process.env.BUILDING_SHOT_URL;
  let server = null;
  let url = process.env.BUILDING_SHOT_URL;
  if (noExternal) {
    server = await createServer({
      root: ROOT,
      logLevel: 'error',
      server: { host: '127.0.0.1', port: 5199, strictPort: false },
    });
    await server.listen();
    const resolved = server.resolvedUrls?.local?.[0];
    if (!resolved) throw new Error('Vite 开发服务器未返回地址');
    url = resolved;
  }
  const browser = await chromium.launch({ channel: 'msedge', headless: true, args: EDGE_ARGS });
  return { server, browser, url };
}

async function openEditor(browser, url) {
  const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
  });
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  const canvas = page.locator('canvas').first();
  await canvas.waitFor({ state: 'visible', timeout: 30_000 });
  // 首次启动会自动保存：稍等自动保存落盘，避免后续截图时状态提示仍在变化
  await page.waitForFunction(
    () => document.querySelector('[data-save-state]')?.textContent?.includes('已保存') ?? false,
    undefined,
    { timeout: 30_000 },
  );
  await page.waitForTimeout(400);
  return { context, page, canvas, errors };
}

async function ensureBuildPanel(page) {
  const panel = page.locator('[data-category-panel="build"]');
  if ((await panel.count()) === 0) {
    await page.locator('button[data-category="build"]').click();
  }
  await panel.waitFor({ state: 'visible' });
}

async function pickBuildTool(page, tool) {
  await ensureBuildPanel(page);
  await page.locator(`[data-category-panel="build"] [data-tool="${tool}"]`).click();
}

async function canvasBox(canvas) {
  const box = await canvas.boundingBox();
  if (!box || box.width === 0 || box.height === 0) throw new Error('画布尚未完成布局');
  return box;
}

/** 连续两次截图逐字节一致才采信（WebGL / 自动保存 / 光标收起后可能仍在补帧） */
async function stableScreenshot(page, clip) {
  let prev = null;
  for (let attempt = 0; attempt < 15; attempt += 1) {
    await page.waitForTimeout(250);
    const buf = await page.screenshot(clip ? { clip } : undefined);
    if (prev !== null && buf.equals(prev)) return buf;
    prev = buf;
  }
  return prev;
}

/* =========================================================
   模式 1：古建 3D 渲染截图 + 像素 diff
   ========================================================= */

async function captureRender(browser, url) {
  const { context, page, canvas, errors } = await openEditor(browser, url);
  try {
    await pickBuildTool(page, 'building');
    const box = await canvasBox(canvas);
    await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.55);
    await page.waitForFunction(() => (window.__buildingStage?.roots.size ?? 0) > 0, undefined, {
      timeout: 20_000,
    });
    // 等待叠加层场景 / 渲染器就绪且至少有一帧古建网格
    await page.waitForFunction(
      () => {
        const stage = window.__buildingStage;
        if (!stage?.scene || !stage.renderer) return false;
        let meshes = 0;
        stage.scene.traverse((obj) => {
          if (obj.isMesh) meshes += 1;
        });
        return meshes > 0;
      },
      undefined,
      { timeout: 20_000 },
    );
    // 光标移出画布区域，避免悬停提示进入截图
    await page.mouse.move(4, 4);
    await page.waitForTimeout(600);
    const clip = await canvasBox(canvas);
    const shot = await stableScreenshot(page, {
      x: Math.round(clip.x),
      y: Math.round(clip.y),
      width: Math.round(clip.width),
      height: Math.round(clip.height),
    });
    if (errors.length > 0) throw new Error(`页面运行时报错：\n${errors.join('\n')}`);
    return shot;
  } finally {
    await context.close();
  }
}

/** 在浏览器里解码两张 PNG 并求像素差异；返回差异比例与高亮 diff 图 base64 */
async function pixelDiff(page, baselineBuf, currentBuf) {
  const a = `data:image/png;base64,${baselineBuf.toString('base64')}`;
  const b = `data:image/png;base64,${currentBuf.toString('base64')}`;
  return page.evaluate(
    async ({ aSrc, bSrc, tolerance }) => {
      const load = (src) =>
        new Promise((resolve, reject) => {
          const img = new Image();
          img.onload = () => resolve(img);
          img.onerror = () => reject(new Error('PNG 解码失败'));
          img.src = src;
        });
      const [imgA, imgB] = await Promise.all([load(aSrc), load(bSrc)]);
      const width = Math.max(imgA.naturalWidth, imgB.naturalWidth);
      const height = Math.max(imgA.naturalHeight, imgB.naturalHeight);
      const draw = (img) => {
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0);
        return ctx.getImageData(0, 0, width, height).data;
      };
      const dataA = draw(imgA);
      const dataB = draw(imgB);
      const out = document.createElement('canvas');
      out.width = width;
      out.height = height;
      const outCtx = out.getContext('2d');
      const outImage = outCtx.createImageData(width, height);
      const total = width * height;
      let changed = 0;
      let sumAbs = 0;
      for (let i = 0; i < total; i += 1) {
        const p = i * 4;
        const dr = Math.abs(dataA[p] - dataB[p]);
        const dg = Math.abs(dataA[p + 1] - dataB[p + 1]);
        const db = Math.abs(dataA[p + 2] - dataB[p + 2]);
        const maxDelta = Math.max(dr, dg, db);
        sumAbs += dr + dg + db;
        const pixelChanged = maxDelta > tolerance;
        if (pixelChanged) changed += 1;
        if (pixelChanged) {
          // 差异像素标红，其余压暗成灰度底图
          outImage.data[p] = 255;
          outImage.data[p + 1] = 32;
          outImage.data[p + 2] = 32;
          outImage.data[p + 3] = 255;
        } else {
          const gray = Math.round(
            (dataB[p] * 0.299 + dataB[p + 1] * 0.587 + dataB[p + 2] * 0.114) * 0.35,
          );
          outImage.data[p] = gray;
          outImage.data[p + 1] = gray;
          outImage.data[p + 2] = gray;
          outImage.data[p + 3] = 255;
        }
      }
      outCtx.putImageData(outImage, 0, 0);
      return {
        width,
        height,
        total,
        changed,
        ratio: changed / total,
        meanAbsDelta: sumAbs / (total * 3),
        diffBase64: out.toDataURL('image/png').split(',')[1],
      };
    },
    { aSrc: a, bSrc: b, tolerance: 16 },
  );
}

async function runRender(browser, url) {
  await mkdir(currentDir, { recursive: true });
  const shot = await captureRender(browser, url);
  const currentPath = path.join(currentDir, 'building-render.png');
  await writeFile(currentPath, shot);
  log(`渲染截图：${path.relative(ROOT, currentPath)} (${shot.length} bytes)`);

  let baseline = null;
  try {
    baseline = await readFile(baselinePath);
  } catch {
    baseline = null;
  }
  if (baseline === null || updateBaseline) {
    await mkdir(path.dirname(baselinePath), { recursive: true });
    await writeFile(baselinePath, shot);
    log(`基线已写入：${path.relative(ROOT, baselinePath)}`);
    return true;
  }

  // 仅用于解码 / 合成 PNG，不需要加载编辑器，直接开空白页
  const context = await browser.newContext({ viewport: VIEWPORT });
  const page = await context.newPage();
  await page.setContent('<!doctype html><html><body></body></html>');
  try {
    const diff = await pixelDiff(page, baseline, shot);
    const diffPath = path.join(currentDir, 'building-render.diff.png');
    await writeFile(diffPath, Buffer.from(diff.diffBase64, 'base64'));
    log(
      `像素对比：${diff.changed}/${diff.total} (${(diff.ratio * 100).toFixed(3)}%) 改变，` +
        `平均通道差 ${diff.meanAbsDelta.toFixed(3)}，阈值 ${(threshold * 100).toFixed(3)}%`,
    );
    log(`差异图：${path.relative(ROOT, diffPath)}`);
    if (diff.ratio > threshold) {
      log('结果：超过阈值（可检查差异图或 --update-baseline 更新基线）');
      return false;
    }
    log('结果：通过');
    return true;
  } finally {
    await context.close();
  }
}

/* =========================================================
   模式 2：BuildingEditor 与 Window / Door / Wall 面板并排截图
   ========================================================= */

async function snapPanel(page, name) {
  const panel = page.locator('[data-panel="inspector"]');
  await panel.waitFor({ state: 'visible' });
  await page.waitForTimeout(250);
  const file = path.join(panelsDir, `panel-${name}.png`);
  await panel.screenshot({ path: file });
  log(`面板截图：${path.relative(ROOT, file)}`);
  return { name, file };
}

/** 把多张面板截图横向拼成一张对比图（带名称标签），在浏览器 canvas 里完成 */
async function composeSideBySide(page, shots, outFile) {
  const inputs = [];
  for (const shot of shots) {
    const buf = await readFile(shot.file);
    inputs.push({ name: shot.name, src: `data:image/png;base64,${buf.toString('base64')}` });
  }
  const base64 = await page.evaluate(async (items) => {
    const load = (src) =>
      new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('PNG 解码失败'));
        img.src = src;
      });
    const imgs = await Promise.all(items.map((item) => load(item.src)));
    const pad = 16;
    const labelH = 28;
    const width = imgs.reduce((sum, img) => sum + img.naturalWidth, 0) + pad * (imgs.length + 1);
    const height = Math.max(...imgs.map((img) => img.naturalHeight)) + labelH + pad * 2;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#151515';
    ctx.fillRect(0, 0, width, height);
    ctx.font = '14px sans-serif';
    ctx.textBaseline = 'middle';
    let x = pad;
    imgs.forEach((img, index) => {
      ctx.fillStyle = '#d6d6d6';
      ctx.fillText(items[index].name, x, pad + labelH / 2);
      ctx.drawImage(img, x, pad + labelH);
      x += img.naturalWidth + pad;
    });
    return canvas.toDataURL('image/png').split(',')[1];
  }, inputs);
  await writeFile(outFile, Buffer.from(base64, 'base64'));
  log(`并排对比图：${path.relative(ROOT, outFile)}`);
}

async function runPanels(browser, url) {
  await mkdir(panelsDir, { recursive: true });
  const { context, page, canvas, errors } = await openEditor(browser, url);
  try {
    // 1. 建矩形房间：(-3,3) → (3,-1)
    await pickBuildTool(page, 'wall');
    const box = await canvasBox(canvas);
    await page.locator('[data-panel="wall"] button[data-mode="rectangle"]').click();
    for (const [x, z] of [
      [-3, 3],
      [3, -1],
    ]) {
      const p = screenPoint(box, x, 0, z);
      await page.mouse.click(p.x, p.y);
    }
    await page.waitForTimeout(300);

    // 2. 选中正面墙 → WallEditor
    await page.locator('[data-tool="select"]').first().click();
    const wallHit = screenPoint(box, 0, 1.2, 3.02);
    await page.mouse.click(wallHit.x, wallHit.y);
    await page.locator('[data-editor="wall"]').waitFor({ state: 'visible', timeout: 10_000 });
    const shots = [await snapPanel(page, 'wall')];

    // 3. 开窗 → WindowEditor
    await pickBuildTool(page, 'window');
    const winHit = screenPoint(box, 0, 1.35, 3.06);
    await page.mouse.click(winHit.x, winHit.y);
    await page.locator('[data-editor="window"]').waitFor({ state: 'visible', timeout: 10_000 });
    shots.push(await snapPanel(page, 'window'));

    // 4. 放门（避开窗洞）→ DoorEditor
    await pickBuildTool(page, 'door');
    const doorHit = screenPoint(box, 1.9, 1.15, 3.06);
    await page.mouse.click(doorHit.x, doorHit.y);
    await page.locator('[data-editor="door"]').waitFor({ state: 'visible', timeout: 10_000 });
    shots.push(await snapPanel(page, 'door'));

    // 5. 放古建 → BuildingEditor（Inspector 原生风格对比）
    await pickBuildTool(page, 'building');
    await page.mouse.click(box.x + box.width * 0.68, box.y + box.height * 0.72);
    await page.locator('[data-editor="building"]').waitFor({ state: 'visible', timeout: 10_000 });
    await page.waitForFunction(() => (window.__buildingStage?.roots.size ?? 0) > 0, undefined, {
      timeout: 20_000,
    });
    shots.push(await snapPanel(page, 'building'));
    if (errors.length > 0) throw new Error(`页面运行时报错：\n${errors.join('\n')}`);

    // 按「建筑 / 窗 / 门 / 墙」并排对比（Building 放最前）
    const ordered = [
      shots.find((item) => item.name === 'building'),
      shots.find((item) => item.name === 'window'),
      shots.find((item) => item.name === 'door'),
      shots.find((item) => item.name === 'wall'),
    ].filter(Boolean);
    await composeSideBySide(page, ordered, path.join(panelsDir, 'panels-side-by-side.png'));
    return true;
  } finally {
    await context.close();
  }
}

/* =========================================================
   入口
   ========================================================= */

const { server, browser, url } = await launch();
let ok = true;
try {
  log(`编辑器地址：${url}`);
  if (wantRender) {
    ok = (await runRender(browser, url)) && ok;
  }
  if (wantPanels) {
    await runPanels(browser, url);
    log('面板并排截图：完成');
  }
} catch (error) {
  ok = false;
  console.error('[shot-building] 失败：', error);
} finally {
  await browser.close();
  if (server) await server.close();
}
process.exit(ok ? 0 : 1);
