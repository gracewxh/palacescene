/**
 * 翼角小连檐 —— 源码 `buildRoof.__buildCornerRafterEave`（v0.7.1 装在 Blender 5.3 里那份）
 * ---------------------------------------------------------------------------
 * 不是资产：一件 **1.5DK × 1.8DK 的矩形截面沿翼角参考线扫掠** 出来的板条，
 * 贴在翼角椽头下皮，把四角的椽头连起来，与正身里口木同断面、同标高。
 *
 * ## 真值口径（`scripts/blender/probe-corner-eave.py` 量出来的，不是读源码猜的）
 *
 * 源码把 bevel 截面做成一张 `primitive_plane_add(size=1)`（即 −0.5..0.5 见方）再
 * `scale=(width,height,0)`，然后 `translate(value=offset)`，`offset` 来自数据层
 * `corner_rafter_curve.offset` = **(宽/2, 高/2, 0)** —— 于是截面正好铺成
 * `[0,w] × [0,h]`，原点落在「下皮外沿」，也就是翼角参考线本身。
 *
 * 截面在曲线标架里的朝向实测（三间庑殿带月台，68 顶点全部拟合，最大残差 0.3 mm）：
 *   - 切向 `T` = 贝塞尔导数；
 *   - 局部 X 轴 `N = normalize(T × Zup)`，局部 Y 轴 `B = N × T`（起点处 T=+X → N=−Y、B=+Z）；
 *   - 两轴整体绕 `T` 转 **φ = −tilt**（`tilt` 就是 golden 里 `corner_rafter_curve.tilt`，
 *     源码 `CurveTilt = −檐椽 rotation.y`）。少这一次旋转，板条会随屋面坡度歪掉。
 *
 * ## 四角怎么铺
 *
 * golden 每个转角只给**半边**曲线，另一半靠 `diagonal_*` 做一次「绕角点翻面」：
 * 先 `diagMirrorPoint` 出同一角的另一坡，再按 `mirror_axis` 做 X/Y 轴镜像出四角，
 * 合计 2 × 4 = 8 件（每角前后坡各一件，在角梁处对接）。这与 `corner_rafter` 的
 * 铺法一致（`Stage.tsx` 里同一套 `diagSpec` + 符号镜像）。
 *
 * 反射会翻手性，三角形绕序要跟着翻，否则光照是反的（正面看发黑）。
 */
import { BufferAttribute, BufferGeometry } from 'three';
import { bisectArrays } from './bisect';
import type { RafterItem } from '../core/spec/rafter';
import { diagMirrorPoint, diagSpec, up, type Triple3 } from './geom';

/** 截面宽（DK）：源码 `con.LIKOUMU_Y = FLYRAFTER_H` */
export const LIKOUMU_Y_DK = 1.5;
/** 截面高（DK）：源码 `con.LIKOUMU_H = 1.8`（一飞椽 + 一望板，略作减少以免穿模） */
export const LIKOUMU_H_DK = 1.8;

/** 源码 `eaveCurveData.resolution_u = 16` → 采样 17 环 */
export const CORNER_EAVE_RINGS = 17;

type Bez = [Triple3, Triple3, Triple3, Triple3];

const sub = (a: Triple3, b: Triple3): Triple3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: Triple3, b: Triple3): Triple3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a: Triple3, s: number): Triple3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: Triple3, b: Triple3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Triple3, b: Triple3): Triple3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const norm = (a: Triple3): Triple3 | null => {
  const l = Math.hypot(a[0], a[1], a[2]);
  if (!(l > 1e-12)) return null;
  return [a[0] / l, a[1] / l, a[2] / l];
};

/** 三次贝塞尔取点（源码 `spline.bezier_points` 的两点，4 个控制点直接代） */
function bezPoint(b: Bez, t: number): Triple3 {
  const u = 1 - t;
  const w0 = u * u * u;
  const w1 = 3 * u * u * t;
  const w2 = 3 * u * t * t;
  const w3 = t * t * t;
  return [
    w0 * b[0][0] + w1 * b[1][0] + w2 * b[2][0] + w3 * b[3][0],
    w0 * b[0][1] + w1 * b[1][1] + w2 * b[2][1] + w3 * b[3][1],
    w0 * b[0][2] + w1 * b[1][2] + w2 * b[2][2] + w3 * b[3][2],
  ];
}

