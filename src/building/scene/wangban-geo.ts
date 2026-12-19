/**
 * 望板几何（`getWangbanData` → 三角形）
 * ---------------------------------------------------------------------------
 * 纯几何、不碰 React，可在 Node 里直接跑（`scripts/diff/check-wangban-geo.ts`）。
 * 图层挂载见 `Stage.tsx` 的 `WangbanLayer`。
 */
import { BufferGeometry, Float32BufferAttribute, ShapeUtils, Vector2 } from 'three';
import type { WangbanItem } from '../core/spec/wangban';
import { up, diagMirrorPoint, diagSpec, type Triple3 } from './geom';

/* ==========================================================================
 * 望板层（椽望层的板 —— 瓦面的基层）
 * ==========================================================================
 *
 * 数据层 `getWangbanData` 已与 pyd 十类 334 件对齐（docs/62），这里只负责
 * 把「pyd 描述的几何」画出来。十类分三种建模方式，全部按源码复原：
 *
 *   · 盒体四类 `fb / lr / tympanum / flywang`（`utils.addCube`）
 *       中心 `location`、局部 ±dim/2、欧拉 XYZ；`setOrigin(originOffset)` 后
 *       `dimensions.x += extendHyp` 是**以 +X 端为不动点**的拉长（檐口那一架），
 *       故中心沿局部 X 反向移 `extendHyp/2`。
 *   · 点列三类 `corner_rafter / corner_flyrafter / bofeng`
 *       源码走 bmesh / 曲线拟合，本层按「两条边线 + 厚度方向」铺面成实体。
 *   · 轮廓三类 `juanpeng`（曲线+矩形截面挤出）/ `xiangyanban` / `shanwall`（多边形挤出）。
 *
 * 三件与「镜像 / 裁切」相关的口径（`__mirrorByData` + `utils.addBisect`）：
 *   ① `mirrorAxis` 是绕 x=0 / y=0 平面的镜像（参考对象在建筑中心线），
 *      对角镜像（`diagonal_*`）先做、X/Y 后做 —— 翼角那一半扇形就靠它补全；
 *      `mirrorBisect` 对应镜像 modifier 的 `use_bisect`：**先**在镜像面上把原始件
 *      切一半，再镜像补另一半（博缝板按法向下垂，底边会越过脊线，必须切）；
 *   ② `bisect` 是**半空间裁切**，`pStart/pEnd` 只定法向（XY 投影 rot90）、
 *      位置完全由 `pCut` 决定；裁完不补切口面（切口只有 0.5·DK 厚的一条缝，
 *      且镜像后由对侧盖住）；
 *   ③ 三角面统一双面渲染：翼角铺面 / 挤出体的朝向在镜像后会翻，
 *      单面会漏洞（源码 `shaderSmooth` + recalc_face_normals 也是双面安全）。
 *
 * 与源码已知的偏差（`docs/62` §7、`docs/66`）：
 *   · 博缝板本应用 `bofeng_source` 资产 + Curve 变形，本层用曲线带自建板
 *     （无数控雕的排山勾滴纹样、无 0.02 倒角；板高已按源码扣掉勾滴瓦高）。
 */
export const WB_COLOR: Record<string, string> = {
  wangban_fb: '#c6b28c',
  wangban_lr: '#c6b28c',
  wangban_tympanum: '#b8a480',
  wangban_flywang: '#b8a480',
  wangban_corner_rafter: '#c6b28c',
  wangban_corner_flyrafter: '#b8a480',
  wangban_juanpeng: '#c6b28c',
  // 博缝板源码 `bofengMat='Paint'`（彩画红），山花板同理
  bofeng: '#8f4a33',
  // 山花板刷 `Paint.GableBoard`（`shanhua_Diffuse.jpg`）：均色线性 (0.695,0.344,0.214)
  // = sRGB #d99e80，按博缝板（Paint.Red 同口径）压暗后取 #a86445。
  // 只用于**博脊以下**那一段（`shanhua_paint` 走贴图，见 docs/68 §4）。
  shanhua: '#a86445',
  // 雪花钉源码 `mat.paint(nailsSet, con.M_GOLD)` → 资产 `Paint.Gold`：
  // 线基色 (0.8689, 0.4635, 0.1567) 转 sRGB = (240, 175, 106)
  bofeng_nail: '#f0af6a',
  // 象眼板悬山刷石材（M_XIANGYAN）、山墙刷砖（M_BRICK_WALL）
  xiangyanban: '#9b9891',
  shanwall: '#aaa59b',
};

type WbTri = [Triple3, Triple3, Triple3];

/** 欧拉 XYZ（Blender：R = Rz·Ry·Rx）的三根局部轴 */
function wbAxes(rot: Triple3): [Triple3, Triple3, Triple3] {
  const [rx, ry, rz] = rot;
  const cx = Math.cos(rx);
  const sx = Math.sin(rx);
  const cy = Math.cos(ry);
  const sy = Math.sin(ry);
  const cz = Math.cos(rz);
  const sz = Math.sin(rz);
  return [
    [cz * cy, sz * cy, -sy],
    [cz * sy * sx - sz * cx, sz * sy * sx + cz * cx, cy * sx],
    [cz * sy * cx + sz * sx, sz * sy * cx - cz * sx, cy * cx],
  ];
}

