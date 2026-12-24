/**
 * 望板数据（`dataWangban.getWangbanData`）—— 椽望层，瓦面的基层
 * ---------------------------------------------------------------------------
 * 输入：bData + 椽位剖面（`rafterPos`，= 檩位去掉挑檐桁，檐口在前）+ 椽件数组
 * 输出：与 pyd 同构的构件描述数组（location 是**盒体几何中心**，rotation 是欧拉角）
 *
 * 数据来源：`docs/data/golden-wangban/samples/*.json`（补 hook 后采的 15 个模板、
 * 162 条记录）。`dataWangban.pyd` 无源码，因此每条公式都是「黑盒探测 + 全量对账」
 * 得到的，不是清式推导值 —— 依据写在对应常数旁。
 *
 * ## 坐标与语义（与 pyd 逐位对齐）
 *
 *  · 剖面是**半边**：每点 `(x, y, z)`，`x` = 该层檩的**半长**（通面阔 = 2x，
 *    另一半由 `mirrorAxis[0]` 镜像），`y` = 从檐口向脊递减，`z` = 标高。
 *  · `addCube` 语义：几何中心在 `location`，局部 ±dim/2，欧拉 XYZ。
 *  · `setOrigin(obj, origin_offset)` 只移原点、不动几何；随后 `dimensions.x += extendHyp`
 *    会**以新原点为中心**沿局部 X 拉长 —— 渲染层按「先放盒、再绕 origin 缩放」复原。
 *
 * ## 盒体四类的闭合公式
 *
 * 前后檐 `fb`：逐架一个盒体，取相邻两檩连线
 * ```
 *   location = mid + (0,0,2.75·DK) + n·(1.0·DK)    n = 平面内上法向
 *   rotation = [0, atan2(−u_z, −u_y), −π/2]          局部 X 指向「檐→脊」
 *   dimensions = [|AB| + ΔL, cross, 0.5·DK]
 *   originOffset = [dimensions.x/2, 0, 0]
 *   extendHyp = (dg_extend + 14·DK)/cosθ − 1.8·DK    仅檐口那一架
 * ```
 * 2.75·DK = 檩半径 2 + 椽半径 0.75（椽轴心落在檩上皮）；1.0·DK = 椽半径 0.75 + 半厚 0.25。
 * 两点剖面时上式逐位命中（`scripts/blender/probe-wangban-grid.py` 扫 12 组 (Δy,Δz)）。
 *
 * ΔL（端头修正，由 83 条 `fb` 记录回归）：
 *  · 普通架 `0.75·DK·(tanθ_i − tanθ_{i+1})` —— 与上层坡度的斜切差（0.75 = 椽半径）；
 *  · 脊架（剖面末点 y≈0）`+DK·tanθ` —— 望板越过脊檩压住另一半；
 *  · 卷棚（末点 y>0）与单架：0。
 *
 * `cross` = `i === 0 ? x₁ : max(x_i, x_{i+1})`（檐口架只到第 1 架檩，翼角另算；
 * 其余架取包络：推山取外端、收山取山花线）。33 条记录零例外。
 *
 * 两山 `lr`：同一生成器换成「沿 X 下坡」
 * ```
 *   rotation = [0, atan2(−u_z, −u_x), −π]
 *   location = mid + (0,0,2.75·DK) + n·(1.0·DK)      n 在 (x,z) 平面
 *   cross    = i===0 ? y₁ : max(y_i, y_{i+1})
 * ```
 * **只在 x 变小的架出现**（山面坡存在）：33 条记录「x 递减架数」与 `lr` 件数 33/33 相等。
 *
 * 山花补齐 `tympanum`：剖面里**只要出现 x 变大**（收山后山花线又退回外侧）就发一件；
 * 几何同第 0 架 `fb`，只把 cross 放宽到山花线 `x_last`，`mirrorAxis` 为 `[false,true,false]`。33/33。
 *
 * 压飞尾 `flywang`：由**飞椽**派生，一条 `rafter_fly` 一件
 * ```
 *   L = 飞椽长 − 1.8·DK
 *   location = 飞椽中心 + u·(L/2) + n·(0.25·DK)
 * ```
 * 35 条记录：`ΔL/DK = 1.800 ± 0.000`、`along/L = 1.000 ± 0.000`、`法向/DK = 0.250 ± 0.000`。
 *
 * ## 尚未实现（下一批）
 *  · `bisect`（山面 45° 切角，fb 33 件 / lr 46 件 / tympanum 13 件）——
 *    数据层的出现判据还没定死，几何层需要按半空间裁盒体，放到「翼角」那批一起做
 *  · `corner_rafter` / `corner_flyrafter`（翼角 bmesh，49 件）
 *  · `wangban_juanpeng`（卷棚曲线 + bevel）
 *  · `bofeng` / `xiangyanban` / `shanwall`（山面收头，23 件）
 */

import type { BData } from './bdata';
import { isJuanpeng } from './bdata';
import { resolveDougong } from './dougong';
import { getFloorGrid } from './floor';
import { clampShoushan, getLiftRatio, purlinStepCount, stepSpans } from './purlin';
import type { RafterItem, Triple } from './rafter';

export type WangbanType =
  | 'wangban_fb'
  | 'wangban_lr'
  | 'wangban_tympanum'
  | 'wangban_flywang'
  | 'wangban_corner_rafter'
  | 'wangban_corner_flyrafter'
  | 'wangban_juanpeng'
  | 'bofeng'
  /** 博缝板上的雪花钉（源码 `__buildBofengNails`，join 进板前单独刷金色） */
  | 'bofeng_nail'
  /** 歇山山花板（`__buildBofeng` 第 2 段：复用同一块 `BargeBoard`，裁到椽架） */
  | 'shanhua'
  | 'xiangyanban'
  | 'shanwall';

