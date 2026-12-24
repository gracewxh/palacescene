/**
 * 古建材质策略（阶段 1 第 5 批）
 * ---------------------------------------------------------------------------
 * 古建在独立的 R3F 透明叠加层里渲染，因此编辑器的两套材质开关都不能直接作用到它：
 *   · 编辑器素模（SceneManager.applyMaterialMode）只遍历主场景；
 *   · 楼层幽灵态（scene/levelVisibility）原先对古建根做 `setObjectGhost`，但古建材质
 *     来自 useGLTF 共享缓存、又叠加了裁剪/拼接着色器（ClipGroup / SpliceGroup），
 *     就地改共享材质会串栋；且 Stage 内 ClayMode 也会换材质，两套替换互相打架。
 *
 * 本模块用一个状态机统一三态（优先级：隐藏 > 幽灵 > 素模 > 正常）：
 *   hide   : root.visible = false（不改材质，下次显示时按新状态重新应用）
 *   ghost  : 下层预览 —— 灰 (GHOST_COLOR)、透明 GHOST_OPACITY、关深度写、无贴图
 *   clay   : 编辑器「素模」开启 —— 灰白纯色、关贴图 / 反光 / 自发光（对齐原 ClayMode）
 *   normal : 原始外观
 *
 * 关键做法：
 *   1) **每栋本地化**：packed GLB 材质被多栋共享，第一次策略扫描时按「原材质 → 本地克隆」
 *      给每个根一份独立克隆（同一根内共享同款原材质的网格仍共用同一份克隆），
 *      之后所有样式修改只落在本地克隆上，不污染其他古建 / 原资产缓存。
 *   2) **克隆保留着色器钩子**：Material.clone 不带 onBeforeCompile / customProgramCacheKey /
 *      __acaSplice（组合建筑的拼接着色器裁剪），本地化时手工复制，裁剪在幽灵 / 素模下仍生效。
 *   3) **原始样式快照**按材质编号存表（颜色 / 贴图 / 透明度等），本地克隆通过
 *      userData.__bldStyleId 继承编号：裁剪组从幽灵/素模材质再 clone 出的副本也认得原始样式，
 *      切回 normal 能准确还原（含 map 贴图引用）。
 *   4) 叠加层不再把 `clay` 传给 StageScene（ClayMode 关闭），素模完全由本策略就地改样式实现；
 *      批 8 起素模阴影由编辑器主场景统一驱动（见 useBuildingMaterialPolicy.ts）。
 *
 * 调用时机：
 *   · levelVisibility.applyLevelVisibility() 末尾（楼层 / 显示模式 / 漫游 / 读档 / 增删）
 *   · useBuildingMaterialPolicy 按签名兜底（参数重建的新网格、素模开关、异步资产落地）
 */
import * as THREE from 'three';
import type { LevelDisplayMode } from '../types';
import { useEditorStore } from '../store/useEditorStore';
import { useUiStore } from '../ui/uiStore';
import { useSceneStore } from '../scene/sceneStore';
import { buildingStageRegistry } from './buildingStageRegistry';
import { GHOST_COLOR, GHOST_OPACITY } from './ghost';

/** 素模灰白（与 StageScene 原 ClayMode 的 CLAY_COLOR 同色） */
export const BUILDING_CLAY_COLOR = 0xd9d6cf;

export type BuildingStyleMode = 'normal' | 'clay' | 'ghost';

export interface BuildingDisplay {
  show: boolean;
  ghost: boolean;
}

/**
 * 古建在某楼层显示模式下的显示状态：与 scene/levelVisibility.levelDisplay 完全同口径，
 * 额外合并漫游（漫游全显、不幽灵化）。单测保证两者一致。
 */
export function buildingDisplayAt(
  level: number,
  mode: LevelDisplayMode,
  curLevel: number,
  walking: boolean,
): BuildingDisplay {
  if (walking) return { show: true, ghost: false };
  if (mode === 'only') return { show: level === curLevel, ghost: false };
  if (mode === 'section') return { show: level <= curLevel, ghost: false };
  if (level === curLevel) return { show: true, ghost: false };
  if (level === curLevel - 1) return { show: true, ghost: true };
  return { show: false, ghost: false };
}

/* ---------------- 引用版本号（帧签名用，避免全量比较） ---------------- */

