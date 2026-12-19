/**
 * ACA 精确装修几何的浏览器视觉校验
 * ---------------------------------------------------------------------------
 * 真实 UI 流程：放置古建 → 激活「古建装修」工具 → 点额枋逐类添加装修 →
 * 统计场景里生成的精确几何节点（门钉 / 抹头 / 望柱 / 走马板等）并截图。
 * 用法：node scripts/check-decor-aca.mjs
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import * as THREE from 'three';
import { createServer } from 'vite';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EDGE_ARGS = [
  '--use-angle=swiftshader',
  '--enable-unsafe-swiftshader',
  '--ignore-gpu-blocklist',
];
const VIEWPORT = { width: 1400, height: 1000 };
const CAMERA_FOV = 55;
const CAMERA_START = new THREE.Vector3(11, 9.5, 14);
const ORBIT_TARGET = new THREE.Vector3(0, 1, 0);

function screenPoint(box, x, y, z) {
  const camera = new THREE.PerspectiveCamera(CAMERA_FOV, box.width / box.height, 0.1, 600);
  camera.position.copy(CAMERA_START);
  camera.lookAt(ORBIT_TARGET);
  camera.updateMatrixWorld();
  camera.updateProjectionMatrix();
  const ndc = new THREE.Vector3(x, y, z).project(camera);
  return { x: box.x + ((ndc.x + 1) / 2) * box.width, y: box.y + ((1 - ndc.y) / 2) * box.height };
}

const server = await createServer({
  root: ROOT,
  logLevel: 'error',
  server: { host: '127.0.0.1', port: 5199, strictPort: false },
});
await server.listen();
const url = server.resolvedUrls?.local?.[0];
const browser = await chromium.launch({ channel: 'msedge', headless: true, args: EDGE_ARGS });
const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1 });
const page = await context.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(`console.error: ${m.text()}`);
});

try {
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  const canvas = page.locator('canvas').first();
  await canvas.waitFor({ state: 'visible', timeout: 30_000 });
  await page.waitForFunction(
    () => document.querySelector('[data-save-state]')?.textContent?.includes('已保存') ?? false,
    undefined,
    { timeout: 30_000 },
  );

  // 1. 放置古建
  await page.locator('button[data-category="build"]').click();
  await page.locator('[data-category-panel="build"] [data-tool="building"]').click();
  const box = await canvas.boundingBox();
  await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.55);
  await page.waitForFunction(() => (window.__buildingStage?.roots.size ?? 0) > 0, undefined, {
    timeout: 20_000,
  });

  // 2. 找一根朝向相机的额枋，投影到屏幕
  const fang = await page.evaluate(() => {
    const root = window.__buildingStage.roots.values().next().value;
    let best = null;
    let bestScore = -1;
    root.updateWorldMatrix(true, true);
    root.traverse((o) => {
      if (typeof o.name === 'string' && o.name.startsWith('fang.efang.')) {
        const e = o.matrixWorld.elements;
        const wx = e[12],
          wy = e[13],
          wz = e[14];
        // 相机在 (11,9.5,14)：优先世界 x/z 都大（右前方）且为沿 X 的开间
        const id = o.name.slice('fang.efang.'.length);
        const [a, c] = id.split('#');
        const alongX = a.split('/')[1] === c.split('/')[1];
        const score = wx + wz + (alongX ? 3 : 0) - Math.abs(wy - 4) * 0.1;
        if (score > bestScore) {
          bestScore = score;
          best = { name: o.name, x: wx, y: wy, z: wz };
        }
      }
    });
    return best;
  });
  if (!fang) throw new Error('未找到额枋网格');
  console.log('[check-decor-aca] 目标额枋', fang);

  // 3. 激活装修工具，逐类添加（每次换类型后点同一额枋）
  const TYPES = [
    'maindoor',
    'barwindow',
    'geshan',
    'window',
    'wall',
    'flipwindow',
    'railing',
    'bench',
  ];
  await page.locator('[data-category-panel="build"] [data-tool="building_decor"]').click();
  const pt = screenPoint(box, fang.x, fang.y, fang.z);
  for (const type of TYPES) {
    // 选类型下拉：装修面板的 select
    await page.locator('[data-building-group="decor"] select').first().selectOption(type);
    await page.mouse.click(pt.x, pt.y);
    await page.waitForTimeout(150);
  }
  await page.mouse.move(4, 4);
  await page.waitForTimeout(600);

  // 4. 统计场景里生成的精确几何节点
  const stats = await page.evaluate(() => {
    const root = window.__buildingStage.roots.values().next().value;
    const counts = { total: 0, nail: 0, motou: 0, pillar: 0, headboard: 0, shanxin: 0, names: [] };
    root.traverse((o) => {
      if (o.isMesh) counts.total += 1;
      const n = typeof o.name === 'string' ? o.name : '';
      if (n.includes('门钉')) counts.nail += 1;
      if (n.includes('抹头')) counts.motou += 1;
      if (n.includes('望柱')) counts.pillar += 1;
      if (n === '走马板') counts.headboard += 1;
      if (n.includes('棂心')) counts.shanxin += 1;
      if (n.startsWith('decor.')) counts.names.push(n);
    });
    return counts;
  });
  console.log('[check-decor-aca] 场景统计', JSON.stringify(stats, null, 2));

  // 装修组的世界包围盒：确认落在柱间正确高度（柱高约 3.9m，台明之上）
  const bbox = await page.evaluate(() => {
    const root = window.__buildingStage.roots.values().next().value;
    const decor = root.getObjectByName('decorations');
    if (!decor) return null;
    decor.updateWorldMatrix(true, true);
    let minX = Infinity,
      maxX = -Infinity,
      minY = Infinity,
      maxY = -Infinity,
      minZ = Infinity,
      maxZ = -Infinity;
    let worst = null;
    decor.traverse((o) => {
      if (!o.isMesh || !o.geometry) return;
      o.geometry.computeBoundingBox();
      const bb = o.geometry.boundingBox;
      if (!bb) return;
      const e = o.matrixWorld.elements;
      for (const cx of [bb.min.x, bb.max.x])
        for (const cy of [bb.min.y, bb.max.y])
          for (const cz of [bb.min.z, bb.max.z]) {
            const wx = e[0] * cx + e[4] * cy + e[8] * cz + e[12];
            const wy = e[1] * cx + e[5] * cy + e[9] * cz + e[13];
            const wz = e[2] * cx + e[6] * cy + e[10] * cz + e[14];
            if (wx < minX) {
              minX = wx;
              worst = { name: o.name, x: wx, y: wy, z: wz, scale: e[0].toFixed(3) };
            }
            maxX = Math.max(maxX, wx);
            minY = Math.min(minY, wy);
            maxY = Math.max(maxY, wy);
            minZ = Math.min(minZ, wz);
            maxZ = Math.max(maxZ, wz);
          }
    });
    return { minX, maxX, minY, maxY, minZ, maxZ, worst };
  });
  console.log('[check-decor-aca] 装修世界包围盒', JSON.stringify(bbox));

  const clip = await canvas.boundingBox();
  await page.screenshot({
    path: path.join(ROOT, 'screenshots', 'current', 'decor-aca.png'),
    clip: {
      x: Math.round(clip.x),
      y: Math.round(clip.y),
      width: Math.round(clip.width),
      height: Math.round(clip.height),
    },
  });
  console.log('[check-decor-aca] 截图已保存 screenshots/current/decor-aca.png');
  if (errors.length > 0) console.log('[check-decor-aca] 页面错误', errors.join('\n'));
  if (stats.total === 0) throw new Error('场景未生成任何网格');
} finally {
  await context.close();
  await browser.close();
  await server.close();
}
