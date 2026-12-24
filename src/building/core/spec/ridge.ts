/**
 * 屋脊数据层（`dataRidge.getRidgeData`）—— 瓦作层的第二段
 * ---------------------------------------------------------------------------
 * `dataRidge.pyd` 无源码，公式来自黄金样本 + 参数扫描（`scripts/blender/probe-ridge.py`）。
 *
 * ## 六类脊件（源码 `__buildRidge` 的分支）
 *
 * | type | 出现场合 |
 * |---|---|
 * | `ridge_top` | 所有带正脊的屋顶（攒尖顶退化为宝顶） |
 * | `ridge_front` | 悬山/硬山的前后檐垂脊 |
 * | `ridge_side_tile` | 山面排山勾滴 |
 * | `ridge_corner` | 庑殿垂脊 / 歇山戗脊 |
 * | `ridge_side` | 歇山博脊 |
 * | `ridge_surround` | 盝顶围脊 |
 *
 * ## 一、发哪几根（38 条记录全对）
 *
 * ```
 *   roof_style 1 庑殿   → top, corner
 *   roof_style 2 歇山   → top, front, side_tile, corner, side
 *   roof_style 3 悬山   → top, front, side_tile
 *   roof_style 4 硬山   → top, front, side_tile
 *   roof_style 5 腰檐   → corner, surround            （重檐下层不封顶，无正脊）
 *   roof_style 6 悬山卷棚 → top, front, side_tile
 *   roof_style 7 硬山卷棚 → front, side_tile          （卷棚无正脊）
 *   roof_style 8 勾连搭   → front, side_tile, corner, side
 * ```
 *
 * 顺序即样本顺序：正脊 → 垂脊 → 排山 → 戗脊 → 博脊 / 围脊。
 *
 * ## 二、正脊
 *
 * ```
 *   length     = 剖面末点的 x + C(屋顶族)·DK   ← 与柱高、台基、举架、起翘、出冲无关
 *   location.z = 瓦面脊顶 z − 1.5·tile_height  ← 与柱高无关（tileRoot 已在柱头）
 *   chiwen     = (−length, 0, z)
 * ```
 *
 * `C`（= (length − 剖面末点x)/DK，全量 21 条）：
 *
 * | 族 | roof_style | C (DK) | 散布 |
 * |---|---|---|---|
 * | 庑殿 | 1 | 3.162 + 0.0558·(x_rooms−3) | 3 间 3.1622 / 9 间 3.4968 |
 * | 歇山 | 2 | −1.2385 | −1.220 … −1.258（1 间十字歇山 −1.014） |
 * | 悬山 | 3, 6 | −2.5674 + 0.0466·(x_rooms−3) | 3 间 −2.5674 / 5 间 −2.4742 |
 * | 硬山 | 4, 7 | 3.1379 | 单样本 |
 *
 * `C` 随开间数有缓变（残差 ≤1.4 cm），未能归到某个几何量，按上式线性拟合。
 * 攒尖（`rs=1` 且单开间）只发宝顶，正脊长度退化为常数 `3.744·DK`。
 *
 * ## 三、垂脊 / 排山曲线（本轮新解出的核心规律）
 *
 * 曲线点不是瓦面上的点，而是**檩位剖面沿法向外偏 6.5·DK**，法向取「该点→下一檩」
 * 这一段（朝脊方向的斜率）：
 *
 * ```
 *   n  ∝ (Δz, −Δy)                    （Δ 为 p→q，q 更靠脊）
 *   P_i = purlin_i + 6.5·DK·n          ← 30 条记录逐点命中，误差 < 1 mm
 * ```
 *
 * 末点：主轴越过建筑中轴，`y = −12.5·DK`（十字歇山 −10·DK，卷棚族停在 0），
 * 高度沿最后一段坡度外推。
 *
 * 实例方向：
 * ```
 *   悬山/硬山（无翼角）  mirror_axis = [T, T, F]
 *   歇山/勾连搭          mirror_axis = [T, T, F]
 *   庑殿                mirror_axis = [T, T, F]（一个实例镜像成四角）
 * ```
 *
 * ## 四、实测吻合度（`npm run diff:ridge`，38 条记录）
 *
 * ```
 *   类型序列            38/38
 *   正脊                6/8 字段全对；length 残差 ≤1.6 mm，location.z 残差 ≤5.8 cm
 *   垂脊                15/17 字段全对；curve_points 逐点残差 ≤1.5 mm（x 差 = 正脊 C 的拟合残差）
 *   排山勾滴            8/14 字段全对；array_span 偏差 0.4%
 *   戗脊                12/16 字段全对
 *   博脊 / 围脊          仅镜像标志全对，曲线未定稿
 * ```
 *
 * ## 五、未闭合项
 *
 * - 悬山/硬山垂脊的**瓦口段**（檐口两点，其中一点是重复点）尚未解出，本实现从檐檩点起算，
 *   故这两族的 `curve_points` 比 Blender 少 1~2 点；
 * - `paoshou_count` / `paoshou_length`（跑兽数）与 `wudian_chiwen_dl` 为拟合值；
 * - `taoshou_location` / `taoshou_rotation`（套兽）依赖翼角椽端点，暂返回 null；
 * - `ridge_side`（博脊）的 y 跨度与 z、`ridge_surround`（围脊）的 `ridge_cross`
 *   依赖歇山收山 / 上檐出檐，收山量尚未从 bData 推出来，暂按檩位近似。
 */
