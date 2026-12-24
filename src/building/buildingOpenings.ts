/**
 * 古建门窗开合（运行时状态 + 铰链动画）
 * ---------------------------------------------------------------------------
 * 板门 / 隔扇门 / 隔扇窗的每一扇在 `buildDecorations` 里挂在铰链 pivot 组下，
 * 支摘窗（flipwindow）的上扇挂在顶边水平轴 pivot 下（`axis: 'x'`，向外支起 30°）、
 * 下扇固定不做交互；pivot 的 userData 带：
 *   · `doorId` / `windowId` = DecorItem.id（字符串，准星拾取用；城市门窗是数字 id）
 *   · `opening` = { id, kind, sign, axis, maxAngle }（本模块动画驱动用）
 *
 * 开合状态按 decor id 存在本模块的运行时 Map 里，**不写进 BuildingRec / 存档**：
 * BuildingOverlay 在 buildings 引用变化时会整栋重建根，若把开合状态放进存档数据，
 * 按一次 E 就会触发全栋古建重建。重建后同 id 的新 pivot 会按当前 open 立即套用姿态。
 *
 * 门扇句柄按 `buildingStageRegistry` 的版本号缓存：同一版古建只遍历一次。
 */
import type * as THREE from 'three';
import { buildingStageRegistry } from './buildingStageRegistry';

/** 门窗扇全开时的转角（90°，绕竖轴向屋里，即装修局部 −Z） */
export const BUILDING_OPENING_MAX_ANGLE = Math.PI / 2;

/** 支摘窗上扇全开时的转角（30°，绕顶边水平轴向外支起，即装修局部 +Z） */
export const BUILDING_FLIP_SASH_MAX_ANGLE = Math.PI / 6;

export type BuildingOpeningKind = 'door' | 'window';

/** 开合轴：'y' = 竖轴门轴铰链（门 / 隔扇窗）；'x' = 水平顶边轴（支摘窗上扇向外支起） */
export type BuildingOpeningAxis = 'x' | 'y';

/** pivot 组 userData.opening 的结构 */
export interface BuildingOpeningMeta {
  /** DecorItem.id */
  id: string;
  kind: BuildingOpeningKind;
  /** axis='y'：rotation.y = sign * open * maxAngle；axis='x'：rotation.x = sign * open * maxAngle */
  sign: number;
  /** 缺省 'y'（旧数据无该字段时按竖轴处理） */
  axis?: BuildingOpeningAxis;
  maxAngle: number;
}

/** 单扇门 / 窗的运行时开合状态（0..1） */
export interface BuildingOpeningState {
  open: number;
  openTarget: number;
}

interface OpeningHandle {
  group: THREE.Object3D;
  meta: BuildingOpeningMeta;
  /** 所属古建根（拾取时按根可见性过滤） */
  root: THREE.Object3D;
}

const states = new Map<string, BuildingOpeningState>();
let cachedVersion = -1;
let handles: OpeningHandle[] = [];

function readMeta(obj: THREE.Object3D): BuildingOpeningMeta | null {
  const raw = (obj.userData as Record<string, unknown>).opening;
  if (raw === null || typeof raw !== 'object') return null;
  const meta = raw as Partial<BuildingOpeningMeta>;
  if (typeof meta.id !== 'string') return null;
  if (meta.kind !== 'door' && meta.kind !== 'window') return null;
  if (typeof meta.sign !== 'number' || typeof meta.maxAngle !== 'number') return null;
  if (meta.axis !== undefined && meta.axis !== 'x' && meta.axis !== 'y') return null;
  return meta as BuildingOpeningMeta;
}

function applyHandle(handle: OpeningHandle, open: number): void {
  const angle = handle.meta.sign * open * handle.meta.maxAngle;
  if (handle.meta.axis === 'x') handle.group.rotation.x = angle;
  else handle.group.rotation.y = angle;
}

