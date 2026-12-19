/**
 * 檩位（桁檩剖面）—— 严格复刻 `dataPurlin.getPurlinPos` / `getLiftRatio`
 * ---------------------------------------------------------------------------
 * 数据依据（全部为 `docs/data/golden2/samples/*.json` 的实测输出，非清式常规推导）：
 *  · y / z / x 规则：**50 个实例全部 1e-5 内命中**（diff:purlin 50/50）。
 *    其中盝顶（rs=5，源码 `ROOF_LUDING`；重檐/楼阁下檐同构）的步架走
 *    `luding_rafterspan/n`、山面逐层推一个步架，
 *    juzhe=3 且 rs=5 的举架系数分母解耦到 halfY，见 docs/19。
 *  · 山面 x 规则：庑殿（rs=1）推山、盝顶/下檐（rs=5）推步架、悬山/硬山/悬山卷棚
 *    （rs=3/4/6/7）恒定；歇山（rs=2）山面另有细则，见 Q40。
 *
 * 坐标系：**相对屋顶层原点**（`roofOrigin()`），单位米。
 *   x = 山面方向半跨（正方向）
 *   y = 檐口方向半跨，从檐口向脊递减到 0
 *   z = 标高
 *
 * `getPurlinPos` 返回的是**半边剖面线**，每点是一层檩的 (x, y, z)：
 *   [0] 挑檐桁（dg_extend=0 时不存在）
 *   [1] 正心桁
 *   [2..] 第 1..n 架（[n+1] 即脊）
 */

import type { BData } from './bdata';
import { isJuanpeng } from './bdata';
import { getFloorGrid } from './floor';
import { resolveDougong } from './dougong';

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/**
 * 举架系数序列（const.py:225-228）
 *  · 0 默认 [0.5,0.7,0.8,0.9]（梁思成图纸）
 *  · 1 陡峭 [0.5,1,1.5,2]（亭子）
 *  · 2 平缓 [0.5,0.65,0.75,0.9]（则例推荐）
 *  · 3 由 roof_height 反解（Q22，规则未定）
 */
export const LIFT_RATIO: Record<number, number[]> = {
  0: [0.5, 0.7, 0.8, 0.9],
  1: [0.5, 1.0, 1.5, 2.0],
  2: [0.5, 0.65, 0.75, 0.9],
};

/** 架数 = floor(rafter_count / 2)；奇数时多余那一架**被丢弃**（docs/04 §4.1，B27/B28） */
export function purlinStepCount(b: BData): number {
  return Math.floor(b.rafter_count / 2);
}

/**
 * `juzhe=3`（按屋架高度反解）的归一化系数表
 * ------------------------------------------------------------------
 * 实测（`aca_param_probe.py` 对「歇山仿宋四铺作」扫 `roof_height` 6 档 + `rafter_count` 6 档）：
 *   · 总举高 Σ(coef_i × 步架_i) **精确等于 `roof_height`**（残差 < 1e-5）
 *   · 系数形状只与架数 n 有关，与 roof_height / 步架绝对值无关
 *
 * 表值 = coef_i / Σcoef × 60，即「把 60 份按比例分给 n 架」：
 *   n=1 → [60]
 *   n=2 → [24, 36]
 *   n=3 → [14, 20, 26]
 *   n=4 → [10, 13, 16, 21]
 *   n=5 → [8, 9.5, 11, 13.5, 18]
 *   n=6 → [6.8, 7.55, 8.3, 9.55, 11.8, 16]
 *
 * 递推特征：每多一架，前面所有差值减半，末尾追加一个更大的差值
 * （D₄=[3,3,5] → D₅=[1.5,1.5,2.5,4.5] → D₆=[0.75,0.75,1.25,2.25,4.2]）。
 * Σ 恒为 60。n>6 未测（Q22）。
 */
const JUZHE3_NORM: Record<number, number[]> = {
  1: [60],
  2: [24, 36],
  3: [14, 20, 26],
  4: [10, 13, 16, 21],
  5: [8, 9.5, 11, 13.5, 18],
  6: [6.8, 7.55, 8.3, 9.55, 11.8, 16],
};

