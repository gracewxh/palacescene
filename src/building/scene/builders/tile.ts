/**
 * 瓦作（命令式构建）—— 对应 Stage.tsx 的 `TileLayer` / `TileBatch` / `AssetLoader` /
 * `CutTiles` / `CutRidge` / `LudingBoards` / `BentRidge`（阶段 2 批 6 替换）
 * ---------------------------------------------------------------------------
 * 数据链：`getGridData` → `buildTileMesh` → 瓦面三角网格 → `buildTileFaces` /
 * `buildTilePieces` → `tileMatrices` 铺瓦；`getRidgeData` → `buildRidgePieces` 摆脊。
 *
 * 渲染与 R3F 对照件逐项对齐：
 *   · 瓦件 / 脊件按资产 node 分组，经 `buildTileAssetLoader` 输出 `InstancedMesh`
 *     （name `${node}.batch`，手性拆批：负行列式实例配 `mirrorGeometryX` 几何）；
 *     只有 `Glaze*` / `RidgeBeast*` 材质吃瓦色 `tile_color` / `tile_alt_color`
 *     （colorIndex=0 用资产原色、不 clone；>0 clone 并设 DoubleSide）；
 *   · 翼角跨界瓦 `buildCutTiles`（`clipGeometryByPlane` 逐瓦切齐 + use_fill 补面，
 *     按「部件材质 + UV + 法线」合批，name `tile.cut`）；
 *   · 脊件接缝 `buildCutRidge`（`bisectGeometryStats` 逐件裁平、镜像几何烘 X、
 *     `fixWindingByNormals` 校正绕向，name `ridge.cut`）；
 *   · 盝顶盖板 `buildLudingBoards`（单位盒 + 世界矩阵，name `ridge.luding_board`）；
 *   · 卷棚罗锅脊 / 山尖补筒 `buildBentRidges`（真模型顶点沿曲线重映射，
 *     name `bent.round.*` / `bent.cap.*`，不投/不接收阴影与对照件一致）；
 *   · 瓦面 / 屋脊两棵子树各自按 `cuts.target` 包一层裁剪（`applyClipWrapToTree`），
 *     `ridgeExempt` 时屋脊不裁、`hideRidges` 时不出脊件。
 *
 * 资产未就绪（`scene` 为空）返回空 group（与 R3F 外层 Suspense fallback 同口径）；
 * 资产几何 / 材质来自 GLB 缓存，使用前标共享（`markAssetResources`）。
 */
