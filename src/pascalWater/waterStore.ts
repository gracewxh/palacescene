/**
 * Pascal 池塘 / 泳池运行时 store：
 * 管理水体数据、Three 对象同步、选择、地形联动与检查器调参。
 * 与 sceneStore 通过 syncTerrain / captureSceneData / restoreFromData 对接。
 */
import * as THREE from 'three';
import { create } from 'zustand';
import { setTerrainPoolCutouts, TERRAIN_COLS, TERRAIN_SIZE, TERRAIN_SPACING } from '../builders/terrainBuilder';
import {
  analyzePondBasin,
  buildPascalPond,
  buildPascalPool,
  buildPondSurface,
  createPoolOutline,
  nextPondLevel,
  pondShoreFadeDistance,
  terrainFieldFromHeights,
  tickPascalWater,
} from './index';
import type { Point2 } from './types';
import type { PascalPool, PascalPond, PondBasin, PondSurface } from './types';

export type WaterSelection = { kind: 'pond' | 'pool'; id: string } | null;
export interface PondOptions {
  foamStrength?: number;
  shoreFadeEnabled?: boolean;
  shoreWashEnabled?: boolean;
  rippleStrengthScale?: number;
  waterCover?: number;
}

interface WaterState {
  ponds: PascalPond[];
  pools: PascalPool[];
  selected: WaterSelection;
  pondOptions: PondOptions;
  attachedScene: THREE.Scene | null;
  terrainHeights: Float32Array | null;
  /** 运行时的 Pascal 水体组（按水体 id 索引） */
  objects: Record<string, THREE.Group>;
  basins: Record<string, PondBasin>;
  surfaces: Record<string, PondSurface>;
  seq: number;

  attach: (scene: THREE.Scene) => void;
  detach: () => void;
  setTerrainHeights: (heights: ArrayLike<number>) => void;
  setPondOptions: (patch: Partial<PondOptions>) => void;
  addPond: (seed: [number, number], options?: Partial<PascalPond>) => string | null;
  addPool: (x: number, z: number, options?: Partial<PascalPool>) => string;
  updatePond: (id: string, patch: Partial<PascalPond>) => void;
  updatePool: (id: string, patch: Partial<PascalPool>) => void;
  removeWater: (id: string) => void;
  selectWater: (sel: WaterSelection) => void;
  clearAll: () => void;
  replaceAll: (ponds: PascalPond[], pools: PascalPool[]) => void;
  rebuildAll: () => void;
  pondLevelAction: (id: string, action: 'raise' | 'lower' | 'fill' | 'empty') => void;
  tick: (dt: number) => void;
}

function groupOf(scene: THREE.Scene | null): THREE.Group | null {
  if (!scene) return null;
  const group: THREE.Object3D | undefined = scene.getObjectByName('pascal-water');
  if (group instanceof THREE.Group) return group;
  if (group) {
    // 同名节点若非 Group 则直接重建，避免 userData 写进普通 Mesh
    group.parent?.remove(group);
  }
  const created = new THREE.Group();
  created.name = 'pascal-water';
  scene.add(created);
  return created;
}

function disposeGroup(group: THREE.Object3D): void {
  const materials = new Set<THREE.Material>();
  group.traverse((obj) => {
    if (obj instanceof THREE.Mesh || obj instanceof THREE.InstancedMesh) {
      obj.geometry.dispose();
      const mat = obj.material;
      if (Array.isArray(mat)) for (const m of mat) materials.add(m);
      else materials.add(mat);
    }
  });
  for (const mat of materials) mat.dispose();
}

function groundYAt(heights: ArrayLike<number> | null, x: number, z: number): number {
  if (!heights) return 0;
  const c = Math.max(0, Math.min(TERRAIN_COLS - 1, Math.round((x + TERRAIN_SIZE / 2) / TERRAIN_SPACING)));
  const r = Math.max(0, Math.min(TERRAIN_COLS - 1, Math.round((z + TERRAIN_SIZE / 2) / TERRAIN_SPACING)));
  return heights[r * TERRAIN_COLS + c] ?? 0;
}

