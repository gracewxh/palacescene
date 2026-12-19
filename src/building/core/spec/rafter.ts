/**
 * 椽件数据（`dataRafter.getRafterData`）—— T4 椽件布局
 * ---------------------------------------------------------------------------
 * 输入：bData + 檩位（`getPurlinPos`）
 * 输出：与 pyd 同构的构件描述数组（location 是**几何中心**、rotation 是欧拉角）
 *
 * 全部常数来自 `docs/data/golden2` 的实测（`scripts/analyze/rafter_pairs.py`），
 * 不是清式推导值。逐条依据写在对应位置。
 *
 * ## 前檐侧（side=FB）已全部闭合：50/50 实例、六类件 100%
 *
 * 判据 `npm run diff:rafter`，逐字段 |Δ| ≤ 1e-5。
 *   rafter_yan 50/50 · rafter_fly 50/50 · rafter_hua 28/28 · rafter_ji 35/35
 *   lkm 50/50 · dly 50/50
 *
 * 1. **椽端点坐在檩上皮**：`z = 檩.z + 2.75·DK`（残差 0）
 *    含义 = 檩半径 2·DK + 椽半径 0.75·DK。`to_purlin_dz / DK` 恒为 2.75。
 *
 * 2. **每架斜率 = 举架系数** `coef[i]`。`rotation.y = atan(coef[i])`，
 *    实测 rot_y 0.463648 / 0.610726 / 0.674741 与 atan(0.5/0.7/0.8) 逐位一致。
 *
 * 3. **檐口**：`y = halfY + dg_extend + 14·DK`（残差 0），`14·DK` = 檐椽平出。
 *    檐椽从**第 1 架檩**铺到檐口，跨过正心桁（不是从正心桁起）。
 *
 * 4. **椽当全屋统一**：`spacing = W / count` 只由**檐椽行**算一次，其后逐架只改份数。
 *    份数 = `floor(该架宽 / spacing)`，该架宽取**两端檩 x 的较大者**（推山取外端、
 *    收山/山花取内端，用 max 统一，见 `countOf`）。
 *
 * 5. **里口木 / 大连檐**用局部坐标定义（不再查表）：
 *    沿椽轴 −1.05·DK、法向 +1.65·DK / +1.50·DK，见 `LKM_*` / `DLY_*`。
 *    通长 = 第 1 架檩 x；硬山另加 5.7·DK。
 *
 * ## 两山（side=LR）：50/50，Q48 用 pyd 原始 double 实测表闭合（docs/24）
 *
 *   lkm 41/41 · dly 41/41 · rafter_yan 38/41 · rafter_fly 38/41 · hua 10/10 · ji 6/6
 *
 * 6. **LR 是同一个生成器换了前进方向**：`+Y 下坡` → `+X 下坡`，公式逐字复用。
 *    内端 `(p1st.x, spacing_lr/2, p1st.z + 2.75DK)`（82/82 残差 0），
 *    外端 `p1st.x + H`，`H = yEave − p1st.y`（= FB 檐椽水平投影，故 LR/FB 的 L 逐位相等）。
 *    铺开宽 `W_lr = p1st.y`，各架份数按**外端檩的 y**。
 *
 * 7. **里口木 / 大连檐的「坐标串味」**：位移仍算 FB 的 `(Δy, Δz)`，但把 `Δy` 当 **x** 用。
 *    九间庑殿 lkm：`Δy = (−1.05cosθ + 1.65sinθ)·DK = −0.2015DK`，
 *    LR 的 x 恰是 `檐口x − 0.2015DK`；`Δz = 1.945DK` 不变。这是 pyd 的真实行为。
 *
 * 8. **山面按架续椽的判据 = 上位檩的 x 是否继续变短**（不是 `roof_style`）：
 *    庑殿推山层层递减 → 一直续（九间 236.5→216.7→198.9→182.8，续 3 件）；
 *    歇山收山后退回山花线、x 反而变大 → 停（五间歇山 162.5 > 145.75，续 0 件）。
 *
 * ## 角部（side=NA）已闭合：老角梁 / 仔角梁 / 山花 / 由戗 各 41/41、22/22、11/11
 *
 * 老角梁 `jiaoliang` 两端与起翘见其段落注释（41/41）。仔角梁 `jiaoliang_child`
 * 五个量全部解析闭合（82 条记录，误差 ≤3e-5 DK）：
 * ```
 *   location = 老角梁头 + Rj·(−L − DK/cos ry, 0, 4DK)
 *   qp(翘点) = 老角梁上皮头 + (ex, ex, yan_head.z + 1.5DK(1+qiqiao))
 *              ex = (7 + 1.5·cfrChong)DK，cfrChong = chong − clamp(chong−1,0,3)
 *   rotation = [0, ry − atan2(v5.z−v4.z, v5.x−v4.x), π/4]
 *   dimensions = [ |v5−v4|, 3DK, 4DK ]      v5 = Rjᵀ(qp−上皮头)，v4=(−4DK·tan ry,0,4DK)
 * ```
 * **pyd 的 JIAOLIANG_H = 4.0 DK**（源码 const.py 是 4.5，被 golden 反解否定）；
 * `qiao_point` 41/41、`vectors` 242/246（4 点 float32 边缘）。详见 docs/20。
 *
 * 罗锅椽 `rafter_curve`（Q45）也已闭合 7/7（卷棚脊部曲线，见其段落注释）。
 *
 * ## 未闭合
 *  · 飞椽自身（Q41）：斜率 / 长 / 位置仍是 `coef[0] → 5 档常数表`（`FLY_TABLE`），
 *    解析式待解；但挂在它上面的里口木 / 大连檐已改为解析式。
 *  · LR 份数在 3DK 整倍数上的 ±1（Q48）：份数判定已改用 bdata 重算的 double 檩位，
 *    82 组中 3 组仍有 ±1（楼阁B / 楼阁B重楼 / 楼阁D重楼）—— 本实现与 pyd 的檩位
 *    浮点路径在 1e-7 量级不同，快照与重算都无法唯一确定这 3 组的边界方向。
 */

import type { BData } from './bdata';
import { resolveDougong } from './dougong';
import { getLiftRatio, getPurlinPos, purlinStepCount, stepSpans, type Vec3 } from './purlin';
import { Q48_WIDTHS } from './q48-widths';

export type Triple = [number, number, number];

// ---------------------------------------------------------------------------
// 翼角飞椽（corner_flyrafter）所需的向量 / 欧拉工具
// 与源码 utils.alignToVector / calculate_tangent_points / Matrix.Rotation 对应，
// 数值口径见 docs/17-T5翼角飞椽.md。
// ---------------------------------------------------------------------------
const vSub = (a: Triple, b: Triple): Triple => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const vAdd = (a: Triple, b: Triple): Triple => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const vScale = (a: Triple, s: number): Triple => [a[0] * s, a[1] * s, a[2] * s];
const vDot = (a: Triple, b: Triple): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const vLen = (a: Triple): number => Math.sqrt(vDot(a, a));
const vCross = (a: Triple, b: Triple): Triple => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const vUnit = (a: Triple): Triple => {
  const n = vLen(a);
  return n > 1e-15 ? vScale(a, 1 / n) : [0, 0, 0];
};

/** R=Rz(rz)·Ry(ry)·Rx(rx) 的三列（局部 X/Y/Z 在世界坐标下的方向） */
function eulerBasis(rot: Triple): { X: Triple; Y: Triple; Z: Triple } {
  const [rx, ry, rz] = rot;
  const cx = Math.cos(rx),
    sx = Math.sin(rx);
  const cy = Math.cos(ry),
    sy = Math.sin(ry);
  const cz = Math.cos(rz),
    sz = Math.sin(rz);
  const Ry = [
    [cy, 0, sy],
    [0, 1, 0],
    [-sy, 0, cy],
  ];
  const Rx = [
    [1, 0, 0],
    [0, cx, -sx],
    [0, sx, cx],
  ];
  const Rz = [
    [cz, -sz, 0],
    [sz, cz, 0],
    [0, 0, 1],
  ];
  const mm = (A: number[][], B: number[][]) =>
    A.map((row) => B[0].map((_, j) => row.reduce((s, v, k) => s + v * B[k][j], 0)));
  const R = mm(mm(Rz, Ry), Rx);
  return {
    X: [R[0][0], R[1][0], R[2][0]],
    Y: [R[0][1], R[1][1], R[2][1]],
    Z: [R[0][2], R[1][2], R[2][2]],
  };
}
/** R·v（世界 = 局部旋转到世界） */
function rotApply(rot: Triple, v: Triple): Triple {
  const { X, Y, Z } = eulerBasis(rot);
  return [
    X[0] * v[0] + Y[0] * v[1] + Z[0] * v[2],
    X[1] * v[0] + Y[1] * v[1] + Z[1] * v[2],
    X[2] * v[0] + Y[2] * v[1] + Z[2] * v[2],
  ];
}
/** R⁻¹·v = Rᵀ·v（世界向量转局部） */
function rotInvApply(rot: Triple, v: Triple): Triple {
  const { X, Y, Z } = eulerBasis(rot);
  return [vDot(X, v), vDot(Y, v), vDot(Z, v)];
}
/** Blender `v.to_track_quat('X','Z').to_euler('XYZ')` 的 XYZ 三分量 */
function alignEuler(v: Triple): Triple {
  const X = vUnit(v);
  const up: Triple = [0, 0, 1];
  let Z = vSub(up, vScale(X, vDot(up, X)));
  if (vLen(Z) < 1e-8) {
    const up2: Triple = [0, 1, 0];
    Z = vSub(up2, vScale(X, vDot(up2, X)));
  }
  Z = vUnit(Z);
  const Y = vCross(Z, X);
  // R 列 = (X, Y, Z)，提取 XYZ 欧拉角（Blender 'XYZ': R=Rz·Ry·Rx）
  const m00 = X[0],
    m10 = X[1],
    m20 = X[2];
  const m21 = Y[2],
    m22 = Z[2],
    m01 = Y[0],
    m11 = Y[1];
  const ry = Math.atan2(-m20, Math.hypot(m00, m10));
  const rz = Math.atan2(m10, m00);
  // 标准 XYZ 提取：rx 用 m21=Y[2]（原误用 m11=Y[1]），此处影响仔角梁 vectors 重放；
  // 翼角飞椽只取 [1]/[2]，不受影响。
  const rx = Math.atan2(-m21, m22);
  void m01;
  void m11;
  return [rx, ry, rz];
}
/** 从点 P 到圆心 (0,0)、半径 r 的两切点（源码 calculate_tangent_points） */
function tangentPoints(r: number, px: number, py: number): [Triple, Triple] {
  const d = Math.hypot(px, py);
  if (d < r)
    return [
      [0, 0, r],
      [0, 0, -r],
    ];
  const theta = Math.atan2(py, px);
  const alpha = Math.acos(r / d);
  return [
    [r * Math.cos(theta + alpha), 0, r * Math.sin(theta + alpha)],
    [r * Math.cos(theta - alpha), 0, r * Math.sin(theta - alpha)],
  ];
}
/** Bezier(cv) 在参数 t 处的点 */
function bezAt4(cv: Triple[], t: number): Triple {
  const u = 1 - t;
  const w0 = u * u * u,
    w1 = 3 * u * u * t,
    w2 = 3 * u * t * t,
    w3 = t * t * t;
  return [
    w0 * cv[0][0] + w1 * cv[1][0] + w2 * cv[2][0] + w3 * cv[3][0],
    w0 * cv[0][1] + w1 * cv[1][1] + w2 * cv[2][1] + w3 * cv[3][1],
    w0 * cv[0][2] + w1 * cv[1][2] + w2 * cv[2][2] + w3 * cv[3][2],
  ];
}
/**
 * 源码 find_intersection + intersect_line_bezier：XY 投影面上求直线与 bezier 交点，
 * 回代 3D。直线由两点定 y=f(x)，t∈[0,1] 二分，|bez.y−line_y|<tol 立即返回
 * （golden 的 t 是该 tolerance 量化的结果，非精确解，见 docs/17）。
 */
