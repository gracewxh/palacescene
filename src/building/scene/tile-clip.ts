/**
 * 瓦面接缝逐瓦裁剪 —— 源码 `buildRooftile.py:__arrayTileGrid` 内对跨界瓦的 `utils.addBisect`。
 *
 * 源码的做法（`buildRooftile.py:978-994`、`utils.py:1938`）：铺瓦时只对**跨界那一列**
 * 的每一片瓦单独调 `bpy.ops.mesh.bisect` ——
 *   · 切割平面取**竖直面**：法向 = 戗脊线水平投影旋转 90°；
 *   · `plane_co` 取该行的山腰裁剪点（`gridData.bisect[i].pCut`）；
 *   · `clear_outer` / `clear_inner` 决定保留哪一侧；
 *   · `use_fill=True` 切完补端面，保证单片瓦水密。
 * 文件里那句注释是决定性的：「260823 瓦面接缝已改在 __arrayTileGrid 内逐瓦裁剪
 * （不破坏单片瓦水密），此处 boolean 直接作用于水密网格」—— 后面 `__mergeTileObj`
 * 的 DIFFERENCE/INTERSECT 只是对合并网格的补充，真正的接缝是逐瓦 bisect。
 *
 * 我们之前的 `clipPiecesByHip` 是按**瓦片中心**与界线比大小、整块留/丢，所以中心在
 * 内侧而瓦身越过界线的瓦整块留着，瓦端露在戗脊外，形成阶梯锯齿。这里改成源码口径：
 * 把跨界瓦摘出来，按竖直半空间切齐，并且照 `use_fill=True` 补断面（走 `bisect.ts`，
 * 与吻兽/垂脊接缝同一套裁切）。
 *
 * 平面近似说明：源码也是逐行取一个平面（`pCut` + 该行法向），不是沿曲线精确裁；
 * 戗脊线实测 45°（`check-corner.ts` 的 |Δx|−|Δy| ≤ 0.08），平面近似与折线边界几乎重合。
 */
import { Matrix4, type BufferGeometry } from 'three';
import { bisectGeometryStats } from './bisect';
import { mirrorGeometryX } from './tile-geo';

/**
 * 竖直切割平面（three 世界系 Y-up，法向水平、指向「|x| 增大」的外侧）。
 *
 * 世界系里高度是 `y`，水平面是 `(x, z)`（`up(x,y,z) = [x, z, y]`，`z` 对应数据层的
 * 进深 `y`）。竖直面与高度无关，所以只需水平面对 (x, z) 上的一个点和一条法向。
 */
export interface CutPlane {
  /** 平面上一点，`[世界 x, 世界 z]` = `[数据 x, 数据 y]` */
  co: [number, number];
  /** 单位法向，`[世界 x, 世界 z]`。`no·(p−co) > 0` 即平面外侧 */
  no: [number, number];
}

/**
 * 由戗脊折线求 `|y|` 处的竖直切割平面，并按瓦所在象限镜像。
 *
 * `curve` 与 `xw / yw` 都是**数据层水平坐标**（Z-up 的 x / y，即世界系 x / z）；
 * 戗脊线只给第一象限（镜像覆盖另外三份），折线按 `|y|` 升序后线性插值出 `|x|`；
 * 法向取该段切向旋转 90° 并翻到 `x` 分量为正（即向「外侧」＝ `|x|` 增大方向）。
 */
