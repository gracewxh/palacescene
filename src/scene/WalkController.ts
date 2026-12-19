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
}

/**
 * 计算脚下实际可踩高度：从地形底面起，取所有「高度不超过 refGroundY + STEP_UP」的
 * 楼板 / 天花板、楼梯踏步、城市表面的最大值（原版 getActualGroundY 的等价实现）。
 */
export function walkGroundAt(input: WalkGroundInput): number {
  const limit = input.refGroundY + WALK_STEP_UP;
  const wallH = input.wallHeight > 0 ? input.wallHeight : 2.5;
  let maxY = Math.max(Number.isFinite(input.terrainY) ? input.terrainY : 0, 0.02);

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
  return maxY;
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
  id: number;
}

/** 从命中对象沿父链读取 windowId / doorId（门窗组上的 id 标记） */
function interactableFromObject(object: THREE.Object3D): WalkInteractable | null {
  let current: THREE.Object3D | null = object;
  while (current) {
    const data = current.userData as Record<string, unknown>;
    if (typeof data.windowId === 'number') return { kind: 'window', id: data.windowId };
    if (typeof data.doorId === 'number') return { kind: 'door', id: data.doorId };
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
    const x = this.camera.position.x;
    const z = this.camera.position.z;
    const ref = this.camera.position.y - EYE_H;
    const ground = this.sampleGround(x, z, ref);
    this.groundY = ground;
    this.camera.position.y = ground + EYE_H;
    this.camera.updateMatrixWorld(true);
  }

  /** 退出漫游：解除锁定、清空按键、把轨道中心放到视线前方 6m */
  deactivate(): void {
    if (!this.active) return;
    this.active = false;
    this.keys.clear();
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

    // 贴地：参考脚面取「上一帧实际脚面」与「相机当前脚面」的较大值，避免楼梯边缘掉下去回不来
    const eyeFloorY = cam.position.y - EYE_H;
    const refY = Math.max(this.groundY, eyeFloorY);
    const ground = this.sampleGround(cam.position.x, cam.position.z, refY);
    this.groundY = ground;
    cam.position.y = smoothEyeY(cam.position.y, ground + EYE_H, stepDt);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.active = false;
    this.keys.clear();
    this.controls.removeEventListener('lock', this.handleLock);
    this.controls.removeEventListener('unlock', this.handleUnlock);
    this.keyTarget?.removeEventListener('keydown', this.handleKeyDown);
    this.keyTarget?.removeEventListener('keyup', this.handleKeyUp);
    if (this.controls.isLocked) this.unlock();
    this.controls.dispose();
  }

  /* ---------- 内部 ---------- */

  private readonly handleLock = (): void => {
    this.keys.clear();
    this.groundY = this.camera.position.y - EYE_H;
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
    let terrainY = 0;
    if (st.terrainMesh) {
      terrainY = heightAt(x, z, readTerrainHeights(st.terrainMesh.geometry));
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
    return walkGroundAt({
      x,
      z,
      refGroundY,
      wallHeight: useEditorStore.getState().wallHeight,
      terrainY,
      slabs,
      stairs: st.stairs,
      cityY: this.cityGroundAt(x, z, refGroundY + WALK_STEP_UP),
    });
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

  /** 收集当前可见的碰撞体：墙体网格、支柱、家具、栏杆挡板、城市模型 */
  private collectColliders(): { list: THREE.Object3D[]; city: THREE.Object3D | null } {
    const st = useSceneStore.getState();
    const list: THREE.Object3D[] = [];
    for (const wall of st.walls) {
      if (wall.mesh && wall.mesh.visible) list.push(wall.mesh);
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
    return { list, city };
  }

  /** 水平射线是否被挡住；城市模型上的近水平面（地板 / 屋顶）放行 */
  private blocked(
    origin: THREE.Vector3,
    dir: THREE.Vector3,
    colliders: { list: THREE.Object3D[]; city: THREE.Object3D | null },
  ): boolean {
    this.forwardRay.set(origin, dir);
    this.forwardRay.far = WALK_COLLIDE_DIST;
    this.forwardRay.near = 0;
    const hits = this.forwardRay.intersectObjects(colliders.list, true);
    for (const hit of hits) {
      if (
        hit.object === colliders.city ||
        (colliders.city !== null && hit.object === colliders.city)
      ) {
        if (hit.face && Math.abs(hit.face.normal.y) > CITY_FLAT_NORMAL_Y) continue;
      }
      return true;
    }
    return false;
  }
}
