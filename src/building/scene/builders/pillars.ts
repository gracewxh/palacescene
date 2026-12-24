/**
 * 柱网（命令式构建）—— 对应 Stage.tsx 的 `PillarGrid` / `PillarBases` /
 * `PillarBodies` / `HangingPillars` / `ProceduralBases` / `ProceduralBodies` /
 * `ColumnStone`（阶段 2 批 2 替换）
 * ---------------------------------------------------------------------------
 * spec：`getPillarData(b, netX, netY)` 输出柱件列表（真柱 / 柱顶石 / 垂花柱 /
 * 预留柱，diff:pillar 59/59）；`getFloorGrid(b)` 给柱网轴线。
 *
 * 资产（`public/building/models/*.glb`，由 `scene/assets.ts` 异步加载）：
 *   · 柱础 `pillarbase.glb`   —— 底面中心对齐柱脚，等比缩放 `pd / 0.6179`；
 *   · 柱身 `pillar.glb`       —— 底面中心对齐柱脚，整体拉伸成 (柱径, 柱径, 柱高)；
 *   · 垂花柱 `hanging-pillar.glb` —— 顶部原点悬垂，按 `headDrop` 下移 root 段。
 * 资产未就绪时按 R3F 对照件口径回退到程序化占位（圆柱 / 方盒），不闪空档。
 *
 * 与 R3F 对照件逐项对齐：
 *   · 模板准备（clone → 底面中心对齐 → castShadow/receiveShadow + FrontSide）；
 *   · 柱顶石共享单位盒 + 共享材质、柱础缩放、柱身拉伸轴序、垂花柱 headZ 顶点下移；
 *   · 预留柱半透明方盒、点选高亮双环（`mark.<id>`）、柱网轴线 Line2（颜色 #7c8b96 / 线宽 1
 *     / resolution = 画布 CSS 尺寸）；
 *   · 资产几何 / 材质标记为共享资源（`markShared`），`disposeBuiltObject` 不释放模板缓存。
 */
import {
  Box3,
  BoxGeometry,
  CylinderGeometry,
  DoubleSide,
  Group,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  RingGeometry,
  Vector3,
  type BufferAttribute,
  type Object3D,
} from 'three';
import { Line2, LineGeometry, LineMaterial } from 'three-stdlib';
import { assetUrl } from '../../assetUrl';
import { getFloorGrid, getPillarData, type BData } from '../../core/spec';
import { prepareStageAsset } from '../assets';
import { up } from '../geom';
import { markShared } from './dispose';

/* ---------------------------------------------------------------------------
 * 资产地址与实测尺寸（与 Stage.tsx 对照分支共用，避免两处常量漂移）
 * ------------------------------------------------------------------------- */

/** 柱础资产（acaAssets.blend → PlainColumnBase，1.037×1.037×0.3） */
export const PILLARBASE_URL = assetUrl('/models/pillarbase.glb');
/** 柱身资产（acaAssets.blend → Pillar.Paint，0.618 × 0.618 × 5.0） */
export const PILLAR_URL = assetUrl('/models/pillar.glb');
/** 垂花柱资产（acaAssets.blend → Hanging-Pillar，顶部原点，几何在 −z 侧） */
export const HANGING_PILLAR_URL = assetUrl('/models/hanging-pillar.glb');

/**
 * 资产空间里的柱径（`aData.pillar_source.dimensions.x` = 0.6179）。
 * buildFloor.py:434-436：`scale = pd / pillar_source.dimensions.x`。
 */
export const ASSET_PILLAR_D = 0.6179;
/** `Hanging-Pillar` 原尺寸（顶部原点，几何在 −z 侧） */
export const HP_SRC = { x: 0.5996, z: 1.6509 };

