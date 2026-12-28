/**
 * Pascal 池塘 / 泳池完整移植单元测试：
 * 覆盖盆地优先洪泛、水面构建、池衬 / 池形几何、开挖与反算、预设与存档往返。
 */
import { describe, expect, it, beforeEach } from 'vitest';
import * as THREE from 'three';
import {
  POND_LEVEL_STEP,
  POND_WATER_APPEARANCE,
  POOL_FINISH_SETTINGS,
  WATER_PRESET_SETTINGS,
  analyzePondBasin,
  applyPoolExcavation,
  buildPascalPool,
  buildPondSurface,
  createPoolCopingGeometry,
  createPoolFloorGeometry,
  createPoolOutline,
  createPoolWallGeometry,
  createPoolWaterGeometry,
  nextPondLevel,
  pondSurfaceDepthAt,
  resolveWaterSettings,
  terrainBoundary,
  terrainFieldFromHeights,
  undoPoolExcavation,
} from './index';
import { useWaterStore } from './waterStore';
import { loadScene, serializeScene, createEmptyScene } from '../serializer/serializer';
import { TERRAIN_COLS, TERRAIN_SIZE, TERRAIN_SPACING, terrainPoolCutoutUniforms } from '../builders/terrainBuilder';
import type { PascalPool, PascalPond, PoolShape } from './types';

/** 在高度图上挖一个半径 14m 的碗状洼地 */
function bowlHeights(): Float32Array {
  const heights = new Float32Array(TERRAIN_COLS * TERRAIN_COLS);
  for (let r = 0; r < TERRAIN_COLS; r += 1) {
    for (let c = 0; c < TERRAIN_COLS; c += 1) {
      const x = -TERRAIN_SIZE / 2 + c * TERRAIN_SPACING;
      const z = -TERRAIN_SIZE / 2 + r * TERRAIN_SPACING;
      const d = Math.min(1, Math.hypot(x + 20, z - 10) / 14);
      heights[r * TERRAIN_COLS + c] = 2.5 * d * d - 2.5;
    }
  }
  return heights;
}

describe('Pascal 池塘：盆地优先洪泛与水面', () => {
  it('闭合洼地可识别盆地，按 0.25m 水位阶梯蓄水并查询水深', () => {
    const field = terrainFieldFromHeights(bowlHeights());
    expect(field.cols).toBe(TERRAIN_COLS);
    expect(field.rows).toBe(TERRAIN_COLS);
    const basin = analyzePondBasin(field, terrainBoundary(), [-20, 10]);
    expect(basin).not.toBeNull();
    expect(basin!.bottomLevel).toBeLessThan(-2);
    expect(basin!.spillLevel).toBeGreaterThan(basin!.bottomLevel);

    const surface = buildPondSurface(basin!, nextPondLevel(basin!, null, 'fill'));
    expect(surface.level).not.toBeNull();
    expect(surface.positions.length).toBeGreaterThan(0);
    expect(surface.depths.length).toBe(surface.positions.length / 3);
    expect(surface.area).toBeGreaterThan(10);
    expect(pondSurfaceDepthAt(surface, -20, 10)).toBeGreaterThan(0.5);
    const lowered = nextPondLevel(basin!, surface.level, 'lower');
    expect(lowered).not.toBeNull();
    expect(basin!.levels).toContain(lowered);
    expect(Math.abs(surface.level! - lowered! - POND_LEVEL_STEP)).toBeLessThanOrEqual(0.02);
    expect(nextPondLevel(basin!, surface.level, 'empty')).toBeNull();

    // 平坦地形不是闭合洼地
    const flat = terrainFieldFromHeights(new Float32Array(TERRAIN_COLS * TERRAIN_COLS));
    expect(analyzePondBasin(flat, terrainBoundary(), [0, 0])).toBeNull();
  });

  it('四档 Pascal 水质参数齐备且透明度随深度递增', () => {
    expect(Object.keys(POND_WATER_APPEARANCE)).toEqual(['pure', 'clear', 'deep', 'swampy']);
    for (const ap of Object.values(POND_WATER_APPEARANCE)) {
      expect(ap.opacity[1]).toBeGreaterThan(ap.opacity[0]);
      expect(ap.depthRange[1]).toBeGreaterThan(ap.depthRange[0]);
      expect(ap.shoreAbsorptionDepth).toBeGreaterThan(0);
    }
  });
});

