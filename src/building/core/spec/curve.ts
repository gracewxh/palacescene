/**
 * 曲线求值（贝塞尔 / NURBS）与弧长重采样
 * ---------------------------------------------------------------------------
 * 纯函数，不依赖 React / three，可在 Node 里直接跑（`npm run diff:tilegrid`）。
 *
 * ## 为什么需要它
 *
 * `buildRooftile.__drawTileGrid` 把三条曲线（檐口 / 正身坡 / 侧边坡）作为**真实的
 * Curve 对象**交给几何节点 `BuildTileGrid`：`addBezierByPoints`（檐口 CCB 形态）
 * 或 `addCurveByPoints`（正身 / 侧边，NURBS `order_u=4` + `use_endpoint_u`）。
 * 节点组内部再 `Resample Curve` / `Curve to Points`（都是按**弧长**等分）。
 *
 * web 端只有 golden 给出的**控制点数组**，所以要自己走完「控制点 → 曲线 → 弧长」
 * 这两步，才能和 Blender 落在同一组网格点上。
 *
 * ## 口径
 *
 * - NURBS：knot 向量按 clamped 处理（端点重复 `order` 次），与
 *   `use_endpoint_u=True` 等价；`tile.ts` 的 `polylineLength` 也按这个约定取点。
 * - 采样密度 `perSeg` 指**每个控制点区间**的细分数；先把曲线拍成折线，
 *   再按弧长等分。折线化误差是 O(1/perSeg²)，24 段时 < 0.05 mm。
 */
import type { Triple } from './rafter';
import type { BezierTriple, TileCurveData } from './tile';

const sub = (a: Triple, b: Triple): Triple => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: Triple, b: Triple): Triple => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a: Triple, s: number): Triple => [a[0] * s, a[1] * s, a[2] * s];

/** 折线长度（米） */
export function polyLength(pts: readonly Triple[]): number {
  let s = 0;
  for (let i = 1; i < pts.length; i++) s += Math.hypot(...sub(pts[i], pts[i - 1]));
  return s;
}

/** 三次贝塞尔求值（de Casteljau） */
export function bezierAt(p0: Triple, h0: Triple, h1: Triple, p3: Triple, t: number): Triple {
  const u = 1 - t;
  const a = u * u * u;
  const b = 3 * u * u * t;
  const c = 3 * u * t * t;
  const d = t * t * t;
  return [
    a * p0[0] + b * h0[0] + c * h1[0] + d * p3[0],
    a * p0[1] + b * h0[1] + c * h1[1] + d * p3[1],
    a * p0[2] + b * h0[2] + c * h1[2] + d * p3[2],
  ];
}

/**
 * NURBS 求值（de Boor，clamped knot 向量）。
 *
 * `t ∈ [0,1]` 映射到 knot 区间 `[knots[order-1], knots[n]]`，
 * 与 Blender `use_endpoint_u=True` 的「曲线端点 = 首末控制点」一致。
 */
export function nurbsAt(ctrl: readonly Triple[], order: number, t: number): Triple {
  const n = ctrl.length;
  if (n === 0) return [0, 0, 0];
  if (n === 1) return ctrl[0];
  const p = Math.min(order - 1, n - 1);
  if (p === 0) return ctrl[0];
  // clamped knots：前 p+1 个 0，后 p+1 个 1，中间均匀
  const inner = n - p - 1;
  const knots: number[] = [];
  for (let i = 0; i <= p; i++) knots.push(0);
  for (let i = 1; i <= inner; i++) knots.push(i / (inner + 1));
  for (let i = 0; i <= p; i++) knots.push(1);

  const tMax = knots[n];
  const u = Math.min(Math.max(t, 0), 1) * tMax;
  // 找 span
  let k = p;
  while (k < n - 1 && u >= knots[k + 1]) k++;
  const d: Triple[] = [];
  for (let j = 0; j <= p; j++) d[j] = [...ctrl[k - p + j]] as Triple;
  for (let r = 1; r <= p; r++) {
    for (let j = p; j >= r; j--) {
      const i = k - p + j;
      const den = knots[i + p - r + 1] - knots[i];
      const a = den === 0 ? 0 : (u - knots[i]) / den;
      d[j] = add(mul(d[j - 1], 1 - a), mul(d[j], a));
    }
  }
  return d[p];
}

/**
 * 曲线 → 密集折线。
 *
 * - 有 `bezierPoints`（檐口 CCB 形态）走三次贝塞尔；
 * - 否则走 NURBS `order_u = 4`（正身坡线 / 侧边坡线）；
 * - 只有 2 个点的退化形态（悬山檐口）按直线处理。
 */
export function sampleCurve(c: TileCurveData, perSeg = 24): Triple[] {
  const bez = c.bezierPoints;
  if (bez && bez.length >= 2) {
    const out: Triple[] = [];
    for (let i = 0; i < bez.length - 1; i++) {
      const [p0, , h0] = bez[i];
      const [p3, h1] = bez[i + 1];
      for (let k = 0; k < perSeg; k++) out.push(bezierAt(p0, h0, h1, p3, k / perSeg));
    }
    out.push([...bez[bez.length - 1][0]] as Triple);
    return out;
  }
  const pts = c.curvePoints;
  if (pts.length === 0) return [];
  if (pts.length === 1) return [[...pts[0]] as Triple];
  if (pts.length === 2) {
    const out: Triple[] = [];
    for (let k = 0; k < perSeg; k++)
      out.push(add(mul(pts[0], 1 - k / perSeg), mul(pts[1], k / perSeg)));
    out.push([...pts[1]] as Triple);
    return out;
  }
  const total = (pts.length - 1) * perSeg;
  const out: Triple[] = [];
  for (let k = 0; k <= total; k++) out.push(nurbsAt(pts, 4, k / total));
  return out;
}

/**
 * 折线按**弧长**等分成 n 个点（含两端）。
 *
 * `Resample Curve`（Mode=Count）与 `Curve to Points`（Count）都是这个语义：
 * 不是按参数等分，而是按累计长度的等分点取。
 */
export function resampleByArc(pts: readonly Triple[], n: number): Triple[] {
  if (n <= 0) return [];
  if (pts.length === 0) return [];
  if (n === 1) return [[...pts[0]] as Triple];
  const acc: number[] = [0];
  for (let i = 1; i < pts.length; i++)
    acc.push(acc[i - 1] + Math.hypot(...sub(pts[i], pts[i - 1])));
  const total = acc[acc.length - 1];
  const out: Triple[] = [];
  let j = 0;
  for (let k = 0; k < n; k++) {
    const s = (total * k) / (n - 1);
    while (j < acc.length - 2 && acc[j + 1] < s) j++;
    const segLen = acc[j + 1] - acc[j];
    const w = segLen > 1e-12 ? (s - acc[j]) / segLen : 0;
    out.push(add(mul(pts[j], 1 - w), mul(pts[j + 1], w)));
  }
  return out;
}

/** 曲线 → 按弧长等分 n 点（`sampleCurve` + `resampleByArc` 的合并便捷入口） */
export function curveByArc(c: TileCurveData, n: number, perSeg = 24): Triple[] {
  return resampleByArc(sampleCurve(c, perSeg), n);
}

export type { Triple, BezierTriple };
