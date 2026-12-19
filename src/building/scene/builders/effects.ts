/**
 * 场景效果（阶段 2 批 7）：StaticShadow / ShadowFit / ClayMode 的 React 无关实现
 * ---------------------------------------------------------------------------
 * Stage.tsx 里这三个组件原本把逻辑写在 `useFrame` / `useEffect` 里，只有 R3F
 * Canvas 能驱动。这里把同样的逻辑拆成「状态 + 纯函数」：
 *
 *   · 状态里的 `sig / lastRev / key` 对应原组件的 useRef（去抖，静止时零遍历）；
 *   · 由 SceneManager 的 `setFrameCallback(dt, key)` 每帧调用 `syncXxx`；
 *   · 组件侧只保留「挂载 → install，卸载 → restore」的生命周期壳。
 *
 * 这样批 8 移除透明 Canvas 后，同一套实现可以直接作用到编辑器主场景，不需要
 * 再维护第二份 R3F 版本。ClayMode 的素模色与 `materialPolicy.ts` 统一（后者是
 * 编辑器里实际生效的材质策略；此处是历史 Stage 对照壳的等价实现）。
 */
import {
  Box3,
  DoubleSide,
  MeshLambertMaterial,
  Vector3,
  type DirectionalLight,
  type InstancedMesh,
  type Material,
  type Mesh,
  type Object3D,
  type Scene,
  type WebGLRenderer,
} from 'three';

/** 与 materialPolicy.BUILDING_CLAY_COLOR 同一色值（对照 Stage 的 CLAY_COLOR） */
export const CLAY_COLOR = 0xd9d6cf;

const CLAY_REPLACEABLE = new Set([
  'MeshStandardMaterial',
  'MeshPhysicalMaterial',
  'MeshPhongMaterial',
  'MeshLambertMaterial',
  'MeshBasicMaterial',
]);

/** 网格地面 / 定位线同样是 isMesh，但用 ShaderMaterial / LineMaterial，不能换素模 */
export function isClayReplaceable(m: Material): boolean {
  return CLAY_REPLACEABLE.has(m.type);
}

/** 结构签名：参数重建 / 异步 GLB 落地时递增，静止时不做任何 traverse */
export function sceneSignature(renderer: WebGLRenderer, scene: Scene): string {
  return `${renderer.info.memory.geometries}|${renderer.info.memory.textures}|${scene.children.length}`;
}

/** 诊断出口：累计「阴影重算次数」（浏览器外静默） */
export function bumpShadowUpdate(renderer: WebGLRenderer): void {
  renderer.shadowMap.needsUpdate = true;
  if (typeof window === 'undefined') return;
  const w = window as unknown as { __shadowUpdates?: number };
  w.__shadowUpdates = (w.__shadowUpdates ?? 0) + 1;
}

/* ---------------- StaticShadow ---------------- */

export interface StaticShadowState {
  sig: string;
  installed: boolean;
  prevAutoUpdate: boolean;
  lastRev: unknown;
}

export function createStaticShadowState(): StaticShadowState {
  return {
    sig: '',
    installed: false,
    prevAutoUpdate: true,
    lastRev: Symbol('init'),
  };
}

/** 挂上静态阴影：关 autoUpdate 并立即重算一次（参数 rev 记入初值，避免首帧重复） */
export function installStaticShadow(
  renderer: WebGLRenderer,
  state: StaticShadowState,
  rev: unknown,
): void {
  if (state.installed) return;
  state.prevAutoUpdate = renderer.shadowMap.autoUpdate;
  renderer.shadowMap.autoUpdate = false;
  state.installed = true;
  state.lastRev = rev;
  bumpShadowUpdate(renderer);
}

/** 每帧同步：① 参数 rev 变化 → 重建后重算；② 结构变化 → 异步资产兜底 */
export function syncStaticShadow(
  renderer: WebGLRenderer,
  scene: Scene,
  state: StaticShadowState,
  rev: unknown,
): void {
  if (!state.installed) return;
  if (rev !== state.lastRev) {
    state.lastRev = rev;
    bumpShadowUpdate(renderer);
  }
  const sig = sceneSignature(renderer, scene);
  if (sig !== state.sig) {
    state.sig = sig;
    bumpShadowUpdate(renderer);
  }
}

export function restoreStaticShadow(renderer: WebGLRenderer, state: StaticShadowState): void {
  if (!state.installed) return;
  renderer.shadowMap.autoUpdate = state.prevAutoUpdate;
  state.installed = false;
}