export const COLUMN_STONE_COLOR = '#b8b2a4';
export const BASE_DRUM_COLOR = '#a29a88';
export const BODY_FALLBACK_COLOR = '#8f2f22';
export const RESERVE_COLOR = '#7c8b96';
export const PILLAR_AXIS_COLOR = '#7c8b96';
export const MARK_COLOR = '#ffcc33';

/* ---------------------------------------------------------------------------
 * 共享资源（多根柱 / 多次构建复用，disposeBuiltObject 跳过）
 * ------------------------------------------------------------------------- */

/** 柱顶石共享单位盒（与 R3F 对照件同口径：几何 / 材质共用，可被 StaticBatcher 合并） */
const UNIT_BOX = markShared(new BoxGeometry(1, 1, 1));
/** 柱顶石共享材质：同色同参数，避免每根柱一个材质实例 */
const COLUMN_STONE_MAT = markShared(
  new MeshStandardMaterial({ color: COLUMN_STONE_COLOR, roughness: 0.95 }),
);

/* ---------------------------------------------------------------------------
 * 数据结构（与 Stage.tsx 同名接口一致）
 * ------------------------------------------------------------------------- */

/** 柱顶石 + 柱础项 */
export interface BaseItem {
  /** 柱脚（台明面上的柱底）位置 */
  x: number;
  y: number;
  pillarZ: number;
  /** 柱顶石中心（柱脚 − 0.13） */
  stoneZ: number;
  /** 柱顶石 dimensions（2PD 见方、高 0.3） */
  dim: [number, number, number];
  /** 柱径，决定柱础等比缩放 */
  pd: number;
}

/** 柱身项 */
export interface BodyItem {
  /** 柱位 ID `x/y`（与 pillarID、踏跺 step_list 同一套编号） */
  id: string;
  x: number;
  y: number;
  /** 柱底（台明面）标高 */
  z: number;
  /** 数据层 dimensions：(柱径, 柱径, 柱高) */
  dim: [number, number, number];
}

/** 垂花柱项 */
export interface HangingItem {
  key: string;
  x: number;
  y: number;
  /** 柱顶标高（数据层 location.z，与檐柱柱顶等高） */
  top: number;
  /** 柱径（缩放基准） */
  pd: number;
  /** 源码 GN 的 Z 输入：root 段相对柱顶的下垂量（世界米） */
  headDrop: number;
}

/** 由 `getPillarData` 结果拆出的四类柱件（纯函数，供构建与测试复用） */
export interface PillarParts {
  bases: BaseItem[];
  bodies: BodyItem[];
  hangers: HangingItem[];
  reserves: { location: [number, number, number]; dimensions: [number, number, number] }[];
}

/**
 * 源码 `buildFloor.py:1215-1231` 的 `headZ`：只下移 root 段（柱身下半），
 * top/neck 段不动，所以柱顶仍在 pillarHeight，柱长 = 资产长×scale + headZ。
 * headZ = −PILLAR_HEAD_DEFAULT·scale + EFANG_LARGE_H·dk
 *         + (use_smallfang ? (EFANG_SMALL_H+BOARD_YOUE_H)·dk : 0)
 *         + quetiH(=6DK)。
 */
export function hangingHeadDrop(b: BData, pd: number): number {
  const scale = pd / HP_SRC.x;
  const dk = b.DK;
  const small = b.use_smallfang ? 6 * dk : 0;
  return -1 * scale + 6 * dk + small + 6 * dk;
}

/**
 * 把 `getPillarData` 的扁平滑表拆成 bases / bodies / hangers / reserves：
 *   · 柱顶石（zhuding）位置 = 父柱底 + 局部偏移，父柱按 `parentPillarID` 查；
 *   · 柱身（pillar）只取 dim.z > 0 的真柱（垂花柱 dim.z=0 由垂花柱资产处理）；
 *   · 垂花柱（chuihua）以 location.z 作柱顶标高、dimensions[0] 作缩放基准。
 */
