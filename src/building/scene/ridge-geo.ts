/**
 * 屋脊几何（`core/spec/ridge` 的数据 → three 的实例矩阵）
 * ---------------------------------------------------------------------------
 * 纯函数、不碰 React，可在 Node 里直接跑。
 *
 * ## 源码口径（`buildRooftile.py`）
 *
 * 六类脊件各有自己的营造函数，但摆放模式只有三种：
 *
 * | 类型 | 源码 | 摆放 |
 * |---|---|---|
 * | `ridge_top` | `__buildTopRidge:1095` | 沿 **X 直线**阵列，每段长 = `tile_width_real` |
 * | `ridge_front` | `__buildFrontRidge:1525` | 沿**垂脊曲线**阵列（兽前 FIXED_COUNT / 兽后铺满整条） |
 * | `ridge_side_tile` | `__buildSideTile:1669` | 沿**排山线**阵列，步距 = `array_span` |
 * | `ridge_corner` | `__buildCornerRidge:1978` | 沿戗脊曲线阵列，同垂脊 |
 * | `ridge_side` | `__buildSideRidge` | 沿博脊直线阵列 |
 * | `ridge_surround` | `__buildSurroundRidge:1200` | 两条互相垂直的直线阵列 |
 *
 * 沿曲线阵列 = `__arrayRidgeByCurve`：把资产放在曲线原点，加 ARRAY（相对偏移
 * 1.001，避免共面漏水）+ CURVE 修改器。等价于「第 i 件放在弧长 `s_i` 处，
 * 局部 X 沿切向」，所以这里就是求弧长参数化 + 局部标架。
 *
 * ## 资产的局部系
 *
 * 脊件资产（`export-tile-assets.py` 导出，原点 = 脊件底面起点）：
 *
 * ```
 *   X = 脊筒长度（沿脊方向）  Y = 脊宽（水平横向）  Z = 脊高（朝上）
 * ```
 *
 * 所以不必像瓦件那样换轴：只要把标架的 X 对准曲线切向、Z 对准「垂直于切向的
 * 向上方向」即可。曲线在 YZ 平面内时（垂脊 / 排山），这套标架与 Blender
 * CURVE 修改器的 minimize-twist 结果一致。
 *
 * ## 与瓦面的关系
 *
 * 脊件的「坐点」就是曲线的点本身（源码把曲线沿法向外推 6.5·DK，`ridge.ts`
 * 已经算进 `curvePoints`），而资产的原点就在脊件底面上，所以直接放在曲线上。
 */
import { Matrix4, Quaternion, Vector3 } from 'three';
import { sampleCurve } from '../core/spec/curve';
import { meshSurface } from '../core/spec/surface';
import type {
  RidgeCorner,
  RidgeFront,
  RidgeItem,
  RidgeSide,
  RidgeSideTile,
  RidgeSurround,
  RidgeTop,
} from '../core/spec/ridge';
import type { Bool3, TileDim } from '../core/spec/tile';
import type { TileMesh } from '../core/spec/tile-array';
import type { Triple } from '../core/spec/rafter';
import { mirrorSigns } from './tile-geo';
import { eulerFrame, up, type Triple3 } from './geom';

/** 屋脊用到的资产 node 名（筛自 `tile-assets.glb` 的 13 个） */
export const RIDGE_NODE = {
  top: 'ridge_top',
  back: 'ridge_back',
  front: 'ridge_front',
  end: 'ridge_end',
  chiwen: 'ridge_chiwen',
  cornerChiwen: 'ridge_corner_chiwen',
  baoding: 'ridge_baoding',
  chuishou: 'ridge_chuishou',
  taoshou: 'ridge_taoshou',
  eave: 'tile_eave',
  drip: 'tile_drip',
} as const;

/**
 * 跑兽（`__buildPaoshou:1452`）：仙人 → 龙 → 凤 → 狮 → 海马 → 天马 → 狎鱼 →
 * 狻猊 → 獬豸 → 斗牛 → 行什。
 *
 * 索引即源码 `paoshou_0_source … paoshou_10_source`：第 n 只骑在第 n 个兽前
 * 脊筒上，体量依次递减，**不能重排**。
 */
export const PAOSHOU_NODE = [
  'paoshou_0',
  'paoshou_1',
  'paoshou_2',
  'paoshou_3',
  'paoshou_4',
  'paoshou_5',
  'paoshou_6',
  'paoshou_7',
  'paoshou_8',
  'paoshou_9',
  'paoshou_10',
] as const;

export type RidgeNode =
  (typeof RIDGE_NODE)[keyof typeof RIDGE_NODE] | (typeof PAOSHOU_NODE)[number];

/**
 * 程序化板件（无资产）：单位立方体 + 世界矩阵，矩阵基向量长度即尺寸。
 *
 * 目前只有盝顶盖板（源码 `__addLudingBorad` 用 `utils.addCube` 造的素板，
 * 进资产库反而要烘一份 4 块拼的几何，不如直接用盒子）。
 */
export const BOARD_NODE = 'board.box' as const;

/**
 * 脊件接缝的竖直切割面（**数据层坐标**，Blender Z-up）。
 *
 * `no·(p−co) > 0` 为平面外侧，`keepPositive` 决定保留哪一半。渲染端
 * （`Stage` 的 `CutRidge`）会把 co / no 换到 three 世界系再走 `bisect`。
 */
export interface RidgeClip {
  co: V3;
  no: V3;
  keepPositive: boolean;
}

/** 一件脊件：资产名 + 世界矩阵（可带接缝切割面） */
export interface RidgePiece {
  node: RidgeNode | typeof BOARD_NODE;
  matrix: Matrix4;
  /** 需要逐件裁切的接缝（仅交汇处那几件；其余仍是 InstancedMesh） */
  clips?: RidgeClip[];
}

/** `Ridge-Top` 资产在 tileScale = 1 时的长度（`docs/05-资产尺寸事实表`） */
const RIDGE_TOP_ASSET_X = 0.5;
/** 排山线首块勾头让出的搭接量（`buildRooftile.py:ARRAY_TRIM_DK`，DK） */
const ARRAY_STEP_DK = 4.97;
/** 收集时的安全上限（弯脊 + 极短脊件不至于生成上万件） */
const MAX_COUNT = 400;

type V3 = [number, number, number];

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const norm = (a: V3): V3 => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

/** 弧长参数化的折线（曲线先按 NURBS order=4 拍成密集折线，与 Blender 同口径） */
export interface Path {
  pts: V3[];
  acc: number[];
  len: number;
}

/**
 * 卷棚罗锅脊判定：曲线末点落在进深中轴 `y≈0`（尖顶族末点越过中轴到 y<0），
 * 且末段切向水平（`|t_y|>0.9`，即沿进深走、不是朝上爬）。
 * 只有卷棚兽后段需要「沿曲线真弯」——末件直筒会在弧顶露出朝天的方口。
 */
export function isRoundRidge(path: Path): boolean {
  const tail = at(path, path.len);
  return Math.abs(tail.p[1]) < 1e-6 && Math.abs(tail.t[1]) > 0.9;
}

/**
 * 控制点 → 弧长参数化路径。
 *
 * `spline='nurbs'`（默认）对应 `addCurveByPoints(order_u=4)`：垂脊 / 排山线都是
 * NURBS，控制点**不被曲线穿过**；`spline='poly'` 对应戗脊线 —— 它是两片瓦面
 * 求交得到的 POLY 曲线（`__buildCornerRidgeCurve2`），本身就是折线。
 */
export function makePath(points: readonly V3[], spline: 'nurbs' | 'poly' = 'nurbs'): Path | null {
  if (points.length < 2) return null;
  const src = points.map((p) => [...p] as Triple);
  const pts = (
    spline === 'nurbs' ? sampleCurve({ type: '', curvePoints: src }, 32) : (src as unknown as V3[])
  ) as V3[];
  if (pts.length < 2) return null;
  const acc: number[] = [0];
  for (let i = 1; i < pts.length; i++) {
    acc.push(acc[i - 1] + Math.hypot(...sub(pts[i], pts[i - 1])));
  }
  return { pts, acc, len: acc[acc.length - 1] };
}