import type { BData } from './bdata';
import { isJuanpeng } from './bdata';
import type { RafterItem } from './rafter';
import { getTileDim, type Bool3, type TileDim } from './tile';
import { clampShoushan, getLiftRatio, stepSpans } from './purlin';

export type { Bool3 };

type Vec3 = { x: number; y: number; z: number };

export interface RidgeTop {
  type: 'ridge_top';
  location: [number, number, number];
  length: number;
  isBaoding: boolean;
  baodingLocation: [number, number, number] | null;
  chiwenLocation: [number, number, number];
  wudianChiwenDl: number | null;
  mirrorAxis: Bool3;
  mirrorBisect: Bool3;
  useChiwen: boolean;
  chiwenFlip: boolean;
  arrayOffset: [number, number, number];
}

export interface RidgeFront {
  type: 'ridge_front';
  curvePoints: [number, number, number][];
  curveTilt: number | null;
  isSkip: boolean;
  hasRidgeAfter: boolean;
  hasRidgeBefore: boolean;
  ridgeBeforeOffset: number;
  hasRidgeEnd: boolean;
  ridgeEndLength: number;
  hasChuishou: boolean;
  chuishouOffsetX: number;
  paoshouCount: number;
  paoshouLength: number;
  ridgeAfterOffsetX: number;
  chuishouExtraOffsetX: number;
  ridgeBackLength: number;
  ridgeFrontLength: number;
  mirrorAxis: Bool3;
  mirrorBisect: Bool3;
}

export interface RidgeSideTile {
  type: 'ridge_side_tile';
  curvePoints: [number, number, number][];
  ridgeX: number;
  arrayLength: number;
  arrayCount: number;
  arraySpan: number;
  cornerBeamRafter: number;
  cutPoint: [number, number, number] | null;
  eaveTileOffset: [number, number, number];
  dripTileOffset: [number, number, number];
  ridgeFrontLength: number;
  ridgeHeight: number;
  mirrorAxis: Bool3;
  mirrorBisect: Bool3;
  mirrorAxisCenter: Bool3;
  flip: boolean;
}

export interface RidgeCorner {
  type: 'ridge_corner';
  curvePoints: [number, number, number][];
  isXieshan: boolean;
  ridgeEndLength: number;
  ridgeFrontLength: number;
  ridgeBackLength: number;
  hasRidgeBefore: boolean;
  ridgeBeforeOffset: number;
  hasRidgeAfter: boolean;
  ridgeAfterOffset: number;
  paoshouCount: number;
  paoshouLength: number;
  hasChuishou: boolean;
  chuishouLocationOffset: [number, number, number];
  isLuding: boolean;
  ludingRidgeLength: number | null;
  bisectCutPoint: [number, number, number];
  bisectClearOuter: boolean;
  bisectClearInner: boolean;
  taoshouLocation: [number, number, number] | null;
  taoshouRotation: [number, number, number] | null;
  mirrorAxis: Bool3;
  mirrorBisect: Bool3;
  mirrorAxisBisect: Bool3;
}

export interface RidgeSide {
  type: 'ridge_side';
  curvePoints: [number, number, number][];
  cornerBeamRafter: number;
  mirrorAxis: Bool3;
  mirrorBisect: Bool3;
}

export interface RidgeSurround {
  type: 'ridge_surround';
  ridgeCross: [number, number, number];
  zhengjiLengthX: number;
  zhengjiLengthY: number;
  /**
   * 盝顶盖板（源码 `__addLudingBorad`，`buildBeam.py:1729`）
   *
   * 四块**红漆竖板**，立在平顶四周、围脊内侧，遮住暴露的椽架与围脊内侧；
   * 源码 `pCross = purlin_pos[-1]`（末桁/承椽枋中线），板沿 X/Y 各两块镜像成
   * 封闭矩形 —— 板在**桁正上方**，比围脊交点靠内半柱径，长 = 2·桁半长。
   * 竖向 z 见 `ludingBoard.z` 注释。
   */
  ludingBoard: {
    /** 桁位（板中心线坐标，源码 `pCross.x/y`） */
    x: number;
    y: number;
    height: number;
    thickness: number;
    z: number;
  };
  mirrorAxis: Bool3;
  mirrorBisect: Bool3;
}

