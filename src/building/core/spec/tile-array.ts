/**
 * 瓦面网格与铺瓦（`BuildTileGrid` + `__arrayTileGrid` 的 TS 复刻）
 * ---------------------------------------------------------------------------
 * 纯函数、不碰 React / three，可在 Node 里直接跑（`npm run diff:tilegrid`）。
 * 图层挂载见 `Stage.tsx` 的 `TileLayer`。
 *
 * ## 一、瓦面网格是「三条曲线插值出来的」
 *
 * `buildRooftile.py:246-372 __drawTileGrid`：
 *
 * ```
 * GridCols = tileCols * 2                    # 半垄划分：一垄 = 两列
 * EaveCurve  檐口线（CCB 贝塞尔 或 2 点直线）
 * TileCurve  正身坡线（NURBS order_u=4）
 * SideCurve  侧边坡线（NURBS order_u=4）
 * 三条曲线 origin 全部设到「正心瓦口点」curveOrigin
 * → BuildTileGrid（几何节点）→ 顶点数 = GridRows × GridCols
 * ```
 *
 * 节点组内部（`probe-tilegrid.py` 导出的 24 节点 / 32 连线）是：
 * ① `Resample Curve`(TileCurve, Count=rows) → 坡向等分点；
 * ② 在每点上实例化**整条** EaveCurve；`Endpoint Selection` 只选末点，
 *    用 `Sample Index` 从 SideCurve 的等分点里取第 j 个，`Set Position` 把末点挪过去；
 * ③ `Curve to Points`(Count=cols) 把每条行曲线按**弧长**等分；
 * ④ `Grid`(rows×cols) 的顶点按 index 换成这些点。
 *
 * 实测（`probe-tilegrid-real.py`，七间歇山周围廊 X 向 90×19）：
 *   行 j 首点 = tile 曲线第 j 个等分点；末点 = side 曲线第 j 个等分点；
 *   中间点 = eave 的第 i 个等分点整体平移 tile_j。逐点 < 2 mm。
 *
 * ⚠ 三条曲线的「原点」必须统一到 eave 起点再相减：几何节点实例化时
 * 曲线的**对象原点**会再叠加一次点位，不做 setOrigin 会让 y 直接翻倍
 * （实测 8.47 → 16.94）。
 *
 * ## 二、铺瓦规则（`__arrayTileGrid`，逐行照抄）
 *
 * 网格面数 = `(rows-1) × (cols-1)`，`cols-1` 正好等于源码里的
 * `GridCols = tileCols*2-1`（源码两处对 GridCols 的定义差 1，是「划线数 /
 * 面数」的口径差）。
 *
 * ```
 * 第一行（index < GridCols）   偶列 → 滴水（沿 +Y 偏半格）
 *                              奇列 → 瓦当
 * 其余行                       偶列 → 板瓦（沿 -Y 偏半格），最后一列不铺
 *                              奇列 → 筒瓦
 * ```
 *
 * 每块瓦的局部坐标（`__setTile`）：
 * ```
 * M = [x, y, z] 基，y = 面沿坡向的边，z = 面法线，x = y × z
 * M.translation = 面中心
 * M @= Scale(cellLength / tileLength, 沿 Y)   # 瓦按格子长度拉伸
 * offset = (tile_width_real/4 · dir, ∓cellLength/2, -tileHeight)
 * ```
 * `-tileHeight` 让瓦的**顶面**贴住网格面（网格是瓦顶轮廓，不是瓦底）。
 *
 * ## 三、与源码的已知偏差
 *
 * - `__applyTileRandom`（`tile_random` 噪声扰动）未实现：只影响每块瓦 ±15° 抖动，
 *   属于观感随机化，不影响位置/数量；
 * - `bisect`（戗脊线裁剪）、`__mergeXieshanTile`（歇山收山合并）、
 *   `__mergeTileObj`（庑殿合并）未实现：前者会让翼角边缘的瓦超出一段，
 *   后两者是 Blender 端的网格合并优化，不影响几何；
 * - 镜像（`mirror_axis = [true,true,false]`）由渲染层做，数据层只出 1/4 片。
 */
