/**
 * Pascal 天然湖 / 人工湖运行时 store：
 * 管理水体数据、Three 对象同步、选择、地形联动与检查器调参。
 * 与 sceneStore 通过 syncTerrain / captureSceneData / restoreFromData 对接。
 */
import * as THREE from 'three';
import { create } from 'zustand';
import {
  applyTerrainColors,
  applyTerrainHeights,
  heightAt,
  setTerrainPoolCutouts,
  setTerrainRiverBankMask,
} from '../builders/terrainBuilder';
import {
  analyzePondBasin,
  buildRiverBankMask,
  applyPoolExcavation,
  applyRiverExcavation,
  buildPascalPond,
  buildPascalPool,
  buildPascalRiver,
  buildPondSurface,
  clearRiverSystems,
  nextPondLevel,
  pondShoreFadeDistance,
  randomRiverSeed,
  setRiverBankUniforms,
  setUnderwaterTransparency,
  terrainFieldFromHeights,
  tickPascalWater,
} from './index';
import type { PondBedStyle } from './pondBed';
import type { Point2 } from './types';
import type { PascalPool, PascalPond, PascalRiver, PondBasin, PondSurface } from './types';

/** 人工湖水面 / 池底的世界高程与轮廓（供漫游入水与水下判定） */
export interface PoolWalkSurface {
  outline: Point2[];
  surfaceY: number;
  bottomY: number;
}

export type WaterSelection = { kind: 'pond' | 'pool' | 'river'; id: string } | null;
export interface PondOptions {
  foamStrength?: number;
  shoreFadeEnabled?: boolean;
  shoreWashEnabled?: boolean;
  rippleStrengthScale?: number;
  waterCover?: number;
  /** 水面下地形自动贴图样式（默认水草淤泥） */
  bedStyle?: PondBedStyle;
  /** 水下斯涅尔窗以外区域的透明度（0..0.9，默认 0.56） */
  underwaterTransparency?: number;
}

interface WaterState {
  ponds: PascalPond[];
  pools: PascalPool[];
  rivers: PascalRiver[];
  selected: WaterSelection;
  pondOptions: PondOptions;
  attachedScene: THREE.Scene | null;
  /** 河道雕刻后的地形显示高度图（与地形几何同步） */
  terrainHeights: Float32Array | null;
  /** 河道雕刻前的基础地形高度图（参数变化时重算河谷，避免重复叠加） */
  baseTerrainHeights: Float32Array | null;
  /** 运行时的 Pascal 水体组（按水体 id 索引） */
  objects: Record<string, THREE.Group>;
  basins: Record<string, PondBasin>;
  surfaces: Record<string, PondSurface>;
  /** 人工湖水面 / 池底高程与轮廓，漫游据此判断入水并压低视线 */
  poolSurfaces: Record<string, PoolWalkSurface>;
  seq: number;