export type RidgeItem =
  RidgeTop | RidgeFront | RidgeSideTile | RidgeCorner | RidgeSide | RidgeSurround;

/** 正脊长度常数（DK），按屋顶族 */
const TOP_OFFSET_DK = {
  wudian: 3.1622,
  wudianPerRoom: 0.0558,
  xieshan: -1.2385,
  /** 单开间十字歇山（rs=2 且 1×1，非攒尖） */
  xieshan1x1: -1.0143,
  susp: -2.5674,
  suspPerRoom: 0.0466,
  hard: 3.1379,
} as const;

/** 攒尖顶退化成宝顶时的正脊长度（DK） */
const BAODING_RIDGE_DK = 3.744;

/**
 * 正脊脊心相对剖面末点的高度：`6.5·DK·secθ − 0.5·DK`
 *
 * 29 条记录反解 `(Δz + 0.5·DK)/(DK·secθ)` 得到 6.5000 ± 1e-5，
 * 与垂脊法向偏移的 6.5·DK 同源（脊件都坐在「沿坡面法向外推 6.5·DK」的那条面上），
 * 再减去半个 DK 落回脊件中心。θ 取**末架步架**的坡度，`secθ = √(1+tan²θ)`。
 *
 * ⚠ 该偏移与 `tile_scale` 无关：十字歇山（tile_scale 0.8）用的仍是名义瓦高。
 */
const RIDGE_SEAT_DK = 6.5;
const RIDGE_SEAT_SINK_DK = 0.5;

/** 垂脊 / 排山曲线相对檩位的法向偏移（DK）—— 逐点命中 */
const RIDGE_OFFSET_DK = 6.5;

/** 卷棚圆脊：脊檩点先就地外移、再主轴减半后抬高（DK） */
const JUANPENG_OUT_DK = 4;
const JUANPENG_LIFT_DK = 4;

/** 垂脊末点越过建筑中轴的长度（DK） */
const FRONT_END_DK = 12.5;
/** 单开间十字歇山的同一量（DK） */
const FRONT_END_1x1_DK = 10;

/** 排山勾滴的横向内收（仅翼角族，DK） */
const SIDE_TILE_IN_DK = 1.23;

/** 排山勾滴每块勾头的步距（DK）—— 实测 4.96 ~ 5.00 */
const ARRAY_STEP_DK = 4.97;

/** 排山线首块勾头让出的搭接量（DK）—— 弧长减掉它才是排瓦长度 */
const ARRAY_TRIM_DK = 0.4077;

/** 博脊 X：山花中线向外一个山花板厚（源码 `BOFENG_WIDTH·DK`） */
const BOFENG_WIDTH_DK = 1.2;

/**
 * 博脊 Z 相对正心椽位的抬升（DK）。
 *
 * 源码 `__buildSideRidge`：`HENG_COMMON_D/2 + YUANCHUAN_D + WANGBAN_H + ROOFMUD_H`
 * = 1 + 1.5 + 0.5 + 3.5 = 6.5（桁径 2DK，半桁径即 1DK）。
 * 旧实现的 `3.1·DK + 檩位剖面插值` 是未解收山时的近似，22 条 golden 博脊
 * 曲线 0% 命中；按源码口径重算后 21/22 逐点归零（余 2 条约 0.27DK）。
 */
const SIDE_RIDGE_LIFT_DK = 6.5;
/**
 * 围脊抬高（DK）—— 相对最后一根椽位（`__buildSurroundRidge`）
 *
 * 源码写 `HENG_COMMON_D/2 + YUANCHUAN_D + WANGBAN_H + ROOFMUD_H − RIDGE_SURR_OFFSET`
 * = 2 + 1.5 + 0.5 + 3.5 − 1.3 = 6.2，但 5 个不同 DK 的 gold 全恒为 **5.2**（±0.0002），
 * 那 1·DK 的差是源码「桁中线竖直上量」与数据层口径的差。按实测取。
 */
const SURROUND_LIFT_DK = 5.2;

/**
 * 盝顶盖板（DK）
 *
 * `buildBeam.__addLudingBorad`：
 * ```
 *   boardHeight = 椽 1.5 + 望板 0.5 + 灰泥 3.5 − 围脊微调 1.3 − (大额枋 6 − 桁径 4)/2
 *                 = 3.2·DK，再加围脊筒高（`ridgeBack_source.dimensions.z × tileScale`）
 *   板厚        = const.BOARD_HENG_Y = 1.5·DK
 *   板中心 z    = 围脊交点 z + 大额枋高/2·DK + 板高/2   （承椽枋半高在板下）
 * ```
 */