import type { Triple } from './rafter';
import type { TileCurveData, TileDim, TileGridItem } from './tile';
import { curveByArc, resampleByArc, sampleCurve } from './curve';

const sub = (a: Triple, b: Triple): Triple => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: Triple, b: Triple): Triple => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a: Triple, s: number): Triple => [a[0] * s, a[1] * s, a[2] * s];
const cross = (a: Triple, b: Triple): Triple => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const norm = (a: Triple): Triple => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

/** 瓦面网格（顶点按 `[row][col]`，行号 0 = 檐口） */
export interface TileMesh {
  /** 顶点列数 = `tileCols * 2`（源码 `GridCols` 的划线数口径） */
  cols: number;
  /** 顶点行数 = `tileRows` */
  rows: number;
  verts: Triple[][];
}

/** 把 `TileCurveData` 统一取成「按弧长等分 n 点」 */
function arcPoints(c: TileCurveData, n: number): Triple[] {
  return curveByArc(c, n);
}

/**
 * 三条曲线 → 网格顶点。
 *
 * 三条曲线的原点在源码里被统一设到 eave 起点（`__drawTileGrid` 的 setOrigin），
 * 所以这里先减掉它，让网格落在「正心瓦口点为原点」的局部系，
 * 与 `tile.ts` 里 `getGridData` 输出的曲线同基准。
 */
export function buildTileMesh(item: TileGridItem): TileMesh {
  const cols = Math.max(2, item.tileCols * 2);
  const rows = Math.max(2, item.tileRows);
  // 檐口线要**密集**采样：它是行曲线的形状本体，节点组拿到的是光滑曲线，
  // 先按 cols 等分再平移会丢掉翼角起翘的细节（实测桁口行残差 19 cm）。
  const eaveFine = sampleCurve(item.eaveCurve, 96);
  const tile = arcPoints(item.tileCurve, rows);
  const side = arcPoints(item.sideCurve, rows);
  const o = tile[0];
  const rel = (p: Triple): Triple => sub(p, o);

  /**
   * 顶点落在**世界系**（与 `tileCurve` / `sideCurve` 同一基准）。
   *
   * 几何节点里三条曲线的 origin 都被设到 curveOrigin（檐口），
   * 网格顶点是「局部 = eave_i − o + tile_j − o」，再经 tileGrid 自身的
   * location(=curveOrigin) 回到世界 → `eave_i + tile_j − o`。
   * 少加回这一项，整片瓦面就会绕**檐口**镜像，两坡在屋脊处交叉成 V 形。
   */
  const verts: Triple[][] = [];
  for (let j = 0; j < rows; j++) {
    const a = rel(tile[j]);
    const b = side[j];
    const row: Triple[] = eaveFine.map((p) => add(p, a));
    // 末点吸附到侧边坡线（Endpoint Selection + Sample Index 的效果）
    row[row.length - 1] = b;
    // 行曲线按弧长重新等分（Curve to Points）
    verts.push(resampleByArc(row, cols));
  }
  return { cols, rows, verts };
}

/** 一个网格面（铺瓦的最小单元） */
export interface TileFace {
  row: number;
  col: number;
  /** 面中心 */
  center: Triple;
  /** 沿坡向的单位向量（局部 Y） */
  yAxis: Triple;
  /** 面法线（局部 Z，已按 `flipNormal` 统一朝上） */
  zAxis: Triple;
  /** 局部 X = y × z */
  xAxis: Triple;
  /** 沿坡向边长（米） */
  length: number;
}

/**
 * 网格 → 面列表。
 *
 * 面的顶点顺序按 Blender 的 `[v_ji, v_(j+1)i, v_(j+1)(i+1), v_j(i+1)]`：
 * 边 0 沿**坡向**（这也正是 X 向 `tile_dir_index = 0` 的含义）。
 * Y 向的 `tile_dir_index = 1` 是 pyd 内部网格的行列约定不同，几何上坡向仍是「行方向」，
 * 所以这里统一按几何取，不用 index 字段。
 */
