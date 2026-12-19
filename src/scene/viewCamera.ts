/**
 * 2D 俯视正交相机与分屏视口的纯计算辅助（不依赖 WebGL，便于单测）：
 * - 正交相机永远从正上方俯视（+X 向右、+Z 向下），中心 (centerX, centerZ)，
 *   halfHeight 为纵向可视半高（米）；缩放只改 halfHeight；
 * - 分屏：左半屏 3D 透视、右半屏 2D 俯视；各半屏用独立宽高比计算投影。
 */
import type * as THREE from 'three';
import type { ViewMode } from '../types';

/** 2D 俯视正交相机的可视范围 */
export interface OrthoViewState {
  centerX: number;
  centerZ: number;
  /** 纵向可视半高（米） */
  halfHeight: number;
}

export const ORTHO_MIN_HALF_HEIGHT = 2;
export const ORTHO_MAX_HALF_HEIGHT = 80;
export const ORTHO_DEFAULT_HALF_HEIGHT = 12;
/** 正交相机高度（世界 Y）与裁剪面 */
export const ORTHO_CAMERA_Y = 120;
export const ORTHO_NEAR = 0.1;
export const ORTHO_FAR = 400;
/** 滚轮缩放系数 / 平移后夹取范围 */
const WHEEL_ZOOM_RATE = 0.0015;
const CENTER_LIMIT = 500;

export function clampOrthoHalfHeight(value: number): number {
  if (!Number.isFinite(value)) return ORTHO_DEFAULT_HALF_HEIGHT;
  return Math.min(ORTHO_MAX_HALF_HEIGHT, Math.max(ORTHO_MIN_HALF_HEIGHT, value));
}

/** 计算正交相机视锥（left / right / top / bottom） */
export function orthoFrustum(
  halfHeight: number,
  aspect: number,
): { left: number; right: number; top: number; bottom: number } {
  const hh = clampOrthoHalfHeight(halfHeight);
  const hw = hh * Math.max(1e-3, aspect);
  return { left: -hw, right: hw, top: hh, bottom: -hh };
}

/** 把正交相机摆到俯视姿态并刷新投影矩阵（俯视：屏幕上 = -Z，屏幕右 = +X） */
export function applyOrthoView(
  camera: THREE.OrthographicCamera,
  state: OrthoViewState,
  aspect: number,
  cameraY: number,
): void {
  const frustum = orthoFrustum(state.halfHeight, aspect);
  camera.left = frustum.left;
  camera.right = frustum.right;
  camera.top = frustum.top;
  camera.bottom = frustum.bottom;
  camera.near = ORTHO_NEAR;
  camera.far = ORTHO_FAR;
  camera.position.set(state.centerX, cameraY, state.centerZ);
  camera.up.set(0, 0, -1);
  camera.lookAt(state.centerX, 0, state.centerZ);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld(true);
}

/** 滚轮缩放：deltaY 向下滚（放大数字）→ 缩小视野（halfHeight 变小）；返回新的 halfHeight */
export function zoomOrthoHalfHeight(halfHeight: number, deltaY: number): number {
  const delta = Math.min(240, Math.max(-240, Number.isFinite(deltaY) ? deltaY : 0));
  return clampOrthoHalfHeight(halfHeight * Math.exp(delta * WHEEL_ZOOM_RATE));
}

/**
 * 2D 平移：拖拽 (dx, dy) 屏幕像素后新的视图中心（内容跟手）。
 * 屏幕右 = +X，屏幕下 = +Z，所以拖动时中心反向移动。
 */
export function panOrthoCenter(
  state: OrthoViewState,
  dx: number,
  dy: number,
  viewportHeight: number,
): { centerX: number; centerZ: number } {
  const h = Math.max(1, viewportHeight);
  const worldPerPixel = (2 * clampOrthoHalfHeight(state.halfHeight)) / h;
  const cx = Math.min(CENTER_LIMIT, Math.max(-CENTER_LIMIT, state.centerX - dx * worldPerPixel));
  const cz = Math.min(CENTER_LIMIT, Math.max(-CENTER_LIMIT, state.centerZ - dy * worldPerPixel));
  return { centerX: cx, centerZ: cz };
}

/** 分屏时左右两半的视口（设备无关的 CSS 像素，three 内部再乘 pixelRatio） */
export interface SplitViewport {
  leftWidth: number;
  rightWidth: number;
  rightX: number;
  aspect3d: number;
  aspect2d: number;
}

export function splitViewports(width: number, height: number): SplitViewport {
  const w = Math.max(2, Math.floor(width));
  const h = Math.max(1, Math.floor(height));
  const leftWidth = Math.max(1, Math.floor(w / 2));
  const rightWidth = Math.max(1, w - leftWidth);
  return {
    leftWidth,
    rightWidth,
    rightX: leftWidth,
    aspect3d: leftWidth / h,
    aspect2d: rightWidth / h,
  };
}

/** 当前视图模式是否需要渲染 3D / 2D 画面（分屏两者都要） */
export function viewModeLayers(mode: ViewMode): { perspective: boolean; ortho: boolean } {
  if (mode === '2d') return { perspective: false, ortho: true };
  if (mode === 'split') return { perspective: true, ortho: true };
  return { perspective: true, ortho: false };
}

/**
 * 指针是否落在正交 2D 视口内：
 * - 2D 全屏：整个画布；
 * - 分屏：右半边（与 splitViewports 的切分规则一致）；
 * - 3D：不命中。
 * viewportLeft 为画布在页面中的左边界，pointerX 为 page/client 横坐标。
 */
export function pointerInOrthoViewport(
  mode: ViewMode,
  pointerX: number,
  viewportLeft: number,
  viewportWidth: number,
): boolean {
  if (mode === '2d') return true;
  if (mode !== 'split' || viewportWidth <= 0) return false;
  return pointerX - viewportLeft >= Math.floor(viewportWidth / 2);
}

/** 指针所在渲染视口：画布内的像素矩形（左上原点）+ 是否使用正交相机 */
export interface PointerViewport {
  x: number;
  y: number;
  width: number;
  height: number;
  ortho: boolean;
}

/** 视口 + 为该视口渲染所用的相机（拾取与投影必须成对使用） */
export interface PointerCameraViewport extends PointerViewport {
  camera: THREE.Camera;
}

/**
 * 按视图模式与画布内坐标定位指针所在视口：
 * - 3D / 2D 全屏：整幅画布；
 * - 分屏：左半 3D、右半 2D（切分规则与 splitViewports 一致）。
 */
export function viewportAtPointer(
  mode: ViewMode,
  canvasWidth: number,
  canvasHeight: number,
  px: number,
): PointerViewport {
  const width = Math.max(1, canvasWidth);
  const height = Math.max(1, canvasHeight);
  if (mode === 'split') {
    const split = splitViewports(width, height);
    if (px >= split.rightX) {
      return {
        x: split.rightX,
        y: 0,
        width: split.rightWidth,
        height,
        ortho: true,
      };
    }
    return { x: 0, y: 0, width: split.leftWidth, height, ortho: false };
  }
  return { x: 0, y: 0, width, height, ortho: mode === '2d' };
}