const BOARD_H_DK = 3.2;
const BOARD_THICK_DK = 1.5;
/** 板中心相对围脊交点的竖向偏移（DK）—— 源码口径折算，见 `ludingBoard.z` 注释 */
const BOARD_BASE_DK = 2.2;

/**
 * 悬山 / 硬山 / 卷棚 垂脊起头的「瓦口段」偏移（DK，相对檐口檩位与正脊半长 L）
 *
 * 实测 8 条记录逐位一致（残差 < 1e-6·DK）：第一点在山面外、滴水之下，
 * 第二点落回山面线并与第一点相差一个 45° 的退步，且该点在曲线里**重复一次**
 * （Blender 侧把瓦口与垂脊本体拼成两条子曲线，接头处留了重合点）。
 */
const EAVE_MOUTH_X_DK = 5.5901;
const EAVE_MOUTH_0_Y_DK = 24.5483;
const EAVE_MOUTH_0_Z_DK = -2.3429;
const EAVE_MOUTH_1_Y_DK = 18.9582;
const EAVE_MOUTH_1_Z_DK = 0.4522;

/** 该族是否有翼角（檐角起翘）—— 与 `tile.ts` 同源 */
const hasYijiao = (rs: number) => rs === 1 || rs === 2 || rs === 5 || rs === 8;

/**
 * 该族发正脊 —— 只有 庑殿/歇山/悬山/硬山 四族尖顶才有。
 * 卷棚三族（6 悬山卷棚 / 7 硬山卷棚 / 8 歇山卷棚）前后坡在脊部圆接，
 * 盝顶（5）是平顶围脊，都不发正脊。实测 50 条记录无一例外。
 */
const hasTop = (rs: number) => rs === 1 || rs === 2 || rs === 3 || rs === 4;

/** 该族发垂脊 + 排山 */
const hasFront = (rs: number) =>
  rs === 2 || rs === 3 || rs === 4 || rs === 6 || rs === 7 || rs === 8;

/** 该族发戗脊 */
const hasCorner = (rs: number) => rs === 1 || rs === 2 || rs === 5 || rs === 8;

/** 该族发博脊 */
const hasSide = (rs: number) => rs === 2 || rs === 8;

/**
 * `dataRidge.getRidgeData(bData, rafterPos, purlinPos, rafterData, tileDim)` 的 TS 版。
 *
 * `purlinPos` 为进深方向（y 递减、x 恒定）的檩位剖面，`rafterPos` 为其对应的椽位剖面。
 */
