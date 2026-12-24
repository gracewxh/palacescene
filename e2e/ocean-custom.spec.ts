/**
 * E2E：全屏海洋显式「保存为自定义参数」 → 海岸预设「自定义」调用 → 其他预设不受影响
 * 重点验证：调参不自动生效、点保存后才可用、清除后重新禁用。
 * 具体数值应用链路由 src/ocean/customOceanParams.test.ts 与 coastCustomPreset.test.ts 覆盖。
 */
import { test, expect } from '@playwright/test';

test('全屏海洋显式保存自定义参数 → 海岸「自定义」预设调用 → 其他预设不变', async ({ page }) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
  });

  await page.goto('/');
  await expect(page.locator('[data-save-state]')).toContainText('已保存');

  /* ---------- 1. 未保存时海岸「自定义」不可选 ---------- */
  await page.locator('[data-action="toggle-coast"]').click();
  const coastPanel = page.locator('[data-panel="coast"]');
  await expect(coastPanel).toBeVisible();
  const customOption = coastPanel.locator('[data-coast-preset] option[value="自定义"]');
  await expect(customOption).toHaveCount(1);
  await expect(customOption).toBeDisabled();

  /* ---------- 2. 进入全屏海洋，调节太阳高度 / 振幅 / 曝光（不保存） ---------- */
  await page.locator('button[data-mode="ocean"]').click();
  const oceanOverlay = page.locator('[data-ocean-scene]');
  await expect(oceanOverlay).toBeVisible();
  const oceanPanel = oceanOverlay.locator('[data-ocean-panel]');
  await expect(oceanPanel).toBeVisible();
  await page.waitForTimeout(1500);

  const setRange = async (label: string, value: string): Promise<void> => {
    const input = oceanPanel.locator('label', { hasText: label }).locator('input[type="range"]');
    await input.evaluate((el, v) => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setter?.call(el, v);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }, value);
  };
  await setRange('太阳高度', '33');
  await setRange('振幅', '2.2');
  await setRange('曝光', '1.3');
  await expect(oceanPanel.locator('[data-ocean-custom-status]')).toContainText('尚未保存');

  /* ---------- 3. 直接退出不保存：海岸「自定义」仍禁用 ---------- */
  await page.keyboard.press('Escape');
  await expect(oceanOverlay).toHaveCount(0);
  await expect(customOption).toBeDisabled();

  /* ---------- 4. 重新进入海洋，调参后显式点「保存为自定义参数」 ---------- */
  await page.locator('button[data-mode="ocean"]').click();
  await expect(oceanOverlay).toBeVisible();
  await page.waitForTimeout(800);
  await setRange('太阳高度', '33');
  await setRange('振幅', '2.2');
  await setRange('曝光', '1.3');
  await oceanPanel.locator('[data-ocean-save-custom]').click();
  await expect(oceanPanel.locator('[data-ocean-custom-status]')).toContainText('已保存');

  await page.keyboard.press('Escape');
  await expect(oceanOverlay).toHaveCount(0);
  await expect(customOption).toBeEnabled();
  await coastPanel.locator('[data-coast-preset]').selectOption('自定义');
  await expect(coastPanel.locator('[data-coast-preset]')).toHaveValue('自定义');
  await page.waitForTimeout(800);

  /* ---------- 5. 切回其他预设仍按上游原值工作，再切回自定义 ---------- */
  await coastPanel.locator('[data-coast-preset]').selectOption('Golden Hour');
  await expect(coastPanel.locator('[data-coast-preset]')).toHaveValue('Golden Hour');
  await page.waitForTimeout(400);
  await coastPanel.locator('[data-coast-preset]').selectOption('自定义');
  await expect(coastPanel.locator('[data-coast-preset]')).toHaveValue('自定义');
  await page.waitForTimeout(400);

  /* ---------- 6. 清除已保存参数后，海岸「自定义」重新禁用 ---------- */
  await page.locator('button[data-mode="ocean"]').click();
  await expect(oceanOverlay).toBeVisible();
  await oceanPanel.locator('[data-ocean-clear-custom]').click();
  await expect(oceanPanel.locator('[data-ocean-custom-status]')).toContainText('尚未保存');
  await page.keyboard.press('Escape');
  await expect(oceanOverlay).toHaveCount(0);
  await expect(customOption).toBeDisabled();

  expect(errors).toEqual([]);
});