/** 弧长 s 处的点与切向 */
export function at(path: Path, s: number): { p: V3; t: V3 } {
  const S = Math.min(Math.max(s, 0), path.len);
  let j = 0;
  while (j < path.acc.length - 2 && path.acc[j + 1] < S) j++;
  const seg = path.acc[j + 1] - path.acc[j];
  const w = seg > 1e-12 ? (S - path.acc[j]) / seg : 0;
  const p = add(mul(path.pts[j], 1 - w), mul(path.pts[j + 1], w));
  return { p, t: norm(sub(path.pts[j + 1], path.pts[j])) };
}

const WORLD_UP: V3 = [0, 0, 1];

/**
 * 切向 → 局部标架。
 *
 * `ex` 沿切向、`ez` 取「世界向上在切向法平面上的分量」——这正是 Blender
 * CURVE 修改器对平面曲线的取向。`tilt`（源码 `curve_tilt`，悬山/硬山垂脊
 * 0.2793 rad）绕切向滚转，用来矫正八字拐弯造成的倾斜。
 */
export function frameAt(t: V3, tilt = 0): { ex: V3; ey: V3; ez: V3 } {
  const ex = norm(t);
  const ref: V3 = Math.abs(ex[2]) > 0.98 ? [0, 1, 0] : WORLD_UP;
  let ez = norm(sub(ref, mul(ex, dot(ref, ex))));
  let ey = cross(ez, ex);
  if (tilt) {
    const c = Math.cos(tilt);
    const s = Math.sin(tilt);
    const ez2 = sub(mul(ez, c), mul(ey, s));
    const ey2 = add(mul(ey, c), mul(ez, s));
    ez = ez2;
    ey = ey2;
  }
  return { ex, ey, ez };
}

/** 三个基向量按 `sign` 逐轴取反后 + 位置镜像，等价于 `diag(sign)·M` */
function pushPiece(
  out: RidgePiece[],
  node: RidgeNode,
  p: V3,
  f: { ex: V3; ey: V3; ez: V3 },
  sx: number,
  sy: number,
  sz: number,
  sign: Triple3,
  clips?: RidgeClip[],
): void {
  const ex = [f.ex[0] * sign[0], f.ex[1] * sign[1], f.ex[2] * sign[2]] as V3;
  const ey = [f.ey[0] * sign[0], f.ey[1] * sign[1], f.ey[2] * sign[2]] as V3;
  const ez = [f.ez[0] * sign[0], f.ez[1] * sign[1], f.ez[2] * sign[2]] as V3;
  const q: V3 = [p[0] * sign[0], p[1] * sign[1], p[2] * sign[2]];
  const ax = up(ex[0] * sx, ex[1] * sx, ex[2] * sx);
  const ay = up(ey[0] * sy, ey[1] * sy, ey[2] * sy);
  const az = up(ez[0] * sz, ez[1] * sz, ez[2] * sz);
  const pos = up(q[0], q[1], q[2]);
  const m = new Matrix4().makeBasis(
    new Vector3(ax[0], ax[1], ax[2]),
    new Vector3(ay[0], ay[1], ay[2]),
    new Vector3(az[0], az[1], az[2]),
  );
  m.setPosition(pos[0], pos[1], pos[2]);
  out.push({ node, matrix: m, clips });
}

/**
 * 同一件按 `mirrorAxis` 展开时，切割面也要跟着镜像。
 *
 * 反射 `p' = S·p`（S = diag(sign)）下，平面取 `co' = S·co`、`no' = S·no` 即可：
 * `no'·(p'−co') = no·(p−co)`，有符号距离不变，`keepPositive` 保持原义。
 */
function mirrorClip(c: RidgeClip, sign: Triple3): RidgeClip {
  return {
    co: [c.co[0] * sign[0], c.co[1] * sign[1], c.co[2] * sign[2]],
    no: [c.no[0] * sign[0], c.no[1] * sign[1], c.no[2] * sign[2]],
    keepPositive: c.keepPositive,
  };
}

/** 同一个件按 `mirrorAxis` 展开成 1 / 2 / 4 / 8 件 */
function pushMirrored(
  out: RidgePiece[],
  node: RidgeNode,
  p: V3,
  f: { ex: V3; ey: V3; ez: V3 },
  s: number,
  mirror: Bool3 | undefined,
  sx = s,
  clips?: RidgeClip[],
): void {
  for (const sign of mirrorSigns(mirror ?? [false, false, false])) {
    pushPiece(
      out,
      node,
      p,
      f,
      sx,
      s,
      s,
      sign,
      clips?.map((c) => mirrorClip(c, sign)),
    );
  }
}

/**
 * 沿曲线铺一段脊筒。
 *
 * - `count > 0` → 固定件数（源码 `FIXED_COUNT`）；
 * - 否则铺满 `[start, path.len]`（源码 `FIT_CURVE`）：件数与步距按剩余弧长
 *   均分，保证首尾相接、不留缝。
 */
function arrayAlong(
  out: RidgePiece[],
  path: Path,
  node: RidgeNode,
  opts: {
    start: number;
    pieceLen: number;
    scale: number;
    tilt?: number;
    count?: number;
    mirror?: Bool3;
    /** 起铺点沿弧长再让出的量（源码 `location.x += offset`） */
    endTrim?: number;
    /**
     * 到中轴即停（悬山 / 硬山 / 歇山的山尖）。
     *
     * 垂脊曲线末点越过 y=0（`FRONT_END_DK`，尖顶族 12.5·DK），镜像前那几件
     * 的中心已在 y<0；镜像后它们与原件另一半在 y=0 附近**各叠两件**，侧看就是
     * 吻兽座下两条斜脊互相穿插的菱形网格。源码用 `addModifierMirror` 的
     * `use_bisect` 沿 y=0 平面切开避免重叠；web 端是整件实例化、做不了布尔，
     * 改为不铺越轴件 —— 两坡各止于 y=0 平口对接，由固定在 y=0 的吻兽座盖缝。
     */
    stopAtCenter?: boolean;
    /** 截止弧长（含）：山尖补弯筒时直筒只铺到这里，默认铺到 path.len */
    stopArc?: number;
    /** 切割面所在的弧长（给定时从这里往前推 1.6 件挂 `clipTail`，不按终点估） */
    clipFrom?: number;
    /**
     * 末端接缝切割面：只挂在末尾约一件半的脊件上（交汇处才逐件裁）。
     *
     * 曲线在这里通常已经**外延过切割面**，所以必须裁；不裁就会伸进相邻脊或
     * 露出方口。其余脊件仍走 InstancedMesh，不付逐件裁切的代价。
     */
    clipTail?: RidgeClip | RidgeClip[];
  },
): void {
  const { start, pieceLen, scale } = opts;
  if (pieceLen <= 1e-6) return;
  const end = Math.min(path.len - (opts.endTrim ?? 0), opts.stopArc ?? Infinity);
  const remain = end - start;
  if (remain <= 1e-6) return;
  const n =
    opts.count && opts.count > 0
      ? Math.min(opts.count, MAX_COUNT)
      : Math.max(1, Math.min(MAX_COUNT, Math.round(remain / pieceLen)));
  // 固定件数时保持源码步距（1.001 的间隙照抄）；铺满时均分
  const step = opts.count && opts.count > 0 ? pieceLen : remain / n;
  // 中轴侧：起点在 y>0（前坡）时越轴件是 y<0，反之亦然
  const centerSide = Math.sign(path.pts[0][1]);
  /** 末尾要裁的那几件（从「离终点一件半」起算，宁多勿漏） */
  const tailFrom = opts.clipFrom ?? end - Math.max(step, pieceLen) * 1.25;
  const tailClips = opts.clipTail
    ? Array.isArray(opts.clipTail)
      ? opts.clipTail
      : [opts.clipTail]
    : undefined;
  for (let i = 0; i < n; i++) {
    const s = start + i * step;
    if (s > end + 1e-6) break;
    const { p, t } = at(path, s);
    if (opts.stopAtCenter && centerSide !== 0 && p[1] * centerSide < 0) break;
    const clips = tailClips && s >= tailFrom ? tailClips : undefined;
    pushMirrored(out, node, p, frameAt(t, opts.tilt), scale, opts.mirror, scale, clips);
  }
}