export function pillarPartsFromData(
  b: BData,
  pillars: readonly {
    type: string;
    location: [number, number, number];
    dimensions: [number, number, number];
    pillarID?: string;
    parentPillarID?: string;
  }[],
): PillarParts {
  const pillarBase = new Map<string, [number, number, number]>();
  for (const it of pillars) {
    if (it.type === 'pillar' && it.pillarID) pillarBase.set(it.pillarID, it.location);
  }

  const bases: BaseItem[] = [];
  const bodies: BodyItem[] = [];
  const hangers: HangingItem[] = [];
  const reserves: PillarParts['reserves'] = [];

  for (const it of pillars) {
    if (it.type === 'zhuding') {
      const p = it.parentPillarID ? pillarBase.get(it.parentPillarID) : undefined;
      const pz = p?.[2] ?? 0;
      bases.push({
        x: (p?.[0] ?? 0) + it.location[0],
        y: (p?.[1] ?? 0) + it.location[1],
        pillarZ: pz,
        stoneZ: pz + it.location[2],
        dim: it.dimensions,
        pd: b.pillar_diameter,
      });
    } else if (it.type === 'pillar') {
      const D = it.dimensions;
      if (!(D[2] > 0)) continue;
      bodies.push({
        id: it.pillarID ?? '',
        x: it.location[0],
        y: it.location[1],
        z: it.location[2],
        dim: D,
      });
    } else if (it.type === 'chuihua') {
      hangers.push({
        key: `hp${hangers.length}`,
        x: it.location[0],
        y: it.location[1],
        top: it.location[2],
        pd: it.dimensions[0],
        headDrop: hangingHeadDrop(b, it.dimensions[0]),
      });
    } else if (it.type === 'pillar_reserve') {
      reserves.push({ location: it.location, dimensions: it.dimensions });
    }
  }
  return { bases, bodies, hangers, reserves };
}

/* ---------------------------------------------------------------------------
 * 模板缓存（按已加载 scene 弱引用缓存；clone 出的几何 / 材质标记共享）
 * ------------------------------------------------------------------------- */

const baseTemplates = new WeakMap<Object3D, Object3D>();
const bodyTemplates = new WeakMap<Object3D, { obj: Object3D; size: Vector3 }>();
const hangingTemplates = new WeakMap<Object3D, Map<string, { obj: Object3D; owned: boolean }>>();

/** 把模板里的几何 / 材质标记为共享（clone 出来的对象树共用这些资源，释放时跳过） */
function markAssetShared(obj: Object3D): void {
  obj.traverse((o) => {
    const mesh = o as Mesh;
    if (mesh.isMesh !== true) return;
    if (mesh.geometry) markShared(mesh.geometry);
    const raw: unknown = mesh.material;
    const mats: unknown[] = Array.isArray(raw) ? raw : raw ? [raw] : [];
    for (const mat of mats) {
      if (mat) markShared(mat as { userData?: Record<string, unknown> });
    }
  });
}

/** 柱础模板：底面中心对齐原点（导出保留了源文件世界位置 x≈−13） */
function baseTemplate(scene: Object3D): Object3D {
  const hit = baseTemplates.get(scene);
  if (hit !== undefined) return hit;
  const obj = scene.clone(true);
  const box = new Box3().setFromObject(obj);
  const c = box.getCenter(new Vector3());
  obj.position.set(-c.x, -box.min.y, -c.z);
  prepareStageAsset(obj);
  markAssetShared(obj);
  baseTemplates.set(scene, obj);
  return obj;
}

/** 柱身模板：底面中心对齐原点 + 实测包围盒尺寸（用于拉伸缩放） */
function bodyTemplate(scene: Object3D): { obj: Object3D; size: Vector3 } {
  const hit = bodyTemplates.get(scene);
  if (hit !== undefined) return hit;
  const obj = scene.clone(true);
  const box = new Box3().setFromObject(obj);
  const c = box.getCenter(new Vector3());
  const size = box.getSize(new Vector3());
  obj.position.set(-c.x, -box.min.y, -c.z);
  prepareStageAsset(obj);
  markAssetShared(obj);
  const tpl = { obj, size };
  bodyTemplates.set(scene, tpl);
  return tpl;
}