/** 闭合三次/二次 B 样条（对齐 `utils.addCurveByPoints` 的 NURBS + use_endpoint_u） */
function wbDeBoor(ctrl: Triple3[], knots: number[], p: number, t: number): Triple3 {
  let k = p;
  while (k < ctrl.length - 1 && t >= knots[k + 1]) k++;
  const d: Triple3[] = [];
  for (let j = 0; j <= p; j++) d[j] = [ctrl[k - p + j][0], ctrl[k - p + j][1], ctrl[k - p + j][2]];
  for (let r = 1; r <= p; r++) {
    for (let j = p; j >= r; j--) {
      const i = k - p + j;
      const den = knots[i + p - r + 1] - knots[i];
      const a = den > 1e-12 ? (t - knots[i]) / den : 0;
      const prev = d[j - 1];
      const cur = d[j];
      d[j] = [
        prev[0] + (cur[0] - prev[0]) * a,
        prev[1] + (cur[1] - prev[1]) * a,
        prev[2] + (cur[2] - prev[2]) * a,
      ];
    }
  }
  return d[p];
}

function wbSpline(ctrl: Triple3[], degree: number, perSeg: number): Triple3[] {
  const n = ctrl.length;
  if (n < 2) return ctrl.slice();
  const p = Math.min(degree, n - 1);
  const inner = n - p - 1;
  const knots: number[] = [];
  for (let i = 0; i <= p; i++) knots.push(0);
  for (let i = 1; i <= inner; i++) knots.push(i / (inner + 1));
  for (let i = 0; i <= p; i++) knots.push(1);
  const total = Math.max(1, (n - 1) * perSeg);
  const out: Triple3[] = [];
  for (let s = 0; s <= total; s++) {
    if (s === total) {
      out.push([ctrl[n - 1][0], ctrl[n - 1][1], ctrl[n - 1][2]]);
      break;
    }
    out.push(wbDeBoor(ctrl, knots, p, s / total));
  }
  return out;
}

/** 多边形按带符号距离裁切（Sutherland–Hodgman） */
function wbClipPoly(
  poly: Triple3[],
  s: (p: Triple3) => number,
  keep: (v: number) => boolean,
): Triple3[] {
  const out: Triple3[] = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const da = s(a);
    const db = s(b);
    const ka = keep(da);
    if (ka) out.push(a);
    if (ka !== keep(db)) {
      const t = da / (da - db);
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]);
    }
  }
  return out;
}

/** 半空间裁三角形（`utils.addBisect(direction='Z')`：rotZ90(pEnd−pStart)、过 pCut） */
export function wbClipTris(tris: WbTri[], bis: NonNullable<WangbanItem['bisect']>): WbTri[] {
  const dx = bis.pEnd[0] - bis.pStart[0];
  const dy = bis.pEnd[1] - bis.pStart[1];
  const nl = Math.hypot(dx, dy);
  if (nl < 1e-12) return tris;
  const nx = -dy / nl;
  const ny = dx / nl;
  const s = (p: Triple3) => (p[0] - bis.pCut[0]) * nx + (p[1] - bis.pCut[1]) * ny;
  const keep = (v: number) => (bis.clearOuter ? v <= 1e-9 : bis.clearInner ? v >= -1e-9 : true);
  const out: WbTri[] = [];
  for (const t of tris) {
    const poly = wbClipPoly(t, s, keep);
    for (let i = 1; i + 1 < poly.length; i++) out.push([poly[0], poly[i], poly[i + 1]]);
  }
  return out;
}

/**
 * 通用半空间裁切：保留 `n·(p − o) ≤ 0` 的一侧（等价 `addBisect(clear_outer=True)`）。
 * `n` 不必归一化；用法见博缝板的 45° / 水平两刀与镜像前的 y=0 裁切。
 */
function wbClipHalf(tris: WbTri[], o: Triple3, nrm: Triple3): WbTri[] {
  const nl = Math.hypot(nrm[0], nrm[1], nrm[2]);
  if (nl < 1e-12) return tris;
  const nx = nrm[0] / nl;
  const ny = nrm[1] / nl;
  const nz = nrm[2] / nl;
  const s = (p: Triple3) => (p[0] - o[0]) * nx + (p[1] - o[1]) * ny + (p[2] - o[2]) * nz;
  const keep = (v: number) => v <= 1e-9;
  const out: WbTri[] = [];
  for (const t of tris) {
    const poly = wbClipPoly(t, s, keep);
    for (let i = 1; i + 1 < poly.length; i++) out.push([poly[0], poly[i], poly[i + 1]]);
  }
  return out;
}