/**
 * 举架系数（按架数取前 n 项）
 *
 * juzhe ∈ {0,1,2}：直接取 const.py 的固定序列
 * juzhe = 3：`coef_i = norm_i/60 × (roof_height / 步架_i)`，使 Σ(coef·步架) = roof_height
 *
 * 依据：`dataPurlin.getLiftRatio(bData)` 在 80 次调用中恒返回完整 4 元序列；
 *       juzhe=3 时返回的是「反解前」的占位值，真正生效在 getPurlinPos 内部。
 */
export function getLiftRatio(b: BData, n: number, sx: number[]): number[] {
  if (b.juzhe === 3) {
    // 盝顶/下檐（rs=5）的举架系数 = roof_height / halfY（通进深半跨），
    // 与步架 sx 无关。楼阁示例C 实测 2.22/4.95 = 0.448485（正心抬升与逐架斜率同值）。
    // 旧实现误用 roof_height/sx 且恰好因 rs=5 步架取 halfY 而命中；docs/19 改正步架后
    // 必须把分母解耦到 halfY，否则 juzhe=3 的 rs=5 会偏（48/48 + 楼阁C 2 组）。
    if (b.roof_style === 5) {
      const halfY = getFloorGrid(b).halfY;
      return new Array(n).fill(b.roof_height / halfY);
    }
    const norm = JUZHE3_NORM[Math.min(n, 6)] ?? JUZHE3_NORM[6].slice(0, n);
    const out: number[] = [];
    for (let i = 0; i < n; i++) {
      const w = norm[Math.min(i, norm.length - 1)];
      const s = sx[i] ?? sx[sx.length - 1] ?? 1;
      out.push((w / 60) * (b.roof_height / s));
    }
    return out;
  }
  const seq = LIFT_RATIO[b.juzhe as number] ?? LIFT_RATIO[0];
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push(seq[Math.min(i, seq.length - 1)]);
  return out;
}

/**
 * 步架分段（docs/04 §4.2 四段式）
 *
 *  ① 卷棚族（roof_style ∈ {6,7,8}）：(half_y − 6·DK)/n，前后坡在 ±6DK 收头
 *  ② 盝顶/下檐（roof_style = 5）：luding_rafterspan / n，全架等宽（见 docs/19）
 *     —— pyd 新版把腰檐步架交给「盝顶步架宽」字段，源码 buildBeam.py 的
 *        `roomDepth/rafterCount` 是旧规则，对 rs=5 **不成立**（48/48 实测）。
 *     例：七间重檐 0.88/1、四出抱厦下檐 2.816/2=1.408、亭子 0.55/1。
 *     注意取**该层 bData**（多建筑下檐的 luding_rafterspan 与顶层不同）。
 *  ③ use_hallway：首架 = 最外柱距，其余 (half_y − 首架)/(n−1)
 *  ④ 其余：half_y / n
 *
 * 实测回归：A06 廊步 1.76 = y2、A05 廊步 1.76 = y3、A03 廊步恰等于均分、B18 卷棚 1.3653
 */
export function stepSpans(b: BData, n: number): number[] {
  const { halfY, outerBayY } = getFloorGrid(b);
  if (isJuanpeng(b.roof_style)) {
    const s = (halfY - 6 * b.DK) / n;
    return new Array(n).fill(s);
  }
  if (b.roof_style === 5) {
    return new Array(n).fill(b.luding_rafterspan / n);
  }
  if (b.use_hallway && n >= 2) {
    const s0 = outerBayY;
    const s = (halfY - s0) / (n - 1);
    const out = [s0];
    for (let i = 1; i < n; i++) out.push(s);
    return out;
  }
  return new Array(n).fill(halfY / n);
}

/**
 * 挑檐桁在山面方向的出挑（相对 half_x，单位 DK）。
 *
 * 实测（golden 全库，X[0] − half_x）：
 *  · 庑殿 / 歇山：0 → 就是 `dg_extend`（随 dg_style 变，6/9/8.44 DK 都见过）
 *  · 悬山：14 DK（= 檐椽平出 YANCHUAN_EX）
 *  · 硬山 / 硬山卷棚：3.3 DK
 *  · 卷棚（垂花门 / 回廊）：14 DK
 *  · 歇山卷棚（rs=8）：**不走本表**，与歇山同为 `dg.extend`
 */
