/**
 * 瓦作几何（`tile-array` 的数据 → three 的实例矩阵）
 * ---------------------------------------------------------------------------
 * 纯函数、不碰 React，可在 Node 里直接跑（`scripts/analyze/check-tile-geo.ts`）。
 * 图层挂载见 `Stage.tsx` 的 `TileLayer`。
 *
 * ## 为什么走 InstancedMesh
 *
 * 一栋九间庑殿的瓦面约 1600 个面（`(rows-1) × (2·tileCols-1)`），每面至少一块瓦，
 * 镜像四次后 6000+ 件。Blender 那边是逐件 copy 再 `joinObjects` 合成一个对象，
 * web 端对应「同一 geometry + 每实例一个矩阵」，即 `InstancedMesh`：
 * 每类瓦一个 draw call，6000 件也只有 4 个。
 *
 * ## 坐标
 *
 * 数据层全是 Blender 坐标（x=面阔、y=进深、z=标高），three 是 Y-up。
 * 项目统一用 `geom.up(x,y,z) = [x, z, y]`；瓦件 glb 在导出时已按同一约定
 * 交换过 y/z（见 `export-tile-assets.py`），所以这里只做一次 `up`。
 *
 * ## 镜像
 *
 * `tile.ts` 输出的网格只有 1/4 片（`mirrorAxis = [true, true, false]`）。
 * 镜像用 `diag(sign)` 左乘：位置逐轴取反、三个基向量也逐轴取反。
 *
 * 但**不能把负行列式的矩阵直接塞进 `InstancedMesh`**。原因有两层：
 *
 * 1. `up(x,y,z) = [x,z,y]` 本身是一次坐标对换（行列式 −1），所以 Blender 里
 *    右手系的标架换到 three 之后行列式全为负；再叠上 `diag(-1)` 的镜像，
 *    一个批次里恰好一半实例是负的。
 * 2. three 只按**物体**的世界矩阵判断手性（`frontFaceCW = matrixWorld.determinant() < 0`），
 *    实例级不看。于是绕向被镜像的那些实例一律被当成背面：`DoubleSide` 的
 *    `normal *= faceDirection` 再把法线翻一次，可见的那一面反而按「朝内」着色 ——
 *    镜像的那几片瓦发暗、高光落在背面。
 *
 * 所以镜像要**烘进几何**（`mirrorGeometryX`）：顶点与法线的 x 取反、三角形绕向倒过来，
 * 得到一份「天生就是镜像件」的几何；矩阵右乘 `G = diag(-1,1,1)` 后行列式转正
 * （`M' = M·G`，`M'·(G·v) = M·v`，位置与法线都不变）。见 `Stage.tsx` 的 `splitByHandedness`。
 */
import { Matrix4, Vector3, type BufferGeometry, type Material } from 'three';
import { assetUrl } from '../assetUrl';
import type { TilePiece, TileKind } from '../core/spec/tile-array';
import type { Bool3 } from '../core/spec/tile';
import { up, type Triple3 } from './geom';

/**
 * 瓦作资产（`export-tile-assets.py` 产出）—— **一个** glb，13 个 mesh。
 *
 * 合成一个文件是为了让琉璃釉面贴图只存一份（分开导是 13 × 3.8 MB = 53 MB）。
 * 每个 mesh 的几何已经平移到「资产原点 = 0」，原点就是 `__setTile` 的定位点。
 */
// 兽件保形减面版：四个高面数脊兽由 15.2 万面降到 1.5 万面，瓦件/脊筒原样。
// 组合建筑的兽件重复摆放，原资产在低端机上是主要三角形来源（docs/76）。
export const TILE_ASSET_URL = assetUrl('/models/tile/tile-assets-lod.glb');

/** 资产里四类瓦件的 node 名 */
export const TILE_NODE: Record<TileKind, string> = {
  flat: 'tile_flat',
  circular: 'tile_circular',
  eave: 'tile_eave',
  drip: 'tile_drip',
};

