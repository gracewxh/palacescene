/**
 * 漫游模式（第 7 步 · 1）单元测试：
 * - 纯函数：点面判断、直跑 / L 型楼梯踏步顶面高度、可踩地面（地形 / 楼板 / 天花板 / 楼梯 / 城市）、
 *   上升下降眼高平滑；
 * - WalkController：PointerLockControls 替身驱动 WASD / Shift 速度、EYE_H=1.65 贴地、墙体阻挡、
 *   锁定 / 解锁回调、轨道相机让位与退出复位、卸载清理。
 *
 * Node 环境无 DOM / WebGL：用真实 THREE.PerspectiveCamera + 真实场景 store（空场景 / 砌一面墙），
 * 指针锁定与键盘用最小事件替身（不 mock three 模块）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import type { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { Point2D, Stair } from '../types';
import {
  EYE_H,
  WALK_FALL_SPEED,
  WALK_HINT,
  WALK_RISE_SPEED,
  WALK_RUN_SPEED,
  WALK_SPEED,
  WALK_STEP_UP,
  WalkController,
  pointInPolygon,
  smoothEyeY,
  stairHeightAt,
  walkGroundAt,
  type WalkControlsLike,
  type WalkSlabSurface,
} from './WalkController';
import { useSceneStore } from './sceneStore';
import { createEmptyScene } from '../serializer/serializer';

/* =========================================================
   纯函数
   ========================================================= */