/** 释放垂花柱模板自建的几何（仅 `owned` = 顶点被改写过时） */
function disposeOwnedGeometries(obj: Object3D): void {
  obj.traverse((o) => {
    const mesh = o as Mesh;
    if (mesh.isMesh === true && mesh.geometry) mesh.geometry.dispose();
  });
}

/**
 * 垂花柱模板（按 `rootDropLocal` 缓存，最多 8 个变体）：
 * headZ 是缩放后的世界米数，换算回 GLB 局部单位后下移 root 段顶点
 * （顶点组 root 的局部 y ∈ [−1.651, −1.000]，top/neck 保持原柱顶）。
 */
function hangingTemplate(scene: Object3D, rootDropLocal: number): Object3D {
  let map = hangingTemplates.get(scene);
  if (map === undefined) {
    map = new Map();
    hangingTemplates.set(scene, map);
  }
  const key = rootDropLocal.toFixed(6);
  const hit = map.get(key);
  if (hit !== undefined) return hit.obj;

  const obj = scene.clone(true);
  prepareStageAsset(obj);
  const owned = rootDropLocal > 0;
  if (owned) {
    obj.traverse((o) => {
      const mesh = o as Mesh;
      if (mesh.isMesh !== true) return;
      const geom = mesh.geometry.clone();
      mesh.geometry = geom;
      const pos = geom.getAttribute('position') as BufferAttribute;
      for (let i = 0; i < pos.count; i += 1) {
        const y = pos.getY(i);
        if (y < -1.0) pos.setY(i, y - rootDropLocal);
      }
      pos.needsUpdate = true;
      geom.computeBoundingBox();
      geom.computeBoundingSphere();
    });
  }
  markAssetShared(obj);

  if (map.size >= 8) {
    const oldestKey = map.keys().next().value as string | undefined;
    if (oldestKey !== undefined) {
      const oldest = map.get(oldestKey);
      if (oldest?.owned) disposeOwnedGeometries(oldest.obj);
      map.delete(oldestKey);
    }
  }
  map.set(key, { obj, owned });
  return obj;
}

/* ---------------------------------------------------------------------------
 * 柱础 / 柱顶石
 * ------------------------------------------------------------------------- */

/** 柱顶石（立方体，数据输出）：共享单位盒 + 共享材质，receiveShadow */
function columnStone(dim: [number, number, number], x: number, y: number, stoneZ: number): Mesh {
  const mesh = new Mesh(UNIT_BOX, COLUMN_STONE_MAT);
  mesh.position.set(...up(x, y, stoneZ));
  mesh.scale.set(dim[0], dim[2], dim[1]);
  mesh.receiveShadow = true;
  return mesh;
}

/** 柱顶石 + 柱础（资产版）：每个柱位一个包装 group */
export function buildPillarBases({
  items,
  scene,
}: {
  items: readonly BaseItem[];
  scene: Object3D;
}): Group {
  const tpl = baseTemplate(scene);
  const root = new Group();
  root.name = 'pillar.bases';
  for (const it of items) {
    const wrap = new Group();
    // 柱顶石：等方石，大部分埋在台明里，顶面露出 0.02
    wrap.add(columnStone(it.dim, it.x, it.y, it.stoneZ));
    // 柱础（带鼓镜）：底面贴柱脚，等比缩放 pd / 资产柱径
    const k = it.pd / ASSET_PILLAR_D;
    const baseWrap = new Group();
    baseWrap.position.set(...up(it.x, it.y, it.pillarZ));
    baseWrap.scale.set(k, k, k);
    baseWrap.add(tpl.clone(true));
    wrap.add(baseWrap);
    root.add(wrap);
  }
  return root;
}