const objRevisions = new WeakMap<object, number>();
let objSeq = 0;

/** 给任意对象（b / instances 等）分配稳定版本号：引用一变即得新号 */
export function revisionOf(ref: object): number {
  let rev = objRevisions.get(ref);
  if (rev === undefined) {
    objSeq += 1;
    rev = objSeq;
    objRevisions.set(ref, rev);
  }
  return rev;
}

/* ---------------- 原始样式快照 ---------------- */

const STYLE_ID = '__bldStyleId';
const STYLE_MODE = '__bldStyleMode';
/**
 * 「已本地化」标记：与 STYLE_ID 分开。normal 目标下材质不再克隆、也不打 STYLE_ID，
 * 因此不能靠 STYLE_ID 判断是否已是本栋私有材质；此标记只在真正克隆时打上，
 * 由 clone() 随 userData 继承给裁剪派生副本。切到 ghost / clay 时靠它避免重复克隆。
 */
const LOCALIZED = '__bldLocalized';

interface StyleOrig {
  color: number | null;
  emissive: number | null;
  emissiveIntensity: number;
  roughness: number;
  metalness: number;
  envMapIntensity: number;
  opacity: number;
  transparent: boolean;
  depthWrite: boolean;
  map: THREE.Texture | null;
}

interface StyledMaterial extends THREE.Material {
  color?: THREE.Color;
  emissive?: THREE.Color;
  emissiveIntensity?: number;
  roughness?: number;
  metalness?: number;
  envMapIntensity?: number;
  map?: THREE.Texture | null;
}

interface StyledUserData {
  [STYLE_ID]?: number;
  [STYLE_MODE]?: BuildingStyleMode;
  [LOCALIZED]?: boolean;
  [key: string]: unknown;
}

interface AcaSpliceCarrier {
  __acaSplice?: unknown;
}

const STYLEABLE_TYPES = new Set([
  'MeshStandardMaterial',
  'MeshPhysicalMaterial',
  'MeshPhongMaterial',
  'MeshLambertMaterial',
  'MeshBasicMaterial',
  'MeshToonMaterial',
]);

function isStyleable(mat: THREE.Material): boolean {
  return STYLEABLE_TYPES.has(mat.type);
}

let styleSeq = 0;
/** 材质编号 → 原始样式（含 map 贴图引用；编号随本地克隆的 userData 序列化复制，克隆共享同一条） */
const styleTable = new Map<number, StyleOrig>();

function snapshot(m: StyledMaterial): StyleOrig {
  return {
    color: m.color instanceof THREE.Color ? m.color.getHex() : null,
    emissive: m.emissive instanceof THREE.Color ? m.emissive.getHex() : null,
    emissiveIntensity: typeof m.emissiveIntensity === 'number' ? m.emissiveIntensity : 1,
    roughness: typeof m.roughness === 'number' ? m.roughness : 1,
    metalness: typeof m.metalness === 'number' ? m.metalness : 0,
    envMapIntensity: typeof m.envMapIntensity === 'number' ? m.envMapIntensity : 1,
    opacity: m.opacity,
    transparent: m.transparent,
    depthWrite: m.depthWrite,
    map: m.map ?? null,
  };
}

function origOf(mat: StyledMaterial): StyleOrig {
  const data = mat.userData as StyledUserData;
  let id = data[STYLE_ID];
  if (typeof id !== 'number') {
    styleSeq += 1;
    id = styleSeq;
    data[STYLE_ID] = id;
  }
  let orig = styleTable.get(id);
  if (orig === undefined) {
    orig = snapshot(mat);
    styleTable.set(id, orig);
  }
  return orig;
}

/** 克隆材质并保留 three 不随 clone 复制的着色器钩子（裁剪 / 拼接注入） */
function cloneMaterialKeepingHooks(src: THREE.Material): THREE.Material {
  const out = src.clone();
  out.onBeforeCompile = src.onBeforeCompile;
  out.customProgramCacheKey = src.customProgramCacheKey;
  const splice = (src as THREE.Material & AcaSpliceCarrier).__acaSplice;
  if (splice !== undefined) (out as THREE.Material & AcaSpliceCarrier).__acaSplice = splice;
  return out;
}