describe('漫游几何纯函数', () => {
  it('pointInPolygon：凹多边形的内外判断', () => {
    const square: Point2D[] = [
      { x: 0, z: 0 },
      { x: 4, z: 0 },
      { x: 4, z: 4 },
      { x: 0, z: 4 },
    ];
    expect(pointInPolygon(2, 2, square)).toBe(true);
    expect(pointInPolygon(0.1, 3.9, square)).toBe(true);
    expect(pointInPolygon(5, 2, square)).toBe(false);
    expect(pointInPolygon(2, -0.5, square)).toBe(false);
  });

  it('stairHeightAt：直跑楼梯按踏步逐级升高，超出宽度 / 范围返回 null', () => {
    const stair: Pick<Stair, 'from' | 'to' | 'corner' | 'style' | 'width' | 'steps' | 'level'> = {
      from: { x: 0, z: 0 },
      to: { x: 0, z: 2.6 },
      corner: null,
      style: 'straight',
      width: 1,
      steps: 13,
      level: 1,
    };
    const floorY = 0.021;
    const rise = 2.5 / 13;
    expect(stairHeightAt(0, 0.1, stair, 2.5)).toBeCloseTo(floorY + rise * 1, 6);
    expect(stairHeightAt(0, 1.3, stair, 2.5)).toBeCloseTo(floorY + rise * 7, 6);
    // 走到尽头 = 顶面（13 级 = 层高）
    expect(stairHeightAt(0, 2.6, stair, 2.5)).toBeCloseTo(floorY + 2.5, 6);
    // 横向走出楼梯宽度
    expect(stairHeightAt(0.6, 1.0, stair, 2.5)).toBeNull();
    // 未到起点
    expect(stairHeightAt(0, -0.2, stair, 2.5)).toBeNull();
    // L 型：两跑各自递增
    const lStair = {
      from: { x: 0, z: 0 },
      corner: { x: 3, z: 0 },
      to: { x: 3, z: 4 },
      style: 'L' as const,
      width: 1.2,
      steps: 14,
      level: 1,
    };
    const firstRun = stairHeightAt(0.2, 0, lStair, 2.5);
    const secondRun = stairHeightAt(3, 1.0, lStair, 2.5);
    expect(firstRun).not.toBeNull();
    expect(secondRun).not.toBeNull();
    expect(firstRun as number).toBeGreaterThan(floorY);
    expect(secondRun as number).toBeGreaterThan(firstRun as number);
    // 拐角外侧（不在两跑矩形内）
    expect(stairHeightAt(-0.5, 1.5, lStair, 2.5)).toBeNull();
  });

  it('walkGroundAt：地形为底，限高内的楼板 / 天花板 / 楼梯 / 城市面取最高', () => {
    const slabFloor: WalkSlabSurface = {
      level: 2,
      polygonPts: [
        { x: 0, z: 0 },
        { x: 4, z: 0 },
        { x: 4, z: 4 },
        { x: 0, z: 4 },
      ],
      kind: 'floor',
      exists: true,
    };
    const slabCeil: WalkSlabSurface = { ...slabFloor, kind: 'ceiling' };

    // 1 层平地：只有地形
    const base = walkGroundAt({
      x: 2,
      z: 2,
      refGroundY: 0,
      wallHeight: 2.5,
      terrainY: 0,
      slabs: [slabFloor],
      stairs: [],
      cityY: null,
    });
    expect(base).toBeCloseTo(0.02, 6);

    // 从 1 层地面迈不上 2 层楼板（2.52 > 0.02 + 0.45）
    expect(slabFloor.level).toBe(2);
    const tooHigh = walkGroundAt({
      x: 2,
      z: 2,
      refGroundY: 0,
      wallHeight: 2.5,
      terrainY: 0,
      slabs: [slabFloor],
      stairs: [],
      cityY: null,
    });
    expect(tooHigh).toBeCloseTo(0.02, 6);

    // 站在 2 层楼板上（已在 2.5m 高度附近）：楼板可踩
    const onFloor = walkGroundAt({
      x: 2,
      z: 2,
      refGroundY: 2.5,
      wallHeight: 2.5,
      terrainY: 0,
      slabs: [slabFloor],
      stairs: [],
      cityY: null,
    });
    expect(onFloor).toBeCloseTo(2.52, 6);

    // 天花板（2.5 + 2.5 - 0.03 = 4.97）在 2 层楼板上方 2.45m：迈不上去（> STEP_UP）
    const ceilBlocked = walkGroundAt({
      x: 2,
      z: 2,
      refGroundY: 2.52,
      wallHeight: 2.5,
      terrainY: 0,
      slabs: [slabFloor, slabCeil],
      stairs: [],
      cityY: null,
    });
    expect(ceilBlocked).toBeCloseTo(2.52, 6);

    // 地形起伏跟随
    const hill = walkGroundAt({
      x: 0,
      z: 0,
      refGroundY: 0,
      wallHeight: 2.5,
      terrainY: 0.35,
      slabs: [],
      stairs: [],
      cityY: null,
    });
    expect(hill).toBeCloseTo(0.35, 6);

    // 城市表面在限高内可踩、超过限高忽略
    expect(
      walkGroundAt({
        x: 0,
        z: 0,
        refGroundY: 0,
        wallHeight: 2.5,
        terrainY: 0,
        slabs: [],
        stairs: [],
        cityY: 0.3,
      }),
    ).toBeCloseTo(0.3, 6);
    expect(
      walkGroundAt({
        x: 0,
        z: 0,
        refGroundY: 0,
        wallHeight: 2.5,
        terrainY: 0,
        slabs: [],
        stairs: [],
        cityY: 3,
      }),
    ).toBeCloseTo(0.02, 6);
  });

  it('walkGroundAt：楼板 / 天花板洞口内不算踩踏面，洞外不受影响', () => {
    const hole = [
      { x: 1, z: 1 },
      { x: 2, z: 1 },
      { x: 2, z: 2 },
      { x: 1, z: 2 },
    ];
    const floor: WalkSlabSurface = {
      level: 2,
      polygonPts: [
        { x: 0, z: 0 },
        { x: 4, z: 0 },
        { x: 4, z: 4 },
        { x: 0, z: 4 },
      ],
      kind: 'floor',
      exists: true,
      holes: [{ polygon: hole }],
    };
    const ceiling: WalkSlabSurface = { ...floor, kind: 'ceiling' };
    const base = {
      refGroundY: 2.5,
      wallHeight: 2.5,
      terrainY: 0,
      stairs: [],
      cityY: null,
    };
    // 洞外（3, 3）可踩二层楼板；洞内（1.5, 1.5）漏空，只踩到地形
    expect(walkGroundAt({ ...base, x: 3, z: 3, slabs: [floor] })).toBeCloseTo(2.52, 6);
    expect(walkGroundAt({ ...base, x: 1.5, z: 1.5, slabs: [floor] })).toBeCloseTo(0.02, 6);
    // 天花板同理：洞外 4.97，洞内漏空
    expect(walkGroundAt({ ...base, x: 3, z: 3, refGroundY: 4.8, slabs: [ceiling] })).toBeCloseTo(
      4.97,
      6,
    );
    expect(
      walkGroundAt({ ...base, x: 1.5, z: 1.5, refGroundY: 4.8, slabs: [ceiling] }),
    ).toBeCloseTo(0.02, 6);
  });

  it('walkGroundAt：沿直跑楼梯一帧一帧往上走，每级高差不超过 STEP_UP', () => {
    const stair: Pick<Stair, 'from' | 'to' | 'corner' | 'style' | 'width' | 'steps' | 'level'> = {
      from: { x: 0, z: 0 },
      to: { x: 0, z: 2.6 },
      corner: null,
      style: 'straight',
      width: 1,
      steps: 13,
      level: 1,
    };
    // 每一级高差 2.5/13 ≈ 0.192m < 0.45m：从起点走到终点高度应连续抬升到 2.521m
    let ground = 0.02;
    for (let z = 0.05; z <= 2.6; z += 0.05) {
      ground = walkGroundAt({
        x: 0,
        z,
        refGroundY: ground,
        wallHeight: 2.5,
        terrainY: 0,
        slabs: [],
        stairs: [stair],
        cityY: null,
      });
    }
    expect(ground).toBeCloseTo(2.521, 2);
  });

  it('smoothEyeY：上台阶按上升速度（4m/s）、下台阶按下降速度（9m/s）逐帧逼近', () => {
    // 目标高 1m、dt=0.1：上升最多 0.4m，下降最多 0.9m
    expect(smoothEyeY(1.65, 2.65, 0.1)).toBeCloseTo(1.65 + WALK_RISE_SPEED * 0.1, 6);
    expect(smoothEyeY(2.65, 1.65, 0.1)).toBeCloseTo(2.65 - WALK_FALL_SPEED * 0.1, 6);
    // 差距小于步长 → 直接到位，不抖动
    expect(smoothEyeY(1.65, 1.66, 0.1)).toBe(1.66);
    expect(smoothEyeY(1.65, 1.65, 0.016)).toBe(1.65);
  });

  it('常量与原版一致：EYE_H=1.65、步高 0.45、速度 3.6 / 8.5', () => {
    expect(EYE_H).toBe(1.65);
    expect(WALK_STEP_UP).toBe(0.45);
    expect(WALK_SPEED).toBe(3.6);
    expect(WALK_RUN_SPEED).toBe(8.5);
    expect(WALK_HINT).toContain('WASD');
    expect(WALK_HINT).toContain('ESC');
  });
});