export function getRidgeData(
  b: BData,
  rafterPos: readonly Vec3[],
  purlinPos: readonly Vec3[],
  rafterData: readonly RafterItem[],
  tileDim?: TileDim,
): RidgeItem[] {
  const out: RidgeItem[] = [];
  if (!b.is_showTiles || rafterPos.length < 2) return out;
  const dim = tileDim ?? getTileDim(b);
  const dk = b.DK;
  const rs = b.roof_style;
  const purl = purlinPos.map((p) => [p.x, p.y, p.z] as [number, number, number]);
  const profEnd = rafterPos[rafterPos.length - 1];

  const mAxis: Bool3 = [true, false, false];
  const mBoth: Bool3 = [true, true, false];
  const noMirror: Bool3 = [false, false, false];

  /** 正脊（含宝顶）半长 */
  const L = profEnd.x + roofTopOffset(rs, b.x_rooms, dk);

  // ── 1. 正脊 ────────────────────────────────────────────────────────
  // 脊心高 = 剖面末点 + 6.5·DK·secθ − 0.5·DK（29 条记录残差 < 3e-5 m）
  const topZ =
    profEnd.z + RIDGE_SEAT_DK * dk * Math.hypot(1, lastSlope(purl)) - RIDGE_SEAT_SINK_DK * dk;
  if (hasTop(rs)) {
    const isBaoding = rs === 1 && b.x_rooms === 1 && b.y_rooms === 1;
    const len = isBaoding ? BAODING_RIDGE_DK * dk : L;
    out.push({
      type: 'ridge_top',
      location: [0, 0, topZ],
      length: len,
      isBaoding,
      baodingLocation: isBaoding ? [0, 0, topZ] : null,
      chiwenLocation: [-len, 0, topZ],
      // 庑殿推山时螭吻内收；拟合值（实测 1.76 ~ 2.08·DK，随脊件尺寸走）
      wudianChiwenDl: rs === 1 ? 0.066 * dim.chiwenLength : null,
      mirrorAxis: mAxis,
      mirrorBisect: mAxis,
      useChiwen: true,
      chiwenFlip: false,
      arrayOffset: [1, 0, 0],
    });
  }

  // ── 2. 垂脊（前后檐）──────────────────────────────────────────────
  const curves = hasFront(rs) ? buildFrontCurve(purl, dk, L, profEnd.x, rs, b) : null;
  if (curves) {
    const yijiao = hasYijiao(rs);
    const endLen = dim.ridgeEndLength;
    // 无翼角族：檐口段封头 + 瓦当；翼角族：垂脊直接压在正脊端
    // 跑兽段 = 脊端封头 + 跑兽数 × 单件垂脊长（8 条记录逐位命中，误差 0）
    const paoLen = yijiao ? 0 : endLen + b.paoshou_count * dim.ridgeFrontLength;
    out.push({
      type: 'ridge_front',
      curvePoints: curves.front,
      curveTilt: yijiao ? null : 0.279253,
      isSkip: false,
      hasRidgeAfter: true,
      hasRidgeBefore: !yijiao,
      ridgeBeforeOffset: yijiao ? 0 : endLen,
      hasRidgeEnd: !yijiao,
      ridgeEndLength: endLen,
      hasChuishou: true,
      chuishouOffsetX: yijiao ? -dim.ridgeBackLength : 0,
      paoshouCount: b.paoshou_count,
      paoshouLength: paoLen,
      ridgeAfterOffsetX: paoLen + dim.ridgeBackLength,
      chuishouExtraOffsetX: paoLen,
      ridgeBackLength: dim.ridgeBackLength,
      ridgeFrontLength: dim.ridgeFrontLength,
      mirrorAxis: mBoth,
      mirrorBisect: mBoth,
    });
  }

  // ── 3. 排山勾滴 ────────────────────────────────────────────────────
  if (curves && hasFront(rs)) {
    const yijiao = hasYijiao(rs);
    const pts = curves.side;
    const rx = pts[0][0];
    // 勾头沿排山线铺开：排山线上真正排瓦的长度 = 弧长 − 0.4077·DK
    // （7 个不同 DK 上比值恒为 0.4077，是首块勾头让出的搭接量），
    // 块数按 4.97·DK 折算，块距 = 长度 / 块数
    const span0 = ARRAY_STEP_DK * dk;
    const arc = polyline(pts) - ARRAY_TRIM_DK * dk;
    const cnt = Math.max(1, Math.round(arc / span0));
    const span = arc / cnt;
    out.push({
      type: 'ridge_side_tile',
      curvePoints: pts,
      ridgeX: rx,
      arrayLength: arc,
      arrayCount: cnt,
      arraySpan: span,
      cornerBeamRafter: 0,
      cutPoint: yijiao ? [purl[1][0], purl[1][1], purl[1][2] + 5.5 * dk] : null,
      eaveTileOffset: [-1.2 * span, 0, 0],
      dripTileOffset: [-0.7 * span, 0, 0],
      ridgeFrontLength: dim.ridgeFrontLength,
      ridgeHeight: dim.ridgeFrontHeight,
      mirrorAxis: mBoth,
      mirrorBisect: [false, true, false],
      mirrorAxisCenter: mAxis,
      flip: false,
    });
  }

  // ── 4. 戗脊 / 垂脊（庑殿、歇山、腰檐）──────────────────────────────
  if (hasCorner(rs)) {
    const ts = taoshou(rafterData, dk);
    const endLen = dim.ridgeEndLength;
    // 与垂脊同一条跑兽公式：脊端封头 + 跑兽数 × 单件脊长
    const paoLen = endLen + b.paoshou_count * dim.ridgeFrontLength;
    // 歇山/勾连搭：交点在排山线根部；腰檐：交点在最后一檩外侧 1.54·DK
    const lastPurl = purl[purl.length - 1];
    const cut: [number, number, number] =
      rs === 5
        ? [lastPurl[0] + 1.54 * dk, lastPurl[1], lastPurl[2]]
        : [hasYijiao(rs) ? L - SIDE_TILE_IN_DK * dk : L, 0, profEnd.z];
    out.push({
      type: 'ridge_corner',
      curvePoints: [],
      isXieshan: rs === 2 || rs === 8,
      ridgeEndLength: endLen,
      ridgeFrontLength: dim.ridgeFrontLength,
      ridgeBackLength: dim.ridgeBackLength,
      hasRidgeBefore: true,
      ridgeBeforeOffset: endLen,
      hasRidgeAfter: true,
      ridgeAfterOffset: paoLen + dim.ridgeBackLength,
      paoshouCount: b.paoshou_count,
      paoshouLength: paoLen,
      hasChuishou: true,
      chuishouLocationOffset: [paoLen, 0, 0],
      isLuding: rs === 5,
      ludingRidgeLength: null,
      bisectCutPoint: cut,
      bisectClearOuter: true,
      bisectClearInner: false,
      // 套兽：挂在仔角梁头下皮，随梁同倾角（源码 __buildTaoshou）
      taoshouLocation: ts.location,
      taoshouRotation: ts.rotation,
      mirrorAxis: mBoth,
      mirrorBisect: mBoth,
      mirrorAxisBisect: mAxis,
    });
  }

  // ── 5. 博脊 ────────────────────────────────────────────────────────
  if (hasSide(rs) && purl.length >= 2 && rafterPos.length >= 2) {
    // X：山花中线 + 山花板厚（源码 BOFENG_WIDTH·DK）。原实现拿檩位末点
    // 算 x，对 golden 恰好命中，这里保持口径。
    const x = purl[purl.length - 1][0] + BOFENG_WIDTH_DK * dk;
    // Y/Z：源码 __buildSideRidge 用**椽位**的正心桁 + 收山 + 举折，
    // 不是檩位剖面 0.62 处的瓦面。旧近似让博脊在重檐歇山低 0.72 m、
    // 勾连搭高 0.59 m（用户：两山面围脊位置不对）。
    const loc = bojiLoc(b, rafterPos, dim);
    out.push({
      type: 'ridge_side',
      curvePoints: [
        [x, 0, loc.z],
        [x, loc.y, loc.z],
        [x, loc.y + dim.ridgeFrontLength, loc.z],
      ],
      cornerBeamRafter: loc.cornerBeamRafter,
      mirrorAxis: mBoth,
      mirrorBisect: mBoth,
    });
  }

  // ── 6. 围脊 ────────────────────────────────────────────────────────
  // 源码 `__buildSurroundRidge:1569`：ridgeCross = rafter_pos[-1] + (柱径/2, 柱径/2, 抬升)
  // 注意是**最后一根椽位**（多步架的盝顶做到末桁），不是檐口檩、也不是剖面首点。
  if (rs === 5 && rafterPos.length) {
    const half = b.pillar_diameter / 2;
    const cx = profEnd.x + half;
    const cy = profEnd.y + half;
    const cz = profEnd.z + SURROUND_LIFT_DK * dk;
    const boardH = BOARD_H_DK * dk + dim.ridgeBackHeight;
    /** 盖板在**桁正上方**（源码 `__addLudingBorad` 的 `pCross = purlin_pos[-1]`），
     *  比围脊交点 `ridgeCross` 靠内半个柱径；不能用 `cx/cy`，否则板跑到围脊
     *  中线上、盖不住内侧也贴不住承椽枋（用户：应该在桁正上方、围脊里面）。 */
    const pCross = purlinPos[purlinPos.length - 1];
    out.push({
      type: 'ridge_surround',
      ridgeCross: [cx, cy, cz],
      zhengjiLengthX: cx,
      zhengjiLengthY: cy,
      // 源码 `__addLudingBorad` 用**承椽枋**中线 pCross.z 量：`pCross.z + 3DK + h/2`。
      // 本数据层的 `ridgeCross` 是围脊口径，比承椽枋中线高 3.2DK（源码 6.2DK − 数据 3DK 的
      // 承椽枋半高），折算到本口径 = `− 2.2DK + h/2`；板顶因此高出脊顶 ≈ 0.27 m（Blender 实测）。
      ludingBoard: {
        x: pCross.x,
        y: pCross.y,
        height: boardH,
        thickness: BOARD_THICK_DK * dk,
        z: cz - BOARD_BASE_DK * dk + boardH / 2,
      },
      mirrorAxis: mBoth,
      mirrorBisect: mBoth,
    });
  }

  void isJuanpeng;
  void noMirror;
  return out;
}

