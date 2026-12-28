/**
 * E2E：环境属性面板的浮动窗口交互
 *   标题栏左键拖拽移动 + 位置记忆（跨刷新）→ ✕ 仅收起面板、环境效果保留
 *   → 视图栏「环境」唤回面板且位置不变 → 双击标题栏复位 → 「退出」关闭环境层
 */
import { expect, test } from '@playwright/test';

test('环境面板：拖拽移动与位置记忆、✕ 仅收面板、退出才关闭环境', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('[data-save-state]')).toContainText('已保存');
  const toggle = page.locator('[data-action="toggle-environment"]');
  const panel = page.locator('[data-panel="environment"]');
  await toggle.click();
  await expect(panel).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');

  /* ---------- 1. 标题栏左键拖拽到左侧，与右侧检查器错开 ---------- */
  const handle = panel.locator('[data-env-drag-handle]');
  const before = await panel.boundingBox();
  const head = await handle.boundingBox();
  if (!before || !head) throw new Error('环境面板尚未完成布局');
  await page.mouse.move(head.x + 60, head.y + head.height / 2);
  await page.mouse.down();
  await page.mouse.move(head.x + 60 - 520, head.y + head.height / 2 + 40, { steps: 8 });
  await page.mouse.up();
  const after = await panel.boundingBox();
  if (!after) throw new Error('拖拽后环境面板未完成布局');
  expect(after.x).toBeLessThan(before.x - 400);
  expect(after.y).toBeGreaterThanOrEqual(56);
  expect(await page.evaluate(() => localStorage.getItem('palacescene.envPanelPos'))).not.toBeNull();

  /* ---------- 2. 刷新页面后重新开启环境，面板回到记忆中的位置 ---------- */
  await page.reload();
  await expect(page.locator('[data-save-state]')).toContainText('已保存');
  await toggle.click();
  await expect(panel).toBeVisible();
  const reloaded = await panel.boundingBox();
  if (!reloaded) throw new Error('刷新后环境面板未完成布局');
  expect(Math.abs(reloaded.x - after.x)).toBeLessThanOrEqual(2);
  expect(Math.abs(reloaded.y - after.y)).toBeLessThanOrEqual(2);

  /* ---------- 3. ✕ 仅收起面板，环境层保持启用 ---------- */
  await panel.locator('[data-env-close]').click();
  await expect(panel).toHaveCount(0);
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');

  /* ---------- 4. 再点视图栏「环境」唤回面板，位置与内容不变 ---------- */
  await toggle.click();
  await expect(panel).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  const restored = await panel.boundingBox();
  if (!restored) throw new Error('唤回后环境面板未完成布局');
  expect(Math.abs(restored.x - after.x)).toBeLessThanOrEqual(2);

  /* ---------- 5. 双击标题栏复位到默认右上角 ---------- */
  await handle.dblclick({ position: { x: 60, y: 12 } });
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('palacescene.envPanelPos')))
    .toBeNull();
  const resetBox = await panel.boundingBox();
  if (!resetBox) throw new Error('复位后环境面板未完成布局');
  expect(resetBox.x).toBeGreaterThan(900);

  /* ---------- 6. 「退出」才真正关闭环境层恢复默认编辑器 ---------- */
  await panel.locator('[data-env-exit]').click();
  await expect(panel).toHaveCount(0);
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
});