export interface WangbanItem {
  type: WangbanType;
  location: Triple;
  rotation: Triple;
  dimensions: Triple;
  /** 檐口端沿局部 X 的额外拉长（`dimensions.x += extendHyp`，以 originOffset 为中心） */
  extendHyp: number;
  /** `setOrigin` 的原点偏移（局部坐标，通常 = [dimensions.x/2, 0, 0]） */
  originOffset: Triple;
  mirrorAxis: [boolean, boolean, boolean];
  mirrorBisect: [boolean, boolean, boolean];
  mirrorMerge: boolean;
  /** 45° 山面剪裁（`utils.addBisect`，direction='Z'）：半空间，保留 `clearOuter ? 负侧 : 正侧` */
  bisect?: Bisect;
  /** 翼角两类用：bmesh 的原始点列（绝对坐标），盒体的 loc/rot/dim 对它们无意义 */
  origin?: Triple;
  /** 翼角椽望板：檐口线（大连檐）15 点，`cr_rotations` 比它少 2 个 */
  crEnds?: Triple[];
  crStartPoints?: Triple[];
  crRotations?: Triple[];
  /** 翘飞椽望板：檐口线 15 点 + 翘飞椽尾 13 点 */
  cfrHeads?: Triple[];
  cfrLocations?: Triple[];
  cfrRotations?: Triple[];
  /** 望板挤出厚度方向用的「檐椽姿态」= 正身檐椽 FB 的 rotation */
  yanRotation?: Triple;
  diagonalAxis?: [boolean, boolean, boolean];
  diagonalBisect?: [boolean, boolean, boolean];
  diagonalRotation?: number;
  diagonalLocation?: Triple;
  /** 卷棚望板：圆脊三点（局部坐标，x=0），用样条/挤出铺面 */
  curvePoints?: Triple[];
  curveHeight?: number;
  curveWidth?: number;
  curveResolution?: number;
  /** 象眼板 / 山墙：轮廓多边形（绝对坐标，含镜像前的一半） */
  verts?: Triple[];
  xybWidth?: number;
  shanqiangWidth?: number;
  tileBase?: number;
  bottom?: { height: number; length: number; width: number; location: Triple };
  acaType?: string;
  layer?: number;
  /** 博缝板：上沿曲线点（绝对坐标）+ 板高/外伸/板厚 */
  ridgeCurveVerts?: Triple[];
  bofengHeight?: number;
  bofengExt?: number;
  bofengWidth?: number;
  /** 渲染用板高 = `bofengHeight − 勾滴瓦高 + bofengExt`（源码在 `__buildBofeng` 里现算） */
  bofengDrawH?: number;
  bofengTileScale?: number;
  /**
   * 檐口端是否做资产那圈**波浪形收头**（`BargeBoard` 正面轮廓）。
   * 除歇山族外都做；歇山按用户口径保持原来的直切（端头埋在排山勾滴与角梁之间，
   * 波浪看不出来，且会与 45° 裁切抢空间）。
   */
  bofengEndWave?: boolean;
  cornerBeamRafter?: number;
  useNails?: boolean;
  /** 雪花钉：每朵的中心（板外皮 x + 檩位 y/z），`bofeng_nail` 专用 */
  nailCenters?: Triple[];
  /** 雪花钉球半径（0.6·DK）与 6 颗环的半径（2·DK） */
  nailR?: number;
  nailSpan?: number;
  /**
   * 山花板（`__buildBofeng` 第 2 段）：**同一块 `BargeBoard`** 复制后
   * + 高 `y_total/2`（超长，靠裁切收）→ 同一条曲线的 CURVE 变形 → 镜像 →
   * 水平一刀「只做到与檐椽架的交点」。几何上 = 博缝板下沿那圈再往下挂，
   * 到 `shanhuaZCut` 一刀切平，所以上沿直接复用 `bofengDrawH`。
   */
  shanhuaZCut?: number;
  /** 山花板厚 = 1.2·DK（源码同样用 `BOFENG_WIDTH`） */
  shanhuaWidth?: number;
  /** 山花板**内皮** x（= 博缝板内皮退进 `(BOFENG_WIDTH+XYB_WIDTH)/2 = 1·DK`） */
  shanhuaX?: number;
  /**
   * 山花板彩画的分界标高（绝对 z，= 博脊上皮）。
   *
   * 源码 `texture.__setShanhua` 把山花板**复制一份、在博脊上皮处裁开**：
   * 以上那块（`shanghuaTopObj`）法线朝外的板面刷 slot1 彩画 `shanhua_Diffuse.jpg`，
   * 以下留 slot0 红漆；两件再 join。所以本层按这条标高把山花拆成
   * `shanhua`（下，红漆）+ `shanhua_paint`（上，彩画贴图）两段。
   *
   * ```
   *   paintZ = 山花下沿(shanhuaZCut) + ROOFMUD_H·DK + 博脊高 − XYB_WIDTH·DK/2
   * ```
   * 博脊高取资产 `ridgeFront_source.dimensions.z × DK/DEFAULT_DK = 7.549·DK`
   * （**不乘** `tile_scale` —— 源码 `scale = dk/con.DEFAULT_DK`）。
   */
  shanhuaPaintZ?: number;
  bofengMat?: string;
  position?: 'L' | 'R';
  pCut?: Triple;
  cutdir?: Triple;
  cutPoint?: Triple;
}

/**
 * 剪裁半空间。几何层照 `utils.addBisect` 的 `direction='Z'` 分支复原：
 * ```
 *   normal = rot90z(pEnd.xy − pStart.xy)          // (x,y) → (−y,x)，再归一化
 *   plane_co = pCut
 *   clear_outer → 删 normal·(p−pCut) > 0 的一侧
 * ```
 * 注意 `pStart/pEnd` 只用来定**法向**，切面位置完全由 `pCut` 决定 —— 所以
 * tympanum 那条固定 `[0,0,0] → [−1,−1,0]` 的对角法向是合法的。
 */
export interface Bisect {
  pStart: Triple;
  pCut: Triple;
  pEnd: Triple;
  clearOuter: boolean;
  clearInner: boolean;
}

/** 望板厚 = 0.5·DK（162/162 记录 `dimensions.z` 逐位相等） */
const THICK_DK = 0.5;
/** 椽轴心高出檩中心 = 檩半径 2 + 椽半径 0.75 */
const SEAT_DK = 2.75;
/** 椽轴心 → 望板中面 = 椽半径 0.75 + 半厚 0.25 */
const OFFSET_DK = 1;
/** 檐口端收进 = 里口木厚 1.8·DK（= `lkm` 的 dimensions.z） */
const EAVE_TRIM_DK = 1.8;
/** 端头斜切系数 = 椽半径 0.75·DK */
const MITER_DK = 0.75;
/** 压飞望板：比飞椽短 1.8·DK，中面比飞椽轴心高 0.25·DK */
const FLY_CUT_DK = 1.8;
const FLY_OFF_DK = 0.25;
/** 45° 剪裁面沿 x 的内移：前后檐朝外 1.5·DK、两山朝内 1.5·DK、山花补齐 2.125·DK */
const BISECT_DK = 1.5;
const BISECT_TYMPANUM_DK = 2.125;
/** 卷棚圆脊：p1 比 p0 再抬 1.75·DK（三档坡度实测恒为 0.112 / DK 0.064） */
const JUANPENG_POP_DK = 1.75;
/** 博缝板：上沿曲线 = 剖面各点沿上法向偏移 6.5·DK（31 件 spread 0.0000） */
const BOFENG_OFF_DK = 6.5;
/** 博缝板：檐口外点比檐口檩外再出 22·DK（= 檐椽平出 14 + 飞椽平出 7 + 1） */
const BOFENG_EAVE_DK = 22;
/** 博缝板：檐口外点的绝对 z（正心桁基准面之上 0.695·DK，多模板恒定） */
const BOFENG_EAVE_Z_DK = 0.695;
/** 博缝板高 = 8.5·DK；板厚 = 1.2·DK（`con.BOFENG_WIDTH`） */
const BOFENG_H_DK = 8.5;
const BOFENG_W_DK = 1.2;
/**
 * 排山勾滴的瓦高（资产单位，DK=0.08 下的米数；`Circular-Tile` 的 dimensions.z）。
 * 源码 `__buildBofeng`：`bofengHeight -= circularTile.dimensions.z * DK/DEFAULT_DK * tile_scale`，
 * 板子顶端因此比瓦面低一个瓦高，压在勾头下面。
 */
