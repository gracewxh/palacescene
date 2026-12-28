/**
 * E2E：内置真实树 GLB 载入 + 批量种森林（真实浏览器 + WebGL）
 *   打开 Nature 分类 → 7 个内置真实树模型登记完成 → 调整棵数 / 半径 / 种子
 *   → 点「树」展开右侧下一级浮动菜单 → 调整棵数 / 半径 / 种子
 *   → 点「种一片森林」→ 提示成功且零 WebGL / 页面错误。
 */
import { test, expect } from '@playwright/test';

test('Nature 面板：内置真实树载入并批量种一片森林', async ({ page }) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
  });

  await page.goto('/');
  await expect(page.locator('[data-save-state]')).toContainText('已保存');
  await page.locator('button[data-category="nature"]').click();
  const category = page.locator('[data-category-panel="nature"]');
  await expect(category).toBeVisible();
  await category.locator('[data-tool="tree"]').click();
  const panel = page.locator('[data-panel="nature-tree"]');
  await expect(panel).toBeVisible();
  await expect(panel.locator('[data-forest-panel="true"]')).toBeVisible();

  // 7 种真实树 GLB 异步载入并进入 Nature 模型库（含 4 棵拆分单株垂柳）
  await expect(panel.getByRole('option', { name: '混合（7 种真实树）' })).toBeAttached();
  for (const name of [
    'pine-classic.glb',
    'big-tree.glb',
    'bodhi.glb',
    'willow-1.glb',
    'willow-2.glb',
    'willow-3.glb',
    'willow-4.glb',
  ]) {
    await expect(panel.getByTitle(`使用「${name}」`)).toBeVisible({ timeout: 60_000 });
  }

  await panel.getByLabel('森林棵数').fill('8');
  await panel.getByLabel('森林半径').fill('30');
  await panel.getByLabel('森林随机种子').fill('5');
  // 叶片风强滑块可调节，且风摆着色器注入后无 WebGL 报错
  const wind = panel.locator('[data-tree-wind]');
  await expect(wind).toBeVisible();
  await expect(wind).toHaveValue('1');
  await wind.fill('1.8');
  await expect(wind).toHaveValue('1.8');
  await expect(panel).toContainText('叶片随风摆动');
  await panel.getByRole('button', { name: /种一片森林/ }).click();
  await expect(page.locator('[role="status"][aria-live="polite"]')).toContainText('已种下 8 棵真实树', {
    timeout: 30_000,
  });
  await page.waitForTimeout(1200);
  await page.screenshot({ path: 'D:/tmp/ps-forest.png' });
  expect(errors).toEqual([]);
});

test('真实树森林与海洋 / 雪环境共存', async ({ page }) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
  });

  await page.goto('/');
  await expect(page.locator('[data-save-state]')).toContainText('已保存');
  await page.locator('[data-action="toggle-environment"]').click();
  const env = page.locator('[data-panel="environment"]');
  await env.locator('[data-env="ocean"]').click();
  await env.locator('[data-env="snow"]').click();
  await page.waitForTimeout(2000);

  await page.locator('button[data-category="nature"]').click();
  await page.locator('[data-category-panel="nature"] [data-tool="tree"]').click();
  const panel = page.locator('[data-panel="nature-tree"]');
  await expect(panel.getByTitle('使用「pine-classic.glb」')).toBeVisible({ timeout: 60_000 });
  await panel.getByLabel('森林棵数').fill('6');
  await panel.getByRole('button', { name: /种一片森林/ }).click();
  await expect(page.locator('[role="status"][aria-live="polite"]')).toContainText('已种下 6 棵真实树');
  const canvas = page.locator('canvas').first();
  const box = await canvas.boundingBox();
  if (box) {
    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
    for (let i = 0; i < 8; i++) await page.mouse.wheel(0, 240);
  }
  await page.waitForTimeout(1500);
  await page.screenshot({ path: 'D:/tmp/ps-forest-env.png' });
  expect(errors).toEqual([]);
});

test('Nature 分类：草与花各自展开下一级浮动菜单', async ({ page }) => {
  await page.goto('/');
  await page.locator('button[data-category="nature"]').click();
  const category = page.locator('[data-category-panel="nature"]');
  await expect(category).toBeVisible();

  await category.locator('[data-tool="grass"]').click();
  const grass = page.locator('[data-panel="nature-grass"]');
  await expect(grass).toBeVisible();
  await expect(grass).toContainText('导入草');
  await expect(grass).toContainText('内置草丛');

  await category.locator('[data-tool="flower"]').click();
  const flower = page.locator('[data-panel="nature-flower"]');
  await expect(flower).toBeVisible();
  await expect(flower).toContainText('导入花');
  await expect(flower).toContainText('内置花朵');
  await expect(grass).toBeHidden();
});