export function buildTileFaces(mesh: TileMesh, flipNormal: boolean): TileFace[] {
  const { cols, rows, verts } = mesh;
  const out: TileFace[] = [];
  for (let j = 0; j < rows - 1; j++) {
    for (let i = 0; i < cols - 1; i++) {
      const v0 = verts[j][i];
      const v1 = verts[j + 1][i];
      const v2 = verts[j + 1][i + 1];
      const v3 = verts[j][i + 1];
      // 面中心取四角平均（Blender `calc_center_median` 是顶点均值）
      const center = mul(add(add(v0, v1), add(v2, v3)), 0.25);
      const ey = sub(v1, v0);
      const ex = sub(v2, v1);
      let z = norm(cross(ey, ex));
      if (flipNormal) z = mul(z, -1);
      const y = norm(ey);
      out.push({
        row: j,
        col: i,
        center,
        yAxis: y,
        zAxis: z,
        xAxis: norm(cross(y, z)),
        length: Math.hypot(ey[0], ey[1], ey[2]),
      });
    }
  }
  return out;
}

/** 瓦件种类（对应四类资产） */
export type TileKind = 'flat' | 'circular' | 'eave' | 'drip';

/** 一块瓦的摆放（局部轴 + 位置 + 沿瓦长的缩放） */
export interface TilePiece {
  kind: TileKind;
  position: Triple;
  xAxis: Triple;
  yAxis: Triple;
  zAxis: Triple;
  /** 沿瓦长（局部 Y）的相对缩放 = `cellLength / tileLength` */
  scaleLen: number;
}

/**
 * `bData.tile_width_real` —— 源码只在 direction='X' 时写：
 * `tileGrid.dimensions.x / (GridCols - 1) * 2`。
 *
 * 网格横向跨度 / 面数 × 2（一面 = 半垄）。
 */
export function tileWidthReal(mesh: TileMesh): number {
  let lo = Infinity;
  let hi = -Infinity;
  for (const row of mesh.verts) {
    for (const p of row) {
      lo = Math.min(lo, p[0]);
      hi = Math.max(hi, p[0]);
    }
  }
  const n = mesh.cols - 1;
  return n > 0 ? ((hi - lo) / n) * 2 : 0;
}

/**
 * 面列表 → 瓦件列表（`__arrayTileGrid` 的判定与偏移，逐条照抄）。
 *
 * 判定用的是**全局面序号** `index = row * (cols-1) + col`，与 bmesh 的面顺序一致：
 * - `index < GridCols` 即第一行（檐口）；
 * - `index % 2` 取的是**行内**奇偶，所以列的奇偶决定了板瓦 / 筒瓦。
 */
export function buildTilePieces(
  faces: readonly TileFace[],
  cols: number,
  dim: TileDim,
  widthReal: number,
  flipNormal: boolean,
  isSimple: boolean,
): TilePiece[] {
  const faceCols = cols - 1;
  // 源码 offset_dir = -1 if flip_normal else 1（flipNormal 后局部 X 反转）
  const offsetDir = flipNormal ? -1 : 1;
  const offsetX = (widthReal / 4) * offsetDir;
  const offsetZ = -dim.tileHeight;
  const out: TilePiece[] = [];

  for (const f of faces) {
    const index = f.row * faceCols + f.col;
    const col = f.col;
    const eaveRow = index < faceCols;
    const isLastCol = col === faceCols - 1;

    const put = (kind: TileKind, signY: number): void => {
      const position = add(
        f.center,
        add(
          mul(f.xAxis, offsetX),
          add(mul(f.yAxis, (signY * f.length) / 2), mul(f.zAxis, offsetZ)),
        ),
      );
      out.push({
        kind,
        position,
        xAxis: f.xAxis,
        yAxis: f.yAxis,
        zAxis: f.zAxis,
        scaleLen: f.length / dim.tileLength,
      });
    };

    if (eaveRow) {
      // 檐口第一行：偶列滴水、奇列瓦当，都向 +Y 偏半格
      if (col % 2 === 0) put('drip', 1);
      else put('eave', 1);
      continue;
    }
    if (col % 2 === 0) {
      // 板瓦：最后一列不铺；`is_simple` 的转角瓦面例外（260724 源码补丁）
      if (!isLastCol || isSimple) put('flat', -1);
      continue;
    }
    put('circular', -1);
  }
  return out;
}