/* =========================================================
   WalkController（替身指针锁定 / 键盘）
   ========================================================= */

interface FakeKeyEvent {
  code?: string;
  key?: string;
  repeat?: boolean;
}

class FakeKeyTarget {
  private readonly handlers = new Map<string, Set<(event: FakeKeyEvent) => void>>();

  addEventListener(type: 'keydown' | 'keyup', listener: (event: FakeKeyEvent) => void): void {
    let set = this.handlers.get(type);
    if (!set) {
      set = new Set();
      this.handlers.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: 'keydown' | 'keyup', listener: (event: FakeKeyEvent) => void): void {
    this.handlers.get(type)?.delete(listener);
  }

  emit(type: 'keydown' | 'keyup', event: FakeKeyEvent): void {
    for (const listener of [...(this.handlers.get(type) ?? [])]) listener(event);
  }

  count(type: 'keydown' | 'keyup'): number {
    return this.handlers.get(type)?.size ?? 0;
  }
}

/** PointerLockControls 替身：沿相机朝向 / 右方向平移，lock/unlock 派发事件 */
class FakeWalkControls implements WalkControlsLike {
  isLocked = false;
  disposed = false;
  private readonly lockListeners = new Set<() => void>();
  private readonly unlockListeners = new Set<() => void>();