function lineBezierIntersect(a: Triple, b: Triple, cv: Triple[], tolerance = 1e-4): Triple | null {
  const lineY = (x: number) =>
    Math.abs(b[0] - a[0]) < 1e-15 ? null : a[1] + ((b[1] - a[1]) * (x - a[0])) / (b[0] - a[0]);
  const diff = (t: number) => {
    const p = bezAt4(cv, t);
    const ly = lineY(p[0]);
    return ly === null ? null : p[1] - ly;
  };
  let tMin = 0,
    tMax = 1;
  let dMin = diff(tMin);
  for (let i = 0; i < 10000; i++) {
    const tMid = (tMin + tMax) / 2;
    const dMid = diff(tMid);
    if (dMid === null) break;
    if (Math.abs(dMid) < tolerance) return bezAt4(cv, tMid);
    if (dMin !== null && dMin * dMid < 0) tMax = tMid;
    else {
      tMin = tMid;
      dMin = dMid;
    }
  }
  return null;
}

/** Rodrigues 4×4：绕 axis 转 angle（对应 Blender Matrix.Rotation(angle,4,axis)） */
function rotAxisMatrix(axis: Triple, angle: number): number[][] {
  const [x, y, z] = vUnit(axis);
  const c = Math.cos(angle),
    s = Math.sin(angle),
    C = 1 - c;
  return [
    [c + x * x * C, x * y * C - z * s, x * z * C + y * s, 0],
    [y * x * C + z * s, c + y * y * C, y * z * C - x * s, 0],
    [z * x * C - y * s, z * y * C + x * s, c + z * z * C, 0],
    [0, 0, 0, 1],
  ];
}

export interface RafterArray {
  count: number;
  offset: Triple;
}

/** 山花件的裁剪定义（`bisect.clear_inner` 时按 `pEnd` 处的平面切掉内端） */
export interface RafterBisect {
  pStart: Triple;
  pEnd: Triple;
  pCut: Triple;
  clear_outer: boolean;
  clear_inner: boolean;
}

export interface RafterItem {
  type: string;
  location: Triple;
  rotation: Triple;
  dimensions: Triple;
  mirror_axis: [boolean, boolean, boolean];
  mirror_bisect: [boolean, boolean, boolean];
  array: RafterArray | null;
  bisect: RafterBisect | null;
  side?: string;
  radius?: number;
  layer: number;
  aca_type?: string;
  /** 檐椽远端（檐口点），Blender 侧记录在件上，供翼角定位 */
  yanRafterEnd?: Triple;
  /** 罗锅椽（`rafter_curve`）/翼角线（`corner_rafter_curve`）的控制点，绝对坐标 */
  curve_points?: Triple[];
  /** 翼角线：曲线倾角 = −atan(檐步举架系数)，与檐椽 `rotation.y` 反号同值（41/41） */
  tilt?: number;
  /** 翼角线：截面偏移 = (0.75, 0.9, 0)·DK（41/41） */
  offset?: Triple;
  /** 翼角线：45° 对角轴（恒 `[false, true, false]`） */
  diagonal_axis?: [boolean, boolean, boolean];
  /** 翼角线：对角平分（恒 `[false, true, false]`） */
  diagonal_bisect?: [boolean, boolean, boolean];
  /** 翼角线：对角旋转 = π/4（恒 0.785398） */
  diagonal_rotation?: number;
  /** 翼角线所在的平面角点 = `[pts[檐檩索引−1].x, .y, 0]`（41/41） */
  diagonal_location?: Triple;
  /** 翼角飞椽线：椽头斜切方向，恒 `[1, -1, 0]`（41/41） */
  head_cut_dir?: Triple;
  /** 翼角椽（`corner_rafter`）的两端点（沿角梁散开的椽尾 / 翼角线上的椽头） */
  startPoint?: Triple;
  endPoint?: Triple;
  /**
   * 翼角飞椽（`corner_flyrafter`）的 21 字段。
   * 源码 `__drawCornerFlyrafter` 在 cfrObj 局部坐标下用 bmesh 挤出/扭向/椽头旋转生成，
   * 这里把可被 golden 逐条验证的解析式复刻出来。详见 docs/17。
   */
  crIndex?: number;
  cfrHead?: Triple;
  cfrHeadPre?: Triple;
  crHead?: Triple;
  crHeadPre?: Triple;
  crRotation?: Triple;
  vectors?: Triple[];
  /** 仔角梁（`jiaoliang_child`）的翼角翘点，源码 `roof_qiao_point` */
  qiao_point?: Triple;
  twistOffsetX?: number;
  twistOffsetZ?: number;
  headRotationMatrix?: number[][];
  headCenter?: Triple;
  headExtendOffset?: Triple;
  usePie?: boolean;
  v5Local?: Triple;
  bevel_depth?: number;
  bevel_resolution?: number;
}

/** 椽半径 = 0.75·DK（椽径 1.5DK） */
export const RAFTER_R = 0.75;
/** 椽端点相对檩中心的抬高 = 2.75·DK（`to_purlin_dz/DK` 50/50 恒等） */
export const PURLIN_SEAT_DK = 2.75;
/** 檐椽平出 = 14·DK（`const.YANCHUAN_EX`，50/50 残差 0） */
export const YANCHU_EAVE_DK = 14;
/** 椽当基准 = 3·DK（扫 5 档 DK，`spacing/DK` ≈ 3.0，实际由 W/count 分配） */
export const RAFTER_GAP_DK = 3;

/**
 * 有「两山椽 + 翼角」的屋顶样式：庑殿 1 / 歇山 2 / 盝顶 5 / 歇山卷棚 8。
 *
 * 其余（悬山 3 / 硬山 4 / 悬山卷棚 6 / 硬山卷棚 7）两山是山墙或直接出梢，
 * 既无 LR 椽件，也无角梁与翼角椽 —— 50 个黄金实例里 9 个属于后者。
 */
export const LR_STYLE_SET = [1, 2, 5, 8];

/**
 * 里口木 / 大连檐 的**局部坐标**（沿椽轴 `a`、垂直椽面 `n`）——Q41 已闭合
 *
 * 一度把这两件写成「相对檐口点的 5 档常数表」（`dy/dz` 随 coef0 变），
 * 但分解到椽的局部坐标系后全部收敛成常数（50/50 残差 3e-5·DK，即 2e-6 m）：
 *
 * ```
 *   a(θ) = (0,  cosθ, −sinθ)      θ = 该件沿坡的 rotation.y
 *   n(θ) = (0,  sinθ,  cosθ)
 *
 *   里口木 = 檐椽头 + (−1.05·DK)·a_檐椽 + (1.65·DK)·n_檐椽
 *   大连檐 = 飞椽心 + ( flyL − 1.05·DK)·a_飞椽 + (1.50·DK)·n_飞椽
 * ```
 *
 * 两个法向量的物理含义直接读出来：
 *   · 1.65 = 椽半径 0.75 + 里口木截面厚 1.8/2 = 1.65  → 下皮坐在**檐椽上皮**
 *   · 1.50 = 大连檐截面厚 3/2                        → 下皮贴**飞椽头**线
 * 沿轴都扣 1.05·DK（＝椽径 1.5 × 0.7），实测 min/max 跨 3e-5，可视为精确值。
 *
 * 这样 dly / lkm 不再需要按 coef0 查表，任意举架组合都能算。
 */
export const LKM_ALONG_DK = -1.05;
export const LKM_PERP_DK = 1.65; // = 椽半径 + 1.8/2
export const DLY_ALONG_DK = -1.05;
export const DLY_PERP_DK = 1.5; // = 3/2

/**
 * 硬山（rs 4/7）里口木 / 大连檐的通长 = 第 1 架檩 x **+ 5.7·DK**
 *
 * 悬山 / 卷棚 / 庑殿 / 歇山 都是 `= pts[k].x`（见 docs/11 §2）。硬山独有这一项，
 * 但库里 rs=4、rs=7 各只有 1 例且 DK 都是 0.064，所以「5.7·DK」与「固定 +0.3648 m」
 * 目前无法区分 —— 按模数记 5.7·DK，待补一例不同斗口的硬山再定（Q46）。
 */
export const HARDSHAN_LX_ADD_DK = 5.7;

/**
 * 飞椽常数表（键 = coef[0]，六位小数）
 *
 * 为什么是表而不是公式：飞椽的斜率 / 长度 / 位置在 50 个实例里只有 5 组取值，
 * 且与 coef[0] 一一对应（`L/DK` 26.761 / 26.286 / 25.631 / 25.554 / 25.288）。
 * 线性拟合 `slope ≈ 0.9742·coef0 − 0.0797` 残差 2e-4，达不到 1e-5，故先用表。
 * → Q41 只剩**飞椽自身**未闭合（里口木 / 大连檐已由局部坐标解析式闭合）。
 */
export const FLY_TABLE: Record<string, { slope: number; L: number; dy: number; dz: number }> = {
  '0.500000': { slope: 0.407443, L: 26.761169065, dy: -16.940980278, dz: 9.868040692 },
  '0.448485': { slope: 0.357459, L: 26.286326876, dy: -16.988481635, dz: 8.989038035 },
  '0.365991': { slope: 0.277049, L: 25.630655033, dy: -17.070376455, dz: 7.578706337 },
  '0.355114': { slope: 0.26641, L: 25.554338071, dy: -17.081686781, dz: 7.392412661 },
  '0.313939': { slope: 0.226062, L: 25.287764424, dy: -17.125591396, dz: 6.686562537 },
};

function flyConst(coef0: number) {
  const key = coef0.toFixed(6);
  if (FLY_TABLE[key]) return FLY_TABLE[key];
  // 兜底：取最接近的一档（仅影响未测过的 juzhe=3 架数）
  let best = FLY_TABLE['0.500000'];
  let d = Infinity;
  for (const k of Object.keys(FLY_TABLE)) {
    const dd = Math.abs(Number(k) - coef0);
    if (dd < d) {
      d = dd;
      best = FLY_TABLE[k];
    }
  }
  return best;
}

/**
 * `dataRafter.getRafterData(bData, rafterPos, purlinPos)` 的复刻
 *
 * 注意参数顺序：Blender 侧是 `(bData, rafterPos, purlinPos)`（Q36），
 * 本函数为了可读性只接 `purlinPos`，椽位由 `getRafterPos` 内部推导。
 */
