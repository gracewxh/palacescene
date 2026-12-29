/**
 * Pascal 人工湖「走进水下」链路测试：
 * - 真实地形下沉（池内到池底、池外不产生大坑、重复调参幂等）；
 * - 人工湖水面 / 池底高程查询；
 * - 漫游入水后自动压低视线到水面以下，站在池底不穿地。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import type { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import {
  readTerrainHeights,
  TERRAIN_COLS,
  TERRAIN_SPACING,
  TERRAIN_SIZE,
} from '../builders/terrainBuilder';
import { applyPoolExcavation, undoPoolExcavation } from './index';
import { lakeUnderwaterAt, poolSurfaceAt, useWaterStore, type PoolWalkSurface } from './waterStore';
import { EYE_H, WalkController, walkEyeHeightAt, type WalkControlsLike } from '../scene/WalkController';
import { useSceneStore } from '../scene/sceneStore';
import { createEmptyScene } from '../serializer/serializer';
import type { PascalPool } from './types';

const POOL: PascalPool = {
  id: 'pool-underwater',
  x: 0,
  z: -2,
  rx: 4,
  rz: 2.5,
  depth: 1.5,
  waterLevel: -0.12,
  shape: 'rectangle',
  interiorFinish: 'light-mosaic',
  waterPreset: 'crystal-clear',
  waterMode: 'base',
};

function vertexHeight(heights: ArrayLike<number>, x: number, z: number): number {
  const c = Math.round((x + TERRAIN_SIZE / 2) / TERRAIN_SPACING);
  const r = Math.round((z + TERRAIN_SIZE / 2) / TERRAIN_SPACING);
  return heights[r * TERRAIN_COLS + c]!;
}

function flatHeights(): Float32Array {
  return new Float32Array(TERRAIN_COLS * TERRAIN_COLS);
}

class FakeControls implements WalkControlsLike {
  isLocked = false;
  disposed = false;
  private readonly lockListeners = new Set<() => void>();
  private readonly unlockListeners = new Set<() => void>();
  constructor(private readonly camera: THREE.PerspectiveCamera) {}
  lock(): void {
    this.isLocked = true;
    for (const fn of [...this.lockListeners]) fn();
  }
  unlock(): void {
    if (!this.isLocked) return;
    this.isLocked = false;
    for (const fn of [...this.unlockListeners]) fn();
  }
  moveForward(distance: number): void {
    const dir = this.camera.getWorldDirection(new THREE.Vector3());
    dir.y = 0;
    dir.normalize();
    this.camera.position.addScaledVector(dir, distance);
  }
  moveRight(distance: number): void {
    const forward = this.camera.getWorldDirection(new THREE.Vector3());
    forward.y = 0;
    forward.normalize();
    this.camera.position.addScaledVector(
      new THREE.Vector3().crossVectors(forward, new THREE.Vector3(0, 1, 0)),
      distance,
    );
  }
  addEventListener(type: 'lock' | 'unlock', listener: () => void): void {
    (type === 'lock' ? this.lockListeners : this.unlockListeners).add(listener);
  }
  removeEventListener(type: 'lock' | 'unlock', listener: () => void): void {
    (type === 'lock' ? this.lockListeners : this.unlockListeners).delete(listener);
  }
  dispose(): void {
    this.disposed = true;
  }
}

class FakeKeys {
  private readonly handlers = new Map<string, Set<(event: { code?: string }) => void>>();
  addEventListener(type: 'keydown' | 'keyup', listener: (event: { code?: string }) => void): void {
    let set = this.handlers.get(type);
    if (!set) {
      set = new Set();
      this.handlers.set(type, set);
    }
    set.add(listener);
  }
  removeEventListener(type: 'keydown' | 'keyup', listener: (event: { code?: string }) => void): void {
    this.handlers.get(type)?.delete(listener);
  }
  emit(type: 'keydown' | 'keyup', code: string): void {
    for (const fn of [...(this.handlers.get(type) ?? [])]) fn({ code });
  }
}

describe('人工湖真实下沉与漫游水下', () => {
  let scene: THREE.Scene;
  let controller: WalkController | null = null;

  beforeEach(() => {
    scene = new THREE.Scene();
    useSceneStore.getState().attach(scene);
    useSceneStore.getState().restoreFromData(createEmptyScene('人工湖水下测试'));
    useWaterStore.getState().detach();
    useWaterStore.getState().attach(scene);
    useWaterStore.getState().setTerrainHeights(flatHeights());
  });

  afterEach(() => {
    controller?.dispose();
    controller = null;
    useWaterStore.getState().detach();
    useSceneStore.getState().detach();
  });

  it('applyPoolExcavation：池内真实下沉，池外不产生大坑，反算还原基础高度', () => {
    const base = flatHeights();
    const exc = applyPoolExcavation(base, [POOL]);
    // 湖心平滑下沉至设定深度，岸线处与地面连续（无竖直池壁）
    // 地形格距 1.5625m，最近格点可能略偏离池心，允许厘米级误差
    expect(Math.abs(vertexHeight(exc, POOL.x, POOL.z) + POOL.depth)).toBeLessThan(0.06);
    expect(vertexHeight(exc, POOL.x + POOL.rx, POOL.z)).toBeCloseTo(0, 4);
    expect(vertexHeight(exc, POOL.x + POOL.rx - 0.5, POOL.z)).toBeGreaterThan(-POOL.depth);
    // 池外 1.5m 以外保持平整（不重演「人工湖边上挖大坑」）
    expect(vertexHeight(exc, POOL.x + POOL.rx + 1.5, POOL.z)).toBe(0);
    expect(vertexHeight(exc, POOL.x, POOL.z - POOL.rz - 1.5)).toBe(0);
    const restored = undoPoolExcavation(exc, [POOL]);
    expect(vertexHeight(restored, POOL.x, POOL.z)).toBeCloseTo(0, 4);
  });

  it('waterStore：创建 / 调深人工湖后高度图下沉且不重复叠加，地形几何同步', () => {
    const id = useWaterStore.getState().addPool(POOL.x, POOL.z, {
      rx: POOL.rx,
      rz: POOL.rz,
      depth: POOL.depth,
      waterLevel: POOL.waterLevel,
    });
    const center = vertexHeight(useWaterStore.getState().terrainHeights!, POOL.x, POOL.z);
    expect(Math.abs(center + POOL.depth)).toBeLessThan(0.12);
    // 地形网格几何已同步下沉，漫游高度采样才能读到池底
    const geometryHeights = readTerrainHeights(useSceneStore.getState().terrainMesh!.geometry);
    expect(vertexHeight(geometryHeights, POOL.x, POOL.z)).toBeCloseTo(center, 4);
    expect(vertexHeight(geometryHeights, POOL.x + POOL.rx + 1.5, POOL.z)).toBe(0);
    // 水面 / 池底高程查询
    const surf = poolSurfaceAt(POOL.x, POOL.z, useWaterStore.getState().poolSurfaces);
    expect(surf).not.toBeNull();
    expect(surf!.surfaceY).toBeCloseTo(POOL.waterLevel, 4);
    expect(surf!.bottomY).toBeCloseTo(-POOL.depth, 4);
    expect(poolSurfaceAt(30, 30, useWaterStore.getState().poolSurfaces)).toBeNull();

    // 调深人工湖后从基础高度重算，不叠加旧坑深
    useWaterStore.getState().updatePool(id, { depth: 2.2 });
    const deeper = vertexHeight(useWaterStore.getState().terrainHeights!, POOL.x, POOL.z);
    expect(deeper).toBeCloseTo(-2.2, 4);
    // 删除人工湖后地形恢复平整
    useWaterStore.getState().removeWater(id);
    expect(vertexHeight(useWaterStore.getState().terrainHeights!, POOL.x, POOL.z)).toBe(0);
  });

  it('walkEyeHeightAt：池内压低视线至水面下方，池外保持正常眼高', () => {
    const surfaces: Record<string, PoolWalkSurface> = {
      [POOL.id]: {
        outline: [
          [POOL.x - POOL.rx, POOL.z - POOL.rz],
          [POOL.x + POOL.rx, POOL.z - POOL.rz],
          [POOL.x + POOL.rx, POOL.z + POOL.rz],
          [POOL.x - POOL.rx, POOL.z + POOL.rz],
        ],
        surfaceY: -0.12,
        bottomY: -1.5,
      },
    };
    const groundY = -1.62;
    const eyeH = walkEyeHeightAt(POOL.x, POOL.z, groundY, surfaces);
    expect(eyeH).toBeLessThan(EYE_H);
    expect(groundY + eyeH).toBeLessThan(-0.12 - 0.2);
    expect(groundY + eyeH).toBeGreaterThan(groundY + 0.49);
    expect(walkEyeHeightAt(30, 30, 0.02, surfaces)).toBe(EYE_H);
  });

  it('WalkController：走向人工湖会落入池底并把相机带到水面之下', () => {
    useWaterStore.getState().addPool(POOL.x, POOL.z, {
      rx: POOL.rx,
      rz: POOL.rz,
      depth: POOL.depth,
      waterLevel: POOL.waterLevel,
    });
    const camera = new THREE.PerspectiveCamera(55, 800 / 600, 0.1, 600);
    camera.position.set(0, 5, 2.5);
    camera.updateMatrixWorld(true);
    const controls = new FakeControls(camera);
    const keys = new FakeKeys();
    const orbit = { target: new THREE.Vector3(), enabled: true, update: vi.fn() };
    controller = new WalkController(
      camera,
      {} as HTMLCanvasElement,
      orbit as unknown as OrbitControls,
      { controls, keyTarget: keys as unknown as Window },
    );
    controller.activate();
    expect(camera.position.y).toBeCloseTo(0.02 + EYE_H, 4);

    controls.lock();
    keys.emit('keydown', 'KeyW'); // 朝 -Z 走进人工湖
    for (let i = 0; i < 32; i += 1) controller.update(0.05);

    expect(camera.position.z).toBeLessThan(-2);
    const surf = poolSurfaceAt(camera.position.x, camera.position.z, useWaterStore.getState().poolSurfaces);
    expect(surf).not.toBeNull();
    // 脚面落到池底，视线在水面之下，且没有穿进池底
    expect(camera.position.y).toBeLessThan(surf!.surfaceY - 0.05);
    expect(camera.position.y).toBeGreaterThan(surf!.bottomY + 0.45);
  });

  it('lakeUnderwaterAt：人工湖与天然湖水面以下均返回对应类型与水面标高', () => {
    useWaterStore.getState().addPool(POOL.x, POOL.z, {
      rx: POOL.rx,
      rz: POOL.rz,
      depth: POOL.depth,
      waterLevel: POOL.waterLevel,
    });
    const state = useWaterStore.getState();
    const poolUnder = lakeUnderwaterAt(POOL.x, -0.6, POOL.z, state);
    expect(poolUnder?.kind).toBe('pool');
    expect(poolUnder?.surfaceY).toBeCloseTo(POOL.waterLevel, 4);
    expect(lakeUnderwaterAt(POOL.x, 1.2, POOL.z, state)).toBeNull();

    // 天然湖水面三角形：(0,0)-(4,0)-(0,4)，水位 -0.2
    const pondState = {
      poolSurfaces: {},
      surfaces: {
        'pond-1': {
          level: -0.2,
          positions: new Float32Array([0, -0.2, 0, 4, -0.2, 0, 0, -0.2, 4]),
          depths: new Float32Array([1, 1, 1]),
          area: 8,
        },
      },
    };
    expect(lakeUnderwaterAt(1, -0.5, 1, pondState)).toEqual({ kind: 'pond', surfaceY: -0.2 });
    expect(lakeUnderwaterAt(1, 0.3, 1, pondState)).toBeNull();
    expect(lakeUnderwaterAt(-1, -0.5, -1, pondState)).toBeNull();
  });
});