/** 资产加载前的程序化占位（同一位置、同一尺寸，避免闪烁空档） */
export function buildProceduralBases(items: readonly BaseItem[]): Group {
  const root = new Group();
  root.name = 'pillar.bases.procedural';
  for (const it of items) {
    const wrap = new Group();
    wrap.add(columnStone(it.dim, it.x, it.y, it.stoneZ));
    const drumR = it.pd * 0.6;
    const drumH = it.pd * 0.25;
    const drum = new Mesh(
      new CylinderGeometry(drumR, drumR, drumH, 24),
      new MeshStandardMaterial({ color: BASE_DRUM_COLOR, roughness: 0.9 }),
    );
    drum.position.set(...up(it.x, it.y, it.pillarZ + drumH / 2));
    drum.castShadow = true;
    drum.receiveShadow = true;
    wrap.add(drum);
    root.add(wrap);
  }
  return root;
}

/* ---------------------------------------------------------------------------
 * 柱身
 * ------------------------------------------------------------------------- */

/**
 * 柱身（资产版）：每根柱一个 `group name="pillar.<id>"`，外层按
 * `dimensions / 资产实测尺寸` 非等比拉伸（彩画带随柱高等比伸缩）。
 */
export function buildPillarBodies({
  items,
  scene,
  onPick,
}: {
  items: readonly BodyItem[];
  scene: Object3D;
  onPick?: (id: string) => void;
}): Group {
  const tpl = bodyTemplate(scene);
  const root = new Group();
  root.name = 'pillar.bodies';
  for (const it of items) {
    const g = new Group();
    g.name = `pillar.${it.id}`;
    // 带点选的柱身不参与自动合批（隐藏原件会丢失交互）
    if (onPick) g.userData = { acaPick: true };
    g.position.set(...up(it.x, it.y, it.z));
    g.scale.set(it.dim[0] / tpl.size.x, it.dim[2] / tpl.size.y, it.dim[1] / tpl.size.z);
    g.add(tpl.obj.clone(true));
    root.add(g);
  }
  return root;
}

/** 资产加载前的程序化占位（同一位置、同一尺寸，避免闪烁空档） */
export function buildProceduralBodies(items: readonly BodyItem[]): Group {
  const root = new Group();
  root.name = 'pillar.bodies.procedural';
  for (const it of items) {
    const mesh = new Mesh(
      new CylinderGeometry(it.dim[0] / 2, it.dim[0] / 2, it.dim[2], 16),
      new MeshStandardMaterial({ color: BODY_FALLBACK_COLOR, roughness: 0.85 }),
    );
    mesh.position.set(...up(it.x, it.y, it.z + it.dim[2] / 2));
    mesh.castShadow = true;
    root.add(mesh);
  }
  return root;
}

/* ---------------------------------------------------------------------------
 * 垂花柱
 * ------------------------------------------------------------------------- */

/**
 * 垂花柱（资产版）：顶部原点悬垂，各柱按 `pd / HP_SRC.x` 等比缩放；
 * 所有柱共用同一 `rootDropLocal`（取第一根的 headDrop，与 R3F 对照件一致）。
 */
export function buildHangingPillars({
  items,
  scene,
}: {
  items: readonly HangingItem[];
  scene: Object3D;
}): Group {
  const root = new Group();
  root.name = 'pillar.hanging';
  const first = items[0];
  if (first === undefined) return root;

  const k0 = first.pd / HP_SRC.x;
  const rootDropLocal = Math.max(0, first.headDrop) / k0;
  const tpl = hangingTemplate(scene, rootDropLocal);

  for (const it of items) {
    const clone = tpl.clone(true);
    const k = it.pd / HP_SRC.x;
    clone.position.set(...up(it.x, it.y, it.top));
    clone.scale.set(k, k, k);
    root.add(clone);
  }
  return root;
}