import {
  BoxGeometry,
  DoubleSide,
  Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  type BufferGeometry,
  type Material,
  type Object3D,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import {
  ROOF_STYLE,
  SPEC_DEPS,
  buildTileFaces,
  buildTileMesh,
  buildTilePieces,
  getGridData,
  getPurlinPos,
  getRafterData,
  getRidgeData,
  getTileDim,
  hipBoundary,
  resolveDougong,
  splitPiecesByHip,
  tileWidthReal,
  xieshanClipCurve,
  type BData,
  type ClipRegion,
  type RidgeItem,
  type TileKind,
  type TileMesh,
} from '../../core/spec';
import { bisectGeometryStats, fixWindingByNormals } from '../bisect';
import {
  bentRidgeGeometryAsset,
  bentRidgeMaterial,
  buildBentRidgeGeometry,
  buildCapBentGeometry,
  capRidgeFronts,
  roundRidgeFronts,
} from '../bent-ridge';
import { BOARD_NODE, buildRidgePieces, cornerCurveFrom, type RidgePiece } from '../ridge-geo';
import { RAILING_RED } from './pingzuo';
import { markShared } from './dispose';
import { markAssetResources } from './solid';
import { applyClipWrapToTree } from './splice';
import { clipGeometryByPlane, hipCutPlane, type CutPlane } from '../tile-clip';
import {
  TILE_ASSET_URL,
  TILE_COLORS,
  TILE_NODE,
  mirrorGeometryX,
  mirrorSigns,
  splitByHandedness,
  tileAssetParts,
  tileMatrices,
  tileMatrix,
} from '../tile-geo';

/** 瓦作层依赖的 BData 字段（对应 Stage.tsx `TILE_DEPS`） */
export const TILE_DEPS: readonly (keyof BData)[] = [
  ...new Set<keyof BData>([
    ...SPEC_DEPS.getPurlinPos,
    ...SPEC_DEPS.getRafterData,
    ...SPEC_DEPS.getGridData,
    ...SPEC_DEPS.getRidgeData,
  ]),
];

/** 瓦作外观字段（瓦色 / 剪边色）：改色触发重建 */
export const TILE_APPEARANCE_DEPS: readonly (keyof BData)[] = SPEC_DEPS.tileAppearance;

/** 瓦作资产 URL（供 ImperativeNodes 预取 / useStageAsset） */
export { TILE_ASSET_URL };

/** 屋脊 / 跑兽节点名前缀（决定走瓦色还是剪边色） */
const RIDGE_NODE_RE = /^(ridge_|paoshou_)/;

/** 一片跨在戗脊线上的瓦：世界矩阵 + 该处的竖直切割平面 */
export interface CutTile {
  kind: TileKind;
  matrix: Matrix4;
  plane: CutPlane;
  /** 保留 `no·(p−co) ≤ 0` 一侧（前坡）还是 `≥ 0`（两山） */
  keepInside: boolean;
}

/** 瓦面 / 屋脊 / 切瓦 / 盖板四类批次（`computeTileBatches` 输出） */
export interface TileBatches {
  all: Record<string, Matrix4[]>;
  cut: CutTile[];
  boards: Matrix4[];
  cutRidge: RidgePiece[];
}

/** 瓦作纹理尺寸 / 网格的准备（与 `TileLayer` 的三个 useFieldMemo 同口径） */
export interface TileData {
  pts: ReturnType<typeof getPurlinPos>;
  raft: ReturnType<typeof getRafterData>;
  grids: ReturnType<typeof getGridData>;
  ridge: RidgeItem[];
}

export function tileDataOf(b: BData): TileData {
  const pts = getPurlinPos(b);
  const raft = getRafterData(b, pts);
  /** 有挑檐桁时檩位剖面去掉第 1 点（源码 `tile`/`ridge` 两条链同一口径） */
  const rafterPos = resolveDougong(b).extend > 1e-9 ? pts.slice(1) : pts;
  const dim = getTileDim(b);
  const grids = getGridData(b, raft, rafterPos, dim);
  const ridge = getRidgeData(b, rafterPos, pts, raft, dim);
  return { pts, raft, grids, ridge };
}

/**
 * 数据层网格 / 脊件 → 实例矩阵批次（逐行对应 Stage.tsx `TileLayer` 的 useMemo）。
 * 翼角跨界瓦 `cut` 与脊件接缝 `cutRidge` 单列；盝顶盖板 `boards` 单列。
 */
export function computeTileBatches(
  b: BData,
  grids: readonly TileGridItem[],
  ridge: readonly RidgeItem[],
): TileBatches | null {
  if (!grids.length) return null;
  const dim = getTileDim(b);
  const meshes = grids.map((g) => buildTileMesh(g));
  // `bData.tile_width_real` 源码只在 X 向写一次，两山复用同一个值
  const xi = grids.findIndex((g) => g.direction === 'X');
  const wReal = tileWidthReal(meshes[xi >= 0 ? xi : 0]);
  /**
   * 正脊脊筒的长度按「一个瓦垄宽」定。
   * 翼角族（庑殿/歇山/腰檐）的瓦面网格依赖 `bData.roof_qiao_point`；缺它时网格
   * 退化成一列（`wReal` ≈ 0.1 m），此时回退到 `bData.tile_width_real`。
   */
  const narrow = wReal < dim.tileLength * 0.6;
  const ridgeWidth = narrow && b.tile_width_real > 1e-6 ? b.tile_width_real : wReal;
  const all: Record<string, Matrix4[]> = {};
  /** 跨界瓦：需要逐瓦切齐，不能用实例批次渲染 */
  const cut: CutTile[] = [];
  /** 交汇处的脊件（垂脊/戗脊/围脊接头）：逐件切齐后单独合批渲染 */
  const cutRidge: RidgePiece[] = [];
  /** 程序化板件（盝顶盖板）：无资产，单独用盒子渲染 */
  const boards: Matrix4[] = [];
  const push = (node: string, m: Matrix4) => {
    if (node === BOARD_NODE) boards.push(m);
    else (all[node] ??= []).push(m);
  };
  // 戗脊线：前后坡瓦面与两山瓦面求交（源码 `__buildCornerRidgeCurve2`）
  let cornerCurve: [number, number, number][] | undefined;
  const cornerItem = ridge.find((r) => r.type === 'ridge_corner');
  if (cornerItem) {
    const yi = grids.findIndex((g) => g.direction === 'Y');
    if (yi >= 0) {
      cornerCurve = cornerCurveFrom(meshes[xi >= 0 ? xi : 0], meshes[yi], b.DK, dim.tileHeight);
    }
  }
  /**
   * 翼角处两片瓦面互裁（源码 `__mergeTileObj` 的 DIFFERENCE / INTERSECT）：
   * 界线取戗脊本身，歇山兜底取山花线。
   */
  let hipInner: ((absY: number) => number | null) | null = null;
  let hipOuter: ((absY: number) => number | null) | null = null;
  /** 逐瓦切齐用的界线：歇山吸附到山花线，与 `hipInner` 同口径 */
  let clipCurve: [number, number, number][] | undefined;
  const eaveRow = meshes[xi >= 0 ? xi : 0]?.verts[0] ?? [];
  let ax = 0;
  let ay = 0;
  for (const p of eaveRow) {
    ax = Math.max(ax, Math.abs(p[0]));
    ay = Math.max(ay, Math.abs(p[1]));
  }
  if (cornerCurve && cornerCurve.length >= 2) {
    if (cornerItem?.isXieshan) {
      const bs = ridge.find((r) => r.type === 'ridge_side');
      const gableX =
        bs && bs.type === 'ridge_side' && bs.curvePoints.length
          ? Math.min(...bs.curvePoints.map((p) => Math.abs(p[0])))
          : 0;
      clipCurve = xieshanClipCurve(cornerCurve, gableX);
      const bnd = hipBoundary(clipCurve);
      hipInner = bnd;
      hipOuter = bnd;
    } else {
      const bnd = hipBoundary(cornerCurve);
      hipInner = bnd;
      hipOuter = bnd;
    }
  } else if (cornerItem?.isXieshan) {
    const bs = ridge.find((r) => r.type === 'ridge_side');
    const pts = bs && bs.type === 'ridge_side' ? bs.curvePoints : [];
    if (pts.length) {
      const xg = Math.min(...pts.map((p) => Math.abs(p[0])));
      const yg = Math.max(...pts.map((p) => Math.abs(p[1])));
      hipInner = hipBoundary([
        [xg, 0, 0],
        [xg, yg, 0],
        [ax, ay, 0],
      ]);
      hipOuter = () => xg;
    }
  }
  grids.forEach((g, i) => {
    const mesh = meshes[i];
    const faces = buildTileFaces(mesh, g.flipNormal);
    const pieces = buildTilePieces(faces, mesh.cols, dim, wReal, g.flipNormal, g.isSimple);
    const isSideGrid = i === grids.findIndex((x) => x.direction === 'Y');
    const bound = isSideGrid ? hipOuter : hipInner;
    let kept = pieces;
    let cross: typeof pieces = [];
    if (bound) {
      const split = splitPiecesByHip(
        pieces,
        bound,
        isSideGrid ? 'outer' : 'inner',
        dim.tileLength * 0.5,
      );
      kept = split.keep;
      cross = split.cross;
    }
    const mats = tileMatrices(kept, g.mirrorAxis, dim.tileScale);
    for (const k of ['flat', 'circular', 'eave', 'drip'] as TileKind[]) {
      for (const m of mats[k]) push(TILE_NODE[k], m);
    }
    if (!cross.length || !cornerCurve) return;
    // 跨界瓦按镜像展开成世界矩阵，再按所在地求竖直切割平面（法向取该处戗脊切向）
    for (const sign of mirrorSigns(g.mirrorAxis)) {
      for (const pc of cross) {
        const m = tileMatrix(pc, sign, dim.tileScale);
        // 世界系水平两轴是 (x, z)（`up(x,y,z) = [x, z, y]`），高度在 y
        const plane = hipCutPlane(clipCurve ?? cornerCurve, m.elements[12], m.elements[14]);
        if (!plane) continue;
        cut.push({ kind: pc.kind, matrix: m, plane, keepInside: !isSideGrid });
      }
    }
  });
  /**
   * 前后檐垂脊上是否摆跑兽：源码 `paoshou_count > 0` 且屋顶不是歇山系
   * （歇山的垂脊止于山花下沿，兽前段属于戗脊）。
   */
  const paoshouFront =
    b.roof_style !== ROOF_STYLE.XIESHAN && b.roof_style !== ROOF_STYLE.XIESHAN_JUANPENG;
  /**
   * 盝顶/腰檐戗脊的截断面（源码 `__buildCornerRidge`）：
   * `pcut.x = 末椽位.x + 4DK − tile_width_real/2`；数据层 `ridgeCross.x = 末椽位.x + pillar_diameter/2`。
   */
  const surroundItem = ridge.find((r) => r.type === 'ridge_surround') as
    { type: 'ridge_surround'; ridgeCross: [number, number, number] } | undefined;
  const twReal = b.tile_width_real > 1e-6 ? b.tile_width_real : ridgeWidth;
  const ludingPcutX =
    surroundItem?.type === 'ridge_surround'
      ? surroundItem.ridgeCross[0] - b.pillar_diameter / 2 + 4 * b.DK - twReal / 2
      : undefined;
  for (const pc of buildRidgePieces(ridge as RidgeItem[], dim, ridgeWidth, cornerCurve, {
    paoshouFront,
    ludingPcutX,
  })) {
    // 交汇处的几件带切割面：不能进 InstancedMesh（每件切口不同），单独合批
    if (pc.clips?.length) cutRidge.push(pc);
    else push(pc.node, pc.matrix);
  }
  return { all, cut, boards, cutRidge };
}

type TileGridItem = ReturnType<typeof getGridData>[number];

/* ---------------------------------------------------------------------------
 * 资产批（AssetLoader / TileBatch）
 * ------------------------------------------------------------------------- */

/** 一类瓦 / 脊件的实例批（`InstancedMesh`，同几何 + 每实例一个矩阵） */
export function buildTileBatch(
  name: string,
  geometry: BufferGeometry,
  material: Material,
  matrices: readonly Matrix4[],
): InstancedMesh | null {
  if (!matrices.length) return null;
  const m = new InstancedMesh(geometry, material, matrices.length);
  m.name = name;
  for (let i = 0; i < matrices.length; i++) m.setMatrixAt(i, matrices[i]);
  m.instanceMatrix.needsUpdate = true;
  m.castShadow = true;
  m.receiveShadow = true;
  // 包围球覆盖本栋屋面（含镜像实例）：恢复剔除让屏幕外的整栋不提交
  m.frustumCulled = true;
  m.computeBoundingSphere();
  return m;
}

/** 材质是否为吃瓦色的琉璃釉面 / 脊兽（EndTile 龙纹保持贴图本色） */
function isGlazeMaterial(material: Material): boolean {
  return (
    material.name?.startsWith('Glaze') === true || material.name?.startsWith('RidgeBeast') === true
  );
}

/**
 * 单个资产 node 的实例批（对应 Stage.tsx `AssetLoader`）。
 * 返回直接可挂到父节点的 `InstancedMesh[]`（Fragment 语义）；空矩阵 / 无资产返回 []。
 * 资产几何 / 材质标共享；镜像几何与改色材质为本次自建，随对象树释放。
 */
export function buildTileAssetLoader(
  scene: Object3D | null | undefined,
  node: string,
  matrices: readonly Matrix4[],
  colorIndex: number,
): InstancedMesh[] {
  if (!scene || matrices.length === 0) return [];
  markAssetResources(scene);
  const parts = tileAssetParts(scene, node);
  if (!parts.length) return [];
  const split = splitByHandedness(matrices);
  const out: InstancedMesh[] = [];
  for (const part of parts) {
    const glaze = isGlazeMaterial(part.material);
    let material: Material = part.material;
    if (colorIndex > 0 && glaze) {
      const cloned = part.material.clone() as Material & {
        color?: { set: (c: string) => void };
      };
      cloned.color?.set(TILE_COLORS[colorIndex] ?? TILE_COLORS[0]);
      cloned.side = DoubleSide;
      material = cloned;
    }
    const mirroredGeo = split.mirrored.length ? mirrorGeometryX(part.geometry) : null;
    if (split.proper.length > 0) {
      const batch = buildTileBatch(`${node}.batch`, part.geometry, material, split.proper);
      if (batch) out.push(batch);
    }
    if (mirroredGeo && split.mirrored.length > 0) {
      const batch = buildTileBatch(`${node}.batch`, mirroredGeo, material, split.mirrored);
      if (batch) out.push(batch);
    }
  }
  return out;
}

/**
 * 翼角跨界瓦（对应 Stage.tsx `CutTiles`）：逐瓦按竖直面切齐（use_fill 补端面），
 * 按「资产部件材质 + UV + 法线」合批成少数 mesh（name `tile.cut`）。
 */
export function buildCutTiles(
  scene: Object3D | null | undefined,
  tiles: readonly CutTile[],
  colorIndex: number,
): Mesh[] {
  if (!scene || tiles.length === 0) return [];
  markAssetResources(scene);
  const buckets = new Map<string, { parts: BufferGeometry[]; material: Material }>();
  for (const t of tiles) {
    for (const part of tileAssetParts(scene, TILE_NODE[t.kind])) {
      const g = clipGeometryByPlane(part.geometry, t.matrix, t.plane, t.keepInside);
      if (!g) continue;
      const key = `${part.material.uuid}|${g.getAttribute('uv') ? 'uv' : 'nouv'}|${g.getAttribute('normal') ? 'n' : 'nn'}`;
      let bucket = buckets.get(key);
      if (!bucket) {
        bucket = { parts: [], material: part.material };
        buckets.set(key, bucket);
      }
      bucket.parts.push(g);
    }
  }
  const out: Mesh[] = [];
  for (const bucket of buckets.values()) {
    const geometry =
      bucket.parts.length === 1 ? bucket.parts[0] : mergeGeometries(bucket.parts, false);
    if (!geometry) continue;
    const base = bucket.material;
    const material = base.clone() as Material & { color?: { set: (c: string) => void } };
    if (isGlazeMaterial(base) && colorIndex > 0) {
      material.color?.set(TILE_COLORS[colorIndex] ?? TILE_COLORS[0]);
    }
    // 切开处是薄壳的开放边，双面渲染免得从断面看穿
    material.side = DoubleSide;
    const mesh = new Mesh(geometry, material);
    mesh.name = 'tile.cut';
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    out.push(mesh);
  }
  return out;
}

/**
 * 交汇处脊件（对应 Stage.tsx `CutRidge`）：按数据层竖直面逐件裁平，`use_fill=True`
 * 补断面；负行列式实例先镜像几何、矩阵右乘 diag(−1,1,1)；切开后绕向校正
 * （`fixWindingByNormals`），name `ridge.cut`。
 */
export function buildCutRidge(
  scene: Object3D | null | undefined,
  pieces: readonly RidgePiece[],
  colorIndex: number,
): Mesh[] {
  if (!scene || pieces.length === 0) return [];
  markAssetResources(scene);
  const buckets = new Map<string, { parts: BufferGeometry[]; material: Material }>();
  const ident = new Matrix4();
  for (const pc of pieces) {
    if (pc.node === BOARD_NODE) continue;
    for (const part of tileAssetParts(scene, pc.node)) {
      let src = part.geometry;
      let mat = pc.matrix;
      if (mat.determinant() < 0) {
        src = mirrorGeometryX(src);
        mat = mat.clone().multiply(new Matrix4().makeScale(-1, 1, 1));
      }
      let g: BufferGeometry | null = null;
      for (const c of pc.clips ?? []) {
        // 数据层 Z-up → three Y-up：`up(x,y,z) = [x, z, y]`（反射保号，半空间不变）
        const r = bisectGeometryStats(
          g ?? src,
          g ? ident : mat,
          { co: [c.co[0], c.co[2], c.co[1]], no: [c.no[0], c.no[2], c.no[1]] },
          c.keepPositive,
          { fill: true },
        );
        if (!r.geometry) {
          g = null;
          break;
        }
        g = r.geometry;
      }
      if (!g) continue;
      const key = `${part.material.uuid}|${g.getAttribute('uv') ? 'uv' : 'nouv'}`;
      let bucket = buckets.get(key);
      if (!bucket) {
        bucket = { parts: [], material: part.material };
        buckets.set(key, bucket);
      }
      bucket.parts.push(g);
    }
  }
  const out: Mesh[] = [];
  for (const bucket of buckets.values()) {
    const geometry =
      bucket.parts.length === 1 ? bucket.parts[0] : mergeGeometries(bucket.parts, false);
    if (!geometry) continue;
    // 切出来的面里绕向与法线反向的那一撮：以法线为准翻回来
    fixWindingByNormals(geometry);
    const base = bucket.material;
    const material = base.clone() as Material & { color?: { set: (c: string) => void } };
    if (isGlazeMaterial(base) && colorIndex > 0) {
      material.color?.set(TILE_COLORS[colorIndex] ?? TILE_COLORS[0]);
    }
    // 切开的端面朝切割面法向，双面渲染免得从侧面看穿
    material.side = DoubleSide;
    const mesh = new Mesh(geometry, material);
    mesh.name = 'ridge.cut';
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    out.push(mesh);
  }
  return out;
}

/** 盝顶盖板（对应 Stage.tsx `LudingBoards`）：单位盒 + 世界矩阵 */
const LUDING_BOX = markShared(new BoxGeometry(1, 1, 1));

export function buildLudingBoards(matrices: readonly Matrix4[]): Mesh[] {
  const out: Mesh[] = [];
  for (const m of matrices) {
    const mesh = new Mesh(
      LUDING_BOX,
      new MeshStandardMaterial({ color: RAILING_RED, roughness: 0.82 }),
    );
    mesh.name = 'ridge.luding_board';
    mesh.matrixAutoUpdate = false;
    mesh.matrix.copy(m);
    mesh.matrixWorldNeedsUpdate = true;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    out.push(mesh);
  }
  return out;
}

/** 卷棚罗锅脊 / 山尖补筒（对应 Stage.tsx `BentRidge`）：真模型顶点沿曲线重映射 */
export function buildBentRidges(
  scene: Object3D | null | undefined,
  fronts: readonly Parameters<typeof buildBentRidgeGeometry>[0][],
  dim: ReturnType<typeof getTileDim>,
  colorIndex: number,
  build: typeof buildBentRidgeGeometry,
  name: string,
): Mesh[] {
  if (!scene || fronts.length === 0) return [];
  markAssetResources(scene);
  const asset = bentRidgeGeometryAsset(scene);
  if (!asset) return [];
  const geos = fronts
    .map((it) => build(it, asset, dim))
    .filter((g): g is BufferGeometry => g !== null);
  if (!geos.length) return [];
  const base = bentRidgeMaterial(scene);
  if (!base) return [];
  let material: Material = base;
  if (colorIndex > 0 && isGlazeMaterial(base)) {
    const m = base.clone() as Material & { color?: { set: (c: string) => void } };
    m.color?.set(TILE_COLORS[colorIndex] ?? TILE_COLORS[0]);
    m.side = DoubleSide;
    material = m;
  }
  return geos.map((g, i) => {
    const mesh = new Mesh(g, material);
    mesh.name = `${name}.${i}`;
    // 对照件 `<mesh geometry material />` 未写 castShadow / receiveShadow（默认 false）
    return mesh;
  });
}

/* ---------------------------------------------------------------------------
 * 瓦作层构建
 * ------------------------------------------------------------------------- */

export interface TileLayerBuildInput {
  b: BData;
  /** 瓦作资产 GLB 根（`TILE_ASSET_URL`）；为空（未加载 / 失败）返回空 group */
  scene: Object3D | null | undefined;
  /** 本实例屋面层裁剪（`scope: 'roof'` 或 `'tile'`）；空 / 缺省 = 不裁 */
  cuts?: readonly ClipRegion[];
  /** 瓦面照裁、屋脊不裁（`ClipRegion.keepRidge`，平行式抱厦接缝用） */
  ridgeExempt?: boolean;
  /** 只出瓦面、不渲染屋脊 */
  hideRidges?: boolean;
}

/**
 * 瓦作层根（对应 Stage.tsx `<TileLayer>`）。
 * 子节点顺序与对照件一致：瓦面子树（瓦件批 + 切瓦）→ 屋脊子树（脊件批 + 切脊 +
 * 卷棚罗锅脊 + 山尖补筒 + 盝顶盖板）。有裁剪时各自包一层裁剪 + 静态合批。
 */
export function buildTileLayer({
  b,
  scene,
  cuts,
  ridgeExempt = false,
  hideRidges = false,
}: TileLayerBuildInput): Group {
  const root = new Group();
  root.name = 'tile';
  if (!scene) return root;

  const { grids, ridge } = tileDataOf(b);
  const batches = computeTileBatches(b, grids, ridge);
  if (!batches) return root;

  const idx = Math.min(Math.max(b.tile_color | 0, 0), TILE_COLORS.length - 1);
  // 剪边色：脊件 / 跑兽 / 螭吻 / 滴水勾头吃 `tile_alt_color`；板瓦筒瓦吃 `tile_color`
  const alt = Math.min(Math.max(b.tile_alt_color | 0, 0), TILE_COLORS.length - 1);
  const fronts = ridge.filter((r) => r.type === 'ridge_front') as Parameters<
    typeof roundRidgeFronts
  >[0];
  const roundFronts = roundRidgeFronts(fronts);
  const dim = getTileDim(b);
  const capFronts = capRidgeFronts(fronts, dim.tileScale);
  const tileNodes = Object.entries(batches.all).filter(([node]) => !RIDGE_NODE_RE.test(node));
  const ridgeNodes = Object.entries(batches.all).filter(([node]) => RIDGE_NODE_RE.test(node));

  /** 瓦面瓦件（板瓦 / 筒瓦 / 瓦当 / 滴水 + 戗脊跨界瓦）；檐口瓦单独分流以挂 `target:'eave'` 裁剪 */
  const eaveNodes = new Set([TILE_NODE.eave, TILE_NODE.drip]);
  const tileChildren: Object3D[] = [];
  const eaveChildren: Object3D[] = [];
  for (const [node, mats] of tileNodes) {
    const loaded = buildTileAssetLoader(scene, node, mats, idx);
    if (eaveNodes.has(node)) eaveChildren.push(...loaded);
    else tileChildren.push(...loaded);
  }
  if (batches.cut.length > 0) tileChildren.push(...buildCutTiles(scene, batches.cut, idx));

  /** 屋脊（正脊 / 垂脊 / 排山 / 戗脊 / 博脊 / 围脊 / 脊兽 + 盝顶盖板） */
  const ridgeChildren: Object3D[] = [];
  for (const [node, mats] of ridgeNodes) {
    ridgeChildren.push(...buildTileAssetLoader(scene, node, mats, alt));
  }
  if (batches.cutRidge.length > 0)
    ridgeChildren.push(...buildCutRidge(scene, batches.cutRidge, alt));
  if (roundFronts.length > 0) {
    ridgeChildren.push(
      ...buildBentRidges(scene, roundFronts, dim, alt, buildBentRidgeGeometry, 'bent.round'),
    );
  }
  if (capFronts.length > 0) {
    ridgeChildren.push(
      ...buildBentRidges(scene, capFronts, dim, alt, buildCapBentGeometry, 'bent.cap'),
    );
  }
  if (batches.boards.length > 0) ridgeChildren.push(...buildLudingBoards(batches.boards));

  /**
   * `target` 分流：瓦面/木构裁选用非 `ridge` / `eave` 区域，屋脊裁选用非 `tile` / `eave` 区域，
   * 檐口瓦（瓦当 / 滴水）额外叠加 `target:'eave'` 区域。
   */
  const allCuts = cuts ?? [];
  const tileRegions = allCuts.filter((c) => c.target !== 'ridge' && c.target !== 'eave');
  const ridgeRegions = allCuts.filter((c) => c.target !== 'tile' && c.target !== 'eave');
  const eaveRegions = allCuts.filter((c) => c.target === 'eave');

  if (tileRegions.length > 0) {
    const g = new Group();
    for (const o of tileChildren) g.add(o);
    applyClipWrapToTree(g, tileRegions);
    root.add(g);
  } else {
    for (const o of tileChildren) root.add(o);
  }

  // 檐口瓦同样必须先吃瓦面交线裁剪（`tileRegions`），再叠加 `target:'eave'` 区域；
  // 没有 eave 区域时也不能漏掉 tileRegions，否则大歇山自身瓦当/滴水会全部露出。
  const eaveCuts = [...tileRegions, ...eaveRegions];
  if (eaveCuts.length > 0) {
    const g = new Group();
    for (const o of eaveChildren) g.add(o);
    applyClipWrapToTree(g, eaveCuts);
    root.add(g);
  } else {
    for (const o of eaveChildren) root.add(o);
  }

  if (!hideRidges) {
    if (ridgeExempt || ridgeRegions.length === 0) {
      for (const o of ridgeChildren) root.add(o);
    } else {
      const g = new Group();
      for (const o of ridgeChildren) g.add(o);
      applyClipWrapToTree(g, ridgeRegions);
      root.add(g);
    }
  }
  return root;
}

/** 供测试 / 调试：类型别名（`TileMesh` 与数据层一致） */
export type { TileMesh };