/**
 * 琉璃瓦色（`bData.tile_color` 枚举 0~4，见 data.py:904）。
 * 琉璃是铅釉，表面高光集中、底色偏深，所以 roughness 低、metalness 略高。
 */
export const TILE_COLORS = ['#c8912f', '#2f6b4f', '#6d6c68', '#2b4b7a', '#5a3c6b'] as const;

/** 剪边 / 屋脊色（`bData.tile_alt_color`） */
export const TILE_ALT_COLORS = TILE_COLORS;

/**
 * 一件瓦资产的几何+材质部件。
 *
 * 端头瓦（`tile_eave` 圆瓦当 / `tile_drip` 滴水 / `ridge_end` 端头盘子）是**双材质**：
 *   · 槽 0 `Glaze.Yellow`  —— 琉璃釉面石材
 *   · 槽 1 `EndTile.Yellow` —— tile_end_color/normal 的团龙 / 双龙浮雕贴图
 * glTF 里一个 node 有两个 primitive，`GLTFLoader` 会生成一个含多个 Mesh 的 Group，
 * 每个 Mesh 各带自己的 geometry + 单材质。必须**全部**取出，否则只拿到槽 0 的素面，
 * 龙纹（槽 1）丢失 —— 这就是「瓦当/滴水没龙纹」的根因。
 */
export interface TileAssetPart {
  geometry: BufferGeometry;
  material: Material;
}

/**
 * 按 node 名从瓦作资产里取一件的所有部件（端头瓦两个，其余一个）。
 * 顺序：槽 0 在前、槽 1（龙纹）在后，与 blend 材质槽一致。
 *
 * 运行时**克隆** Glaze 材质再按 `tile_color` 改色；EndTile 保持龙纹贴图本色
 * （对应源码 `texture.py` 里 EndTile 单独槽，不随瓦色切）。
 */
export function tileAssetParts(
  scene: { getObjectByName: (n: string) => unknown },
  key: string,
): TileAssetPart[] {
  const root = scene.getObjectByName(key) as {
    traverse: (cb: (o: unknown) => void) => void;
  } | null;
  if (!root) return [];
  const parts: TileAssetPart[] = [];
  root.traverse((o) => {
    const m = o as {
      geometry?: BufferGeometry;
      material?: Material | Material[];
      isMesh?: boolean;
    };
    if (!m.isMesh || !m.geometry) return;
    const mats = Array.isArray(m.material) ? m.material : [m.material];
    for (const mat of mats) {
      if (mat) parts.push({ geometry: m.geometry, material: mat });
    }
  });
  return parts;
}

/** 兼容旧调用：只取第一个部件（单材质资产等价；端头瓦请用 tileAssetParts） */
export function tileAssetOf(
  scene: { getObjectByName: (n: string) => unknown },
  key: string,
): TileAssetPart | null {
  return tileAssetParts(scene, key)[0] ?? null;
}

/** 镜像展开符号（`mirrorAxis` 每一位为 true 就多一份负向） */
export function mirrorSigns(mirror: Bool3): Triple3[] {
  const out: Triple3[] = [];
  const zs = mirror[2] ? [1, -1] : [1];
  for (const sx of mirror[0] ? [1, -1] : [1]) {
    for (const sy of mirror[1] ? [1, -1] : [1]) {
      for (const sz of zs) out.push([sx, sy, sz]);
    }
  }
  return out;
}

const scaleAxis = (v: Triple3, s: Triple3): Triple3 => [v[0] * s[0], v[1] * s[1], v[2] * s[2]];