describe('Pascal 泳池：轮廓、池衬与真实开挖', () => {
  const shapes: PoolShape[] = [
    'rectangle', 'lap-rectangle', 'circle', 'kidney', 'lagoon', 'roman', 'l-shape',
  ];

  it('七种池形轮廓闭合、有限且有合理包围盒', () => {
    for (const shape of shapes) {
      const pts = createPoolOutline(shape, 4, 2.5);
      expect(pts.length).toBeGreaterThanOrEqual(4);
      for (const [x, z] of pts) {
        expect(Number.isFinite(x)).toBe(true);
        expect(Number.isFinite(z)).toBe(true);
        expect(Math.abs(x)).toBeLessThanOrEqual(6);
        expect(Math.abs(z)).toBeLessThanOrEqual(4);
      }
    }
  });

  it('池底 / 池壁带 aPoolUv，水面位于指定标高', () => {
    const outline = createPoolOutline('rectangle', 4, 2.5);
    const floor = createPoolFloorGeometry(outline, 1.5);
    const walls = createPoolWallGeometry(outline, 1.5, 0.02);
    const coping = createPoolCopingGeometry(outline, 0.35, 0.02, 0.06);
    const water = createPoolWaterGeometry(outline, -0.12);
    expect(floor.getAttribute('aPoolUv').count).toBeGreaterThan(0);
    expect(walls.getAttribute('aPoolUv').count).toBeGreaterThan(0);
    expect(coping.getAttribute('position').count).toBeGreaterThan(0);
    const pos = water.getAttribute('position');
    for (let i = 0; i < pos.count; i += 1) expect(pos.getY(i)).toBeCloseTo(-0.12, 5);
  });

  it('池底 / 水面 / 压顶三角朝上，池壁法线朝池内（FrontSide 可见）', () => {
    const outline = createPoolOutline('rectangle', 4, 2.5);
    const geometries = [
      createPoolFloorGeometry(outline, 1.5),
      createPoolWaterGeometry(outline, -0.12),
      createPoolCopingGeometry(outline, 0.35, 0.02, 0.06),
    ];
    for (const geo of geometries) {
      const positions = geo.getAttribute('position');
      for (let i = 0; i < positions.count; i += 3) {
        const a = new THREE.Vector3().fromBufferAttribute(positions, i);
        const b = new THREE.Vector3().fromBufferAttribute(positions, i + 1);
        const c = new THREE.Vector3().fromBufferAttribute(positions, i + 2);
        const n = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a));
        expect(n.y).toBeGreaterThan(0);
      }
    }
    const walls = createPoolWallGeometry(outline, 1.5, 0.02);
    const normals = walls.getAttribute('normal');
    const wpos = walls.getAttribute('position');
    for (let i = 0; i < normals.count; i += 1) {
      const nx = normals.getX(i);
      const nz = normals.getZ(i);
      const px = wpos.getX(i);
      const pz = wpos.getZ(i);
      // 内法线指向池中心：法线与「顶点→中心」方向点积为正
      expect(nx * -px + nz * -pz).toBeGreaterThan(0);
    }
  });

  it('三档水预设与 16 种池衬完整，单项覆盖生效', () => {
    expect(Object.keys(WATER_PRESET_SETTINGS)).toEqual([
      'crystal-clear', 'vivid-aqua', 'tropical-lagoon',
    ]);
    expect(Object.keys(POOL_FINISH_SETTINGS)).toHaveLength(16);
    const base = resolveWaterSettings('crystal-clear');
    const overridden = resolveWaterSettings('crystal-clear', { refractionStrength: 0.33 });
    expect(overridden.refractionStrength).toBeCloseTo(0.33, 5);
    expect(base.refractionStrength).not.toBeCloseTo(0.33, 5);
  });

  it('开挖真实下沉池坑，雕刻反算不重复叠加坑深', () => {
    const base = new Float32Array(TERRAIN_COLS * TERRAIN_COLS);
    const pool: PascalPool = {
      id: 'pool-test', x: 0, z: 0, rx: 4, rz: 2.5, depth: 1.5, waterLevel: -0.12,
      shape: 'rectangle', interiorFinish: 'light-mosaic', waterPreset: 'crystal-clear',
      waterMode: 'base',
    };
    const exc = applyPoolExcavation(base, [pool]);
    const center = Math.floor(TERRAIN_COLS / 2) * TERRAIN_COLS + Math.floor(TERRAIN_COLS / 2);
    expect(exc[center]).toBeLessThan(-1.5);
    expect(exc[0]).toBe(0);
    const restored = undoPoolExcavation(exc, [pool]);
    expect(restored[center]).toBeCloseTo(0, 5);
  });

  it('偏移泳池的开挖坑跟随池子世界坐标，不会错挖到原点', () => {
    const base = new Float32Array(TERRAIN_COLS * TERRAIN_COLS);
    const pool: PascalPool = {
      id: 'pool-offset', x: 20, z: -10, rx: 4, rz: 2.5, depth: 1.5, waterLevel: -0.12,
      shape: 'rectangle', interiorFinish: 'light-mosaic', waterPreset: 'crystal-clear',
      waterMode: 'base',
    };
    const exc = applyPoolExcavation(base, [pool]);
    const at = (x: number, z: number) => {
      const c = Math.round((x + TERRAIN_SIZE / 2) / TERRAIN_SPACING);
      const r = Math.round((z + TERRAIN_SIZE / 2) / TERRAIN_SPACING);
      return exc[r * TERRAIN_COLS + c]!;
    };
    expect(at(20, -10)).toBeLessThan(-1.5);
    expect(at(0, 0)).toBe(0);
    expect(undoPoolExcavation(exc, [pool])[Math.round((-10 + TERRAIN_SIZE / 2) / TERRAIN_SPACING) * TERRAIN_COLS + Math.round((20 + TERRAIN_SIZE / 2) / TERRAIN_SPACING)]).toBeCloseTo(0, 5);
  });

  it('构建泳池装配包含瓷砖池底 / 池壁与水面对象，且可正常释放', () => {
    const pool: PascalPool = {
      id: 'pool-build', x: 2, z: -3, rx: 3, rz: 2, depth: 1.4, waterLevel: -0.1,
      shape: 'circle', interiorFinish: 'blue-mosaic', waterPreset: 'vivid-aqua',
      waterMode: 'calm',
    };
    const built = buildPascalPool(pool, 0);
    expect(built.group.getObjectByName('pool-shell-floor')).not.toBeNull();
    expect(built.group.getObjectByName('pool-shell-walls')).not.toBeNull();
    expect(built.group.getObjectByName('pool-coping')).not.toBeNull();
    expect(built.group.getObjectByName('pool-water')).not.toBeNull();
    built.group.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry.dispose();
        if (!Array.isArray(obj.material)) obj.material.dispose();
      }
    });
  });
});