/** 收集当前古建里的全部门窗扇 pivot（按注册表版本缓存；刷新后立即套用已有 open 状态） */
function refreshHandles(): OpeningHandle[] {
  const version = buildingStageRegistry.getVersion();
  if (version === cachedVersion) return handles;
  cachedVersion = version;
  const next: OpeningHandle[] = [];
  for (const root of buildingStageRegistry.getRoots()) {
    root.traverse((obj) => {
      const meta = readMeta(obj);
      if (meta !== null) next.push({ group: obj, meta, root });
    });
  }
  handles = next;
  for (const handle of handles) {
    const state = states.get(handle.meta.id);
    applyHandle(handle, state !== undefined ? state.open : 0);
  }
  return handles;
}

/** 当前开合目标（0 关 / 1 开）；无记录返回 0 */
export function getBuildingOpeningOpenTarget(id: string): number {
  return states.get(id)?.openTarget ?? 0;
}

/** 读取运行时状态（测试 / 诊断用；不暴露内部 Map） */
export function getBuildingOpeningState(id: string): Readonly<BuildingOpeningState> | undefined {
  const state = states.get(id);
  return state === undefined ? undefined : { open: state.open, openTarget: state.openTarget };
}

/**
 * 设置某扇古建门窗的开合目标（0 关 / 1 开，夹取 0..1，非法值归零）。
 * 当前古建里没有该 decor id 时返回 false。
 */
export function setBuildingOpeningTarget(id: string, target: number): boolean {
  const list = refreshHandles();
  if (!list.some((handle) => handle.meta.id === id)) return false;
  const value = Math.min(1, Math.max(0, Number.isFinite(target) ? target : 0));
  let state = states.get(id);
  if (state === undefined) {
    state = { open: 0, openTarget: 0 };
    states.set(id, state);
  }
  state.openTarget = value;
  return true;
}

/**
 * 每帧把 open 向 openTarget 插值（系数 dt*10，与城市门窗 animateOpenings 同口径），
 * 并把姿态写到铰链 pivot 上；返回本帧是否有变化。无状态时零开销直接返回。
 */
export function animateBuildingOpenings(dt: number): boolean {
  const step = Math.min(1, Math.max(0, Number.isFinite(dt) ? dt : 0) * 10);
  if (step <= 0) return false;
  const list = refreshHandles();
  if (states.size === 0) return false;
  // 同一 decor id 下有多扇（两扇 / 四扇）共用一份状态：状态只推进一次，再统一写姿态
  const advanced = new Map<string, number>();
  for (const [id, state] of states) {
    const diff = state.openTarget - state.open;
    if (Math.abs(diff) < 1e-4) continue;
    state.open = Math.abs(diff) <= step ? state.openTarget : state.open + diff * step;
    advanced.set(id, state.open);
  }
  if (advanced.size === 0) return false;
  for (const handle of list) {
    const open = advanced.get(handle.meta.id);
    if (open !== undefined) applyHandle(handle, open);
  }
  return true;
}

/** 准星拾取候选：可见古建根下可见的门窗扇 pivot 组 */
export function buildingOpeningTargets(): THREE.Object3D[] {
  const out: THREE.Object3D[] = [];
  for (const handle of refreshHandles()) {
    if (handle.root.visible && handle.group.visible) out.push(handle.group);
  }
  return out;
}

/**
 * 命中对象是否属于「开合目标为开」的古建门窗扇（沿父链找 pivot 的 opening 标记）。
 * 碰撞检测据此在门开后放行该扇，让人能从门洞走进屋里。
 */
export function isOpenBuildingOpeningObject(object: THREE.Object3D): boolean {
  let current: THREE.Object3D | null = object;
  while (current !== null) {
    const meta = readMeta(current);
    if (meta !== null) {
      const state = states.get(meta.id);
      return state !== undefined && state.openTarget > 0.5;
    }
    current = current.parent;
  }
  return false;
}

/** 清空运行时开合状态并复位已知 pivot（测试隔离用） */
export function resetBuildingOpenings(): void {
  for (const handle of handles) applyHandle(handle, 0);
  states.clear();
  cachedVersion = -1;
  handles = [];
}
