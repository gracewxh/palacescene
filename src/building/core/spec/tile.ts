/**
 * 瓦面数据层（`dataTile.getGridData`）—— 瓦作层的第一段
 * ---------------------------------------------------------------------------
 * 输入：bData + 椽件数组 + 椽位剖面（`rafterPos`，檐口在前）+ 瓦件尺寸
 * 输出：与 pyd 同构的「瓦面网格」描述（每个方向一条）
 *
 * `dataTile.pyd` 无源码，公式全部来自黑盒探测 + 全量对账。
 * 前期结论见 `docs/07-瓦垄与屋脊实测.md`、`docs/08-Q31翼角垄数闭合报告.md`；
 * 本文件的口径以 `docs/63-瓦作.md` 为准。
 *
 * ## 一个网格 = 三条曲线 + 行列数
 *
 * 源码 `__drawTileGrid` 用三条辅助曲线生成瓦面：
 *
 * ```
 *   eave_curve   檐口线（横向，沿面阔/进深展开，含翼角起翘）
 *   tile_curve   正身坡线（纵向，从檐口到脊/山花，x=0 或 y=0 处的剖面）
 *   side_curve   侧边坡线（纵向，落在檐角/山墙处的剖面）
 * ```
 *
 * 几何节点 `BuildTileGrid` 在这三条线之间插值出 `GridCols × GridRows` 的规则栅格
 * （实测 `docs/62` 附带的 `probe-wangban-grid` 同类探测：6×6 输入 → 36 顶点、25 四边形）。
 *
 * ## 三条曲线的形状（实测 30 模板）
 *
 * `tile_curve` = **椽位剖面各点沿上法向偏移 8.7061·DK**，前面再接一个「瓦口点」：
 *
 * ```
 *   tile[0]   = 檐口檩 + (25.381·DK 沿出檐, −0.300·DK 沿 z)      ← 瓦口（大连檐外）
 *   tile[i+1] = rafter[i] + 8.7061·DK · n_i                      n_i = 第 i 架的上法向
 *   末点       = 若剖面末点落在中轴（y=0 / x=0），把最后一个偏移点沿该架坡度投影回中轴
 * ```
 *
 * 8.7061 在 30 个模板、四档坡度上极差 < 1e-4·DK —— 这是本层最硬的一条。
 * 25.381 / 0.300 除「歇山仿宋」族（另一套举架体系）外逐位一致。
 *
 * `side_curve` = `tile_curve` 平移到侧边；**有两山坡面时**（庑殿/歇山/重檐）
 * 内部点再固定位移 `(+4.5·DK, +6·DK)`（沿出檐方向与 z），无翼角族完全重合。
 *
 * ## 行列数
 *
 * ```
 *   tile_cols = round(|roof_qiao_point[方向]| / tile_width)     有起翘点
 *             = floor(侧边跨度 / tile_width)                     无起翘（悬山/硬山/卷棚）
 *   tile_rows = floor(tile_curve 弧长 / tile_length)             30 模板全中
 * ```
 */
import type { BData } from './bdata';
import { getPurlinPos } from './purlin';
import { isJuanpeng } from './bdata';
import { resolveDougong } from './dougong';
import type { RafterItem, Triple } from './rafter';

export type Bool3 = [boolean, boolean, boolean];

/**
 * 列数取整偏置：`floor(|qiao_point| / tile_width + K)`。
 *
 * 实测边界见 `getGridData` 内注释 —— gold 的实际阈值在 0.5651~0.5921 之间，
 * 不是 0.5，所以不能用 `Math.round`。
 */
const COLS_ROUND_K = 0.42;
export type TileDirection = 'X' | 'Y';

/** 贝塞尔控制点组：`[co, handleLeft, handleRight]`（与 Blender 的 bezier_points 同序） */
export type BezierTriple = [Triple, Triple, Triple];

