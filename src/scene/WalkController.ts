/**
 * 漫游模式控制器（第一人称）：
 * - PointerLockControls 负责鼠标视角（锁定时捕获鼠标，移动鼠标转头，俯仰限幅由控件处理）；
 * - WASD 平移 + Shift 加速，EYE_H=1.65；
 * - 贴地：地形高度、楼板 / 天花板（多边形内楼梯洞口处不算板面）、楼梯逐级踏步、
 *   城市场景向下射线取面；上台阶限高 STEP_UP=0.45；
 * - 碰撞：沿移动方向在脚面上方 0.5m 水平射线检测墙体 / 支柱 / 家具 / 栏杆挡板 / 城市模型，
 *   X / Z 分轴回滚（斜着撞墙可沿墙滑动）；
 * - ESC / 退出指针锁定：回调宿主回到编辑模式；卸载时释放监听。
 *
 * 所有可变状态都是实例字段（无模块级可变变量）；纯高度计算函数单独导出便于测试。
 */
import * as THREE from 'three';
import { PointerLockControls } from 'three/addons/controls/PointerLockControls.js';
import type { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { Point2D, Stair } from '../types';
import { useSceneStore } from './sceneStore';
import { heightAt, readTerrainHeights } from '../builders/terrainBuilder';
import { EYE_H, levelBaseY, normalizeLevel, pointInPolygon } from '../builders/shared';
import { getRailingCollider } from '../builders/railingBuilder';
import { splitLStair } from '../builders/stairBuilder';
import { useEditorStore } from '../store/useEditorStore';
import { coastGroundY } from './coastGround';
import { buildingStageRegistry } from '../building/buildingStageRegistry';
import { worldAabb } from '../building/raycastCull';
import {
  buildingOpeningTargets,
  isOpenBuildingOpeningObject,
} from '../building/buildingOpenings';
import {
  poolSurfaceAt,
  riverUnderwaterAt,
  useWaterStore,
  type PoolWalkSurface,
} from '../pascalWater/waterStore';

export { EYE_H, pointInPolygon };
/** 允许直接迈上去的最大高差（米）：比一级台阶略高、远小于层高 */
export const WALK_STEP_UP = 0.45;
/** 步行 / 奔跑速度（米/秒） */
export const WALK_SPEED = 3.6;
export const WALK_RUN_SPEED = 8.5;
/** 上楼时眼睛跟随台阶的上升速度上限；下楼梯 / 掉落用更快速度落地 */
export const WALK_RISE_SPEED = 4.0;
export const WALK_FALL_SPEED = 9.0;
/** 准星可交互门窗的最大距离（米）与提示文案（原版一致） */
export const WALK_INTERACT_DIST = 2.5;
export const WALK_HINT = '点击锁定鼠标，WASD 移动，Shift 加速，可沿楼梯上下楼 · ESC 退出';
/** 海岸环境下的漫游提示：多了走下沙滩 / 潜入海中的玩法 */
export const WALK_COAST_HINT =
  '点击锁定鼠标，WASD 移动，Shift 加速 · 沿沙滩可走进海中（可潜水）· ESC 退出';

/** 碰撞检测距离（米）与射线离脚面的高度 */
const WALK_COLLIDE_DIST = 0.55;
const WALK_RAY_UP = 0.5;
/** 城市模型里近似水平的表面（地板 / 屋顶）不算挡路（与原版 CITY_HIT_FLAT_NY 一致） */
const CITY_FLAT_NORMAL_Y = 0.75;

/** PointerLockControls 的最小子集：测试可注入替身 */
export interface WalkControlsLike {
  isLocked: boolean;
  lock(): void;
  unlock(): void;
  moveForward(distance: number): void;
  moveRight(distance: number): void;
  addEventListener(type: 'lock' | 'unlock', listener: () => void): void;
  removeEventListener(type: 'lock' | 'unlock', listener: () => void): void;
  dispose(): void;
}

export interface WalkOptions {
  /** 指针锁定成功（准星保留、中央提示隐藏） */
  onLock?: () => void;
  /** 指针解锁（用户按 ESC 或浏览器退出锁定）→ 宿主应回到编辑模式 */
  onUnlock?: () => void;
  /** 测试可注入替身；缺省创建真实 PointerLockControls */
  controls?: WalkControlsLike;
  /** 键盘监听目标（缺省 window；测试可传伪事件源） */
  keyTarget?: Window | null;
}

/* =========================================================
   纯函数：地面 / 楼梯高度
   ========================================================= */

/** 直跑一侧：点投影到 a→b 段上的进度 t（0..1）与横向偏移；不在段内返回 null */
function segmentProjection(
  x: number,
  z: number,
  a: Point2D,
  b: Point2D,
): { t: number; lateral: number; length: number } | null {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const len = Math.hypot(dx, dz);
  if (len < 0.1) return null;
  const ux = dx / len;
  const uz = dz / len;
  const px = x - a.x;
  const pz = z - a.z;
  const along = px * ux + pz * uz;
  const lateral = Math.abs(px * uz - pz * ux);
  const t = along / len;
  if (t < 0 || t > 1) return null;
  return { t, lateral, length: len };
}

/**
 * 站在楼梯上的台阶顶面高度（米，世界坐标）；不在楼梯范围内返回 null。
 * - 直跑：from → to 一跑到顶，第 i 级顶面 = floorY + rise * (i + 1)；
 * - L 型：from → corner（第一跑）→ to（第二跑），平台高度按 split.steps1 分配；
 * - floorY = 该层基准 + 0.021（与 stairBuilder 的踏步顶面公式一致）。
 */
export function stairHeightAt(
  x: number,
  z: number,
  stair: Pick<Stair, 'from' | 'to' | 'corner' | 'style' | 'width' | 'steps' | 'level'>,
  wallHeight: number,
): number | null {
  const steps = Math.max(1, Math.round(stair.steps));
  const wallH = Number.isFinite(wallHeight) && wallHeight > 0 ? wallHeight : 2.5;
  const level = normalizeLevel(stair.level);
  const floorY = levelBaseY(level, wallH) + 0.021;
  const rise = wallH / steps;
  const halfW = Math.max(0.1, stair.width) / 2;

  if (stair.style === 'L') {
    const split = splitLStair({ from: stair.from, to: stair.to, corner: stair.corner, steps });
    if (split) {
      const first = segmentProjection(x, z, stair.from, split.corner);
      if (first && first.lateral <= halfW) {
        const idx = Math.min(split.steps1, Math.floor(first.t * split.steps1) + 1);
        return floorY + rise * idx;
      }
      const second = segmentProjection(x, z, split.corner, stair.to);
      if (second && second.lateral <= halfW) {
        const idx = Math.min(split.steps2, Math.floor(second.t * split.steps2) + 1);
        return floorY + rise * (split.steps1 + idx);
      }
      return null;
    }
  }

  const seg = segmentProjection(x, z, stair.from, stair.to);
  if (!seg || seg.lateral > halfW) return null;
  const idx = Math.min(steps, Math.floor(seg.t * steps) + 1);
  return floorY + rise * idx;
}

/** 楼板 / 天花板踩踏面描述 */
export interface WalkSlabSurface {
  level: number;
  polygonPts: readonly Point2D[];
  kind: 'floor' | 'ceiling';
  exists: boolean;
  /** 楼梯洞口（点落在洞内时这块板不算踩踏面） */
  holes?: readonly { polygon: readonly Point2D[] }[];
}

export interface WalkGroundInput {
  x: number;
  z: number;
  /** 上一帧实际脚面高度（与平滑后的相机高度解耦） */
  refGroundY: number;
  wallHeight: number;
  /** 地形高度（1 层地面） */
  terrainY: number;
  slabs: readonly WalkSlabSurface[];
  stairs: readonly Pick<Stair, 'from' | 'to' | 'corner' | 'style' | 'width' | 'steps' | 'level'>[];
  /** 城市射线命中的脚下高度（无命中为 null） */
  cityY: number | null;
  /** 古建射线命中的脚下高度（台基 / 踏跺，无命中为 null） */
  buildingY?: number | null;
}

/**
 * 计算脚下实际可踩高度：从地形底面起，取所有「高度不超过 refGroundY + STEP_UP」的
 * 楼板 / 天花板、楼梯踏步、城市表面的最大值（原版 getActualGroundY 的等价实现）。
 */
export function walkGroundAt(input: WalkGroundInput): number {
  const limit = input.refGroundY + WALK_STEP_UP;
  const wallH = input.wallHeight > 0 ? input.wallHeight : 2.5;
  // 高度场数值可能带 1e-16 量级的浮点误差（地形平面旋转所致），先归零再判正负
  const terrainY = Number.isFinite(input.terrainY)
    ? Math.abs(input.terrainY) < 1e-6
      ? 0
      : input.terrainY
    : 0;
  // 陆地地形保留 0.02m 的防穿地余量；海岸环境中沙滩 / 海底低于基准面，负高度原样采用
  let maxY = terrainY >= 0 ? Math.max(terrainY, 0.02) : terrainY;

  for (const slab of input.slabs) {
    if (!slab.exists) continue;
    if (!pointInPolygon(input.x, input.z, slab.polygonPts)) continue;
    // 楼梯洞口不算板面，否则人会站在洞口的板上、被托在半空
    let inHole = false;
    for (const hole of slab.holes ?? []) {
      if (pointInPolygon(input.x, input.z, hole.polygon)) {
        inHole = true;
        break;
      }
    }
    if (inHole) continue;
    const level = normalizeLevel(slab.level);
    const y =
      slab.kind === 'ceiling'
        ? levelBaseY(level, wallH) + wallH - 0.03
        : levelBaseY(level, wallH) + 0.02;
    if (y <= limit) maxY = Math.max(maxY, y);
  }

  for (const stair of input.stairs) {
    const h = stairHeightAt(input.x, input.z, stair, wallH);
    if (h !== null && h <= limit) maxY = Math.max(maxY, h);
  }

  if (input.cityY !== null && input.cityY <= limit) maxY = Math.max(maxY, input.cityY);
  const buildingY = input.buildingY ?? null;
  if (buildingY !== null && buildingY <= limit) maxY = Math.max(maxY, buildingY);
  return maxY;
}

/** 线类对象（Line2 粗线等）：raycast 依赖 camera，且不是实体，一律不参与碰撞 */
function isLineLikeObject(obj: THREE.Object3D): boolean {
  const flags = obj as unknown as Record<string, unknown>;
  return (
    flags.isLine2 === true ||
    flags.isLineSegments2 === true ||
    flags.isLineSegments === true ||
    flags.isLine === true ||
    flags.isPoints === true ||
    flags.isSprite === true
  );
}

/** 古建里可踩的分组：台基 + 踏跺 */
const BUILDING_GROUND_GROUPS = new Set(['taiming', 'steps']);
/**
 * 古建里挡人的部件分组（白名单）：台基 / 踏跺 / 柱 / 装修（门、窗、墙、栏杆）。
 * 屋面层（斗栱 / 椽 / 瓦 / 梁架）与轴线不挡人，故意不列。
 */
const BUILDING_COLLIDER_GROUPS = new Set(['taiming', 'steps', 'pillars', 'decorations']);

/** 收集节点子树里可见的真实 Mesh（跳过线类与整棵隐藏子树） */
function collectVisibleMeshes(node: THREE.Object3D, out: THREE.Mesh[]): void {
  if (!node.visible) return;
  if ((node as THREE.Mesh).isMesh && !isLineLikeObject(node)) out.push(node as THREE.Mesh);
  for (const child of node.children) collectVisibleMeshes(child, out);
}

/**
 * 收集某批分组下的 Mesh：从 root 往下找名字命中的分组（忽略 root 自身 visible——
 * 漫游切换时根可能还处于上一模式的隐藏态），并刷新一次世界矩阵。
 * 命中的分组互不嵌套，命中后不再向下找分组，直接收子树 Mesh。
 */
function collectGroupsMeshes(
  root: THREE.Object3D,
  groups: ReadonlySet<string>,
  out: Map<string, THREE.Mesh[]>,
  refreshMatrices: boolean,
): void {
  if (refreshMatrices) root.updateWorldMatrix(true, true);
  const visit = (node: THREE.Object3D, isRoot: boolean): void => {
    if (!isRoot && !node.visible) return;
    if (!isRoot && groups.has(node.name)) {
      const list = out.get(node.name);
      if (list !== undefined) collectVisibleMeshes(node, list);
      return;
    }
    for (const child of node.children) visit(child, false);
  };
  visit(root, true);
}

/** 单栋古建的漫游候选与包围盒（射线粗筛用） */
export interface BuildingWalkGroup {
  /** 该栋世界 AABB（宽松，必含真实几何）；null 表示算盒失败，粗筛时保留该栋 */
  box: THREE.Box3 | null;
  /** 可踩面：台基 + 踏跺 */
  ground: THREE.Mesh[];
  /** 挡人面：台基 + 踏跺 + 柱 + 装修 */
  colliders: THREE.Mesh[];
}

/** 古建漫游用的候选 Mesh 缓存（按注册表版本失效，避免每帧全树遍历与矩阵刷新） */
export interface BuildingWalkTargets {
  /** 可踩面：台基 + 踏跺（所有栋打平，兼容无需粗筛的调用） */
  ground: THREE.Mesh[];
  /** 挡人面：台基 + 踏跺 + 柱 + 装修（所有栋打平） */
  colliders: THREE.Mesh[];
  /** colliders 成员集（blocked 判水平面放行用） */
  colliderSet: Set<THREE.Object3D>;
  /** 按栋分组 + AABB：射线先粗筛只让穿过的栋进入精确求交 */
  groups: BuildingWalkGroup[];
}

/**
 * 一次遍历收集古建的可踩面与碰撞体（只在古建重建 / 注册表版本变化时调用）。
 * 世界矩阵在此刷新一次；漫游期间古建静态，后续每帧射线直接复用矩阵。
 */
export function collectBuildingWalkTargets(
  roots: readonly THREE.Object3D[],
): BuildingWalkTargets {
  const ground: THREE.Mesh[] = [];
  const colliders: THREE.Mesh[] = [];
  const groups: BuildingWalkGroup[] = [];
  const colliderNames = ['taiming', 'steps', 'pillars', 'decorations'] as const;
  for (const root of roots) {
    const groundBuckets = new Map<string, THREE.Mesh[]>();
    const colliderBuckets = new Map<string, THREE.Mesh[]>();
    for (const name of BUILDING_GROUND_GROUPS) groundBuckets.set(name, []);
    for (const name of BUILDING_COLLIDER_GROUPS) colliderBuckets.set(name, []);
    collectGroupsMeshes(root, BUILDING_GROUND_GROUPS, groundBuckets, true);
    collectGroupsMeshes(root, BUILDING_COLLIDER_GROUPS, colliderBuckets, false);

    const groupGround: THREE.Mesh[] = [];
    for (const name of BUILDING_GROUND_GROUPS) groupGround.push(...groundBuckets.get(name)!);
    const groupColliders: THREE.Mesh[] = [];
    // 台基/踏跺同时是碰撞体，只收一份避免重复
    for (const name of colliderNames) groupColliders.push(...colliderBuckets.get(name)!);
    ground.push(...groupGround);
    colliders.push(...groupColliders);

    // 该栋世界 AABB：宽松盒必含真实几何，射线不交即可整栋跳过；
    // 算盒失败（罕见自定义几何）时记 null，粗筛保留该栋，绝不漏命中。
    let box: THREE.Box3 | null = null;
    try {
      const computed = worldAabb(root);
      if (!computed.isEmpty()) box = computed;
    } catch {
      box = null;
    }
    groups.push({ box, ground: groupGround, colliders: groupColliders });
  }
  return { ground, colliders, colliderSet: new Set(colliders), groups };
}

/**
 * 古建脚下高度：从「可迈上限 + 余量」向下打射线，取第一个不高于上限的命中面。
 * 古建 root 已 Y-up（台基顶 = platform_height，踏跺逐级顶面 = STEP_GROUND_BORDER + stepH×i），
 * 且 rec.location / rotationY 与组合实例变换都在 Object3D 世界矩阵里，射线自动处理，
 * 无需复刻坐标链。屋顶 / 柱顶等高于上限的面被跳过，与城市模型同口径。
 *
 * 只对真实 Mesh 做射线：古建里含 Line2（柱网轴线 / 翼角定位线），它虽是 isMesh，
 * 但 raycast 要求 raycaster.camera，混入会抛异常打断漫游帧循环。
 *
 * 漫游热路径请用 `buildingGroundAtTargets`（候选 `targets.ground` 已缓存）；
 * 本函数保留给纯函数 / 测试调用，内部现收现算。
 */
export function buildingGroundAt(
  x: number,
  z: number,
  limit: number,
  roots: readonly THREE.Object3D[],
  ray: THREE.Raycaster = new THREE.Raycaster(),
): number | null {
  const targets: THREE.Mesh[] = [];
  for (const root of roots) {
    if (!root.visible) continue;
    root.updateWorldMatrix(true, true);
    collectVisibleMeshes(root, targets);
  }
  return buildingGroundAtTargets(x, z, limit, targets, ray);
}

const GROUND_DOWN = new THREE.Vector3(0, -1, 0);
const groundRayOrigin = new THREE.Vector3();

/** 在给定候选 Mesh 上求脚下可踩面高度（热路径：复用 target 数组与射线，不刷新矩阵） */
export function buildingGroundAtTargets(
  x: number,
  z: number,
  limit: number,
  targets: THREE.Object3D[],
  ray: THREE.Raycaster = new THREE.Raycaster(),
): number | null {
  if (targets.length === 0) return null;
  groundRayOrigin.set(x, limit + 0.6, z);
  ray.set(groundRayOrigin, GROUND_DOWN);
  ray.far = 80;
  ray.near = 0;
  const hits = ray.intersectObjects(targets, false);
  for (const hit of hits) {
    if (hit.point.y <= limit + 1e-6) return hit.point.y;
  }
  return null;
}

/**
 * 射线粗筛：把「穿过的栋」的候选 Mesh 收集进 out（复用数组，减少 GC）。
 * AABB 宽松必含真实几何，射线不交的栋绝无命中，跳过不改变结果。
 * box === null / 空盒（算盒失败或空栋）一律保留，绝不漏命中。
 */
export function collectRayHitGroups(
  groups: readonly BuildingWalkGroup[],
  ray: THREE.Ray,
  pick: (group: BuildingWalkGroup) => readonly THREE.Object3D[],
  out: THREE.Object3D[],
): THREE.Object3D[] {
  out.length = 0;
  for (const group of groups) {
    if (group.box !== null && !group.box.isEmpty() && !ray.intersectsBox(group.box)) continue;
    for (const mesh of pick(group)) out.push(mesh);
  }
  return out;
}

/**
 * 古建脚下高度（热路径：按栋 AABB 粗筛后只对穿过的栋求交）。
 * 脚下射线垂直向下，与精确求交用同一条 ray 做粗筛，命中结果不变。
 */
export function buildingGroundAtGroups(
  x: number,
  z: number,
  limit: number,
  targets: BuildingWalkTargets,
  ray: THREE.Raycaster,
  scratch: THREE.Object3D[],
): number | null {
  if (targets.groups.length === 0) return null;
  groundRayOrigin.set(x, limit + 0.6, z);
  ray.set(groundRayOrigin, GROUND_DOWN);
  ray.far = 80;
  ray.near = 0;
  const candidates = collectRayHitGroups(targets.groups, ray.ray, (g) => g.ground, scratch);
  if (candidates.length === 0) return null;
  const hits = ray.intersectObjects(candidates, false);
  for (const hit of hits) {
    if (hit.point.y <= limit + 1e-6) return hit.point.y;
  }
  return null;
}

/**
 * 收集古建里可挡人的真实 Mesh：只取白名单分组下的可见 Mesh，排除线类与屋面层。
 * 保留给诊断 / 测试；漫游热路径用 `collectBuildingWalkTargets` 缓存结果。
 */
export function collectBuildingColliderMeshes(roots: readonly THREE.Object3D[]): THREE.Mesh[] {
  return collectBuildingWalkTargets(roots.filter((root) => root.visible)).colliders;
}

/**
 * 人工湖入水后的眼高：脚面低于水面时，视线降到水面下约 0.28m（不小于 0.5m），
 * 使 1.5m 深的人工湖也能真正「走到水下」而不是眼睛露在水面上方。
 */
export function walkEyeHeightAt(
  x: number,
  z: number,
  groundY: number,
  poolSurfaces: Readonly<Record<string, PoolWalkSurface>>,
): number {
  const pool = poolSurfaceAt(x, z, poolSurfaces);
  const surfaceY = pool
    ? pool.surfaceY
    : riverUnderwaterAt(x, groundY + 0.01, z, useWaterStore.getState())?.surfaceY ?? null;
  if (surfaceY === null) return EYE_H;
  const depth = surfaceY - groundY;
  if (depth <= 0.12) return EYE_H;
  const swimEye = Math.max(0.5, Math.min(EYE_H, depth - 0.28));
  const t = Math.min(1, Math.max(0, (depth - 0.12) / 0.43));
  const smooth = t * t * (3 - 2 * t);
  return EYE_H + (swimEye - EYE_H) * smooth;
}

/** 按上升 / 下降最大速度把当前眼高推向目标眼高（帧间平滑，避免楼梯上瞬跳） */
export function smoothEyeY(currentEyeY: number, targetEyeY: number, dt: number): number {
  const diff = targetEyeY - currentEyeY;
  const step = (diff >= 0 ? WALK_RISE_SPEED : WALK_FALL_SPEED) * dt;
  if (Math.abs(diff) <= step) return targetEyeY;
  return currentEyeY + Math.sign(diff) * step;
}

/* =========================================================
   控制器
   ========================================================= */

/** 准星指向的可交互门窗（E 键开合） */
export interface WalkInteractable {
  kind: 'window' | 'door';
  /** 城市门窗为数字 id；古建装修门窗扇为 DecorItem.id（字符串） */
  id: number | string;
}

/**
 * Build 菜单放置的门扇（doorPanel 代理盒）是否处于「开合目标为开」。
 * 与古建门扇同口径：openTarget > 0.5 即放行，让人能从门洞走进屋里；关门则挡人。
 */
export function isOpenSceneDoorPanel(object: THREE.Object3D): boolean {
  if (object.userData.doorPanel !== true) return false;
  let current: THREE.Object3D | null = object;
  while (current) {
    const data = current.userData as Record<string, unknown>;
    if (typeof data.doorId === 'number') {
      for (const wall of useSceneStore.getState().walls) {
        const door = wall.doors.find((d) => d.id === data.doorId);
        if (door) return door.openTarget > 0.5;
      }
      return false;
    }
    current = current.parent;
  }
  return false;
}

/** 从命中对象沿父链读取 windowId / doorId（门窗组上的 id 标记；古建扇上为字符串） */
function interactableFromObject(object: THREE.Object3D): WalkInteractable | null {
  let current: THREE.Object3D | null = object;
  while (current) {
    const data = current.userData as Record<string, unknown>;
    if (typeof data.windowId === 'number' || typeof data.windowId === 'string') {
      return { kind: 'window', id: data.windowId };
    }
    if (typeof data.doorId === 'number' || typeof data.doorId === 'string') {
      return { kind: 'door', id: data.doorId };
    }
    current = current.parent;
  }
  return null;
}

/**
 * 准星射线拾取：从相机沿视线 2.5m 打当前可见的门窗对象。
 * ray 传入复用实例（控制器每帧调用），不传则新建（测试用）。
 */
export function pickWalkInteractable(
  camera: THREE.Camera,
  ray: THREE.Raycaster = new THREE.Raycaster(),
): WalkInteractable | null {
  const st = useSceneStore.getState();
  const targets: THREE.Object3D[] = [];
  for (const wall of st.walls) {
    for (const win of wall.windows) {
      if (win.object && win.object.visible) targets.push(win.object);
    }
    for (const door of wall.doors) {
      if (door.object && door.object.visible) targets.push(door.object);
    }
  }
  // 古建门窗扇（可见古建根下的铰链 pivot；pivot 上带字符串 doorId / windowId）
  for (const group of buildingOpeningTargets()) targets.push(group);
  if (targets.length === 0) return null;
  // 每帧渲染前世界矩阵可能尚未更新（只拾取门窗这几个对象，刷新很便宜）
  for (const target of targets) target.updateWorldMatrix(true, true);
  const dir = camera.getWorldDirection(new THREE.Vector3());
  ray.set(camera.position, dir);
  ray.near = 0;
  ray.far = WALK_INTERACT_DIST;
  const hits = ray.intersectObjects(targets, true);
  for (const hit of hits) {
    const found = interactableFromObject(hit.object);
    if (found) return found;
  }
  return null;
}

/** 指针锁定 / 漫游键盘监听目标的最小事件子集 */
interface KeyLikeEvent {
  readonly code?: string;
  readonly key?: string;
  repeat?: boolean;
  preventDefault?(): void;
}

interface KeyTargetLike {
  addEventListener(type: 'keydown' | 'keyup', listener: (event: KeyLikeEvent) => void): void;
  removeEventListener(type: 'keydown' | 'keyup', listener: (event: KeyLikeEvent) => void): void;
}

export class WalkController {
  private readonly camera: THREE.PerspectiveCamera;
  private readonly domElement: HTMLCanvasElement;
  private readonly orbit: OrbitControls;
  private readonly controls: WalkControlsLike;
  private readonly keyTarget: KeyTargetLike | null;
  private readonly onLock: (() => void) | undefined;
  private readonly onUnlock: (() => void) | undefined;
  private readonly keys = new Set<string>();
  private active = false;
  private groundY = 0;
  private disposed = false;

  private readonly downRay = new THREE.Raycaster();
  private readonly forwardRay = new THREE.Raycaster();
  private readonly interactRay = new THREE.Raycaster();
  private readonly rayDir = new THREE.Vector3();
  /** 进入漫游时被隐藏的柱网轴线组（退出时按原 visible 恢复） */
  private readonly hiddenAxes = new Map<THREE.Object3D, boolean>();
  /** 古建候选 Mesh 缓存（按 buildingStageRegistry 版本失效，避免每帧全树遍历） */
  private buildingTargets: BuildingWalkTargets = {
    ground: [],
    colliders: [],
    colliderSet: new Set(),
    groups: [],
  };
  private buildingTargetsVersion = -1;
  /** 每帧复用碰撞体数组，减少 GC */
  private readonly colliderList: THREE.Object3D[] = [];
  /** 每帧复用的射线粗筛缓冲（脚下 / 碰撞各一份，避免时序复用踩踏） */
  private readonly groundScratch: THREE.Object3D[] = [];
  private readonly blockedScratch: THREE.Object3D[] = [];
  private readonly blockedTargets: THREE.Object3D[] = [];

  constructor(
    camera: THREE.PerspectiveCamera,
    domElement: HTMLCanvasElement,
    orbit: OrbitControls,
    options: WalkOptions = {},
  ) {
    this.camera = camera;
    this.domElement = domElement;
    this.orbit = orbit;
    this.onLock = options.onLock;
    this.onUnlock = options.onUnlock;
    this.controls = options.controls ?? new PointerLockControls(camera, domElement);
    const target =
      options.keyTarget !== undefined
        ? options.keyTarget
        : typeof window !== 'undefined'
          ? window
          : null;
    this.keyTarget = target as unknown as KeyTargetLike | null;

    this.controls.addEventListener('lock', this.handleLock);
    this.controls.addEventListener('unlock', this.handleUnlock);
    this.keyTarget?.addEventListener('keydown', this.handleKeyDown);
    this.keyTarget?.addEventListener('keyup', this.handleKeyUp);
  }

  isActive(): boolean {
    return this.active;
  }

  isLocked(): boolean {
    return this.controls.isLocked === true;
  }

  /** 进入漫游：清空按键，把相机贴到脚下地面 + EYE_H（避免从轨道视角高空坠落） */
  activate(): void {
    if (this.disposed || this.active) return;
    this.active = true;
    this.keys.clear();
    // 漫游期间轨道相机让位（每帧不再 update，避免把第一人称朝向拽回轨道目标）
    this.orbit.enabled = false;
    this.hidePillarAxes();
    const x = this.camera.position.x;
    const z = this.camera.position.z;
    const ref = this.camera.position.y - EYE_H;
    const ground = this.sampleGround(x, z, ref);
    this.groundY = ground;
    this.camera.position.y = ground + this.eyeHeightAt(x, z, ground);
    this.camera.updateMatrixWorld(true);
  }

  /** 退出漫游：解除锁定、清空按键、把轨道中心放到视线前方 6m */
  deactivate(): void {
    if (!this.active) return;
    this.active = false;
    this.keys.clear();
    this.restorePillarAxes();
    if (this.controls.isLocked) this.unlock();
    const forward = new THREE.Vector3();
    this.camera.getWorldDirection(forward);
    this.orbit.target.copy(this.camera.position).addScaledVector(forward, 6);
    this.orbit.enabled = true;
    this.orbit.update();
  }

  /** 请求锁定鼠标（只能在用户手势里调用；无 Pointer Lock API 的环境静默忽略） */
  lock(): void {
    if (!this.active || this.disposed) return;
    if (typeof this.domElement.requestPointerLock !== 'function') return;
    this.controls.lock();
  }

  unlock(): void {
    if (typeof document !== 'undefined' && typeof document.exitPointerLock !== 'function') {
      // 非浏览器 / 测试环境无指针锁定 API：直接按解锁处理
      this.handleUnlock();
      return;
    }
    this.controls.unlock();
  }

  /** 当前准星指向的可交互门窗（供 HUD 提示与 E 键开合） */
  pickInteractable(): WalkInteractable | null {
    if (!this.active || !this.controls.isLocked) return null;
    return pickWalkInteractable(this.camera, this.interactRay);
  }

  /** 每帧推进：只有激活且处于指针锁定时才移动 */
  update(dt: number): void {
    if (!this.active || this.disposed || !this.controls.isLocked) return;
    const stepDt = Math.min(Math.max(dt, 0), 0.05);
    if (stepDt <= 0) return;

    const cam = this.camera;
    cam.updateMatrixWorld(true);

    const running = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight');
    const speed = running ? WALK_RUN_SPEED : WALK_SPEED;
    const dist = speed * stepDt;

    const prevX = cam.position.x;
    const prevZ = cam.position.z;
    if (this.keys.has('KeyW')) this.controls.moveForward(dist);
    if (this.keys.has('KeyS')) this.controls.moveForward(-dist);
    if (this.keys.has('KeyA')) this.controls.moveRight(-dist);
    if (this.keys.has('KeyD')) this.controls.moveRight(dist);

    // 碰撞：按轴回滚，斜着撞墙仍可沿另一个轴滑动
    const dx = cam.position.x - prevX;
    const dz = cam.position.z - prevZ;
    cam.position.x = prevX;
    cam.position.z = prevZ;

    // 原地不动（仅转头）时不收集碰撞体，省掉整轮遍历与射线
    if (Math.abs(dx) > 1e-6 || Math.abs(dz) > 1e-6) {
      const colliders = this.collectColliders();
      if (colliders.list.length > 0) {
        const rayY = cam.position.y - EYE_H + WALK_RAY_UP;
        if (Math.abs(dx) > 1e-6) {
          const testX = prevX + dx;
          const origin = new THREE.Vector3(testX, rayY, prevZ);
          this.rayDir.set(Math.sign(dx), 0, 0);
          if (!this.blocked(origin, this.rayDir, colliders)) cam.position.x = testX;
        }
        if (Math.abs(dz) > 1e-6) {
          const testZ = prevZ + dz;
          const origin = new THREE.Vector3(cam.position.x, rayY, testZ);
          this.rayDir.set(0, 0, Math.sign(dz));
          if (!this.blocked(origin, this.rayDir, colliders)) cam.position.z = testZ;
        }
      } else {
        cam.position.x = prevX + dx;
        cam.position.z = prevZ + dz;
      }
    }

    // 贴地：参考脚面取「上一帧实际脚面」与「相机当前脚面」的较大值，避免楼梯边缘掉下去回不来
    const eyeFloorY = cam.position.y - EYE_H;
    const refY = Math.max(this.groundY, eyeFloorY);
    const ground = this.sampleGround(cam.position.x, cam.position.z, refY);
    this.groundY = ground;
    const eyeH = this.eyeHeightAt(cam.position.x, cam.position.z, ground);
    cam.position.y = smoothEyeY(cam.position.y, ground + eyeH, stepDt);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.active = false;
    this.keys.clear();
    this.restorePillarAxes();
    this.controls.removeEventListener('lock', this.handleLock);
    this.controls.removeEventListener('unlock', this.handleUnlock);
    this.keyTarget?.removeEventListener('keydown', this.handleKeyDown);
    this.keyTarget?.removeEventListener('keyup', this.handleKeyUp);
    if (this.controls.isLocked) this.unlock();
    this.controls.dispose();
  }

  /* ---------- 内部 ---------- */

  /** 进入漫游：隐藏所有古建根下的柱网轴线（pillar.axes），保存原 visible */
  private hidePillarAxes(): void {
    this.hiddenAxes.clear();
    for (const root of buildingStageRegistry.getRoots()) {
      root.traverse((obj) => {
        if (obj.name !== 'pillar.axes' || !obj.visible) return;
        this.hiddenAxes.set(obj, true);
        obj.visible = false;
      });
    }
  }

  /** 退出漫游：把进入时隐藏的轴线恢复原状态 */
  private restorePillarAxes(): void {
    for (const [obj] of this.hiddenAxes) obj.visible = true;
    this.hiddenAxes.clear();
  }

  private readonly handleLock = (): void => {
    this.keys.clear();
    this.groundY = this.sampleGround(
      this.camera.position.x,
      this.camera.position.z,
      this.groundY,
    );
    this.onLock?.();
  };

  private readonly handleUnlock = (): void => {
    if (!this.active || this.disposed) return;
    this.keys.clear();
    this.onUnlock?.();
  };

  private readonly handleKeyDown = (event: KeyLikeEvent): void => {
    if (!this.active) return;
    if (event.code) this.keys.add(event.code);
  };

  private readonly handleKeyUp = (event: KeyLikeEvent): void => {
    if (event.code) this.keys.delete(event.code);
  };

  /** 读取场景 store 的当前地面数据，计算脚下踩踏面 */
  private sampleGround(x: number, z: number, refGroundY: number): number {
    const st = useSceneStore.getState();
    const ed = useEditorStore.getState();
    let terrainY = 0;
    if (st.terrainMesh) {
      const heights = readTerrainHeights(st.terrainMesh.geometry);
      // 环境「海洋」开关开启时：地形外圈是向海床倾斜的沙滩裙边，走出来就能下水
      const seaOn = ed.environmentEnabled && ed.coastParams.oceanEnabled === true;
      terrainY = seaOn ? coastGroundY(x, z, heights) : heightAt(x, z, heights);
    }
    const slabs: WalkSlabSurface[] = st.slabs.map((slab) => ({
      level: slab.level,
      polygonPts: slab.polygonPts,
      kind: 'floor',
      exists: true,
      holes: slab.floorHoles,
    }));
    for (const slab of st.slabs) {
      if (!slab.ceilExists) continue;
      slabs.push({
        level: slab.level,
        polygonPts: slab.polygonPts,
        kind: 'ceiling',
        exists: true,
        holes: slab.ceilHoles,
      });
    }
    const limit = refGroundY + WALK_STEP_UP;
    return walkGroundAt({
      x,
      z,
      refGroundY,
      wallHeight: useEditorStore.getState().wallHeight,
      terrainY,
      slabs,
      stairs: st.stairs,
      cityY: this.cityGroundAt(x, z, limit),
      // 按栋 AABB 粗筛：脚下射线只打穿过的栋，命中结果不变
      buildingY: buildingGroundAtGroups(
        x,
        z,
        limit,
        this.syncBuildingTargets(),
        this.downRay,
        this.groundScratch,
      ),
    });
  }

  /** 当前落脚点的眼高：进入人工湖水面以下时压低视线，让相机真正潜入水下 */
  private eyeHeightAt(x: number, z: number, groundY: number): number {
    return walkEyeHeightAt(x, z, groundY, useWaterStore.getState().poolSurfaces);
  }

  /** 同步古建漫游候选（古建根重建时注册表版本 +1，只在此时重建缓存） */
  private syncBuildingTargets(): BuildingWalkTargets {
    const version = buildingStageRegistry.getVersion();
    if (version !== this.buildingTargetsVersion) {
      this.buildingTargets = collectBuildingWalkTargets(buildingStageRegistry.getRoots());
      this.buildingTargetsVersion = version;
    }
    return this.buildingTargets;
  }

  /** 城市模型：从「可迈上限高上方一点」向下打射线，取第一个不高于限高的表面 */
  private cityGroundAt(x: number, z: number, limit: number): number | null {
    const city = useSceneStore.getState().cityObject;
    if (!city) return null;
    const originY = limit + 0.6;
    this.downRay.set(new THREE.Vector3(x, originY, z), new THREE.Vector3(0, -1, 0));
    this.downRay.far = 80;
    this.downRay.near = 0;
    const hits = this.downRay.intersectObject(city, true);
    for (const hit of hits) {
      if (hit.point.y <= limit + 1e-6) return hit.point.y;
    }
    return null;
  }

  /** 收集当前可见的碰撞体：墙体网格、支柱、家具、栏杆挡板、城市模型、古建缓存 */
  private collectColliders(): WalkColliders {
    const st = useSceneStore.getState();
    const list = this.colliderList;
    list.length = 0;
    // 古建：白名单分组的真实 Mesh（台基 / 踏跺 / 柱 / 装修），缓存按注册表版本复用
    const targets = this.syncBuildingTargets();
    for (const mesh of targets.colliders) list.push(mesh);
    for (const wall of st.walls) {
      if (wall.mesh && wall.mesh.visible) list.push(wall.mesh);
      // Build 菜单的门：墙洞已 CSG 挖空，门扇（含不可见代理盒）才是关门时的挡人面
      for (const door of wall.doors) {
        if (!door.object || !door.object.visible) continue;
        // 门对象经 position / rotation 定位，射线求交依赖 matrixWorld；
        // 无渲染帧（如测试 / 刚放置）时刷新一次，避免其停在原点误挡路。
        door.object.updateWorldMatrix(true, true);
        list.push(door.object);
      }
    }
    for (const pillar of st.pillars) {
      if (pillar.object && pillar.object.visible) list.push(pillar.object);
    }
    for (const item of st.items) {
      if (item.object && item.object.visible) list.push(item.object);
    }
    for (const railing of st.railings) {
      if (!railing.object || !railing.object.visible) continue;
      const collider = getRailingCollider(railing.object);
      if (collider) list.push(collider);
    }
    const city = st.cityObject;
    if (city) list.push(city);
    return { list, city, buildingMeshes: targets.colliderSet, buildingGroups: targets.groups };
  }

  /** 水平射线是否被挡住；城市与古建台基 / 踏跺上的近水平面（地板 / 屋顶）放行 */
  private blocked(origin: THREE.Vector3, dir: THREE.Vector3, colliders: WalkColliders): boolean {
    this.forwardRay.set(origin, dir);
    this.forwardRay.far = WALK_COLLIDE_DIST;
    this.forwardRay.near = 0;
    // 古建碰撞体按栋 AABB 粗筛：只对射线穿过的栋求交；场景墙 / 家具 / 城市数量少，全量带上。
    const targets = this.blockedTargets;
    targets.length = 0;
    collectRayHitGroups(
      colliders.buildingGroups,
      this.forwardRay.ray,
      (group) => group.colliders,
      this.blockedScratch,
    );
    for (const mesh of this.blockedScratch) targets.push(mesh);
    for (const mesh of colliders.list) {
      // list 里已含古建碰撞体，按 buildingMeshes 去重，场景对象才追加
      if (!colliders.buildingMeshes.has(mesh)) targets.push(mesh);
    }
    const hits = this.forwardRay.intersectObjects(targets, true);
    for (const hit of hits) {
      // 古建门扇 / 窗扇已打开（开合目标为开）时该扇放行，让人能从门洞走进屋里
      if (colliders.buildingMeshes.has(hit.object) && isOpenBuildingOpeningObject(hit.object)) {
        continue;
      }
      // Build 菜单的门扇：关门挡人，打开（openTarget > 0.5）时放行
      if (isOpenSceneDoorPanel(hit.object)) continue;
      // 城市模型与古建台基 / 踏跺的水平面不算墙，否则人上台阶会被自己脚下挡住
      if (hit.object === colliders.city || colliders.buildingMeshes.has(hit.object)) {
        if (hit.face && Math.abs(hit.face.normal.y) > CITY_FLAT_NORMAL_Y) continue;
      }
      return true;
    }
    return false;
  }
}

/** 单帧碰撞候选：古建缓存 + 场景动态碰撞体 */
interface WalkColliders {
  list: THREE.Object3D[];
  city: THREE.Object3D | null;
  buildingMeshes: Set<THREE.Object3D>;
  /** 古建按栋分组（含 AABB），供 blocked 粗筛 */
  buildingGroups: readonly BuildingWalkGroup[];
}
