/**
 * E2E 验收链路（真实浏览器 + WebGL）：
 *   打开编辑器 → Build/建墙（矩形房间）→ 开窗 → Ctrl+Z 撤销 → Ctrl+Shift+Z 重做 → 导出项目 .json
 *
 * 说明：页面没有任何测试专用后门，点击位置由初始相机参数（与 SceneManager 常量一致）
 * 把世界坐标投影成屏幕坐标得到，鼠标事件真实命中 canvas，走完整的
 * SceneManager → ToolManager → WallTool / WindowTool → sceneStore → 历史栈 → 导出 链路。
 */
import { test, expect, type Locator } from '@playwright/test';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';

/** 与 src/scene/SceneManager.ts 初始相机保持一致 */
const CAMERA_FOV = 55;
const CAMERA_NEAR = 0.1;
const CAMERA_FAR = 600;
const CAMERA_START = new THREE.Vector3(11, 9.5, 14);
const ORBIT_TARGET = new THREE.Vector3(0, 1, 0);

/** 把世界坐标投影为页面像素坐标（相机未拖动，初始视角固定） */
async function screenPoint(
  canvas: Locator,
  x: number,
  y: number,
  z: number,
): Promise<{ x: number; y: number }> {
  const box = await canvas.boundingBox();
  if (!box || box.width === 0 || box.height === 0) throw new Error('canvas 尚未完成布局');
  const camera = new THREE.PerspectiveCamera(
    CAMERA_FOV,
    box.width / box.height,
    CAMERA_NEAR,
    CAMERA_FAR,
  );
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

test('建墙 → 开窗 → 撤销 / 重做 → 导出 JSON', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
  });

  await page.goto('/');
  const canvas = page.locator('canvas').first();
  await expect(canvas).toBeVisible();
  // 首次启动会自动建一个项目并落盘 → 保存状态变为「已保存 HH:MM」
  await expect(page.locator('[data-save-state]')).toContainText('已保存');

  const undoBtn = page.locator('[aria-label="撤销"]');
  const redoBtn = page.locator('[aria-label="重做"]');
  await expect(undoBtn).toBeDisabled();
  await expect(redoBtn).toBeDisabled();

  /* ---------- 1. 建墙：Build → 建墙 → 矩形房间 → 两次对角点击 ---------- */
  await page.locator('button[data-category="build"]').click();
  const buildPanel = page.locator('[data-category-panel="build"]');
  await expect(buildPanel).toBeVisible();
  await buildPanel.locator('button[data-tool="wall"]').click();
  const wallPanel = page.locator('[data-panel="wall"]');
  await expect(wallPanel).toBeVisible();
  const rectBtn = wallPanel.locator('button[data-mode="rectangle"]');
  await rectBtn.click();
  await expect(rectBtn).toHaveAttribute('aria-pressed', 'true');

  for (const [x, z] of [
    [-3, 3],
    [3, -1],
  ] as const) {
    const point = await screenPoint(canvas, x, 0, z);
    await page.mouse.click(point.x, point.y);
  }
  await expect(undoBtn).toBeEnabled();
  await expect(undoBtn).toHaveAttribute('title', /建墙（矩形）/);
  await expect(redoBtn).toBeDisabled();

  /* ---------- 2. 开窗：切到开窗工具，点正面墙（z=3 外墙面）中部 ---------- */
  await buildPanel.locator('button[data-tool="window"]').click();
  const windowPoint = await screenPoint(canvas, 0, 1.35, 3.06);
  await page.mouse.click(windowPoint.x, windowPoint.y);
  await expect(undoBtn).toHaveAttribute('title', /放窗户/);
  await expect(redoBtn).toBeDisabled();

  /* ---------- 3. 撤销：Ctrl+Z 撤回开窗；Ctrl+Shift+Z 重做 ---------- */
  await page.keyboard.press('Control+z');
  await expect(undoBtn).toHaveAttribute('title', /建墙（矩形）/);
  await expect(redoBtn).toBeEnabled();
  await expect(redoBtn).toHaveAttribute('title', /放窗户/);

  await page.keyboard.press('Control+Shift+z');
  await expect(undoBtn).toHaveAttribute('title', /放窗户/);
  await expect(redoBtn).toBeDisabled();

  /* ---------- 4. 导出项目文件（.json）并校验内容 ---------- */
  await page.locator('[aria-label="设置"]').click();
  const exportItem = page
    .locator('[role="menu"][aria-label="设置菜单"]')
    .getByRole('menuitem', { name: '导出项目文件（.json）' });
  await expect(exportItem).toBeVisible();

  const [download] = await Promise.all([page.waitForEvent('download'), exportItem.click()]);
  expect(download.suggestedFilename()).toMatch(/\.json$/);
  const filePath = await download.path();
  expect(filePath).toBeTruthy();
  const data = JSON.parse(readFileSync(filePath as string, 'utf8')) as {
    format: string;
    version: number;
    walls: Array<{ windows: unknown[]; doors: unknown[] }>;
    slabs: unknown[];
  };

  expect(data.format).toBe('pascal-editor-project');
  expect(data.version).toBe(1);
  expect(data.walls).toHaveLength(4);
  expect(data.walls.reduce((n, wall) => n + wall.windows.length, 0)).toBe(1);
  expect(data.walls.reduce((n, wall) => n + wall.doors.length, 0)).toBe(0);
  // 闭合矩形同时生成楼板 + 天花板
  expect(data.slabs.length).toBeGreaterThanOrEqual(1);

  // 提示条（HintBar）也用 role="status"，这里限定带 aria-live 的 Toast
  await expect(page.locator('[role="status"][aria-live="polite"]')).toContainText('已导出 JSON');

  /* ---------- 5. 全程无运行时报错 ---------- */
  expect(errors).toEqual([]);
});