/**
 * 按戗脊平面界线裁剪瓦件（源码 `__mergeTileObj` 的 DIFFERENCE + INTERSECT 的等价物）
 * ---------------------------------------------------------------------------
 * 庑殿 / 歇山的前后坡与两山在翼角处互相插入。两片瓦面各自都是**完整矩形**
 * （行 = 整条檐口线平移上坡），不裁的话翼角会多出一大片翘在另一坡上方的瓦 ——
 * 侧看就是「凭空伸出去的飞檐」，比不铺还糟。
 *
 * 界线来自戗脊本身（`bound(|y|)` → 该高度上的 `|x|`）：
 *
 * ```
 *   side = 'inner'  前 / 后坡：|x| ≤ bound(|y|)      脊线以内
 *   side = 'outer'  两山：    |x| ≥ bound(|y|)      脊线以外
 * ```
 *
 * 裁剪粒度是「一块瓦」，边缘会留一格锯齿 —— 戗脊宽 0.5 m，正好盖住。
 */
export function clipPiecesByHip(
  pieces: readonly TilePiece[],
  bound: (absY: number) => number | null,
  side: 'inner' | 'outer',
  tol = 0,
): TilePiece[] {
  return pieces.filter((p) => {
    const bx = bound(Math.abs(p.position[1]));
    if (bx === null) return true;
    const ax = Math.abs(p.position[0]);
    return side === 'inner' ? ax <= bx + tol : ax >= bx - tol;
  });
}

/** 按戗脊界线拆分的结果：`cross` 是**瓦身被界线穿过**、需要逐瓦切齐的那一批 */
export interface HipPieceSplit {
  /** 完全落在保留侧，原样交给实例批次 */
  keep: TilePiece[];
  /** 跨在界线两侧，交给 `clipGeometryByPlane` 逐瓦切齐 */
  cross: TilePiece[];
}

/**
 * 逐瓦裁剪版的界线拆分（源码 `buildRooftile.py:978-994` 的 `bisect` 判定）。
 * ---------------------------------------------------------------------------
 * `clipPiecesByHip` 只看瓦片中心在哪一侧、整块留/丢，因此中心在内侧而瓦身越过
 * 界线的瓦会整块留着，瓦端露在戗脊外形成阶梯锯齿（用户反馈的就是这个）。
 * 这里改成三分类：完全内侧 / 完全外侧 / **跨界**；跨界那批单独交给平面裁切。
 *
 * `halfSpan` 取瓦片半对角线（世界尺寸），只需略大于真实半宽即可 —— 判多了无非
 * 是把本来无需裁的瓦也裁一遍（结果为原样），不会错。
 */
export function splitPiecesByHip(
  pieces: readonly TilePiece[],
  bound: (absY: number) => number | null,
  side: 'inner' | 'outer',
  halfSpan: number,
): HipPieceSplit {
  const keep: TilePiece[] = [];
  const cross: TilePiece[] = [];
  for (const p of pieces) {
    const bx = bound(Math.abs(p.position[1]));
    if (bx === null) {
      keep.push(p);
      continue;
    }
    const ax = Math.abs(p.position[0]);
    if (ax + halfSpan <= bx) {
      if (side === 'inner') keep.push(p);
      continue;
    }
    if (ax - halfSpan >= bx) {
      if (side === 'outer') keep.push(p);
      continue;
    }
    cross.push(p);
  }
  return { keep, cross };
}
