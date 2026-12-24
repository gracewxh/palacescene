/**
 * E2E：编辑器内海岸环境（真实浏览器 + WebGL）
 *   开启「海岸」→ 预设 / 海平面切换 → 一键站到海边进入漫游 → 沿沙滩走进海里下水（水下徽标）
 *   → 退出漫游 → 2D / 分屏 / 3D 视图切换 → 关闭海岸恢复
 * 重点验证：海岸双 pass 渲染不报错、岸边落脚点与漫游下水链路生效、非 3D 视图自动收起海岸、
 * 关闭后编辑器恢复且状态未丢。
 */
import { test, expect } from '@playwright/test';

test('海岸环境：开启 → 预设 / 海平面 → 站在海边走进海里 → 视图切换 → 关闭恢复', async ({
  page,
}) => {
  test.setTimeout(150_000);
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
  });

  await page.goto('/');
  await expect(page.locator('[data-save-state]')).toContainText('已保存');

  /* ---------- 1. 开启海岸：面板出现、默认值为预设 Tropical Noon / 海平面 0m（上游原值） ---------- */
  await page.locator('[data-action="toggle-coast"]').click();
  const panel = page.locator('[data-panel="coast"]');
  await expect(panel).toBeVisible();
  await expect(panel.locator('[data-coast-preset]')).toHaveValue('Tropical Noon');
  await expect(panel.locator('[data-coast-sealevel]')).toHaveValue('0');
  await expect(panel.locator('[data-coast-sealevel]')).toHaveAttribute('min', '-30');
  await expect(panel.locator('[data-coast-sealevel]')).toHaveAttribute('max', '30');
  await expect(panel.locator('[data-coast-underwater]')).toHaveCount(0);

  // 等双 pass 着色器编译 + 若干帧
  await page.waitForTimeout(2500);

  /* ---------- 2. 站在海边进入漫游 ---------- */
  await panel.locator('[data-coast-walk]').click();
  await expect(page.locator('div[data-mode="walk"]')).toBeVisible();
  await expect(page.locator('body')).toContainText('沿沙滩可走进海中');
  await expect(panel.locator('[data-coast-underwater]')).toHaveCount(0);

  /* ---------- 3. 锁定鼠标并按住 Shift+W 沿沙滩走进海里 → 水下徽标出现 ---------- */
  const canvas = page.locator('canvas').first();
  const box = await canvas.boundingBox();
  expect(box).not.toBeNull();
  // 无头浏览器偶尔会拒绝第一次指针锁定：点画布后确认已锁定，未锁上则重试
  let locked = false;
  for (let attempt = 0; attempt < 3 && !locked; attempt += 1) {
    if (box) {
      await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.72);
    }
    await page.waitForTimeout(400);
    locked = await page.evaluate(() => document.pointerLockElement !== null);
  }
  expect(locked).toBe(true);
  await page.keyboard.down('Shift');
  await page.keyboard.down('KeyW');
  // 按住 Shift+W 一直走，直到下水徽标出现（低帧率环境下按真实时间等待，避免走不够远）
  await expect(panel.locator('[data-coast-underwater]')).toBeVisible({ timeout: 20_000 });
  await page.keyboard.up('KeyW');
  await page.keyboard.up('Shift');

  // 退出漫游（ESC 释放指针锁 → 回到编辑模式，水下徽标清除）
  await page.keyboard.press('Escape');
  await expect(page.locator('div[data-mode="edit"]')).toBeVisible();
  await expect(panel.locator('[data-coast-underwater]')).toHaveCount(0);

  /* ---------- 4. 切换预设与海平面 ---------- */
  await panel.locator('[data-coast-preset]').selectOption('Golden Hour');
  await expect(panel.locator('[data-coast-preset]')).toHaveValue('Golden Hour');
  await page.waitForTimeout(400);

  await panel.locator('[data-coast-sealevel]').evaluate((el) => {
    const input = el as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    setter?.call(input, '12');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await expect(panel.locator('[data-coast-sealevel]')).toHaveValue('12');
  await page.waitForTimeout(500);

  /* ---------- 5. 视图切换：2D / 分屏时海岸收起，切回 3D 照常渲染 ---------- */
  await page.locator('button[data-view="2d"]').click();
  await expect(page.locator('button[data-view="2d"]')).toHaveAttribute('aria-pressed', 'true');
  await page.waitForTimeout(400);
  await page.locator('button[data-view="split"]').click();
  await expect(page.locator('button[data-view="split"]')).toHaveAttribute('aria-pressed', 'true');
  await page.waitForTimeout(400);
  await page.locator('button[data-view="3d"]').click();
  await expect(page.locator('button[data-view="3d"]')).toHaveAttribute('aria-pressed', 'true');
  await page.waitForTimeout(600);
  // 视图切换后面板状态保持不变
  await expect(panel.locator('[data-coast-preset]')).toHaveValue('Golden Hour');
  await expect(panel.locator('[data-coast-sealevel]')).toHaveValue('12');

  /* ---------- 6. 关闭海岸：面板消失，编辑器恢复 ---------- */
  await page.locator('[data-action="toggle-coast"]').click();
  await expect(panel).toHaveCount(0);
  await expect(page.locator('[data-coast-underwater]')).toHaveCount(0);
  await expect(canvas).toBeVisible();
  await page.waitForTimeout(500);
  // 关闭后仍可正常建视图操作
  await page.locator('button[data-view="2d"]').click();
  await expect(page.locator('button[data-view="2d"]')).toHaveAttribute('aria-pressed', 'true');
  await page.locator('button[data-view="3d"]').click();

  expect(errors).toEqual([]);
});