/** `addCube` + `setOrigin` + `dimensions.x += extendHyp` 的盒体 */
function wbBoxTris(it: WangbanItem): WbTri[] {
  const [X, Y, Z] = wbAxes(it.rotation);
  const L = it.dimensions[0] + it.extendHyp;
  const hx = L / 2;
  const hy = it.dimensions[1] / 2;
  const hz = it.dimensions[2] / 2;
  // 原点在 +X 端（originOffset.x = dimensions.x/2），拉长朝 −X
  const back = it.extendHyp / 2;
  const c: Triple3 = [
    it.location[0] - X[0] * back,
    it.location[1] - X[1] * back,
    it.location[2] - X[2] * back,
  ];
  const P = (i: number, j: number, k: number): Triple3 => {
    const a = i ? hx : -hx;
    const b = j ? hy : -hy;
    const d = k ? hz : -hz;
    return [
      c[0] + a * X[0] + b * Y[0] + d * Z[0],
      c[1] + a * X[1] + b * Y[1] + d * Z[1],
      c[2] + a * X[2] + b * Y[2] + d * Z[2],
    ];
  };
  const v: Triple3[] = [];
  for (let i = 0; i < 2; i++)
    for (let j = 0; j < 2; j++) for (let k = 0; k < 2; k++) v[(i << 2) | (j << 1) | k] = P(i, j, k);
  const F: number[][] = [
    [4, 6, 7, 5], // +X
    [0, 1, 3, 2], // −X
    [2, 3, 7, 6], // +Y
    [0, 4, 5, 1], // −Y
    [1, 5, 7, 3], // +Z
    [0, 2, 6, 4], // −Z
  ];
  const out: WbTri[] = [];
  for (const [a, b, c2, d] of F) {
    out.push([v[a], v[b], v[c2]], [v[a], v[c2], v[d]]);
  }
  return out;
}

/**
 * 两条等长边线之间铺面，再沿 `offs` 挤出厚度成实体（既用于翼角望板，
 * 也用于卷棚 / 博缝板的曲面板）。`offs` 可以是逐点向量。
 */
function wbStripTris(railA: Triple3[], railB: Triple3[], offs: Triple3[] | Triple3): WbTri[] {
  const n = Math.min(railA.length, railB.length);
  if (n < 2) return [];
  const off = (i: number): Triple3 =>
    Array.isArray(offs) && Array.isArray((offs as Triple3[])[0])
      ? ((offs as Triple3[])[i] ?? (offs as Triple3[])[n - 1])
      : (offs as Triple3);
  const A: Triple3[] = railA.slice(0, n);
  const B: Triple3[] = railB.slice(0, n);
  const A2 = A.map((p, i) => [p[0] + off(i)[0], p[1] + off(i)[1], p[2] + off(i)[2]] as Triple3);
  const B2 = B.map((p, i) => [p[0] + off(i)[0], p[1] + off(i)[1], p[2] + off(i)[2]] as Triple3);
  const out: WbTri[] = [];
  for (let i = 0; i + 1 < n; i++) {
    // 上表面 / 下表面
    out.push([A[i], A[i + 1], B[i + 1]], [A[i], B[i + 1], B[i]]);
    out.push([A2[i], A2[i + 1], B2[i + 1]], [A2[i], B2[i + 1], B2[i]]);
    // 两侧
    out.push([A[i], A[i + 1], A2[i + 1]], [A[i], A2[i + 1], A2[i]]);
    out.push([B[i], B[i + 1], B2[i + 1]], [B[i], B2[i + 1], B2[i]]);
  }
  // 两个端面
  out.push([A[0], B[0], B2[0]], [A[0], B2[0], A2[0]]);
  const e = n - 1;
  out.push([A[e], B[e], B2[e]], [A[e], B2[e], A2[e]]);
  return out;
}

/** 平面多边形沿 `(w,0,0)` 挤出（象眼板 / 山墙）。`centered` 用于象眼板居中 */
function wbPrismTris(poly: Triple3[], w: number, centered: boolean): WbTri[] {
  if (poly.length < 3 || w <= 1e-9) return [];
  const x0 = centered ? -w / 2 : 0;
  const shift = (p: Triple3, dx: number): Triple3 => [p[0] + x0 + dx, p[1], p[2]];
  // 轮廓在 (y,z) 平面内 → 用 Earcut 三角化（凹多边形不能扇形切）
  const contour = poly.map((p) => new Vector2(p[1], p[2]));
  const faces = ShapeUtils.triangulateShape(contour, []);
  const out: WbTri[] = [];
  for (const [a, b, c] of faces) {
    out.push([shift(poly[a], 0), shift(poly[b], 0), shift(poly[c], 0)]);
    out.push([shift(poly[a], w), shift(poly[b], w), shift(poly[c], w)]);
  }
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i];
    const q = poly[(i + 1) % poly.length];
    out.push([shift(p, 0), shift(q, 0), shift(q, w)], [shift(p, 0), shift(q, w), shift(p, w)]);
  }
  return out;
}

/**
 * UV 球（源码 `utils.addSphere(segments=10, ring_count=10)` 的低模版）→ 三角。
 * 逐面按「面法向背离球心」纠正绕向：球面本应全朝外，写错一处就会发暗
 * （同 docs/63 §14.4 那条负行列式翻绕向的坑）。
 */