describe('Pascal 水体 store 与存档往返', () => {
  let scene: THREE.Scene;
  beforeEach(() => {
    scene = new THREE.Scene();
    const terrain = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshStandardMaterial());
    terrain.name = 'terrain';
    scene.add(terrain);
    useWaterStore.getState().detach();
    useWaterStore.getState().attach(scene);
    useWaterStore.getState().setTerrainHeights(bowlHeights());
  });

  it('创建 / 选中 / 更新 / 删除池塘与泳池，互斥选中与地形更新同步', () => {
    const store = useWaterStore.getState();
    const pondId = store.addPond([-20, 10]);
    expect(pondId).not.toBeNull();
    expect(useWaterStore.getState().selected).toEqual({ kind: 'pond', id: pondId });
    expect(useWaterStore.getState().objects[pondId!]?.name).toBe('environment-pond');
    useWaterStore.getState().updatePond(pondId!, { quality: 'deep', shoreline: 'rocky' });
    expect(useWaterStore.getState().ponds[0]?.quality).toBe('deep');

    const poolId = useWaterStore.getState().addPool(30, 30, { interiorFinish: 'dark-mosaic' });
    expect(useWaterStore.getState().selected).toEqual({ kind: 'pool', id: poolId });
    expect(scene.getObjectByName('pascal-water')?.children.length).toBe(2);
    expect(useWaterStore.getState().objects[poolId]?.getObjectByName('pool-shell-floor')).not.toBeNull();
    // 地形按泳池轮廓开洞，不改动高度图
    expect(terrainPoolCutoutUniforms.uPoolCutoutCounts.value[0]).toBe(4);
    expect(terrainPoolCutoutUniforms.uPoolCutoutPoints.value[0]!.x).toBeCloseTo(30 - 4, 4);

    useWaterStore.getState().updatePool(poolId, { rx: 5, waterPreset: 'tropical-lagoon' });
    expect(useWaterStore.getState().pools[0]?.rx).toBe(5);
    useWaterStore.getState().removeWater(pondId!);
    expect(useWaterStore.getState().ponds).toHaveLength(0);
    useWaterStore.getState().removeWater(poolId);
    expect(scene.getObjectByName('pascal-water')?.children.length).toBe(0);
    expect(terrainPoolCutoutUniforms.uPoolCutoutCounts.value[0]).toBe(0);
  });

  it('pascalPonds / pascalPools 可随场景序列化并规范化往返', () => {
    const pond: PascalPond = {
      id: 'pond-1', seed: [-20, 10], waterLevel: -0.5, quality: 'clear',
      shoreline: 'rocky', props: [],
    };
    const pool: PascalPool = {
      id: 'pool-1', x: 5, z: 6, rx: 4, rz: 2.5, depth: 1.5, waterLevel: -0.12,
      shape: 'kidney', interiorFinish: 'blue-mosaic', waterPreset: 'vivid-aqua',
      waterMode: 'storm', waterOverrides: { refractionStrength: 0.5 },
    };
    const data = { ...createEmptyScene(), pascalPonds: [pond], pascalPools: [pool] };
    const serialized = serializeScene(data);
    expect(serialized.pascalPonds).toEqual([pond]);
    expect(serialized.pascalPools).toEqual([pool]);
    const loaded = loadScene(serialized);
    expect(loaded.pascalPonds).toEqual([pond]);
    expect(loaded.pascalPools).toEqual([pool]);
  });
});