/* ---------------------------------------------------------------------------
 * 柱网总装
 * ------------------------------------------------------------------------- */

export interface PillarGridAssets {
  /** 柱础资产 scene（null = 未加载 / 加载失败 → 程序化占位） */
  base: Object3D | null;
  /** 柱身资产 scene */
  body: Object3D | null;
  /** 垂花柱资产 scene */
  hanging: Object3D | null;
}

export interface PillarGridBuildInput {
  b: BData;
  /** 实测柱网（缺省由 getFloorGrid 计算） */
  netX?: readonly number[];
  netY?: readonly number[];
  assets?: Partial<PillarGridAssets>;
  /** 已选中的柱位 ID（点选高亮环） */
  picked?: readonly string[];
  /** 柱身点选回调（编辑器当前未传入；非空时给柱身打 acaPick 标记） */
  onPick?: (id: string) => void;
  /**
   * 组合建筑里要隐藏的柱位 ID（来自 `hidden_ids` 的 `pillar#` 项）。
   * 柱身按 `pillarID`、柱顶石按 `parentPillarID` 过滤；单栋传空集时行为不变。
   */
  hiddenPillarIds?: ReadonlySet<string>;
  /**
   * 是否出柱顶石 / 柱础（默认 true）。重檐上檐（combo_double_eave）不出台明、
   * 柱脚直接坐在下檐抱头梁 / 金枋上，柱础要一并去掉，否则半空悬着灰色石础。
   */
  showBases?: boolean;
  /**
   * 柱脚相对柱网组的标高（默认 `b.pillar_insert`）。重檐上檐去掉柱础后，
   * 柱脚向下延至下檐内圈金柱柱顶，与下檐金柱相接；柱顶与斗栱 / 檐口标高不变。
   */
  pillarFootZ?: number;
}

/**
 * 构建一栋的柱网（不含柱网轴线，轴线见 `buildPillarAxes`）：
 * 顺序与 R3F `PillarGrid` 一致 —— 柱础 → 柱身 → 垂花柱 → 高亮环 → 预留柱。
 */
export function buildPillarGrid({
  b,
  netX,
  netY,
  assets,
  picked,
  onPick,
  hiddenPillarIds,
  showBases = true,
  pillarFootZ,
}: PillarGridBuildInput): Group {
  const grid = getFloorGrid(b);
  const xs = netX !== undefined ? [...netX] : grid.netX;
  const ys = netY !== undefined ? [...netY] : grid.netY;
  const raw = getPillarData(b, xs, ys);
  if (pillarFootZ !== undefined) {
    const delta = pillarFootZ - (b.pillar_insert || 0);
    if (Math.abs(delta) > 1e-6) {
      for (const it of raw) {
        if (it.type !== 'pillar') continue;
        it.location = [it.location[0], it.location[1], it.location[2] + delta];
        const h = it.dimensions[2] - delta;
        it.dimensions = [it.dimensions[0], it.dimensions[1], h];
        it.pillarHeight = h;
      }
    }
  }
  const filtered =
    hiddenPillarIds === undefined || hiddenPillarIds.size === 0
      ? raw
      : raw.filter((it) => {
          // 垂花柱（chuihua）没有 pillarID，保留；普通柱与柱顶石按柱位过滤。
          const id = it.type === 'pillar' ? it.pillarID : it.parentPillarID;
          return id === undefined || !hiddenPillarIds.has(id);
        });
  const parts = pillarPartsFromData(b, filtered);

  const root = new Group();
  root.name = 'pillars';

  if (showBases && parts.bases.length > 0) {
    root.add(
      assets?.base
        ? buildPillarBases({ items: parts.bases, scene: assets.base })
        : buildProceduralBases(parts.bases),
    );
  }
  if (parts.bodies.length > 0) {
    root.add(
      assets?.body
        ? buildPillarBodies({ items: parts.bodies, scene: assets.body, onPick })
        : buildProceduralBodies(parts.bodies),
    );
  }
  if (parts.hangers.length > 0 && assets?.hanging) {
    root.add(buildHangingPillars({ items: parts.hangers, scene: assets.hanging }));
  }

  // 点选高亮：柱脚 + 柱顶各一圈黄环（比套一层筒更醒目，也不遮柱身贴图）
  const pickedSet = new Set(picked ?? []);
  const marked = parts.bodies.filter((it) => pickedSet.has(it.id));
  for (const it of marked) {
    const mark = new Group();
    mark.name = `mark.${it.id}`;
    for (const y of [it.z + 0.02, it.z + it.dim[2] - 0.02]) {
      const ring = new Mesh(
        new RingGeometry(it.dim[0] * 0.62, it.dim[0] * 1.05, 28),
        new MeshBasicMaterial({
          color: MARK_COLOR,
          side: DoubleSide,
          transparent: true,
          opacity: 0.95,
          depthWrite: false,
        }),
      );
      ring.position.set(...up(it.x, it.y, y));
      ring.rotation.set(-Math.PI / 2, 0, 0);
      ring.raycast = () => undefined;
      mark.add(ring);
    }
    root.add(mark);
  }

  // 预留柱：半透明蓝灰方盒（柱位存在但未启用）
  for (const it of parts.reserves) {
    const L = it.location;
    const D = it.dimensions;
    const mesh = new Mesh(
      new BoxGeometry(D[0], D[2], D[1]),
      new MeshStandardMaterial({
        color: RESERVE_COLOR,
        roughness: 0.9,
        transparent: true,
        opacity: 0.5,
      }),
    );
    mesh.position.set(...up(L[0], L[1], L[2]));
    root.add(mesh);
  }

  return root;
}