export interface TileCurveData {
  type: string;
  curvePoints: Triple[];
  /** 仅 CCB 形态（庑殿/歇山/盝顶）出现 */
  bezierPoints?: BezierTriple[];
  tilts?: number[];
  direction?: TileDirection;
}

export interface TileGridItem {
  direction: TileDirection;
  eaveCurve: TileCurveData;
  tileCurve: TileCurveData;
  sideCurve: TileCurveData;
  tileCols: number;
  tileRows: number;
  mirrorAxis: Bool3;
  mirrorBisect: Bool3;
  flipNormal: boolean;
  tileDirIndex: number;
  isBoolInside: boolean;
  acaType: string;
  isSimple: boolean;
  isCorner: boolean;
}

/** 瓦件尺寸（`__getTileDimData`：资产 dimensions × tileScale，单位米） */
export interface TileDim {
  tileLength: number;
  tileHeight: number;
  tileScale: number;
  ridgeTopLength: number;
  ridgeTopHeight: number;
  ridgeFrontLength: number;
  ridgeFrontHeight: number;
  ridgeBackLength: number;
  /** 围脊脊筒高（`ridgeBack_source.dimensions.z × tileScale`，盝顶盖板要用） */
  ridgeBackHeight: number;
  ridgeEndLength: number;
  ridgeEndHeight: number;
  chiwenLength: number;
  eaveTileWidth: number;
  eaveTileLength: number;
  dripTileWidth: number;
  circularTileHeight: number;
  paoshouLengths: number[];
}

/** `con.DEFAULT_DK` */
const DEFAULT_DK = 0.08;

/**
 * 瓦面基准相对椽位剖面的法向偏移。
 * 30 模板、四档坡度实测 8.7060 ~ 8.7061（极差 < 1e-4），取中值。
 */
const TILE_NORMAL_DK = 8.7061;

/** 瓦口点：沿出檐方向超出的量（相对檐口檩中心，coef0=0.5 档） */
const EAVE_OUT_DK = 25.381;
/** 瓦口点：相对檐口檩中心的带符号高差（相对檐口檩，coef0=0.5 档为下落 0.3DK） */
const EAVE_DROP_DK = -0.3;

/**
 * 瓦口点相对檐口檩 `(出檐, 高差)`，按飞椽斜率分档（golden2 实测，与 FLY_TABLE 一一对应）。
 *
 * 举折建筑（juzhe=3）的挑檐桁比 coef0=0.5 档抬高，瓦口不能再用固定
 * `(+25.381·DK, −0.3·DK)`：四出抱厦上檐若沿用常数会得到 z=0.136，
 * 比黄金 0.414825 低 0.279 m，瓦面掉到飞椽 / 大连檐下面，大连檐就露在瓦面外。
 * 这里按飞椽斜率取对应档，保证瓦口始终压在飞椽与大连檐之上。
 */
const EAVE_TIP_BY_FLY_SLOPE: readonly (readonly [number, number, number])[] = [
  [0.407443, 25.380733, -0.299875],
  [0.357459, 25.117124, 0.942312],
  [0.277049, 24.658124, 2.924844],
  [0.266410, 24.594301, 3.185313],
  [0.226062, 24.345858, 4.168562],
];

/** 卷棚圆脊：法向偏移点先水平外移 4·DK，再主轴减半、抬 4·DK */
const JUANPENG_SHIFT_DK = 4;
const JUANPENG_LIFT_DK = 4;

/** 两山坡线的固定位移（沿出檐方向 / 沿 z） */
const SIDE_SHIFT_DK = 4.5;
const SIDE_LIFT_DK = 6;