function wbSphereTris(c: Triple3, r: number, seg = 10, rings = 6): WbTri[] {
  const pt = (i: number, j: number): Triple3 => {
    const th = (Math.PI * i) / rings;
    const ph = (2 * Math.PI * j) / seg;
    return [
      c[0] + r * Math.sin(th) * Math.cos(ph),
      c[1] + r * Math.cos(th),
      c[2] + r * Math.sin(th) * Math.sin(ph),
    ];
  };
  const out: WbTri[] = [];
  const push = (a: Triple3, b: Triple3, d: Triple3): void => {
    const u: Triple3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const v: Triple3 = [d[0] - a[0], d[1] - a[1], d[2] - a[2]];
    const n: Triple3 = [
      u[1] * v[2] - u[2] * v[1],
      u[2] * v[0] - u[0] * v[2],
      u[0] * v[1] - u[1] * v[0],
    ];
    const mx = (a[0] + b[0] + d[0]) / 3 - c[0];
    const my = (a[1] + b[1] + d[1]) / 3 - c[1];
    const mz = (a[2] + b[2] + d[2]) / 3 - c[2];
    out.push(n[0] * mx + n[1] * my + n[2] * mz >= 0 ? [a, b, d] : [a, d, b]);
  };
  for (let i = 0; i < rings; i++) {
    for (let j = 0; j < seg; j++) {
      const a = pt(i, j);
      const b = pt(i + 1, j);
      const d = pt(i + 1, j + 1);
      const e = pt(i, j + 1);
      // 两极退化成三角形，跳过零面积的另一边
      if (i > 0) push(a, b, e);
      if (i < rings - 1) push(b, d, e);
    }
  }
  return out;
}

/**
 * 雪花钉（`__buildBofengNails`）：每个椽位一朵 = 1 颗中心球 + 6 颗环球。
 * 全部球心在同一 x 平面（板外皮）上 —— 半颗凸出板面、半颗埋进板里；
 * 环的 `offset = (0, span, 0)` 绕 X 轴每 60° 转一次（源码 `Euler((angle,0,0))`），
 * 落在 (y,z) 平面内，正好是「雪花」的六瓣。
 */
function wbNailTris(it: WangbanItem): WbTri[] {
  const cs = it.nailCenters ?? [];
  const r = it.nailR ?? 0;
  const span = it.nailSpan ?? 0;
  if (!cs.length || r <= 1e-9) return [];
  const out: WbTri[] = [];
  for (const c of cs) {
    out.push(...wbSphereTris(c, r));
    for (let k = 0; k < 6; k++) {
      const a = (k * Math.PI) / 3;
      out.push(...wbSphereTris([c[0], c[1] + span * Math.cos(a), c[2] + span * Math.sin(a)], r));
    }
  }
  return out;
}

/** 翼角两类：bmesh 四条循环里拼出的「边线对」+ 沿檐椽姿态挤 0.5·DK */
function wbCornerTris(it: WangbanItem, dk: number, fly: boolean): WbTri[] {
  const ox = (it.origin ?? it.location)[0];
  const rots = (fly ? it.cfrRotations : it.crRotations) ?? [];
  const rotAt = (i: number): Triple3 => rots[Math.min(i, rots.length - 1)] ?? [0, 0, 0];
  const side: Triple3[] = [];
  const crease: Triple3[] = [];
  if (fly) {
    // 前侧 = 檐口线（`cfr_heads`）：沿大连檐厚 −1.5·DK 退进，首点归到金交点 x
    const heads = it.cfrHeads ?? [];
    for (let n = 0; n < heads.length; n++) {
      const m = n === 0 ? 0 : n === heads.length - 1 ? n - 2 : n - 1;
      const ax = wbAxes(rotAt(Math.max(0, m)))[0];
      const d = -1.5 * dk; // con.DALIANYAN_Y
      const p = heads[n];
      side.push([(n === 0 ? ox : p[0]) + ax[0] * d, p[1] + ax[1] * d, p[2] + ax[2] * d]);
    }
    side.reverse(); // 源码 insert(0)
    const locs = it.cfrLocations ?? [];
    for (let n = 0; n < locs.length; n++) {
      const p = locs[n];
      if (n === 0) crease.push([ox, p[1], p[2]]);
      crease.push([p[0], p[1], p[2]]);
      if (n === locs.length - 1) crease.push([p[0], p[1], p[2]]);
    }
  } else {
    // 前侧 = 檐口线（`cr_ends`）：沿里口木厚 −1.5·DK 退进，首点归到金交点 x
    const ends = it.crEnds ?? [];
    for (let n = 0; n < ends.length; n++) {
      const m = n === 0 ? 0 : n === ends.length - 1 ? n - 2 : n - 1;
      const ax = wbAxes(rotAt(Math.max(0, m)))[0];
      const d = -1.5 * dk; // con.LIKOUMU_Y = FLYRAFTER_H
      const p = ends[n];
      side.push([(n === 0 ? ox : p[0]) + ax[0] * d, p[1] + ax[1] * d, p[2] + ax[2] * d]);
    }
    side.reverse();
    // 后侧 = 翼角椽头（`cr_start_points`）抬 0.75·DK，首尾各补一个金交点 / 角梁侧点
    const starts = it.crStartPoints ?? [];
    for (let n = 0; n < starts.length; n++) {
      const z = wbAxes(rotAt(n))[2];
      const d = 0.75 * dk; // con.YUANCHUAN_D/2
      const p = starts[n];
      const h: Triple3 = [p[0] + z[0] * d, p[1] + z[1] * d, p[2] + z[2] * d];
      if (n === 0) crease.push([ox, h[1], h[2]]);
      crease.push(h);
      if (n === starts.length - 1) crease.push([h[0], h[1], h[2]]);
    }
  }
  crease.reverse();
  // 厚度方向：翼角椽望板沿正身檐椽姿态、翘飞望板沿世界 +Z
  const thick = fly
    ? ([0, 0, 0.5 * dk] as Triple3)
    : (wbAxes(it.yanRotation ?? [0, 0, 0])[2].map((c) => c * 0.5 * dk) as Triple3);
  return wbStripTris(side, crease, thick);
}