/**
 * 山尖（正脊端 / 硬山悬山歇山的吻兽座下）弯筒补段的弧长范围。
 *
 * 垂脊曲线末点越过中轴到 y<0，直筒整件实例化无法在中轴切齐：越轴件镜像后
 * 两坡各叠两件成菱形交叉。源码用 `use_bisect` 沿 y=0 切开，web 端改为：
 * 直筒铺到中轴前 `stopArc` 停，末段换成沿曲线真弯的补筒（bent-ridge.ts），
 * 补筒末端精确落在中轴 y=0，两半平口对接由吻兽座盖住。
 *
 * - 只对越中轴的尖顶族返回（卷棚末点 y=0 是弧顶，整段交给 BentRidge，不补）；
 * - `start` = 最后一件直筒的末端（覆盖到它，不留缝）；`end` = 中轴弧长。
 */
export function capArcRange(it: RidgeFront, _scale: number): { start: number; end: number } | null {
  if (!it.hasRidgeAfter || it.isSkip) return null;
  const path = makePath(it.curvePoints);
  if (!path || isRoundRidge(path)) return null;
  const side = Math.sign(path.pts[0][1]);
  if (side === 0 || path.pts[path.pts.length - 1][1] * side >= 0) return null;
  let lo = 0,
    hi = path.len;
  for (let k = 0; k < 60; k++) {
    const m = (lo + hi) / 2;
    if (at(path, m).p[1] * side > 0) lo = m;
    else hi = m;
  }
  const centerArc = (lo + hi) / 2;
  // 整段兽后脊筒沿曲线真弯铺到中轴（像卷棚那样一气铺成），末端在 y=0 平面切齐
  // （等价源码 use_bisect），两半平口对接由吻兽座盖缝。
  // 不再拆成「直筒阵列 + 短补筒」——那样直筒末端会在吻兽座外露出朝天的方口。
  const start = it.ridgeAfterOffsetX;
  if (centerArc - start <= 1e-6) return null;
  return { start, end: centerArc };
}

/** 沿直线（方向 `dir`）铺一段脊筒 —— 正脊 / 博脊 / 围脊用 */ function arrayLine(
  out: RidgePiece[],
  node: RidgeNode,
  origin: V3,
  dir: V3,
  opts: {
    start: number;
    length: number;
    pieceLen: number;
    scale: number;
    mirror?: Bool3;
    tilt?: number;
    /** 末端（交汇角）切割面：只挂最后两件 */
    clipTail?: RidgeClip | RidgeClip[];
  },
): void {
  const d = norm(dir);
  const f = frameAt(d, opts.tilt ?? 0);
  const n = Math.max(1, Math.min(MAX_COUNT, Math.round(opts.length / opts.pieceLen)));
  const step = opts.length / n;
  /**
   * 源码把围脊筒 `dimensions.x = tile_width_real`（`__buildSurroundRidge`）：
   * 资产局部 x 长 0.5（tileScale=1）。这里把长轴缩放到步距 `step`（铺满时
   * `step ≈ pieceLen`）、横截面仍按 `scale`；不缩的话件长 0.5·s 通常比步距大，
   * 相邻脊筒互相叠 20% 叠出重影。
   */
  const sx = step / 0.5;
  for (let i = 0; i < n; i++) {
    const p = add(origin, mul(d, opts.start + i * step));
    // 角部两条围脊的端头叠在一个方格里：最后两件挂 45° 切割面，拼成斜接
    const tail = opts.clipTail
      ? Array.isArray(opts.clipTail)
        ? opts.clipTail
        : [opts.clipTail]
      : undefined;
    const clips = tail && i >= n - 2 ? tail : undefined;
    pushMirrored(out, node, p, f, opts.scale, opts.mirror, sx, clips);
  }
}

/**
 * 跑兽一串（`__buildPaoshou:1452`）。
 *
 * 源码把第 n 只放在曲线局部 `x = 端头长 + 脊筒长·(n − 0.5)`、`z = 脊筒高` 处，
 * 再挂 CURVE 修改器吃仰角 —— 也就是「骑在第 n 个兽前脊筒的中缝上、坐在脊背上」。
 * n = 0 的仙人因此落在端头盘子与第一个脊筒的交界处。
 *
 * 局部 z 用标架的 `ez` 抬起来（`ez` 是「垂直于切向的向上方向」，即脊背法向），
 * 而不是世界 Z —— 陡坡段的垂脊上，后者会把跑兽推进脊筒里。
 */
function buildPaoshou(
  out: RidgePiece[],
  path: Path,
  it: { paoshouCount: number; ridgeEndLength: number; ridgeFrontLength: number; mirrorAxis: Bool3 },
  scale: number,
  ridgeHeight: number,
  tilt: number,
): void {
  const n = Math.min(it.paoshouCount, PAOSHOU_NODE.length);
  const L = it.ridgeFrontLength;
  for (let i = 0; i < n; i++) {
    const { p, t } = at(path, it.ridgeEndLength + L * (i - 0.5));
    const f = frameAt(t, tilt);
    const q = add(p, mul(f.ez, ridgeHeight));
    for (const sign of mirrorSigns(it.mirrorAxis)) {
      pushPiece(out, PAOSHOU_NODE[i], q, f, scale, scale, scale, sign);
    }
  }
}

/**
 * 三脊交汇（垂脊 / 戗脊 / 围脊）的**剪切关系**。
 *
 * 现状（修改前）：三种脊各按自己的曲线铺到「数据给的尽头」——
 *   · 戗脊曲线止于两片瓦面最后一行求交处，离围脊角还差 0.2~0.3 m，端头是个
 *     朝天方口；盝顶/腰檐上就是围脊角下露出一个方洞；
 *   · 围脊沿 X / Y 各铺到角点，两条脊筒在角上**整段重叠**成一个方块，
 *     端面互相插着，合角吻底下能看见阶梯；
 *   · 歇山垂脊的曲线是整条檩位剖面（檐口→脊），渲染时从檐口一路铺上来，
 *     越过山花下沿 3 m 多，把戗脊该占的那段也铺了，垂兽还被 clamp 到檐口，
 *     于是同一条举折线上并列两条脊。
 *
 * 这里的口径（与源码 `__bisectSeam` / `use_bisect` 同思路）：**交汇处一刀切**。
 * 交点是可算的：
 *   · 盝顶/腰檐（rs=5）—— 围脊交点 `ridgeCross` 就是三脊（两条围脊 + 戗脊）的
 *     公共角点。用一条过该点、法向沿角平分线 `(1,1,0)/√2` 的**竖直面**同时切
 *     三者：两条围脊各切出 45° 斜接面，戗脊顶端切平，三者端面共面，合角吻正好
 *     坐在这个三角接头上。
 *   · 歇山/歇山卷棚（rs=2/8）—— 交点是**山花下角**：博脊末端所在的进深
 *     （其数据末点是在山花外多延长的一件脊筒，见 `buildSide`）。博脊铺到
 *     这个进深切平（端面封口）；戗脊本来只爬到山花面 `x = xs`，就在那个竖面
 *     上切、留外侧，端面与垂脊外皮齐平。
 *     **垂脊不截**：它沿山花斜边整条铺（用户：垂脊短了不行），交汇处是
 *     戗脊/博脊顶到垂脊的侧面，垂脊自身保持原长、不断开。
 */
interface RidgeJunction {
  /** 交点（数据层坐标） */
  point: V3;
  /** 盝顶/腰檐交汇（两条围脊 + 戗脊）：戗脊曲线要补到角心、按 x=pcut 截断 */
  isLuding?: boolean;
  /** 庑殿：戗脊在吻兽座下按中轴 bisect + 轴线横切收口 */
  isWudian?: boolean;
  /**
   * 戗脊顶端的切口（一刀）：垂直于戗脊**水平轴线**的竖面，过轴线上 `x = 垂脊中线`
   * 的点，留轴线外侧（`keepPositive: false`）。端头沿轴线收在垂脊体内，不穿出。
   * 退化（末段几乎竖直）时退回 `x = 垂脊中线` 竖面、`keepPositive: true`。
   */
  cornerClips: RidgeClip[];
  /** 两条围脊的 45° 斜接面：X 向留 x−y ≥ cx−cy，Y 向留 x−y ≤ cx−cy */
  miterX?: RidgeClip;
  miterY?: RidgeClip;
  /** 歇山：博脊铺到这个进深为止（山花下角） */
  sideEndY?: number;
}

