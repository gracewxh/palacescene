/**
 * Pascal 池塘 / 泳池 E2E 验收（真实 WebGL 浏览器）：
 *   泳池：Build → 泳池 → 点击地面放置 → 右侧检查器切换水预设 / 池衬瓷砖 → 删除；
 *   池塘：地形下压挖洼地 → Nature → 池塘 → 点击洼地按盆地蓄水 → 检查器调水质 → 删除。
 * 同时监控 console.error / pageerror，确保新增水面与池衬 GLSL 均成功编译。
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

test('Pascal 泳池：放置 → 检查器调预设与瓷砖 → 删除（无 WebGL 编译错误）', async ({ page }) => {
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
  const p = await screenPoint(canvas, 6, 0, 2);
  await page.mouse.click(p.x, p.y);

  const inspector = page.locator('[data-editor="pascal-pool"]');
  await expect(inspector).toBeVisible();
  await expect(inspector.locator('select[aria-label="池衬瓷砖"]')).toBeVisible();

  // 切换水预设与瓷砖衬里，触发 GLSL / 几何重建
  await inspector.getByRole('button', { name: 'Vivid Aqua' }).click();
  await inspector.locator('select[aria-label="池衬瓷砖"]').selectOption('blue-mosaic');
  await expect(inspector.locator('select[aria-label="池衬瓷砖"]')).toHaveValue('blue-mosaic');
  await inspector.getByRole('button', { name: '暴雨' }).click();

  // 切回选择工具点击池底，应能重新选中并显示同一池的检查器
  await page.locator('[data-tool="select"]').click();
  await page.mouse.click(p.x, p.y);
  await expect(inspector).toBeVisible();
  await expect(inspector.locator('select[aria-label="池形"]')).toBeVisible();

  await inspector.getByRole('button', { name: '删除泳池' }).click();
  await expect(inspector).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('Pascal 池塘：洼地蓄水 → 检查器调水质与装饰 → 删除', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
  });

  await page.goto('/');
  const canvas = page.locator('canvas').first();
  await expect(canvas).toBeVisible();

  // 地形下压出一个闭合盆地
  await page.locator('[data-category="build"]').click();
  await page.locator('[data-category-panel="build"] [data-tool="terrain"]').click();
  await page.locator('[data-panel="terrain"] [data-tmode="lower"]').click();
  await page.locator('[aria-label="地形笔刷半径"]').fill('6');
  await page.locator('[aria-label="地形笔刷强度"]').fill('0.5');
  const a = await screenPoint(canvas, -8, 0, -8);
  const b = await screenPoint(canvas, -7.6, 0, -8);
  for (let i = 0; i < 3; i += 1) {
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move(b.x, b.y, { steps: 8 });
    await page.mouse.up();
  }

  await page.locator('[data-category="nature"]').click();
  await page.locator('[data-category-panel="nature"] [data-tool="pond"]').click();
  const center = await screenPoint(canvas, -8, 0, -8);
  await page.mouse.click(center.x, center.y);

  const inspector = page.locator('[data-editor="pascal-pond"]');
  await expect(inspector).toBeVisible();
  await inspector.getByRole('button', { name: '＋ 睡莲' }).click();
  await expect(inspector.getByText(/水面装饰（1）/)).toBeVisible();

  // 切回选择工具点击水面，应能重新选中池塘
  await page.locator('[data-tool="select"]').click();
  await page.mouse.click(center.x, center.y);
  await expect(inspector).toBeVisible();

  await inspector.getByRole('button', { name: '删除池塘' }).click();
  await expect(inspector).toHaveCount(0);
  expect(errors).toEqual([]);
});