/** 正脊端点相对剖面末点的偏移（米） */
function roofTopOffset(rs: number, xRooms: number, dk: number): number {
  const c = TOP_OFFSET_DK;
  if (rs === 1) return (c.wudian + c.wudianPerRoom * (xRooms - 3)) * dk;
  if (rs === 2 || rs === 8) {
    // 1×1 的十字歇山（非攒尖）：剖面被四个坡面切成短脊
    const c2 = c.xieshan1x1 - c.xieshan;
    const extra = xRooms === 1 ? c2 : 0;
    return (c.xieshan + extra) * dk;
  }
  if (rs === 3 || rs === 6) return (c.susp + c.suspPerRoom * (xRooms - 3)) * dk;
  if (rs === 4 || rs === 7) return c.hard * dk;
  return c.xieshan * dk;
}

/** 最后一段（朝脊方向）的坡度 dz/dy 的绝对值 */
function lastSlope(purl: readonly [number, number, number][]): number {
  const n = purl.length;
  if (n < 2) return 0;
  const a = purl[n - 2];
  const b = purl[n - 1];
  const dy = Math.abs(b[1] - a[1]);
  return dy < 1e-9 ? 0 : Math.abs(b[2] - a[2]) / dy;
}

/**
 * 垂脊 + 排山勾滴两条曲线（同一次檩位扫描出来）
 *
 * - 垂脊：檩位剖面逐点沿法向外偏 `6.5·DK`，末点越过中轴外延；
 *   `x` 固定取正脊半长 `L`（悬山出际、歇山收山都已在 `L` 里体现）。
 * - 排山：同样的 `y/z`，`x` 再内收一段（翼角族 `2L − 剖面末点 x`，无翼角族就取 `L`），
 *   并**丢掉瓦口段的重复点**、末点落回 `y = 0`。
 */