test('鼠标分工：右键拖动旋转、中键平移、滚轮缩放，左键拖动不旋转相机', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
  });

  await page.goto('/');
  const canvas = page.locator('canvas').first();
  await expect(canvas).toBeVisible();
  await expect(page.locator('[data-save-state]')).toContainText('已保存');
  await page.waitForTimeout(300);

  const box = await canvas.boundingBox();
  if (!box) throw new Error('canvas 尚未完成布局');
  const center = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  // 每次截图前把光标移回同一点：网格十字点阵随光标显示，归位后不干扰相机变化的对比
  const shotAtCenter = async (): Promise<Buffer> => {
    await page.mouse.move(center.x, center.y);
    await page.waitForTimeout(350);
    return canvas.screenshot();
  };
  const drag = async (
    button: 'left' | 'middle' | 'right',
    dx: number,
    dy: number,
  ): Promise<void> => {
    await page.mouse.move(center.x, center.y);
    await page.mouse.down({ button });
    for (let i = 1; i <= 8; i += 1) {
      await page.mouse.move(center.x + (dx * i) / 8, center.y + (dy * i) / 8);
    }
    await page.mouse.up({ button });
  };

  const initial = await shotAtCenter();

  // 左键拖动：编辑模式下左键归工具 / 绘图，相机保持不动（光标归位后画面逐字节一致）
  await drag('left', 140, 40);
  const afterLeft = await shotAtCenter();
  expect(afterLeft.equals(initial)).toBe(true);

  // 右键拖动：旋转视角
  await drag('right', -140, 30);
  const afterRight = await shotAtCenter();
  expect(afterRight.equals(afterLeft)).toBe(false);

  // 中键拖动：平移视角
  await drag('middle', 90, 40);
  const afterMiddle = await shotAtCenter();
  expect(afterMiddle.equals(afterRight)).toBe(false);

  // 滚轮：缩放视角
  await page.mouse.wheel(0, -360);
  const afterWheel = await shotAtCenter();
  expect(afterWheel.equals(afterMiddle)).toBe(false);

  expect(errors).toEqual([]);
});