/** 导数（切向未归一化） */
function bezTangent(b: Bez, t: number): Triple3 {
  const u = 1 - t;
  const d0 = 3 * u * u;
  const d1 = 6 * u * t;
  const d2 = 3 * t * t;
  return [
    d0 * (b[1][0] - b[0][0]) + d1 * (b[2][0] - b[1][0]) + d2 * (b[3][0] - b[2][0]),
    d0 * (b[1][1] - b[0][1]) + d1 * (b[2][1] - b[1][1]) + d2 * (b[3][1] - b[2][1]),
    d0 * (b[1][2] - b[0][2]) + d1 * (b[2][2] - b[1][2]) + d2 * (b[3][2] - b[2][2]),
  ];
}

/**
 * 沿翼角参考线扫掠出 17 个矩形环（Blender 坐标，未镜像）。
 *
 * 环的 4 个角依次是：曲线点（下皮外沿）→ +N·宽 → +N·宽 +B·高 → +B·高。
 * 与源码 bevel 平面 `[0,w]×[0,h]` 同序，法线朝外靠绕序保证。
 */
export function cornerEaveRings(it: RafterItem, dk: number): Triple3[][] | null {
  const cp = it.curve_points as Triple3[] | undefined;
  if (!cp || cp.length < 4) return null;
  const bez = [cp[0], cp[1], cp[2], cp[3]] as Bez;
  const w = LIKOUMU_Y_DK * dk;
  const h = LIKOUMU_H_DK * dk;
  const phi = -(it.tilt ?? 0);
  const cosP = Math.cos(phi);
  const sinP = Math.sin(phi);

  const rings: Triple3[][] = [];
  for (let i = 0; i < CORNER_EAVE_RINGS; i++) {
    const t = i / (CORNER_EAVE_RINGS - 1);
    const p = bezPoint(bez, t);
    // 起点控制柄与自身重合（源码 `handle_left = handle_right = pStart`），
    // t=0 处导数为零 —— 退回小步长差分，否则环 0 的切向会是 NaN。
    const T =
      norm(bezTangent(bez, t)) ??
      norm(sub(bezPoint(bez, Math.min(1, t + 1e-3)), bezPoint(bez, Math.max(0, t - 1e-3))));
    if (!T) return null;
    // 起点切向可能与 Z 平行（陡坡收头），此时退回 X 轴做参考
    const n0 = norm(cross(T, [0, 0, 1])) ?? norm(cross(T, [1, 0, 0]));
    if (!n0) return null;
    const b0 = cross(n0, T);
    // 绕切线转 φ = −tilt：把「竖直/水平」转到屋面坡度上
    const N = add(mul(n0, cosP), mul(b0, sinP));
    const B = add(mul(n0, -sinP), mul(b0, cosP));
    rings.push([p, add(p, mul(N, w)), add(p, add(mul(N, w), mul(B, h))), add(p, mul(B, h))]);
  }
  return rings;
}

/** 环序列 → 管体三角形（Blender 坐标，未裁、未镜像；绕序统一由法线修正兜底） */
function tubeArrays(rings: Triple3[][]): { pos: number[]; idx: number[] } {
  const pos: number[] = [];
  for (const r of rings) for (const p of r) pos.push(p[0], p[1], p[2]);
  const idx: number[] = [];
  const at = (r: number, k: number) => r * 4 + (k % 4);
  for (let r = 0; r + 1 < rings.length; r++) {
    for (let k = 0; k < 4; k++) {
      const a = at(r, k);
      const b = at(r, k + 1);
      const c = at(r + 1, k + 1);
      const d = at(r + 1, k);
      idx.push(a, b, c, a, c, d);
    }
  }
  const L = (rings.length - 1) * 4;
  idx.push(0, 1, 2, 0, 2, 3); // 起端封口
  idx.push(L, L + 2, L + 1, L, L + 3, L + 2); // 末端封口
  return { pos, idx };
}