function buildFrontCurve(
  purl: readonly [number, number, number][],
  dk: number,
  L: number,
  profEndX: number,
  rs: number,
  b: BData,
): { front: [number, number, number][]; side: [number, number, number][] } | null {
  if (purl.length < 2) return null;
  const yijiao = hasYijiao(rs);
  const k = RIDGE_OFFSET_DK * dk;
  const out: [number, number, number][] = [];
  // 无翼角族（悬山/硬山/卷棚）先从檐口的「瓦口段」起步：两个点，其中第二点重复一次
  if (!yijiao) {
    const p = purl[0];
    out.push(
      [L + EAVE_MOUTH_X_DK * dk, p[1] + EAVE_MOUTH_0_Y_DK * dk, p[2] + EAVE_MOUTH_0_Z_DK * dk],
      [L, p[1] + EAVE_MOUTH_1_Y_DK * dk, p[2] + EAVE_MOUTH_1_Z_DK * dk],
    );
    out.push([...out[out.length - 1]] as [number, number, number]);
  }
  // 到倒数第二个檩为止逐点法向偏移（最后一个是脊檩，由外延点取代）
  for (let i = 0; i < purl.length - 1; i++) {
    const p = purl[i];
    const q = purl[i + 1];
    const dy = q[1] - p[1];
    const dz = q[2] - p[2];
    const len = Math.hypot(dy, dz) || 1;
    out.push([L, p[1] + (k * dz) / len, p[2] + (k * -dy) / len]);
  }
  // 末点：尖顶族越过中轴；卷棚族走圆脊（就地外移 4DK → 主轴减半 + 抬 4DK → 落中轴）
  const prev = out[out.length - 1];
  const s = lastSlope(purl);
  if (isJuanpeng(rs)) {
    const p = purl[purl.length - 1];
    const q = purl[purl.length - 2];
    const dy = p[1] - q[1];
    const dz = p[2] - q[2];
    const len = Math.hypot(dy, dz) || 1;
    const out4 = Math.sign(p[1]) * JUANPENG_OUT_DK * dk;
    const y = p[1] + (k * dz) / len + out4;
    const z = p[2] + (k * -dy) / len;
    out.push([L, y, z], [L, y / 2, z + JUANPENG_LIFT_DK * dk], [L, 0, z + JUANPENG_LIFT_DK * dk]);
  } else {
    const oneBy = rs === 2 && b.x_rooms === 1 && b.y_rooms === 1;
    const endY = -(oneBy ? FRONT_END_1x1_DK : FRONT_END_DK) * dk;
    out.push([L, endY, prev[2] + Math.abs(prev[1] - endY) * s]);
  }

  // 排山：x 内收、去掉瓦口段的重复点、末点落回 y = 0（z 沿末段坡度外推）
  const rx = yijiao ? 2 * L - profEndX : L;
  const end = out[out.length - 1];
  const side: [number, number, number][] = [];
  for (let i = 0; i < out.length - 1; i++) {
    // 无翼角族跳过瓦口段的第二点与重复点（排山线从瓦口外端起算）
    if (!yijiao && (i === 1 || i === 2)) continue;
    side.push([rx, out[i][1], out[i][2]]);
  }
  side.push([rx, 0, end[2] + end[1] * s]);
  return { front: out, side };
}

/** 角梁高：源码 `const.JIAOLIANG_H=4.5`，golden 反解恒为 4.0，见 docs/20 */
const JIAOLIANG_H_DK = 4;

/** Blender 欧拉 XYZ（R = Rz·Ry·Rx）作用到向量上 */
function rotApply(e: readonly [number, number, number], v: readonly [number, number, number]) {
  const [rx, ry, rz] = e;
  const [cx, sx, cy, sy, cz, sz] = [
    Math.cos(rx),
    Math.sin(rx),
    Math.cos(ry),
    Math.sin(ry),
    Math.cos(rz),
    Math.sin(rz),
  ];
  const x1 = v[0];
  const y1 = v[1] * cx - v[2] * sx;
  const z1 = v[1] * sx + v[2] * cx;
  const x2 = x1 * cy + z1 * sy;
  const z2 = -x1 * sy + z1 * cy;
  return [x2 * cz - y1 * sz, x2 * sz + y1 * cz, z2] as [number, number, number];
}