/** 卷棚望板：圆脊曲线 + 矩形截面（宽 `curveWidth`、厚 `curveHeight`） */
function wbJuanpengTris(it: WangbanItem): WbTri[] {
  const ctrl = it.curvePoints ?? [];
  if (ctrl.length < 2) return [];
  // 源码 addCurveByPoints 未传 order_u → 默认 3 阶（二次）；采样加密到 8 段/架
  const ptsS = wbSpline(ctrl, 2, 8);
  const w = it.curveWidth ?? 0;
  const h = it.curveHeight ?? 0.1;
  const railA: Triple3[] = [];
  const railB: Triple3[] = [];
  const offs: Triple3[] = [];
  for (let i = 0; i < ptsS.length; i++) {
    const p = ptsS[i];
    const q = ptsS[Math.min(i + 1, ptsS.length - 1)];
    const r = ptsS[Math.max(i - 1, 0)];
    // 曲线在 (y,z) 平面 → 面内法向 (0, dz, −dy)
    const ty = q[1] - r[1];
    const tz = q[2] - r[2];
    const tl = Math.hypot(ty, tz) || 1;
    const n: Triple3 = [0, tz / tl, -ty / tl];
    railA.push([p[0] + n[0] * h * 0.5, p[1] + n[1] * h * 0.5, p[2] + n[2] * h * 0.5]);
    railB.push([p[0] + n[0] * h * 0.5 + w, p[1] + n[1] * h * 0.5, p[2] + n[2] * h * 0.5]);
    offs.push([-n[0] * h, -n[1] * h, -n[2] * h]);
  }
  return wbStripTris(railA, railB, offs);
}

/**
 * `BargeBoard` 资产正面的**檐口端轮廓** —— 局部 `(x, z)` 抄自 `acaAssets.blend`
 * 的正面轮廓环（`x` 沿板长、自檐口端 0 起，`z` 自板顶 0 向下）。`z` 已取正
 * 记作板高方向 `d`。造型是 3 个波浪（檐下端头收头），见 docs/66 §6。
 */
const BOFENG_END_PROFILE: ReadonlyArray<readonly [number, number]> = [
  [0, 0],
  [-0.06544, 0.12315],
  [-0.019, 0.14213],
  [0.0055, 0.18444],
  [0.00522, 0.23313],
  [-0.01442, 0.27415],
  [-0.04697, 0.30273],
  [-0.06769, 0.34813],
  [-0.06782, 0.39306],
  [-0.05092, 0.43457],
  [-0.022, 0.46647],
  [-0.07321, 0.50375],
  [-0.11163, 0.55773],
  [-0.12888, 0.61807],
  [-0.12572, 0.68809],
  [-0.10237, 0.75158],
  [-0.05969, 0.79346],
  [-0.0071, 0.82224],
  [0.04444, 0.82971],
  [0.03589, 0.88136],
  [0.04633, 0.93048],
  [0.07968, 0.9695],
  [0.12242, 0.99341],
  [0.1702, 1.00119],
  [0.208, 1.02511],
  [0.21901, 1.06748],
  [0.20315, 1.10235],
  [0.18567, 1.12587],
];
/** 资产的本体高（`dimensions.z`），端头轮廓按 `h / 这个` 等比缩放 */
const BOFENG_ASSET_H = 1.12587;

/**
 * 博缝板：沿上沿曲线弯过来的板 —— 源码里是 `bofeng_source` 资产 + CURVE modifier，
 * 板的局部 X 贴曲线弧长、局部 Z 沿曲线**法向**、厚 `bofengWidth` 朝外（+X）。
 *
 * · 脊端是**垂直于曲线**的斜切，不是竖切；`h` 由 `bofengDrawH` 给
 *   （`8.5·DK − 勾滴瓦高 + bofengExt`）。
 * · 檐口端：除歇山族（`bofengEndWave=false`）外，照资产正面轮廓做成**波浪形
 *   收头**（`BOFENG_END_PROFILE`，三处起伏），不是一刀直切 —— 资产是低模，
 *   这里照抄它的折线，齿距跟着板高走。歇山保持原来的直切（端头埋在排山勾滴
 *   与角梁之间，波浪看不出来，还会跟 45° 那道裁切抢空间）。
 * · 歇山族再切两刀（`__buildBofeng`）：45° 沿角梁（direction='Z'）+ 水平
 *   「仅做到椽架」（direction='V'）。两刀都在镜像**之前**。
 */