/** 就地应用样式（幂等；首见且目标 normal 时只登记快照，不触发重编译） */
function applyStyleToMaterial(mat: THREE.Material, target: BuildingStyleMode, force = false): void {
  if (!isStyleable(mat)) return;
  const m = mat as StyledMaterial;
  const data = m.userData as StyledUserData;
  const applied = data[STYLE_MODE];
  if (applied === target) {
    // 阴影开关变化等需要重编译程序时，由调用方强制标脏
    if (force) mat.needsUpdate = true;
    return;
  }
  if (applied === undefined && target === 'normal') {
    // 首见且目标 normal：共享材质原生外观即正确，零克隆零标记。
    // 不写 STYLE_MODE / STYLE_ID，避免共享材质被误认成「已本地化」而在切 ghost 时串栋。
    if (force) mat.needsUpdate = true;
    return;
  }
  const orig = origOf(m);

  if (target === 'normal') {
    if (orig.color !== null && m.color) m.color.setHex(orig.color);
    if (m.emissive) m.emissive.setHex(orig.emissive ?? 0x000000);
    if (typeof m.emissiveIntensity === 'number') m.emissiveIntensity = orig.emissiveIntensity;
    if (typeof m.roughness === 'number') m.roughness = orig.roughness;
    if (typeof m.metalness === 'number') m.metalness = orig.metalness;
    if (typeof m.envMapIntensity === 'number') m.envMapIntensity = orig.envMapIntensity;
    if ('map' in m) m.map = orig.map;
    m.opacity = orig.opacity;
    m.transparent = orig.transparent;
    m.depthWrite = orig.depthWrite;
  } else if (target === 'clay') {
    if (m.color) m.color.setHex(BUILDING_CLAY_COLOR);
    if (m.emissive) m.emissive.setHex(0x000000);
    if (typeof m.emissiveIntensity === 'number') m.emissiveIntensity = 1;
    if (typeof m.roughness === 'number') m.roughness = 0.9;
    if (typeof m.metalness === 'number') m.metalness = 0;
    if (typeof m.envMapIntensity === 'number') m.envMapIntensity = 0;
    if ('map' in m) m.map = null;
    m.opacity = 1;
    m.transparent = false;
    m.depthWrite = true;
  } else {
    if (m.color) m.color.setHex(GHOST_COLOR);
    if (m.emissive) m.emissive.setHex(0x000000);
    if (typeof m.emissiveIntensity === 'number') m.emissiveIntensity = 1;
    if (typeof m.roughness === 'number') m.roughness = 0.9;
    if (typeof m.metalness === 'number') m.metalness = 0;
    if (typeof m.envMapIntensity === 'number') m.envMapIntensity = 0;
    if ('map' in m) m.map = null;
    m.opacity = GHOST_OPACITY;
    m.transparent = true;
    m.depthWrite = false;
  }
  data[STYLE_MODE] = target;
  mat.needsUpdate = true;
}

/* ---------------- 每栋本地化 ---------------- */

/** 根 → (原材质 → 本地克隆)；根卸载（GC）后自动失效 */
const localCaches = new WeakMap<THREE.Object3D, WeakMap<THREE.Material, THREE.Material>>();

function cacheOf(root: THREE.Object3D): WeakMap<THREE.Material, THREE.Material> {
  let cache = localCaches.get(root);
  if (cache === undefined) {
    cache = new WeakMap();
    localCaches.set(root, cache);
  }
  return cache;
}

/**
 * 原材质 → 本根本地克隆（按需）。
 * - normal 目标：不克隆、不写任何标记，直接用共享材质（原生外观本就正确）。
 *   这是多栋场景的常见稳态：省掉每栋约百个材质的克隆与快照分配。
 * - ghost / clay 目标：必须本地化后才能就地改样式，否则会污染共享资产串栋。
 *
 * 认领顺序：带 STYLE_ID（本根已本地化的副本 / 裁剪派生副本）直接沿用，保证曾本地化的
 * 栋切回 normal 时仍用自己那份（含样式快照与裁剪钩子）；其次查本根克隆缓存；最后才克隆。
 */
function localizeMaterial(
  src: THREE.Material,
  cache: WeakMap<THREE.Material, THREE.Material>,
  target: BuildingStyleMode,
): THREE.Material {
  if (!isStyleable(src)) return src;
  const data = src.userData as StyledUserData;
  if (typeof data[STYLE_ID] === 'number' || data[LOCALIZED] === true) return src;
  if (target === 'normal') return src;
  const hit = cache.get(src);
  if (hit !== undefined) return hit;
  const local = cloneMaterialKeepingHooks(src);
  (local.userData as StyledUserData)[LOCALIZED] = true;
  cache.set(src, local);
  origOf(local as StyledMaterial);
  return local;
}