test('建墙悬停预览：光标附近出现网格十字点阵、预览折线与实时长度标签', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
  });

  await page.goto('/');
  const canvas = page.locator('canvas').first();
  await expect(canvas).toBeVisible();
  await expect(page.locator('[data-save-state]')).toContainText('已保存');
  await page.waitForTimeout(300);

  // 切到 建墙 → 矩形房间（光标保持系统默认箭头，不用十字光标）
  await page.locator('button[data-category="build"]').click();
  const buildPanel = page.locator('[data-category-panel="build"]');
  await buildPanel.locator('button[data-tool="wall"]').click();
  await expect(canvas).toHaveCSS('cursor', 'default');
  const wallPanel = page.locator('[data-panel="wall"]');
  await wallPanel.locator('button[data-mode="rectangle"]').click();

  // 鼠标进入画布前没有网格点阵
  const before = await canvas.screenshot();
  const hover = await screenPoint(canvas, 0, 0, 0);
  await page.mouse.move(hover.x, hover.y);
  await page.waitForTimeout(300);
  const withDots = await canvas.screenshot();
  expect(withDots.equals(before)).toBe(false);

  // 落第一个角点后移动到对角方向：出现实时预览折线与长度标签
  const a = await screenPoint(canvas, -3, 0, 3);
  const b = await screenPoint(canvas, 3, 0, -1);
  await page.mouse.click(a.x, a.y);
  await expect(page.locator('[data-measure-label]')).toBeHidden();
  await page.mouse.move(b.x, b.y, { steps: 4 });
  const label = page.locator('[data-measure-label]');
  await expect(label).toBeVisible();
  await expect(label).toHaveText(/^\d+\.\d{2} m$/);

  // 第二个角点成墙：预览标签收起、4 段墙与楼板生成
  await page.mouse.click(b.x, b.y);
  await expect(label).toBeHidden();
  await expect(page.locator('[aria-label="撤销"]')).toHaveAttribute('title', /建墙（矩形）/);
  expect(errors).toEqual([]);
});

test('顶部面板不与导航栏叠压：层高、地形子菜单、属性面板、视图栏均在顶栏下方', async ({ page }) => {
  await page.goto('/');
  const canvas = page.locator('canvas').first();
  await expect(canvas).toBeVisible();
  await expect(page.locator('[data-save-state]')).toContainText('已保存');

  // 打开地形子面板（地形工具的子浮动菜单）
  await page.locator('button[data-category="build"]').click();
  await page
    .locator('[data-category-panel="build"]')
    .locator('button[data-tool="terrain"]')
    .click();
  await expect(page.locator('[data-panel="terrain"]')).toBeVisible();

  const nav = await page.locator('header').boundingBox();
  if (!nav) throw new Error('导航栏尚未完成布局');
  const navBottom = nav.y + nav.height;

  for (const selector of [
    '[data-panel="levels"]',
    '[data-panel="terrain"]',
    '[data-panel="inspector"]',
    '[aria-label="视图栏"]',
  ]) {
    const box = await page.locator(selector).boundingBox();
    if (!box) throw new Error(`${selector} 尚未完成布局`);
    expect(box.y).toBeGreaterThanOrEqual(navBottom + 4);
  }
});

test('切换分类时旧工具浮动子菜单消失：Build→地形→Nature', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('[data-save-state]')).toContainText('已保存');

  await page.locator('button[data-category="build"]').click();
  await page.locator('[data-category-panel="build"] [data-tool="terrain"]').click();
  await expect(page.locator('[data-panel="terrain"]')).toBeVisible();

  await page.locator('button[data-category="nature"]').click();
  await expect(page.locator('[data-category-panel="nature"]')).toBeVisible();
  await expect(page.locator('[data-panel="terrain"]')).toBeHidden();

  await page.locator('[data-category-panel="nature"] [data-tool="tree"]').click();
  await expect(page.locator('[data-panel="nature-tree"]')).toBeVisible();

  await page.locator('button[data-category="build"]').click();
  await expect(page.locator('[data-panel="nature-tree"]')).toBeHidden();
});