/* ---------------------------------------------------------------------------
 * 柱网轴线（drei <Line> → Line2 / LineGeometry / LineMaterial）
 * ------------------------------------------------------------------------- */

export interface PillarAxesBuildInput {
  b: BData;
  netX?: readonly number[];
  netY?: readonly number[];
  /** 画布 CSS 尺寸（drei Line 用 useThree().size 设 lineMaterial.resolution） */
  resolution: readonly [number, number];
}

function axisLine(
  points: readonly [number, number, number][],
  resolution: readonly [number, number],
): Line2 {
  const geom = new LineGeometry();
  geom.setPositions(points.flat());
  const mat = new LineMaterial();
  mat.color.set(PILLAR_AXIS_COLOR);
  mat.resolution.set(resolution[0], resolution[1]);
  mat.linewidth = 1;
  const line = new Line2(geom, mat);
  line.computeLineDistances();
  return line;
}

/**
 * 柱网轴线：与 R3F `PillarGrid` 末尾的 `<Line>` 一致 —— 每条横向 / 纵向轴线
 * 一根 Line2（y = 0.01），颜色 #7c8b96、线宽 1、resolution = 画布尺寸。
 * 单独成对象的原因：resize 时只需重建线条（resolution 变化），不必重建柱件。
 */
export function buildPillarAxes({ b, netX, netY, resolution }: PillarAxesBuildInput): Group {
  const grid = getFloorGrid(b);
  const xs = netX !== undefined ? [...netX] : grid.netX;
  const ys = netY !== undefined ? [...netY] : grid.netY;
  const root = new Group();
  root.name = 'pillar.axes';
  if (xs.length === 0 || ys.length === 0) return root;

  for (const y of ys) {
    root.add(
      axisLine(
        [
          [xs[0], 0.01, y],
          [xs[xs.length - 1], 0.01, y],
        ],
        resolution,
      ),
    );
  }
  for (const x of xs) {
    root.add(
      axisLine(
        [
          [x, 0.01, ys[0]],
          [x, 0.01, ys[ys.length - 1]],
        ],
        resolution,
      ),
    );
  }
  return root;
}
