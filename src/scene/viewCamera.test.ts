/**
 * 三视图（第 7 步 · 2）纯逻辑测试：
 * - 正交俯视相机视锥 / 缩放 / 平移 / 分屏视口 / 视图分层；
 * - applyOrthoView 把相机摆成俯视：屏幕右 = +X、屏幕下 = +Z（+Z 投影到 NDC 的 y 为负）。
 */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  applyOrthoView,
  clampOrthoHalfHeight,
  ORTHO_CAMERA_Y,
  ORTHO_DEFAULT_HALF_HEIGHT,
  ORTHO_MAX_HALF_HEIGHT,
  ORTHO_MIN_HALF_HEIGHT,
  orthoFrustum,
  panOrthoCenter,
  pointerInOrthoViewport,
  splitViewports,
  viewportAtPointer,
  viewModeLayers,
  zoomOrthoHalfHeight,
} from './viewCamera';

describe('viewCamera（2D 正交俯视 / 分屏）', () => {
  it('正交视锥按宽高比展开并夹取半高范围', () => {
    expect(orthoFrustum(10, 2)).toEqual({ left: -20, right: 20, top: 10, bottom: -10 });
    expect(orthoFrustum(10, 0.5)).toEqual({ left: -5, right: 5, top: 10, bottom: -10 });
    expect(clampOrthoHalfHeight(0.1)).toBe(ORTHO_MIN_HALF_HEIGHT);
    expect(clampOrthoHalfHeight(999)).toBe(ORTHO_MAX_HALF_HEIGHT);
    expect(clampOrthoHalfHeight(Number.NaN)).toBe(ORTHO_DEFAULT_HALF_HEIGHT);
  });

  it('滚轮缩放：向下滚缩小视野、向上滚放大视野，且不越界', () => {
    const zoomIn = zoomOrthoHalfHeight(12, -120);
    const zoomOut = zoomOrthoHalfHeight(12, 120);
    expect(zoomIn).toBeLessThan(12);
    expect(zoomOut).toBeGreaterThan(12);
    expect(zoomOrthoHalfHeight(12, 0)).toBe(12);
    expect(zoomOrthoHalfHeight(ORTHO_MIN_HALF_HEIGHT, -100000)).toBe(ORTHO_MIN_HALF_HEIGHT);
    expect(zoomOrthoHalfHeight(ORTHO_MAX_HALF_HEIGHT, 100000)).toBe(ORTHO_MAX_HALF_HEIGHT);
  });

  it('2D 平移：内容跟手（向右拖 → 中心 X 减小；向下拖 → 中心 Z 减小）', () => {
    const state = { centerX: 0, centerZ: 0, halfHeight: 10 };
    // 视口高 600、半高 10 → 每像素 20/600 米；右拖 60px → 中心左移 2m
    const panned = panOrthoCenter(state, 60, 60, 600);
    expect(panned.centerX).toBeCloseTo(-2, 6);
    expect(panned.centerZ).toBeCloseTo(-2, 6);
    // 拖拽不修改传入状态
    expect(state).toEqual({ centerX: 0, centerZ: 0, halfHeight: 10 });
  });

  it('分屏视口：左右等宽（奇数像素归右半），各自宽高比正确', () => {
    const split = splitViewports(801, 600);
    expect(split.leftWidth).toBe(400);
    expect(split.rightWidth).toBe(401);
    expect(split.rightX).toBe(400);
    expect(split.aspect3d).toBeCloseTo(400 / 600, 6);
    expect(split.aspect2d).toBeCloseTo(401 / 600, 6);
  });

  it('视图分层：3D 只画透视、2D 只画正交、分屏两者都画', () => {
    expect(viewModeLayers('3d')).toEqual({ perspective: true, ortho: false });
    expect(viewModeLayers('2d')).toEqual({ perspective: false, ortho: true });
    expect(viewModeLayers('split')).toEqual({ perspective: true, ortho: true });
  });

  it('指针所在视口：3D / 2D 全屏为整幅画布，分屏左半透视右半正交', () => {
    expect(viewportAtPointer('3d', 800, 600, 700)).toEqual({
      x: 0,
      y: 0,
      width: 800,
      height: 600,
      ortho: false,
    });
    expect(viewportAtPointer('2d', 800, 600, 700).ortho).toBe(true);
    expect(viewportAtPointer('split', 801, 600, 399)).toEqual({
      x: 0,
      y: 0,
      width: 400,
      height: 600,
      ortho: false,
    });
    expect(viewportAtPointer('split', 801, 600, 400)).toEqual({
      x: 400,
      y: 0,
      width: 401,
      height: 600,
      ortho: true,
    });
  });

  it('指针视口归属：2D 全屏命中、分屏仅右半命中、3D 不命中', () => {
    expect(pointerInOrthoViewport('2d', 10, 0, 800)).toBe(true);
    expect(pointerInOrthoViewport('3d', 700, 0, 800)).toBe(false);
    expect(pointerInOrthoViewport('split', 399, 0, 800)).toBe(false);
    expect(pointerInOrthoViewport('split', 400, 0, 800)).toBe(true);
    // 画布带页面偏移时同样按相对坐标切分
    expect(pointerInOrthoViewport('split', 499, 100, 800)).toBe(false);
    expect(pointerInOrthoViewport('split', 500, 100, 800)).toBe(true);
    expect(pointerInOrthoViewport('split', 10, 0, 0)).toBe(false);
  });

  it('applyOrthoView：相机在正上方俯视，+X 在屏幕右、+Z 在屏幕下', () => {
    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 100);
    applyOrthoView(camera, { centerX: 5, centerZ: -3, halfHeight: 10 }, 2, ORTHO_CAMERA_Y);
    expect(camera.position.x).toBe(5);
    expect(camera.position.y).toBe(ORTHO_CAMERA_Y);
    expect(camera.position.z).toBe(-3);
    expect(camera.left).toBe(-20);
    expect(camera.right).toBe(20);
    expect(camera.top).toBe(10);
    expect(camera.bottom).toBe(-10);

    const project = (x: number, z: number): THREE.Vector3 =>
      new THREE.Vector3(x, 0, z).project(camera);

    // 中心点 → NDC 原点
    const center = project(5, -3);
    expect(center.x).toBeCloseTo(0, 6);
    expect(center.y).toBeCloseTo(0, 6);
    // 画面右 = +X（半宽 20m）
    const right = project(15, -3); // 相对中心 +10m → NDC x = +0.5
    expect(right.x).toBeCloseTo(0.5, 6);
    expect(right.y).toBeCloseTo(0, 6);
    // 画面下 = +Z（半高 10m）：+Z 方向 → NDC y 为负
    const down = project(5, 2); // 相对中心 +5m
    expect(down.y).toBeCloseTo(-0.5, 6);
    expect(down.x).toBeCloseTo(0, 6);
    // 俯视：屏幕上方是 -Z
    const up = project(5, -8);
    expect(up.y).toBeCloseTo(0.5, 6);
  });
});