function wbBofengTris(it: WangbanItem): WbTri[] {
  const cv = it.ridgeCurveVerts ?? [];
  if (cv.length < 2) return [];
  // 源码 order_u=4 / resolution=16 → 这里 8 段/跨已足够密
  const top = wbSpline(cv, 3, 8);
  const h = it.bofengDrawH ?? (it.bofengHeight ?? 0) + (it.bofengExt ?? 0);
  const w = it.bofengWidth ?? 0;
  const n = top.length;
  const bot = top.map((p, i): Triple3 => {
    const a = top[Math.max(0, i - 1)];
    const b = top[Math.min(n - 1, i + 1)];
    const ty = b[1] - a[1];
    const tz = b[2] - a[2];
    const tl = Math.hypot(ty, tz) || 1;
    return [p[0], p[1] - (tz / tl) * h, p[2] + (ty / tl) * h];
  });
  let tris: WbTri[];
  if (it.bofengEndWave === false) {
    // 歇山族：原来的直切板（两条等长边线之间铺面 + 沿 +X 挤出），保持原样
    tris = wbStripTris(top, bot, [w, 0, 0]);
  } else {
    // 弧长表 + `(弧长 s, 板高方向 d) → 曲面点`；超出两端按端点段切线外推
    const cum: number[] = [0];
    for (let i = 1; i < n; i++)
      cum.push(cum[i - 1] + Math.hypot(top[i][1] - top[i - 1][1], top[i][2] - top[i - 1][2]));
    const at = (s: number, d: number): Triple3 => {
      let i = 0;
      while (i + 2 < n && cum[i + 1] < s) i++;
      const a = top[i];
      const b = top[i + 1];
      const dy = b[1] - a[1];
      const dz = b[2] - a[2];
      const dl = Math.hypot(dy, dz) || 1;
      const u = (s - cum[i]) / (cum[i + 1] - cum[i] || 1e-9);
      // 下法向 = (−dz, dy)/|t|
      return [a[0], a[1] + dy * u - (dz / dl) * d, a[2] + dz * u + (dy / dl) * d];
    };
    // 闭合轮廓（(y,z) 平面）：上沿 → 脊端 → 下沿倒回 → 檐口端波浪回到上沿起点
    const k = h / BOFENG_ASSET_H;
    const sEnd = BOFENG_END_PROFILE[BOFENG_END_PROFILE.length - 1][0] * k;
    const poly: Triple3[] = [...top, bot[n - 1]];
    for (let i = n - 2; i >= 0; i--) if (cum[i] > sEnd) poly.push(bot[i]);
    for (let j = BOFENG_END_PROFILE.length - 1; j >= 1; j--) {
      const [sx, d] = BOFENG_END_PROFILE[j];
      poly.push(at(sx * k, d * k));
    }
    tris = wbPrismTris(poly, w, false);
  }
  // 歇山两道裁切（数据层给 pCut/cutdir/cutPoint）
  if (it.pCut && it.cutdir) {
    // sortdirection='Z'：法向 = rotZ90(cutdir)，clear_outer → 留 n·(p−pCut) ≤ 0
    const [dx, dy] = it.cutdir;
    const nl = Math.hypot(dx, dy) || 1;
    tris = wbClipHalf(tris, it.pCut, [-dy / nl, dx / nl, 0]);
  }
  if (it.cutPoint) {
    // direction='V'：法向写死 (0,0,−1)，clear_outer → 留 z ≥ cutPoint.z
    tris = wbClipHalf(tris, it.cutPoint, [0, 0, -1]);
  }
  return tris;
}

/**
 * 山花板（歇山）：源码第 2 段 `copyObject(aData.bofeng_source)` —— **同一块板**，
 * 只是厚 1.2·DK、高 `y_total/2`（超长），内皮退进 1·DK，水平一刀切到椽架。
 *
 * 所以几何上它 = **博缝板下沿**那一圈再竖直往下挂，到 `shanhuaZCut` 切平：
 * ```
 *   上沿 = 博缝板下沿（曲线沿法向 −bofengDrawH）   ← 实测山花上缘到博缝板内表面 0.0002 m
 *   下沿 = z = shanhuaZCut（水平，clear_outer）
 *   两端 = 上沿自然穿过裁切面处收成尖（不做额外倒角）
 *   厚   = 1.2·DK，内皮 x = 博缝板内皮 − 1·DK（与板重叠 0.2·DK 压缝）
 * ```
 * 裁切面用 `pts[0]`（不是博缝板那件的 `cornerBeamRafter`）—— 八架歇山两者差 0.96 m。
 */
