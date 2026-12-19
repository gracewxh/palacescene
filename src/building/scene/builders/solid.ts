/**
 * 单元件资产（GLB 模板）命令式实例化 —— 对应 Stage.tsx 的 `SolidAsset`
 * ---------------------------------------------------------------------------
 * R3F 对照件：`useSolidAsset(key)`（clone → prepareAsset）+ 每次渲染再 clone →
 * 按 golden dim 缩放 → `tileLongAxisTexture`（长横幅彩画按基准长度平铺）→
 * ACA rotation 转四元数 → 挂位（up(location)）。
 *
 * 命令式版把上述流程写成纯函数 `buildSolidAsset(spec)`，供额枋族（由额垫板 /
 * 金枋）等构件使用；关键约束：
 *   · 资产几何 / 材质 / 贴图来自 GLB 缓存，**必须标共享**（`markAssetResources`），
 *     否则 `disposeBuiltObject` 会在重建时把全场景共用的资产资源释放掉；
 *   · `tileLongAxisTexture` 克隆出的长轴平铺材质 / 贴图按「原材质 + repeatX」
 *     缓存并标共享（R3F 侧每次渲染会新克隆；命令式侧拖动滑块会频繁重建，
 *     缓存避免贴图泄漏与重复上传）。
 */
import { Quaternion, RepeatWrapping, Vector3, type BufferGeometry } from 'three';
import type { Material, Object3D, Texture } from 'three';
import { prepareStageAsset } from '../assets';
import { up } from '../geom';
import { instanceQuaternion } from '../instance';
import { markShared } from './dispose';

export type Triple = [number, number, number];

/** 判定「长横幅彩画」（宽高比 > 3）的阈值，与 Stage.tsx 一致 */
const LONG_BANNER_RATIO = 3;

/** 原材质 → (repeatX 字符串 → 平铺克隆材质)；材质原对象来自 GLB 资产缓存 */
const longAxisCache = new WeakMap<Material, Map<string, Material>>();

/**
 * 长轴横幅彩画 UV 平铺的克隆材质（缓存 + 共享标记）。
 * 仅当贴图宽高比 > 3 且 repeatX 有效时才克隆；否则原样返回。
 */
function longAxisMaterial(mat: Material, repeatX: number): Material {
  const tex = (mat as unknown as { map?: Texture }).map;
  const img = tex?.image as { width?: number; height?: number } | undefined;
  if (!tex || !img?.width || !img?.height || img.width / img.height <= LONG_BANNER_RATIO) {
    return mat;
  }
  const key = repeatX.toFixed(4);
  let per = longAxisCache.get(mat);
  if (per === undefined) {
    per = new Map();
    longAxisCache.set(mat, per);
  }
  const hit = per.get(key);
  if (hit !== undefined) return hit;

  const clone = mat.clone();
  const t = tex.clone();
  t.wrapS = RepeatWrapping;
  t.repeat.set(repeatX, 1);
  t.needsUpdate = true;
  (clone as unknown as { map: Texture }).map = t;
  markShared(clone);
  markShared(t);
  per.set(key, clone);
  return clone;
}

/** 与 Stage.tsx `tileLongAxisTexture` 同口径：替换根下所有 mesh 的长横幅材质 */
export function tileLongAxisTexture(obj: Object3D, repeatX: number): void {
  if (!isFinite(repeatX) || Math.abs(repeatX - 1) < 1e-4) return;
  obj.traverse((o) => {
    const mesh = o as unknown as { isMesh?: boolean; material?: Material | Material[] };
    if (mesh.isMesh !== true || !mesh.material) return;
    const convert = (mat: Material): Material => longAxisMaterial(mat, repeatX);
    mesh.material = Array.isArray(mesh.material)
      ? mesh.material.map(convert)
      : convert(mesh.material);
  });
}

interface MeshLike {
  isMesh?: boolean;
  geometry?: BufferGeometry;
  material?: Material | Material[];
  userData?: Record<string, unknown>;
}

/** 把资产场景 / 模板里的几何、材质、贴图标为共享（释放对象树时跳过） */
export function markAssetResources(root: Object3D): void {
  root.traverse((o) => {
    const mesh = o as unknown as MeshLike;
    if (mesh.isMesh !== true) return;
    if (mesh.geometry) markShared(mesh.geometry);
    const raw = mesh.material;
    const mats = Array.isArray(raw) ? raw : raw ? [raw] : [];
    for (const mat of mats) {
      if (!mat) continue;
      markShared(mat);
      const map = (mat as unknown as { map?: Texture }).map;
      if (map) markShared(map);
    }
  });
}

export interface SolidAssetBuildInput {
  /** 资产模板（GLB scene 或已加载节点）；null = 未就绪 → 不产出对象 */
  scene: Object3D | null | undefined;
  /** 资产在 glTF 空间的原始尺寸（SOLID_ASSET_DIM[key]） */
  baseDim: readonly [number, number, number];
  /** golden 的 dimensions：长轴 X、高 Y、厚 Z（按资产轴序） */
  dim: readonly [number, number, number];
  /** ACA 坐标位置（x=面阔, y=进深, z=标高） */
  location: readonly [number, number, number];
  /** ACA 欧拉角 */
  rotation?: readonly [number, number, number];
  /** 额外绕 Y 旋转（长轴 X 转到进深等） */
  extraRotY?: number;
  name?: string;
  /** 长轴贴图是否按长度平铺（默认 true，板件一图制传 false） */
  tileLongAxis?: boolean;
  /** 显式覆盖长轴重复数 */
  repeatX?: number;
}

/**
 * 构造单元件资产对象（不挂父节点）。`scene` 为空返回 null。
 * 与 R3F `SolidAsset` 的差别仅在 clone 次数（prepare 一次 + clone 一次等价于
 * 模板 clone → prepare → 实例 clone 的最终几何 / 材质 / 变换结果）。
 */
export function buildSolidAsset({
  scene,
  baseDim,
  dim,
  location,
  rotation = [0, 0, 0],
  extraRotY = 0,
  name,
  tileLongAxis = true,
  repeatX,
}: SolidAssetBuildInput): Object3D | null {
  if (!scene) return null;
  markAssetResources(scene);
  const obj = scene.clone(true);
  prepareStageAsset(obj);
  const scaleX = dim[0] / baseDim[0];
  obj.scale.set(scaleX, dim[1] / baseDim[1], dim[2] / baseDim[2]);
  if (tileLongAxis) tileLongAxisTexture(obj, repeatX ?? scaleX);
  obj.quaternion.copy(
    instanceQuaternion([rotation[0], rotation[1], rotation[2]] as [number, number, number]),
  );
  if (extraRotY) {
    obj.quaternion.premultiply(new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), extraRotY));
  }
  if (name) obj.name = name;
  obj.position.set(...up(location[0], location[1], location[2]));
  return obj;
}