/**
 * 高起翘族（`qiqiao >= 6`，golden2 中即四出抱厦）的侧坡位移与翼角瓦口角点。
 *
 * 普通起翘（qiqiao=4）的侧坡线是正身坡线平移 (4.5DK, 6DK)；高起翘时
 * 翼角起翘加大，ACA 的 side_curve 改为平移 **(9DK, 9DK)**，且檐角瓦口 co
 * 不再由瓦口点平移得到，而是落在仔角梁起翘点 `roof_qiao_point` 之上：
 *
 * ```
 *   co[f] = qp[f] + a·DK                     （固定轴 / 侧边横向）
 *   co[k] = qp[k] + (a + 3/√2)·DK  (X 向)
 *         = qp[k] + a·DK           (Y 向)     （主轴）
 *   co[2] = qp[2] + b·DK                     （z，随飞椽斜率分档）
 * ```
 *
 * `a` 与 `b` 按飞椽斜率从 golden2 `四出抱厦.json` 的 `dataTile.getGridData`
 * 标定（下檐/东西/南北抱厦一档，上檐一档）。若沿用普通起翘的 (4.5DK, 6DK)，
 * 翼角瓦口会比黄金低 0.30 m 左右，外观上就是「翼角瓦低了、没有上翘」。
 */
const HIGH_QIAO_CORNER_BY_FLY_SLOPE: readonly (readonly [number, number, number])[] = [
  [0.407443, 1.61305, 4.20577], // 下檐 / 东西抱厦 / 南北抱厦（DK=0.064）
  [0.266410, 1.29934, 5.08688], // 上檐（DK=0.08）
];

/**
 * 无翼角族（悬山/硬山/卷棚）的侧边横向位置：檩半长 + 常数。
 * 悬山是檩端出梢 + 椽径；硬山是山墙外皮。两族各差 5.7·DK（山墙厚度量级）。
 */
const SIDE_OUT_SUSPEND_DK = 2.169;
const SIDE_OUT_HARD_DK = 7.869;

/** 资产尺寸（米，tileScale = 1 时）—— 见 docs/05-资产尺寸事实表（逐字抄写，勿公式化） */
const ASSET = {
  circularTile: { x: 0.236, y: 0.49999, z: 0.17648 },
  eaveTile: { x: 0.23337, y: 0.53142, z: 0.24398 },
  dripTile: { x: 0.38738, y: 0.59575, z: 0.23979 },
  ridgeTop: { x: 0.5, y: 0.42457, z: 1.22 },
  ridgeBack: { x: 0.5, y: 0.42457, z: 0.863 },
  ridgeFront: { x: 0.5, y: 0.42457, z: 0.60393 },
  ridgeEnd: { x: 0.78715, y: 0.35222, z: 0.63555 },
  chiwen: { x: 2.12865, y: 0.66154, z: 2.15145 },
} as const;

const PAOSHOU_X = [
  0.52792, 0.30698, 0.30898, 0.30875, 0.27375, 0.27474, 0.2544, 0.31129, 0.30037, 0.27782, 0.33946,
];

/** `buildRooftile.__getTileDimData` 的 TS 版（不读资产，直接抄尺寸表） */
export function getTileDim(b: BData): TileDim {
  const s = (b.DK / DEFAULT_DK) * b.tile_scale;
  return {
    tileLength: ASSET.circularTile.y * s,
    tileHeight: ASSET.circularTile.z * s,
    tileScale: s,
    ridgeTopLength: ASSET.ridgeTop.x * s,
    ridgeTopHeight: ASSET.ridgeTop.z * s,
    ridgeFrontLength: ASSET.ridgeFront.x * s,
    ridgeFrontHeight: ASSET.ridgeFront.z * s,
    ridgeBackLength: ASSET.ridgeBack.x * s,
    ridgeBackHeight: ASSET.ridgeBack.z * s,
    ridgeEndLength: ASSET.ridgeEnd.x * s,
    ridgeEndHeight: ASSET.ridgeEnd.z * s,
    chiwenLength: ASSET.chiwen.x * s,
    eaveTileWidth: ASSET.eaveTile.x * s,
    eaveTileLength: ASSET.eaveTile.y * s,
    dripTileWidth: ASSET.dripTile.x * s,
    circularTileHeight: ASSET.circularTile.z * s,
    paoshouLengths: PAOSHOU_X.map((x) => x * s),
  };
}