/** 戗脊在交点上「多长出来一截」供切割（相对 tileScale） */
const JUNCTION_EXT_SCALE = 1.2;

/** `ridge_back` 资产半宽（tileScale = 1）—— 围脊斜接面要退到外皮之外 */
const RIDGE_HALF_W = 0.212;

function junctionOf(
  items: readonly RidgeItem[],
  corner: readonly V3[] | undefined,
  scale: number,
  ludingPcutX?: number,
): RidgeJunction | null {
  const round = items.find((i) => i.type === 'ridge_surround') as RidgeSurround | undefined;
  const cornerItem = items.find((i) => i.type === 'ridge_corner') as RidgeCorner | undefined;
  if (!cornerItem) return null;
  if (cornerItem.isLuding && round) {
    const [cx, cy, cz] = round.ridgeCross;
    const half = RIDGE_HALF_W * scale;
    /**
     * 盝顶/腰檐戗脊的切法照源码 `__buildCornerRidge`：
     *
     * ```
     * pcut.x = rafter_pos[-1].x + 4·DK − tile_width_real/2
     *        = ridgeCross.x − pillar_diameter/2 + 4·DK − tile_width_real/2
     * 竖直面 x = pcut.x，clear_outer → 留 x ≥ pcut.x
     * ```
     *
     * 即切口在围脊角**体内**（比角心靠内 0.08~0.13 m），戗脊沿角线爬进
     * 两条围脊的角块里被截断、封口完全包在角块内部，外面只看得到戗脊没入
     * 围脊角、合角吻坐在上面。之前按「过围脊外皮交点 (cx+h, cy+h) 的对角
     * 竖面」切，切面落在角块外棱上、外露一条斜断面，延伸段又穿过角块从内角
     * 伸出来（用户：盝顶还是不对）。
     */
    const cutX = ludingPcutX ?? cx - 0.55 * half;
    /**
     * 围脊：源码每条脊筒阵列 `fit_length = ridgeCross.x/.y` 后再
     * `use_axis=(True,True,False)` 同时镜像 X、Y —— 四个方向共四条边（之前这里
     * 只镜像单轴，只铺出「后面 + 左面」两条边，前边和右边整条缺失）。
     *
     * 长度铺到**外角** `(cx+h, cy+h)`（`zhengjiLengthX/Y + half`），而不是只到
     * 角心 `(cx, cy)`：脊筒端头要伸进合角吻吻身里（用户：左面和后面的围脊
     * 不够长，没有伸到吻兽里面）。角部 `2h×2h` 的方块由一条过**内角**
     * `(cx−h, cy−h)` 与**外角** `(cx+h, cy+h)`、同时也过角心 `(cx, cy)` 的
     * 45° 竖面 `x − y = cx − cy` 斜接：
     *   · X 向围脊（沿 +x，断面 y∈[cy−h,cy+h]）：留 `x−y ≤ cx−cy`（`false`）
     *     —— 外棱 y=cy+h 处留到 x=cx+h（外角），内棱 y=cy−h 处停在 x=cx−h（内角）；
     *   · Y 向围脊（沿 +y，断面 x∈[cx−h,cx+h]）：留 `x−y ≥ cx−cy`（`true`）
     *     —— 外棱 x=cx+h 处留到 y=cy+h，内棱 x=cx−h 处停在 y=cy−h。
     * 这样两臂各是一个完整 45° 端面、拼满外角方块，四边真正拼成封闭矩形，
     * 矩形顶点 `(±(cx+h), ±(cy+h))` 压在合角吻下。此前两臂的 `keepPositive`
     * 取反：两臂的保留三角互换，外棱被切掉一大截、内棱反而伸到 cx+h（出现
     * 缺口与错位，用户：前面和右面缺板子、围脊还是不够长没形成封闭矩形）。
     */
    const miterNo = norm([1, -1, 0]);
    return {
      point: [cx, cy, cz],
      isLuding: true,
      cornerClips: [{ co: [cutX, 0, 0], no: [1, 0, 0], keepPositive: true }],
      miterX: { co: [cx, cy, 0], no: miterNo, keepPositive: false },
      miterY: { co: [cx, cy, 0], no: miterNo, keepPositive: true },
    };
  }
  if (cornerItem.isXieshan && corner && corner.length >= 2) {
    const side = items.find((i) => i.type === 'ridge_side') as RidgeSide | undefined;
    /**
     * 三脊交点是**山花下角**，不是戗脊曲线末点。
     *
     * 实测（七间重檐歇山上层）：垂脊曲线止于进深 7.113（檐口）→ −1（脊），
     * 博脊在山面 `x = 12.08` 上、高 1.786，进深 0 → 4.266；戗脊曲线止于
     * (进深 3.684, 高 2.52) —— 那里只是「戗脊爬升到山花面 `x = 12.08`」的交点，
     * 比山花下角**还高 0.58 进深**。拿它当交点会把垂脊截在 3.684：
     * 垂兽吊在半坡、博脊被切掉 0.58、山花下沿露一段红漆板。
     *
     * 真交点是博脊末端（山花下角）：垂脊在该处高 2.17，断面底 1.96，正好坐在
     * 博脊顶 1.99 上；三者才真的收到一点。
     */
    const sPts = side?.curvePoints ?? [];
    const fPts =
      (items.find((i) => i.type === 'ridge_front') as RidgeFront | undefined)?.curvePoints ?? [];
    /**
     * 博脊的终点要取**数据末点**（`p2 = p1 + ridgeFrontLength`），不是倒数第二点。
     *
     * 源码 `__buildSideRidge` 把 p2 叫「挂尖的头部，外延一脊筒」，`__arrayRidgeByCurve`
     * 用 `FIT_CURVE` 一直铺到 p2 —— 最后那件就是伸进垂脊/戗脊接头里的挂尖，
     * 不是「只为定方向多给的点」。此前渲染在 p1 截断，山面博脊两端各短一件，
     * 看着没伸到两坡脊下（用户：歇山博脊长度不够）。
     *
     * 没有博脊（缺件）时退回戗脊末点。
     */
    const deep = sPts.length ? sPts[sPts.length - 1][1] : corner[corner.length - 1][1];
    /**
     * 戗脊的切割线取**垂脊中线** `x = 11.885`，不是山花面 12.08。
     *
     * 切在山花面时断面正好与垂脊外皮齐平 —— 两个曲面相切、断面暴露在外，
     * 侧面看是一条竖着的硬边加半截封口片（用户：戗脊和垂脊相交的地方切得不好）。
     * 退到垂脊中线，戗脊端头埋进垂脊脊筒体内 0.2 m，封口完全被垂脊盖住，
     * 外皮看是戗脊斜着插进垂脊侧面。
     */
    const xs = fPts.length
      ? Math.abs(fPts[0][0])
      : sPts.length
        ? Math.abs(sPts[0][0])
        : Math.abs(corner[corner.length - 1][0]);
    /**
     * 戗脊顶端的切法：**一刀**，垂直于戗脊**水平轴线**的竖面，过轴线上 x = xs 的点。
     *
     * 为什么不是 `x = xs` 竖直面：戗脊斜着（约 45°）插进去，纵面切掉的是 x < xs
     * 的那半边，靠上/靠外的一侧仍沿自身轴线继续伸，端头能探过垂脊中线和内皮，
     * 从垂脊另一侧穿出来（用户：戗脊伸到垂脊里面后又穿出去，没有被截断）。
     * 垂直轴线的横切面让端头沿轴线正好收在 x = xs；截面横向 ±0.15 m 落在
     * 垂脊 11.673~12.097 的体内，整块都埋住。
     *
     * 不要补第二刀 `x = xs` 竖面：第一刀 `use_fill` 已经补了封口，第二刀会从
     * 封口片里穿过去，切出一堆锯齿碎三角（俯视能看到端头是破的）。
     */
    const E = corner[corner.length - 1];
    const B = corner[corner.length - 2];
    let ux = E[0] - B[0];
    let ud = E[1] - B[1];
    const ul = Math.hypot(ux, ud);
    let cornerClips: RidgeClip[];
    if (ul > 1e-6 && (E[0] - xs) * ux < 0) {
      ux /= ul;
      ud /= ul;
      // 沿轴线从 E 往 x 减小的方向（−ux）走到 x = xs
      const sCut = (E[0] - xs) / -ux;
      cornerClips = [{ co: [xs, E[1] + ud * sCut, 0], no: [ux, ud, 0], keepPositive: false }];
    } else {
      cornerClips = [{ co: [xs, 0, 0], no: [1, 0, 0], keepPositive: true }];
    }
    return {
      point: [xs, deep, 0],
      cornerClips,
      sideEndY: deep,
    };
  }
  /**
   * 庑殿（rs=1）—— 垂脊（源码叫戗脊）顶端收进正脊两端的螭吻。
   *
   * 此前 `junctionOf` 只有盝顶/歇山两支，庑殿直接返回 null：戗脊按
   * `cornerCurveFrom` 铺过中轴 y=0，镜像后两坡各多一条越轴件，在吻兽座下
   * 交成菱形（正视是倒 V 中间的方口），端头也没有封口、穿进吻身。源码对
   * 这条脊用 `use_bisect`（`mirror_bisect=[true,true,false]`）沿中轴切开。
   *
   * 两刀：
   *   · 中轴竖面 y=0，留各半侧 —— 两坡平口对接，由固定在 y=0 的吻兽座盖缝；
   *   · 垂直于戗脊水平轴线的横切面，过轴线与 `bisectCutPoint.x`（源码
   *     `L − 1.23·DK`，落在吻身内）的交点 —— 端头沿轴线收在吻兽体内，
   *     不从中脊另一侧穿出；与歇山同一套「一刀切断，不开第二刀」口径。
   */
  if (corner && corner.length >= 2) {
    const cutX = Math.abs(cornerItem.bisectCutPoint[0]);
    const E = corner[corner.length - 1];
    const B = corner[corner.length - 2];
    let ux = E[0] - B[0];
    let ud = E[1] - B[1];
    const ul = Math.hypot(ux, ud);
    const clips: RidgeClip[] = [];
    if (ul > 1e-6 && (E[0] - cutX) * ux < 0) {
      ux /= ul;
      ud /= ul;
      const sCut = (E[0] - cutX) / -ux;
      clips.push({ co: [cutX, E[1] + ud * sCut, 0], no: [ux, ud, 0], keepPositive: false });
    } else {
      clips.push({ co: [cutX, 0, 0], no: [1, 0, 0], keepPositive: true });
    }
    // 中轴 bisect：镜像时 co/no 的 y 一起翻号、keepPositive 不变，
    // 于是正负两半各自只保留 y 同号的一侧，封口面都落在吻兽座下。
    clips.push({ co: [0, 0, 0], no: [0, 1, 0], keepPositive: true });
    return {
      point: [cutX, 0, cornerItem.bisectCutPoint[2]],
      cornerClips: clips,
      isWudian: true,
    };
  }
  return null;
}

