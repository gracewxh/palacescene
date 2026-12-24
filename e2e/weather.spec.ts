/**
 * E2E：统一环境入口与「海洋 / 雨 / 雪」组合（真实浏览器 + WebGL）
 *   打开环境（三项均关，仅环境层）→ 雨 / 雪互斥 → 海洋与雨 / 雪共存
 *   → 统一参数回显与预设 → 关闭海洋后雨雪保留 → 2D / 分屏互斥 → 关闭恢复
 */
import { test, expect } from '@playwright/test';

test('环境面板：雨雪互斥、海洋与雨雪共存、统一参数与恢复', async ({ page }) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
  });

  await page.goto('/');
  await expect(page.locator('[data-save-state]')).toContainText('已保存');

  /* ---------- 0. 左上角海洋 / 天气全屏入口已移除，中间菜单仅有环境入口 ---------- */
  await expect(page.locator('button[data-mode="ocean"]')).toHaveCount(0);
  await expect(page.locator('button[data-mode="weather"]')).toHaveCount(0);
  await expect(page.locator('[data-action="toggle-coast"]')).toHaveCount(0);
  await expect(page.locator('[data-action="toggle-weather"]')).toHaveCount(0);

  /* ---------- 1. 打开环境：三项均关，仅启用环境层，不生成海面 ---------- */
  await page.locator('[data-action="toggle-environment"]').click();
  const panel = page.locator('[data-panel="environment"]');
  await expect(panel).toBeVisible();
  await expect(panel.locator('[data-env="ocean"]')).toHaveAttribute('aria-pressed', 'false');
  await expect(panel.locator('[data-env="rain"]')).toHaveAttribute('aria-pressed', 'false');
  await expect(panel.locator('[data-env="snow"]')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('button[data-view="3d"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(panel).toContainText('全部环境参数 · 104 项');
  await expect(panel.locator('[data-ocean-params-panel]')).toContainText('仅海岸');

  /* ---------- 2. 开雪：积雪壳 + 环境层着色器编译并渲染若干帧 ---------- */
  await panel.locator('[data-env="snow"]').click();
  await expect(panel.locator('[data-env="snow"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(panel.locator('[data-env="rain"]')).toHaveAttribute('aria-pressed', 'false');
  await expect(panel.locator('[data-ocean-param="snowEnabled"] input')).toBeChecked();
  await page.waitForTimeout(2500);

  /* ---------- 3. 开雨：雪自动关闭，湿滑着色器注入并渲染 ---------- */
  await panel.locator('[data-env="rain"]').click();
  await expect(panel.locator('[data-env="rain"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(panel.locator('[data-env="snow"]')).toHaveAttribute('aria-pressed', 'false');
  await expect(panel.locator('[data-ocean-param="rainEnabled"] input')).toBeChecked();
  await page.waitForTimeout(2500);

  /* ---------- 4. 海洋与雨共存 ---------- */
  await panel.locator('[data-env="ocean"]').click();
  await expect(panel.locator('[data-env="ocean"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(panel.locator('[data-env="rain"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(panel.locator('[data-env="snow"]')).toHaveAttribute('aria-pressed', 'false');
  await expect(panel.locator('[data-env-preset]')).toBeVisible();
  await page.waitForTimeout(1500);

  /* ---------- 5. 海洋与雪共存（雨自动关闭），统一参数回显一致 ---------- */
  await panel.locator('[data-env="snow"]').click();
  await expect(panel.locator('[data-env="snow"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(panel.locator('[data-env="rain"]')).toHaveAttribute('aria-pressed', 'false');
  await expect(panel.locator('[data-env="ocean"]')).toHaveAttribute('aria-pressed', 'true');

  await panel.locator('[data-env-preset]').selectOption('Stormy Seas');
  await expect(panel.locator('[data-env-preset]')).toHaveValue('Stormy Seas');
  const density = panel.locator('[data-ocean-param="snowDensity"] input[type="range"]');
  await density.fill('0.8');
  await expect(density).toHaveValue('0.8');
  const sunElevation = panel.locator('[data-ocean-param="sunElevation"] input[type="range"]');
  await sunElevation.fill('45');
  await expect(sunElevation).toHaveValue('45');
  await page.waitForTimeout(400);

  /* ---------- 6. 关闭海洋：仍是同一套环境与参数，雪保留 ---------- */
  await panel.locator('[data-env="ocean"]').click();
  await expect(panel.locator('[data-env="ocean"]')).toHaveAttribute('aria-pressed', 'false');
  await expect(panel.locator('[data-env="snow"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(panel.locator('[data-env-preset]')).toHaveCount(0);
  await expect(density).toHaveValue('0.8');
  await expect(sunElevation).toHaveValue('45');
  await page.waitForTimeout(1000);

  /* ---------- 7. 与 2D / 分屏互斥，重开回到 3D 并保留参数 ---------- */
  await page.locator('button[data-view="2d"]').click();
  await expect(page.locator('button[data-view="2d"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(panel).toHaveCount(0);

  await page.locator('[data-action="toggle-environment"]').click();
  await expect(page.locator('button[data-view="3d"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(panel).toBeVisible();
  await expect(density).toHaveValue('0.8');
  await page.waitForTimeout(1200);

  /* ---------- 8. 关闭环境：面板消失，恢复默认编辑器 ---------- */
  await page.locator('[data-action="toggle-environment"]').click();
  await expect(panel).toHaveCount(0);
  await page.waitForTimeout(600);

  expect(errors).toEqual([]);
});
