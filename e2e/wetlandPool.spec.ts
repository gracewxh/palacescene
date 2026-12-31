/**
 * 湿地湖泊（雕刻人工湖）E2E 验收：
 * Build → 人工湖自动切地形下压 → 雕出真实湖盆 → 完成湖泊 →
 * 真实高度场驱动 Pascal 水面与泥滩湿地 / 芦苇 → 水位微调 → 继续雕刻 → 选中与删除。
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

test('人工湖雕刻 → 真实湖盆驱动湿地与 Pascal 湖水 → 续雕 → 选中删除', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
  });

  await page.goto('/');
  const canvas = page.locator('canvas').first();
  await expect(canvas).toBeVisible();

  // 菜单点人工湖：与河流一致，自动切到地形下压笔刷并进入湖泊雕刻会话
  await page.locator('[data-category="build"]').click();
  await page.locator('[data-tool="pool"]').click();
  await expect(page.locator('[data-editor="pool-sculpt"]')).toBeVisible();
  const ed = await page.evaluate(async () => {
    const modPath = performance.getEntriesByType('resource')
      .map((e) => e.name)
      .find((n) => n.includes('useEditorStore.ts'));
    if (!modPath) throw new Error('未找到 useEditorStore 模块资源');
    const { useEditorStore } = await import(/* @vite-ignore */ modPath);
    const state = useEditorStore.getState();
    return { tool: state.tool, terrainMode: state.toolOptions.terrainMode };
  });
  expect(ed).toEqual({ tool: 'terrain', terrainMode: 'lower' });

  // 下压雕出湖盆
  const a = await screenPoint(canvas, -10, 0, -10);
  const b = await screenPoint(canvas, 6, 0, -10);
  for (let pass = 0; pass < 6; pass += 1) {
    const from = pass % 2 === 0 ? a : b;
    const to = pass % 2 === 0 ? b : a;
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 18 });
    await page.mouse.up();
  }
  await expect(page.locator('[data-testid="pool-auto-level"]')).not.toHaveText('待雕刻');

  await page.getByRole('button', { name: '完成湖泊' }).click();
  const inspector = page.locator('[data-editor="pascal-pool"]');
  await expect(inspector).toBeVisible();
  await expect(inspector.getByText('湿地湖泊 · 雕刻人工湖')).toBeVisible();

  const readPool = async () => page.evaluate(async () => {
    const modPath = performance.getEntriesByType('resource')
      .map((e) => e.name)
      .find((n) => n.includes('SceneManager.ts'));
    if (!modPath) throw new Error('未找到 SceneManager 模块资源');
    const { SceneManager } = await import(/* @vite-ignore */ modPath);
    const sm = SceneManager.getInstance() as unknown as { scene: THREE.Scene };
    const storePath = performance.getEntriesByType('resource')
      .map((e) => e.name)
      .find((n) => n.includes('waterStore.ts'));
    if (!storePath) throw new Error('未找到 waterStore 模块资源');
    const { useWaterStore } = await import(/* @vite-ignore */ storePath);
    const st = useWaterStore.getState();
    const pool = st.pools[0];
    let wetland: THREE.Mesh | null = null;
    let water: THREE.Mesh | null = null;
    let reeds: THREE.Mesh | null = null;
    sm.scene.traverse((obj) => {
      if (obj.name === 'pool-wetland') wetland = obj as THREE.Mesh;
      if (obj.name === 'pool-water') water = obj as THREE.Mesh;
      if (obj.name === 'pool-wetland-reeds') reeds = obj as THREE.Mesh;
    });
    const bin = pool?.sculptMaskB64 ? atob(pool.sculptMaskB64) : '';
    let maskCells = 0;
    for (let i = 0; i < bin.length; i += 1) if (bin.charCodeAt(i) > 2) maskCells += 1;
    let sumH = 0;
    if (st.terrainHeights) for (let i = 0; i < st.terrainHeights.length; i += 1) sumH += st.terrainHeights[i]!;
    const wMat = water ? (water as THREE.Mesh).material as THREE.ShaderMaterial : null;
    const bMat = wetland ? (wetland as THREE.Mesh).material as THREE.ShaderMaterial : null;
    const reedGeo = reeds ? (reeds as THREE.Mesh).geometry as THREE.InstancedBufferGeometry : null;
    return {
      count: st.pools.length,
      id: pool?.id ?? '',
      origin: pool?.origin,
      autoLevel: pool?.autoWaterLevel ?? 0,
      offset: pool?.waterLevelOffset ?? 0,
      maskCells,
      sumH,
      hasWetland: Boolean(wetland),
      hasWater: Boolean(water),
      wetlandFrag: bMat?.fragmentShader ?? '',
      waterFrag: wMat?.fragmentShader ?? '',
      useVertexDepth: wMat?.uniforms['uUseVertexDepth']?.value ?? 0,
      shallowColor: (wMat?.uniforms['uShallowColor']?.value as THREE.Color | undefined)?.getHexString?.() ?? '',
      deepColor: (wMat?.uniforms['uDeepColor']?.value as THREE.Color | undefined)?.getHexString?.() ?? '',
      foamColor: (wMat?.uniforms['uIntersectionColor']?.value as THREE.Color | undefined)?.getHexString?.() ?? '',
      depthFalloff: wMat?.uniforms['uLakeDepthFalloff']?.value ?? 0,
      foamOpacity: wMat?.uniforms['uLakeFoamOpacity']?.value ?? 0,
      refraction: wMat?.uniforms['uRefractionStrength']?.value ?? 0,
      reedInstances: reedGeo?.instanceCount ?? 0,
      surfaceY: st.poolSurfaces[pool?.id ?? '']?.surfaceY ?? 0,
    };
  });
  const before = await readPool();
  expect(before.count).toBe(1);
  expect(before.origin).toBe('sculpt');
  expect(before.maskCells).toBeGreaterThan(100);
  expect(before.hasWetland).toBe(true);
  expect(before.hasWater).toBe(true);
  expect(before.useVertexDepth).toBe(1);
  expect(before.reedInstances).toBeGreaterThan(50);
  // 岸带为泥滩 / 苔藓湿地，不使用河流沙滩反照率
  expect(before.wetlandFrag).toContain('vec3(0.060, 0.056, 0.038)');
  expect(before.wetlandFrag).toContain('alb *= 1.0 - 0.48*wetM;');
  expect(before.waterFrag).toContain('_poolMask');
  // 湖水颜色与光学参数参照海洋面板：默认海洋色板 + 15 项可调参数
  expect(before.shallowColor).toBe('65c5c4');
  expect(before.deepColor).toBe('053248');
  expect(before.foamColor).toBe('f9fdff');
  expect(before.waterFrag).toContain('uLakeDepthFalloff');
  for (const label of [
    '浅水色', '深水色', '泡沫色', '清澈度', '水深衰减', '透光',
    '折射', '反射 (SSR)', '太阳闪光', '微粗糙度', '涟漪细节', '涟漪尺度',
    '泡沫覆盖', '不透明度', '岸边泡沫宽度',
  ]) {
    await expect(inspector.getByLabel(label)).toBeVisible();
  }

  // 逐项调色与调参驱动水面材质
  await inspector.getByLabel('浅水色').fill('#2aeafe');
  await expect.poll(async () => (await readPool()).shallowColor, { timeout: 15000 }).toBe('2aeafe');
  await inspector.getByLabel('水深衰减').fill('0.32');
  await expect.poll(async () => (await readPool()).depthFalloff, { timeout: 15000 }).toBeCloseTo(0.32, 3);
  await inspector.getByLabel('不透明度').fill('0.6');
  await expect.poll(async () => (await readPool()).foamOpacity, { timeout: 15000 }).toBeCloseTo(0.6, 3);

  // 海洋电影配色预设一键切换
  await inspector.getByRole('button', { name: 'Golden Hour' }).click();
  await expect.poll(async () => (await readPool()).deepColor, { timeout: 15000 }).toBe('08283b');
  await expect.poll(async () => (await readPool()).shallowColor, { timeout: 15000 }).toBe('3f9f9a');

  // 水位微调实时作用于水面高度
  await inspector.getByLabel('水位微调').fill('0.5');
  await expect.poll(async () => (await readPool()).surfaceY, { timeout: 15000 })
    .toBeCloseTo(before.autoLevel + 0.5, 2);
  await inspector.getByLabel('水位微调').fill('0');
  await expect.poll(async () => (await readPool()).surfaceY, { timeout: 15000 })
    .toBeCloseTo(before.autoLevel, 2);

  // 继续雕刻湖盆：继承同一湖泊 id、自动水位与掩码，真实地形继续下压
  await inspector.getByRole('button', { name: '继续雕刻湖盆' }).click();
  await expect(page.locator('[data-editor="pool-sculpt"]')).toBeVisible();
  await expect(page.locator('[data-testid="pool-auto-level"]'))
    .toHaveText(`${before.autoLevel.toFixed(2)} m`);
  for (let pass = 0; pass < 2; pass += 1) {
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move(b.x, b.y, { steps: 18 });
    await page.mouse.up();
  }
  await page.getByRole('button', { name: '完成湖泊' }).click();
  await expect(inspector).toBeVisible();
  const after = await readPool();
  expect(after.count).toBe(1);
  expect(after.id).toBe(before.id);
  expect(after.autoLevel).toBeCloseTo(before.autoLevel, 4);
  expect(after.maskCells).toBeGreaterThanOrEqual(before.maskCells);
  expect(after.sumH).toBeLessThan(before.sumH);

  // 取消选中 → 选择工具点击湿地岸带 → Delete 删除
  await page.keyboard.press('Escape');
  await page.evaluate(async () => {
    const modPath = performance.getEntriesByType('resource')
      .map((e) => e.name)
      .find((n) => n.includes('useEditorStore.ts'));
    if (!modPath) throw new Error('未找到 useEditorStore 模块资源');
    const { useEditorStore } = await import(/* @vite-ignore */ modPath);
    useEditorStore.getState().setTool('select');
  });
  const mid = await screenPoint(canvas, -2, 0, -10);
  await page.mouse.click(mid.x, mid.y);
  await expect(inspector).toBeVisible();
  await page.keyboard.press('Delete');
  await expect.poll(async () => (await readPool()).count, { timeout: 15000 }).toBe(0);

  expect(errors).toEqual([]);
});
