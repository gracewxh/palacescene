import * as THREE from 'three';
import type { ColorValue, Point2D } from '../types';
import { useEditorStore } from '../store/useEditorStore';

/** 漫游视高（米）：楼梯洞口起点按「站上台阶后眼高是否超过本层天花板」计算 */
export const EYE_H = 1.65;

/** 读取当前全局层高：显式传入（有限正数）优先，否则从 editor store 读取 */
export function resolveWallHeight(override?: number): number {
  if (typeof override === 'number' && Number.isFinite(override) && override > 0) return override;
  return useEditorStore.getState().wallHeight;
}

/** 楼层基准标高：层 1 = 0，层 2 = 层高，层 3 = 2 × 层高 … */
export function levelBaseY(level: number, wallHeight: number): number {
  return (Math.max(1, Math.floor(level)) - 1) * wallHeight;
}

/** 楼层号规整：非法值回 1 */
export function normalizeLevel(level: number | undefined): number {
  if (typeof level !== 'number' || !Number.isFinite(level)) return 1;
  return Math.max(1, Math.floor(level));
}

/** 把存档里的颜色值（0xRRGGBB 数字或 CSS 颜色字符串）转成 THREE.Color，非法时回退默认色 */
export function toColor(value: ColorValue | null | undefined, fallback: number): THREE.Color {
  const color = new THREE.Color(fallback);
  if (typeof value === 'number' && Number.isFinite(value)) {
    color.setHex(Math.max(0, Math.min(0xffffff, Math.floor(value))));
  } else if (typeof value === 'string' && value.trim().length > 0) {
    try {
      color.set(value.trim());
    } catch {
      // 非法颜色字符串：保持默认色，不让一个坏字段拖垮整个建模
    }
  }
  return color;
}

/** 两个平面点（x, z）之间的距离 */
export function planarDistance(a: Point2D, b: Point2D): number {
  return Math.hypot(b.x - a.x, b.z - a.z);
}

/** 点是否在 XZ 多边形内（射线法） */
export function pointInPolygon(x: number, z: number, pts: readonly Point2D[]): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i].x;
    const zi = pts[i].z;
    const xj = pts[j].x;
    const zj = pts[j].z;
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}