test('Build 浮动菜单：分段控件切换现代建筑 / 古代建筑', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('[data-save-state]')).toContainText('已保存');

  await page.locator('button[data-category="build"]').click();
  const buildPanel = page.locator('[data-category-panel="build"]');
  const segmented = buildPanel.locator('[aria-label="建筑体系"]');
  await expect(segmented).toBeVisible();
  await expect(segmented).toHaveAttribute('data-build-style', 'modern');
  await expect(segmented.locator('[data-build-style-option="modern"]')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(buildPanel.locator('[data-tool="wall"]')).toBeVisible();
  await expect(buildPanel.locator('[data-tool="building"]')).toBeHidden();

  await segmented.locator('[data-build-style-option="ancient"]').click();
  await expect(segmented).toHaveAttribute('data-build-style', 'ancient');
  await expect(buildPanel.locator('[data-tool="building"]')).toBeVisible();
  await expect(buildPanel.locator('[data-tool="building_decor"]')).toBeVisible();
  await expect(buildPanel.locator('[data-tool="building_step"]')).toBeVisible();
  await expect(buildPanel.locator('[data-tool="terrain"]')).toBeVisible();
  await expect(buildPanel.locator('[data-tool="wall"]')).toBeHidden();

  await segmented.locator('[data-build-style-option="modern"]').click();
  await expect(buildPanel.locator('[data-tool="wall"]')).toBeVisible();
  await expect(buildPanel.locator('[data-tool="building"]')).toBeHidden();
});

test('分屏右侧 2D：中键拖动平移、滚轮缩放，左侧 3D 仍由轨道相机控制', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
  });

  await page.goto('/');
  const canvas = page.locator('canvas').first();
  await expect(canvas).toBeVisible();
  await expect(page.locator('[data-save-state]')).toContainText('已保存');
  const splitBtn = page.locator('[aria-label="视图栏"] button[data-view="split"]');
  await splitBtn.click();
  await expect(splitBtn).toHaveAttribute('aria-pressed', 'true');
  await page.waitForTimeout(300);

  const box = await canvas.boundingBox();
  if (!box) throw new Error('canvas 尚未完成布局');
  const left = { x: box.x + box.width * 0.25, y: box.y + box.height / 2 };
  const right = { x: box.x + box.width * 0.75, y: box.y + box.height / 2 };
  // 截图前移出画布收起网格点阵：否则左侧 3D 相机变化会改变点阵世界落点，连带影响右半截图
  const shot = async (half: 'left' | 'right'): Promise<Buffer> => {
    await page.mouse.move(box.x + box.width / 2, box.y - 8);
    await page.waitForTimeout(350);
    return page.screenshot({
      clip: {
        x: half === 'left' ? box.x : box.x + box.width / 2,
        y: box.y,
        width: box.width / 2,
        height: box.height,
      },
    });
  };
  const drag = async (from: { x: number; y: number }, dx: number, dy: number): Promise<void> => {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down({ button: 'middle' });
    for (let i = 1; i <= 8; i += 1) {
      await page.mouse.move(from.x + (dx * i) / 8, from.y + (dy * i) / 8);
    }
    await page.mouse.up({ button: 'middle' });
  };

  const r0 = await shot('right');
  const l0 = await shot('left');

  // 右侧中键拖动：只平移 2D 正交相机，左侧 3D 保持不变
  await drag(right, 90, 60);
  const r1 = await shot('right');
  const l1 = await shot('left');
  expect(r1.equals(r0)).toBe(false);
  expect(l1.equals(l0)).toBe(true);

  // 右侧滚轮：只缩放 2D 正交相机，不带动左侧透视相机
  await page.mouse.move(right.x, right.y);
  await page.mouse.wheel(0, -240);
  const r2 = await shot('right');
  const l2 = await shot('left');
  expect(r2.equals(r1)).toBe(false);
  expect(l2.equals(l1)).toBe(true);

  // 左侧中键拖动仍归 OrbitControls：3D 变化，2D 不变
  await drag(left, 110, 40);
  const l3 = await shot('left');
  const r3 = await shot('right');
  expect(l3.equals(l2)).toBe(false);
  expect(r3.equals(r2)).toBe(true);

  expect(errors).toEqual([]);
});

