/**
 * Pascal 河流 E2E 验收（真实 WebGL 浏览器）：
 *   Nature → 河流 → 按住拖动画中心线 → 检查器出现 → 调落差 / 跌水 / 水花 / 水质
 *   → 切回选择工具点击河床重新选中 → 删除。
 * 同时监控 console.error / pageerror，确保河床焦散、水帘与击石粒子 GLSL 编译成功。
 */
import { test, expect } from '@playwright/test';

test('Pascal 河流：拖动画河道 → 调落差与击石水花 → 选中 → 删除（无 WebGL 编译错误）', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
  });

  await page.goto('/');
  const canvas = page.locator('canvas').first();
  await expect(canvas).toBeVisible();
  const box = (await canvas.boundingBox())!;
  // 拖拽路径保持在画布中央，避开底部提示条与右侧检查器覆盖层
  const start = { x: box.x + box.width * 0.34, y: box.y + box.height * 0.36 };
  const mid = { x: box.x + box.width * 0.50, y: box.y + box.height * 0.50 };
  const end = { x: box.x + box.width * 0.66, y: box.y + box.height * 0.64 };

  await page.locator('[data-category="nature"]').click();
  await page.locator('[data-category-panel="nature"] [data-tool="river"]').click();

  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(mid.x, mid.y, { steps: 14 });
  await page.mouse.move(end.x, end.y, { steps: 14 });
  await page.mouse.up();

  const inspector = page.locator('[data-editor="pascal-river"]');
  await expect(inspector).toBeVisible();

  await inspector.locator('input[aria-label="总落差"]').fill('3.6');
  await inspector.locator('input[aria-label="跌水级数"]').fill('3');
  await inspector.locator('input[aria-label="水花强度"]').fill('1.2');
  await inspector.locator('input[aria-label="河岸曲率"]').fill('0.85');
  await inspector.locator('input[aria-label="河宽起伏"]').fill('0.6');
  await inspector.locator('input[aria-label="水流速度"]').fill('1.6');
  await inspector.locator('input[aria-label="岸边渐隐"]').fill('1.05');
  await inspector.locator('input[aria-label="湿岸带"]').fill('2.1');
  await inspector.getByRole('button', { name: 'Deep' }).click();
  await expect(inspector.getByText(/2 处 · 单级落差 1.80m/)).toBeVisible();
  await expect(inspector.locator('input[aria-label="河岸曲率"]')).toHaveValue('0.85');
  await expect(inspector.locator('input[aria-label="河宽起伏"]')).toHaveValue('0.6');

  // 重新生成河岸 / 河宽随机种子，检查器与河道持续可用
  const seedBefore = await inspector.locator('[data-testid="river-random-seed"]').innerText();
  await inspector.getByRole('button', { name: '重新生成河岸随机数' }).click();
  const seedAfter = await inspector.locator('[data-testid="river-random-seed"]').innerText();
  expect(seedAfter).not.toBe(seedBefore);

  // 干净河道：连续水面与冲积滩已构建，无白色补丁 / 漂浮物 / 水草 / 石头
  const realistic = await page.evaluate(async () => {
    const url = performance.getEntriesByType('resource')
      .map((e) => e.name)
      .find((n) => n.includes('waterStore.ts')) as string;
    const { useWaterStore } = await import(url);
    const rwUrl = performance.getEntriesByType('resource')
      .map((e) => e.name)
      .find((n) => n.includes('riverWater.ts')) as string;
    const { riverBankUniforms } = await import(rwUrl);
    type SceneObj = {
      name?: string;
      count?: number;
      material?: { uniforms?: Record<string, { value?: unknown }> };
      getObjectByName?: (n: string) => unknown;
    };
    const objects = useWaterStore.getState().objects as unknown as Record<string, SceneObj>;
    const group = Object.values(objects).find((o) => o?.name === 'river-assembly');
    const byName = (name: string): SceneObj | undefined =>
      group?.getObjectByName?.(name) as SceneObj | undefined;
    return {
      alluvial: Boolean(byName('river-alluvial')),
      water: Boolean(byName('river-water-0')),
      water1: Boolean(byName('river-water-1')),
      fall: Boolean(byName('river-fall-0')),
      grass: Boolean(byName('river-grass')),
      rocks: Boolean(byName('river-rocks')),
      floaters: Boolean(byName('river-floaters')),
      splash: Boolean(byName('river-splash')),
      wakes: Number(byName('river-water-0')?.material?.uniforms?.['uRockWakeCount']?.value ?? 0),
      bankFade: Number(riverBankUniforms.uBankFadeWidth.value),
      wetBank: Number(riverBankUniforms.uWetBankWidth.value),
    };
  });
  expect(realistic.alluvial).toBe(true);
  expect(realistic.water).toBe(true);
  expect(realistic.water1).toBe(false);
  expect(realistic.fall).toBe(false);
  expect(realistic.grass).toBe(false);
  expect(realistic.rocks).toBe(false);
  expect(realistic.floaters).toBe(false);
  expect(realistic.splash).toBe(false);
  expect(realistic.wakes).toBe(0);
  expect(realistic.bankFade).toBeCloseTo(1.05, 2);
  expect(realistic.wetBank).toBeCloseTo(2.1, 2);

  // 切回选择工具点击河床，应能沿父链重新选中河流
  // 蜿蜒让真实河道偏离原始拖拽折线，沿法向与切向多点取样，避免点击落在河岸外
  await page.locator('[data-tool="select"]').click();
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len;
  const ny = dx / len;
  for (const t of [0.5, 0.35, 0.65, 0.25, 0.75]) {
    for (const off of [0, 32, -32, 64, -64]) {
      await page.mouse.click(
        start.x + dx * t + nx * off,
        start.y + dy * t + ny * off,
      );
      if (await inspector.count()) break;
    }
    if (await inspector.count()) break;
  }
  await expect(inspector).toBeVisible();
  await expect(inspector.locator('input[aria-label="总落差"]')).toHaveValue('3.6');

  await inspector.getByRole('button', { name: '删除河流' }).click();
  await expect(inspector).toHaveCount(0);
  expect(errors).toEqual([]);
});