/** 一件（已镜像到位）的环 + 三角形绕序是否需要翻转 */
export type CornerEaveForm = { rings: Triple3[][]; flip: boolean };

/**
 * 小连檐的 8 件（每角前后坡各一）：`diagonal_*` 翻出同一角的另一坡，
 * 再按 `mirror_axis` 做 X/Y 镜像出四角。
 *
 * 这里给的是**未裁**的环，裁切在 `buildCornerEaveGeometry` 里做（源码
 * `addModifierMirror(use_bisect=True)`：两半都在对角平面上切齐再合并）。
 * 单独导出是为了自检能按件核「每个三角形都朝外」。
 */
export function cornerEaveForms(it: RafterItem, dk: number): CornerEaveForm[] | null {
  const rings = cornerEaveRings(it, dk);
  if (!rings) return null;
  const dg = diagSpec(it);
  const mx = it.mirror_axis?.[0] ?? false;
  const my = it.mirror_axis?.[1] ?? false;
  const reflect = (rs: Triple3[][]): Triple3[][] =>
    rs.map((r) => r.map((p) => diagMirrorPoint(p, dg!.c, dg!.phi)));

  const bases: { rings: Triple3[][]; flip: boolean }[] = [{ rings, flip: false }];
  if (dg) bases.push({ rings: reflect(rings), flip: true });

  const out: CornerEaveForm[] = [];
  for (const f of bases) {
    for (const sx of mx ? [1, -1] : [1]) {
      for (const sy of my ? [1, -1] : [1]) {
        out.push({
          rings: f.rings.map((r) => r.map((p): Triple3 => [p[0] * sx, p[1] * sy, p[2]])),
          flip: f.flip !== sx * sy < 0,
        });
      }
    }
  }
  return out;
}

/**
 * 生成小连檐几何（**世界坐标，three 的 Y-up**，8 件已合并成一个 geometry）。
 *
 * 与源码一样走两刀：
 *  1. **对角裁**：每件沿对角平面切齐（`use_bisect`），两坡在角梁处平口对接，
 *     不切的话两件会各多出 ~6cm、在角上顶出一个 V 形缺口；
 *  2. **轴镜像**：裁完再按 `mirror_axis` 复制到四角（`use_merge` 的效果由「平口重合」体现）。
 *
 * @param it `corner_rafter_curve` 件（要 `curve_points` / `tilt` / `mirror_axis` / `diagonal_*`）
 * @param dk 斗口
 */
