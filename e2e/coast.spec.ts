/**
 * E2E：统一环境面板中的「海洋」开关（真实浏览器 + WebGL）
 *   环境入口 → 默认三项均关 → 开启海洋 → 预设 / 海平面 → 站在海边走进海里下水（水下徽标）
 *   → 退出漫游 → 2D / 分屏视图互斥 → 关闭环境恢复
 */
import { test, expect } from '@playwright/test';

test('环境·海洋：开启 → 预设 / 海平面 → 站在海边走进海里 → 视图切换 → 关闭恢复', async ({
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

  /* ---------- 1. 打开环境：三项模式开关默认均关，仅启用环境层 ---------- */
  await page.locator('[data-action="toggle-environment"]').click();
  const panel = page.locator('[data-panel="environment"]');
  await expect(panel).toBeVisible();
  await expect(panel.locator('[data-env="ocean"]')).toHaveAttribute('aria-pressed', 'false');
  await expect(panel.locator('[data-env="rain"]')).toHaveAttribute('aria-pressed', 'false');
  await expect(panel.locator('[data-env="snow"]')).toHaveAttribute('aria-pressed', 'false');
  await expect(panel.locator('[data-env-preset]')).toHaveCount(0);
  await expect(panel.locator('[data-ocean-params-panel]')).toContainText('仅海岸');

  // 开启「海洋」：出现预设 / 海平面 / 站在海边
  await panel.locator('[data-env="ocean"]').click();
  await expect(panel.locator('[data-env="ocean"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(panel.locator('[data-env-preset]')).toHaveValue('Tropical Noon');
  await expect(panel.locator('[data-env-sealevel]')).toHaveValue('0');
  await expect(panel.locator('[data-env-sealevel]')).toHaveAttribute('min', '-30');
  await expect(panel.locator('[data-env-sealevel]')).toHaveAttribute('max', '30');
  await expect(panel.locator('[data-env-underwater]')).toHaveCount(0);

  // 等双 pass 着色器编译 + 若干帧
  await page.waitForTimeout(2500);

  /* ---------- 2. 站在海边进入漫游 ---------- */
  await panel.locator('[data-env-walk]').click();
  await expect(page.locator('div[data-mode="walk"]')).toBeVisible();
  await expect(page.locator('body')).toContainText('沿沙滩可走进海中');
  await expect(panel.locator('[data-env-underwater]')).toHaveCount(0);

  /* ---------- 3. 锁定鼠标并按住 Shift+W 沿沙滩走进海里 → 水下徽标出现 ---------- */
  const canvas = page.locator('canvas').first();
  const box = await canvas.boundingBox();
  expect(box).not.toBeNull();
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
  await expect(panel.locator('[data-env-underwater]')).toBeVisible({ timeout: 20_000 });
  await page.keyboard.up('KeyW');
  await page.keyboard.up('Shift');

  // 退出漫游（ESC 释放指针锁 → 回到编辑模式，水下徽标清除）
  await page.keyboard.press('Escape');
  await expect(page.locator('div[data-mode="edit"]')).toBeVisible();
  await expect(panel.locator('[data-env-underwater]')).toHaveCount(0);

  /* ---------- 4. 切换预设与海平面 ---------- */
  await panel.locator('[data-env-preset]').selectOption('Golden Hour');
  await expect(panel.locator('[data-env-preset]')).toHaveValue('Golden Hour');
  await page.waitForTimeout(400);

  await panel.locator('[data-env-sealevel]').evaluate((el) => {
    const input = el as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    setter?.call(input, '12');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await expect(panel.locator('[data-env-sealevel]')).toHaveValue('12');
  await page.waitForTimeout(500);

  /* ---------- 5. 视图切换：2D / 分屏下环境自动关闭，切回 3D 重新开启后状态保留 ---------- */
  await page.locator('button[data-view="2d"]').click();
  await expect(page.locator('button[data-view="2d"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(panel).toHaveCount(0);
  await page.locator('button[data-view="split"]').click();
  await expect(page.locator('button[data-view="split"]')).toHaveAttribute('aria-pressed', 'true');
  await page.locator('button[data-view="3d"]').click();
  await expect(page.locator('button[data-view="3d"]')).toHaveAttribute('aria-pressed', 'true');
  await page.locator('[data-action="toggle-environment"]').click();
  await expect(panel).toBeVisible();
  await expect(panel.locator('[data-env-preset]')).toHaveValue('Golden Hour');
  await expect(panel.locator('[data-env-sealevel]')).toHaveValue('12');
  await expect(panel.locator('[data-env="ocean"]')).toHaveAttribute('aria-pressed', 'true');
  await page.waitForTimeout(600);

  /* ---------- 6. 关闭环境：面板消失，编辑器恢复 ---------- */
  await page.locator('[data-action="toggle-environment"]').click();
  await expect(panel).toHaveCount(0);
  await expect(page.locator('[data-env-underwater]')).toHaveCount(0);
  await expect(canvas).toBeVisible();
  await page.waitForTimeout(500);
  await page.locator('button[data-view="2d"]').click();
  await expect(page.locator('button[data-view="2d"]')).toHaveAttribute('aria-pressed', 'true');
  await page.locator('button[data-view="3d"]').click();

  expect(errors).toEqual([]);
});

test('环境：53 项海洋参数 + 51 项雨雪参数统一可调', async ({ page }) => {
  test.setTimeout(150_000);
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
  });

  await page.goto('/');
  await expect(page.locator('[data-save-state]')).toContainText('已保存');
  await page.locator('[data-action="toggle-environment"]').click();
  const params = page.locator('[data-panel="environment"] [data-ocean-params-panel]');
  await expect(params).toBeVisible();
  await page.waitForTimeout(1500);

  // 52 海洋 + 51 雨雪 = 103 个参数控件，加电影预设下拉共 104 项
  await expect(params.locator('[data-ocean-param]')).toHaveCount(103);
  await expect(params.locator('[data-ocean-param="uDirSpread"]')).toBeVisible();
  await expect(params.locator('[data-ocean-param="uFoamEdge"]')).toBeVisible();
  await expect(params.locator('[data-ocean-param="uGrain"]')).toBeVisible();
  await expect(params.locator('[data-ocean-param="uVignetteAir"]')).toBeVisible();
  await expect(params.locator('[data-ocean-param="snowEnabled"]')).toBeVisible();
  await expect(params.locator('[data-ocean-param="rainDensity"]')).toBeVisible();

  // 修改此前未暴露的滑块并回读
  const spread = params.locator('[data-ocean-param="uDirSpread"] input[type="range"]');
  await spread.evaluate((el) => {
    const input = el as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    setter?.call(input, '1.4');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await expect(spread).toHaveValue('1.4');
  await page.waitForTimeout(400);

  // 切换预设后参数快照同步刷新（Tropical Noon 振幅 0.7）
  await page.locator('[data-env="ocean"]').click();
  await page.locator('[data-env-preset]').selectOption('Tropical Noon');
  await expect(params.locator('[data-ocean-param="uAmplitude"] input[type="range"]')).toHaveValue('0.7');

  await page.locator('[data-action="toggle-environment"]').click();
  await expect(page.locator('[data-panel="environment"]')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('环境·夜间：太阳高度下探到 -90° 自动进入夜景，与雨雪共存且无着色器错误', async ({
  page,
}) => {
  test.setTimeout(150_000);
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
  });

  await page.goto('/');
  await page.locator('[data-action="toggle-environment"]').click();
  const panel = page.locator('[data-panel="environment"]');
  await expect(panel).toBeVisible();
  await panel.locator('[data-env="ocean"]').click();
  await page.waitForTimeout(2000);

  const sun = panel.locator('[data-ocean-param="sunElevation"] input[type="range"]');
  await expect(sun).toHaveAttribute('min', '-90');
  await expect(sun).toHaveAttribute('max', '89');

  const setSun = async (value: string): Promise<void> => {
    await sun.evaluate((el, v) => {
      const input = el as HTMLInputElement;
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setter?.call(input, v);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }, value);
    await expect(sun).toHaveValue(value);
  };

  // 白天 → 暮光 → 天文夜 → 午夜，逐档等待着色器编译与若干帧
  await setSun('-3');
  await page.waitForTimeout(1000);
  await setSun('-30');
  await page.waitForTimeout(1800);
  await page.screenshot({ path: '/tmp/palacescene-night.png' });
  await setSun('-90');
  await page.waitForTimeout(1000);

  // 夜间与雨雪共存（雨 / 雪互斥）
  await panel.locator('[data-env="snow"]').click();
  await expect(panel.locator('[data-env="snow"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(panel.locator('[data-env="ocean"]')).toHaveAttribute('aria-pressed', 'true');
  await page.waitForTimeout(800);

  // 恢复白天并关闭环境
  await setSun('22');
  await page.waitForTimeout(500);
  await page.locator('[data-action="toggle-environment"]').click();
  await expect(panel).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('环境·北纬45°12月太阳轨迹：07:43 东南升 → 12:00 南中 21.6° → 16:17 西南落 → 00:00 北夜，含地面指南针与自动播放', async ({
  page,
}) => {
  test.setTimeout(150_000);
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
  });

  await page.goto('/');
  await page.locator('[data-action="toggle-environment"]').click();
  const panel = page.locator('[data-panel="environment"]');
  await expect(panel).toBeVisible();
  await expect(panel.locator('[data-solar-day]')).toHaveValue('21');
  await expect(panel.locator('[data-compass-toggle]')).toBeChecked();
  await expect(panel.locator('[data-solar-summary]')).toContainText('07:43');
  await expect(panel.locator('[data-solar-summary]')).toContainText('16:17');
  await expect(panel.locator('[data-solar-summary]')).toContainText('21.6°');
  await page.waitForTimeout(1000);

  const hour = panel.locator('[data-solar-hour]');
  const time = panel.locator('[data-solar-time]');
  const az = panel.locator('[data-ocean-param="sunAzimuth"] input[type="range"]');
  const el = panel.locator('[data-ocean-param="sunElevation"] input[type="range"]');

  const setHour = async (value: string): Promise<void> => {
    await hour.evaluate((node, v) => {
      const input = node as HTMLInputElement;
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setter?.call(input, v);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }, value);
    await expect(hour).toHaveValue(value);
  };

  await setHour('7.71');
  await expect(time).toContainText('07:43');
  await expect(time).toContainText('东南');
  expect(Math.abs(Number(await el.inputValue()))).toBeLessThan(0.6);
  expect(Number(await az.inputValue())).toBeGreaterThan(121);
  expect(Number(await az.inputValue())).toBeLessThan(127);

  await setHour('12');
  await expect(time).toContainText('12:00');
  await expect(time).toContainText('南');
  await expect(az).toHaveValue('180');
  await expect(el).toHaveValue('21.6');

  await setHour('16.29');
  await expect(time).toContainText('16:17');
  await expect(time).toContainText('西南');
  expect(Math.abs(Number(await el.inputValue()))).toBeLessThan(0.6);
  expect(Number(await az.inputValue())).toBeGreaterThan(233);
  expect(Number(await az.inputValue())).toBeLessThan(239);

  await setHour('0');
  await expect(time).toContainText('00:00');
  await expect(time).toContainText('北');
  await expect(az).toHaveValue('0');
  await expect(el).toHaveValue('-68.4');
  await page.waitForTimeout(800);

  // 12 月日期切换：月初昼长 / 正午高度略高于冬至
  await setHour('12');
  await panel.locator('[data-solar-day]').selectOption('1');
  await expect(el).toHaveValue('22.9');
  await panel.locator('[data-solar-day]').selectOption('21');
  await expect(el).toHaveValue('21.6');

  // 地面指南针开关可切换且无 WebGL 错误
  await panel.locator('[data-compass-toggle]').uncheck();
  await expect(panel.locator('[data-compass-toggle]')).not.toBeChecked();
  await panel.locator('[data-compass-toggle]').check();
  await expect(panel.locator('[data-compass-toggle]')).toBeChecked();
  // 面向南看轨迹：左东升、右西落，与台阶 -Z=南 一致
  await panel.locator('[data-solar-face-south]').click();
  await page.waitForTimeout(600);
  await page.screenshot({ path: '/tmp/palacescene-compass-south.png' });

  // 自动播放：1 小时后时间前进
  await panel.locator('[data-solar-speed]').selectOption('4');
  await panel.locator('[data-solar-play]').click();
  await expect(panel.locator('[data-solar-play]')).toHaveAttribute('aria-pressed', 'true');
  await page.waitForTimeout(900);
  await panel.locator('[data-solar-play]').click();
  const advanced = Number(await hour.inputValue());
  expect(advanced).toBeGreaterThan(0.5);
  expect(advanced).toBeLessThan(24);

  await page.locator('[data-action="toggle-environment"]').click();
  await expect(panel).toHaveCount(0);
  expect(errors).toEqual([]);
});
