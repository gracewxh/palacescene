/**
 * 楼梯洞口（楼板 / 天花板自动开洞）纯计算（原版 computeStairHole / computeLHole 迁移）。
 *
 * 约定：
 * - 洞口从「站上该级台阶后眼高（EYE_H）达到本层天花板」的那一级起算，直到楼梯终点外延 5cm；
 * - 两侧各留 4cm 余量（半宽 = 楼梯宽 / 2 + 0.04）；
 * - 直跑：一个 4 点矩形；L 型：单块 L 形 6 点多边形或退化成平台 + 第二跑的矩形（避免重叠孔洞三角化出错）；
 * - 坐标均为平面点 { x, z }（世界 x / z，单位米）。
 */
import type { Point2D, StairStyle } from '../types';
import { EYE_H } from './shared';
import { splitLStair, type StairSplit } from './stairBuilder';

/** 洞口两侧各留的余量（米） */
export const STAIR_HOLE_SIDE_PAD = 0.04;
/** 洞口在楼梯终点外延的长度（米） */
export const STAIR_HOLE_END_PAD = 0.05;

/** 计算楼梯洞口所需的最小输入字段 */
export interface StairHoleSource {
  from: Point2D;
  to: Point2D;
  corner?: Point2D | null;
  style?: StairStyle;
  width: number;
  steps: number;
}

/**
 * 从 startAt 处沿楼梯再走多远开始需要洞（级高为 0 时视作整条都不需要）。
 * 台阶顶面 + EYE_H ≥ 层高 → 台阶顶面 ≥ 层高 - EYE_H 的第一级（0 基）起开洞。
 */
export function computeHoleStartDistance(
  run: number,
  rise: number,
  steps: number,
  wallHeight: number,
  startAt = 0,
): number {
  if (!(rise > 1e-6)) return startAt + run * steps;
  const eyeThreshold = wallHeight - EYE_H;
  // 需要洞的第一级台阶索引（0 基）：使 (i+1)*rise ≥ eyeThreshold 的最小 i
  // 减 1e-9 消化浮点误差（0.85/0.17 这类整除数不该被 ceil 再抬一级）
  const firstNeedIdx = Math.ceil(eyeThreshold / rise - 1e-9) - 1;
  if (firstNeedIdx <= 0) return startAt;
  if (firstNeedIdx >= steps) return startAt + run * steps;
  return startAt + run * firstNeedIdx;
}

/** 直跑楼梯的洞口：从眼高超过天花板的那一级台阶前端开始，到楼梯终点外延 5cm */
export function computeStairHole(stair: StairHoleSource, wallHeight: number): Point2D[] | null {
  const dx = stair.to.x - stair.from.x;
  const dz = stair.to.z - stair.from.z;
  const L = Math.hypot(dx, dz);
  if (L < 0.1) return null;
  const dirx = dx / L;
  const dirz = dz / L;
  const perpx = -dirz;
  const perpz = dirx;
  const steps = Math.max(1, Math.round(stair.steps));
  const hw = stair.width / 2 + STAIR_HOLE_SIDE_PAD;
  const endPad = STAIR_HOLE_END_PAD;
  const run = L / steps;
  const rise = wallHeight / steps;
  const startDist = computeHoleStartDistance(run, rise, steps, wallHeight);
  if (startDist >= L) return null; // 整条楼梯都在天花板以下，不开洞
  const sx = stair.from.x + dirx * startDist;
  const sz = stair.from.z + dirz * startDist;
  const ex = stair.to.x + dirx * endPad;
  const ez = stair.to.z + dirz * endPad;
  return [
    { x: sx + perpx * hw, z: sz + perpz * hw },
    { x: ex + perpx * hw, z: ez + perpz * hw },
    { x: ex - perpx * hw, z: ez - perpz * hw },
    { x: sx - perpx * hw, z: sz - perpz * hw },
  ];
}

/**
 * L 型洞口：单块 L 形多边形（避免两个重叠孔洞三角化出错）。
 * 局部坐标：原点在 corner，s 轴沿 corner → from，u 轴沿 corner → to（两轴正交）。
 * 第一跑按「眼高 vs 天花板」裁剪起点；平台 + 第二跑全开。
 */
export function computeLHole(
  stair: StairHoleSource,
  split: StairSplit,
  wallHeight: number,
): Point2D[] | null {
  const w = stair.width / 2 + STAIR_HOLE_SIDE_PAD;
  const pad = STAIR_HOLE_END_PAD;
  const c = split.corner;
  const f = stair.from;
  const t = stair.to;
  const d1 = { x: (c.x - f.x) / split.d1, z: (c.z - f.z) / split.d1 };
  const d2 = { x: (t.x - c.x) / split.d2, z: (t.z - c.z) / split.d2 };
  const L1 = split.d1;
  const L2 = split.d2 + pad;
  // 两跑都得比洞口半宽长，否则 L 形轮廓会在拐角处自交
  if (L1 < w + 0.05 || L2 < w + 0.05) return null;

  const steps = Math.max(1, Math.round(stair.steps));
  // 两跑每级抬升相同（平台高度按 steps1 / steps 分配），统一用 wallHeight / steps
  const rise = wallHeight / steps;
  const run1 = L1 / split.steps1;
  const startDist1 = computeHoleStartDistance(run1, rise, split.steps1, wallHeight);
  // 第一跑「需要洞」那段在 s 轴上的起点（s = 0 在 corner，负方向朝 from）
  const sStart = -L1 + startDist1;

  const P = (s: number, u: number): Point2D => ({
    x: c.x + d1.x * s + d2.x * u,
    z: c.z + d1.z * s + d2.z * u,
  });

  let poly: Point2D[];
  if (sStart >= -w) {
    // 第一跑需要洞的那段完全落在平台投影内（含整条不需要洞）
    // → 洞退化成「平台 + 第二跑」一个矩形
    poly = [P(-w, -w), P(w, -w), P(w, L2), P(-w, L2)];
  } else {
    // 第一跑需要洞的部分伸出平台之外 → L 形 6 点轮廓（第一跑起点已裁到 sStart）
    poly = [
      P(sStart, -w), // 第一跑起点（左侧）
      P(w, -w), // 平台外侧远角
      P(w, L2), // 第二跑终点（右侧）
      P(-w, L2), // 第二跑终点（左侧）
      P(-w, w), // 平台内侧近角
      P(sStart, w), // 第一跑起点（右侧）
    ];
  }

  // 统一成正绕向（three 的 shape 反推时不吃亏，保险起见）
  let a2 = 0;
  for (let i = 0; i < poly.length; i += 1) {
    const p = poly[i];
    const q = poly[(i + 1) % poly.length];
    a2 += p.x * q.z - q.x * p.z;
  }
  return a2 < 0 ? poly.reverse() : poly;
}

/** 按楼梯样式分发出洞口多边形（直跑矩形 / L 型 L 形）；不需要开洞时返回 null */
export function computeStairHolePolygon(
  stair: StairHoleSource,
  wallHeight: number,
): Point2D[] | null {
  if (stair.style === 'L') {
    const split = splitLStair({
      from: stair.from,
      to: stair.to,
      corner: stair.corner ?? null,
      steps: Math.max(1, Math.round(stair.steps)),
    });
    if (!split) return null;
    return computeLHole(stair, split, wallHeight);
  }
  return computeStairHole(stair, wallHeight);
}