const GABLE_EAVE_DK: Record<number, number> = {
  3: 14, // 悬山
  4: 3.3, // 硬山
  6: 14, // 卷棚（垂花门/回廊族）
  7: 3.3, // 硬山卷棚
};

/**
 * 山面 x 序列。
 *
 * 庑殿（rs=1）：`x_k = half_x − Σ(j<k−1) s_j · ts^j`，首层不收（docs/04 §5，100%）
 *              九间庑殿实测 20.68 → 18.92 → 17.336 → 15.9104 → 14.62736
 * 盝顶/下檐（rs=5）：逐层推 `x_k = half_x − k·步架`，无 ts 衰减（docs/19）
 *              步架 = luding_rafterspan/n；七间重檐 15.4→14.52（减 0.88）
 *              四出抱厦下檐 16.192→14.784→13.376（每层减 1.408）
 * 悬山/硬山/卷棚：全部等于 `half_x + 出挑`（檩条通长伸出）
 * 歇山（rs=2）：Q40，暂按「檐步推一步、其余落到山花」实现（见下方注释）
 */
interface SideX {
  /** 挑檐桁的 x（仅 dg_extend>0 时使用） */
  tiao: number;
  /** 正心桁的 x */
  zheng: number;
  /** 第 1..n 层的 x */
  layers: number[];
}

function sideX(
  b: BData,
  n: number,
  sx: number[],
  halfX: number,
  overhang: number,
  shoushan: number,
): SideX {
  const rs = b.roof_style;

  // 悬山 / 硬山 / 悬山卷棚 / 硬山卷棚（3/4/6/7）：檩条通长，**所有层（含正心桁）同一个 x**
  // 依据：三间悬山 5 个点全为 7.584 = 6.688 + 0.896；硬山 4 个点全为 6.5472
  //
  // 例外：rs=8（歇山卷棚）走歇山式 —— 实测「三卷勾连搭.中殿」
  //   11.616(=half_x) → 10.21867(=half_x−s0) → 11.36(=half_x−shoushan) ×2
  if (rs !== 1 && rs !== 2 && rs !== 5 && rs !== 8) {
    const x = halfX + overhang;
    return { tiao: x, zheng: x, layers: new Array(n).fill(x) };
  }

  // 盝顶/下檐（rs=5）：逐层推一个步架，无 ts 衰减系数（docs/19，48/48 实测）
  if (rs === 5) {
    const layers: number[] = [];
    for (let k = 1; k <= n; k++) layers.push(halfX - (b.luding_rafterspan / n) * k);
    return { tiao: halfX + overhang, zheng: halfX, layers };
  }

  if (rs === 1) {
    // 庑殿：逐层推山，第 k 层推 Σ_{j<k} s_j·ts^j（k=1 就推一个步架）
    // 九间庑殿 20.68 → 18.92 → 17.336 → 15.9104 → 14.62736（ts=0.9）
    const layers: number[] = [];
    let acc = 0;
    for (let k = 1; k <= n; k++) {
      acc += sx[k - 1] * Math.pow(b.tuishan, k - 1);
      layers.push(halfX - acc);
    }
    return { tiao: halfX + overhang, zheng: halfX, layers };
  }

  // 歇山（rs=2/8）：源码 `buildBeam.py:236-299`
  //   · 循环里的局部 `cornerBeamRafter = 1 if rafter_count==8 else 0`
  //   · 判据 `n > cornerBeamRafter` 才切到收山位置，否则按檐步架累减
  //   → 前 `cbr+1` 层逐层减步架，其余层落到同一位置 tail：
  //       tail = hx − shoushan − cbr·s0
  //   rc=4/6 → cbr=0：前 1 层累减，其余 tail = hx − shoushan
  //   rc=8   → cbr=1：前 2 层累减，其余 tail = hx − shoushan − s0
  //   rc=10/12/14 → cbr=0：仍只有前 1 层累减（旧实现按 n−2 会算到 3/4/5 层，架数 >8 就错）
  const cbr = b.rafter_count === 8 ? 1 : 0;
  const m = cbr + 1;
  const tail = halfX - shoushan - cbr * sx[0];
  const layers: number[] = [];
  let acc = 0;
  for (let k = 0; k < m && k < n; k++) {
    acc += sx[k];
    layers.push(halfX - acc);
  }
  while (layers.length < n) layers.push(tail);
  return { tiao: halfX + overhang, zheng: halfX, layers };
}

