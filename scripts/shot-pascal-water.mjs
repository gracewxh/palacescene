/**
 * 目视验收：在真实 WebGL 浏览器中放置 Pascal 人工湖，切换湖底卵石与水预设并截图。
 * 用法：先启动 dev server（端口 5188），再 node scripts/shot-pascal-water.mjs
 */
import { chromium } from 'playwright';
import * as THREE from 'three';

const URL = process.env.E2E_BASE_URL ?? 'http://127.0.0.1:5188';
const OUT = process.argv[2] ?? 'screenshots/pascal-pool-check.png';

const browser = await chromium.launch({ channel: 'msedge', headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const errors = [];
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
page.on('console', (m) => {
  if (m.type() === 'error' || m.type() === 'warning') errors.push(`${m.type()}: ${m.text()}`);
});

await page.goto(URL);
const canvas = page.locator('canvas').first();
await canvas.waitFor({ state: 'visible' });

await page.locator('[data-category="build"]').click();
await page.locator('[data-category-panel="build"] [data-tool="pool"]').click();

const box = await canvas.boundingBox();
const camera = new THREE.PerspectiveCamera(55, box.width / box.height, 0.1, 8000);
camera.position.set(11, 9.5, 14);
camera.lookAt(0, 1, 0);
camera.updateMatrixWorld();
camera.updateProjectionMatrix();
const ndc = new THREE.Vector3(6, 0, 2).project(camera);
const px = box.x + ((ndc.x + 1) / 2) * box.width;
const py = box.y + ((1 - ndc.y) / 2) * box.height;
await page.mouse.click(px, py);

const inspector = page.locator('[data-editor="pascal-pool"]');
await inspector.waitFor({ state: 'visible' });
await inspector.locator('select[aria-label="湖底卵石"]').selectOption('blue-mosaic');
// 放大视角以便观察瓷砖 / 透明水面 / 焦散
await page.mouse.move(px, py);
for (let i = 0; i < 8; i += 1) await page.mouse.wheel(0, -180);
await page.waitForTimeout(700);
await page.screenshot({ path: OUT });
console.log('saved:', OUT);

// 天然湖：在同一页面下部下压盆地并按盆地蓄水
await page.locator('[data-panel="terrain"] [data-tmode="lower"]').count();
await page.reload();
await page.locator('canvas').first().waitFor({ state: 'visible' });
await page.locator('[data-category="build"]').click();
await page.locator('[data-category-panel="build"] [data-tool="terrain"]').click();
await page.locator('[data-panel="terrain"] [data-tmode="lower"]').click();
await page.locator('[aria-label="地形笔刷半径"]').fill('6');
await page.locator('[aria-label="地形笔刷强度"]').fill('0.5');
const toScreen = (x, y, z) => {
  const n = new THREE.Vector3(x, y, z).project(camera);
  return { x: box.x + ((n.x + 1) / 2) * box.width, y: box.y + ((1 - n.y) / 2) * box.height };
};
const a = toScreen(-8, 0, -8);
const b = toScreen(-7.6, 0, -8);
for (let i = 0; i < 3; i += 1) {
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 8 });
  await page.mouse.up();
}
await page.locator('[data-category="nature"]').click();
await page.locator('[data-category-panel="nature"] [data-tool="pond"]').click();
await page.mouse.click(a.x, a.y);
const pondInspector = page.locator('[data-editor="pascal-pond"]');
await pondInspector.waitFor({ state: 'visible' });
await pondInspector.getByRole('button', { name: process.env.POND_QUALITY ?? 'Deep' }).click();
await pondInspector.getByRole('button', { name: '石岸' }).click();
await pondInspector.getByRole('button', { name: '＋ 睡莲' }).click();
await page.mouse.move(a.x, a.y);
for (let i = 0; i < 6; i += 1) await page.mouse.wheel(0, -180);
await page.waitForTimeout(700);
const pondOut = OUT.replace(/\.png$/, '-pond.png');
await page.screenshot({ path: pondOut });
console.log('saved:', pondOut);
console.log('errors:', errors);
await browser.close();