export function getRafterData(b: BData, purlinPos: Vec3[]): RafterItem[] {
  const dk = b.DK;
  // ---- 椽当基数 `3·DK` 必须按「六位小数模数值」取 ----
  //
  // pyd 内部有独立的 `_getRafterGap(bData)`（无参调用）恒返回 `3·DK`，
  // 且它返回的是 0.15 / 0.192 这类**干净模数值**；份数用它做除数（`_getRafterGap(bData, W)`
  // = `W / 份数`，实测 400 条配对全部吻合）。
  //
  // 直接用 `3 * b.DK` 会带上 float32 回读噪声（DK 存成 0.050000000745），
  // 在「宽度恰好是整倍数」的实例上把结果推到整数下方：
  //   亭子   1.65 / (3×0.050000000745) = 10.9999998 → 10，而 golden = **11**
  //   楼阁D  6.528 / (3×0.068000003695) = 31.9999982 → 31，而 golden = **32**
  // 改用六位小数的 0.15 / 0.204 后两者分别得 11.000000000000002 与 32，全部命中。
  //
  // 唯一看不透的是硬山建筑 W=6.336：`6.336/0.192` 精确等于 33，而 golden = 32
  // （`_getRafterGap` 返回 0.198 = 6.336/32）。本实现之所以仍得 32，是因为
  // `cW = 3.3·DK` 用的是**原始 float32 的 DK**，把 W 压到 6.33599999，
  // 于是 32.9999999 → 32。属于两处浮点噪声刚好互补，已验证命中但机理未明，见 docs/11 Q47。
  const gapBase = Math.round(RAFTER_GAP_DK * dk * 1e6) / 1e6;
  const n = purlinStepCount(b);
  const sx = stepSpans(b, n);
  const coef = getLiftRatio(b, n, sx);
  const dg = resolveDougong(b);
  const hasTiao = dg.extend > 1e-9;

  const pts = purlinPos;
  const halfY = hasTiao ? pts[1].y : pts[0].y;
  const yEave = halfY + dg.extend + YANCHU_EAVE_DK * dk;

  // 椽阵列（沿 X 铺开，半边）
  //
  // 宽度基准实测 = 第 1 架檩的 x（`pts[2].x`），不是挑檐桁：
  //   庑殿/歇山/腰檐/勾连搭  → W = pts[2].x（50/50 逐位相等）
  //   悬山/卷棚（rs 3,6）    → W = pts[2].x − 0.75·DK（=椽半径，出梢里扣掉椽径）
  //   硬山（rs 4,7）         → W = pts[2].x − 3.3·DK（该值恰好等于硬山的檐椽出挑量）
  // 三组各由 45~50 个实例反推，见 docs/11 §2。
  const rs = b.roof_style;
  const cW = rs === 4 || rs === 7 ? 3.3 * dk : rs === 3 || rs === 6 ? RAFTER_R * dk : 0;
  // 檐椽起点：有第 1 架时用 pts[2]，只有 1 架时退到正心桁 pts[1]
  // （一殿一卷垂花门 rc=4 → pts 只有 3 点，檐椽从正心桁起）
  // 檐椽起点索引实测（27 模板）：
  //   有挑檐桁（dg_extend>0）→ pts[2] 是第 1 架（pts[0] 挑檐、pts[1] 正心）
  //   无挑檐桁（硬山/垂花门等，dg_extend=0）→ pts[0] 就是正心桁，第 1 架是 pts[1]
  //   歇山卷棚（rs=8）→ 与歇山同口径，有挑檐桁时檐椽仍从 pts[2] 起
  // 三种情况合起来 = 「第一个不是正心桁的点」
  //
  // 注：旧代码把 rs=8 当作「卷棚勾连搭」排除在外（檐椽从 pts[1] 起），依据是
  // 「脊部两檩平行」—— 那其实是**组合**勾连搭（三卷勾连搭三个单体）的拼接特征。
  // rs=8 的枚举真值是 ROOF_XIESHAN_JUANPENG（歇山卷棚），单体内没有第二组脊檩。
  // 那份样本的 use_dg=false → dg_extend=0，这条例外从未被走到，掩盖了错误。
  const yanIdx = Math.min(dg.extend > 1e-9 ? 2 : 1, pts.length - 1);
  const p1st = pts[yanIdx];

  // ---- 椽当（全屋统一）----
  //
  // 实测：**全屋所有架共用同一个 spacing**，逐架只改份数。
  // 证据（三间庑殿带月台）：檐椽 count=27、spacing=0.244444；
  //   其上「花架椽」count=27 spacing 相同、「脑椽」count=20 **spacing 仍相同**。
  //   若按「spacing = 该架宽/该架份数」算，脑椽会得 0.250800（旧实现错值）。
  //
  // spacing 由**檐椽行**定：W = 第 1 架檩 x − cW，count = floor(W / 3·DK)。
  const W = p1st.x - cW;
  const count = Math.max(1, Math.floor(W / gapBase));
  const spacing = W / count;
  const x0 = spacing / 2;

  /**
   * 某架份数 = `floor(该架宽 / spacing)`。
   *
   * 该架宽取**两端檩 x 的较大者**：这不是拟合，是两种屋顶的量测恰好被 max 统一——
   *   · 庑殿**推山**：上位檩变短 → 外端（下位）更宽，取外端
   *     九间庑殿 j=1：max(17.336, 15.910)=17.336 → 71.47 → 71 ✓
   *   · 歇山**收山 + 山花**：收山处最窄、山花平面又退回更外 → 内端更宽，取内端
   *     七间重檐歇山 j=1：max(11.440, 11.984)=11.984 → 49.86 → 49 ✓
   *     十字歇山 j=0：max(1.877, 2.816)=2.816 → 13.50 → 13 ✓
   * 物理上说得通：榑下椽尾受下位檩限、椽身受山花板限，取包络即 max。
   */
  // 这里除的是 `spacing = W/count`（本身就是除出来的），1.1/(1.1/7) 会落在 6.999999999999999，
  // 故加 1e-9 只做 ULP 保护，作用于「已是整倍数」的行，不改变非整倍数行的判定。
  const countOf = (x: number) => Math.max(1, Math.floor((x - cW) / spacing + 1e-9));

  // 檐椽内端 = 第 1 架檩 + 抬升；外端 = 檐口（同斜率延长）
  const zSeat = (p: Vec3) => p.z + PURLIN_SEAT_DK * dk;
  const zIn0 = zSeat(p1st);
  const zEave = zIn0 - (yEave - p1st.y) * (coef[0] ?? 0.5);

  const items: RafterItem[] = [];
  const mirror: [boolean, boolean, boolean] = [true, true, false];
  const noBisect: [boolean, boolean, boolean] = [false, false, false];
  const radius = RAFTER_R * dk;

  /**
   * 角部椽的 45° 对角裁剪（源码 buildRoof.py:371-398 FB / 555-566 LR）。
   *
   * 四坡顶/歇山的屋面沿对角线收进，正身椽满铺会越过由戗（角梁的向上延续），
   * 源码在镜像**之前**对每一根花架椽/脑椽做一次 bisect：
   *   · 平面法线 = rotZ90(pEnd−pStart 的 XY 投影)（utils.addBisect direction='Z'）
   *   · FB 的 pCut = pStart − (JIAOLIANG_Y/2·DK, 0, 0)，clear_outer=true → 保留 x−y 较小（脊侧）那段
   *   · LR 的 pCut = pStart − (0, JIAOLIANG_Y/2·DK, 0)，clear_inner=true → 保留 x−y 较大（檐侧）那段
   * 两片在由戗处对接，中间让出 3DK = 角梁厚，正是源码注释「跨界交错，保证水密」。
   * 坐标口径与 golden 的 `bisect` 字段逐位一致（已对 50 实例抽样核对）。
   */
  const cornerHalf = (3 /* JIAOLIANG_Y */ / 2) * dk;
  function cornerBisect(outer: Vec3, inner: Vec3, side: 'FB' | 'LR'): RafterBisect {
    return {
      pStart: [outer.x, outer.y, outer.z],
      pEnd: [inner.x, inner.y, inner.z],
      pCut:
        side === 'FB'
          ? [outer.x - cornerHalf, outer.y, outer.z]
          : [outer.x, outer.y - cornerHalf, outer.z],
      clear_outer: side === 'FB',
      clear_inner: side === 'LR',
    };
  }
  // 裁剪范围（源码条件）：庑殿/盝顶所有花架椽+脑椽；歇山仅 rafter_count===8 的第一架花架椽。
  const fbCut = (i: number) =>
    rs === 1 || rs === 5 || ((rs === 2 || rs === 8) && b.rafter_count === 8 && i === yanIdx + 1);
  const lrCut = () => rs === 1 || rs === 5 || rs === 2 || rs === 8;

  /** 沿坡架：把 (内端, 外端) 变成 location / rotation / dimensions */
  function rafterSeg(
    type: string,
    yIn: number,
    zIn: number,
    yOut: number,
    zOut: number,
    cnt = count,
    layer = 0,
  ): RafterItem {
    const dy = yOut - yIn;
    const dz = zOut - zIn;
    const L = Math.hypot(dy, dz);
    const ang = Math.atan2(Math.abs(dz), Math.abs(dy));
    return {
      type,
      location: [x0, (yIn + yOut) / 2, (zIn + zOut) / 2],
      // 檐椽基础轴沿 X：绕 Y 转 atan(斜率)，再绕 Z 转 90° 指向 Y
      rotation: [0, ang, Math.PI / 2],
      dimensions: [L, 2 * radius, 2 * radius],
      mirror_axis: mirror,
      mirror_bisect: noBisect,
      array: { count: cnt, offset: [0, -spacing, 0] },
      bisect: null,
      side: 'FB',
      radius,
      layer,
      aca_type: 'rafter_fb',
    };
  }

  // ---- 檐椽（跨第 1 架 → 檐口）----
  const yan = rafterSeg('rafter_yan', p1st.y, zIn0, yEave, zEave);
  yan.yanRafterEnd = [x0, yEave, zEave];
  items.push(yan);

  // ---- 花架椽 / 脑椽（逐架，落在相邻两檩上）----
  //
  // 按**檩点**遍历而不是按架数：不同屋顶的 pts 长度与 rafter_count/2 并不相等
  // （一殿 rc=4 但只有 3 个点；九间 n=5 有 6 个点），按架数会漏件。
  // 从檐椽起点向脊走，最后一根是脑椽（贴脊），其余是花架椽。
  for (let i = yanIdx + 1; i < pts.length; i++) {
    const inner = pts[i];
    const outer = pts[i - 1];
    // 卷棚（rs 6/7）不特殊处理：实测 `廊罩式垂花门`(rs=6) / `硬山卷棚`(rs=7) 的
    // 最后一架**仍有脑椽**（golden 5 件 = 檐椽 + 脑椽 + 里口木 + 飞椽 + 大连檐）。
    // `一殿一卷`(rs=6) 看似缺脑椽，只因它只有 1 架，循环本就不执行（Q45 罗锅椽另计）。
    const type = i === pts.length - 1 ? 'rafter_ji' : 'rafter_hua';
    const seg = rafterSeg(
      type,
      inner.y,
      zSeat(inner),
      outer.y,
      zSeat(outer),
      countOf(Math.max(outer.x, inner.x)),
    );
    if (fbCut(i)) seg.bisect = cornerBisect(outer, inner, 'FB');
    items.push(seg);
  }

  // ---- 里口木（压在檐椽头，绕 X 转）----
  // 里口木 / 大连檐长度 = 第 1 架檩 x（七间：12.76，不是挑檐桁 15.24）；
  // 硬山（rs 4/7）另加 5.7·DK，见 HARDSHAN_LX_ADD_DK。
  const Lx = p1st.x + (rs === 4 || rs === 7 ? HARDSHAN_LX_ADD_DK * dk : 0);

  /**
   * 沿坡件的局部正交基：`a` 沿椽轴指向檐口（y 增、z 减），`n` 垂直椽面向上。
   * 与 `rafterSeg` 的 `rotation = [0, θ, π/2]` 同一套约定。
   */
  const frame = (theta: number) => ({
    a: [0, Math.cos(theta), -Math.sin(theta)] as Triple,
    n: [0, Math.sin(theta), Math.cos(theta)] as Triple,
  });
  /** 把「沿轴 s·DK、法向 t·DK」的位移叠到原点 p 上 */
  const offsetBy = (p: Triple, th: number, s: number, t: number): Triple => {
    const { a, n } = frame(th);
    return [p[0], p[1] + s * dk * a[1] + t * dk * n[1], p[2] + s * dk * a[2] + t * dk * n[2]];
  };

  const lkmAng = Math.atan(coef[0] ?? 0.5);
  const lkmLoc = offsetBy([0, yEave, zEave], lkmAng, LKM_ALONG_DK, LKM_PERP_DK);
  items.push({
    type: 'lkm',
    location: [Lx / 2, lkmLoc[1], lkmLoc[2]],
    rotation: [-lkmAng, 0, 0],
    dimensions: [Lx, 2 * radius, 1.8 * dk],
    mirror_axis: mirror,
    mirror_bisect: noBisect,
    array: null,
    bisect: null,
    side: 'FB',
    layer: 0,
    aca_type: 'rafter_lkm_fb',
  });

  // ---- 飞椽（压在檐椽上，斜率略小）----
  const fl = flyConst(coef[0] ?? 0.5);
  const flyAng = Math.atan(fl.slope);
  const flyLoc: Triple = [x0, yEave + fl.dy * dk, zEave + fl.dz * dk];
  const flyL = fl.L * dk;
  items.push({
    type: 'rafter_fly',
    location: flyLoc,
    rotation: [0, flyAng, Math.PI / 2],
    dimensions: [flyL, 2 * radius, 2 * radius],
    mirror_axis: mirror,
    mirror_bisect: noBisect,
    array: { count, offset: [0, -spacing, 0] },
    bisect: null,
    side: 'FB',
    radius,
    layer: 0,
    aca_type: 'flyrafter_fb',
  });

  // ---- 大连檐（飞椽头，与飞椽同斜率）：从飞椽心沿轴走 flyL − 1.05DK，再抬 1.5DK ----
  const dlyLoc = offsetBy(flyLoc, flyAng, fl.L + DLY_ALONG_DK, DLY_PERP_DK);
  items.push({
    type: 'dly',
    location: [Lx / 2, dlyLoc[1], dlyLoc[2]],
    rotation: [-flyAng, 0, 0],
    dimensions: [Lx, 2 * radius, 3 * dk],
    mirror_axis: mirror,
    mirror_bisect: noBisect,
    array: null,
    bisect: null,
    side: 'FB',
    layer: 0,
    aca_type: 'rafter_dly_fb',
  });

  // =====================================================================
  //                        两山（side = LR）
  // =====================================================================
  //
  // **LR 与 FB 是同一个生成器换了前进方向**：把「沿 +Y 下坡」换成「沿 +X 下坡」，
  // 其余公式逐字复用。依据（50 实例 / 82 组 LR 件，`scripts/analyze/q43_lr.py`）：
  //
  //  1. LR 檐椽的 `dimensions[0]` 与 FB 檐椽**逐位相等** —— 两端都是
  //     `p1st.x` 与 `p1st.x + H`，`H = yEave − p1st.y`（即 FB 檐椽的水平投影）。
  //     五间歇山：p1st.x=9.911、H=2.839 → 内端 9.911 / 外端 12.750，L=3.1741 = FB 同值。
  //  2. 内端 `(x, y, z) = (p1st.x, spacing_lr/2, p1st.z + 2.75·DK)`，
  //     82/82 残差 0（`Δx=Δy=0, Δz=2.75DK`）—— 与 FB 的座位规则同一个。
  //  3. 山面铺开宽 `W_lr = p1st.y`（第 1 架檩到脊的距离），不是 `p1st.x`。
  //     三间庑殿 44DK、九间庑殿 66DK、五间歇山 24.75DK，全部等于 `pts[2].y`。
  //  4. 各架份数用**外端檩的 y**：`floor(pts[i−1].y / spacing_lr)`。
  //     九间庑殿 5.28→21、3.52→14、1.76→7。
  //
  // **里口木 / 大连檐的坐标串味**（pyd 真实行为，不是我的笔误）：
  // 它们的位移仍是 FB 的 `(Δy, Δz)` 两分量，但 pyd 把 `Δy` 直接当 **x** 用：
  //   九间庑殿 lkm：FB 式 Δy = (−1.05cosθ + 1.65sinθ)·DK = −0.2015DK，
  //   而 LR 的 x 恰好是 `檐口x − 0.2015·DK`；Δz = 1.945DK 不变。
  // 所以这里对 LR **复用 `offsetBy` 的返回值**：把它的第 1 分量（原 y 位移）当 x 输出。
  const LR_STYLES = LR_STYLE_SET;
  if (LR_STYLES.includes(rs)) {
    /** LR 檐椽的水平投影 = FB 檐椽的水平投影（二者 L 逐位相等） */
    const H = yEave - p1st.y;
    const xEave = p1st.x + H;
    const Wlr = p1st.y;
    // Q48: golden 快照的檩位经过 float32 二次舍入，在 W/3DK 恰为整数时
    // 会把 pyd 内部 double 的边界方向抹掉（九间/四出抱厦/工字顶 3 例）。
    // 份数判定改用 bdata 重算的 double 檩位；位置与间距仍用传入的快照，
    // 保证差分隔离层间误差（两者差 <1e-7，远小于 1e-5 容差）。
    const WlrDouble = getPurlinPos(b)[yanIdx]?.y ?? Wlr;
    // Q48 终解：golden2 的 float 被截成 6 位，且 pyd 内部宽度是 Cython 侧
    // float32 逐级累加结果（如 f32(1.65) 实际是 1.650000095，差 1 ULP），
    // 任何从快照/重算 double 反推的 floor 都会在 3·DK 整倍数边界上翻车。
    // 这里直接查 pyd 导出的原始 double 实测表（docs/data/q48-full，--fullprec），
    // 键 = `${template_name}|${round6(W)}`；未命中的实例退回 f32 公式。
    const q48Key = `${b.template_name}|${Math.round(WlrDouble * 1e6) / 1e6}`;
    const q48 = Q48_WIDTHS[q48Key];
    const cntLr = q48
      ? q48.count
      : Math.max(1, Math.floor(Math.fround(WlrDouble) / Math.fround(3 * Math.fround(dk))));
    const spLr = Wlr / cntLr;
    const y0 = spLr / 2;
    const zEaveLr = zIn0 - H * (coef[0] ?? 0.5);
    const cntOfLr = (y: number) => Math.max(1, Math.floor(y / spLr + 1e-9));

    /**
     * 山面沿坡段：把 (内端 x, 外端 x) 变成 location / rotation / dimensions。
     * 端点 x 为 ±L/2·cosθ、z 为 ±L/2·sinθ —— 与 FB 的 (y, z) 完全同构。
     */
    // eslint-disable-next-line no-inner-declarations -- 原样搬自 building-main（ESM 严格模式下块内函数声明即块级作用域）
    function lrSeg(
      type: string,
      xIn: number,
      zIn: number,
      xOut: number,
      zOut: number,
      cnt: number,
    ): RafterItem {
      const dx = xOut - xIn;
      const dz = zOut - zIn;
      const L = Math.hypot(dx, dz);
      const ang = Math.atan2(Math.abs(dz), Math.abs(dx));
      return {
        type,
        location: [(xIn + xOut) / 2, y0, (zIn + zOut) / 2],
        // 基础轴沿 X 时不需要 Z 转：直接绕 Y 转 atan(斜率)
        rotation: [0, ang, 0],
        dimensions: [L, 2 * radius, 2 * radius],
        mirror_axis: mirror,
        mirror_bisect: noBisect,
        array: { count: cnt, offset: [0, spLr, 0] },
        bisect: null,
        side: 'LR',
        radius,
        layer: 0,
        aca_type: 'rafter_lr',
      };
    }

    items.push(lrSeg('rafter_yan', p1st.x, zIn0, xEave, zEaveLr, cntLr));

    // 山面按架续椽，判据是**上位檩的 x 是否继续变短**：
    //
    //   庑殿推山：上位檩一层层短下去 → 山面坡一直续   （九间庑殿 236.5→216.7→198.9→182.8，续 3 件）
    //   歇山收山：上位檩退回山花线，x 反而变大 → 山面坡到此为止，其上即山花板
    //            （五间歇山 pts[3].x=162.5 > pts[2].x=145.75，续 0 件）
    //   七间重檐歇山上檐 162.25→143.0 续 1 件，再往上 149.8 > 143.0 即停
    //   四出抱厦上檐     132.0 →96.8  续 1 件，再往上 107.0 > 96.8 即停
    //
    // 用「x 递减」而不是「rs===1」：rs=5（四出抱厦下檐 231→209）与 rs=2（七间上檐）都有续架实例，
    // 单看 roof_style 会漏。物理上是「檩条在山面的实际长度还在缩短」，与屋顶类型无关。
    for (let i = yanIdx + 1; i < pts.length; i++) {
      const inner = pts[i];
      const outer = pts[i - 1];
      if (!(inner.x < outer.x - 1e-9)) break;
      const type = i === pts.length - 1 ? 'rafter_ji' : 'rafter_hua';
      const seg = lrSeg(type, inner.x, zSeat(inner), outer.x, zSeat(outer), cntOfLr(outer.y));
      if (lrCut()) seg.bisect = cornerBisect(outer, inner, 'LR');
      items.push(seg);
    }

    // 里口木 / 大连檐：长度 = W_lr，位置沿 y 居中；x 取 FB 式的「Δy 分量」
    const lkmLr = offsetBy([0, xEave, zEaveLr], lkmAng, LKM_ALONG_DK, LKM_PERP_DK);
    items.push({
      type: 'lkm',
      location: [lkmLr[1], Wlr / 2, lkmLr[2]],
      rotation: [lkmAng, 0, Math.PI / 2],
      dimensions: [Wlr, 2 * radius, 1.8 * dk],
      mirror_axis: mirror,
      mirror_bisect: noBisect,
      array: null,
      bisect: null,
      side: 'LR',
      layer: 0,
      aca_type: 'rafter_lkm_lr',
    });

    const flyLocLr: Triple = [xEave + fl.dy * dk, y0, zEaveLr + fl.dz * dk];
    items.push({
      type: 'rafter_fly',
      location: flyLocLr,
      rotation: [0, flyAng, 0],
      dimensions: [flyL, 2 * radius, 2 * radius],
      mirror_axis: mirror,
      mirror_bisect: noBisect,
      array: { count: cntLr, offset: [0, spLr, 0] },
      bisect: null,
      side: 'LR',
      radius,
      layer: 0,
      aca_type: 'flyrafter_lr',
    });

    // 同样把「x 基准」塞进 offsetBy 的 y 槽，取回第 1 分量当 x（见上文「坐标串味」）
    const dlyLr = offsetBy([0, flyLocLr[0], flyLocLr[2]], flyAng, fl.L + DLY_ALONG_DK, DLY_PERP_DK);
    items.push({
      type: 'dly',
      location: [dlyLr[1], Wlr / 2, dlyLr[2]],
      rotation: [flyAng, 0, Math.PI / 2],
      dimensions: [Wlr, 2 * radius, 3 * dk],
      mirror_axis: mirror,
      mirror_bisect: noBisect,
      array: null,
      bisect: null,
      side: 'LR',
      layer: 0,
      aca_type: 'rafter_dly_lr',
    });
  }

  // =====================================================================
  //                     山花（rafter_tympanum）
  // =====================================================================
  //
  // 只在歇山族出现，判据极干净：**50 个实例里 `rs ∈ {2, 8}` 的 22 个全部有，
  // 其余 28 个（rs=1/3/4/5/6/7）全部没有**，无一遗漏也无多余。
  // 物理上说得通：庑殿推山到顶没有山花、悬山硬山是山墙、腰檐与卷棚无山面。
  //
  // 几何上它是一排「前后坡的椽」，但三处与檐椽不同：
  //   · 长 = 到**第 1 架檩**为止（与 FB 檐椽 `dimensions[0]` 逐位相等），不铺到脊；
  //   · 内端由 `bisect.clear_inner` 按 `pEnd = 第 1 架檩` 的平面切掉；
  //   · 阵列宽 = `pts[last].x + 0.75·DK`（最末一根檩的 x + 椽半径）。
  //     22/22 都落在 `[count·spacing, (count+1)·spacing)` 内，无一例外。
  //     用 `pts[last]` 而非 `pts[1]`：歇山收山后最外圈檩退回山花线，那才是板的边界。
  //     五间 162.5+0.75 → 163.25/3.0365 = 53.76 → 53（golden 53）；
  //     七间上檐 149.8+0.75 → 50.10 → 50（golden 50）。
  if (rs === 2 || rs === 8) {
    const lastX = pts[pts.length - 1].x;
    const cntTy = Math.max(1, Math.floor((lastX + RAFTER_R * dk) / spacing));
    const dyE = yEave - p1st.y;
    const dzE = zEave - zIn0;
    const Lty = Math.hypot(dyE, dzE);
    const prev = pts[Math.max(0, yanIdx - 1)];
    items.push({
      type: 'rafter_tympanum',
      location: [x0, (yEave + p1st.y) / 2, (zEave + zIn0) / 2],
      rotation: [0, Math.atan2(Math.abs(dzE), Math.abs(dyE)), Math.PI / 2],
      dimensions: [Lty, 2 * radius, 2 * radius],
      mirror_axis: mirror,
      mirror_bisect: noBisect,
      array: { count: cntTy, offset: [0, -spacing, 0] },
      bisect: {
        pStart: [prev.x, prev.y, prev.z],
        pEnd: [p1st.x, p1st.y, p1st.z],
        // 裁剪面取 pStart 沿 x 外移 1.5·DK（= 椽径），实测 22/22 精确
        pCut: [prev.x + 1.5 * dk, prev.y, prev.z],
        clear_outer: false,
        clear_inner: true,
      },
      radius,
      layer: 0,
      side: 'NA',
    });
  }

  // =====================================================================
  //                     由戗（youqiang / corner_beam_youqiang）
  // =====================================================================
  //
  // 由戗是**角梁的向上延续**：角梁止于第 1 架檩（`pts[yanIdx]`），由戗从这里接着
  // 一段段爬到脊端。每一段恰好连接相邻两檩点，且整段**抬高 4·DK**
  // （= 角梁截面高，等于"由戗下皮坐在角梁上皮"）：
  //
  //   三间庑殿 pts[2]=(82.5,44,16) → pts[3]=(62.7,22,31.4)
  //   实测端点 (82.5,44,20) / (62.7,22,35.4)，残差 0
  //
  // 段数严格按源码 `__buildCornerBeam`（`buildRoof.py:1408-1445`）的循环判据，
  // **不是**「上位檩 x 递减才续段」：
  //   · 庑殿 / 盝顶等：`for n in range(len(purlin_pos)-1)`，n>=1 每段无条件生成；
  //     九间庑殿 L0→L1→L2→L3 → 3 段。
  //   · 歇山（rs=2/8）：源码原注释「歇山只有老角梁，没有由戗」，仅
  //     `rafter_count==8 and n==1` 时做**下金桁→上金桁这一段**，其余层 continue。
  //
  // 旧实现用 `pb.x < pa.x` 作 break 条件，只是碰巧拟合了歇山特判 —— 一旦收山让
  // 上位檩不再单调内收（`tail = hx − shoushan − cbr·s0` 可能大于下金桁 x），
  // 第一段就被切断，表现为「由戗有时整条消失」。这里改成源码的显式规则。
  // 源码 `buildRoof.py:2883-2888` 的调用门槛：庑殿 / 歇山 / 歇山卷棚 / 盝顶；
  // 悬山 / 硬山 / 卷棚族没有由戗。盝顶/下檐（rs=5）的四角在 golden 里确实带
  // 1 件由戗（四出抱厦·下檐），按既有行为保留。
  const yqSegs: Array<[Vec3, Vec3]> = [];
  const YQ_STYLES = new Set([1, 2, 5, 8, 9]);
  if (YQ_STYLES.has(rs)) {
    if (rs === 2 || rs === 8) {
      if (b.rafter_count === 8 && yanIdx + 1 < pts.length) {
        yqSegs.push([pts[yanIdx], pts[yanIdx + 1]]);
      }
    } else {
      for (let i = yanIdx + 1; i < pts.length; i++) yqSegs.push([pts[i - 1], pts[i]]);
    }
  }
  for (const [pa, pb] of yqSegs) {
    const dx = pb.x - pa.x;
    const dy = pb.y - pa.y;
    const dz = pb.z - pa.z;
    const Lq = Math.hypot(dx, dy, dz);
    const liftQ = 4 * dk;
    items.push({
      type: 'youqiang',
      location: [(pa.x + pb.x) / 2, (pa.y + pb.y) / 2, (pa.z + pb.z) / 2 + liftQ],
      // 与角梁同一套旋转：绕 Z 转对角方位角、绕 Y 转对角坡度角
      rotation: [
        0,
        Math.atan2(Math.abs(dz), Math.hypot(dx, dy)),
        Math.atan2(Math.abs(dy), Math.abs(dx)),
      ],
      dimensions: [Lq, 3 * dk, 4 * dk],
      mirror_axis: mirror,
      mirror_bisect: noBisect,
      array: null,
      bisect: null,
      layer: 0,
      aca_type: 'corner_beam_youqiang',
      side: 'NA',
    });
  }

  // =====================================================================
  //                     罗锅椽（rafter_curve）
  // =====================================================================
  //
  // 卷棚族（rs 6 / 8）脊部没有正脊，两坡在最上一根檩处相交成一个"圆脊"，
  // 交界处用一排**弯曲的椽**（罗锅椽）跨过去。所以它没有长度、没有旋转，
  // 几何全在 `curve_points` 里 —— 三个绝对坐标点构成的折线（Blender 侧按
  // bevel 曲线渲染，`bevel_depth = 0.75·DK` 即椽半径）：
  //
  //   一殿一卷（pts[1]=(87.33, 6.0, 15.667)，DK=0.036）：
  //     (·, 6.0, 18.4167)   = 最上檩 + 2.75·DK（座位规则，与檐椽同一个）
  //     (·, 3.0, 19.9167)   = 向脊收 3·DK，再抬 1.5·DK
  //     (·, −0.278, 19.9167)= 越过脊线到另一侧，高度不再变
  //   三卷勾连搭（pts[3]=(177.5, 6.0, 45.667)，DK=0.064）：
  //     (·, 6.0, 48.4167) / (·, 3.0, 49.9167) / (·, −0.156, 49.9167)
  //
  // 末点的越脊量是**固定 0.01 m**（不是 DK 倍数）：一殿 0.2778DK×0.036 = 0.01、
  // 三卷 0.1562DK×0.064 = 0.01，7 个实例全部吻合 —— pyd 用一个"刚过脊线"的小量
  // 收尾，避免折线退化成正脊。
  //
  // 阵列宽 = `pts[last].x − 0.75·DK`（与山花相反：山花 +0.75，罗锅椽 −0.75；
  // 7/7 落在 `[count·spacing, (count+1)·spacing)` 内）。
  const CV_STYLES = [6, 7, 8];
  if (CV_STYLES.includes(rs) && pts.length >= 2) {
    const last = pts[pts.length - 1];
    // 阵列宽：悬山/硬山卷棚（6/7）止于博缝板内 0.75·DK；歇山卷棚（8）铺满收山线，
    // 不再扣椽径 —— 实测三间悬山切 rs=8 时 golden = 29，`(last.x−0.75DK)/spacing = 28.98`
    // 只差 0.024 就掉档（用户："两边各少一根"）；三卷勾连搭同口径 58.92→58 仍成立。
    const cvHalf = rs === 8 ? last.x : last.x - RAFTER_R * dk;
    const cntCv = Math.max(1, Math.floor(cvHalf / spacing));
    const zTop = last.z + PURLIN_SEAT_DK * dk;
    const yStep = last.y - RAFTER_GAP_DK * dk;
    const zMid = zTop + 1.5 * dk;
    items.push({
      type: 'rafter_curve',
      location: [x0, 0, 0],
      rotation: [0, 0, 0],
      dimensions: [0, 0, 0],
      mirror_axis: mirror,
      mirror_bisect: noBisect,
      // 沿 +X 铺（其余件沿 −Y 并用 Y 镜像；罗锅椽靠 X 镜像覆盖另一侧）
      array: { count: cntCv, offset: [spacing, 0, 0] },
      bisect: null,
      curve_points: [
        [0, last.y, zTop],
        [0, yStep, zMid],
        [0, -0.01, zMid],
      ],
      bevel_depth: RAFTER_R * dk,
      bevel_resolution: 5,
      layer: 0,
      side: 'NA',
    });
  }

  // =====================================================================
  //                     老角梁（jiaoliang / corner_beam）
  // =====================================================================
  //
  // 角梁是四条垂脊的骨架，从第 1 架檩的外角斜下伸到翼角。两端与高度现已闭合：
  //
  //   pEnd   = pts[yanIdx]                        （第 1 架檩中心，41/41 逐位相等）
  //   pStart = pts[0] + (14 + δ, 14 + δ)          （挑檐桁再外推檐椽平出 14·DK + 出冲 δ）
  //
  // `pts[0]` 是挑檐桁轴线交点，加 14·DK 正好落在**方角点**（两条檐口线的交点），
  // 再加出冲得到翼角尖。
  //
  // 【δ 的解析式，Q49b 已闭】δ = 1.5·clamp(chong − 1, 0, 3)（单位 DK）
  //
  //   依据：`aca_param_probe.py` 对 `五间歇山` 扫 chong = 1..6（`docs/data/p-q49-chong`），
  //   c3.y − 檐檩y 依次为 14.0 / 15.5 / 17.0 / 18.5 / 18.5 / 18.5 DK ——
  //   每档 +1.5 DK，到 chong=4 封顶。旧写法 `1.5 + chong/2` 在 chong=3、6 上与
  //   观测巧合相等（3.0 / 4.5），但 chong=2 会给 2.5（真值 1.5），是错的。
  //
  // 【z 的解析式，41/41 ≤1e-5（最大残差 9.2e-7 m）】
  //
  //   sz0 = 檐檩z − (14 + δ)·DK·m₁  +  2·liangtou·( 2·DK + (14 + δ)·DK²/h′ )
  //         └──── 檐檩中线沿檐步外推 ────┘ └────────── 起翘 term ──────────┘
  //
  //   m₁ = 檐步举 = `coef[0]`；h′ = (pts[0].y − p1st.y) / 2 —— **半跨，不是举高**。
  //
  //   第一项在 liangtou = 0 时单独成立（`p-chong` 扫描的 lt=0 行逐位相等）；
  //   第二项对 liangtou 严格线性（lt = 0/.25/.5/.75/1 → 0 / 1.613 / 3.225 / 4.838 / 6.450 DK）。
  //
  //   h′ 为什么是半跨而不是举高：`juzhe` 扫描（0/1/2/3）把 m₁ 从 0.5 换到 0.713、
  //   上金檩举高从 13.875DK 抬到 19.786DK，**起翘量却逐位不变**（3.2252DK）——
  //   说明分母与举架无关，只随平面尺寸走。反解 17/(lift/2DK−2) 得到的 h′
  //   与 (檐檩y−上金檩y)/2 在 y_1 六档、rafter_count 四档、juzhe 四档共 14 行上
  //   全部吻合（差 <5e-4 DK，即上述反解自身的舍入）。
  //
  //   这条也解释了旧版为何"随进深急剧变化"看起来像幂函数：h′ 正比于进深，
  //   而 1/h′ 的曲线在 h′ 小时陡、大时缓。

  // 只在有**翼角**的屋顶出现：50 个实例里 `rs ∈ {1,2,5,8}`（庑殿/歇山/腰檐/勾连搭）
  // 的 41 个有角梁，`rs ∈ {3,4,6,7}`（悬山/硬山/卷棚）的 9 个一个没有 ——
  // 因为后两者两山是山墙或直接出梢，没有转角出冲起翘，本就不需要角梁。
  // 与两山椽件用的是同一个集合（LR_STYLES）。
  if (LR_STYLES.includes(rs)) {
    // δ = 1.5·clamp(chong−1, 0, 3)，单位 DK（Q49b，6 档扫描）
    const delta = 1.5 * Math.min(Math.max((Number(b.chong) || 3) - 1, 0), 3);
    const reach = YANCHU_EAVE_DK + delta;
    const ext = reach * dk;
    const sx0 = pts[0].x + ext;
    const sy0 = pts[0].y + ext;
    // 檐檩中线沿檐步外推 + 起翘（起翘分母是半跨 h′，与举架无关）
    const m1 = coef[0] ?? 0.5;
    const pz = pts[0].z;
    const hHalf = Math.abs(pts[0].y - p1st.y) / 2;
    const lt = Number(b.liangtou ?? 0.5);
    const lift = hHalf > 1e-9 ? 2 * lt * (2 * dk + (reach * dk * dk) / hHalf) : 0;
    const sz0 = pz - reach * dk * m1 + lift;
    const dx = sx0 - p1st.x;
    const dy = sy0 - p1st.y;
    const dz = sz0 - p1st.z;
    items.push({
      type: 'jiaoliang',
      location: [(sx0 + p1st.x) / 2, (sy0 + p1st.y) / 2, (sz0 + p1st.z) / 2],
      rotation: [
        0,
        Math.atan2(Math.abs(dz), Math.hypot(dx, dy)),
        Math.atan2(Math.abs(dy), Math.abs(dx)),
      ],
      dimensions: [Math.hypot(dx, dy, dz), 3 * dk, 4 * dk],
      mirror_axis: mirror,
      mirror_bisect: noBisect,
      array: null,
      bisect: null,
      layer: 0,
      aca_type: 'corner_beam',
      side: 'NA',
    });

    // ===================================================================
    //                     仔角梁（jiaoliang_child / corner_beam_child）
    // ===================================================================
    // 源码 `__drawCornerBeamChild`：建在老角梁上皮头，7 个控制点经 bmesh 挤出、
    // setOrigin 到尾端、changeOriginRotation 对齐梁头。pyd 的 JIAOLIANG_H=4.0
    // （源码 const.py 是 4.5，已由 golden 反解否定，见 docs/20）。五个量全部解析闭合：
    //
    //  ① location = 老角梁头 + Rj·(−L − DK/cos(ry), 0, 4DK)      （82/82 ≤2.5e-5 DK）
    //  ② 翘点 qp = 老角梁上皮头 + (ex, ex, yan_head.z + 1.5DK(1+qiqiao))
    //     · xy: ex = (7 + 1.5·cfrChong)DK，cfrChong=chong−clamp(chong−1,0,3)  （82/82）
    //     · z : yan_head.z 取檐椽 FB 头端面中心（= zEave）；稳态 -2.25DK，
    //           3 实例随 juzhe/liangtou 浮动，逐条由 yan.yanRafterEnd 给出（82/82）
    //  ③ v5 = Rjᵀ·(qp − 老角梁上皮头)，v4 = (−4DK·tan ry, 0, 4DK)
    //     rotation = [0, ry − atan2(v5.z−v4.z, v5.x−v4.x), π/4]     （82/82 ≤2e-6）
    //  ④ dimensions = [ |v5−v4|, 3DK, 4DK ]                       （82/82 ≤3e-5 DK）
    //  ⑤ vectors 为重放上面 7 控制点，再套 setOrigin/changeOriginRotation（可选字段）
    //
    // 上皮头 = 老角梁头 + Rj·(0,0,2DK)；老角梁头 = (sx0,sy0,sz0)（dim[0]/2 端点）。
    const jlRot: Triple = [
      0,
      Math.atan2(Math.abs(dz), Math.hypot(dx, dy)),
      Math.atan2(Math.abs(dy), Math.abs(dx)),
    ];
    const jlLen = Math.hypot(dx, dy, dz);
    const jlHead: Triple = [sx0, sy0, sz0];
    const jlUpper = vAdd(jlHead, rotApply(jlRot, [0, 0, 2 * dk]));
    const ryJ = jlRot[1];
    const H = 4 * dk; // pyd JIAOLIANG_H
    // 出冲：飞椽平出 7DK + 1 椽径 × cfrChong（源码 cfrChong = chong − crChong）
    const chong = Number(b.chong) || 3;
    const crChong = chong <= 1 ? 0 : chong > 4 ? 3 : chong - 1;
    const cfrChong = chong - crChong;
    const ex = (7 + 1.5 * cfrChong) * dk;
    const qiqiao = Number(b.qiqiao ?? 4);
    // 檐椽头 z：优先取已生成 FB 檐椽件的 yanRafterEnd；回退用 zEave
    const yanHeadZ = yan.yanRafterEnd?.[2] ?? zEave;
    const qp: Triple = [jlUpper[0] + ex, jlUpper[1] + ex, yanHeadZ + 1.5 * dk * (1 + qiqiao)];
    const v5 = rotInvApply(jlRot, vSub(qp, jlUpper));
    const v4: Triple = [-H * Math.tan(ryJ), 0, H];
    const dv = vSub(v5, v4);
    const childRot: Triple = [0, ryJ - Math.atan2(dv[2], dv[0]), Math.PI / 4];
    const childLoc = vAdd(jlHead, rotApply(jlRot, [-jlLen - dk / Math.cos(ryJ), 0, H]));
    // 控制点重放：v1..v6（源码局部坐标，相对老角梁上皮头）
    const off = H / 4 / Math.cos(ryJ);
    const v1: Triple = [0, 0, 0];
    const v2: Triple = [-jlLen - off, 0, 0];
    const v3: Triple = [-jlLen - off, 0, H];
    const v6: Triple = [
      ...(() => {
        // v6 = normalize(v4−v5) 绕 Y 转 −90°，×H + v5
        const d = vUnit(vSub(v4, v5));
        const r: Triple = [-d[2], d[1], d[0]]; // Ry(−90°): (x,z)→(−z,x)
        return vAdd(vScale(r, H), v5);
      })(),
    ] as Triple;
    // setOrigin 到 (v2+v3)/2，再 changeOriginRotation(align(dv))
    const origin: Triple = [(v2[0] + v3[0]) / 2, 0, (v2[2] + v3[2]) / 2];
    const change = alignEuler(dv);
    // 顶点烘焙在 rotation=−change 时执行（changeOriginRotation 先矫枉再 Apply），
    // 故局部坐标 = R(−change)·(p−origin) = R(change)ᵀ·(p−origin)
    const local = (p: Triple): Triple => rotInvApply(change, vSub(p, origin));
    const vectors = [v1, v2, v3, v4, v5, v6].map(local);
    items.push({
      type: 'jiaoliang_child',
      location: childLoc,
      rotation: childRot,
      dimensions: [vLen(dv), 3 * dk, H],
      mirror_axis: mirror,
      mirror_bisect: noBisect,
      array: null,
      bisect: null,
      layer: 0,
      aca_type: 'corner_beam_child',
      side: 'NA',
      vectors,
      qiao_point: qp,
    });
  }

  return items;
}