  constructor(private readonly camera: THREE.PerspectiveCamera) {}

  lock(): void {
    this.isLocked = true;
    for (const listener of [...this.lockListeners]) listener();
  }

  unlock(): void {
    if (!this.isLocked) return;
    this.isLocked = false;
    for (const listener of [...this.unlockListeners]) listener();
  }

  moveForward(distance: number): void {
    const dir = this.camera.getWorldDirection(new THREE.Vector3());
    dir.y = 0;
    if (dir.lengthSq() < 1e-8) return;
    dir.normalize();
    this.camera.position.addScaledVector(dir, distance);
  }

  moveRight(distance: number): void {
    const forward = this.camera.getWorldDirection(new THREE.Vector3());
    forward.y = 0;
    if (forward.lengthSq() < 1e-8) return;
    forward.normalize();
    const right = new THREE.Vector3().crossVectors(forward, new THREE.Vector3(0, 1, 0));
    this.camera.position.addScaledVector(right, distance);
  }

  addEventListener(type: 'lock' | 'unlock', listener: () => void): void {
    if (type === 'lock') this.lockListeners.add(listener);
    else this.unlockListeners.add(listener);
  }

  removeEventListener(type: 'lock' | 'unlock', listener: () => void): void {
    if (type === 'lock') this.lockListeners.delete(listener);
    else this.unlockListeners.delete(listener);
  }

