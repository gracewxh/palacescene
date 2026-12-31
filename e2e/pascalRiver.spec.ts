/**
 * 冰川河谷雕刻河流 E2E 验收（真实 WebGL 浏览器）：
 * Nature → 河流 → 自动切到地形雕刻 → 雕出河道 → 完成河流 → 真实地形驱动卵石与河水 →
 * 光照跟随原场景环境 → 选中与删除 → 无山体、无 WebGL 错误。
 */
import { test, expect, type Locator } from '@playwright/test';
import * as THREE from 'three';

const CAMERA_FOV = 55;
const CAMERA_START = new THREE.Vector3(11, 9.5, 14);
const ORBIT_TARGET = new THREE.Vector3(0, 1, 0);

async function screenPoint(
  canvas: Locator,
  x: number,
  y: number,
  z: number,
): Promise<{ x: number; y: number }> {
  const box = await canvas.boundingBox();
  if (!box || box.width === 0 || box.height === 0) throw new Error('canvas 尚未完成布局');
  const camera = new THREE.PerspectiveCamera(CAMERA_FOV, box.width / box.height, 0.1, 8000);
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

test('河流菜单 → 地形雕刻 → 完成河流 → 真实地形高度场驱动卵石与河水 → 环境跟随 → 选中删除', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
  });

  await page.goto('/');
  const canvas = page.locator('canvas').first();
  await expect(canvas).toBeVisible();

  // 点击菜单里的河流：自动调用地形雕刻工具（下压模式）
  await page.locator('[data-category="nature"]').click();
  await page.locator('[data-category-panel="nature"] [data-tool="river"]').click();
  await expect(page.locator('[data-editor="river-sculpt"]')).toBeVisible();
  await expect.poll(async () => page.evaluate(async () => {
    const modPath = performance.getEntriesByType('resource')
      .map((e) => e.name)
      .find((n) => n.includes('useEditorStore.ts'));
    if (!modPath) throw new Error('未找到 useEditorStore 模块资源');
    const { useEditorStore } = await import(/* @vite-ignore */ modPath);
    const ed = useEditorStore.getState();
    return { tool: ed.tool, terrainMode: ed.toolOptions.terrainMode };
  })).toEqual({ tool: 'terrain', terrainMode: 'lower' });

  // 在指定位置用下压笔刷来回雕刻出河道
  // 避开左侧「地形模式」浮层与右侧检查器，在可见画布中央雕刻
  const a = await screenPoint(canvas, -10, 0, -10);
  const b = await screenPoint(canvas, 6, 0, -10);
  for (let pass = 0; pass < 4; pass += 1) {
    const from = pass % 2 === 0 ? a : b;
    const to = pass % 2 === 0 ? b : a;
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 18 });
    await page.mouse.up();
  }
  await expect(page.locator('[data-testid="river-auto-level"]')).not.toHaveText('待雕刻');

  // 完成河流：按雕刻地形生成卵石与河水，不使用程序随机数高度场
  await page.getByRole('button', { name: '完成河流' }).click();
  const inspector = page.locator('[data-editor="pascal-river"]');
  await expect(inspector).toBeVisible();
  await expect(inspector.getByText('冰川河谷 · 雕刻河流')).toBeVisible();
  await expect(inspector.getByText('光照与昼夜跟随原场景环境')).toBeVisible();

  // 继续雕刻河床：继承上一次掩码与自动水位，不新建第二条河流
  const before = await page.evaluate(async () => {
    const storePath = performance.getEntriesByType('resource')
      .map((e) => e.name)
      .find((n) => n.includes('waterStore.ts'));
    if (!storePath) throw new Error('未找到 waterStore 模块资源');
    const { useWaterStore } = await import(/* @vite-ignore */ storePath);
    const st = useWaterStore.getState();
    const r = st.rivers[0];
    const bin = r?.sculptMaskB64 ? atob(r.sculptMaskB64) : '';
    let cells = 0;
    for (let i = 0; i < bin.length; i += 1) if (bin.charCodeAt(i) > 2) cells += 1;
    const heights = st.terrainHeights;
    let sumH = 0;
    if (heights) for (let i = 0; i < heights.length; i += 1) sumH += heights[i]!;
    return {
      count: st.rivers.length,
      id: r?.id ?? '',
      level: r?.autoWaterLevel ?? 0,
      maskCells: cells,
      sumH,
    };
  });
  expect(before.count).toBe(1);
  await inspector.getByRole('button', { name: '继续雕刻河床' }).click();
  const sculptPanel = page.locator('[data-editor="river-sculpt"]');
  await expect(sculptPanel).toBeVisible();
  await expect(sculptPanel.getByText('冰川河谷 · 继续雕刻河床')).toBeVisible();
  await expect(page.locator('[data-testid="river-auto-level"]')).toHaveText(`${before.level.toFixed(2)} m`);
  for (let pass = 0; pass < 2; pass += 1) {
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move(b.x, b.y, { steps: 18 });
    await page.mouse.up();
  }
  await page.getByRole('button', { name: '完成河流' }).click();
  await expect(inspector).toBeVisible();
  const after = await page.evaluate(async () => {
    const storePath = performance.getEntriesByType('resource')
      .map((e) => e.name)
      .find((n) => n.includes('waterStore.ts'));
    if (!storePath) throw new Error('未找到 waterStore 模块资源');
    const { useWaterStore } = await import(/* @vite-ignore */ storePath);
    const st = useWaterStore.getState();
    const r = st.rivers[0];
    const bin = r?.sculptMaskB64 ? atob(r.sculptMaskB64) : '';
    let cells = 0;
    for (let i = 0; i < bin.length; i += 1) if (bin.charCodeAt(i) > 2) cells += 1;
    const heights = st.terrainHeights;
    let sumH = 0;
    if (heights) for (let i = 0; i < heights.length; i += 1) sumH += heights[i]!;
    return {
      count: st.rivers.length,
      id: r?.id ?? '',
      level: r?.autoWaterLevel ?? 0,
      maskCells: cells,
      sumH,
    };
  });
  expect(after.count).toBe(1);
  expect(after.id).toBe(before.id);
  expect(after.level).toBe(before.level);
  expect(after.maskCells).toBeGreaterThanOrEqual(before.maskCells);
  expect(after.sumH).toBeLessThan(before.sumH - 0.05);

  await expect.poll(async () => page.evaluate(async () => {
    const modPath = performance.getEntriesByType('resource')
      .map((e) => e.name)
      .find((n) => n.includes('SceneManager.ts'));
    if (!modPath) throw new Error('未找到 SceneManager 模块资源');
    const { SceneManager } = await import(/* @vite-ignore */ modPath);
    const sm = SceneManager.getInstance() as unknown as { scene: THREE.Scene; solarDir: THREE.Vector3 };
    let water: THREE.Mesh | null = null, bed: THREE.Mesh | null = null;
    let pebbles: THREE.Mesh | null = null, mountains = false;
    sm.scene.traverse((obj) => {
      if (obj.name === 'river-water-glacial') water = obj as THREE.Mesh;
      if (obj.name === 'river-bed-fine') bed = obj as THREE.Mesh;
      if (obj.name === 'river-pebbles-glacial') pebbles = obj as THREE.Mesh;
      const mesh = obj as unknown as { geometry?: { attributes?: Record<string, { count: number }> } };
      const p = mesh.geometry?.attributes?.['position'];
      if (p && p.count > 300000) mountains = true;
    });
    if (!water || !bed || !pebbles || mountains) return false;
    const peb = pebbles as THREE.Mesh;
    const pebGeo = peb.geometry as THREE.InstancedBufferGeometry;
    const pebMat = peb.material as THREE.ShaderMaterial;
    if ((pebGeo.instanceCount ?? 0) < 50
      || !pebMat.vertexShader.includes('attribute vec3 aOffset')
      || !pebMat.fragmentShader.includes('dN = normalize(N + 0.25')) return false;
    // 河岸沙滩亮度校准：避免原版湿带 + AO 在 PBR 亮绿草地旁塌成深黑
    const bedFrag = ((bed as THREE.Mesh).material as THREE.ShaderMaterial).fragmentShader;
    if (!bedFrag.includes('alb *= 1.0 - 0.40*wetM;')) return false;
    const u = ((water as THREE.Mesh).material as THREE.ShaderMaterial).uniforms;
    if (!u['uSculptMask'] || !u['uMapFine']) return false;
    const mask = u['uSculptMask']!.value as THREE.DataTexture;
    const data = mask.image.data as Uint8Array;
    let carved = 0;
    for (let i = 0; i < data.length; i += 4) if (data[i]! > 2) carved += 1;
    // 高度纹理必须来自雕刻后的真实地形，而非随机噪声合成
    const storePath = performance.getEntriesByType('resource')
      .map((e) => e.name)
      .find((n) => n.includes('waterStore.ts'));
    if (!storePath) throw new Error('未找到 waterStore 模块资源');
    const { useWaterStore } = await import(/* @vite-ignore */ storePath);
    const heights = useWaterStore.getState().terrainHeights;
    const ht = (u['uMapFine']!.value as THREE.DataTexture).image.data as Float32Array;
    const reg = (u['uRegFine']!.value as THREE.Vector3);
    const res = (u['uMapFine']!.value as THREE.DataTexture).image.width as number;
    const spacing = 200 / 128;
    let maxErr = 0;
    for (const [ix, iz] of [[64, 59], [64, 60], [64, 61], [70, 60]]) {
      const wx = -100 + ix * spacing, wz = -100 + iz * spacing;
      const uu = Math.min(1, Math.max(0, (wx - reg.x) / (2 * reg.z) + 0.5));
      const vv = Math.min(1, Math.max(0, (wz - reg.y) / (2 * reg.z) + 0.5));
      const ti = Math.min(res - 1, Math.floor(uu * res));
      const tj = Math.min(res - 1, Math.floor(vv * res));
      const texH = ht[(tj * res + ti) * 4]!;
      maxErr = Math.max(maxErr, Math.abs(texH - heights[iz * 129 + ix]!));
    }
    const sunDir = u['uSunDir']!.value as THREE.Vector3;
    const sky = u['uSkyZenith']!.value as THREE.Vector3;
    const bounce = u['uGroundBounce']!.value as THREE.Vector3;
    return carved > 100 && maxErr < 0.25 && sunDir.distanceTo(sm.solarDir) < 0.01
      && (u['uSunColor']!.value as THREE.Vector3).length() > 0
      && sky.z > sky.x * 1.5 && sky.z > 0.4 && bounce.x > 0.04;
  }), { timeout: 60000 }).toBe(true);

  // 水位微调应实时作用于水面高度
  const beforeLevel = await page.evaluate(async () => {
    const modPath = performance.getEntriesByType('resource')
      .map((e) => e.name)
      .find((n) => n.includes('SceneManager.ts'));
    if (!modPath) throw new Error('未找到 SceneManager 模块资源');
    const { SceneManager } = await import(/* @vite-ignore */ modPath);
    const sm = SceneManager.getInstance() as unknown as { scene: THREE.Scene };
    let y = 0;
    sm.scene.traverse((obj) => {
      if (obj.name === 'river-water-glacial') {
        y = ((obj as THREE.Mesh).material as THREE.ShaderMaterial).uniforms['uWaterY']!.value as number;
      }
    });
    return y;
  });
  await inspector.getByRole('slider', { name: '水位微调' }).evaluate((el) => {
    const input = el as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    setter?.call(input, '0.8');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await expect.poll(async () => page.evaluate(async () => {
    const modPath = performance.getEntriesByType('resource')
      .map((e) => e.name)
      .find((n) => n.includes('SceneManager.ts'));
    if (!modPath) throw new Error('未找到 SceneManager 模块资源');
    const { SceneManager } = await import(/* @vite-ignore */ modPath);
    const sm = SceneManager.getInstance() as unknown as { scene: THREE.Scene };
    let y = 0;
    sm.scene.traverse((obj) => {
      if (obj.name === 'river-water-glacial') {
        y = ((obj as THREE.Mesh).material as THREE.ShaderMaterial).uniforms['uWaterY']!.value as number;
      }
    });
    return y;
  })).toBeGreaterThan(beforeLevel + 0.5);

  // 水流方向参数应实时旋转波纹 / 焦散 / 泡沫的流向 uniform
  await inspector.getByRole('slider', { name: '水流方向(°)' }).evaluate((el) => {
    const input = el as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    setter?.call(input, '90');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await expect.poll(async () => page.evaluate(async () => {
    const modPath = performance.getEntriesByType('resource')
      .map((e) => e.name)
      .find((n) => n.includes('SceneManager.ts'));
    if (!modPath) throw new Error('未找到 SceneManager 模块资源');
    const { SceneManager } = await import(/* @vite-ignore */ modPath);
    const sm = SceneManager.getInstance() as unknown as { scene: THREE.Scene };
    let dir: THREE.Vector2 | null = null, hasFlow = false;
    sm.scene.traverse((obj) => {
      if (obj.name === 'river-water-glacial') {
        const u = (obj as THREE.Mesh).material as THREE.ShaderMaterial;
        dir = u.uniforms['uFlowDir']?.value as THREE.Vector2;
        hasFlow = u.fragmentShader.includes('uFlowDir') && u.fragmentShader.includes('flowShift');
      }
    });
    const flowDir = dir as THREE.Vector2 | null;
    return hasFlow && flowDir !== null && Math.abs(flowDir.x) < 0.01 && Math.abs(flowDir.y - 1) < 0.01;
  }), { timeout: 20000 }).toBe(true);

  // 水下向上看：相机潜入河面下，应出现斯涅尔窗 + 全内反射并触发场景水下状态
  const underwater = await page.evaluate(async () => {
    const modPath = performance.getEntriesByType('resource')
      .map((e) => e.name)
      .find((n) => n.includes('SceneManager.ts'));
    if (!modPath) throw new Error('未找到 SceneManager 模块资源');
    const storePath = performance.getEntriesByType('resource')
      .map((e) => e.name)
      .find((n) => n.includes('waterStore.ts'));
    if (!storePath) throw new Error('未找到 waterStore 模块资源');
    const { SceneManager } = await import(/* @vite-ignore */ modPath);
    const { useWaterStore, lakeUnderwaterAt } = await import(/* @vite-ignore */ storePath);
    const sm = SceneManager.getInstance() as unknown as {
      scene: THREE.Scene; camera: THREE.PerspectiveCamera; orbit: { enabled: boolean };
    };
    const st = useWaterStore.getState();
    const r = st.rivers[0];
    const surfaceY = (r?.autoWaterLevel ?? 0) + (r?.waterLevelOffset ?? 0);
    const heights = st.terrainHeights;
    const spacing = 200 / 128;
    // 找雕刻掩码内最低的河床格作为水下机位
    let best = { x: -2, z: -10, y: 0 };
    if (heights && r?.sculptMaskB64) {
      const bin = atob(r.sculptMaskB64);
      for (let iz = 0; iz <= 128; iz += 1) {
        for (let ix = 0; ix <= 128; ix += 1) {
          if (bin[iz * 129 + ix]?.charCodeAt(0) <= 2) continue;
          const y = heights[iz * 129 + ix]!;
          if (y < best.y) best = { x: -100 + ix * spacing, z: -100 + iz * spacing, y };
        }
      }
    }
    const eyeY = Math.max(best.y + 0.3, surfaceY - 0.35);
    sm.orbit.enabled = false;
    sm.camera.position.set(best.x, eyeY, best.z);
    sm.camera.lookAt(best.x + 6, surfaceY + 2.2, best.z - 2);
    sm.camera.updateMatrixWorld();
    return {
      x: best.x, eyeY, z: best.z, surfaceY, bedY: best.y,
      under: lakeUnderwaterAt(best.x, eyeY, best.z, useWaterStore.getState()),
    };
  });
  expect(underwater.under?.kind).toBe('river');
  expect(underwater.eyeY).toBeLessThan(underwater.surfaceY - 0.05);
  // 漫游走进河槽时眼高应自动压到水面以下，可抬头看到水下仰视效果
  const swimEyeY = await page.evaluate(async (info: { x: number; z: number; bedY: number }) => {
    const walkPath = performance.getEntriesByType('resource')
      .map((e) => e.name)
      .find((n) => n.includes('WalkController.ts'));
    if (!walkPath) throw new Error('未找到 WalkController 模块资源');
    const { walkEyeHeightAt } = await import(/* @vite-ignore */ walkPath);
    return info.bedY + (walkEyeHeightAt as (x: number, z: number, groundY: number, pools: object) => number)(
      info.x, info.z, info.bedY, {},
    );
  }, { x: underwater.x, z: underwater.z, bedY: underwater.bedY });
  expect(swimEyeY).toBeLessThan(underwater.surfaceY - 0.05);
  await expect.poll(async () => page.evaluate(async () => {
    const modPath = performance.getEntriesByType('resource')
      .map((e) => e.name)
      .find((n) => n.includes('SceneManager.ts'));
    if (!modPath) throw new Error('未找到 SceneManager 模块资源');
    const { SceneManager } = await import(/* @vite-ignore */ modPath);
    const sm = SceneManager.getInstance() as unknown as { scene: THREE.Scene };
    let mat: THREE.ShaderMaterial | null = null;
    sm.scene.traverse((obj) => {
      if (obj.name === 'river-water-glacial') mat = (obj as THREE.Mesh).material as THREE.ShaderMaterial;
    });
    const m = mat as THREE.ShaderMaterial | null;
    if (!m) return false;
    const fs = m.fragmentShader;
    return m.transparent
      && m.side === 2 // THREE.DoubleSide
      && fs.includes('!gl_FrontFacing && cameraPosition.y < uWaterY')
      && fs.includes('refract(toSurface, -snellNormal, 1.333)')
      && fs.includes('float critical = 0.6614')
      && Boolean(m.uniforms['uViewProj'])
      && Boolean(m.uniforms['uDepthTex']?.value)
      && Boolean(m.uniforms['uUnderwaterTransparency']);
  }), { timeout: 20000 }).toBe(true);
  await page.waitForTimeout(700);
  await page.screenshot({ path: 'D:/gracewxh/2026-12-31-07-43-41/river-underwater.png' });
  await page.evaluate(async () => {
    const modPath = performance.getEntriesByType('resource')
      .map((e) => e.name)
      .find((n) => n.includes('SceneManager.ts'));
    if (!modPath) throw new Error('未找到 SceneManager 模块资源');
    const { SceneManager } = await import(/* @vite-ignore */ modPath);
    const sm = SceneManager.getInstance() as unknown as {
      camera: THREE.PerspectiveCamera; orbit: { enabled: boolean };
    };
    sm.orbit.enabled = true;
    sm.camera.position.set(11, 9.5, 14);
    sm.camera.lookAt(0, 1, 0);
    sm.camera.updateMatrixWorld();
  });

  // 光照同步：默认编辑器下的河流光照作为基线
  const readRiverLight = async () => page.evaluate(async () => {
    const modPath = performance.getEntriesByType('resource')
      .map((e) => e.name)
      .find((n) => n.includes('SceneManager.ts'));
    if (!modPath) throw new Error('未找到 SceneManager 模块资源');
    const { SceneManager } = await import(/* @vite-ignore */ modPath);
    const sm = SceneManager.getInstance() as unknown as { scene: THREE.Scene; solarDir: THREE.Vector3 };
    let sun = -1, skyZ = -1, bounceX = -1, dirY = 1;
    let warmR = -1, warmB = -1, bounceB = -1, skyR = -1;
    sm.scene.traverse((obj) => {
      if (obj.name === 'river-water-glacial') {
        const u = (obj as THREE.Mesh).material as THREE.ShaderMaterial;
        sun = (u.uniforms['uSunColor']!.value as THREE.Vector3).length();
        const sky = u.uniforms['uSkyZenith']!.value as THREE.Vector3;
        skyZ = sky.z; skyR = sky.x;
        const bounce = u.uniforms['uGroundBounce']!.value as THREE.Vector3;
        bounceX = bounce.x; bounceB = bounce.z;
        const warm = u.uniforms['uHorizonWarm']!.value as THREE.Vector3;
        warmR = warm.x; warmB = warm.z;
        dirY = (u.uniforms['uSunDir']!.value as THREE.Vector3).y;
      }
    });
    return { sun, skyZ, skyR, bounceX, bounceB, warmR, warmB, dirY, solarY: sm.solarDir.y };
  });
  const defaultLight = await readRiverLight();

  // 开启环境层，先调到低太阳高度：直射随场景变暗，但环境项跟随场景 PBR 环境光不塌缩
  await page.locator('[data-action="toggle-environment"]').click();
  const panel = page.locator('[data-panel="environment"]');
  await expect(panel).toBeVisible();
  await panel.locator('[data-env="ocean"]').click();
  const sun = panel.locator('[data-ocean-param="sunElevation"] input[type="range"]');
  const setSunElevation = async (value: string) => {
    await sun.evaluate((el, v) => {
      const input = el as HTMLInputElement;
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setter?.call(input, v);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }, value);
  };
  await setSunElevation('2');
  await expect.poll(async () => (await readRiverLight()).dirY, { timeout: 20000 }).toBeLessThan(0.1);
  const lowSunLight = await readRiverLight();
  expect(lowSunLight.sun).toBeLessThan(defaultLight.sun * 0.5);
  expect(lowSunLight.skyZ).toBeGreaterThan(defaultLight.skyZ * 0.7);
  expect(lowSunLight.bounceX).toBeGreaterThan(defaultLight.bounceX * 0.7);
  expect(Math.abs(lowSunLight.dirY - lowSunLight.solarY)).toBeLessThan(0.01);
  // 低太阳暖霞曲线：暖橙地平线、暖灰地面反射与天顶暗部抬升，与草地暗部同向
  expect(lowSunLight.warmR).toBeGreaterThan(lowSunLight.warmB * 2);
  expect(lowSunLight.bounceX).toBeGreaterThan(lowSunLight.bounceB * 1.5);
  expect(lowSunLight.skyR).toBeGreaterThan(defaultLight.skyR * 1.1);

  // 高太阳时暖霞回到中性，保持原版晴空色板
  await setSunElevation('60');
  await expect.poll(async () => (await readRiverLight()).dirY, { timeout: 20000 }).toBeGreaterThan(0.8);
  const noonLight = await readRiverLight();
  expect(noonLight.warmR / noonLight.warmB).toBeLessThan(1.2);

  // 再切换原场景环境太阳到地平线下，河流直射光照应同步归零
  await setSunElevation('-30');
  await expect.poll(async () => {
    const l = await readRiverLight();
    return l.sun === 0 && Math.abs(l.dirY - l.solarY) < 0.01 && l.solarY < -0.2;
  }, { timeout: 20000 }).toBe(true);
  await page.locator('[data-action="toggle-environment"]').click();
  await expect(panel).toHaveCount(0);

  // 取消选中后，选择工具点击河面应能重新选中河流
  await page.locator('[data-tool="select"]').click();
  await page.keyboard.press('Escape');
  await expect(inspector).toHaveCount(0);
  const mid = await screenPoint(canvas, -5, -0.3, -10);
  await page.mouse.click(mid.x, mid.y);
  await expect(inspector).toBeVisible();

  // 选中后可用 Delete 删除，河流网格一并清除
  await page.keyboard.press('Delete');
  await expect(inspector).toHaveCount(0);
  await expect.poll(async () => page.evaluate(async () => {
    const modPath = performance.getEntriesByType('resource')
      .map((e) => e.name)
      .find((n) => n.includes('SceneManager.ts'));
    if (!modPath) throw new Error('未找到 SceneManager 模块资源');
    const { SceneManager } = await import(/* @vite-ignore */ modPath);
    const storePath = performance.getEntriesByType('resource')
      .map((e) => e.name)
      .find((n) => n.includes('waterStore.ts'));
    if (!storePath) throw new Error('未找到 waterStore 模块资源');
    const { useWaterStore } = await import(/* @vite-ignore */ storePath);
    const sm = SceneManager.getInstance() as unknown as { scene: THREE.Scene };
    const root = sm.scene.getObjectByName('glacial-river-root');
    return useWaterStore.getState().rivers.length === 0 && (root?.children.length ?? 0) === 0;
  }), { timeout: 20000 }).toBe(true);
  expect(errors).toEqual([]);
});