// ---------------------------------------------------------------- 基础工具

/** 在 (u, v) 平面里取「上法向」：切向 (du, dv) → 法向 (dv, −du) 归一 */
function normal2(du: number, dv: number): [number, number] {
  const L = Math.hypot(du, dv) || 1;
  return [dv / L, -du / L];
}

const dist3 = (a: Triple, b: Triple) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** 折线弧长 */
export function polylineLength(pts: readonly Triple[]): number {
  let s = 0;
  for (let i = 1; i < pts.length; i++) s += dist3(pts[i - 1], pts[i]);
  return s;
}

/** 方向 → 剖面主轴索引（X 向剖面沿 y 展开；Y 向沿 x 展开） */
const mainAxis = (d: TileDirection) => (d === 'X' ? 1 : 0);

/**
 * 从剖面里取「沿主轴单调递减的最长前缀」。
 *
 * 悬山/硬山是整条；歇山的山面剖面会在山花线处**回退**（收山后返回外侧），
 * 那一段属于山花，不属于瓦面，必须截掉。
 */
function downhillPrefix(pts: readonly { x: number; y: number; z: number }[], d: TileDirection) {
  const k = mainAxis(d);
  const out: Triple[] = [];
  const eps = 1e-9;
  for (let i = 0; i < pts.length; i++) {
    const p: Triple = [pts[i].x, pts[i].y, pts[i].z];
    if (i > 0 && p[k] >= out[out.length - 1][k] - eps) break;
    out.push(p);
  }
  return out;
}

// ---------------------------------------------------------------- 三条曲线

/**
 * 构造一条「正身坡线」：瓦口点 + 剖面各点沿上法向偏移，末点按需投影回中轴。
 *
 * @param prof 单调递减的剖面（主轴上从檐口向脊）
 * @param lat 这条线所在的横向坐标（X 向是 x，Y 向是 y）
 */