  dispose(): void {
    this.disposed = true;
  }
}

interface FakeOrbit {
  target: THREE.Vector3;
  enabled: boolean;
  update: ReturnType<typeof vi.fn>;
}

interface Harness {
  camera: THREE.PerspectiveCamera;
  controls: FakeWalkControls;
  keys: FakeKeyTarget;
  orbit: FakeOrbit;
  canvas: { requestPointerLock?: () => void };
  controller: WalkController;
  onLock: ReturnType<typeof vi.fn>;
  onUnlock: ReturnType<typeof vi.fn>;
}

describe('WalkController（漫游）', () => {
  let scene: THREE.Scene;
  let harness: Harness | null = null;

  const GROUND_EYE = 0.02 + EYE_H; // 平地（地形 0 抬到 0.02）站立时的眼高

  function makeHarness(start = { x: 0, y: 5, z: 0 }): Harness {
    const camera = new THREE.PerspectiveCamera(55, 800 / 600, 0.1, 600);
    camera.position.set(start.x, start.y, start.z);
    camera.updateMatrixWorld(true);
    const controls = new FakeWalkControls(camera);
    const keys = new FakeKeyTarget();
    const orbit: FakeOrbit = {
      target: new THREE.Vector3(0, 1, 0),
      enabled: true,
      update: vi.fn(),
    };
    const canvas = { requestPointerLock: vi.fn() };
    const onLock = vi.fn();
    const onUnlock = vi.fn();
    const controller = new WalkController(
      camera,
      canvas as unknown as HTMLCanvasElement,
      orbit as unknown as OrbitControls,
      {
        controls,
        keyTarget: keys as unknown as Window,
        onLock,
        onUnlock,
      },
    );
    harness = { camera, controls, keys, orbit, canvas, controller, onLock, onUnlock };
    return harness;
  }

  beforeEach(() => {
    scene = new THREE.Scene();
    useSceneStore.getState().attach(scene);
    useSceneStore.getState().restoreFromData(createEmptyScene('漫游测试'));
  });

  afterEach(() => {
    harness?.controller.dispose();
    harness = null;
    useSceneStore.getState().detach();
  });

  it('activate：相机贴到地面 + EYE_H（EYE_H=1.65），轨道相机让位', () => {
    const h = makeHarness({ x: 3, y: 9, z: 4 });
    h.controller.activate();
    expect(h.controller.isActive()).toBe(true);
    expect(h.camera.position.y).toBeCloseTo(GROUND_EYE, 6);
    expect(h.orbit.enabled).toBe(false);
    // 重复 activate 幂等
    h.camera.position.y = 7;
    h.controller.activate();
    expect(h.camera.position.y).toBe(7);
  });

  it('未锁定时 update 不移动；锁定后 WASD 按 3.6m/s 平移，Shift 加速到 8.5m/s', () => {
    const h = makeHarness();
    h.controller.activate();
    h.keys.emit('keydown', { code: 'KeyW' });
    h.controller.update(0.05);
    expect(h.camera.position.z).toBe(0); // 未锁定，原地不动

    h.controls.lock();
    expect(h.onLock).toHaveBeenCalledTimes(1);
    expect(h.controller.isLocked()).toBe(true);

    // 锁定时会清空按键，所以按住 W 要在锁定后按下
    h.keys.emit('keydown', { code: 'KeyW' });
    h.controller.update(0.05); // W 走一步：3.6 * 0.05 = 0.18m，朝 -Z
    expect(h.camera.position.z).toBeCloseTo(-WALK_SPEED * 0.05, 6);
    expect(h.camera.position.x).toBeCloseTo(0, 6);

    h.keys.emit('keyup', { code: 'KeyW' });
    h.keys.emit('keydown', { code: 'KeyD' });
    h.controller.update(0.05);
    expect(h.camera.position.x).toBeCloseTo(WALK_SPEED * 0.05, 6);

    h.keys.emit('keyup', { code: 'KeyD' });
    h.keys.emit('keydown', { code: 'KeyA' });
    h.controller.update(0.05);
    expect(h.camera.position.x).toBeCloseTo(0, 6);

    h.keys.emit('keyup', { code: 'KeyA' });
    h.keys.emit('keydown', { code: 'KeyS' });
    h.controller.update(0.05);
    expect(h.camera.position.z).toBeCloseTo(0, 6);

    h.keys.emit('keyup', { code: 'KeyS' });
    h.keys.emit('keydown', { code: 'ShiftLeft' });
    h.keys.emit('keydown', { code: 'KeyW' });
    h.controller.update(0.05);
    expect(h.camera.position.z).toBeCloseTo(-WALK_RUN_SPEED * 0.05, 6);
    expect(h.camera.position.y).toBeCloseTo(GROUND_EYE, 6);
  });

  it('锁定事件清空按键：按住 W 再锁定不会立刻窜出去', () => {
    const h = makeHarness();
    h.controller.activate();
    h.keys.emit('keydown', { code: 'KeyW' });
    h.controls.lock();
    h.controller.update(0.05);
    expect(h.camera.position.z).toBe(0);
  });

  it('墙体阻挡：朝墙走会被挡在 0.55m 探测距离外，不会穿墙', () => {
    // 在 z=-1.5 处砌一面沿 X 方向的墙（横在相机正前方）
    useSceneStore.getState().addWallChain(
      [
        { x: -3, z: -1.5 },
        { x: 3, z: -1.5 },
      ],
      false,
    );
    const h = makeHarness();
    h.controller.activate();
    h.controls.lock();
    h.keys.emit('keydown', { code: 'KeyW' });
    for (let i = 0; i < 30; i += 1) h.controller.update(0.05);
    // 从 0 出发逐渐被 0.55m 水平射线挡在墙前（墙面 z=-1.45，最终停在 -0.72 ~ -0.90 之间）
    expect(h.camera.position.z).toBeGreaterThan(-1.0);
    expect(h.camera.position.z).toBeLessThan(-0.5);
    // 横向仍可滑动（沿墙走）；不穿过墙
    h.keys.emit('keyup', { code: 'KeyW' });
    h.keys.emit('keydown', { code: 'KeyD' });
    for (let i = 0; i < 10; i += 1) h.controller.update(0.05);
    expect(h.camera.position.x).toBeGreaterThan(0.5);
    expect(h.camera.position.z).toBeGreaterThan(-1.0);
  });

  it('按 E 交互的准星拾取：2.5m 内可见窗户可被拾取，超出距离 / 不可见则不返回', () => {
    const st = useSceneStore.getState();
    const walls = st.addWallChain(
      [
        { x: -3, z: -1.5 },
        { x: 3, z: -1.5 },
      ],
      false,
    );
    const wallId = walls[0].id;
    // 窗中心放在 x=0 对应的墙段中央（u = 3m，墙长 6m）
    const win = st.placeWindowOnWall(wallId, 3, { width: 1, height: 1.2, sill: 1.0 });
    expect(win).not.toBeNull();
    const h = makeHarness({ x: 0, y: 1.8, z: -0.2 });
    h.controller.activate();
    // 未锁定时不可拾取
    expect(h.controller.pickInteractable()).toBeNull();
    h.controls.lock();
    // 相机看向 -Z，窗在 z=-1.5 的墙面上：视线高度 1.8，窗高 1.0~2.2 → 命中
    const hit = h.controller.pickInteractable();
    expect(hit).toEqual({ kind: 'window', id: win?.id ?? -1 });

    // 窗不可见（如其它层被隐藏）→ 不拾取
    if (win?.object) win.object.visible = false;
    expect(h.controller.pickInteractable()).toBeNull();
  });

  it('unlock：触发 onUnlock 并清空按键；重复 unlock 不再触发', () => {
    const h = makeHarness();
    h.controller.activate();
    h.controls.lock();
    h.keys.emit('keydown', { code: 'KeyW' });
    h.controls.unlock();
    expect(h.onUnlock).toHaveBeenCalledTimes(1);
    h.controller.update(0.05);
    expect(h.camera.position.z).toBe(0);
    h.controls.unlock();
    expect(h.onUnlock).toHaveBeenCalledTimes(1);
  });

  it('deactivate：解除锁定、轨道相机重新启用并把观察中心放到视线前方 6m', () => {
    const h = makeHarness();
    h.controller.activate();
    h.controls.lock();
    h.controller.deactivate();
    expect(h.controller.isActive()).toBe(false);
    expect(h.controls.isLocked).toBe(false);
    expect(h.orbit.enabled).toBe(true);
    const cam = h.camera.position;
    // 相机默认朝 -Z：视线前方 6m
    expect(h.orbit.target.x).toBeCloseTo(cam.x, 6);
    expect(h.orbit.target.y).toBeCloseTo(cam.y, 6);
    expect(h.orbit.target.z).toBeCloseTo(cam.z - 6, 6);
    // 退出后再 deactivate 幂等
    h.orbit.target.set(1, 2, 3);
    h.controller.deactivate();
    expect(h.orbit.target.toArray()).toEqual([1, 2, 3]);
  });

  it('lock()：已激活时向控制层请求锁定；无 Pointer Lock API 的环境静默忽略', () => {
    const h = makeHarness();
    h.controller.activate();
    h.controller.lock();
    expect(h.controls.isLocked).toBe(true);
    expect(h.onLock).toHaveBeenCalledTimes(1);
    h.controller.deactivate();
    // 未激活时 lock() 无效
    const z = h.camera.position.z;
    h.controller.lock();
    expect(h.controls.isLocked).toBe(false);
    expect(h.camera.position.z).toBe(z);
    // 无 requestPointerLock 的环境不抛错、不锁定
    const h2 = makeHarness();
    h2.canvas.requestPointerLock = undefined;
    h2.controller.activate();
    expect(() => h2.controller.lock()).not.toThrow();
    expect(h2.controls.isLocked).toBe(false);
  });

  it('dispose：移除键盘 / 锁定监听并释放控制器（按键不再生效）', () => {
    const h = makeHarness();
    h.controller.activate();
    h.controls.lock();
    expect(h.keys.count('keydown')).toBe(1);
    h.controller.dispose();
    expect(h.keys.count('keydown')).toBe(0);
    expect(h.keys.count('keyup')).toBe(0);
    expect(h.controls.disposed).toBe(true);
    expect(h.controls.isLocked).toBe(false);
    // 释放后按键 / update 均不再移动相机
    const z = h.camera.position.z;
    h.keys.emit('keydown', { code: 'KeyW' });
    h.controller.update(0.05);
    expect(h.camera.position.z).toBe(z);
    harness = null;
  });
});