/**
 * 脊件数据 → 实例矩阵表。
 *
 * `wReal` = `tile_width_real`（一个瓦垄宽，来自瓦面网格），正脊脊筒按它定长
 * （源码 `roofRidgeObj.dimensions.x = bData.tile_width_real`）。
 */
export function buildRidgePieces(
  items: readonly RidgeItem[],
  dim: TileDim,
  wReal: number,
  corner?: readonly V3[],
  opts?: {
    /**
     * 前后檐垂脊上是否摆跑兽。源码：`paoshou_count > 0` 且屋顶**不是**歇山 /
     * 歇山卷棚 —— 歇山的垂脊只到山花下沿，兽前段留给戗脊。
     */
    paoshouFront?: boolean;
    /**
     * 盝顶/腰檐戗脊截断面的 x（源码 `pcut.x` = 末椽位 + 4DK − 瓦垄宽/2）。
     * 见 `junctionOf` 的 `isLuding` 分支；缺省时按角心内收 0.55·半宽近似。
     */
    ludingPcutX?: number;
  },
): RidgePiece[] {
  const out: RidgePiece[] = [];
  const s = dim.tileScale;
  const junction = junctionOf(items, corner, s, opts?.ludingPcutX);
  for (const it of items) {
    switch (it.type) {
      case 'ridge_top':
        buildTop(out, it, s, wReal);
        break;
      case 'ridge_front':
        buildFront(out, it, s, dim, opts?.paoshouFront ?? true);
        break;
      case 'ridge_side_tile':
        buildSideTile(out, it, s, dim);
        break;
      case 'ridge_corner':
        buildCorner(out, it, s, corner, dim, junction);
        break;
      case 'ridge_side':
        buildSide(out, it, s, junction);
        break;
      case 'ridge_surround':
        buildSurround(out, it, s, wReal, junction);
        break;
    }
  }
  return out;
}

/** 正脊 + 螭吻；攒尖顶退化为宝顶 */
function buildTop(out: RidgePiece[], it: RidgeTop, s: number, wReal: number): void {
  const ident = frameAt([1, 0, 0]);
  if (it.isBaoding) {
    const p = it.baodingLocation ?? it.location;
    pushPiece(out, RIDGE_NODE.baoding, p, ident, s, s, s, [1, 1, 1]);
    return;
  }

  // 脊筒：段长 = 瓦垄宽（源码先把 dimensions.x 改成 tile_width_real 再阵列）
  const dx = wReal > 1e-6 ? wReal : dim0(it.length);
  const n = Math.max(1, Math.min(MAX_COUNT, Math.round(it.length / dx)));
  const step = it.length / n;
  const sx = step / RIDGE_TOP_ASSET_X;
  for (const sign of mirrorSigns(it.mirrorAxis)) {
    for (let i = 0; i < n; i++) {
      // 源码是「−dims.x/2 起 + mirror bisect」：首段被 x=0 平面切成两半。
      // 这里不做 bisect，改成从 0 起铺满再镜像，等价且不会在脊心叠一层。
      const x = i * step;
      pushPiece(out, RIDGE_NODE.top, [x, it.location[1], it.location[2]], ident, sx, s, s, sign);
    }
  }

  if (!it.useChiwen) return;
  const cx = it.chiwenLocation[0] - (it.wudianChiwenDl ?? 0);
  const flip = it.chiwenFlip ? -1 : 1;
  for (const sign of mirrorSigns(it.mirrorAxis)) {
    pushPiece(
      out,
      RIDGE_NODE.chiwen,
      [cx, it.chiwenLocation[1], it.chiwenLocation[2]],
      ident,
      s * flip,
      s,
      s,
      sign,
    );
  }
}

const dim0 = (v: number) => (v > 1e-6 ? v : 0.4);

/**
 * 前后檐垂脊：端头盘子 + 兽前 + 兽后 + 垂兽。
 *
 * 弧长顺序（源码 `__buildFrontRidge`）：
 * ```
 *   0                      ridge_before_offset                ridge_after_offset_x      len
 *   ├─ 端头盘子 ─┬─ 垂脊兽前（paoshou_count 件）─┬─ 跑兽 ─┬─ 垂脊兽后（铺满）─┤
 *                └─ 垂兽（chuishou_offset_x）───┘
 * ```
 * 跑兽资产未导出，位置留空（`ridgeFront`/`ridgeBack` 的偏移已含跑兽段）。
 */