export function hipCutPlane(
  curve: readonly (readonly number[])[],
  xw: number,
  yw: number,
): CutPlane | null {
  if (curve.length < 2) return null;
  const pts = curve
    .map((p) => [Math.abs(p[1]), Math.abs(p[0])] as [number, number])
    .sort((a, b) => a[0] - b[0]);
  if (pts.length < 2) return null;

  const absY = Math.abs(yw);
  const first = pts[0];
  const last = pts[pts.length - 1];
  const clamped = Math.min(Math.max(absY, first[0]), last[0]);

  // 定位所在段
  let i0 = pts.length - 2;
  for (let i = 0; i < pts.length - 1; i++) {
    if (clamped <= pts[i + 1][0] + 1e-12) {
      i0 = i;
      break;
    }
  }
  const a = pts[i0];
  const b = pts[i0 + 1] ?? a;
  const dy = b[0] - a[0];
  const dx = b[1] - a[1];
  const t = dy < 1e-12 ? 0 : Math.min(Math.max((clamped - a[0]) / dy, 0), 1);
  const absX = a[1] + dx * t;

  // 法向 = 切向 (dx, dy) 旋转 90° → (−dy, dx)，再翻到 x 为正
  const len = Math.hypot(dx, dy) || 1;
  let nx = -dy / len;
  let ny = dx / len;
  if (nx < 0) {
    nx = -nx;
    ny = -ny;
  }
  const sx = Math.sign(xw) || 1;
  const sy = Math.sign(yw) || 1;
  return { co: [sx * absX, sy * clamped], no: [sx * nx, sy * ny] };
}

/**
 * 沿竖直半空间裁一个瓦片几何，返回**世界坐标**的新几何（不再需要实例矩阵）。
 *
 * `keepInside` 为真时保留 `no·(p−co) ≤ 0` 的一侧（前坡：`|x| ≤ 界线`），
 * 否则保留 `≥ 0` 的一侧（两山：`|x| ≥ 界线`）。顶点属性按边插值，法线统一归一化。
 *
 * **`fill=true`（源码 `use_fill=True`）**：切完沿切口边界环补封口面。瓦是薄壳，
 * 不补的话断口是张开的、从侧面能看进瓦腔；源码逐瓦 bisect 的目的正是「不破坏
 * 单片瓦水密」，所以这里照做 —— 补出来的是壳厚那圈窄断面，不是一张大平板。
 *
 * **手性**：`tileMatrix` 走 `up(x,y,z)=[x,z,y]`（一次坐标对换，det = −1），所以
 * **每一块**瓦的实例矩阵行列式都是负的。`bisectGeometryStats` 只把顶点 / 法线按
 * 矩阵搬过去、三角形顺序原样保留 —— 负行列式会令绕向整体翻面：法线朝外、绕向
 * 朝内。`CutTiles` 的材质是 `DoubleSide`，three 给背面再翻一次法线，于是切过的
 * 瓦按「朝内」着色、发暗（`docs/63` §14 手性问题的瓦片版）。
 * 这里与 `AssetLoader` 同口径：X 镜像烘进几何（`mirrorGeometryX`）、矩阵右乘
 * `diag(−1,1,1)`，两者都转「正」，位置不变而绕向与法线重新自洽。
 */
export function clipGeometryByPlane(
  geo: BufferGeometry,
  matrix: Matrix4,
  plane: CutPlane,
  keepInside: boolean,
): BufferGeometry | null {
  return clipTileWithStats(geo, matrix, plane, keepInside).geometry;
}

/**
 * 同 `clipGeometryByPlane`，另带封口统计 —— 自检用它确认 `use_fill` 真的补上了
 * 断面（`capLoops > 0`），而不是悄悄退化成一张开口薄壳。
 */
export function clipTileWithStats(
  geo: BufferGeometry,
  matrix: Matrix4,
  plane: CutPlane,
  keepInside: boolean,
): { geometry: BufferGeometry | null; capTris: number; capLoops: number } {
  // 负行列式（镜像件，且瓦件矩阵恒为负）：先镜像几何，矩阵补 diag(−1,1,1) 转正，
  // 保证切完的绕向与法线同向 —— 否则 `DoubleSide` 下逐面翻法线发暗。
  let g = geo;
  let m = matrix;
  if (matrix.determinant() < 0) {
    g = mirrorGeometryX(geo);
    m = matrix.clone().multiply(new Matrix4().makeScale(-1, 1, 1));
  }
  return bisectGeometryStats(
    g,
    m,
    { co: [plane.co[0], 0, plane.co[1]], no: [plane.no[0], 0, plane.no[1]] },
    !keepInside,
    { fill: true },
  );
}
