/**
 * Pascal 人工湖「走进水下」E2E 验收（真实 WebGL 浏览器）：
 *   放置人工湖 → 进入漫游 → 朝人工湖奔跑 → 落入湖底且相机低于水面（HUD 显示水下）→ 截图。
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

test('Pascal 人工湖：漫游可走进水下，HUD 显示水下标记', async ({ page }) => {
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
  const a = await screenPoint(canvas, -6, 0, 3);
  const b = await screenPoint(canvas, 8, 0, 3);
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
  await page.screenshot({ path: 'screenshots/pascal-pool-exterior.png' });

  // 进入第一人称漫游并锁定鼠标
  await page.evaluate(() => {
    document.addEventListener('pointerlockchange', () => console.log('DBG lockchange', document.pointerLockElement?.tagName));
    document.addEventListener('pointerlockerror', () => console.log('DBG lockerror'));
  });
  await page.keyboard.press('f');
  await expect(page.locator('[data-walk-hud]')).toBeVisible();
  const box = await canvas.boundingBox();
  if (!box) throw new Error('canvas 尚未完成布局');
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  // 等待指针锁定完成（handleLock 会清空按键表），避免紧随其后的 WASD 被误清
  await expect(page.locator('[data-walk-tip]')).toHaveCount(0);

  // 沿默认视线方向（朝原点）奔跑，穿过湖岸落入湖底
  await page.keyboard.down('Shift');
  await page.keyboard.down('w');
  await expect(page.locator('[data-pool-underwater]')).toBeVisible({ timeout: 10000 });
  await page.keyboard.up('w');
  await page.keyboard.up('Shift');
  await expect(page.locator('[data-pool-underwater]')).toContainText('水下');
  await page.screenshot({ path: 'screenshots/pascal-pool-underwater.png' });
  expect(errors).toEqual([]);
});