/**
 * 瓦件实例矩阵。
 *
 * 局部系：X = 瓦垄横向、Y = 沿坡向（瓦长方向）、Z = 面法线。
 *
 * 三处缩放：
 * - `scale`（= `tileScale = DK/0.08 · tile_scale`）：资产是按 `DEFAULT_DK`
 *   建的，源码 `utils.resizeObj(flatTile, tileScale)` 在摆放前统一缩一次。
 *   漏掉它，斗口 64 mm 的建筑上瓦会大 25%；
 * - `piece.scaleLen`（= `cellLength / tileLength`）：源码 `M @ Scale(沿 Y)`，
 *   把瓦拉到正好覆盖一个格子；
 * - 无（X/Z 保持等比，瓦的环向不能拉）。
 */
export function tileMatrix(
  piece: TilePiece,
  sign: Triple3,
  scale: number,
  out = new Matrix4(),
): Matrix4 {
  const x = up(...scaleAxis(piece.xAxis, sign));
  const y = up(...scaleAxis(piece.yAxis, sign));
  const z = up(...scaleAxis(piece.zAxis, sign));
  const p = up(...scaleAxis(piece.position, sign));
  const sy = scale * piece.scaleLen;
  out.makeBasis(
    new Vector3(x[0] * scale, x[1] * scale, x[2] * scale),
    new Vector3(y[0] * sy, y[1] * sy, y[2] * sy),
    new Vector3(z[0] * scale, z[1] * scale, z[2] * scale),
  );
  out.setPosition(p[0], p[1], p[2]);
  return out;
}

/** 把一组瓦件按「种类 × 镜像」展开成矩阵表（InstancedMesh 的入参） */
export function tileMatrices(
  pieces: readonly TilePiece[],
  mirror: Bool3,
  scale: number,
): Record<TileKind, Matrix4[]> {
  const out: Record<TileKind, Matrix4[]> = { flat: [], circular: [], eave: [], drip: [] };
  for (const sign of mirrorSigns(mirror)) {
    for (const pc of pieces) out[pc.kind].push(tileMatrix(pc, sign, scale));
  }
  return out;
}

/**
 * 把镜像烘进几何：X 取反 + 反转三角形绕向。
 *
 * 这样得到的几何「天生就是镜像件」—— 顶点位置、顶点法线、面朝向三者自洽，
 * 配一个**正行列式**的实例矩阵就能画出原来的位置（`M'·(G·v) = M·v`），
 * 而且不需要依赖 `DoubleSide` 去兜绕向（那会把法线也翻掉，见文件头）。
 *
 * 只动 position / normal 的 x 分量：UV 不变，贴图方向与源件一致。
 */
export function mirrorGeometryX(geo: BufferGeometry): BufferGeometry {
  const out = geo.clone();
  for (const name of ['position', 'normal']) {
    const attr = out.getAttribute(name);
    if (!attr) continue;
    for (let i = 0; i < attr.count; i++) attr.setX(i, -attr.getX(i));
    attr.needsUpdate = true;
  }
  const idx = geo.getIndex();
  const total = idx ? idx.count : (geo.getAttribute('position')?.count ?? 0);
  const order: number[] = new Array(total);
  for (let i = 0; i + 2 < total; i += 3) {
    // 第 1、2 个顶点互换 = 反向绕向
    order[i] = idx ? idx.getX(i) : i;
    order[i + 1] = idx ? idx.getX(i + 2) : i + 2;
    order[i + 2] = idx ? idx.getX(i + 1) : i + 1;
  }
  out.setIndex(order);
  out.computeBoundingBox();
  out.computeBoundingSphere();
  return out;
}

/** 一批实例矩阵按手性拆开：`mirrored` 的已经右乘了 `G`，配合 `mirrorGeometryX` 使用 */
export interface Handedness {
  proper: Matrix4[];
  mirrored: Matrix4[];
}

export function splitByHandedness(matrices: readonly Matrix4[]): Handedness {
  const proper: Matrix4[] = [];
  const mirrored: Matrix4[] = [];
  const flip = new Matrix4().makeScale(-1, 1, 1);
  for (const m of matrices) {
    if (m.determinant() >= 0) proper.push(m);
    else mirrored.push(m.clone().multiply(flip));
  }
  return { proper, mirrored };
}