function wbShanhuaTris(it: WangbanItem, part?: ShanhuaPart): WbTri[] {
  const cv = it.ridgeCurveVerts ?? [];
  if (cv.length < 2) return [];
  const top = wbSpline(cv, 3, 8);
  const h = it.bofengDrawH ?? (it.bofengHeight ?? 0) + (it.bofengExt ?? 0);
  const n = top.length;
  const x = it.shanhuaX ?? cv[0][0];
  const w = it.shanhuaWidth ?? 0;
  const zCut = it.shanhuaZCut ?? top[0][2];
  // 下沿 = 上沿沿曲线法向 −h（与 wbBofengTris 的 bot 同一条线）
  const bot = top.map((p, i): Triple3 => {
    const a = top[Math.max(0, i - 1)];
    const b = top[Math.min(n - 1, i + 1)];
    const ty = b[1] - a[1];
    const tz = b[2] - a[2];
    const tl = Math.hypot(ty, tz) || 1;
    return [x, p[1] - (tz / tl) * h, p[2] + (ty / tl) * h];
  });
  // 轮廓：下沿 → 竖直落到裁切线以下倒回（超长板，靠 clip 收口）
  const zLow = Math.min(zCut, ...bot.map((p) => p[2])) - 1e-3;
  let poly: Triple3[] = [...bot, ...bot.map((p): Triple3 => [x, p[1], zLow]).reverse()];
  // 彩画分界（博脊上皮）先按轮廓切开，再各自挤出 —— 若先挤出再按三角拆，
  // 板正面那几块大三角会跨线，整块被分到一边。
  if (part && it.shanhuaPaintZ != null) {
    const zP = it.shanhuaPaintZ;
    const s = (p: Triple3) => p[2] - zP;
    poly = wbClipPoly(poly, s, part === 'paint' ? (v) => v >= -1e-9 : (v) => v <= 1e-9);
  }
  const tris = wbPrismTris(poly, w, false);
  // direction='V'：法向写死 (0,0,−1)，clear_outer → 留 z ≥ zCut
  return wbClipHalf(tris, [0, 0, zCut], [0, 0, -1]);
}

/** 山花的两段：`body` 博脊以下（纯红漆）、`paint` 博脊以上（彩画贴图） */
export type ShanhuaPart = 'body' | 'paint';

/** 单件 → 三角形（已含山墙下碱盒体） */
export function wbItemTris(it: WangbanItem, dk: number, part?: ShanhuaPart): WbTri[] {
  switch (it.type) {
    case 'wangban_fb':
    case 'wangban_lr':
    case 'wangban_tympanum':
    case 'wangban_flywang':
      return wbBoxTris(it);
    case 'wangban_corner_rafter':
      return wbCornerTris(it, dk, false);
    case 'wangban_corner_flyrafter':
      return wbCornerTris(it, dk, true);
    case 'wangban_juanpeng':
      return wbJuanpengTris(it);
    case 'bofeng':
      return wbBofengTris(it);
    case 'bofeng_nail':
      return wbNailTris(it);
    case 'shanhua':
      return wbShanhuaTris(it, part);
    case 'xiangyanban':
      return wbPrismTris(it.verts ?? [], it.xybWidth ?? 0, true);
    case 'shanwall': {
      const tris = wbPrismTris(it.verts ?? [], it.shanqiangWidth ?? 0, false);
      // 下碱（源码 __drawShanqiang 的 addCube，dimension=(宽, 长, 高)）
      const bot = it.bottom;
      if (bot) {
        const bx = wbBoxTris({
          ...it,
          type: 'wangban_fb',
          location: bot.location,
          rotation: [0, 0, 0],
          dimensions: [bot.width, bot.length, bot.height],
          extendHyp: 0,
        });
        tris.push(...bx);
      }
      return tris;
    }
  }
  return [];
}

/** 十类 → 每种一个 BufferGeometry（非索引，法向逐面 → 平板质感） */
/**
 * 单件的最终三角形：`wbItemTris` → `bisect` 半空间裁切 → 镜像（对角先、XY 后）。
 *
 * 单独导出是为了让 `scripts/diff/check-wangban-geo.ts` 能逐件核对，
 * 不必从合并后的 BufferGeometry 里反解件号。
 */