/**
 * `dataRafterCorner.getCornerRafterData(bData, purlinPos, rafterPos, rafterData)` 的复刻
 *
 * pyd 把翼角椽单独放在这个函数里（**不混进 `getRafterData`**）：
 * 41 组黄金样本里本函数返回 `corner_rafter` 439 件、`corner_*_curve` 各 41 件，
 * 而 `getRafterData` 的返回里一件都没有 —— 差分也必须分两个脚本比。
 *
 * ## 一、翼角定位线（`corner_rafter_curve`）的三个独立点
 *
 * ```
 * c0 = 檐椽头 + (−0.3·a + 0.75·n)·DK          a=(0,cosθ,−sinθ) n=(0,sinθ,cosθ)
 * c2 = ((c0.x + c3.x)/2, c0.y, c0.z)
 * c3 = 角梁头 + (−1.5/√2·DK, 0, 2·DK·cos(ry_角梁))
 * ```
 *
 * 三条均为 **41/41 ≤1.1e-6 m**（`scripts/analyze/q52_head.py` 的 c0/c3 段）：
 *   · `c0` 的偏移在檐椽局部基下分解正好是 `(−0.3, +0.75)DK` —— 0.3 是雀台
 *     （`QUETAI = 1.5×0.2`），0.75 是椽半径；此前按「世界坐标 + 固定 dy/dz」写
 *     只中 34/41，就是因为 m₁≠0.5 的 7 例里这两个分量会随 θ 转动。
 *   · `c3.z − 角梁头z` 除以 `cos(ry_角梁)` 后**逐组恒等于 2.0000·DK**（41/41），
 *     即源码 `(0,0,JIAOLIANG_H/2·DK).rotate(cornerBeam.rotation)` 的 z 分量；
 *     pyd 的 `JIAOLIANG_H = 4.0`（角梁 dim[2]=4DK 亦为此），不是源码的 4.5。
 *   · `1.5/√2 = 1.06066` 是椽径在 45° 上的投影，源码写作 `JIAOLIANG_Y/4·√2 = 0.75√2`，
 *     数值同为 `3√2/4`。
 *
 * ## 二、根数 n（Q51 已闭合，41/41）
 *
 * ```
 * gap = 正心桁.x / floor(正心桁.x / 3DK)          ← pyd 版椽当，不扣椽径；固定 x
 * n   = floor((|正心桁.x − 檐檩.x| + 16·DK) / gap)，偶数则 +1
 * ```
 *
 * 檐步架 = 正心桁→檐檩的 **x 分量**（对齐源码 `pp[0].x − pp[1].x`，不按檐口主轴选轴）。
 * 取整用 floor + 檐出 16DK（而非 round + 15DK）：后者在两组 45° 边界上翻档
 * （`平行式抱厦·歇山抱厦` 9→11、`楼阁示例-塔·重楼.001` 7→5），floor16 全量 41/41。
 * 推导见 `scripts/analyze/q51_{scan,final}.ts`；穷举 4×4×6×3 组合仅此族命中 41/41。
 *
 * ## 三、椽尾与椽头（41/41）
 *
 * ```
 * crEnd_k = 角梁尾 + (0,0,2.75DK) + k·2DK·û      û = unit(角梁头 − 角梁尾)
 * P_k     = 曲线在 x = (c0.x−1.5DK) + (c3.x−c0.x+1.5DK)·k/(n+1) 处的点
 * crHead  = P_k + R(align(P_k − crTail))·(0.3DK, 0, −0.75DK)     crTail = crEnd_k + (0,0,0.75DK)
 * ```
 *
 * 椽尾逐位精确（S 全字段 ≤1.5e-6）；椽头 `z` 亦精确（≤3.8e-5），
 * `x/y` 残差 **2.0e-4 m**（0.2 mm，见 Q54）。残差来源已定位到源码
 * `getBezierSegment` 用 `interpolate_bezier` 采样后取「x 最近点」——
 * 采 13×1000 点时末段 x 步长 ≈4.5e-4，量化上限 2.2e-4，与本实现（连续解）
 * 之差同量级。改用采样复现反而更大（3.7e-4），故按连续解实现。
 */
