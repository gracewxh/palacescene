/**
 * Pascal 人工湖昼夜亮度 E2E 验收（真实 WebGL 浏览器）：
 *   白天放置人工湖 → 环境海洋太阳高度降到地平线下进入夜景 → 同一取景下水面不应仍按白天发亮。
 */
import { test, expect, type Locator, type Page } from '@playwright/test';
import * as THREE from 'three';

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
  const camera = new THREE.PerspectiveCamera(55, box.width / box.height, 0.1, 8000);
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

/** 取 3D 视口中央（含人工湖水面）的平均亮度 */
async function meanLuma(page: Page, png: Buffer): Promise<number> {
  return page.evaluate(async (b64) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const canvas = document.createElement('canvas');
    canvas.width = bmp.width;
    canvas.height = bmp.height;
    const ctx = canvas.getContext('2d');
    if (ctx === null) return -1;
    ctx.drawImage(bmp, 0, 0);
    const { data } = ctx.getImageData(330, 250, 620, 400);
    let sum = 0;
    let count = 0;
    for (let i = 0; i < data.length; i += 4) {
      sum += 0.2126 * data[i]! + 0.7152 * data[i + 1]! + 0.0722 * data[i + 2]!;
      count += 1;
    }
    return sum / count;
  }, png.toString('base64'));
}

/** 直接读取运行中的水体共享光照 uniform，避免整屏变暗掩盖水面自身未联动 */
async function readWaterLighting(
  page: Page,
): Promise<{ night: number; ambient: number; time: number; sunDirY: number }> {
  return page.evaluate(async () => {
    // 导入应用实际加载的同一模块 URL（Vite 会附 ?t= 时间戳），否则会拿到独立的初始实例
    const url = performance
      .getEntriesByType('resource')
      .map((e) => e.name)
      .find((n) => n.includes('poolWaterEffect.ts'));
    if (!url) throw new Error('未找到 poolWaterEffect 模块资源');
    const m = await import(url);
    return {
      night: m.poolSharedUniforms.uNightFactor.value,
      ambient: m.poolSharedUniforms.uAmbient.value,
      time: m.poolSharedUniforms.uTime.value,
      sunDirY: m.poolSharedUniforms.uSunDir.value.y,
    };
  });
}

test('Pascal 人工湖：夜间水面随昼夜光照变暗，不再按白天高亮', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
  });

  await page.goto('/');
  const canvas = page.locator('canvas').first();
  await expect(canvas).toBeVisible();

  await page.locator('[data-category="build"]').click();
  await page.locator('[data-category-panel="build"] [data-tool="pool"]').click();
  await expect(page.locator('[data-editor="pool-sculpt"]')).toBeVisible();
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
  await page.getByRole('button', { name: '完成湖泊' }).click();
  await expect(page.locator('[data-editor="pascal-pool"]')).toBeVisible();
  const p = await screenPoint(canvas, 4, 0, 4);
  await page.mouse.move(p.x, p.y);
  for (let i = 0; i < 4; i += 1) await page.mouse.wheel(0, -180);
  await page.waitForTimeout(800);
  const dayPng = await page.screenshot({ path: 'screenshots/pascal-water-day.png' });
  const dayLuma = await meanLuma(page, dayPng);
  const dayLighting = await readWaterLighting(page);
  expect(dayLighting.night).toBeCloseTo(0, 3);
  expect(dayLighting.ambient).toBeCloseTo(1, 3);

  await page.locator('[data-action="toggle-environment"]').click();
  const panel = page.locator('[data-panel="environment"]');
  await expect(panel).toBeVisible();
  await panel.locator('[data-env="ocean"]').click();
  await page.waitForTimeout(1800);
  const sun = panel.locator('[data-ocean-param="sunElevation"] input[type="range"]');
  await sun.evaluate((el) => {
    const input = el as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    setter?.call(input, '-30');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await expect(sun).toHaveValue('-30');
  await page.waitForTimeout(1600);
  const nightPng = await page.screenshot({ path: 'screenshots/pascal-water-night.png' });
  const nightLuma = await meanLuma(page, nightPng);
  const nightLighting = await readWaterLighting(page);

  expect(nightLighting.night).toBeGreaterThan(0.9);
  expect(nightLighting.ambient).toBeLessThan(0.1);
  expect(nightLighting.sunDirY).toBeLessThan(-0.2);
  expect(dayLuma).toBeGreaterThan(40);
  expect(nightLuma).toBeLessThan(dayLuma * 0.6);
  expect(errors).toEqual([]);
});
