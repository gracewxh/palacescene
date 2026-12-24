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
import { Line2, LineGeometry, LineMaterial } from 'three-stdlib';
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
  buildingGroundAt,
  buildingGroundAtTargets,
  buildingGroundAtGroups,
  collectRayHitGroups,
  collectBuildingColliderMeshes,
  collectBuildingWalkTargets,
  isOpenSceneDoorPanel,
  pickWalkInteractable,
  type WalkControlsLike,
  type WalkSlabSurface,
} from './WalkController';
import { useSceneStore } from './sceneStore';
import { buildingStageRegistry } from '../building/buildingStageRegistry';
import {
  animateBuildingOpenings,
  resetBuildingOpenings,
  setBuildingOpeningTarget,
} from '../building/buildingOpenings';
import { DEFAULT_BDATA } from '../building/core/spec';
import { makeDecorItem } from '../building/decor';
import { buildDecorations } from '../building/scene/builders/decor';
import { createEmptyScene } from '../serializer/serializer';

/* =========================================================
   纯函数
   ========================================================= */

describe('漫游几何纯函数', () => {
  it('buildingGroundAt：古建台基面 / 踏跺逐级高度，超限的不算可踩面', () => {
    // 造一栋古建：台基顶 1.2m（大盒），前方三级踏跺顶 0.4 / 0.8 / 1.2m（逐级盒）
    const root = new THREE.Group();
    const stone = new THREE.MeshBasicMaterial();
    const platform = new THREE.Mesh(new THREE.BoxGeometry(4, 1.2, 4), stone);
    platform.position.set(0, 0.6, 3);
    root.add(platform);
    for (const [i, top] of [0.4, 0.8, 1.2].entries()) {
      const step = new THREE.Mesh(new THREE.BoxGeometry(2, top, 0.5), stone);
      step.position.set(0, top / 2, 0.25 + i * 0.5);
      root.add(step);
    }
    root.updateWorldMatrix(true, true);

    // 地面脚面 0m，可迈上限 0.45：第一级踏跺顶 0.4m 可踩
    expect(buildingGroundAt(0, 0.25, 0.45, [root])).toBeCloseTo(0.4, 6);
    // 站上第一级（脚面 0.4），上限 0.85：第二级 0.8 可踩
    expect(buildingGroundAt(0, 0.75, 0.85, [root])).toBeCloseTo(0.8, 6);
    // 站在台基上（脚面 1.2），上限 1.65：台基顶 1.2 可踩
    expect(buildingGroundAt(0, 3, 1.65, [root])).toBeCloseTo(1.2, 6);
    // 从地面直接够台基顶 1.2（上限 0.45）够不到 → null（必须走踏跺）
    expect(buildingGroundAt(0, 3, 0.45, [root])).toBeNull();
    // 屋顶 / 柱顶等高于上限的面不算：加一根高柱，仍只取限内最高踏跺
    const column = new THREE.Mesh(new THREE.BoxGeometry(0.3, 6, 0.3), stone);
    column.position.set(0, 3, 0.25);
    root.add(column);
    root.updateWorldMatrix(true, true);
    expect(buildingGroundAt(0, 0.25, 0.85, [root])).toBeCloseTo(0.4, 6);
    // 空列表 / 无可见根返回 null
    expect(buildingGroundAt(0, 0.25, 0.85, [])).toBeNull();
  });

  it('buildingGroundAt：古建里的 Line2 轴线不参与射线（不抛异常、不影响可踩面）', () => {
    const root = new THREE.Group();
    const stone = new THREE.MeshBasicMaterial();
    const step = new THREE.Mesh(new THREE.BoxGeometry(2, 0.4, 0.5), stone);
    step.position.set(0, 0.2, 0.25);
    root.add(step);

    // 古建真实结构含 Line2（柱网轴线 / 翼角定位线），其 raycast 要求 raycaster.camera，
    // 若被纳入脚下射线会抛 TypeError，导致漫游帧循环中断、按键无法移动。
    const axisGeom = new LineGeometry();
    axisGeom.setPositions([-2, 0.01, 0.25, 2, 0.01, 0.25]);
    const axis = new Line2(axisGeom, new LineMaterial({ linewidth: 1 }));
    root.add(axis);
    root.updateWorldMatrix(true, true);

    expect(() => buildingGroundAt(0, 0.25, 0.45, [root])).not.toThrow();
    expect(buildingGroundAt(0, 0.25, 0.45, [root])).toBeCloseTo(0.4, 6);
  });

  it('collectBuildingColliderMeshes：只收白名单分组的可见 Mesh，排除轴线与屋面', () => {
    const root = new THREE.Group();
    const add = (name: string, child: THREE.Object3D): void => {
      const g = new THREE.Group();
      g.name = name;
      g.add(child);
      root.add(g);
    };
    const stone = new THREE.MeshBasicMaterial();
    const pillar = new THREE.Mesh(new THREE.BoxGeometry(0.3, 3, 0.3), stone);
    add('pillars', pillar);
    const wall = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 0.2), stone);
    add('decorations', wall);
    const tile = new THREE.Mesh(new THREE.BoxGeometry(1, 0.1, 1), stone);
    add('tiles', tile); // 屋面层不挡人
    const axis = new Line2(new LineGeometry(), new LineMaterial());
    add('pillar.axes', axis); // 轴线不挡人
    const invisible = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), stone);
    invisible.visible = false;
    add('decorations', invisible); // 隐藏件不挡人

    const meshes = collectBuildingColliderMeshes([root]);
    expect(meshes).toContain(pillar);
    expect(meshes).toContain(wall);
    expect(meshes).not.toContain(tile);
    expect(meshes).not.toContain(axis);
    expect(meshes).not.toContain(invisible);
  });

  it('collectBuildingWalkTargets：可踩面只取台基/踏跺，碰撞含柱/装修并排除屋面/轴线/隐藏件', () => {
    const root = new THREE.Group();
    const add = (name: string, child: THREE.Object3D): void => {
      const g = new THREE.Group();
      g.name = name;
      g.add(child);
      root.add(g);
    };
    const stone = new THREE.MeshBasicMaterial();
    const taiming = new THREE.Mesh(new THREE.BoxGeometry(4, 1.2, 4), stone);
    add('taiming', taiming);
    const steps = new THREE.Mesh(new THREE.BoxGeometry(2, 0.4, 0.5), stone);
    add('steps', steps);
    const pillar = new THREE.Mesh(new THREE.BoxGeometry(0.3, 3, 0.3), stone);
    add('pillars', pillar);
    const decor = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 0.2), stone);
    add('decorations', decor);
    const tile = new THREE.Mesh(new THREE.BoxGeometry(1, 0.1, 1), stone);
    add('tiles', tile);
    const axis = new Line2(new LineGeometry(), new LineMaterial());
    add('pillar.axes', axis);
    const invisible = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), stone);
    invisible.visible = false;
    add('decorations', invisible);
    // 编辑态下楼层显示可能暂时隐藏整栋根；漫游缓存不能因此漏收
    root.visible = false;

    const targets = collectBuildingWalkTargets([root]);
    expect(targets.ground).toContain(taiming);
    expect(targets.ground).toContain(steps);
    expect(targets.ground).not.toContain(pillar);
    expect(targets.ground).not.toContain(tile);
    expect(targets.colliders).toEqual(expect.arrayContaining([taiming, steps, pillar, decor]));
    expect(targets.colliders).not.toContain(tile);
    expect(targets.colliders).not.toContain(axis);
    expect(targets.colliders).not.toContain(invisible);
    expect(targets.colliderSet.has(decor)).toBe(true);
    expect(targets.colliderSet.size).toBe(targets.colliders.length);
    // 可踩面直接喂射线：只打台基/踏跺
    expect(buildingGroundAtTargets(0, 0, 0.45, targets.ground)).toBeCloseTo(
      // 上述盒体均未平移：踏跺中心在 y=0，高度 0.4 → 顶面 0.2；台基顶面 1.2 超限
      0.2,
      6,
    );
  });

  it('walkGroundAt：并入古建可踩面 buildingY，限高内取最高', () => {
    const base = {
      x: 0,
      z: 0,
      refGroundY: 0,
      wallHeight: 2.5,
      terrainY: 0,
      slabs: [],
      stairs: [],
      cityY: null,
    };
    // 古建第一级踏跺 0.4m 在限内 → 踩上去
    expect(walkGroundAt({ ...base, buildingY: 0.4 })).toBeCloseTo(0.4, 6);
    // 台基顶 1.2m 超出地面可迈上限 0.45 → 忽略，仍是地形
    expect(walkGroundAt({ ...base, buildingY: 1.2 })).toBeCloseTo(0.02, 6);
    // 站上第一级后上限 0.85，第二级 0.8 可踩
    expect(walkGroundAt({ ...base, refGroundY: 0.4, buildingY: 0.8 })).toBeCloseTo(0.8, 6);
  });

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

  it('walkGroundAt：负地形高度（海岸沙滩 / 海底）原样采用，微小浮点误差仍按 0 处理', () => {
    // 海岸裙边 / 海床：地面低于基准面，不能再被 0.02 的防穿地余量截断
    expect(
      walkGroundAt({
        x: 0,
        z: 0,
        refGroundY: 0,
        wallHeight: 2.5,
        terrainY: -3.5,
        slabs: [],
        stairs: [],
        cityY: null,
      }),
    ).toBeCloseTo(-3.5, 6);
    // 地形平面旋转产生的 -2.4e-16 量级误差归零，陆地仍保留 0.02 余量
    expect(
      walkGroundAt({
        x: 0,
        z: 0,
        refGroundY: 0,
        wallHeight: 2.5,
        terrainY: -2.4e-16,
        slabs: [],
        stairs: [],
        cityY: null,
      }),
    ).toBeCloseTo(0.02, 6);
    // 非有限数地形高度同样按 0 处理
    expect(
      walkGroundAt({
        x: 0,
        z: 0,
        refGroundY: 0,
        wallHeight: 2.5,
        terrainY: Number.NaN,
        slabs: [],
        stairs: [],
        cityY: null,
      }),
    ).toBeCloseTo(0.02, 6);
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
    resetBuildingOpenings();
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

  it('Build 菜单门扇碰撞：关门挡人，按 E 打开后放行穿过门洞，关门恢复挡人', () => {
    const st = useSceneStore.getState();
    const walls = st.addWallChain(
      [
        { x: -3, z: -1.5 },
        { x: 3, z: -1.5 },
      ],
      false,
    );
    const door = st.placeDoorOnWall(walls[0].id, 3, { width: 1.0, height: 2.1 });
    expect(door).not.toBeNull();
    const doorZ = -1.5;

    const h = makeHarness({ x: 0, y: 5, z: 0.2 });
    h.controller.activate();
    h.controls.lock();
    h.keys.emit('keydown', { code: 'KeyW' });
    for (let i = 0; i < 40; i += 1) h.controller.update(0.05);
    // 关门：被挡在门外（墙面 z=-1.45，0.55m 探测距离）
    expect(h.camera.position.z).toBeGreaterThan(doorZ + 0.5);
    expect(h.camera.position.z).toBeLessThan(doorZ + 1.0);
    // 准星能拾取到这扇门（E 键开合入口）
    expect(h.controller.pickInteractable()).toEqual({ kind: 'door', id: door!.id });

    // 按 E 打开（目标置开 + 动画推进）：门扇放行，穿过门洞
    expect(st.setOpeningOpenTarget('door', door!.id, 1)).toBe(true);
    expect(st.animateOpenings(0.2)).toBe(true);
    for (let i = 0; i < 30; i += 1) h.controller.update(0.05);
    expect(h.camera.position.z).toBeLessThan(doorZ - 0.8);

    // 关门后往回走：重新被挡在门内（不会穿出）
    expect(st.setOpeningOpenTarget('door', door!.id, 0)).toBe(true);
    expect(st.animateOpenings(0.2)).toBe(true);
    h.keys.emit('keyup', { code: 'KeyW' });
    h.keys.emit('keydown', { code: 'KeyS' });
    for (let i = 0; i < 60; i += 1) h.controller.update(0.05);
    expect(h.camera.position.z).toBeLessThan(doorZ - 0.3);
    expect(h.camera.position.z).toBeGreaterThan(doorZ - 1.2);
  });

  it.each(['hinged', 'double', 'french', 'sliding', 'pocket', 'barn', 'folding'] as const)(
    'Build 菜单 %s 门型：关门挡人（含玻璃门 / 推拉门代理盒），开门后放行',
    (type) => {
      const store = useSceneStore.getState();
      const walls = store.addWallChain(
        [
          { x: -3, z: -1.5 },
          { x: 3, z: -1.5 },
        ],
        false,
      );
      const door = store.placeDoorOnWall(walls[0].id, 3, {
        width: 1.0,
        height: 2.1,
        type,
      });
      expect(door).not.toBeNull();
      let proxy: THREE.Object3D | undefined;
      door?.object?.traverse((o) => {
        if (o.userData.doorPanel === true) proxy = o;
      });
      expect(proxy, `${type} 门应有碰撞代理盒`).toBeTruthy();
      expect(isOpenSceneDoorPanel(proxy!)).toBe(false);

      const h = makeHarness({ x: 0, y: 5, z: 0.2 });
      h.controller.activate();
      h.controls.lock();
      h.keys.emit('keydown', { code: 'KeyW' });
      for (let i = 0; i < 40; i += 1) h.controller.update(0.05);
      expect(h.camera.position.z, `${type} 关门应挡人`).toBeGreaterThan(-1.0);
      expect(h.camera.position.z, `${type} 关门应挡人`).toBeLessThan(-0.5);

      expect(store.setOpeningOpenTarget('door', door!.id, 1)).toBe(true);
      expect(store.animateOpenings(0.2)).toBe(true);
      expect(isOpenSceneDoorPanel(proxy!)).toBe(true);
      for (let i = 0; i < 30; i += 1) h.controller.update(0.05);
      expect(h.camera.position.z, `${type} 开门应放行`).toBeLessThan(-2.3);
    },
  );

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

  it('准星拾取古建板门：2.5m 内可见门扇返回字符串 decor id，根隐藏则不拾取', () => {
    const item = makeDecorItem('maindoor', '1/0#2/0');
    const root = new THREE.Group();
    root.name = 'building.pick';
    const dec = buildDecorations({
      b: DEFAULT_BDATA,
      netX: [-2.64, 0, 2.64],
      netY: [-1.8, 0, 1.8],
      items: [item],
    });
    root.add(dec);
    root.updateMatrixWorld(true);
    buildingStageRegistry.registerRoot(996, root);
    try {
      const leaf = dec.getObjectByName('门扇.0') as THREE.Mesh;
      const leafW = leaf.getWorldPosition(new THREE.Vector3());
      const decorGroup = dec.children[0] as THREE.Group;
      const outward = new THREE.Vector3(0, 0, 1).applyQuaternion(
        decorGroup.getWorldQuaternion(new THREE.Quaternion()),
      );
      const camera = new THREE.PerspectiveCamera(55, 800 / 600, 0.1, 600);
      camera.position.copy(leafW).addScaledVector(outward, 1.2);
      camera.lookAt(leafW);
      camera.updateMatrixWorld(true);
      expect(pickWalkInteractable(camera)).toEqual({ kind: 'door', id: item.id });

      // 根不可见（如其它层被隐藏）→ 不拾取
      root.visible = false;
      expect(pickWalkInteractable(camera)).toBeNull();
    } finally {
      buildingStageRegistry.unregisterRoot(996, root);
    }
  });

  it('古建门扇碰撞：关门挡人，打开后放行走进屋里，关门恢复挡人', () => {
    const item = makeDecorItem('maindoor', '1/0#2/0');
    const root = new THREE.Group();
    root.name = 'building.door';
    const dec = buildDecorations({
      b: DEFAULT_BDATA,
      netX: [-2.64, 0, 2.64],
      netY: [-1.8, 0, 1.8],
      items: [item],
    });
    root.add(dec);
    root.updateMatrixWorld(true);
    const leaf = dec.getObjectByName('门扇.0') as THREE.Mesh;
    const leafW = leaf.getWorldPosition(new THREE.Vector3());
    buildingStageRegistry.registerRoot(995, root);
    try {
      // 站在门扇外侧 2m（南向开间外面朝南 = 世界 -Z），转身朝北（+Z）走向门
      const h = makeHarness({ x: leafW.x, y: 5, z: leafW.z - 2 });
      h.camera.rotation.y = Math.PI;
      h.camera.updateMatrixWorld(true);
      h.controller.activate();
      h.controls.lock();
      h.keys.emit('keydown', { code: 'KeyW' });
      for (let i = 0; i < 40; i += 1) h.controller.update(0.05);
      // 关门：被挡在门外
      expect(h.camera.position.z).toBeLessThan(leafW.z - 0.3);
      expect(h.camera.position.z).toBeGreaterThan(leafW.z - 1.0);

      // 开门（目标置开即放行该扇）后继续前进：穿过门洞走进屋里
      expect(setBuildingOpeningTarget(item.id, 1)).toBe(true);
      expect(animateBuildingOpenings(0.1)).toBe(true);
      for (let i = 0; i < 20; i += 1) h.controller.update(0.05);
      expect(h.camera.position.z).toBeGreaterThan(leafW.z + 0.8);

      // 关门后再往回走：重新被挡在门内（不会穿出）
      expect(setBuildingOpeningTarget(item.id, 0)).toBe(true);
      expect(animateBuildingOpenings(0.1)).toBe(true);
      h.keys.emit('keyup', { code: 'KeyW' });
      h.keys.emit('keydown', { code: 'KeyS' });
      for (let i = 0; i < 40; i += 1) h.controller.update(0.05);
      expect(h.camera.position.z).toBeGreaterThan(leafW.z + 0.3);
      expect(h.camera.position.z).toBeLessThan(leafW.z + 1.2);
    } finally {
      buildingStageRegistry.unregisterRoot(995, root);
    }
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

  it('古建柱体挡人：朝柱走被回滚；轴线/屋面不挡', () => {
    const root = new THREE.Group();
    root.name = 'building.test';
    const pillars = new THREE.Group();
    pillars.name = 'pillars';
    const stone = new THREE.MeshBasicMaterial();
    const column = new THREE.Mesh(new THREE.BoxGeometry(0.4, 3, 0.4), stone);
    column.position.set(0, 1.5, -1.5);
    pillars.add(column);
    root.add(pillars);
    const axis = new Line2(new LineGeometry(), new LineMaterial());
    axis.position.set(0, 0.01, -0.5);
    root.add(axis);
    root.updateWorldMatrix(true, true);
    buildingStageRegistry.registerRoot(998, root);

    const h = makeHarness();
    try {
      h.controller.activate();
      h.controls.lock();
      h.keys.emit('keydown', { code: 'KeyW' });
      for (let i = 0; i < 30; i += 1) h.controller.update(0.05);
      // 柱面在 z=-1.3，水平射线 0.55m → 停在 -0.75 左右，不穿柱
      expect(h.camera.position.z).toBeGreaterThan(-1.0);
      expect(h.camera.position.z).toBeLessThan(-0.5);
    } finally {
      h.controller.dispose();
      harness = null;
      buildingStageRegistry.unregisterRoot(998, root);
    }
  });

  it('古建碰撞缓存随注册表版本刷新：漫游中新增古建也立刻挡人', () => {
    const h = makeHarness();
    const root = new THREE.Group();
    const pillars = new THREE.Group();
    pillars.name = 'pillars';
    const column = new THREE.Mesh(
      new THREE.BoxGeometry(0.4, 3, 0.4),
      new THREE.MeshBasicMaterial(),
    );
    column.position.set(0, 1.5, -1.5);
    pillars.add(column);
    root.add(pillars);
    root.updateWorldMatrix(true, true);

    try {
      h.controller.activate();
      h.controls.lock();
      h.keys.emit('keydown', { code: 'KeyW' });
      // 先跑一帧走缓存建立流程（此时尚无古建）
      h.controller.update(0.05);
      // 漫游中新增古建：registerRoot 递增版本号，缓存应失效重建
      buildingStageRegistry.registerRoot(997, root);
      for (let i = 0; i < 30; i += 1) h.controller.update(0.05);
      expect(h.camera.position.z).toBeGreaterThan(-1.0);
      expect(h.camera.position.z).toBeLessThan(-0.5);
    } finally {
      h.controller.dispose();
      harness = null;
      buildingStageRegistry.unregisterRoot(997, root);
    }
  });

  it('漫游切换柱网轴线：进入隐藏 pillar.axes，退出恢复；保留原本的可见状态', () => {
    const h = makeHarness();

    const root = new THREE.Group();
    root.name = 'building.test';
    const axes = new THREE.Group();
    axes.name = 'pillar.axes';
    axes.visible = true;
    root.add(axes);
    const hiddenAxes = new THREE.Group();
    hiddenAxes.name = 'pillar.axes';
    hiddenAxes.visible = false;
    root.add(hiddenAxes);
    buildingStageRegistry.registerRoot(999, root);

    try {
      expect(axes.visible).toBe(true);
      h.controller.activate();
      expect(axes.visible).toBe(false);
      expect(hiddenAxes.visible).toBe(false);

      h.controller.deactivate();
      expect(axes.visible).toBe(true);
      expect(hiddenAxes.visible).toBe(false); // 原本隐藏的仍隐藏

      // 二次进入 / 退出幂等
      h.controller.activate();
      expect(axes.visible).toBe(false);
      h.controller.deactivate();
      expect(axes.visible).toBe(true);
    } finally {
      buildingStageRegistry.unregisterRoot(999, root);
    }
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

/* =========================================================
   按栋 AABB 射线粗筛（多栋场景性能优化）
   ========================================================= */

describe('古建射线按栋粗筛', () => {
  /** 造一栋带台基 + 柱的漫游根，可指定世界位置 */
  function buildingAt(x: number, z: number): THREE.Group {
    const root = new THREE.Group();
    const mat = new THREE.MeshBasicMaterial();
    const taiming = new THREE.Group();
    taiming.name = 'taiming';
    const slab = new THREE.Mesh(new THREE.BoxGeometry(3, 0.6, 3), mat);
    slab.position.y = 0.3;
    taiming.add(slab);
    root.add(taiming);
    const pillars = new THREE.Group();
    pillars.name = 'pillars';
    const col = new THREE.Mesh(new THREE.BoxGeometry(0.3, 3, 0.3), mat);
    col.position.y = 1.5;
    pillars.add(col);
    root.add(pillars);
    root.position.set(x, 0, z);
    root.updateWorldMatrix(true, true);
    return root;
  }

  it('collectBuildingWalkTargets：groups 按栋分开，每栋的 ground / colliders 与打平数组一致', () => {
    const a = buildingAt(0, 0);
    const b = buildingAt(30, 30);
    const targets = collectBuildingWalkTargets([a, b]);
    expect(targets.groups).toHaveLength(2);
    for (const group of targets.groups) {
      expect(group.box).not.toBeNull();
      expect(group.box!.isEmpty()).toBe(false);
    }
    const flatGround = targets.groups.flatMap((g) => g.ground);
    const flatColliders = targets.groups.flatMap((g) => g.colliders);
    expect(flatGround.sort()).toEqual([...targets.ground].sort());
    expect(flatColliders.sort()).toEqual([...targets.colliders].sort());
  });

  it('collectRayHitGroups：向下射线只收穿过的栋，结果与全量相同', () => {
    const targets = collectBuildingWalkTargets([buildingAt(0, 0), buildingAt(30, 30)]);
    const down = new THREE.Raycaster(
      new THREE.Vector3(0, 2, 0),
      new THREE.Vector3(0, -1, 0),
    );
    const culled = collectRayHitGroups(
      targets.groups,
      down.ray,
      (g) => g.ground,
      [],
    );
    // 只在原点那栋的台基上 → 只收该栋的 ground
    expect(culled).toEqual(targets.groups[0].ground);
    expect(culled).not.toEqual(targets.groups[1].ground);
    // 全部 ground 直接打射线，命中即台基顶
    expect(down.intersectObjects(targets.ground, false).length).toBeGreaterThan(0);
  });

  it('buildingGroundAtGroups：粗筛脚下高度与全量 buildingGroundAtTargets 逐点一致', () => {
    const roots = [buildingAt(0, 0), buildingAt(30, 30), buildingAt(-30, -30)];
    const targets = collectBuildingWalkTargets(roots);
    const ray = new THREE.Raycaster();
    const scratch: THREE.Object3D[] = [];
    for (const [x, z] of [[0, 0], [1, 1], [30, 30], [-30, -30], [15, 15], [100, 100]]) {
      const full = buildingGroundAtTargets(x, z, 0.45, targets.ground, new THREE.Raycaster());
      const culled = buildingGroundAtGroups(x, z, 0.45, targets, ray, scratch);
      expect(culled).toBe(full);
    }
  });

  it('buildingGroundAtGroups：算盒失败的栋保留，粗筛不漏该栋可踩面', () => {
    const root = buildingAt(0, 0);
    const targets = collectBuildingWalkTargets([root]);
    // 强制把该栋的 box 置空 → 走「保留」分支
    targets.groups[0].box = new THREE.Box3();
    const ray = new THREE.Raycaster();
    const scratch: THREE.Object3D[] = [];
    expect(buildingGroundAtGroups(0, 0, 1.0, targets, ray, scratch)).toBeCloseTo(0.6, 6);
  });
});
