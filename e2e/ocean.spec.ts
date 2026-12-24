/**
 * E2E：海洋场景模式（真实浏览器 + WebGL）
 *   编辑器 → 点「海洋」→ 海洋场景全屏渲染（预设切换 / 潜入水下）→ 返回编辑器
 * 重点验证：着色器编译与渲染循环无报错、面板 API 生效、循环确实在推进（水下状态切换）、
 * 退出后编辑器恢复且状态未丢。
 */
import { test, expect } from '@playwright/test';

test('进入海洋场景 → 切换预设 / 潜入水下 → 返回编辑器', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
  });

  await page.goto('/');
  await expect(page.locator('[data-save-state]')).toContainText('已保存');

  // 进入海洋场景
  await page.locator('button[data-mode="ocean"]').click();
  const overlay = page.locator('[data-ocean-scene]');
  await expect(overlay).toBeVisible();
  await expect(overlay.locator('canvas')).toBeVisible();
  const panel = overlay.locator('[data-ocean-panel]');
  await expect(panel).toBeVisible();

  // 初始预设为 Tropical Noon
  await expect(panel.locator('[data-ocean-preset="Tropical Noon"]')).toHaveAttribute(
    'aria-pressed',
    'true',
  );

  // 等渲染循环跑起来（着色器编译 + 若干帧）
  await page.waitForTimeout(2500);

  // 切换预设：面板状态同步
  await panel.locator('[data-ocean-preset="Stormy Seas"]').click();
  await expect(panel.locator('[data-ocean-preset="Stormy Seas"]')).toHaveAttribute(
    'aria-pressed',
    'true',
  );

  // 潜入水下：渲染循环持续推进，顶部徽标出现「水下」
  await overlay.locator('[data-ocean-dock] button', { hasText: '潜入水下' }).click();
  await expect(overlay.locator('span', { hasText: /^水下$/ })).toBeVisible({ timeout: 10_000 });

  // 回到水面
  await overlay.locator('[data-ocean-dock] button', { hasText: '回到水面' }).click();
  await expect(overlay.locator('span', { hasText: /^水下$/ })).toBeHidden({ timeout: 10_000 });

  // 返回编辑器（ESC）
  await page.keyboard.press('Escape');
  await expect(page.locator('div[data-mode="edit"]')).toBeVisible();
  await expect(overlay).toHaveCount(0);
  await expect(page.locator('canvas').first()).toBeVisible();

  expect(errors).toEqual([]);
});