/**
 * 半边檩位剖面（`dataPurlin.getPurlinPos` 的完整复刻）
 *
 * ⚠ 调用前必须先 `clampShoushan(b)`（Blender 侧由 buildBeamFrame 先调），
 *   否则歇山的山花位置会偏。
 */
export function getPurlinPos(b: BData): Vec3[] {
  const { halfX, halfY } = getFloorGrid(b);
  const dg = resolveDougong(b);
  const n = purlinStepCount(b);
  const sx = stepSpans(b, n);
  const coef = getLiftRatio(b, n, sx);

  const rs = b.roof_style;
  // 挑檐桁山面出挑：庑殿/歇山/歇山卷棚/盝顶用 dg.extend，其余按各屋顶样式常数（docs/19）
  //
  // rs=8 曾按「卷棚勾连搭」处理成悬山通长（出挑 0），实测三间悬山切到 rs=8 时
  // 挑檐桁 x = 7.072 = halfX + 0.384（=dg_extend），与歇山同口径 —— 它本就是歇山卷棚。
  const overhang =
    rs === 1 || rs === 2 || rs === 5 || rs === 8 ? dg.extend : (GABLE_EAVE_DK[rs] ?? 0) * b.DK;

  const xs = sideX(b, n, sx, halfX, overhang, Math.min(b.shoushan, shoushanLimitFor(b, sx)));
  const pts: Vec3[] = [];

  // 挑檐桁
  if (dg.extend > 1e-9) {
    pts.push({ x: xs.tiao, y: halfY + dg.extend, z: 2 * b.DK });
  }
  // 正心桁：z = 2·DK + dg_extend × coef[0]
  // 依据：juzhe=0 时 coef[0]=0.5，看起来像 dg_extend/2（此前误判）；
  //       歇山仿宋（juzhe=3, coef[0]=0.313939）实测 0.128+0.169527 = 0.297527 才是真值
  const c0 = coef.length ? coef[0] : 0.5;
  let y = halfY;
  let z = 2 * b.DK + dg.extend * c0;
  pts.push({ x: xs.zheng, y, z });

  for (let k = 0; k < n; k++) {
    y -= sx[k];
    z += sx[k] * (coef[k] ?? coef[coef.length - 1] ?? 0.5);
    pts.push({ x: xs.layers[k] ?? halfX, y, z });
  }
  return pts;
}

/**
 * `dataPurlin.clampShoushan(bData)` —— 收山夹取
 *
 * 源码 `buildBeam.py:281-290`（歇山 / 歇山卷棚，`n > cornerBeamRafter` 分支内）：
 *
 * ```python
 * shoushanLimit = (rafterSpan0              # 檐步架
 *     - con.BOFENG_WIDTH*dk                 # 博缝板厚 1.2 DK
 *     - con.XYB_WIDTH*dk                    # 山花板厚 0.99 DK
 *     - con.BEAM_DEPTH*pd/2)                # 梁架中线 1.1·6DK/2
 * if bData.shoushan > shoushanLimit:
 *     utils.set_aca_prop(buildingObj, 'shoushan', shoushanLimit)
 * ```
 *
 * 这条限值的几何意义：山花板收到「最外一榀梁架（踩步金）中线再让半个梁厚」为止，
 * 再往里收，梁架就会穿出山花。golden 全库 10 个歇山样本的 `shoushan` 都 ≤ 限值
 * （0.59~1.32），所以该分支在源码侧从未被触发 —— 但它是**参数编辑时的护栏**，必须复刻。
 */
export function shoushanLimitFor(b: BData, sx?: number[]): number {
  if (b.roof_style !== 2 && b.roof_style !== 8) return Infinity;
  const spans = sx ?? stepSpans(b, purlinStepCount(b));
  const dk = b.DK;
  const pd = 6 * dk;
  return spans[0] - 1.2 * dk - 0.99 * dk - (1.1 * pd) / 2;
}

/** 同上，自行推导步架（外部调用用这个） */
export function shoushanLimit(b: BData): number {
  return shoushanLimitFor(b);
}

export function clampShoushan(b: BData): number {
  return Math.min(b.shoushan, shoushanLimit(b));
}