const BOFENG_TILE_H_M = 0.176;
/** 歇山 45° 裁切：`con.JIAOLIANG_Y·dk/2·√2` = 角梁厚一半的 45° 投影（DK） */
const BOFENG_CUT_DX_DK = 2.121;
/** 歇山水平裁切抬高 = 望板 0.5 + 半桁径 2 + 椽径 1.5 = 4·DK（另加「收山·举架」） */
const BOFENG_CUT_Z_DK = 4;
/** 灰背层高 = `con.ROOFMUD_H` 3.5·DK（`texture.__setShanhua` 算彩画分界用） */
const ROOFMUD_H_DK = 3.5;
/**
 * 博脊高 = 资产 `ridgeFront` 的 z 0.60393 m（DK=0.08 基准）+ `con.DEFAULT_DK`
 * = 7.549·DK。源码只乘 `dk/DEFAULT_DK`，**不乘** `tile_scale`。
 */
const RIDGE_FRONT_H_DK = 0.60393 / 0.08;
/** 博缝板下缘距桁下皮：歇山族 6·DK、歇山四架/仿宋 0、硬山/悬山族 9·DK */
const BOFENG_EXT_XS_DK = 6;
const BOFENG_EXT_XSS_DK = 0;
const BOFENG_EXT_YS_DK = 9;
/**
 * 雪花钉（`buildRoof.__buildBofengNails`）：
 * 球半径 `0.6·DK`，6 颗环的半径 `HENG_TIAOYAN_D·DK/2 = 4·DK/2 = 2·DK`
 * （`con.HENG_TIAOYAN_D = 4`，挑檐桁径按斗口计）。
 */
const NAIL_R_DK = 0.6;
const NAIL_SPAN_DK = 2;
/** 卷棚博缝板：圆脊过渡点沿坡再出 4·DK，脊点再抬 4·DK */
const BOFENG_JUANPENG_STEP_DK = 4;
/** 象眼板厚 = 0.8·DK（`con.XYB_WIDTH`，略退让避免与由额垫板打架） */
const XYB_WIDTH_DK = 0.8;
/** 象眼板下皮：无斗拱基准 6.8·DK / 斗拱附加 1.2·DK / 小额枋 6·DK / 平板枋 5·DK */
const XYB_BASE_DK = 6.8;
const XYB_DG_EXTRA_DK = 1.2;
const XYB_SMALLFANG_DK = 6;
const XYB_PINGBANFANG_DK = 5;
/** 山墙：上缘比剖面高 4·DK（瓦厚），墀头外角 20.8696·DK / −4.0835·DK */
const SHANWALL_TOP_DK = 4;
const SHANWALL_OUT_Y_DK = 20.869625;
const SHANWALL_OUT_Z_DK = 4.083453;
/** 山墙厚 = 9·DK（`con.SHANQIANG_WIDTH`，即 1.5 柱径） */
const SHANQIANG_WIDTH_DK = 9;
const EPS = 1e-9;

interface Bay {
  /** 沿坡向单位向量（平面内两分量：(水平, z)） */
  u: [number, number];
  /** 上法向（同平面两分量） */
  n: [number, number];
  /** 坡长 */
  len: number;
  /** 举高 / 步长 = |Δz/Δ水平| */
  tan: number;
}

/** 相邻两点的坡向几何（平面 = yz 或 xz） */
function bayOf(a0: number, a1: number, z0: number, z1: number): Bay {
  const da = a1 - a0;
  const dz = z1 - z0;
  const len = Math.hypot(da, dz);
  if (len < EPS) return { u: [1, 0], n: [0, 1], len: 0, tan: 0 };
  const u: [number, number] = [da / len, dz / len];
  // 上法向：把 u 顺时针转 90°（檐口侧 u 指向脊、dz>0，此式恒朝上）
  const n: [number, number] = [u[1], -u[0]];
  const tan = Math.abs(da) < EPS ? 0 : Math.abs(dz / da);
  return { u, n, len, tan };
}

/** 欧拉 XYZ（Blender 顺序 R = Rz·Ry·Rx）作用于局部 +X */
function localX(rotation: Triple): Triple {
  const [, ry, rz] = rotation;
  // Ry(ry)·x̂ = (cos ry, 0, −sin ry)，再乘 Rz(rz)
  const x = Math.cos(ry);
  const z = -Math.sin(ry);
  return [x * Math.cos(rz), x * Math.sin(rz), z];
}

/**
 * 三次 Bezier 按 **x 等距** 采 n 点（翼角檐口线的取点方式）。
 *
 * 翼角定位线的控制点形状是 `[c0, c0, c2, c3]`（首控制点与起点重合，等价二次），
 * x 在 t∈[0,1] 上严格单调 → 二分反解。实测 74 件翼角望板：
 * `cr_ends` 残差 ≤0.21 mm、`cfr_heads` ≤0.30 mm（`docs/62`）。
 * 残差来自 pyd 内部对曲线做过 `interpolate_bezier` 采样（与翼角椽头同一量化源）。
 */
function sampleBezierByX(cp: readonly Triple[], n: number): Triple[] {
  if (cp.length < 4 || n < 2) return [];
  const [p0, , p2, p3] = cp;
  const at = (t: number): Triple => {
    const u = 1 - t;
    const w0 = u * u * u + 3 * u * u * t;
    const w2 = 3 * u * t * t;
    const w3 = t * t * t;
    return [
      w0 * p0[0] + w2 * p2[0] + w3 * p3[0],
      w0 * p0[1] + w2 * p2[1] + w3 * p3[1],
      w0 * p0[2] + w2 * p2[2] + w3 * p3[2],
    ];
  };
  const out: Triple[] = [];
  for (let k = 0; k < n; k++) {
    const px = p0[0] + (p3[0] - p0[0]) * (k / (n - 1));
    let lo = 0;
    let hi = 1;
    for (let i = 0; i < 80; i++) {
      const mid = (lo + hi) / 2;
      if (at(mid)[0] < px) lo = mid;
      else hi = mid;
    }
    out.push(at((lo + hi) / 2));
  }
  return out;
}

/**
 * `dataWangban.getWangbanData` 的复刻
 *
 * @param b         参数快照
 * @param rafterPos 椽位剖面（`getPurlinPos` 去掉挑檐桁，**檐口在前**）
 * @param rafter    椽件数组（`getRafterData` 的输出，压飞尾望板要用飞椽）
 * @param cornerRafter 翼角椽数组（`getCornerRafterData` 的输出，翼角望板要用）
 */