/**
 * 套兽：源码 `buildRooftile.__buildTaoshou`
 *
 * ```
 *   offset = (0,0, JIAOLIANG_H·DK).rotate(子角梁 rot)
 *   loc    = roof_qiao_point − offset
 *   rot    = 子角梁 rot
 * ```
 *
 * 即套兽挂在仔角梁头下皮、随梁同样倾角。翘点与子角梁朝向在 `getRafterData`
 * 里已逐条闭合（`qiao_point` 41/41、`jiaoliang_child.rotation` 82/82），直接取用。
 */
function taoshou(
  rafterData: readonly RafterItem[],
  dk: number,
): { location: [number, number, number] | null; rotation: [number, number, number] | null } {
  const ccb = rafterData.find((it) => it.type === 'jiaoliang_child');
  const qp = ccb?.qiao_point;
  const rot = ccb?.rotation;
  if (!qp || !rot) return { location: null, rotation: null };
  const off = rotApply(rot, [0, 0, JIAOLIANG_H_DK * dk]);
  return {
    location: [qp[0] - off[0], qp[1] - off[1], qp[2] - off[2]],
    rotation: [rot[0], rot[1], rot[2]],
  };
}

/** 折线长度（米） */
function polyline(pts: readonly [number, number, number][]): number {
  let n = 0;
  for (let i = 1; i < pts.length; i++) {
    n += Math.hypot(
      pts[i][0] - pts[i - 1][0],
      pts[i][1] - pts[i - 1][1],
      pts[i][2] - pts[i - 1][2],
    );
  }
  return n;
}

/**
 * 博脊定位 —— 逐字照源码 `buildRooftile.py/__buildSideRidge:2906-2928`：
 *
 * ```
 * cornerBeamRafter = 1 if rafter_count == 8 else 0
 * zhengxin = rafter_pos[cornerBeamRafter]
 * y = round((zhengxin.y − shoushan − ridgeLength) / ridgeLength) · ridgeLength
 * z = zhengxin.z + shoushan·lift_ratio[cornerBeamRafter] + 6.5·DK
 * ```
 *
 * 即博脊在「正心桁沿进深退掉收山和一个挂尖长」处，标高按该架举折加收山举高。
 * `ridgeLength` = 兽前脊筒长（`ridgeFront` 资产 x=0.5·tileScale）。
 * 注意输入是**椽位**（已剔挑檐桁），不是檩位剖面；旧实现拿檩位剖面 0.62 处
 * 插瓦面高度，重檐歇山低 0.72 m、勾连搭高 0.59 m，山花上的围脊就整体错位。
 */
export function bojiLoc(
  b: BData,
  rafterPos: readonly Vec3[],
  dim: TileDim,
): { cornerBeamRafter: number; y: number; z: number; length: number } {
  const cornerBeamRafter = b.rafter_count === 8 ? 1 : 0;
  const zp = rafterPos[Math.min(cornerBeamRafter, rafterPos.length - 1)] ?? rafterPos[0];
  const ridgeLength = dim.ridgeFrontLength;
  /**
   * 与檩位同源收山量：源码 `buildBeam.getPurlinPos` 在收山超限时**就地回写**
   * `bData.shoushan = shoushanLimit`，后续博脊/山花都读回写后的值；本层
   * `purlin.sideX` 只在局部 `Math.min`，若这里继续读原始 `b.shoushan`，檩位
   * 已停在限值、博脊却继续外移抬高，y 还能按整件跳到 0 而整条消失
   * （用户：调收山会破坏结构）。统一夹取。
   */
  const shoushan = clampShoushan(b);
  const y = Math.round((zp.y - shoushan - ridgeLength) / ridgeLength) * ridgeLength;
  // 源码 juzhe=3 时举折系数长度 = 单侧步架数 round(rafter_count/2)，
  // 不是固定 4 元；六架歇山只有 3 个系数，取错会让博脊高 0.27·DK。
  const jia = Math.max(1, Math.round(b.rafter_count / 2));
  const lift = getLiftRatio(b, jia, stepSpans(b, jia))[cornerBeamRafter];
  return {
    cornerBeamRafter,
    y,
    z: zp.z + shoushan * lift + SIDE_RIDGE_LIFT_DK * b.DK,
    length: ridgeLength,
  };
}

/**
 * 博脊**瓦顶**标高（脊底 z + 一件兽前脊筒高）—— 给 `wangban` 的山花彩画
 * 分界用，与第 5 段 `ridge_side` 严格同一口径，避免彩画分界和博脊错位。
 */
export function bojiTopZ(b: BData, rafterPos: readonly Vec3[], dim: TileDim): number {
  if (rafterPos.length < 2) return NaN;
  return bojiLoc(b, rafterPos, dim).z + dim.ridgeFrontHeight;
}