function buildFront(
  out: RidgePiece[],
  it: RidgeFront,
  s: number,
  dim: TileDim,
  paoshou: boolean,
): void {
  if (it.isSkip) return;
  const path = makePath(it.curvePoints);
  if (!path) return;
  const tilt = it.curveTilt ?? 0;

  if (it.hasRidgeEnd) {
    const { p, t } = at(path, 0);
    pushMirrored(out, RIDGE_NODE.end, p, frameAt(t, tilt), s, it.mirrorAxis);
  }

  if (it.hasRidgeBefore) {
    arrayAlong(out, path, RIDGE_NODE.front, {
      start: it.ridgeBeforeOffset,
      pieceLen: it.ridgeFrontLength * 1.001,
      scale: s,
      tilt,
      count: it.paoshouCount,
      mirror: it.mirrorAxis,
    });
  }

  if (paoshou && it.paoshouCount > 0) {
    buildPaoshou(out, path, it, s, dim.ridgeFrontHeight, tilt);
  }

  // 卷棚兽后段（罗锅脊）改由 BentRidge 沿曲线真弯渲染：直筒实例会在弧顶
  // 露出朝天的方口、左右断开（见 docs/63）。其余屋顶照旧走刚体阵列。
  if (it.hasRidgeAfter && !isRoundRidge(path)) {
    // 尖顶族山尖：直筒在中轴前一整件长处停，末段交给真弯补筒接进吻兽座，
    // 避免越轴件镜像后两坡在中轴叠成菱形交叉。无中轴交点者照旧铺满。
    const cap = capArcRange(it, s);
    arrayAlong(out, path, RIDGE_NODE.back, {
      start: it.ridgeAfterOffsetX,
      pieceLen: it.ridgeBackLength * 1.001,
      scale: s,
      tilt,
      mirror: it.mirrorAxis,
      stopAtCenter: true,
      stopArc: cap?.start,
    });
  }

  if (it.hasChuishou) {
    const sc = it.chuishouOffsetX + it.chuishouExtraOffsetX;
    const { p, t } = at(path, sc);
    pushMirrored(out, RIDGE_NODE.chuishou, p, frameAt(t, tilt), s, it.mirrorAxis);
  }
}

/**
 * 排山勾滴（悬山 / 硬山 / 歇山的山面）。
 *
 * 源码 `__arraySideTile:1394`：勾头 / 滴水资产先绕自身 X 轴转 90°，再沿排山线
 * 以 `-array_span` 为步距阵列（`deform_axis='NEG_X'`）。转到本地就是：
 *
 * ```
 *   局部 X（瓦宽）→ 沿排山线（切向）
 *   局部 Y（瓦长）→ 水平向外、垂直于山面
 *   局部 Z（瓦厚）→ 屋面法向
 * ```
 *
 * 排山线本身在 YZ 平面内，所以「向外」就是 ±X —— 直接取 X 轴的正交分量，
 * 比复刻 Blender 的 twist 更稳。
 */
function buildSideTile(out: RidgePiece[], it: RidgeSideTile, s: number, dim: TileDim): void {
  const path = makePath(it.curvePoints);
  if (!path) return;
  const span = it.arraySpan > 1e-6 ? it.arraySpan : ARRAY_STEP_DK * s * 0.08;

  /**
   * 排山线上的标架。
   *
   * 源码 `deform_axis='NEG_X'` ⇒ 局部 +X 指**下坡**（与曲线正方向相反），
   * 局部 +Y（瓦长）指向山面外、局部 +Z（瓦厚）朝上 —— 三者只有这一种组合
   * 是右手系，所以 ex 必须取 −切向。
   */
  const sideFrame = (t: V3) => {
    const ex = norm([-t[0], -t[1], -t[2]]);
    const ref: V3 = Math.abs(ex[2]) > 0.98 ? [0, 1, 0] : WORLD_UP;
    const ez = norm(sub(ref, mul(ex, dot(ref, ex))));
    const ey = cross(ez, ex);
    return { ex, ey, ez };
  };

  // 滴水：铺满整条排山线（源码 FIT_CURVE），首块让出 0.7 个步距
  const dripCount = Math.max(1, Math.min(MAX_COUNT, Math.floor(path.len / span)));
  for (let i = 0; i < dripCount; i++) {
    const { p, t } = at(path, i * span - it.dripTileOffset[0]);
    pushMirrored(out, RIDGE_NODE.drip, p, sideFrame(t), dim.tileScale, it.mirrorAxis);
  }

  // 勾头：件数 = array_count - 1（源码），首块让出 1.2 个步距
  const eaveCount = Math.max(1, it.arrayCount - 1);
  for (let i = 0; i < eaveCount; i++) {
    const { p, t } = at(path, i * span - it.eaveTileOffset[0]);
    pushMirrored(out, RIDGE_NODE.eave, p, sideFrame(t), dim.tileScale, it.mirrorAxis);
  }

  // 勾头坐中：山尖处一件，绕 Z 转 90°（局部 X→世界 Y、局部 Y→世界 −X）
  const top = at(path, path.len);
  const centerFrame = { ex: [0, 1, 0] as V3, ey: [-1, 0, 0] as V3, ez: [0, 0, 1] as V3 };
  pushMirrored(
    out,
    RIDGE_NODE.eave,
    [top.p[0], 0, top.p[2]],
    centerFrame,
    dim.tileScale,
    it.mirrorAxisCenter,
  );
}

/** 戗脊（庑殿垂脊 / 歇山戗脊）—— 曲线由两片瓦面求交得出，见 `cornerCurveFrom` */
function buildCorner(
  out: RidgePiece[],
  it: RidgeCorner,
  s: number,
  curve: readonly V3[] | undefined,
  dim: TileDim,
  junction: RidgeJunction | null,
): void {
  let pts = (curve && curve.length >= 2 ? curve : it.curvePoints).map((p) => [...p] as V3);
  if (pts.length < 2) return;
  const juncPoint = junction?.isLuding ? junction.point : undefined;
  // 交汇处必须让脊筒**越过**切割面，切口才平（否则末件整件在面内、端头还是原方口）
  if (junction) {
    const a = pts[pts.length - 1];
    const b = pts[pts.length - 2];
    const d = norm(sub(a, b));
    if (junction.isLuding && juncPoint) {
      /**
       * 盝顶：瓦面网格行距 ≈0.4 m，求交最后一行停在外角斜下方约 0.7 m 处
       * （3 间：(4.477,2.276) vs 角心 (3.88,1.768)），直线外延会偏离真角线；
       * 按源码口径戗脊要伸进围脊角、在 `x = pcut` 处截断，所以先补到角心
       * （高度按末段坡度外推），再越过角心一截，保证穿过截断面。
       */
      const cp = juncPoint;
      const planD = Math.hypot(cp[0] - a[0], cp[1] - a[1]);
      const slope = d[2] / Math.max(1e-6, Math.hypot(d[0], d[1]));
      const pC: V3 = [cp[0], cp[1], a[2] + planD * slope];
      const dir = norm(sub(pC, a));
      pts = [...pts, pC, add(pC, mul(dir, 0.8 * s))];
    } else {
      pts = [...pts, add(a, mul(d, JUNCTION_EXT_SCALE * s))];
    }
  }
  const path = makePath(pts, 'poly');
  if (!path) return;

  // 端头盘子（起点）
  const p0 = at(path, 0);
  pushMirrored(out, RIDGE_NODE.end, p0.p, frameAt(p0.t), s, it.mirrorAxis);

  if (it.hasRidgeBefore && it.paoshouCount > 0) {
    arrayAlong(out, path, RIDGE_NODE.front, {
      start: it.ridgeBeforeOffset,
      pieceLen: it.ridgeFrontLength * 1.001,
      scale: s,
      count: it.paoshouCount,
      mirror: it.mirrorAxis,
    });
  }
  if (it.hasRidgeAfter) {
    // 源码把跑兽放进 `has_ridge_after` 这一支：庑殿戗脊有兽后段才摆兽
    if (it.paoshouCount > 0) {
      buildPaoshou(out, path, it, s, dim.ridgeFrontHeight, 0);
    }
    const cStep = it.ridgeBackLength * 1.001;
    const cRemain = path.len - it.ridgeAfterOffset;
    /**
     * 切割面在曲线上的弧长 —— 只按终点往前估「末一件半」是不够的。
     *
     * `buildCorner` 为了让脊筒越过切面，把曲线沿末端切向外延了
     * `JUNCTION_EXT_SCALE·s`（1.2·s ≈ 1.5 m）；交汇面却落在**自然末点之前**
     * （七间重檐歇山：切面在 x=11.885，比自然末点 12.135 还靠上 0.34 进深）。
     * 若按终点算尾件，挂切割面的只有外延那几件，切面前面那一截没挂上、
     * 整段留在垂脊里穿出去（用户：戗脊伸到垂脊里面后又穿出去）。
     */
    let clipFrom: number | undefined;
    const c0 = junction?.cornerClips?.[0];
    if (c0) {
      for (let i = 1; i < path.pts.length; i++) {
        const a = path.pts[i - 1];
        const b = path.pts[i];
        const d0 = (a[0] - c0.co[0]) * c0.no[0] + (a[1] - c0.co[1]) * c0.no[1];
        const d1 = (b[0] - c0.co[0]) * c0.no[0] + (b[1] - c0.co[1]) * c0.no[1];
        if (d0 > 0 !== d1 > 0) {
          clipFrom =
            path.acc[i - 1] + (path.acc[i] - path.acc[i - 1]) * (d0 / (d0 - d1)) - cStep * 1.6;
          break;
        }
      }
    }
    arrayAlong(out, path, RIDGE_NODE.back, {
      start: it.ridgeAfterOffset,
      pieceLen: cStep,
      scale: s,
      mirror: it.mirrorAxis,
      clipTail: junction?.cornerClips,
      clipFrom,
      /**
       * 庑殿戗脊越过中轴到 y<0，镜像后两半各多一条越轴件；源码在这条脊上
       * 用 `mirror_bisect` 沿中轴切开。不铺越轴件，末段由上面的中轴切面
       * 在 y=0 齐平封口，两坡由吻兽座盖缝（与山尖直筒停在中轴前同口径）。
       */
      stopAtCenter: junction?.isWudian,
      /**
       * 定步距：曲线在 `buildCorner` 里为切割外延了 `JUNCTION_EXT_SCALE`，
       * 若走「均分铺满」会把整条戗脊的步距一起拉长 2~4%，一路都是缝。
       */
      count: junction ? Math.max(1, Math.ceil(cRemain / cStep)) : undefined,
    });
  }
  if (it.hasChuishou) {
    const sc = it.chuishouLocationOffset[0];
    const { p, t } = at(path, sc);
    pushMirrored(out, RIDGE_NODE.chuishou, p, frameAt(t), s, it.mirrorAxis);
  }
  if (it.taoshouLocation) {
    // 源码 `taoshouObj.rotation_euler = ccbObj.rotation_euler`：套兽不吃戗脊切线，
    // 直接吃子角梁的欧拉角 `[0, ry, π/4]`，位置是仔角梁头下皮（ridge.ts 已解）
    const f = it.taoshouRotation ? eulerFrame(it.taoshouRotation as Triple3) : frameAt([1, 0, 0]);
    pushMirrored(out, RIDGE_NODE.taoshou, it.taoshouLocation, f, s, it.mirrorAxis);
  }
}