/**
 * 对一栋古建根应用样式（不存在则无操作）。
 * normal 目标走「零克隆」快路径：共享材质仅做一次 userData 判定即幂等返回；
 * ghost / clay 目标才本地化并改样式。已处于目标样式的网格只走一次判定（幂等）。
 */
export function applyRootStyle(
  root: THREE.Object3D,
  target: BuildingStyleMode,
  force = false,
): void {
  const cache = cacheOf(root);
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if ((mesh as { isMesh?: boolean }).isMesh !== true || !mesh.material) return;
    const material = mesh.material;
    if (Array.isArray(material)) {
      let changed = false;
      const next = material.map((m) => {
        const local = localizeMaterial(m, cache, target);
        applyStyleToMaterial(local, target, force);
        if (local !== m) changed = true;
        return local;
      });
      if (changed) mesh.material = next;
    } else {
      const local = localizeMaterial(material, cache, target);
      applyStyleToMaterial(local, target, force);
      if (local !== material) mesh.material = local;
    }
  });
}

/* ---------------- 策略入口 ---------------- */

/**
 * 按当前楼层 / 显示模式 / 漫游 / 素模状态刷新全部古建根：
 *   隐藏 → root.visible=false（不动材质，下次显示时按当时状态重新应用）
 *   显示 → root.visible=true + 应用 ghost / clay / normal
 */
export function applyBuildingMaterialPolicy(force = false): void {
  const ed = useEditorStore.getState();
  const ui = useUiStore.getState();
  const store = useSceneStore.getState();
  const walking = ed.mode === 'walk';
  const displayMode = ed.levelDisplayMode;
  const level = ed.level;
  const baseStyle: BuildingStyleMode = ui.materialsEnabled ? 'normal' : 'clay';

  for (const rec of store.buildings) {
    const root = buildingStageRegistry.getRoot(rec.id);
    if (root === null) continue;
    const d = buildingDisplayAt(rec.level, displayMode, level, walking);
    root.visible = d.show;
    if (!d.show) continue;
    applyRootStyle(root, d.ghost ? 'ghost' : baseStyle, force);
  }
}

/**
 * 导出用材质：始终克隆一份（不触碰场景里正在渲染的材质），被策略改成 ghost / clay 的
 * 还要还原为 normal 外观（含贴图 / 透明度 / 颜色）；去掉内部样式标记 userData。
 * 非受管 / 非网格材质原样返回（导出共享引用，不做变更）。
 */
export function materialForExport(mat: THREE.Material): THREE.Material {
  if (!isStyleable(mat)) return mat;
  const data = mat.userData as StyledUserData;
  const mode = data[STYLE_MODE];
  const out = cloneMaterialKeepingHooks(mat);
  if (mode !== undefined && mode !== 'normal') applyStyleToMaterial(out, 'normal');
  const outData = out.userData as Record<string, unknown>;
  delete outData[STYLE_ID];
  delete outData[STYLE_MODE];
  return out;
}

/** 诊断 / 测试：当前样式表规模与某材质样式模式 */
export function buildingMaterialPolicyStats(): { localMaterials: number; styleOrigins: number } {
  return { localMaterials: styleSeq, styleOrigins: styleTable.size };
}

/** 诊断 / 测试：读取某材质的当前样式模式（未受管返回 null）与原始样式 */
export function buildingMaterialStyleOf(mat: THREE.Material): {
  mode: BuildingStyleMode | null;
  id: number | null;
  orig: StyleOrig | null;
  map: THREE.Texture | null;
  color: number | null;
  opacity: number;
} {
  const data = mat.userData as StyledUserData;
  const id = typeof data[STYLE_ID] === 'number' ? data[STYLE_ID] : null;
  const orig = id !== null ? (styleTable.get(id) ?? null) : null;
  const m = mat as StyledMaterial;
  return {
    mode: data[STYLE_MODE] ?? null,
    id,
    orig,
    map: m.map ?? null,
    color: m.color ? m.color.getHex() : null,
    opacity: m.opacity,
  };
}