export function getWangbanData(
  b: BData,
  rafterPos: readonly { x: number; y: number; z: number }[],
  rafter: readonly RafterItem[],
  cornerRafter: readonly RafterItem[] = [],
  /**
   * 博脊（`ridge_side`）瓦顶标高，由调用方用**全量**檩位剖面算好传进来
   * （`ridge.bojiTopZ`）。本层拿到的剖面可能已去掉挑檐桁（有斗栱时），
   * 自己算会高 0.16 m，红漆就会露在围脊之上。
   */
  bojiZ?: number,
): WangbanItem[] {
  const items: WangbanItem[] = [];
  const pts = rafterPos;
  // 源码 `getPurlinPos` 超限时就地回写 bData.shoushan，博缝/山花读的是回写值；
  // 本层若继续用原始值，檩位停在限值而裁切面继续抬高，山花板会浮出屋面。
  const shoushan = clampShoushan(b);
  const nb = pts.length - 1;
  if (!b.use_wangban || nb < 1) return items;

  const dk = b.DK;
  const dg = resolveDougong(b);
  /** 檐椽平出 = 挑檐桁外移 + 檐椽出挑（与 `rafter.ts` 的 yEave 同一来源） */
  const eaveOut = dg.extend + 14 * dk;
  const mirrorXY: [boolean, boolean, boolean] = [true, true, false];
  const noBisect: [boolean, boolean, boolean] = [false, false, false];
  /** 脊架：剖面末点落在脊线（y≈0）；卷棚末点 y>0 不算 */
  const hasRidge = Math.abs(pts[pts.length - 1].y) < 1e-6;

  // ------------------------------------------------------- 45° 剪裁判据
  //
  // 31 条记录里 `wangban_fb` 的 bisect 分布为：单架 13 / 檐口架 5 / 中间架 10 /
  // 末架 5，其余 59 件没有。用「合成剖面扫描」定死（probe-wangban-bisect.py）：
  //  · 庑殿（roof_style=1）**无条件全切** —— x 全相等时也切（三间庑殿 all_equal
  //    扫描得到 BBB），所以判据不是几何而是屋顶形式：庑殿的戗脊贯穿全高；
  //  · 单架（nb=1，腰檐/单坡）恒切；
  //  · 重檐/楼阁（roof_style=5）当**整条剖面严格递减**时全切（亭子-重檐、楼阁塔
  //    顶层）；否则不切；
  //  · 歇山（roof_style=2）**只切中间的递减架**（i>0 且 i<nb−1）：檐口架与末架
  //    都不切 —— 五间歇山扫描里任何 x 序列都得到 `..`，而七间重檐歇山 #1 的架 1
  //    切了。
  const retract = (i: number) => pts[i + 1].x < pts[i].x - 1e-6;
  let allRetract = nb > 0;
  for (let i = 0; i < nb; i++) if (!retract(i)) allRetract = false;
  const rs = b.roof_style;
  const fbBisect = (i: number): boolean => {
    if (nb === 1) return true;
    if (rs === 1) return true;
    if (rs === 5 && allRetract) return true;
    return i > 0 && i < nb - 1 && retract(i);
  };

  // -------------------------------------------------------------- 前后檐 fb
  const first: WangbanItem[] = [];
  for (let i = 0; i < nb; i++) {
    const A = pts[i];
    const B = pts[i + 1];
    const g = bayOf(A.y, B.y, A.z, B.z);
    const isRidge = i === nb - 1 && hasRidge;
    /** 端头修正：脊架加长 DK·tanθ；其余架按与上层坡度的斜切差收短 */
    let dL = 0;
    if (isRidge) dL = dk * g.tan;
    else if (i + 1 < nb) {
      const next = bayOf(B.y, pts[i + 2].y, B.z, pts[i + 2].z);
      dL = MITER_DK * dk * (g.tan - next.tan);
    }

    const cross = i === 0 ? pts[1].x : Math.max(A.x, B.x);
    const length = g.len + dL;
    const my = (A.y + B.y) / 2 + g.u[0] * (dL / 2) + g.n[0] * OFFSET_DK * dk;
    const mz = (A.z + B.z) / 2 + g.u[1] * (dL / 2) + SEAT_DK * dk + g.n[1] * OFFSET_DK * dk;

    const item: WangbanItem = {
      type: 'wangban_fb',
      location: [cross / 2, my, mz],
      rotation: [0, Math.atan2(-g.u[1], -g.u[0]), -Math.PI / 2],
      dimensions: [length, cross, THICK_DK * dk],
      // 檐口架：沿坡再拉长到檐口（水平出挑 / cosθ），扣掉里口木厚
      extendHyp: i === 0 ? eaveOut * Math.hypot(1, g.tan) - EAVE_TRIM_DK * dk : 0,
      originOffset: [length / 2, 0, 0],
      mirrorAxis: mirrorXY,
      mirrorBisect: noBisect,
      mirrorMerge: true,
    };
    // 前后檐的剪裁面朝「外侧」：切面在 pStart 处再内移 1.5·DK，保留负侧
    if (fbBisect(i)) {
      item.bisect = {
        pStart: [A.x, A.y, A.z],
        pCut: [A.x - BISECT_DK * dk, A.y, A.z],
        pEnd: [B.x, B.y, B.z],
        clearOuter: true,
        clearInner: false,
      };
    }
    items.push(item);
    if (i === 0) first.push(item);
  }

  // --------------------------------------------- 山花补齐 tympanum（收山之后）
  //
  // 判据：剖面里出现 x 变大 → 山花线又退回外侧。33/33 记录命中。
  let gableShrunk = false;
  for (let i = 0; i < nb; i++) if (pts[i + 1].x > pts[i].x + 1e-6) gableShrunk = true;
  if (gableShrunk && first.length) {
    const base = first[0];
    const gableX = pts[pts.length - 1].x;
    items.push({
      ...base,
      type: 'wangban_tympanum',
      location: [gableX / 2, base.location[1], base.location[2]],
      dimensions: [base.dimensions[0], gableX, base.dimensions[2]],
      extendHyp: 0,
      // pyd 对山花补齐只镜 Y，不镜 X —— 照抄（docs/62 已知偏差）
      mirrorAxis: [false, true, false],
      mirrorMerge: false,
      // 山花补齐用**固定 45° 对角法向**（pStart/pEnd 恒为 [0,0,0] → [−1,−1,0]），
      // 切面位置 = 檐口 x + 2.125·DK（16/16 记录逐位相等），只清内侧
      bisect: {
        pStart: [0, 0, 0],
        pCut: [pts[0].x + BISECT_TYMPANUM_DK * dk, pts[0].y, pts[0].z],
        pEnd: [-1, -1, 0],
        clearOuter: false,
        clearInner: true,
      },
    });
  }

  // ------------------------------------------------------- 压飞尾 flywang
  //
  // 一条飞椽一件：从飞椽中点出发，沿飞椽方向铺到「长 − 1.8DK」，
  // 中面比飞椽轴心高 0.25DK。35 条记录三项比值方差全为 0。
  /** 压飞尾望板的铺开宽度：檐口第 1 架檩的半长（= 檐口架 fb 的 cross） */
  const flyCrossFB = pts[1].x;
  const flyCrossLR = pts[1].y;
  for (const r of rafter) {
    if (r.type !== 'rafter_fly') continue;
    const u = localX(r.rotation);
    const isFB = Math.abs(u[1]) >= Math.abs(u[0]);
    // 上法向：在 (下坡平面, z) 内把 u 逆时针转 90°
    const n: Triple =
      Math.abs(u[1]) >= Math.abs(u[0])
        ? [0, -u[2], u[1]] // FB：沿 y 下坡
        : [-u[2], 0, u[0]]; // LR：沿 x 下坡
    const L = r.dimensions[0] - FLY_CUT_DK * dk;
    const cross = isFB ? flyCrossFB : flyCrossLR;
    // 横向中心恒为 cross/2；飞椽记录里的 x 只是「椽阵首根」的位置，不能当板心
    const px = isFB ? cross / 2 : r.location[0] + u[0] * (L / 2) + n[0] * FLY_OFF_DK * dk;
    const py = isFB ? r.location[1] + u[1] * (L / 2) + n[1] * FLY_OFF_DK * dk : cross / 2;
    const pz = r.location[2] + u[2] * (L / 2) + n[2] * FLY_OFF_DK * dk;
    items.push({
      type: 'wangban_flywang',
      location: [px, py, pz],
      rotation: [...r.rotation] as Triple,
      dimensions: [L, cross, THICK_DK * dk],
      extendHyp: 0,
      originOffset: [0, 0, 0],
      mirrorAxis: mirrorXY,
      mirrorBisect: noBisect,
      mirrorMerge: false,
    });
  }

  // -------------------------------------------------------------- 两山 lr
  //
  // 只在 x 变小的架出现（山面坡存在）。33 条记录判据零例外。
  for (let i = 0; i < nb; i++) {
    const A = pts[i];
    const B = pts[i + 1];
    if (!(B.x < A.x - 1e-6)) continue;
    const g = bayOf(A.x, B.x, A.z, B.z);
    // 两山的「末架」恒按脊架处理：只有一架的腰檐（y 末点不在 0）实测也 +DK·tanθ，
    // 七间重檐歇山#0 下檐 lr 1.02387 = |AB| 0.98387 + 0.04（= DK·tan0.5）
    const isRidge = i === nb - 1;
    let dL = 0;
    if (isRidge) dL = dk * g.tan;
    else if (i + 1 < nb) {
      // 端头修正取**同一架前后檐的坡度差**（y/z 方向），不是 x/z：
      // 七间歇山周围廊 lr 架0 = 1.956016 与同架 fb 逐位相等（ΔL 仅 −0.146DK）；
      // 若用 x/z 坡度差会因收山得到 −1.5DK，实测否定（三间庑殿 lr 架1 残差 3 mm 见 docs/62）
      const here = bayOf(A.y, B.y, A.z, B.z);
      const next = bayOf(B.y, pts[i + 2].y, B.z, pts[i + 2].z);
      dL = MITER_DK * dk * (here.tan - next.tan);
    }

    const cross = i === 0 ? pts[1].y : Math.max(A.y, B.y);
    const length = g.len + dL;
    const mx = (A.x + B.x) / 2 + g.u[0] * (dL / 2) + g.n[0] * OFFSET_DK * dk;
    const mz = (A.z + B.z) / 2 + g.u[1] * (dL / 2) + SEAT_DK * dk + g.n[1] * OFFSET_DK * dk;

    items.push({
      type: 'wangban_lr',
      location: [mx, cross / 2, mz],
      rotation: [0, Math.atan2(-g.u[1], -g.u[0]), -Math.PI],
      dimensions: [length, cross, THICK_DK * dk],
      extendHyp: i === 0 ? eaveOut * Math.hypot(1, g.tan) - EAVE_TRIM_DK * dk : 0,
      originOffset: [length / 2, 0, 0],
      mirrorAxis: mirrorXY,
      mirrorBisect: noBisect,
      mirrorMerge: true,
      // 两山恒切（49/49 记录都带）：切面朝「内侧」（clear_inner），
      // 位置在 pStart 处**外移** 1.5·DK —— 与前后檐正好相反
      bisect: {
        pStart: [A.x, A.y, A.z],
        pCut: [A.x + BISECT_DK * dk, A.y, A.z],
        pEnd: [B.x, B.y, B.z],
        clearOuter: false,
        clearInner: true,
      },
    });
  }

  // ------------------------------------------------- 卷棚望板 juanpeng
  //
  // 卷棚没有正脊，末架剖面停在 y = +6DK（两根脊檩），望板要越过脊线铺到
  // y = 0 的对侧。pyd 给的是**圆脊三点**（局部 x = 0），渲染层按样条铺面带
  // `curve_height` 挤出。四点系数由 `probe-wangban-shan.py` 的合成样本定死
  // （末架 tan 0.5 / 0.7 / 0.8 三档，误差 < 1 µm）：
  // ```
  //   p0.y = y_末 + DK·sinθ            Δ = DK·tan·cosθ（cosθ = 1/√(1+tan²)）
  //   p0.z = z_末 + 2.75·DK + DK·cosθ   2.75 = 椽轴心在檩上皮（同 fb）
  //   p1 = (0, p0.y/2, p0.z + 1.75·DK)   1.75·DK = 三档下 Δz 增量恒为 0.112（DK 0.064）
  //   p2 = (0, 0,      p1.z)
  // ```
  // 判据：卷棚族（roof_style 6/7/8）且剖面末点 y > 0（真卷棚才收头）。
  if (isJuanpeng(rs) && nb >= 1) {
    const A = pts[nb - 1];
    const B = pts[nb];
    if (B.y > 1e-6) {
      const g = bayOf(A.y, B.y, A.z, B.z);
      const cos = 1 / Math.hypot(1, g.tan);
      const py = B.y + dk * g.tan * cos;
      const pz = B.z + SEAT_DK * dk + dk * cos;
      const p1z = pz + JUANPENG_POP_DK * dk;
      items.push({
        type: 'wangban_juanpeng',
        location: [B.x / 2, 0, 0],
        rotation: [0, 0, 0],
        dimensions: [0, 0, 0],
        extendHyp: 0,
        originOffset: [0, 0, 0],
        mirrorAxis: mirrorXY,
        mirrorBisect: noBisect,
        mirrorMerge: false,
        curvePoints: [
          [0, py, pz],
          [0, py / 2, p1z],
          [0, 0, p1z],
        ],
        curveHeight: THICK_DK * dk,
        curveWidth: B.x,
        curveResolution: 2,
        bisect: null as never,
      });
    }
  }

  // ------------------------------------------------- 翼角两类（bmesh 点列）
  //
  // 这两类**不是盒体**：pyd 只给点列，几何在 buildRoof.py 的
  // `__drawCrWangbanByData` / `__drawCfrWangbanByData` 里用 bmesh 挤出。
  // 数据层只需复刻点列（`cr_ends` / `cfr_heads` 由檐口线定，椽头/椽尾由翼角椽定）。
  //
  // 74 件翼角望板逐字段实测（docs/62）：
  //  · `cr_start_points` = 每根 `corner_rafter.start_point`（0 残差）
  //  · `cr_rotations`    = 每根 `corner_rafter.rotation`     （0 残差）
  //  · `cfr_rotations`   = 每根 `corner_flyrafter.rotation`   （0 残差）
  //  · `cfr_locations`   = 翘飞椽件 + 局部 X · `vectors[last].x`（≤2 µm）
  //    —— vectors 的末点是「椽尾轮廓」，`−1.56 DK` 那一段
  //  · `cr_ends` / `cfr_heads` = 檐口线按 x 等距采 `根数+2` 点（≤0.3 mm）
  //  · `location`/`origin`：椽望板 = `本地 1 号檩 + 2.75DK`，翘飞望板 = 该檩本身
  //  · `bisect`：同前后檐方向（clear_outer），但内移 2.125DK（与山花补齐同值）
  const crCurve = cornerRafter.find(
    (r) => r.type === 'corner_rafter_curve' && r.curve_points?.length,
  );
  const cfrCurve = cornerRafter.find(
    (r) => r.type === 'corner_flyrafter_curve' && r.curve_points?.length,
  );
  const crList = cornerRafter.filter((r) => r.type === 'corner_rafter');
  const cfrList = cornerRafter.filter((r) => r.type === 'corner_flyrafter');
  const yanFb = rafter.find((r) => r.type === 'rafter_yan' && r.side === 'FB');
  if (crCurve && crList.length) {
    const base: Triple = [pts[1].x, pts[1].y, pts[1].z];
    const cornerBisect = (): Bisect => ({
      pStart: [pts[0].x, pts[0].y, pts[0].z],
      pCut: [pts[0].x - BISECT_TYMPANUM_DK * dk, pts[0].y, pts[0].z],
      pEnd: [pts[1].x, pts[1].y, pts[1].z],
      clearOuter: true,
      clearInner: false,
    });
    const diagOf = (c: typeof crCurve) => ({
      diagonalAxis: c.diagonal_axis ?? ([false, true, false] as [boolean, boolean, boolean]),
      diagonalBisect: c.diagonal_bisect ?? ([false, true, false] as [boolean, boolean, boolean]),
      diagonalRotation: c.diagonal_rotation ?? Math.PI / 4,
      diagonalLocation: c.diagonal_location ?? [pts[1].x, pts[1].y, 0],
    });
    const crLoc: Triple = [base[0], base[1], base[2] + SEAT_DK * dk];
    items.push({
      type: 'wangban_corner_rafter',
      location: crLoc,
      origin: crLoc,
      rotation: [0, 0, 0],
      dimensions: [0, 0, 0],
      extendHyp: 0,
      originOffset: [0, 0, 0],
      mirrorAxis: mirrorXY,
      mirrorBisect: noBisect,
      mirrorMerge: false,
      crEnds: sampleBezierByX(crCurve.curve_points!, crList.length + 2),
      crStartPoints: crList.map((r) => r.startPoint ?? ([0, 0, 0] as Triple)),
      crRotations: crList.map((r) => r.rotation),
      yanRotation: yanFb?.rotation ?? [0, 0, 0],
      bisect: cornerBisect(),
      ...diagOf(crCurve),
    });
    if (cfrCurve && cfrList.length) {
      const cfLoc: Triple = [base[0], base[1], base[2]];
      items.push({
        type: 'wangban_corner_flyrafter',
        location: cfLoc,
        origin: cfLoc,
        rotation: [0, 0, 0],
        dimensions: [0, 0, 0],
        extendHyp: 0,
        originOffset: [0, 0, 0],
        mirrorAxis: mirrorXY,
        mirrorBisect: noBisect,
        mirrorMerge: false,
        cfrHeads: sampleBezierByX(cfrCurve.curve_points!, cfrList.length + 2),
        // 椽尾 = 件中心 + 局部 X · vectors 末点的 x（vectors 是件局部坐标下的轮廓）
        cfrLocations: cfrList.map((r) => {
          const u = localX(r.rotation);
          const tx = r.vectors?.length ? r.vectors[r.vectors.length - 1][0] : 0;
          return [
            r.location[0] + u[0] * tx,
            r.location[1] + u[1] * tx,
            r.location[2] + u[2] * tx,
          ] as Triple;
        }),
        cfrRotations: cfrList.map((r) => r.rotation),
        yanRotation: yanFb?.rotation ?? [0, 0, 0],
        bisect: cornerBisect(),
        ...diagOf(cfrCurve),
      });
    }
  }

  // ------------------------------------------------ 博缝板 bofeng
  //
  // 山面最外一道板，盖住山花/山墙顶端。pyd 只给「上沿曲线点」
  // （`ridgeCurveVerts`），几何在 `buildRoof.__buildBofeng` 里用曲线拟合
  // modifier 沿它弯一块板（板高 `bofengHeight`、厚 `bofengWidth`）。
  //
  // 曲线点结构（`n` = 剖面点数，`v` = 输出点数）：
  // ```
  //  v[0]             檐口外点：y = 檐口檩 + dg_extend + 22·DK，z = 0.695·DK（绝对）
  //  v[1..n-1]        prof[0..n-2] 各点沿**上法向**偏移 6.5·DK
  //  v[n]（平脊）      (x, 0, z_末 + 6.5·DK·√(1+tan²))   —— 竖直偏移，望板过脊
  //  v[n..n+2]（卷棚） 圆脊三点：过渡点 → y 减半再抬 4·DK → (x,0,同 z)
  // ```
  // 6.5·DK 在 31 件、7 种屋顶、四档坡度上 `spread = 0.0000`（docs/63）。
  //
  // x 定位：硬山族贴山墙外皮 `halfX + 9·DK`，悬山族贴檩端 `halfX + 14·DK`，
  // 歇山族贴收山后的山花线 `prof.x`（三族实测逐位相等）。
  // 判据：歇山 2 / 悬山 3 / 硬山 4 / 悬山卷棚 6 / 硬山卷棚 7 / 歇山卷棚 8。
  // 庑殿（1）与盝顶（5）没有山面 —— 全库 45 条记录里这两类 0 件。
  if (rs >= 2 && rs <= 8 && rs !== 5) {
    const { halfX } = getFloorGrid(b);
    // 歇山族贴收山后的山花线：剖面末点 x（= halfX − shoushan，实测逐位相等）
    const x0 =
      rs === 3 || rs === 6 ? halfX + 14 * dk : rs === 4 || rs === 7 ? halfX + 9 * dk : pts[nb].x;
    const isXs = rs === 2 || rs === 8;
    // 板高下缘外放 `bofengExt`（源码 `__buildBofeng`）：
    //   硬山/悬山族 → `BOFENG_OFFSET_YS`（9·DK）
    //   歇山族     → 清式（paint_style 0）或八架（rafter_count 8）→ 6·DK；
    //                其余（仿宋样式 1/3、四架歇山）→ `BOFENG_OFFSET_XSS` = 0
    const extDK = !isXs
      ? BOFENG_EXT_YS_DK
      : b.paint_style === 0 || b.rafter_count === 8
        ? BOFENG_EXT_XS_DK
        : BOFENG_EXT_XSS_DK;
    const lastTan = bayOf(pts[nb - 1].y, pts[nb].y, pts[nb - 1].z, pts[nb].z).tan;
    const verts: Triple[] = [
      [x0, pts[0].y + dg.extend + BOFENG_EAVE_DK * dk, BOFENG_EAVE_Z_DK * dk],
    ];
    for (let i = 0; i < nb; i++) {
      const A = pts[i];
      const B = pts[i + 1];
      const g = bayOf(A.y, B.y, A.z, B.z);
      const off = BOFENG_OFF_DK * dk;
      verts.push([x0, A.y + g.n[0] * off, A.z + g.n[1] * off]);
    }
    // 末点：平脊竖直偏移 6.5DK/cosθ；卷棚按圆脊三点收头
    const end = pts[nb];
    if (Math.abs(end.y) < 1e-6) {
      verts.push([x0, 0, end.z + BOFENG_OFF_DK * dk * Math.hypot(1, lastTan)]);
    } else {
      const g = bayOf(pts[nb - 1].y, pts[nb].y, pts[nb - 1].z, pts[nb].z);
      const off = BOFENG_OFF_DK * dk;
      const ty = end.y + g.n[0] * off + BOFENG_JUANPENG_STEP_DK * dk;
      const tz = end.z + g.n[1] * off;
      verts.push([x0, ty, tz]);
      verts.push([x0, ty / 2, tz + BOFENG_JUANPENG_STEP_DK * dk]);
      verts.push([x0, 0, tz + BOFENG_JUANPENG_STEP_DK * dk]);
    }
    // ── 歇山：两道裁切（`__buildBofeng` 只对 ROOF_XIESHAN 族做）──────────────
    //
    // ① 沿角梁 45°（`direction='Z'`，法向 = rotZ90(cutdir)，`clear_outer`）：
    //    源码 `pCut = (x_total/2 − y_total/2 + JIAOLIANG_Y·dk/2·√2, 0, 0)`。
    //    剖面首点就是 (halfX, halfY)，所以等价于 `pts[0].x − pts[0].y + 2.121·dk`
    //    （31 条歇山记录逐位命中；`cutdir` 恒 (1,1,0)）。
    // ② 水平（`direction='V'`，法向写死 (0,0,−1)，`clear_outer` → 留 z ≥ cutPoint.z）：
    //    源码 `cutPoint = rafter_pos[i] + (0, 0, 收山·举架[i] + 望板 + 半桁 + 椽径)`，
    //    `i = 1` 当 `rafter_count == 8`（八架歇山转两椽），否则 0。
    //    ⇒ `cutPoint.z = pts[i].z + shoushan·lift[i] + 4·dk`（31 条残差 < 1e-6）。
    let pCut: Triple | undefined;
    let cutdir: Triple | undefined;
    let cutPoint: Triple | undefined;
    let cornerBeamRafter = 0;
    if (isXs) {
      const cbr = b.rafter_count === 8 ? 1 : 0;
      const nStep = purlinStepCount(b);
      const lift = getLiftRatio(b, nStep, stepSpans(b, nStep));
      const base = pts[Math.min(cbr, nb)];
      cornerBeamRafter = cbr;
      pCut = [pts[0].x - pts[0].y + BOFENG_CUT_DX_DK * dk, 0, 0];
      cutdir = [1, 1, 0];
      cutPoint = [
        base.x,
        base.y,
        base.z + shoushan * (lift[cbr] ?? lift[lift.length - 1] ?? 0) + BOFENG_CUT_Z_DK * dk,
      ];
    }

    // ── 雪花钉（`__buildBofengNails`）──────────────────────────────────────
    // 每个椽位一朵 = 1 颗中心球 + 6 颗环；球心落在**板外皮** `x0 + 板厚`，
    // y/z 取**未抬升**的檩位点（源码直接用 `rafter_pos`，不是博缝板曲线点）。
    // 判据（同 `__buildBofeng` 的 `useNails`）：
    //   · 硬山族（4/7）不做；
    //   · 歇山族（2/8）仿宋（`paint_style` 1/3）不做；
    //   · 歇山族「只做到下金桁以上」→ `for n ... if n < 1: continue`，跳过剖面首点。
    const isYs = rs === 4 || rs === 7;
    const nailsOn = !isYs && !(isXs && (b.paint_style === 1 || b.paint_style === 3));
    const nailCenters: Triple[] = nailsOn
      ? pts.slice(isXs ? 1 : 0).map((p) => [x0 + BOFENG_W_DK * dk, p.y, p.z])
      : [];
    /** 渲染板高 = `8.5·DK − 排山勾滴瓦高 + 外放`（博缝板与山花板共用同一块板） */
    const drawH = (BOFENG_H_DK - (BOFENG_TILE_H_M / 0.08) * b.tile_scale) * dk + extDK * dk;

    items.push({
      type: 'bofeng',
      location: verts[0],
      rotation: [0, 0, 0],
      dimensions: [0, 0, 0],
      extendHyp: 0,
      originOffset: [0, 0, 0],
      mirrorAxis: [true, true, false],
      // 镜像时在 y=0 合并（源码 `use_bisect=(False,True,False)` + `use_merge`）：
      // 板子按**法向**下沿，底边会越过脊线，不裁就会左右互穿。
      mirrorBisect: [false, true, false],
      mirrorMerge: true,
      ridgeCurveVerts: verts,
      bofengHeight: BOFENG_H_DK * dk,
      bofengExt: extDK * dk,
      bofengWidth: BOFENG_W_DK * dk,
      // 渲染用板高：源码 `bofengHeight -= 排山勾滴瓦高; += bofengExt`
      bofengDrawH: drawH,
      bofengTileScale: b.tile_scale,
      // 檐口端波浪收头：歇山族不做（保持直切，见字段注释）
      bofengEndWave: !isXs,
      pCut,
      cutdir,
      cutPoint,
      cornerBeamRafter,
      useNails: nailsOn,
      bofengMat: 'Paint',
      position: 'R',
      bisect: null as never,
    });

    // ── 山花板（`__buildBofeng` 第 2 段）──────────────────────────────────
    //
    // 源码不是独立资产：`shanhuaObj = copyObject(aData.bofeng_source)` —— 就是同一
    // 块 `BargeBoard`，只改尺寸（厚 `BOFENG_WIDTH·DK`、高 `y_total/2`，故意超长）+
    // 同一个 `bofengCurve` 的 CURVE 变形 + 镜像 + 水平一刀。位置：
    //   · x：`shanhuaLoc.x` 再沿对象局部 Y 偏 `(BOFENG_WIDTH+XYB_WIDTH)/2 = 1·DK`
    //     → 内皮落在博缝板内皮退进 1·DK（实测 3 个模板逐位相等）；
    //   · z：局部 Z 偏 `−bofengHeight`，而局部 Z 就是曲线**法向** → 上沿正好是
    //     博缝板下沿（实测山花上缘顶点到博缝板内表面 0.0002 m）；
    //   · 裁切：`cutPoint = rafter_pos[0] + (0,0, 收山·举架[0] + 望板0.5 + 半桁2 + 椽径1.5)`，
    //     `clear_outer` → 留 z ≥ 裁切面。注意它**恒用 index 0**，与博缝板的
    //     `cornerBeamRafter`（八架转两椽用 1）不同 —— 八架歇山两者差 0.96 m。
    // 判据：歇山族（2/8）且非仿宋（paint_style 1/3）。
    if (isXs && b.paint_style !== 1 && b.paint_style !== 3) {
      const nStepS = purlinStepCount(b);
      const liftS = getLiftRatio(b, nStepS, stepSpans(b, nStepS));
      const zCut = pts[0].z + shoushan * (liftS[0] ?? 0) + BOFENG_CUT_Z_DK * dk;
      // 源码量到「博脊上皮 + 灰泥」，但那条公式与本地 `ridge_side` 的瓦顶有 ±0.1~0.2 m
      // 的档位差；用户口径：下段红漆不得高于围脊，故取 min(源码值, 调用方给的博脊顶)。
      const paintRaw = zCut + (ROOFMUD_H_DK + RIDGE_FRONT_H_DK - XYB_WIDTH_DK / 2) * dk;
      const paintZ =
        bojiZ != null && Number.isFinite(bojiZ) && bojiZ > zCut
          ? Math.min(paintRaw, bojiZ)
          : paintRaw;
      items.push({
        type: 'shanhua',
        location: verts[0],
        rotation: [0, 0, 0],
        dimensions: [0, 0, 0],
        extendHyp: 0,
        originOffset: [0, 0, 0],
        mirrorAxis: [true, true, false],
        mirrorBisect: [false, true, false],
        mirrorMerge: true,
        ridgeCurveVerts: verts,
        bofengDrawH: drawH,
        shanhuaZCut: zCut,
        // 彩画分界 = min(山花下沿 + 灰泥 3.5·DK + 博脊高 7.549·DK − 半板厚, 博脊瓦顶)
        shanhuaPaintZ: paintZ,
        shanhuaWidth: BOFENG_W_DK * dk,
        shanhuaX: x0 - ((BOFENG_W_DK + XYB_WIDTH_DK) / 2) * dk,
      });
    }

    // 钉子单独一件（源码 join 进板但保留自己的金色材质槽）：同一套镜像参数 ——
    // `use_axis=(T,T,F)` + `use_bisect=(F,T,F)` + `use_merge`，脊上那朵切开再合并。
    if (nailCenters.length) {
      items.push({
        type: 'bofeng_nail',
        location: nailCenters[0],
        rotation: [0, 0, 0],
        dimensions: [0, 0, 0],
        extendHyp: 0,
        originOffset: [0, 0, 0],
        mirrorAxis: [true, true, false],
        mirrorBisect: [false, true, false],
        mirrorMerge: true,
        nailCenters,
        nailR: NAIL_R_DK * dk,
        nailSpan: NAIL_SPAN_DK * dk,
      });
    }
  }

  // ------------------------------------------- 象眼板 xiangyanban
  //
  // 悬山/硬山没有山花，山面三角形空隙用一块板封住（源码按 `ROOF_XUANSHAN`
  // 刷石材、歇山刷山花漆）。pyd 给的是**轮廓多边形**，渲染层直接按面挤出。
  //
  // 轮廓（`n` = 剖面点数）：`prof` 反序镜像（y 取负，z 不动）→ 竖直落到
  // `zbot` → 横过 → `prof` 正序镜像回来。点数 = `2n + 2`（7 条记录全中）。
  //
  // `zbot = 檐口檩 z − H`，H 按「山面上皮到下皮」逐层叠（7 条记录零例外）：
  // ```
  //   H = 6.8·DK                      无斗拱的基准（垂花门 / 无斗拱悬山，4 条）
  //     + dg_height + 1.2·DK          有斗拱再加一层（回廊 6.4、廊罩 11.6、三间悬山 10.4）
  //     + 6·DK                        小额枋（`use_smallfang`）
  //     + 5·DK                        平板枋（`use_pingbanfang`）
  // ```
  // 常数 6.8 / 1.2 / 6 / 5 由 7 条记录反解（4 条 use_dg=false、1 条只有小额枋、
  // 1 条没有枋、1 条全有，四组互相独立验证）。
  // 判据：悬山族（3 / 6）与硬山族（4 / 7）才有山面封板 —— 全库 7 条 xiangyanban
  // 全在 3/6，2 条 shanwall 全在 4/7，零交叉。
  if (rs === 3 || rs === 6) {
    const { halfX } = getFloorGrid(b);
    const n = pts.length;
    const dgOn = Boolean(b.use_dg);
    // 枋项只在有斗拱时才叠（五间悬山前出廊 use_smallfang=true 但 use_dg=false，实测仍是 6.8）
    const H = dgOn
      ? XYB_BASE_DK +
        b.dg_height / dk +
        XYB_DG_EXTRA_DK +
        (b.use_smallfang ? XYB_SMALLFANG_DK : 0) +
        (b.use_pingbanfang ? XYB_PINGBANFANG_DK : 0)
      : XYB_BASE_DK;
    const zbot = pts[0].z - H * dk;
    const halfVerts: Triple[] = [];
    for (let i = n - 1; i >= 0; i--) halfVerts.push([halfX, -pts[i].y, pts[i].z]);
    halfVerts.push([halfX, -pts[0].y, zbot]);
    halfVerts.push([halfX, pts[0].y, zbot]);
    for (let i = 0; i < n; i++) halfVerts.push([halfX, pts[i].y, pts[i].z]);
    items.push({
      type: 'xiangyanban',
      location: [halfX, 0, 0],
      rotation: [0, 0, 0],
      dimensions: [0, 0, 0],
      extendHyp: 0,
      originOffset: [0, 0, 0],
      mirrorAxis: [true, true, false],
      mirrorBisect: noBisect,
      mirrorMerge: false,
      verts: halfVerts,
      xybWidth: XYB_WIDTH_DK * dk,
      bisect: null as never,
    });
  }

  // ------------------------------------------------ 山墙 shanwall
  //
  // 硬山的山墙包住整个山面：上缘随屋坡（剖面镜像 + 4·DK 瓦厚），檐口处外挑
  // 墀头，再竖直落到墙底。pyd 给轮廓多边形 + 一个墀头底座（`bottom`）。
  //
  // 轮廓（`n` 点剖面 → 每侧 `n + 4` 点，镜像后 `2n + 8`；硬山 4/2 点 → 16/14）：
  // ```
  //  [0..n-1]  剖面反序镜像，z + 4·DK
  //  [n]       墀头外角：y = 檐口 + 20.8696·DK，z = 檐口 − 4.0835·DK
  //  [n+1]     线脚：y = +17·DK，z = −12·DK
  //  [n+2]     墙身外皮：y = +11·DK（= `con.SHANQIANG_EX`），z = −15·DK
  //  [n+3]     竖直落到 −tile_base
  // ```
  // 20.8696 / 4.0835 由仅有的 2 条记录反解（飞椽关掉时变 13.396 / 3.109，
  // 即飞椽贡献 7.4734·DK 与 0.975·DK）—— 样本不足，未独立验证。
  //
  // `tile_base = pillar_height + dg_height`（= 柱顶 + 斗拱高，实测逐位相等）。
  if (rs === 4 || rs === 7) {
    const { halfX } = getFloorGrid(b);
    const n = pts.length;
    const p0 = pts[0];
    const tileBase = b.pillar_height + (b.use_dg ? b.dg_height : 0);
    const halfVerts: Triple[] = [];
    for (let i = n - 1; i >= 0; i--)
      halfVerts.push([halfX, -pts[i].y, pts[i].z + SHANWALL_TOP_DK * dk]);
    halfVerts.push([halfX, -(p0.y + SHANWALL_OUT_Y_DK * dk), p0.z - SHANWALL_OUT_Z_DK * dk]);
    halfVerts.push([halfX, -(p0.y + 17 * dk), p0.z - 12 * dk]);
    halfVerts.push([halfX, -(p0.y + 11 * dk), p0.z - 15 * dk]);
    halfVerts.push([halfX, -(p0.y + 11 * dk), -tileBase]);
    const verts: Triple[] = [
      ...halfVerts,
      ...[...halfVerts].reverse().map((p) => [p[0], -p[1], p[2]] as Triple),
    ];
    items.push({
      type: 'shanwall',
      location: [halfX, 0, 0],
      rotation: [0, 0, 0],
      dimensions: [0, 0, 0],
      extendHyp: 0,
      originOffset: [0, 0, 0],
      mirrorAxis: [true, false, false],
      mirrorBisect: noBisect,
      mirrorMerge: false,
      verts,
      shanqiangWidth: SHANQIANG_WIDTH_DK * dk,
      tileBase,
      acaType: 'shanwall',
      layer: 0,
      bottom: {
        height: 19 * dk,
        length: 2 * (p0.y + 11 * dk) + 0.03,
        width: 9.469 * dk,
        location: [halfX + 4.5 * dk, 0, -tileBase + 9.5 * dk],
      },
      bisect: null as never,
    });
  }

  return items;
}