/**
 * 博脊（歇山山花下沿）。
 *
 * 数据第 3 点是从山花下角（p1）再外延一件的「挂尖」头部：源码沿整条曲线
 * `FIT_CURVE` 铺满，末件伸进垂脊/戗脊的接头里。这里沿整条路径铺到 p2，
 * 并在 p2 以竖面切平封口 —— 之前在 p1 截断会短一整件（用户：博脊长度不够）。
 */
function buildSide(
  out: RidgePiece[],
  it: RidgeSide,
  s: number,
  junction: RidgeJunction | null,
): void {
  const path = makePath(it.curvePoints);
  if (!path) return;
  const pieceLen = 0.5 * s * 1.001;
  let stopArc: number | undefined;
  let clipTail: RidgeClip | undefined;
  if (junction?.sideEndY !== undefined) {
    let j = -1;
    for (let i = 1; i < path.pts.length; i++) {
      if (path.pts[i - 1][1] <= junction.sideEndY && path.pts[i][1] >= junction.sideEndY) {
        j = i;
        break;
      }
    }
    if (j > 0) {
      const a = path.pts[j - 1];
      const b = path.pts[j];
      const w = (junction.sideEndY - a[1]) / (b[1] - a[1] || 1);
      const cutArc = path.acc[j - 1] + (path.acc[j] - path.acc[j - 1]) * w;
      /**
       * 铺到 `cutArc + 0.7 件` 而不是 `+1 件`：端点要落在**某件体内**，那一件才会
       * 被切出封口断面（`fill`）。正好铺到切面上时末件整件落在面外、被整件丢弃，
       * 端头剩脊筒原生的开口——从侧面能看进筒里。
       */
      stopArc = cutArc + pieceLen * 0.85;
      clipTail = {
        co: [it.curvePoints[0][0], junction.sideEndY, 0],
        no: [0, 1, 0],
        keepPositive: false,
      };
    }
  }
  arrayAlong(out, path, RIDGE_NODE.front, {
    start: 0,
    pieceLen,
    scale: s,
    mirror: it.mirrorAxis,
    stopArc,
    clipTail: clipTail ? [clipTail] : undefined,
    /**
     * 定件数 = 步距恒为 `pieceLen`（资产长 0.5 × 1.001）。
     *
     * 不给 `count` 时 arrayAlong 走「均分铺满」：`n = round(remain/pieceLen)`，
     * 步距 = remain/n 会比件长多出零点几毫米到 1~2 cm —— 脊筒之间的缝就是这么来的
     * （用户：脊筒之间缝太大了）。这里按件长定步距，多铺的半件由 `clipTail` 切掉。
     */
    count: stopArc ? Math.ceil(stopArc / pieceLen) : undefined,
  });
}

/**
 * 围脊（盝顶/腰檐）：横向 + 纵向两条，用 `ridge_back`，按 X / Y 两轴镜像成四条边。
 *
 * 每条边铺到**外角** `(cx+h, cy+h)`（源码 `fit_length = ridgeCross.x/.y`，端头
 * 原先只到角心、没伸进吻兽）。交汇处用一条过内角 `(cx−h, cy−h)` 与外角
 * `(cx+h, cy+h)` 的 45° 竖面 `x−y = cx−cy`（`miterX` / `miterY`，保留侧相反）
 * 把外角 `2h×2h` 方块分成两块三角形：两臂各留一个完整 45° 端面、拼满外角，
 * 合角吻跨坐在斜缝上把两个端头压住。
 */