export const useWaterStore = create<WaterState>((set, get) => {
  /** 依据当前 ponds/pools/terrainHeights 重建所有 Three 对象 */
  const rebuildAll = (): void => {
    const state = get();
    const root = groupOf(state.attachedScene);
    const nextObjects: Record<string, THREE.Group> = {};
    const nextBasins: Record<string, PondBasin> = {};
    const nextSurfaces: Record<string, PondSurface> = {};
    if (!root) {
      if (Object.keys(state.objects).length > 0) set({ objects: {}, basins: {}, surfaces: {} });
      return;
    }
    // 清空旧组
    for (const child of [...root.children]) {
      root.remove(child);
      disposeGroup(child);
    }
    const field = state.terrainHeights ? terrainFieldFromHeights(state.terrainHeights) : null;
    for (const pond of state.ponds) {
      if (!field) continue;
      const built = buildPascalPond(pond, field, state.pondOptions);
      if (!built) continue;
      root.add(built.group);
      nextObjects[pond.id] = built.group;
      if (built.basin) nextBasins[pond.id] = built.basin;
      nextSurfaces[pond.id] = built.surface;
    }
    for (const pool of state.pools) {
      const groundY = groundYAt(state.terrainHeights, pool.x, pool.z);
      const built = buildPascalPool(pool, groundY);
      root.add(built.group);
      nextObjects[pool.id] = built.group;
    }
    set({ objects: nextObjects, basins: nextBasins, surfaces: nextSurfaces });
    syncTerrainExcavation(state);
  };

  /** 按泳池轮廓给地形精确开洞：池内片元丢弃，池外地面完全平整 */
  const syncTerrainExcavation = (state: WaterState): void => {
    if (!state.attachedScene) return;
    const outlines: Point2[][] = state.pools.map((pool) =>
      createPoolOutline(pool.shape, pool.rx, pool.rz).map(
        ([x, z]) => [x + pool.x, z + pool.z] as Point2,
      ),
    );
    setTerrainPoolCutouts(outlines);
  };

  return {
    ponds: [],
    pools: [],
    selected: null,
    // 默认关闭岸边羽化与洗刷白沫，保留 Pascal 参数与开关供检查器按需启用
    pondOptions: {
      shoreFadeEnabled: false,
      shoreWashEnabled: false,
      foamStrength: 0,
      rippleStrengthScale: 10,
    },
    attachedScene: null,
    terrainHeights: null,
    objects: {},
    basins: {},
    surfaces: {},
    seq: 1,

    attach: (scene) => {
      if (get().attachedScene === scene) return;
      set({ attachedScene: scene });
      rebuildAll();
    },
    detach: () => {
      const state = get();
      const root = state.attachedScene?.getObjectByName('pascal-water');
      if (root) {
        for (const child of [...root.children]) {
          root.remove(child);
          disposeGroup(child);
        }
      }
      set({ attachedScene: null, terrainHeights: null, objects: {}, basins: {}, surfaces: {} });
    },
    setTerrainHeights: (heights) => {
      set({ terrainHeights: Float32Array.from(heights) });
      rebuildAll();
    },
    setPondOptions: (patch) => {
      set({ pondOptions: { ...get().pondOptions, ...patch } });
      rebuildAll();
    },
    addPond: (seed, options) => {
      const state = get();
      if (!state.terrainHeights) return null;
      const field = terrainFieldFromHeights(state.terrainHeights);
      const basin = analyzePondBasin(field, [
        [-98.4, -98.4], [98.4, -98.4], [98.4, 98.4], [-98.4, 98.4],
      ], seed);
      if (!basin) return null;
      const id = `pond-${state.seq++}`;
      // 默认水位落在最高一级可见水面（略低于溢水位），既覆盖绝大部分洼地，
      // 又与周围平地保持高差，避免水面与地面齐平共面（z-fighting 白点 / 像贴纸）
      const nearFullIndex = Math.max(0, basin.levels.length - 2);
      const level = options?.waterLevel !== undefined
        ? options.waterLevel
        : (basin.levels[nearFullIndex] ?? basin.spillLevel - 0.18);
      const pond: PascalPond = {
        id,
        seed: [...basin.seed],
        waterLevel: level,
        quality: options?.quality ?? 'clear',
        shoreline: options?.shoreline ?? 'soft',
        props: options?.props ?? [],
        name: options?.name ?? `Pond ${id}`,
      };
      set({ ponds: [...state.ponds, pond], selected: { kind: 'pond', id } });
      rebuildAll();
      return id;
    },
    addPool: (x, z, options) => {
      const state = get();
      const id = `pool-${state.seq++}`;
      const pool: PascalPool = {
        id,
        x,
        z,
        rx: options?.rx ?? 4,
        rz: options?.rz ?? 2.5,
        depth: options?.depth ?? 1.5,
        waterLevel: options?.waterLevel ?? -0.12,
        shape: options?.shape ?? 'rectangle',
        interiorFinish: options?.interiorFinish ?? 'light-mosaic',
        waterPreset: options?.waterPreset ?? 'crystal-clear',
        waterMode: options?.waterMode ?? 'base',
        waterOverrides: options?.waterOverrides,
        name: options?.name ?? `Pool ${id}`,
      };
      set({ pools: [...state.pools, pool], selected: { kind: 'pool', id } });
      rebuildAll();
      return id;
    },
    updatePond: (id, patch) => {
      set({ ponds: get().ponds.map((p) => (p.id === id ? { ...p, ...patch } : p)) });
      rebuildAll();
    },
    updatePool: (id, patch) => {
      set({ pools: get().pools.map((p) => (p.id === id ? { ...p, ...patch } : p)) });
      rebuildAll();
    },
    removeWater: (id) => {
      const state = get();
      const selected = state.selected?.id === id ? null : state.selected;
      set({
        ponds: state.ponds.filter((p) => p.id !== id),
        pools: state.pools.filter((p) => p.id !== id),
        selected,
      });
      rebuildAll();
    },
    selectWater: (selected) => set({ selected }),
    clearAll: () => {
      set({ ponds: [], pools: [], selected: null });
      rebuildAll();
    },
    replaceAll: (ponds, pools) => {
      set({ ponds: [...ponds], pools: [...pools], selected: null });
      rebuildAll();
    },
    rebuildAll,
    pondLevelAction: (id, action) => {
      const basin = get().basins[id];
      const pond = get().ponds.find((p) => p.id === id);
      if (!basin || !pond) return;
      get().updatePond(id, { waterLevel: nextPondLevel(basin, pond.waterLevel, action) });
    },
    tick: (dt) => {
      const state = get();
      tickPascalWater(dt);
      for (const group of Object.values(state.objects)) {
        const update = group.userData['updateKoiMotion'] as ((dt: number) => void) | undefined;
        update?.(dt);
      }
    },
  };
});

/** 地形高度图始终保存基础地形；泳池通过地形轮廓开洞实现，不改动高度图 */
export function terrainHeightsWithPools(heights: Float32Array): Float32Array {
  return heights;
}

export function pondSurfaceOf(pond: PascalPond, heights: ArrayLike<number>): PondSurface {
  const field = terrainFieldFromHeights(heights);
  const basin = analyzePondBasin(field, [
    [-98.4, -98.4], [98.4, -98.4], [98.4, 98.4], [-98.4, 98.4],
  ], pond.seed);
  if (!basin) return { level: null, positions: new Float32Array(0), depths: new Float32Array(0), area: 0 };
  return buildPondSurface(basin, pond.waterLevel);
}

export { pondShoreFadeDistance };