/* ---------------- ShadowFit ---------------- */

/** 阴影贴图边长：低端机 1024²（1/4 填充），中高端 2048²（docs/59 §6.5） */
export const SHADOW_MAP_SIZE =
  typeof navigator !== 'undefined' && (navigator.hardwareConcurrency ?? 2) <= 4 ? 1024 : 2048;
/** 包围盒外扩：避免边缘构件正好压在视锥边界上被切掉阴影 */
export const SHADOW_PAD = 1.08;

export interface ShadowFitState {
  lastRev: unknown;
  struct: string;
  key: string;
}

export function createShadowFitState(): ShadowFitState {
  return { lastRev: Symbol('init'), struct: '', key: '' };
}

/** 找场景里那个投影平行光（traverse 回调给的是 Object3D，显式收窄） */
export function findShadowLight(scene: Object3D): DirectionalLight | null {
  let found: DirectionalLight | null = null;
  scene.traverse((o) => {
    const l = o as unknown as DirectionalLight;
    if (!found && l.isDirectionalLight && l.castShadow) found = l;
  });
  return found;
}

/**
 * 阴影相机自适应：把场景包围盒的 8 个角点投到光源空间，按其范围设
 * left/right/top/bottom、near/far。只在投影参数真的变了时重建贴图。
 */
export function syncShadowFit(
  renderer: WebGLRenderer,
  scene: Scene,
  state: ShadowFitState,
  rev: unknown,
): void {
  const struct = sceneSignature(renderer, scene);
  if (rev === state.lastRev && struct === state.struct) return;
  state.lastRev = rev;
  state.struct = struct;

  const light = findShadowLight(scene);
  if (!light) return;
  const shadow = light.shadow;

  // 排除网格地面（drei Grid 的 ShaderMaterial，80×80 会污染）与线框；
  // InstancedMesh 的 boundingBox 是缓存值，改过矩阵必须重算。
  scene.updateMatrixWorld(true);
  const box = new Box3();
  scene.traverse((o) => {
    const m = o as unknown as Mesh & { isInstancedMesh?: boolean };
    if (!m.isMesh || !m.geometry) return;
    const mats = Array.isArray(m.material) ? m.material : [m.material];
    if (mats.some((mt) => mt && (mt.type === 'ShaderMaterial' || mt.type === 'LineMaterial')))
      return;
    if (m.isInstancedMesh) (m as unknown as InstancedMesh).computeBoundingBox();
    box.expandByObject(m as unknown as Mesh);
  });
  if (box.isEmpty()) return;

  const cam = shadow.camera;
  cam.position.copy(light.position);
  cam.lookAt(light.target.position);
  cam.updateMatrixWorld(true);
  const inv = cam.matrixWorldInverse;
  const v = new Vector3();
  let xMin = Infinity;
  let xMax = -Infinity;
  let yMin = Infinity;
  let yMax = -Infinity;
  let zMin = Infinity;
  let zMax = -Infinity;
  for (let i = 0; i < 8; i++) {
    v.set(
      i & 1 ? box.max.x : box.min.x,
      i & 2 ? box.max.y : box.min.y,
      i & 4 ? box.max.z : box.min.z,
    ).applyMatrix4(inv);
    if (v.x < xMin) xMin = v.x;
    if (v.x > xMax) xMax = v.x;
    if (v.y < yMin) yMin = v.y;
    if (v.y > yMax) yMax = v.y;
    if (v.z < zMin) zMin = v.z;
    if (v.z > zMax) zMax = v.z;
  }

  const cx = (xMin + xMax) / 2;
  const cy = (yMin + yMax) / 2;
  const hx = ((xMax - xMin) / 2) * SHADOW_PAD;
  const hy = ((yMax - yMin) / 2) * SHADOW_PAD;
  const near = Math.max(0.1, -zMax - 1);
  const far = -zMin + 1;

  // 拖动滑块时 rev 每帧变，但多数参数改动不足以改变包围盒 → 不反复重建 2048² 贴图
  const key = [cx, cy, hx, hy, near, far].map((n) => n.toFixed(3)).join('|');
  if (key === state.key) return;
  state.key = key;

  cam.left = cx - hx;
  cam.right = cx + hx;
  cam.bottom = cy - hy;
  cam.top = cy + hy;
  cam.near = near;
  cam.far = far;
  cam.updateProjectionMatrix();

  if (shadow.mapSize.x !== SHADOW_MAP_SIZE || shadow.mapSize.y !== SHADOW_MAP_SIZE) {
    shadow.mapSize.set(SHADOW_MAP_SIZE, SHADOW_MAP_SIZE);
    // 运行中改 mapSize 不会重建已生成的贴图，必须释放让它按新尺寸重来
    shadow.map?.dispose();
    shadow.map = null;
  }
  bumpShadowUpdate(renderer);
}