function buildSurround(
  out: RidgePiece[],
  it: RidgeSurround,
  s: number,
  wReal: number,
  junction: RidgeJunction | null,
): void {
  const [cx, cy, cz] = it.ridgeCross;
  const dx = wReal > 1e-6 ? wReal : 0.4;
  /**
   * 四条边都要铺：源码围脊阵列后再 `mirror use_axis=(True,True,False)`，
   * 每条脊线镜像出四个方向（±X 两条、±Y 两条）。这里直接按 `it.mirrorAxis`
   * 展开成四臂 —— 只镜像单轴的话只会有「后 + 左」两条边，前、右两条整条缺失。
   */
  const mirror = it.mirrorAxis ?? ([true, true, false] as Bool3);
  /**
   * 铺到外角 `(cx+h, cy+h)`：`h = 0.212·s` 是脊筒半宽，长出去的一段伸进合角吻
   * 吻身里（用户：围脊不够长，没伸到吻兽里面）。角部方块由 45° 斜接面
   * （`miterX` / `miterY`，过内角与外角对角线）分给两臂。
   */
  const half = RIDGE_HALF_W * s;
  const lenX = it.zhengjiLengthX + half;
  const lenY = it.zhengjiLengthY + half;
  // 源码只造半条再镜像：这里同样生成 [0, 半长] 再按 X、Y 两轴镜像
  arrayLine(out, RIDGE_NODE.back, [0, cy, cz], [1, 0, 0], {
    start: 0,
    length: lenX,
    pieceLen: dx,
    scale: s,
    mirror,
    clipTail: junction?.miterX,
  });
  arrayLine(out, RIDGE_NODE.back, [cx, 0, cz], [0, 1, 0], {
    start: 0,
    length: lenY,
    pieceLen: dx,
    scale: s,
    mirror,
    clipTail: junction?.miterY,
  });

  // 盖板（源码 `__addLudingBorad` 叫「盖板」，围脊内侧的**红漆竖板**）：
  // 中心线在**桁正上方** `pCross = purlin_pos[-1]`（`bd.x / bd.y`，比围脊角心靠内
  // 半柱径），不是围脊中心线 `ridgeCross`；长 = 2·桁半长，源码 X/Y 各一块再按
  // 镜像轴展开成四面 —— 四面拼成封闭矩形（此前只铺了 +y / +x 两条、还铺在围脊
  // 中线上：用户：前面和右面没有那个红色板子，它应该在桁的正上方、围脊的里面）。
  const bd = it.ludingBoard;
  pushBoard(out, [0, bd.y, bd.z], 2 * bd.x, bd.thickness, bd.height, 0);
  pushBoard(out, [0, -bd.y, bd.z], 2 * bd.x, bd.thickness, bd.height, 0);
  pushBoard(out, [bd.x, 0, bd.z], 2 * bd.y, bd.thickness, bd.height, Math.PI / 2);
  pushBoard(out, [-bd.x, 0, bd.z], 2 * bd.y, bd.thickness, bd.height, Math.PI / 2);

  // 合角吻（源码 `hejiaowen_source` → 资产 `CornerChiwen`）：
  //   · 初始那件 rot z = 180°，再以 45° 斜轴镜像出第二件（朝另一条脊）
  //   · 最后以 tileRoot 的 X / Y 轴各镜像一次 → 四角共 8 件
  // 两件同放在角点，各自占角的一条边，拼成「L」。
  //
  // ⚠ frame 必须按**世界系**给（绕世界 z 转），`pushPiece` 内部还会做一次
  //   `up(x,y,z)=[x,z,y]`；若在这里直接用 three 的 R_y，高度会被转到水平（吻躺倒）。
  const yaw = (th: number): { ex: V3; ey: V3; ez: V3 } => ({
    ex: [Math.cos(th), Math.sin(th), 0],
    ey: [-Math.sin(th), Math.cos(th), 0],
    ez: [0, 0, 1],
  });
  for (const sx of [1, -1]) {
    for (const sy of [1, -1]) {
      // 吻头朝各自那条脊的外侧：资产吻头在本地 −X，转到 (sx,0) / (0,sy)
      pushPiece(
        out,
        RIDGE_NODE.cornerChiwen,
        [sx * cx, sy * cy, cz],
        yaw(sx > 0 ? Math.PI : 0),
        s,
        s,
        s,
        [1, 1, 1],
      );
      pushPiece(
        out,
        RIDGE_NODE.cornerChiwen,
        [sx * cx, sy * cy, cz],
        yaw(sy > 0 ? -Math.PI / 2 : Math.PI / 2),
        s,
        s,
        s,
        [1, 1, 1],
      );
    }
  }
}

/** 单位立方体 + `T·R·S` 世界矩阵（尺寸写进缩放，渲染端用 1×1×1 的盒子） */
function pushBoard(
  out: RidgePiece[],
  p: V3,
  len: number,
  thick: number,
  height: number,
  rotY: number,
): void {
  // `up(x,y,z) = [x, z, y]`：世界高度 z → 渲染 y，世界厚度 y → 渲染 z
  const m = new Matrix4().compose(
    new Vector3(...up(p[0], p[1], p[2])),
    new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), rotY),
    new Vector3(len, height, thick),
  );
  out.push({ node: BOARD_NODE, matrix: m });
}

/* ────────────────────────── 戗脊线：两片瓦面求交 ────────────────────────── */

/**
 * 两片瓦面求交 → 戗脊线（`__buildCornerRidgeCurve2:1920` 的 web 版）。
 *
 * 源码用 Blender 的 `mesh_mesh_intersection` 求交，再沿 z 下移
 * `tile_height + 1.5·DK`（脊筒埋进瓦里），最后把起点（檐角）沿脊向外延长
 * `2·DK·√2`（`EAVETILE_EX` 的勾滴出檐）。
 *
 * 这里不解布尔：两片瓦面在脊线处互相插入，交线就是「前坡某一行上
 * `z_前坡 = z_两山` 的那个点」。逐行扫描 + 线性插值即可，精度受网格行距限制
 * （行距 ≈ 步架/瓦长 ≈ 0.5 m），所以只在行与行之间做一次二分式插值。
 */
export function cornerCurveFrom(
  xMesh: TileMesh,
  yMesh: TileMesh,
  dk: number,
  tileHeight: number,
): V3[] {
  const rows = xMesh.verts as unknown as V3[][];
  const gy = meshSurface(yMesh, 'x');
  const out: V3[] = [];
  for (const row of rows) {
    // 行内从内（x 小）往外扫。两片瓦面的上下关系随行而变（檐口行外高内低、
    // 脊行内高外低），所以不假设翻转方向：先找变号点，找不到就取 |差| 最小处。
    //
    // 有效性门槛（歇山戗脊，见 docs/63 §12）：
    //   真交点 = 两片瓦面在该行「变号」（一高一低）。找不到变号时有两种情况：
    //     · 整行差值为负（前坡略低于两山，交于网格边界）——檐口行，有效，保留；
    //     · 整行差值为正（前坡整行高于两山）——根本没有交点，戗脊到此为止。
    //   歇山两山网格只到山花下沿，靠脊行前坡整行高于两山，旧实现取「最小差点」
    //   硬凑，造出后 10 个 |x| 塌到 0 的假点。判据用符号而非阈值：全库扫描下
    //   庑殿/盝顶/攒尖无「整行为正」的行，歇山首次出现即山花下沿、之后不复现。
    let prevD: number | null = null;
    let prevI = -1;
    let hitA = -1;
    let hitB = -1;
    let bestI = -1;
    let bestD = Infinity;
    // 数值零门槛：盝顶平顶瓦面两片网格 z 完全相同，差值是 ±1e-16 噪声；
    // 不滤掉会把平台噪声当成变号交点，在平顶上造出假戗脊点。
    const DEPS = 1e-7;
    for (let i = 0; i < row.length; i++) {
      const p = row[i];
      const zy = gy.z(p[0], p[1]);
      if (zy === null) {
        prevD = null;
        continue;
      }
      const d0 = p[2] - zy;
      const d = Math.abs(d0) <= DEPS ? 0 : d0;
      if (prevD !== null && ((prevD < 0 && d > 0) || (prevD > 0 && d < 0))) {
        hitA = prevI;
        hitB = i;
        break;
      }
      if (Math.abs(d) < Math.abs(bestD)) {
        bestD = d;
        bestI = i;
      }
      prevD = d;
      prevI = i;
    }
    // 无变号且整行不低（最小差 ≥ −门槛）：没有真交点，戗脊到此为止（歇山止于山花下沿；
    // 盝顶平台行 d≡0 也在此停，曲线止于平顶角点前的最后一行）。
    if (hitA < 0 && bestD > -DEPS) break;
    let a: V3 | null = null;
    let b: V3 | null = null;
    if (hitA >= 0) {
      a = row[hitA];
      b = row[hitB];
    } else if (bestI >= 0) {
      a = row[bestI];
      b = row[bestI];
    }
    if (!a || !b) continue;
    const za = gy.z(a[0], a[1]);
    const zb = gy.z(b[0], b[1]);
    if (za === null || zb === null) continue;
    const da = a[2] - za;
    const db = b[2] - zb;
    const w = Math.abs(da - db) < 1e-9 ? 0 : da / (da - db);
    out.push([a[0] + (b[0] - a[0]) * w, a[1] + (b[1] - a[1]) * w, a[2] + (b[2] - a[2]) * w]);
  }
  if (out.length < 2) return out;
  // 脊筒下沉：瓦层高度 + 1.5·DK
  const drop = tileHeight + 1.5 * dk;
  for (const p of out) p[2] -= drop;
  // 起点外延（勾滴出檐）
  const d = norm(sub(out[0], out[1]));
  out.unshift(add(out[0], mul(d, 2 * dk * Math.SQRT2)));
  return out;
}