function buildSlopeLine(
  prof: readonly Triple[],
  d: TileDirection,
  lat: number,
  dk: number,
  eaveTip: Triple,
  /** 剖面是否用尽（未被山花线截断）—— 只有用尽时末点才走「沿坡外推」那条路 */
  usedAll: boolean,
  /** 是否卷棚屋顶（无正脊，末点要翻圆脊） */
  juanpeng: boolean,
): Triple[] {
  const k = mainAxis(d);
  const tail0 = prof[prof.length - 1];
  /** 卷棚：末点落在中轴上但主轴不为 0（两根脊檩之间，没有正脊） */
  const roundRidge = juanpeng && tail0[k] > 1e-6;
  const out: Triple[] = [eaveTip];
  for (let i = 0; i < prof.length; i++) {
    const p = prof[i];
    // 坡度方向：优先取「当前 → 下一点」；末点取「上一点 → 当前」（方向要统一成沿坡下行）
    const hasNext = i + 1 < prof.length;
    const q = hasNext ? prof[i + 1] : (prof[i - 1] ?? p);
    const du = hasNext ? q[k] - p[k] : p[k] - q[k];
    const dv = hasNext ? q[2] - p[2] : p[2] - q[2];
    const [nu, nv] = normal2(du, dv);
    const off = TILE_NORMAL_DK * dk;
    const pt: Triple = [0, 0, 0];
    pt[k] = lat;
    pt[2] = p[2] + nv * off;
    // 主轴之外的另一个平面轴：沿主轴方向偏移
    const other = k === 1 ? 0 : 1;
    if (k === 1) {
      // X 向：tile 线的 x = lat（通常 0），y 沿剖面
      pt[1] = p[1] + nu * off;
      pt[0] = lat;
    } else {
      // Y 向：tile 线的 y = lat（通常 0），x 沿剖面
      pt[0] = p[0] + nu * off;
      pt[1] = lat;
    }
    void other;
    out.push(pt);
  }
  // 末点：剖面**未截断**且末点落在建筑中轴（x=0 或 y=0）时，瓦面止于「剖面末点的
  // 主轴位置」，高度由最后一个偏移点沿该架坡度外推 —— 不是简单取偏移点。
  // 攒尖/塔这类斜置剖面（末点 x、y 都非 0）走正常偏移，不适用本条。
  const tail = prof[prof.length - 1];
  const onAxis = Math.abs(tail[0]) < 1e-6 || Math.abs(tail[1]) < 1e-6;
  if (usedAll && onAxis && prof.length >= 2 && out.length >= 2) {
    const a = out[out.length - 2];
    const pLast = prof[prof.length - 1];
    const pPrev = prof[prof.length - 2];
    const run = pPrev[k] - pLast[k];
    if (Math.abs(run) > 1e-9) {
      const slope = (pLast[2] - pPrev[2]) / run;
      const end: Triple = [0, 0, 0];
      end[1 - k] = 0;
      end[k] = pLast[k];
      end[2] = a[2] + slope * Math.abs(a[k] - pLast[k]);
      out[out.length - 1] = end;
    }
  }
  // 卷棚圆脊：剖面停在两根脊檩上（末点主轴 > 0、固定轴 = 0），瓦面要翻过圆脊。
  // 实测（硬山卷棚）：在法向偏移点外再水平挪 4·DK，然后主轴减半、z 抬 4·DK，最后落到中轴。
  if (roundRidge && out.length >= 2) {
    // 末点先水平外移 4·DK（就地改，不新增），再补两个圆脊点
    const p = out[out.length - 1];
    p[k] += JUANPENG_SHIFT_DK * dk;
    const b: Triple = [p[0], p[1], p[2]];
    b[k] = p[k] / 2;
    b[2] = p[2] + JUANPENG_LIFT_DK * dk;
    const c: Triple = [p[0], p[1], p[2]];
    c[k] = 0;
    c[2] = b[2];
    out.push(b, c);
  }
  return out;
}

/** 平移一条坡线（沿出檐方向与 z）。出檐方向 = 主轴（剖面方向），侧向位移就沿它 */
function shiftLine(pts: readonly Triple[], d: TileDirection, dLat: number, dz: number): Triple[] {
  const k = mainAxis(d);
  return pts.map((p) => {
    const q: Triple = [p[0], p[1], p[2] + dz];
    q[k] += dLat;
    return q;
  });
}

/** 把整条线挪到指定横向坐标（侧边 / 山墙位置）。横向 = **固定轴**（X 向是 x） */
function setLat(pts: readonly Triple[], d: TileDirection, lat: number): Triple[] {
  const f = 1 - mainAxis(d);
  return pts.map((p) => {
    const q: Triple = [p[0], p[1], p[2]];
    q[f] = lat;
    return q;
  });
}

/**
 * 檐口线（`eave_curve`）。
 *
 * · 无翼角（悬山/硬山/卷棚）→ `tile_eave_yingshan`：4 点退化贝塞尔
 *   `[p0, p0, mid, p1]`（首端 handle 为零长，几何上是一条直线）；
 * · 有翼角（庑殿/歇山/盝顶）→ `tile_eave_ccb`：3 组 `[co, hl, hr]`，
 *   第 2 组的 x/y 是「正身段末端」（= 大连檐长度），第 3 组是檐角。
 */