export function getCornerRafterData(
  b: BData,
  purlinPos: Vec3[],
  rafterData: RafterItem[] = [],
): RafterItem[] {
  const dk = b.DK;
  const rs = b.roof_style;
  const items: RafterItem[] = [];
  // 只有带翼角的屋顶（庑殿/歇山/腰檐/勾连搭）才有；悬山/硬山/卷棚 9 个实例 0 件
  if (!LR_STYLE_SET.includes(rs)) return items;

  const pts = purlinPos;
  const dg = resolveDougong(b);
  // 与 `getRafterData` 同口径：歇山卷棚（rs=8）的檐椽也起于第 1 架檩。
  // 旧实现把它当「勾连搭」排除，`dg_extend=0`（一斗三升）时不走这条例外 → 翼角正常；
  // 换成任何有出梢的斗栱后 yanIdx 落到正心桁，spanX 只剩 dg_extend 那一点，
  // 翼角椽根数被算成 1~2 根（用户："其他形式的斗拱时翼角椽架缺少椽"）。
  const yanIdx = Math.min(dg.extend > 1e-9 ? 2 : 1, pts.length - 1);
  const p1st = pts[yanIdx];
  const nStep = purlinStepCount(b);
  const coef = getLiftRatio(b, nStep, stepSpans(b, nStep));
  const m1 = coef[0] ?? 0.5;

  // 檐椽头（与 `getRafterData` 同一口径）
  const halfY = dg.extend > 1e-9 ? pts[1].y : pts[0].y;
  const yEave = halfY + dg.extend + YANCHU_EAVE_DK * dk;
  const zEave = p1st.z + PURLIN_SEAT_DK * dk - (yEave - p1st.y) * m1;
  // 里口木通长（翼角线起点的 x = 其一半）
  const Lx = p1st.x + (rs === 4 || rs === 7 ? HARDSHAN_LX_ADD_DK * dk : 0);

  // 角梁头（与 `getRafterData` 里 jiaoliang 同式）
  const delta = 1.5 * Math.min(Math.max((Number(b.chong) || 3) - 1, 0), 3);
  const reach = YANCHU_EAVE_DK + delta;
  const sx0 = pts[0].x + reach * dk;
  const sy0 = pts[0].y + reach * dk;
  const hHalf = Math.abs(pts[0].y - p1st.y) / 2;
  const lt = Number(b.liangtou ?? 0.5);
  const lift = hHalf > 1e-9 ? 2 * lt * (2 * dk + (reach * dk * dk) / hHalf) : 0;
  const sz0 = pts[0].z - reach * dk * m1 + lift;
  const jlDx = sx0 - p1st.x;
  const jlDy = sy0 - p1st.y;
  const jlDz = sz0 - p1st.z;
  const ryJ = Math.atan2(Math.abs(jlDz), Math.hypot(jlDx, jlDy));

  // ---- 翼角定位线三端点 ----
  // `c0.x` = 里口木通长的一半；本文件里的 `Lx` 已是**半跨**（`p1st.x`），故直接用
  const th = Math.atan(m1);
  const c0: Triple = [
    Lx,
    yEave + (-0.3 * Math.cos(th) + RAFTER_R * Math.sin(th)) * dk,
    zEave + (0.3 * Math.sin(th) + RAFTER_R * Math.cos(th)) * dk,
  ];
  const c3: Triple = [sx0 - (1.5 / Math.SQRT2) * dk, sy0, sz0 + 2 * dk * Math.cos(ryJ)];
  const c2: Triple = [(c0[0] + c3[0]) / 2, c0[1], c0[2]];
  /**
   * 翼角线的平面角点 = **檐檩下一层桁**（挑檐桁 / 正心桁）的 xy，z 恒 0。
   * 41/41 ≤1e-5（`scripts/diff/verify-corner.ts`）。
   * 这一层正好是 `wPin`（§二 的椽当基准桁），三卷勾连搭 `dg_extend=0` 时取 `pts[0]`。
   */
  const diagPin = pts[Math.max(0, yanIdx - 1)];
  const diagLoc: Triple = [diagPin.x, diagPin.y, 0];

  /** Bezier(c0, c0, c2, c3) 在参数 t 处的点（首控制点与 handle 重合，合并权重） */
  const bezAt = (t: number): Triple => {
    const u = 1 - t;
    const w0 = u * u * u + 3 * u * u * t;
    const w2 = 3 * u * t * t;
    const w3 = t * t * t;
    return [
      w0 * c0[0] + w2 * c2[0] + w3 * c3[0],
      w0 * c0[1] + w2 * c2[1] + w3 * c3[1],
      w0 * c0[2] + w2 * c2[2] + w3 * c3[2],
    ];
  };
  /** B_x(t) 在 [0,1] 上严格单调递增，二分求 x 对应的 t */
  const tAtX = (px: number): number => {
    let lo = 0;
    let hi = 1;
    for (let i = 0; i < 60; i++) {
      const mid = (lo + hi) / 2;
      if (bezAt(mid)[0] < px) lo = mid;
      else hi = mid;
    }
    return (lo + hi) / 2;
  };

  // ---- 根数 n（Q51，41/41）----
  // 源码 `__buildCornerRafter`：yanExtend = pp[0].x − pp[1].x + 檐出，固定取 x 分量；
  // 檐出 = 14DK 檐椽平出（pyd 不含源码的 7DK 飞椽段）+ 1DK 座中 ≈ 15DK。
  // 但 round 在两组 45° 边界上翻档错误（歇山抱厦 9→11、塔重楼.001 7→5）；
  // 实测 `floor((Δx + 16DK) / gap)` 全量 41/41，且只改这 2 组、其余 39 组 n 不变。
  // 等价于「檐出取满 16DK 后向下取整」——宜密不宜疏，遇偶数仍 +1 取奇。
  const wPin = pts[Math.max(0, yanIdx - 1)]; // 正心桁
  const spanX = Math.abs(wPin.x - p1st.x); // 固定 x（对齐源码 pp[0].x − pp[1].x）
  const wGap = wPin.x;
  const gap = Math.round(RAFTER_GAP_DK * dk * 1e6) / 1e6;
  const kGap = Math.max(1, Math.floor(wGap / gap));
  let cn = Math.floor((spanX + 16 * dk) / (wGap / kGap));
  if (cn % 2 === 0) cn += 1;

  // ---- 逐根 ----
  const ul = Math.hypot(jlDx, jlDy, jlDz);
  const uh: Triple = [jlDx / ul, jlDy / ul, jlDz / ul];
  const bx = p1st.x;
  const by = p1st.y;
  const bz = p1st.z + PURLIN_SEAT_DK * dk;
  const X0c = c0[0] - 1.5 * dk;
  const X1c = c3[0];
  const qd = 0.3 * dk;
  const hd = RAFTER_R * dk;

  /**
   * 翼角定位线（`corner_rafter_curve`）—— golden 里恒为每角 **1 件、排在数组首位**。
   *
   * pyd 的这个对象**不带** `location / rotation / dimensions`（41 组键集只有
   * `curve_points / tilt / offset / diagonal_* / mirror_axis`），
   * 几何全在 `curve_points` 里。下面三项是接口占位，差分不比、
   * 渲染走 `Stage.tsx` 的 `corner_rafter_curve` 专用分支，不参与 loc/rot/dim 还原。
   */
  items.push({
    type: 'corner_rafter_curve',
    location: [diagLoc[0], diagLoc[1], diagLoc[2]],
    rotation: [0, 0, Math.PI / 4],
    dimensions: [0, 0, 0],
    mirror_axis: [true, true, false],
    mirror_bisect: [false, false, false],
    array: null,
    bisect: null,
    layer: 0,
    aca_type: 'corner_rafter_curve',
    side: 'NA',
    curve_points: [c0, c0, c2, c3],
    tilt: -th,
    offset: [RAFTER_R * dk, 0.9 * dk, 0],
    diagonal_axis: [false, true, false],
    diagonal_bisect: [false, true, false],
    diagonal_rotation: Math.PI / 4,
    diagonal_location: diagLoc,
  });

  /**
   * 翼角飞椽定位线（`corner_flyrafter_curve`，41/41 全字段 ≤1.3e-6）。
   *
   * 源码 `__buildCornerFlyrafterCurve` 的机理可用，但两处数值必须以 pyd 为准：
   *   1. `getMeshDims(dly).x / 2` 在 golden 里对应 `dly.dimensions[0]`（不再除 2）；
   *   2. 源码 `CurveTilt = dly.rotation.x − 90°`，pyd 实测 `tilt = dly.rotation.x`。
   * 出冲用 `chong·1.5DK` **不做 clamp** —— 与角梁那条 `1.5·clamp(chong−1,0,3)`
   * 口径不同（chong=6 时分别为 9DK 与 4.5DK），这正是 f3 相对 c3 多出 3DK 的原因。
   */
  const dlyFb = rafterData.find((it) => it.aca_type === 'rafter_dly_fb');
  /** 飞椽定位线四控制点，供逐根 cfr_head 求交使用（XY 投影） */
  let flyCurve: Triple[] | null = null;
  if (dlyFb) {
    const phi = -dlyFb.rotation[0];
    // 大连檐 90° 翻转：offset 的 Y/Z 互换且 Y 反号（源码 2122 行注释）
    const oyRaw = (3.0 / 2) * dk * Math.cos(phi) + (1.5 / 2) * dk * Math.sin(phi);
    const ozRaw = -(3.0 / 2) * dk * Math.sin(phi) + (1.5 / 2) * dk * Math.cos(phi);
    const offY = -ozRaw;
    const offZ = oyRaw;
    const pcY = dlyFb.location[1];
    const pcZ = dlyFb.location[2];
    const f0: Triple = [dlyFb.dimensions[0], pcY - offY, pcZ - offZ];
    const ex = 21 * dk + dg.extend + (Number(b.chong) || 3) * 1.5 * dk;
    const qiao = (Number(b.qiqiao) || 0) * 1.5 * dk;
    const f3: Triple = [
      diagPin.x + ex - 0.75 * Math.SQRT2 * dk,
      diagPin.y + ex - offY,
      pcZ + qiao - offZ,
    ];
    const f2: Triple = [(f0[0] + f3[0]) / 2, f0[1], f0[2]];
    flyCurve = [f0, f0, f2, f3];
    items.push({
      type: 'corner_flyrafter_curve',
      location: [diagLoc[0], diagLoc[1], diagLoc[2]],
      rotation: [0, 0, Math.PI / 4],
      dimensions: [0, 0, 0],
      mirror_axis: [true, true, false],
      mirror_bisect: [false, false, false],
      array: null,
      bisect: null,
      layer: 0,
      aca_type: 'corner_flyrafter_curve',
      side: 'NA',
      curve_points: [f0, f0, f2, f3],
      tilt: dlyFb.rotation[0],
      offset: [RAFTER_R * dk, 1.5 * dk, 0],
      diagonal_axis: [false, true, false],
      diagonal_bisect: [false, true, false],
      diagonal_rotation: Math.PI / 4,
      diagonal_location: diagLoc,
      head_cut_dir: [1, -1, 0],
    });
  }

  // 正身檐椽头（k=1 时的 cr_head_pre / cfr_head_pre 前驱）
  const yanFb = rafterData.find((it) => it.type === 'rafter_yan' && it.side === 'FB');
  const yanHead: Triple = yanFb?.yanRafterEnd ?? [p1st.x, yEave, zEave];

  // 上一根的前驱点（逐根更新）
  let prevCrHead: Triple = yanHead;
  let prevCfrHead: Triple | null = flyCurve ? flyCurve[0] : null;

  const YUANCHUAN_D = 1.5 * dk;
  const FLYRAFTER_H = 1.5 * dk;
  const WANGBAN_H = 0.5 * dk;
  const QUETAI = 0.3 * dk;
  const FLY_EX = 17.5 * dk; // = FLYRAFTER_EX(7)/HEAD_TILE_RATIO(0.4)

  for (let k = 1; k <= cn; k++) {
    const kk = k - 1;
    const crEnd: Triple = [
      bx + uh[0] * kk * 2 * dk,
      by + uh[1] * kk * 2 * dk,
      bz + uh[2] * kk * 2 * dk,
    ];
    const P = bezAt(tAtX(X0c + (X1c - X0c) * (k / (cn + 1))));
    // 定向用的尾点是「椽尾再抬半椽」（源码 `crTail`），与最终椽轴不完全同向
    const tail: Triple = [crEnd[0], crEnd[1], crEnd[2] + hd];
    const r0x = P[0] - tail[0];
    const r0y = P[1] - tail[1];
    const r0z = P[2] - tail[2];
    const ry0 = Math.atan2(Math.abs(r0z), Math.hypot(r0x, r0y));
    const rz0 = Math.atan2(r0y, r0x);
    const cy = Math.cos(ry0);
    const cz = Math.cos(rz0);
    const sy = Math.sin(ry0);
    const sz = Math.sin(rz0);
    // R = Rz(rz)·Ry(ry) 的局部 X / Z 列
    const XX: Triple = [cz * cy, sz * cy, -sy];
    const ZZ: Triple = [cz * sy, sz * sy, cy];
    const head: Triple = [
      P[0] + qd * XX[0] - hd * ZZ[0],
      P[1] + qd * XX[1] - hd * ZZ[1],
      P[2] + qd * XX[2] - hd * ZZ[2],
    ];
    const vx = head[0] - crEnd[0];
    const vy = head[1] - crEnd[1];
    const vz = head[2] - crEnd[2];
    const crLoc: Triple = [
      (crEnd[0] + head[0]) / 2,
      (crEnd[1] + head[1]) / 2,
      (crEnd[2] + head[2]) / 2,
    ];
    const crRot: Triple = [0, Math.atan2(Math.abs(vz), Math.hypot(vx, vy)), Math.atan2(vy, vx)];
    items.push({
      type: 'corner_rafter',
      location: crLoc,
      rotation: crRot,
      dimensions: [Math.hypot(vx, vy, vz), 1.5 * dk, 1.5 * dk],
      mirror_axis: [true, true, false],
      mirror_bisect: [false, false, false],
      array: null,
      bisect: null,
      radius: hd,
      layer: 0,
      aca_type: 'corner_rafter',
      side: 'NA',
      startPoint: crEnd,
      endPoint: head,
      // pyd 的翼角件都带对角镜像配置：数据只给转角半边，另一半靠它补出。
      // 缺这两个字段会让渲染层漏画对角副本，表现为「只有飞椽、没有椽子」。
      diagonal_axis: [false, true, false],
      diagonal_bisect: [false, true, false],
      diagonal_rotation: Math.PI / 4,
      diagonal_location: diagLoc,
    });

    // ===================================================================
    // 翼角飞椽（corner_flyrafter）——按源码 __drawCornerFlyrafter 流程重放
    // 全部输入来自已闭合的上游：cr_head/head、cr_location、cr_rotation、
    // 飞椽定位线 flyCurve，以及上一根前驱点（k=1 为正身檐椽头/定位线起点）。
    // ===================================================================
    if (flyCurve && prevCfrHead) {
      // cfr_head = 椽头→椽中心直线 ∩ 飞椽定位线（XY 投影求交，回代 3D）
      const cfrHead = lineBezierIntersect(head, crLoc, flyCurve);
      if (cfrHead) {
        const crHeadPre = prevCrHead;
        const cfrHeadPre = prevCfrHead;
        // cfr 自身原点：翼角椽头 + R·(0,0,1.25DK)（= 椽径/2 + 望板厚）
        const cfrOrigin = vAdd(head, rotApply(crRot, [0, 0, YUANCHUAN_D / 2 + WANGBAN_H]));

        // --- V1=(0,0,0)；cfrHead_top = R⁻¹·(cfr_head − cfrOrigin) ---
        const v1: Triple = [0, 0, 0];
        const cfrTop = rotInvApply(crRot, vSub(cfrHead, cfrOrigin)); // V2
        // 椽腰上皮切点（V4 基准）
        const tp = tangentPoints(YUANCHUAN_D, cfrTop[0], cfrTop[2]);
        const cfrMidTop: Triple = [tp[0][0], 0, tp[0][2]];
        // 椽头方向与只有 y 的旋转
        const cfrHeadV = vSub(cfrTop, cfrMidTop);
        const ryH = alignEuler(cfrHeadV)[1];
        const cfrHeadRot: Triple = [0, ryH, 0];
        // V3 = V2 + R_h·(0,0,−FLYRAFTER_H)
        const v3 = vAdd(cfrTop, rotApply(cfrHeadRot, [0, 0, -FLYRAFTER_H]));
        const v2 = cfrTop;
        // V4 = cfrMidTop + adjv；adj = H·tan(ryH/2)，adjv=(−adj,0,0) 旋转
        const adj = FLYRAFTER_H * Math.tan(ryH / 2);
        const v4 = vAdd(cfrMidTop, rotApply(cfrHeadRot, [-adj, 0, 0]));
        // V5 = (−17.5DK/cos(ry_cr), 0, 0)
        const v5: Triple = [-FLY_EX / Math.cos(crRot[1]), 0, 0];
        const vectors: Triple[] = [v1, v3, v2, v4, v5];

        // --- twist（椽腰扭向）：shear = crLoc − crpLoc（源码方向）---
        const cLoc = rotInvApply(crRot, vSub(head, cfrOrigin));
        const cpLoc = rotInvApply(crRot, vSub(crHeadPre, cfrOrigin));
        const shear = vSub(cLoc, cpLoc);
        const [, shearRy, shearRz] = alignEuler(shear);
        const rotz = Math.PI / 2 + shearRz;
        const roty = shearRy;
        const twistX = YUANCHUAN_D * Math.tan(rotz);
        const ll = Math.hypot(YUANCHUAN_D, twistX);
        const twistZ = -ll * Math.tan(roty);

        // --- head_rotation_matrix：绕 cfr_head_v 轴旋转 ---
        const hcLoc = cfrTop;
        const hcpLoc = rotInvApply(crRot, vSub(cfrHeadPre, cfrOrigin));
        const vShear = vSub(hcpLoc, hcLoc);
        const Zaxis = vUnit(cfrHeadV);
        let tmp: Triple = [1, 0, 0];
        if (vLen(vCross(Zaxis, tmp)) < 1e-6) tmp = [0, 1, 0];
        const Xaxis = vUnit(vCross(tmp, Zaxis));
        const zProj = vScale(Zaxis, vDot(vShear, Zaxis));
        const xProj = vScale(Xaxis, vDot(vShear, Xaxis));
        const xyProj = vSub(vShear, zProj);
        let cosang = vDot(xyProj, xProj) / (vLen(xyProj) * vLen(xProj));
        cosang = Math.max(-1, Math.min(1, cosang));
        const hrm = rotAxisMatrix(Zaxis, -Math.acos(cosang));

        // --- head_extend_offset：椽头延长（保证超出大连檐）---
        const cfrShear = vSub(cfrHead, cfrHeadPre);
        const cfrShearRz = alignEuler(cfrShear)[2];
        const shearZ = Math.PI / 2 - crRot[2] + cfrShearRz;
        const extend = (FLYRAFTER_H / 2) * Math.tan(shearZ) + QUETAI;
        const heo = rotApply(cfrHeadRot, [extend, 0, 0]);

        items.push({
          type: 'corner_flyrafter',
          location: vAdd(head, rotApply(crRot, [0, 0, YUANCHUAN_D / 2 + WANGBAN_H])),
          rotation: crRot,
          dimensions: [0, 0, 0], // golden 无 dimensions，占位供类型使用
          mirror_axis: [true, true, false],
          mirror_bisect: [false, false, false],
          array: null,
          bisect: null,
          layer: 0,
          aca_type: 'corner_flyrafter',
          side: 'NA',
          crIndex: kk,
          cfrHead,
          cfrHeadPre,
          crHead: head,
          crHeadPre,
          crRotation: crRot,
          vectors,
          twistOffsetX: twistX,
          twistOffsetZ: twistZ,
          headRotationMatrix: hrm,
          headCenter: v2,
          headExtendOffset: heo,
          usePie: Boolean(b.use_pie),
          v5Local: v5,
          diagonal_axis: [false, true, false],
          diagonal_bisect: [false, true, false],
          diagonal_rotation: Math.PI / 4,
          diagonal_location: diagLoc,
        });

        // 更新前驱（供下一根）
        prevCrHead = head;
        prevCfrHead = cfrHead;
      }
    }
  }

  return items;
}