export function wbItemFinalTris(it: WangbanItem, dk: number, part?: ShanhuaPart): WbTri[] {
  let tris = wbItemTris(it, dk, part);
  if (!tris.length) return [];
  if (it.bisect) tris = wbClipTris(tris, it.bisect);
  if (!tris.length) return [];
  // 镜像：先对角（翼角），再 X/Y 轴平面
  const dg = diagSpec({
    diagonal_rotation: it.diagonalRotation,
    diagonal_location: it.diagonalLocation,
  });
  const sxList = it.mirrorAxis?.[0] ? [1, -1] : [1];
  // 象眼板 / 山墙的轮廓本身已经跨满 y（镜像只是把 +x 复制到 −x），
  // 再按 y 翻一次会得到完全重叠的第二份（z-fighting）→ 只镜像 X
  const syList = it.type === 'xiangyanban' ? [1] : it.mirrorAxis?.[1] ? [1, -1] : [1];
  // 源码 `use_bisect`：镜像**前**先在镜像面上把原始件切一刀（只留正侧），
  // 之后镜像出来的另一半自然补齐（博缝板按法向下沿，底边会越过 y=0）
  let base = tris;
  if (it.mirrorBisect) {
    for (let ax = 0; ax < 3; ax++) {
      if (!it.mirrorBisect[ax]) continue;
      const nrm: Triple3 = [0, 0, 0];
      nrm[ax] = -1;
      base = wbClipHalf(base, [0, 0, 0], nrm);
    }
  }
  const out: WbTri[] = [];
  for (const d of dg ? [false, true] : [false]) {
    for (const sx of sxList) {
      for (const sy of syList) {
        const f = (p: Triple3): Triple3 => {
          const q = d && dg ? diagMirrorPoint(p, dg.c, dg.phi) : p;
          return [q[0] * sx, q[1] * sy, q[2]];
        };
        /**
         * 反射（对角镜像 / X、Y 镜像，det = −1）会把三角形绕向翻过来：
         * 只改坐标不换顶点顺序，镜像件几何法向就朝里，`computeVertexNormals`
         * 得到的法线整体反向（用户：山花镜像时法线方向不对；带切线空间法线贴图时
         * 凹凸光照也会反）。负行列式时交换后两顶点把绕向倒回去。
         */
        const flip = (d ? -1 : 1) * sx * sy < 0;
        for (const t of base) {
          const a = f(t[0]);
          const b = f(t[1]);
          const c = f(t[2]);
          out.push(flip ? [a, c, b] : [a, b, c]);
        }
      }
    }
  }
  return out;
}

/** 彩画段单独一个 type（几何按博脊上皮拆两件，源码 `__setShanhua` 同口径） */
export const SHANHUA_PAINT_TYPE = 'shanhua_paint';

/**
 * 山花彩画 UV：**大面按 (进深 y, 高度 z) 包围盒满铺 0..1**。
 *
 * 对应源码 `__setShanhua`：
 * ```
 *   UvUnwrap(shanghuaTopObj, uvType.CUBE, scaleToBounds=True)
 * ```
 * `cubeProject_low` 对法线主导轴为 X 的面取 `u = y, v = z`（相对包围盒中心，除以
 * `cube_size`），`scaleToBounds` 再把这段 UV 拉到 [0,1] —— 等价于按板面 (y,z)
 * 包围盒归一化。`correct_aspect` 对 1024² 方图无影响。
 *
 * 侧面（厚度方向、切口）同样按盒投影落到图上，取到边缘的红底，不影响观感。
 */
function wbAddShanhuaUV(g: BufferGeometry, tris: WbTri[]): void {
  let y0 = Infinity,
    y1 = -Infinity,
    z0 = Infinity,
    z1 = -Infinity;
  for (const t of tris) {
    for (const p of t) {
      if (p[1] < y0) y0 = p[1];
      if (p[1] > y1) y1 = p[1];
      if (p[2] < z0) z0 = p[2];
      if (p[2] > z1) z1 = p[2];
    }
  }
  const dy = y1 - y0 || 1;
  const dz = z1 - z0 || 1;
  const pos = g.getAttribute('position');
  const uv = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    // 渲染坐标 = up(x,y,z) = [x,z,y]：y 是高度、z 是进深
    uv[i * 2] = (pos.getZ(i) - y0) / dy;
    uv[i * 2 + 1] = (pos.getY(i) - z0) / dz;
  }
  g.setAttribute('uv', new Float32BufferAttribute(uv, 2));
}

export function wbGeometries(
  items: readonly WangbanItem[],
  dk: number,
): Array<[string, BufferGeometry]> {
  const byType = new Map<string, WbTri[]>();
  const paintRanges = new Map<string, WbTri[]>();
  const add = (type: string, tris: WbTri[]) => {
    if (!tris.length) return;
    const arr = byType.get(type) ?? [];
    for (const t of tris) arr.push(t);
    byType.set(type, arr);
  };
  for (const it of items) {
    // 山花按博脊上皮拆两段：以下红漆、以上彩画（贴图只上彩画段）
    if (it.type === 'shanhua' && it.shanhuaPaintZ != null) {
      const body = wbItemFinalTris(it, dk, 'body');
      const paint = wbItemFinalTris(it, dk, 'paint');
      add('shanhua', body);
      add(SHANHUA_PAINT_TYPE, paint);
      if (paint.length) {
        // UV 包围盒取**整块板**（两段共用同一投影，接缝处纹样才对得上）
        const all = paintRanges.get(SHANHUA_PAINT_TYPE) ?? [];
        all.push(...body, ...paint);
        paintRanges.set(SHANHUA_PAINT_TYPE, all);
      }
      continue;
    }
    add(it.type, wbItemFinalTris(it, dk));
  }

  const out: Array<[string, BufferGeometry]> = [];
  for (const [type, tris] of byType) {
    const pos = new Float32Array(tris.length * 9);
    let o = 0;
    for (const t of tris) {
      for (const p of t) {
        const q = up(p[0], p[1], p[2]);
        pos[o++] = q[0];
        pos[o++] = q[1];
        pos[o++] = q[2];
      }
    }
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(pos, 3));
    g.computeVertexNormals();
    const range = paintRanges.get(type);
    if (range) wbAddShanhuaUV(g, range);
    g.computeBoundingSphere();
    out.push([type, g]);
  }
  return out;
}