function buildEave(
  d: TileDirection,
  tileTip: Triple,
  sideTip: Triple,
  cornerX: number | null,
  tilt: number,
  /** 高起翘族按 golden 把左柄主轴落在正身檐口段末端 */
  goldenHl = false,
): TileCurveData {
  if (cornerX === null) {
    const mid: Triple = [(tileTip[0] + sideTip[0]) / 2, (tileTip[1] + sideTip[1]) / 2, tileTip[2]];
    return { type: 'tile_eave_yingshan', curvePoints: [tileTip, tileTip, mid, sideTip] };
  }
  const k = mainAxis(d);
  // 起翘起点：横向坐标 = 正身段末端（大连檐长），主轴与 z 保持檐口原位
  const start: Triple = [tileTip[0], tileTip[1], tileTip[2]];
  start[1 - k] = cornerX;
  // 第 3 组：檐角（= side 首点），handle 按实测的固定回缩量
  const co: Triple = [sideTip[0], sideTip[1], sideTip[2]];
  const f = 1 - k;
  const hl: Triple = [co[0], co[1], co[2]];
  hl[f] = (cornerX + co[f]) / 2;
  // 高起翘族左柄落在正身檐口段末端（start）的高度与主轴位置，不是檐角 co 的高度
  hl[k] = goldenHl ? tileTip[k] : co[k];
  hl[2] = tileTip[2];
  const hr: Triple = [co[0], co[1], co[2]];
  // 实测 handle_right 回缩：沿横向 −2.085·DK、沿出檐 −0.26·DK、z −0.53·DK
  hr[f] = co[f] - 0.1418;
  hr[k] = co[k] - 0.0176;
  hr[2] = co[2] - 0.0359;
  const bezierPoints: BezierTriple[] = [
    [tileTip, tileTip, start],
    [start, start, start],
    [co, hl, hr],
  ];
  const curvePoints: Triple[] = [tileTip, start, co];
  return {
    type: 'tile_eave_ccb',
    curvePoints,
    bezierPoints,
    tilts: [tilt, tilt, tilt],
    direction: d,
  };
}

// ---------------------------------------------------------------- 主函数

/**
 * `dataTile.getGridData(bData, rafterData, rafterPos, tileDim)` 的 TS 版。
 *
 * 返回 1 个（悬山/硬山/卷棚）或 2 个（庑殿/歇山/重檐——多一条两山瓦面）网格。
 */