export function buildCornerEaveGeometry(it: RafterItem, dk: number): BufferGeometry | null {
  const rings = cornerEaveRings(it, dk);
  if (!rings) return null;

  const dg = diagSpec(it);
  const mx = it.mirror_axis?.[0] ?? false;
  const my = it.mirror_axis?.[1] ?? false;
  const { pos: rawPos, idx: rawIdx } = tubeArrays(rings);

  /** 对角平面：`diagMirrorPoint` 是绕 (c,φ) 这条线的翻面，法向 = 线方向的 90° */
  const plane = dg ? { co: dg.c, no: [-Math.sin(dg.phi), Math.cos(dg.phi), 0] as Triple3 } : null;

  const pieces: {
    pos: number[];
    idx: number[];
    centers: Triple3[];
    tangents: Triple3[];
  }[] = [];

  /** 每环的切向（环平面法向，three 坐标）：相邻两角连线叉积 */
  const tangentsOf = (rs: Triple3[][]): Triple3[] =>
    rs.map((r, i) => {
      const a = sub(r[1], r[0]);
      const b = sub(r[3], r[0]);
      const t = norm(cross(a, b)) ?? [0, 1, 0];
      // 统一朝 +t 方向（相邻环一致），避免正负跳变影响径向投影
      if (i > 0) {
        const prev = rs[i - 1];
        const d = sub(r[0], prev[0]);
        if (dot(t, d) < 0) return mul(t, -1);
      }
      return t;
    });
  const centersOf = (rs: Triple3[][]) =>
    rs.map((r) => {
      const c: Triple3 = [0, 0, 0];
      for (const p of r) for (let i = 0; i < 3; i++) c[i] += p[i] / 4;
      return c;
    });

  if (plane) {
    // 原件留对角平面的正侧；镜像件先翻面、再留负侧 —— 两件在平面上平口对接
    const refl: number[] = [];
    for (let i = 0; i < rawPos.length; i += 3) {
      const p = diagMirrorPoint([rawPos[i], rawPos[i + 1], rawPos[i + 2]], dg!.c, dg!.phi);
      refl.push(p[0], p[1], p[2]);
    }
    const A = bisectArrays({ pos: rawPos, idx: rawIdx }, plane, true, { normalizeNormal: true });
    const B = bisectArrays({ pos: refl, idx: rawIdx }, plane, false, { normalizeNormal: true });
    if (A)
      pieces.push({
        pos: A.pos,
        idx: A.idx,
        centers: centersOf(rings),
        tangents: tangentsOf(rings),
      });
    if (B) {
      const dr = rings.map((r) => r.map((p) => diagMirrorPoint(p, dg!.c, dg!.phi)));
      pieces.push({
        pos: B.pos,
        idx: B.idx,
        centers: centersOf(dr),
        tangents: tangentsOf(dr),
      });
    }
  } else {
    pieces.push({
      pos: rawPos,
      idx: rawIdx,
      centers: centersOf(rings),
      tangents: tangentsOf(rings),
    });
  }

  const pos: number[] = [];
  const nrm: number[] = [];

  /**
   * 非索引三角形：法线用世界坐标算，再按**径向**（重心 − 最近环心，去掉切向分量）
   * 修正朝向。直接用「重心 − 环心」不行 —— 环间距 12cm、断面只有 6cm，
   * 那个向量里切向分量占大头，会把正负判反。
   */
  const emitTri = (a: Triple3, b: Triple3, c: Triple3, centers: Triple3[], tangents: Triple3[]) => {
    const T: Triple3[] = [up(a[0], a[1], a[2]), up(b[0], b[1], b[2]), up(c[0], c[1], c[2])];
    const e1 = sub(T[1], T[0]);
    const e2 = sub(T[2], T[0]);
    let n = norm(cross(e1, e2)) ?? [0, 1, 0];
    const g: Triple3 = [
      (T[0][0] + T[1][0] + T[2][0]) / 3,
      (T[0][1] + T[1][1] + T[2][1]) / 3,
      (T[0][2] + T[1][2] + T[2][2]) / 3,
    ];
    let bi = 0;
    let bd = Infinity;
    centers.forEach((cc, i) => {
      const d = (g[0] - cc[0]) ** 2 + (g[1] - cc[1]) ** 2 + (g[2] - cc[2]) ** 2;
      if (d < bd) {
        bd = d;
        bi = i;
      }
    });
    const cDir = sub(g, centers[bi]);
    const tDir = tangents[bi];
    const radial = sub(cDir, mul(tDir, dot(cDir, tDir)));
    // 端封口的重心几乎落在轴线上，径向退化 → 保持构造时的朝向
    if (Math.hypot(radial[0], radial[1], radial[2]) > 1e-3 && dot(n, radial) < 0) n = mul(n, -1);
    for (const p of T) {
      pos.push(p[0], p[1], p[2]);
      nrm.push(n[0], n[1], n[2]);
    }
  };

  for (const piece of pieces) {
    for (const sx of mx ? [1, -1] : [1]) {
      for (const sy of my ? [1, -1] : [1]) {
        // 环心/切线在 Blender 系里做符号镜像，再和顶点一起 up() 到 three
        const centers = piece.centers.map((c): Triple3 => up(c[0] * sx, c[1] * sy, c[2]));
        const tangents = piece.tangents.map((t): Triple3 => up(t[0] * sx, t[1] * sy, t[2]));
        const at = (i: number): Triple3 => [
          piece.pos[i * 3] * sx,
          piece.pos[i * 3 + 1] * sy,
          piece.pos[i * 3 + 2],
        ];
        for (let t = 0; t < piece.idx.length; t += 3) {
          emitTri(at(piece.idx[t]), at(piece.idx[t + 1]), at(piece.idx[t + 2]), centers, tangents);
        }
      }
    }
  }

  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('normal', new BufferAttribute(new Float32Array(nrm), 3));
  g.computeBoundingSphere();
  return g;
}