/* ---------------- ClayMode ---------------- */

export interface ClayModeState {
  clay: MeshLambertMaterial;
  saved: Map<string, Material | Material[]>;
  variants: Map<string, Material>;
  sig: string;
  lastRev: unknown;
  lastOn: boolean | null;
}

export function createClayModeState(): ClayModeState {
  return {
    clay: new MeshLambertMaterial({ color: CLAY_COLOR, side: DoubleSide }),
    saved: new Map(),
    variants: new Map(),
    sig: '',
    lastRev: Symbol('init'),
    lastOn: null,
  };
}

type ClaySource = Material & {
  userData: { spliceKey?: string; acaSpliceCode?: string; acaClay?: boolean };
  clippingPlanes?: unknown;
};

/** 每个裁剪组只建一份带同款裁剪的 clay 变体，避免与 ClipGroup 反复 clone 拉锯 */
function clayFor(state: ClayModeState, src: Material): Material {
  const meta = src as ClaySource;
  const key = meta.userData?.spliceKey ?? meta.userData?.acaSpliceCode ?? '';
  if (!key) return state.clay;
  const hit = state.variants.get(key);
  if (hit) return hit;
  const variant = state.clay.clone();
  variant.clippingPlanes = src.clippingPlanes;
  variant.userData = { ...src.userData, acaClay: true };
  if (meta.userData?.acaSpliceCode) {
    variant.onBeforeCompile = src.onBeforeCompile;
    variant.customProgramCacheKey = src.customProgramCacheKey;
  }
  state.variants.set(key, variant);
  return variant;
}

function clayApply(state: ClayModeState, scene: Scene): void {
  scene.traverse((o) => {
    const m = o as Mesh;
    if (!m.isMesh || !m.material) return;
    const cur = m.material;
    const list = Array.isArray(cur) ? cur : [cur];
    if (!list.every(isClayReplaceable)) return;
    const first = (Array.isArray(cur) ? cur[0] : cur) as ClaySource;
    if (first.userData?.acaClay || cur === state.clay) return;
    if (!state.saved.has(m.uuid)) state.saved.set(m.uuid, cur);
    m.material = Array.isArray(cur) ? cur.map((src) => clayFor(state, src)) : clayFor(state, cur);
  });
}

function clayRestore(state: ClayModeState, scene: Scene): void {
  scene.traverse((o) => {
    const m = o as Mesh;
    if (!m.isMesh) return;
    const prev = state.saved.get(m.uuid);
    if (!prev) return;
    m.material = prev;
    for (const x of Array.isArray(prev) ? prev : [prev]) x.needsUpdate = true;
  });
  state.saved.clear();
  for (const m of state.variants.values()) m.dispose();
  state.variants.clear();
  state.sig = '';
}

/**
 * 切换素模 / 参数重建时同步一次：关阴影 + 换材质（或还原）。
 * 帧循环里不要反复调它，结构变化走 `syncClayMode`。
 */
export function applyClayMode(
  state: ClayModeState,
  renderer: WebGLRenderer,
  scene: Scene,
  on: boolean,
  rev: unknown,
): void {
  if (state.lastOn === on && state.lastRev === rev) return;
  state.lastOn = on;
  state.lastRev = rev;
  renderer.shadowMap.enabled = !on;
  renderer.shadowMap.needsUpdate = true;
  if (on) clayApply(state, scene);
  else clayRestore(state, scene);
}

/** 结构变化兜底（异步 GLB / 参数重建的新网格），静止时每帧只比一个签名 */
export function syncClayMode(
  state: ClayModeState,
  renderer: WebGLRenderer,
  scene: Scene,
  on: boolean,
): void {
  if (!on) return;
  const sig = sceneSignature(renderer, scene);
  if (sig === state.sig) return;
  state.sig = sig;
  clayApply(state, scene);
}

export function disposeClayMode(state: ClayModeState, scene: Scene): void {
  clayRestore(state, scene);
  state.clay.dispose();
}