export function getGridData(
  b: BData,
  rafterData: readonly RafterItem[],
  rafterPos: readonly { x: number; y: number; z: number }[],
  tileDim: TileDim,
): TileGridItem[] {
  const dk = b.DK;
  const out: TileGridItem[] = [];
  if (!b.is_showTiles || rafterPos.length < 2) return out;

  const dg = resolveDougong(b);
  const pu = getPurlinPos(b);
  const pu0 = dg.extend > 1e-9 ? pu[1] : pu[0];
  const puEave = pu[0];

  /**
   * 有无两山坡面（Y 向网格）
   *
   * 庑殿(1)/歇山(2)/盝顶(5)/歇山卷棚(8) 都出第二张网 —— 8 是歇山族，
   * 两山同样有撒头瓦面（此前漏掉，用户实测「歇山卷棚顶侧面没有瓦面」）。
   *
   * ⚠ 与 gold 的已知差异（仅 rs=8）：gold 的 Y 向剖面在收山点之后还有一段
   * **z 恒定的水平尾巴**（一直平推到 x≈2.77，全部藏在山花板背后、被两片瓦面
   * 互裁剪掉），本实现按 rs=2 的口径在收山点截断。两者可见部分一致，
   * 差异只在「行数」（gold 把隐藏段也算进弧长）。见 docs/63 §7、docs/69。
   */
  const twoSides =
    b.roof_style === 1 || b.roof_style === 2 || b.roof_style === 5 || b.roof_style === 8;
  /** 有无翼角（檐角起翘） */
  const hasCorner = twoSides;
  /**
   * 翼角起翘点。
   *
   * 源码是 `buildRoof.py:296` 把**仔角梁**的 `qiao_point` 抄进 `bData.roof_qiao_point`，
   * 再给瓦面算列数 / 侧边线。预设与黄金样本里这个字段是硬编码的，单体建筑则是
   * 现场算的 —— 所以这里回退去 `getRafterData` 的 `jiaoliang_child` 里取同一个点
   * （`rafter.ts` 已按 `getCornerRafterData` 的解析式算出，82/82 对得上）。
   * 不回退的话，庑殿 / 歇山单体的瓦面会退化成 1 列（见 docs/63 §13）。
   */
  const qiaoFromRafter = rafterData.find((r) => r.type === 'jiaoliang_child')?.qiao_point;
  const qp = (b.roof_qiao_point ??
    (qiaoFromRafter as unknown as number[]) ?? [0, 0, 0]) as number[];
  const tw = b.tile_width;

  // 大连檐正身段长度（檐口线第 2 个控制点的位置）
  const lkmFb = rafterData.find((r) => r.aca_type === 'rafter_lkm_fb');
  const lkmLr = rafterData.find((r) => r.aca_type === 'rafter_lkm_lr');

  // 飞椽坡度（檐口线 tilt 与瓦口分档用）
  const flyFb = rafterData.find((r) => r.aca_type === 'flyrafter_fb');
  const flySlope = flyFb ? Math.tan(flyFb.rotation[1]) : null;
  let eaveOut = EAVE_OUT_DK;
  let eaveDz = EAVE_DROP_DK;
  if (flySlope != null) {
    let best = EAVE_TIP_BY_FLY_SLOPE[0];
    let dist = Infinity;
    for (const row of EAVE_TIP_BY_FLY_SLOPE) {
      const dd = Math.abs(row[0] - flySlope);
      if (dd < dist) {
        dist = dd;
        best = row;
      }
    }
    if (dist < 1e-3) {
      eaveOut = best[1];
      eaveDz = best[2];
    }
  }

  // 高起翘族（四出抱厦）：侧坡位移 (9DK, 9DK) + 翼角瓦口角点由 qiao_point 定
  const highQiqiao = Number(b.qiqiao ?? 4) >= 6;
  let cornerADk: number | null = null;
  let cornerBDk: number | null = null;
  if (highQiqiao && flySlope != null) {
    let best = HIGH_QIAO_CORNER_BY_FLY_SLOPE[0];
    let dist = Infinity;
    for (const row of HIGH_QIAO_CORNER_BY_FLY_SLOPE) {
      const dd = Math.abs(row[0] - flySlope);
      if (dd < dist) {
        dist = dd;
        best = row;
      }
    }
    if (dist < 1e-3) {
      cornerADk = best[1];
      cornerBDk = best[2];
    }
  }

  for (const d of twoSides ? (['X', 'Y'] as TileDirection[]) : (['X'] as TileDirection[])) {
    const k = mainAxis(d);
    const prof = downhillPrefix(rafterPos, d);
    if (prof.length < 1) continue;

    // 瓦口点：檐口檩沿出檐方向外移 eaveOut·DK、高差 eaveDz·DK（按飞椽斜率分档）
    //   主轴 k = 剖面方向（X 向是 y、Y 向是 x）；固定轴 f = 坡线所在的那条中轴（恒 0）
    const tip: Triple = [0, 0, 0];
    tip[1 - k] = 0;
    tip[k] = (d === 'X' ? puEave.y : puEave.x) + eaveOut * dk;
    tip[2] = puEave.z + eaveDz * dk;

    const tile = buildSlopeLine(
      prof,
      d,
      0,
      dk,
      tip,
      prof.length === rafterPos.length,
      // 圆脊翻脊只发生在**剖面方向**（卷棚的罗锅脊沿面阔），两山那张网的
      // 末点不能也翻一遍 —— 卷棚歇山(8) 的 Y 向网格要的是平截的撒头。
      isJuanpeng(b.roof_style) && d === 'X',
    );

    // 高起翘族的翼角瓦口角点（golden2 四出抱厦标定）
    const f = 1 - k;
    let cornerTip: Triple | null = null;
    if (cornerADk != null && cornerBDk != null) {
      const a = cornerADk * dk;
      const c = a + (3 / Math.SQRT2) * dk;
      cornerTip = [0, 0, 0];
      cornerTip[f] = (qp[f] ?? 0) + a;
      // X / Y 两片网格的主轴端都取 c（45° 角梁宽在主轴的投影）
      cornerTip[k] = (qp[k] ?? 0) + c;
      cornerTip[2] = (qp[2] ?? 0) + cornerBDk * dk;
    }
    // 侧边横向坐标：无翼角 = 檩端外一档（悬山出梢 / 硬山山墙外皮）；
    // 有翼角 = 檐角落点（由起翘曲线定，这里先用起翘点的外侧一档近似）
    const half = d === 'X' ? pu0.x : pu0.y;
    const sideLat = cornerTip
      ? cornerTip[f]
      : hasCorner
        ? Math.abs(qp[d === 'X' ? 0 : 1] ?? 0) + 0.8 * dk
        : half +
          (b.roof_style === 4 || b.roof_style === 7 ? SIDE_OUT_HARD_DK : SIDE_OUT_SUSPEND_DK) * dk;
    const sideRaw = setLat(tile, d, sideLat);
    const side = cornerTip
      ? (() => {
          const s = shiftLine(sideRaw, d, 9 * dk, 9 * dk);
          s[0] = cornerTip;
          return s;
        })()
      : hasCorner
        ? shiftLine(sideRaw, d, SIDE_SHIFT_DK * dk, SIDE_LIFT_DK * dk)
        : sideRaw;

    const cornerX = hasCorner
      ? ((d === 'X' ? lkmFb?.dimensions[0] : lkmLr?.dimensions[0]) ?? null)
      : null;
    const tilt = -Math.atan(flyFb ? Math.tan(flyFb.rotation[1]) : 0.4);
    const eave = buildEave(d, tip, side[0], cornerX, tilt, cornerTip !== null);

    // 列数：`roof_qiao_point` 的 x 分量对应 X 向、y 分量对应 Y 向（与剖面主轴不是一回事）
    const q = Math.abs(qp[d === 'X' ? 0 : 1] ?? 0);
    const span = d === 'X' ? side[0][0] : side[0][1];
    /**
     * 列数取整不是 `round`，是 `floor(x + 0.42)`。
     *
     * 从 82 条 gold 记录反解：小数部分 ≤0.5651 的一律向下、≥0.5921 的一律向上，
     * 两条边界之间是一段空档；取 k=0.42（阈值 0.58）时 82/82 全中，
     * 而 k=0.45 起就开始错（楼阁-D#3/X 44.5651）、k=0.5（即 round）错 4 条。
     * 差这 0.08 的现象集中在组合建筑（工字顶#2/Y 14.5345、楼阁-D#0/#2/Y 27.52、
     * 楼阁-D#3/X 44.5651），round 会多铺一垄。
     */
    const cols =
      q > 1e-9 ? Math.floor(q / tw + COLS_ROUND_K) : Math.max(1, Math.floor(Math.abs(span) / tw));
    // 行数
    const rows = Math.max(1, Math.floor(polylineLength(tile) / tileDim.tileLength));

    out.push({
      direction: d,
      eaveCurve: eave,
      tileCurve: { type: 'tile_curve', curvePoints: tile },
      sideCurve: { type: 'tile_side', curvePoints: side },
      tileCols: cols,
      tileRows: rows,
      mirrorAxis: [true, true, false],
      mirrorBisect: d === 'X' ? [true, false, false] : [false, true, false],
      flipNormal: d === 'Y',
      tileDirIndex: d === 'X' ? 0 : 1,
      isBoolInside: d === 'Y',
      acaType: d === 'X' ? 'tile_grid' : 'tile_grid_lr',
      isSimple: false,
      isCorner: false,
    });
  }

  return out;
}
