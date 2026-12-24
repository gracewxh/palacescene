/**
 * 楼梯洞口纯计算单测（原版 computeHoleStartDistance / computeStairHole / computeLHole 行为）：
 * - 洞起点按「站上台阶后眼高超过层高（WALL_H - EYE_H）」裁剪；
 * - 直跑：4 点矩形，两侧 4cm 余量、终点外延 5cm；
 * - L 型：6 点 L 形 / 退化成矩形 / 臂太短或无有效拐点时返回 null。
 */
import { describe, expect, it } from 'vitest';
import type { Point2D } from '../types';
import { EYE_H } from './shared';
import { splitLStair, type StairSplit } from './stairBuilder';
import {
  STAIR_HOLE_END_PAD,
  STAIR_HOLE_SIDE_PAD,
  computeHoleStartDistance,
  computeLHole,
  computeStairHole,
  computeStairHolePolygon,
  type StairHoleSource,
} from './stairHole';

function hasPoint(poly: Point2D[], x: number, z: number): boolean {
  return poly.some((p) => Math.abs(p.x - x) < 1e-6 && Math.abs(p.z - z) < 1e-6);
}

describe('stairHole 洞口计算', () => {
  it('洞起点：从台阶顶面 + 眼高超过层高的第一级起算；退化 / 极矮 / 首级即超高边界', () => {
    expect(EYE_H).toBe(1.65);
    expect(STAIR_HOLE_SIDE_PAD).toBe(0.04);
    expect(STAIR_HOLE_END_PAD).toBe(0.05);
    // 层高 2.5、13 级：rise=2.5/13，阈值 0.85 → 第 5 级（0 基 idx 4）起开洞
    expect(computeHoleStartDistance(0.25, 2.5 / 13, 13, 2.5)).toBeCloseTo(0.25 * 4, 6);
    // 10 级、rise=0.25：阈值 0.85 → idx 3
    expect(computeHoleStartDistance(0.5, 0.25, 10, 2.5)).toBeCloseTo(1.5, 6);
    // 层高 1.5（阈值负）→ 第一级即需要，从起点（startAt）开始
    expect(computeHoleStartDistance(0.5, 0.25, 10, 1.5)).toBe(0);
    expect(computeHoleStartDistance(0.5, 0.25, 10, 1.5, 1)).toBe(1);
    // 级高退化 → 整条都不需要（返回整段长度）
    expect(computeHoleStartDistance(0.5, 0, 10, 2.5)).toBeCloseTo(5, 6);
    // firstNeedIdx 超过总级数 → 整条都不需要
    expect(computeHoleStartDistance(0.5, 0.05, 10, 2.5)).toBeCloseTo(5, 6);
    // startAt 偏移会叠加到结果上
    expect(computeHoleStartDistance(0.25, 2.5 / 13, 13, 2.5, 1)).toBeCloseTo(2, 6);
  });

  it('直跑洞口：4 点矩形，起点按眼高裁剪，半宽 = 宽/2 + 0.04，终点外延 0.05', () => {
    const stair: StairHoleSource = {
      from: { x: 0, z: 0 },
      to: { x: 0, z: 3 },
      style: 'straight',
      width: 1,
      steps: 13,
    };
    const poly = computeStairHole(stair, 2.5);
    expect(poly).not.toBeNull();
    if (!poly) return;
    expect(poly).toHaveLength(4);
    const startZ = (3 / 13) * 4;
    const hw = 0.5 + 0.04;
    // 方向 +z：左法线 perp = (-1, 0)
    expect(poly[0].x).toBeCloseTo(-hw, 6);
    expect(poly[0].z).toBeCloseTo(startZ, 6);
    expect(poly[1].x).toBeCloseTo(-hw, 6);
    expect(poly[1].z).toBeCloseTo(3 + 0.05, 6);
    expect(poly[2].x).toBeCloseTo(hw, 6);
    expect(poly[2].z).toBeCloseTo(3 + 0.05, 6);
    expect(poly[3].x).toBeCloseTo(hw, 6);
    expect(poly[3].z).toBeCloseTo(startZ, 6);

    // 太短（< 0.1m）不开洞
    expect(computeStairHole({ ...stair, to: { x: 0, z: 0.05 } }, 2.5)).toBeNull();
    // 无 L 型拐点（两跑退化）返回 null，不退化成直跑洞口
    expect(
      computeStairHolePolygon(
        { from: { x: 0, z: 0 }, to: { x: 0, z: 3 }, style: 'L', width: 1, steps: 13 },
        2.5,
      ),
    ).toBeNull();
  });

  it('L 型洞口：第一跑需要洞的部分伸出平台 → 6 点 L 形', () => {
    const stair: StairHoleSource = {
      from: { x: 0, z: 0 },
      to: { x: 7, z: 7 },
      style: 'L',
      width: 1,
      steps: 13,
    };
    const split = splitLStair({ from: stair.from, to: stair.to, corner: null, steps: 13 });
    expect(split).not.toBeNull();
    if (!split) return;
    // 默认拐点 (7, 0)
    expect(split.corner).toEqual({ x: 7, z: 0 });
    const poly = computeLHole(stair, split, 2.5);
    expect(poly).not.toBeNull();
    if (!poly) return;
    expect(poly).toHaveLength(6);
    const w = 0.54;
    const L2 = 7 + 0.05;
    // sStart = -7 + startDist1(4) = -3 → 6 点坐标（方向无关，逐点核对）
    for (const [x, z] of [
      [4, -w],
      [7 + w, -w],
      [7 + w, L2],
      [7 - w, L2],
      [7 - w, w],
      [4, w],
    ]) {
      expect(hasPoint(poly, x, z)).toBe(true);
    }
    // 多边形的有向面积应为正（统一正向绕向）
    let area = 0;
    for (let i = 0; i < poly.length; i += 1) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      area += a.x * b.z - b.x * a.z;
    }
    expect(area).toBeGreaterThan(0);
  });

  it('L 型洞口：第一跑需要洞的部分落在平台内 → 退化成平台 + 第二跑矩形；臂太短返回 null', () => {
    const stair: StairHoleSource = {
      from: { x: 0, z: 0 },
      to: { x: 2, z: 5 },
      corner: { x: 2, z: 0 },
      style: 'L',
      width: 1,
      steps: 13,
    };
    const split: StairSplit | null = splitLStair({
      from: stair.from,
      to: stair.to,
      corner: stair.corner,
      steps: 13,
    });
    expect(split).not.toBeNull();
    if (!split) return;
    const poly = computeLHole(stair, split, 2.5);
    expect(poly).not.toBeNull();
    if (!poly) return;
    // 平台 + 第二跑：sStart >= -w
    expect(poly).toHaveLength(4);
    // 矩形覆盖平台（s ∈ [-w, w]）与第二跑（u ∈ [-w, d2 + pad]）
    for (const [s, u] of [
      [-0.54, -0.54],
      [0.54, -0.54],
      [0.54, 5.05],
      [-0.54, 5.05],
    ]) {
      // d1 沿 +s 指向 from（c→from 为 -x），d2 沿 +u 指向 to（c→to 为 +z）
      const x = 2 - s;
      const z = u;
      expect(hasPoint(poly, x, z)).toBe(true);
    }
    // 第一跑太短（d1 < 半宽 + 0.05）→ 返回 null
    const shortStair: StairHoleSource = {
      ...stair,
      corner: { x: 0.4, z: 0 },
    };
    const shortSplit = splitLStair({
      from: shortStair.from,
      to: shortStair.to,
      corner: shortStair.corner,
      steps: 13,
    });
    expect(shortSplit).not.toBeNull();
    if (shortSplit) expect(computeLHole(shortStair, shortSplit, 2.5)).toBeNull();
  });
});