test('分屏右半 2D 视图绘图：点击落点与世界坐标一致，不再偏移半个视口', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
  });

  await page.goto('/');
  const canvas = page.locator('canvas').first();
  await expect(canvas).toBeVisible();
  await expect(page.locator('[data-save-state]')).toContainText('已保存');
  await page.locator('[aria-label="视图栏"] button[data-view="split"]').click();
  await page.waitForTimeout(300);

  await page.locator('button[data-category="build"]').click();
  const buildPanel = page.locator('[data-category-panel="build"]');
  await buildPanel.locator('button[data-tool="wall"]').click();
  const wallPanel = page.locator('[data-panel="wall"]');
  const rectBtn = wallPanel.locator('button[data-mode="rectangle"]');
  await rectBtn.click();
  await expect(rectBtn).toHaveAttribute('aria-pressed', 'true');

  const box = await canvas.boundingBox();
  if (!box) throw new Error('canvas 尚未完成布局');
  const leftWidth = Math.floor(box.width / 2);
  const rightWidth = box.width - leftWidth;
  const halfHeight = 12; // ORTHO_DEFAULT_HALF_HEIGHT
  const point2d = (x: number, z: number): { x: number; y: number } => ({
    x: box.x + leftWidth + (x / (halfHeight * (rightWidth / box.height)) / 2 + 0.5) * rightWidth,
    y: box.y + (z / halfHeight / 2 + 0.5) * box.height,
  });

  // 在 2D 俯视右半屏点击 (-4,-2) 与 (2,4) 两个对角点
  const a = point2d(-4, -2);
  const b = point2d(2, 4);
  await page.mouse.click(a.x, a.y);
  await page.mouse.move(b.x, b.y, { steps: 4 });
  await expect(page.locator('[data-measure-label]')).toBeVisible();
  await page.mouse.click(b.x, b.y);
  await expect(page.locator('[aria-label="撤销"]')).toHaveAttribute('title', /建墙（矩形）/);

  // 导出项目并核对墙体坐标：没有视口换算时会整体偏移半个视口宽度
  await page.locator('[aria-label="设置"]').click();
  const exportItem = page
    .locator('[role="menu"][aria-label="设置菜单"]')
    .getByRole('menuitem', { name: '导出项目文件（.json）' });
  const [download] = await Promise.all([page.waitForEvent('download'), exportItem.click()]);
  const filePath = await download.path();
  expect(filePath).toBeTruthy();
  const data = JSON.parse(readFileSync(filePath as string, 'utf8')) as {
    walls: Array<{ a: { x: number; z: number }; b: { x: number; z: number } }>;
  };
  expect(data.walls).toHaveLength(4);
  const xs = data.walls.flatMap((w) => [w.a.x, w.b.x]);
  const zs = data.walls.flatMap((w) => [w.a.z, w.b.z]);
  expect(Math.min(...xs)).toBeCloseTo(-4, 1);
  expect(Math.max(...xs)).toBeCloseTo(2, 1);
  expect(Math.min(...zs)).toBeCloseTo(-2, 1);
  expect(Math.max(...zs)).toBeCloseTo(4, 1);

  expect(errors).toEqual([]);
});