  attach: (scene: THREE.Scene) => void;
  detach: () => void;
  setTerrainHeights: (heights: ArrayLike<number>) => Float32Array;
  setPondOptions: (patch: Partial<PondOptions>) => void;
  addPond: (seed: [number, number], options?: Partial<PascalPond>) => string | null;
  addPool: (x: number, z: number, options?: Partial<PascalPool>) => string;
  addRiver: (centerline: readonly Point2[], options?: Partial<PascalRiver>) => string | null;
  updatePond: (id: string, patch: Partial<PascalPond>) => void;
  updatePool: (id: string, patch: Partial<PascalPool>) => void;
  updateRiver: (id: string, patch: Partial<PascalRiver>) => void;
  removeWater: (id: string) => void;
  selectWater: (sel: WaterSelection) => void;
  clearAll: () => void;
  replaceAll: (ponds: PascalPond[], pools: PascalPool[], rivers?: PascalRiver[]) => void;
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

export const useWaterStore = create<WaterState>((set, get) => {
  /** 把阶梯河谷雕刻结果写回地形几何，并按新坡度刷新草 / 岩顶点色 */
  const applyTerrainDisplay = (display: Float32Array | null): void => {
    if (!display) return;
    const terrain = get().attachedScene?.getObjectByName('terrain');
    if (!(terrain instanceof THREE.Mesh)) return;
    if (!terrain.geometry.getAttribute('position')) return;
    applyTerrainHeights(terrain.geometry, display);
    if (terrain.geometry.getAttribute('color')) applyTerrainColors(terrain.geometry);
    terrain.geometry.computeBoundingBox();
    terrain.geometry.computeBoundingSphere();
  };

  /** 依据当前 ponds/pools/rivers/baseTerrainHeights 重建地形河谷 / 人工湖坑与所有 Three 对象 */
  const rebuildAll = (): void => {
    const state = get();
    const root = groupOf(state.attachedScene);
    const nextObjects: Record<string, THREE.Group> = {};
    const nextBasins: Record<string, PondBasin> = {};
    const nextSurfaces: Record<string, PondSurface> = {};
    const nextPoolSurfaces: Record<string, PoolWalkSurface> = {};
    // 水下斯涅尔窗以外区域的透明度：人工湖取实例覆盖值，天然湖取全局水体选项
    const activePool = state.selected?.kind === 'pool'
      ? state.pools.find((p) => p.id === state.selected?.id)
      : undefined;
    const poolTransparency = activePool?.waterOverrides?.['underwaterTransparency'];
    setUnderwaterTransparency(
      typeof poolTransparency === 'number'
        ? poolTransparency
        : state.pondOptions.underwaterTransparency ?? 0.56,
    );
    const base = state.baseTerrainHeights ?? state.terrainHeights;
    // 仅自动挖河的河流参与地形雕刻；「使用已有河床」的河流保留用户挖好的地形，只注入流动水
    const autoRivers = state.rivers.filter((r) => !r.useExistingBed);
    const riverCarved = base ? applyRiverExcavation(base, autoRivers) : null;
    const display = riverCarved ? applyPoolExcavation(riverCarved, state.pools) : null;
    if (display) {
      set({ terrainHeights: display });
      applyTerrainDisplay(display);
    }
    if (!root) {
      clearRiverSystems();
      if (Object.keys(state.objects).length > 0) set({ objects: {}, basins: {}, surfaces: {} });
      return;
    }
    // 清空旧组与河流粒子 ticker
    for (const child of [...root.children]) {
      root.remove(child);
      disposeGroup(child);
    }
    clearRiverSystems();
    const field = display ? terrainFieldFromHeights(display) : null;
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
      // 与 applyPoolExcavation 同基准：池口高程取未挖该池前的地面（含河流河谷）
      const groundY = riverCarved ? heightAt(pool.x, pool.z, riverCarved) : 0;
      const built = buildPascalPool(pool, groundY, riverCarved ?? undefined);
      root.add(built.group);
      nextObjects[pool.id] = built.group;
      nextPoolSurfaces[pool.id] = {
        outline: built.outline,
        surfaceY: groundY + pool.waterLevel,
        bottomY: groundY - pool.depth,
      };
    }
    if (field) {
      for (const river of state.rivers) {
        const built = buildPascalRiver(river, field);
        if (!built) continue;
        root.add(built.group);
        nextObjects[river.id] = built.group;
      }
      const activeRiver = state.selected?.kind === 'river'
        ? state.rivers.find((r) => r.id === state.selected?.id)
        : state.rivers[0];
      setRiverBankUniforms(activeRiver);
    }
    set({
      objects: nextObjects,
      basins: nextBasins,
      surfaces: nextSurfaces,
      poolSurfaces: nextPoolSurfaces,
    });
    syncTerrainExcavation(state);
  };

  /** 河流与人工湖都已是真实雕刻的地形河谷 / 湖盆，不再需要 discard 裁剪 */
  const syncTerrainExcavation = (state: WaterState): void => {
    setTerrainPoolCutouts([]);
    setTerrainRiverBankMask(buildRiverBankMask(state.rivers));
  };

  return {
    ponds: [],
    pools: [],
    rivers: [],
    selected: null,
    // 默认关闭岸边羽化与洗刷白沫，保留 Pascal 参数与开关供检查器按需启用
    pondOptions: {
      shoreFadeEnabled: false,
      shoreWashEnabled: false,
      foamStrength: 0,
      rippleStrengthScale: 10,
      bedStyle: 'weed',
    },
    attachedScene: null,
    terrainHeights: null,
    baseTerrainHeights: null,
    objects: {},
    basins: {},
    surfaces: {},
    poolSurfaces: {},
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
      clearRiverSystems();
      set({
        attachedScene: null,
        terrainHeights: null,
        baseTerrainHeights: null,
        objects: {},
        basins: {},
        surfaces: {},
        poolSurfaces: {},
      });
    },
    setTerrainHeights: (heights) => {
      const base = Float32Array.from(heights);
      set({ baseTerrainHeights: base, terrainHeights: base });
      rebuildAll();
      return get().terrainHeights ?? base;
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
        shape: options?.shape ?? 'lagoon',
        interiorFinish: options?.interiorFinish ?? 'natural-pebble-aqua',
        waterPreset: options?.waterPreset ?? 'crystal-clear',
        waterMode: options?.waterMode ?? 'base',
        waterOverrides: options?.waterOverrides,
        name: options?.name ?? `Pool ${id}`,
      };
      set({ pools: [...state.pools, pool], selected: { kind: 'pool', id } });
      rebuildAll();
      return id;
    },
    addRiver: (centerline, options) => {
      const state = get();
      if (!state.terrainHeights) return null;
      const river: PascalRiver = {
        id: `river-${state.seq++}`,
        centerline: centerline.map(([x, z]) => [x, z] as Point2),
        width: options?.width ?? 4.2,
        depth: options?.depth ?? 1.4,
        drop: options?.drop ?? 2.2,
        steps: options?.steps ?? 2,
        rockDensity: options?.rockDensity ?? 0.65,
        splashStrength: options?.splashStrength ?? 0.85,
        quality: options?.quality ?? 'clear',
        waterCover: options?.waterCover ?? 0.42,
        curvature: options?.curvature ?? 0.55,
        widthVariation: options?.widthVariation ?? 0.4,
        randomSeed: options?.randomSeed ?? randomRiverSeed(),
        flowSpeed: options?.flowSpeed ?? 1,
        name: options?.name,
      };
      set({ rivers: [...state.rivers, river], selected: { kind: 'river', id: river.id } });
      rebuildAll();
      return river.id;
    },
    updatePond: (id, patch) => {
      set({ ponds: get().ponds.map((p) => (p.id === id ? { ...p, ...patch } : p)) });
      rebuildAll();
    },
    updatePool: (id, patch) => {
      set({ pools: get().pools.map((p) => (p.id === id ? { ...p, ...patch } : p)) });
      rebuildAll();
    },
    updateRiver: (id, patch) => {
      set({ rivers: get().rivers.map((r) => (r.id === id ? { ...r, ...patch } : r)) });
      rebuildAll();
    },
    removeWater: (id) => {
      const state = get();
      const selected = state.selected?.id === id ? null : state.selected;
      set({
        ponds: state.ponds.filter((p) => p.id !== id),
        pools: state.pools.filter((p) => p.id !== id),
        rivers: state.rivers.filter((r) => r.id !== id),
        selected,
      });
      rebuildAll();
    },
    selectWater: (selected) => set({ selected }),
    clearAll: () => {
      set({ ponds: [], pools: [], rivers: [], selected: null });
      rebuildAll();
    },
    replaceAll: (ponds, pools, rivers = []) => {
      set({ ponds: [...ponds], pools: [...pools], rivers: [...rivers], selected: null });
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

/** 在基础地形高度图上叠加全部人工湖真实下沉坑（供外部 / 测试复用同一口径） */
export function terrainHeightsWithPools(heights: Float32Array): Float32Array {
  return applyPoolExcavation(heights, useWaterStore.getState().pools);
}

/** 点落在某座人工湖轮廓内时返回其水面 / 池底高程，否则 null */
export function poolSurfaceAt(
  x: number,
  z: number,
  surfaces: Readonly<Record<string, PoolWalkSurface>>,
): PoolWalkSurface | null {
  for (const surf of Object.values(surfaces)) {
    const poly = surf.outline;
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i, i += 1) {
      const a = poly[i]!;
      const b = poly[j]!;
      if (
        (a[1] > z) !== (b[1] > z) &&
        x < ((b[0] - a[0]) * (z - a[1])) / (b[1] - a[1]) + a[0]
      ) {
        inside = !inside;
      }
    }
    if (inside) return surf;
  }
  return null;
}

/** 相机 / 漫游点落在人工湖或天然湖水面以下时的水下信息 */
export interface LakeUnderwaterState {
  kind: 'pool' | 'pond';
  surfaceY: number;
}

/** 判断点是否位于任一天然湖水面的三角形内（positions 为非索引三角形 xyz） */
function insidePondWater(x: number, z: number, positions: Float32Array): boolean {
  for (let i = 0; i + 8 < positions.length; i += 9) {
    const ax = positions[i]!;
    const az = positions[i + 2]!;
    const bx = positions[i + 3]!;
    const bz = positions[i + 5]!;
    const cx = positions[i + 6]!;
    const cz = positions[i + 8]!;
    const denom = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
    if (Math.abs(denom) < 1e-8) continue;
    const u = ((bz - cz) * (x - cx) + (cx - bx) * (z - cz)) / denom;
    const v = ((cz - az) * (x - cx) + (ax - cx) * (z - cz)) / denom;
    const w = 1 - u - v;
    if (u >= -1e-4 && v >= -1e-4 && w >= -1e-4) return true;
  }
  return false;
}

/** 点位于人工湖或天然湖水面以下时返回水面标高与湖类型，否则 null */
export function lakeUnderwaterAt(
  x: number,
  y: number,
  z: number,
  state: Pick<WaterState, 'poolSurfaces' | 'surfaces'> = useWaterStore.getState(),
): LakeUnderwaterState | null {
  const pool = poolSurfaceAt(x, z, state.poolSurfaces);
  if (pool !== null && y < pool.surfaceY - 0.05) {
    return { kind: 'pool', surfaceY: pool.surfaceY };
  }
  for (const surface of Object.values(state.surfaces)) {
    if (surface.level === null || y >= surface.level - 0.05) continue;
    if (insidePondWater(x, z, surface.positions)) {
      return { kind: 'pond', surfaceY: surface.level };
    }
  }
  return null;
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
