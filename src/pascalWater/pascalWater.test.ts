/**
 * Pascal 天然湖 / 人工湖完整移植单元测试：
 * 覆盖盆地优先洪泛、水面构建、池衬 / 池形几何、开挖与反算、预设与存档往返。
 */
import { describe, expect, it, beforeEach } from 'vitest';
import * as THREE from 'three';
import {
  LAKE_OCEAN_PARAM_SPECS,
  lakeOceanPresetOverrides,
  mapLakeOceanToPool,
  resolveLakeOceanParams,
} from './oceanLakeParams';
import {
  POND_LEVEL_STEP,
  POND_WATER_APPEARANCE,
  POOL_FINISH_SETTINGS,
  WATER_PRESET_SETTINGS,
  analyzePondBasin,
  applyPoolExcavation,
  buildLakeBedGeometry,
  buildLakeWaterGeometry,
  buildPascalPond,
  buildPascalPool,
  buildPondSurface,
  createPondBedMaterial,
  POND_BED_LIFT,
  createPascalPondMaterial,
  createPoolOutline,
  createPoolWaterMaterial,
  pascalWaterNightFactor,
  nextPondLevel,
  pondSurfaceDepthAt,
  resolveWaterSettings,
  syncPascalWaterSky,
  LAKE_BED_LIFT,
  terrainTriangleHeightAt,
  terrainBoundary,
  terrainFieldFromHeights,
  undoPoolExcavation,
} from './index';
import {
  MULTI_WAVE_COMPONENTS,
  POOL_WATER_FRAGMENT_SHADER,
  poolSharedUniforms,
  setPascalWaterLighting,
  setUnderwaterTransparency,
} from './poolWaterEffect';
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

describe('Pascal 天然湖：盆地优先洪泛与水面', () => {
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

  it('建天然湖自动生成贴合水底地形的贴图覆盖层，带水深与岸线淡出属性', () => {
    const field = terrainFieldFromHeights(bowlHeights());
    const basin = analyzePondBasin(field, terrainBoundary(), [-20, 10])!;
    const surface = buildPondSurface(basin, nextPondLevel(basin, null, 'fill'));
    const pond: PascalPond = {
      id: 'pond-bed-test', seed: [-20, 10], waterLevel: surface.level,
      quality: 'clear', shoreline: 'soft', props: [],
    };
    const built = buildPascalPond(pond, field, { bedStyle: 'weed' });
    expect(built).not.toBeNull();
    const bed = built!.group.getObjectByName('environment-pond-bed');
    expect(bed).toBeDefined();
    const geo = (bed as THREE.Mesh).geometry;
    expect(geo.getAttribute('position').count).toBe(surface.positions.length / 3);
    expect(geo.getAttribute('uv').count).toBe(surface.positions.length / 3);
    expect(geo.getAttribute('aDepth').count).toBe(surface.positions.length / 3);
    expect(geo.getAttribute('aShoreFade').count).toBe(surface.positions.length / 3);
    const depthAttr = geo.getAttribute('aDepth');
    const fadeAttr = geo.getAttribute('aShoreFade');
    let maxDepth = 0;
    let deepestIndex = 0;
    let fading = 0;
    for (let i = 0; i < depthAttr.count; i += 1) {
      if (depthAttr.getX(i) > maxDepth) {
        maxDepth = depthAttr.getX(i);
        deepestIndex = i;
      }
      if (fadeAttr.getX(i) < 0.99) fading += 1;
    }
    expect(maxDepth).toBeGreaterThan(1.5);
    expect(fading).toBeGreaterThan(0);
    // 最深点处的水底贴面位于水位之下，并略高于地形三角面
    const pos = geo.getAttribute('position');
    expect(pos.getY(deepestIndex)).toBeLessThan(surface.level! - 1);
    expect(POND_BED_LIFT).toBeGreaterThan(0);
    expect((bed as THREE.Mesh).material).toBeInstanceOf(THREE.MeshStandardMaterial);
    expect(((bed as THREE.Mesh).material as THREE.MeshStandardMaterial).name).toBe('pascal-pond-bed-weed');
    // 三种贴图材质可正常构建
    for (const style of ['weed', 'pebble', 'sand'] as const) {
      expect(createPondBedMaterial(style).name).toBe(`pascal-pond-bed-${style}`);
    }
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

describe('Pascal 人工湖：轮廓、池衬与真实开挖', () => {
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

  it('湖底带青草/鹅卵石过渡与边缘淡出属性，水面位于指定标高并沿线裁剪', () => {
    const pool: PascalPool = {
      id: 'lake-geo', x: 0, z: 0, rx: 4, rz: 2.5, depth: 1.5, waterLevel: -0.12,
      shape: 'rectangle', interiorFinish: 'natural-pebble-aqua', waterPreset: 'crystal-clear',
      waterMode: 'base',
    };
    const outline = createPoolOutline('rectangle', 4, 2.5);
    const base = new Float32Array(TERRAIN_COLS * TERRAIN_COLS);
    const bed = buildLakeBedGeometry(pool, outline, base, 0);
    const water = buildLakeWaterGeometry(pool, outline, base, 0);
    expect(bed.getAttribute('aPoolUv').count).toBeGreaterThan(0);
    expect(bed.getAttribute('aShore').count).toBe(bed.getAttribute('position').count);
    expect(bed.getAttribute('aEdgeFade').count).toBe(bed.getAttribute('position').count);
    expect(water.getAttribute('waterDepth').count).toBe(water.getAttribute('position').count);
    const pos = water.getAttribute('position');
    for (let i = 0; i < pos.count; i += 1) expect(pos.getY(i)).toBeCloseTo(-0.12, 5);
    // 岸线处为草（aShore≈0），池心为鹅卵石（aShore≈1）
    const shore = bed.getAttribute('aShore');
    let maxShore = 0;
    let minShore = 1;
    for (let i = 0; i < shore.count; i += 1) {
      maxShore = Math.max(maxShore, shore.getX(i));
      minShore = Math.min(minShore, shore.getX(i));
    }
    expect(maxShore).toBeGreaterThan(0.9);
    expect(minShore).toBeLessThan(0.05);
  });

  it('湖底与水面三角均朝上（FrontSide 可见）', () => {
    const pool: PascalPool = {
      id: 'lake-up', x: 0, z: 0, rx: 4, rz: 2.5, depth: 1.5, waterLevel: -0.12,
      shape: 'rectangle', interiorFinish: 'natural-pebble-aqua', waterPreset: 'crystal-clear',
      waterMode: 'base',
    };
    const outline = createPoolOutline('rectangle', 4, 2.5);
    const base = new Float32Array(TERRAIN_COLS * TERRAIN_COLS);
    for (const [label, geo] of [
      ['bed', buildLakeBedGeometry(pool, outline, base, 0)],
      ['water', buildLakeWaterGeometry(pool, outline, base, 0)],
    ] as const) {
      const positions = geo.getAttribute('position');
      const count = geo.index ? geo.index.count : positions.count;
      const idx = (k: number): number => (geo.index ? geo.index.getX(k) : k);
      for (let i = 0; i < count; i += 3) {
        const a = new THREE.Vector3().fromBufferAttribute(positions, idx(i));
        const b = new THREE.Vector3().fromBufferAttribute(positions, idx(i + 1));
        const c = new THREE.Vector3().fromBufferAttribute(positions, idx(i + 2));
        const n = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a));
        expect(n.y, `${label} triangle ${i}`).toBeGreaterThan(0);
      }
      void label;
    }
  });

  it('湖底与水线同源：不露出水面、不被地形三角面穿透', () => {
    const pool: PascalPool = {
      id: 'lake-seam', x: 2, z: -3, rx: 4, rz: 2.5, depth: 1.5, waterLevel: -0.12,
      shape: 'rectangle', interiorFinish: 'natural-pebble-aqua', waterPreset: 'crystal-clear',
      waterMode: 'base',
    };
    // 起伏地形：同一格内四角非共面，可暴露双线性与三角插值差异
    const base = new Float32Array(TERRAIN_COLS * TERRAIN_COLS);
    for (let r = 0; r < TERRAIN_COLS; r += 1) {
      for (let c = 0; c < TERRAIN_COLS; c += 1) {
        base[r * TERRAIN_COLS + c] = 0.35 * Math.sin(c * 1.7) * Math.cos(r * 1.3);
      }
    }
    const outline = createPoolOutline(pool.shape, pool.rx, pool.rz).map(
      ([x, z]) => [x + pool.x, z + pool.z] as const,
    );
    const carved = applyPoolExcavation(base, [pool]);
    const water = buildLakeWaterGeometry(pool, outline, base, 0);
    const bed = buildLakeBedGeometry(pool, outline, base, 0);
    const wPos = water.getAttribute('position');
    const bPos = bed.getAttribute('position');
    const fade = bed.getAttribute('aEdgeFade');
    expect(bPos.count).toBe(wPos.count);
    expect(bPos.count).toBeGreaterThan(30);
    let maxFade = 0;
    for (let i = 0; i < bPos.count; i += 1) {
      const x = bPos.getX(i) + pool.x;
      const y = bPos.getY(i);
      const z = bPos.getZ(i) + pool.z;
      expect(x).toBeCloseTo(wPos.getX(i) + pool.x, 5);
      expect(z).toBeCloseTo(wPos.getZ(i) + pool.z, 5);
      // 岸上绝不露出鹅卵石贴面；可见湖底始终高于地形真实三角面（水线淡出区允许毫米级裁剪误差）
      expect(y).toBeLessThanOrEqual(pool.waterLevel - 0.001);
      if (fade.getX(i) > 0.05) {
        expect(y).toBeGreaterThanOrEqual(terrainTriangleHeightAt(x, z, carved) + LAKE_BED_LIFT - 0.002);
      }
      maxFade = Math.max(maxFade, fade.getX(i));
    }
    expect(maxFade).toBeGreaterThan(0.9);
    water.dispose();
    bed.dispose();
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
    expect(exc[center]).toBeCloseTo(-1.5, 4);
    expect(exc[0]).toBe(0);
    const restored = undoPoolExcavation(exc, [pool]);
    expect(restored[center]).toBeCloseTo(0, 5);
  });

  it('偏移人工湖的开挖坑跟随池子世界坐标，不会错挖到原点', () => {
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
    // 湖泊岸坡平滑过渡，最近地形格点略偏离池心，深度接近设定值即可
    expect(Math.abs(at(20, -10) + 1.5)).toBeLessThan(0.12);
    expect(at(0, 0)).toBe(0);
    expect(undoPoolExcavation(exc, [pool])[Math.round((-10 + TERRAIN_SIZE / 2) / TERRAIN_SPACING) * TERRAIN_COLS + Math.round((20 + TERRAIN_SIZE / 2) / TERRAIN_SPACING)]).toBeCloseTo(0, 5);
  });

  it('构建湖水装配包含鹅卵石湖底与水面，且不含竖直瓷砖墙 / 压顶', () => {
    const pool: PascalPool = {
      id: 'pool-build', x: 2, z: -3, rx: 3, rz: 2, depth: 1.4, waterLevel: -0.1,
      shape: 'circle', interiorFinish: 'natural-pebble-aqua', waterPreset: 'vivid-aqua',
      waterMode: 'calm',
    };
    const built = buildPascalPool(pool, 0);
    expect(built.group.getObjectByName('pool-shell-floor')).not.toBeNull();
    expect(built.group.getObjectByName('pool-shell-walls')).toBeUndefined();
    expect(built.group.getObjectByName('pool-coping')).toBeUndefined();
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

  it('创建 / 选中 / 更新 / 删除天然湖与人工湖，互斥选中与地形更新同步', () => {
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
    // 鹅卵石湖底直接由真实地形承载，不再用 discard 开洞
    expect(terrainPoolCutoutUniforms.uPoolCutoutCounts.value[0]).toBe(0);
    expect(useWaterStore.getState().terrainHeights).not.toBeNull();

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

describe('湖面多方向色散波场', () => {
  it('多组行波覆盖四个象限且无近似平行波，频率与相速递增、波幅递减', () => {
    expect(MULTI_WAVE_COMPONENTS.length).toBeGreaterThanOrEqual(6);
    const angles = MULTI_WAVE_COMPONENTS.map(([dx, dy]) => Math.atan2(dy, dx));
    const quadrants = new Set(angles.map((a) => Math.floor(((a + Math.PI) / (Math.PI / 2))) % 4));
    expect(quadrants.size).toBe(4);
    for (let i = 0; i < angles.length; i += 1) {
      for (let j = i + 1; j < angles.length; j += 1) {
        const delta = Math.abs(Math.atan2(Math.sin(angles[i]! - angles[j]!), Math.cos(angles[i]! - angles[j]!)));
        expect(delta).toBeGreaterThan(0.25);
      }
    }
    for (let i = 1; i < MULTI_WAVE_COMPONENTS.length; i += 1) {
      expect(MULTI_WAVE_COMPONENTS[i]![2]).toBeGreaterThan(MULTI_WAVE_COMPONENTS[i - 1]![2]);
      expect(MULTI_WAVE_COMPONENTS[i]![3]).toBeGreaterThan(MULTI_WAVE_COMPONENTS[i - 1]![3]);
      expect(MULTI_WAVE_COMPONENTS[i]![4]).toBeLessThan(MULTI_WAVE_COMPONENTS[i - 1]![4]);
    }
  });

  it('从水下仰视按临界角构造斯涅尔窗与全内反射，窗外映出湖底而非一片蓝色', () => {
    expect(POOL_WATER_FRAGMENT_SHADER).toContain('if (!gl_FrontFacing)');
    expect(POOL_WATER_FRAGMENT_SHADER).toContain('vec3 refr = refract(toSurface, -snellNormal, 1.333)');
    expect(POOL_WATER_FRAGMENT_SHADER).toContain('refrView = refract(toSurface, -normalUp, 1.333)');
    expect(POOL_WATER_FRAGMENT_SHADER).toContain('float critical = 0.6614');
    expect(POOL_WATER_FRAGMENT_SHADER).toContain('vec4 clip = uViewProj *');
    expect(POOL_WATER_FRAGMENT_SHADER).toContain('vec3 bed = texture2D(uRefractionTex');
    expect(POOL_WATER_FRAGMENT_SHADER).toContain('float rim =');
    expect(POOL_WATER_FRAGMENT_SHADER).toContain('uniform float uUnderwaterTransparency;');
    expect(POOL_WATER_FRAGMENT_SHADER).toMatch(
      /float alpha = mix\(1\.0 - uUnderwaterTransparency, 0\.96, smoothstep\(0\.0, 0\.8, window\)\)/,
    );
    expect(POOL_WATER_FRAGMENT_SHADER).toMatch(/gl_FragColor = vec4\(color, alpha\)/);
  });

  it('水下窗外透明度可作为共享 uniform 调节并限幅，检查器参数即时生效', () => {
    setUnderwaterTransparency(0.8);
    expect(poolSharedUniforms.uUnderwaterTransparency.value).toBeCloseTo(0.8);
    setUnderwaterTransparency(2);
    expect(poolSharedUniforms.uUnderwaterTransparency.value).toBe(0.9);
    setUnderwaterTransparency(-1);
    expect(poolSharedUniforms.uUnderwaterTransparency.value).toBe(0);
    setUnderwaterTransparency(0.56);
  });
});

describe('Pascal 水面昼夜光照同步', () => {
  const colorCloseTo = (a: THREE.Color, b: THREE.Color, eps = 1e-6): boolean =>
    Math.abs(a.r - b.r) < eps && Math.abs(a.g - b.g) < eps && Math.abs(a.b - b.b) < eps;

  it('白天沿用 Pascal 原日照，暮光到夜晚按月光与夜空连续衰减', () => {
    const day = new THREE.Vector3(0.5, 0.8, 0.3).normalize();
    setPascalWaterLighting(day);
    expect(pascalWaterNightFactor(day)).toBe(0);
    expect(poolSharedUniforms.uNightFactor.value).toBe(0);
    expect(poolSharedUniforms.uAmbient.value).toBeCloseTo(1, 5);
    expect(poolSharedUniforms.uSunDir.value.distanceTo(day)).toBeLessThan(1e-6);
    expect(colorCloseTo(poolSharedUniforms.uSunColor.value, new THREE.Color('#fff8e7'))).toBe(true);
    expect(colorCloseTo(poolSharedUniforms.uSkyTop.value, new THREE.Color('#1260a6'))).toBe(true);
    expect(colorCloseTo(poolSharedUniforms.uSkyBottom.value, new THREE.Color('#d8eef9'))).toBe(true);

    const dusk = new THREE.Vector3(0.7, -0.12, 0.3).normalize();
    setPascalWaterLighting(dusk);
    const duskNight = pascalWaterNightFactor(dusk);
    expect(duskNight).toBeGreaterThan(0);
    expect(duskNight).toBeLessThan(1);
    expect(poolSharedUniforms.uAmbient.value).toBeLessThan(1);
    expect(poolSharedUniforms.uAmbient.value).toBeGreaterThan(0.06);

    const night = new THREE.Vector3(0.5, -0.6, 0.3).normalize();
    setPascalWaterLighting(night);
    expect(poolSharedUniforms.uNightFactor.value).toBeCloseTo(1, 5);
    expect(poolSharedUniforms.uAmbient.value).toBeCloseTo(0.06, 5);
    // 与海洋 Ocean.js 同源：保留真实天文太阳方向（地平线以下），由 shader 切月光
    expect(poolSharedUniforms.uSunDir.value.distanceTo(night)).toBeLessThan(1e-6);
    expect(poolSharedUniforms.uSunDir.value.y).toBeLessThan(0);
    expect(colorCloseTo(poolSharedUniforms.uSkyBottom.value, new THREE.Color('#263859'))).toBe(true);
    expect(poolSharedUniforms.uSunColor.value.b).toBeGreaterThan(poolSharedUniforms.uSunColor.value.r);
    expect(poolSharedUniforms.uSunColor.value.r).toBeLessThan(0.2);

    // 人工湖与天然湖共享同一昼夜与天空 uniform，无需重建材质
    const poolMat = createPoolWaterMaterial('crystal-clear');
    const pondMat = createPascalPondMaterial({ quality: 'clear', shoreFadeDistance: 0.5 });
    expect(poolMat.uniforms.uNightFactor).toBe(poolSharedUniforms.uNightFactor);
    expect(pondMat.uniforms.uNightFactor).toBe(poolSharedUniforms.uNightFactor);
    expect(poolMat.uniforms.uCloudCover).toBe(poolSharedUniforms.uCloudCover);
    expect(pondMat.uniforms.uCloudCover).toBe(poolSharedUniforms.uCloudCover);
    expect(POOL_WATER_FRAGMENT_SHADER).toContain('uniform float uNightFactor;');
    expect(POOL_WATER_FRAGMENT_SHADER).toContain('float nightLight = mix(1.0, 0.22, uNightFactor);');
    expect(POOL_WATER_FRAGMENT_SHADER).toContain('vec3 lightDir = oceanLightDir(solarDir);');
    expect(POOL_WATER_FRAGMENT_SHADER).toContain('vec3 sky = atmosphere(Rsky, solarDir);');
    setPascalWaterLighting(day);
  });
});

describe('水下斯涅尔窗与海洋同源细节', () => {
  it('窗缘采用海洋三层以上细节法线与物理全内反射判定，并叠加同源细碎波光', () => {
    const shader = POOL_WATER_FRAGMENT_SHADER;
    expect(shader).toContain('detailNormal(vWorldPos.xz * uDetailScale, uMotionTime, 1.0)');
    expect(shader).toContain('detailNormal(vWorldPos.xz * uDetailScale * 3.7 + 11.0');
    expect(shader).toContain('detailNormal(vWorldPos.xz * uDetailScale * 11.0 + 31.0');
    expect(shader).toContain('detailNormal(vWorldPos.xz * uDetailScale * 26.0 + 73.0');
    expect(shader).toContain('float fres = fresnelF(ci, 0.02);');
    expect(shader).toContain('step(1e-4, dot(refr, refr))');
    expect(shader).toContain('smoothstep(critical - 0.005, critical + 0.005, ci)');
    expect(shader).toContain('float ceilShimmer = fbm(vWorldPos.xz * 0.5 + uWindDir * uMotionTime * 0.5, 4);');
    expect(shader).toContain('vec3 winSky = atmosphere(refrSkyDir, uSunDir);');
    expect(shader).toContain('float alpha = mix(1.0 - uUnderwaterTransparency, 0.96');
    // 不再使用宽平滑带 + 低频噪声扰动临界角
    expect(shader).not.toContain('smoothstep(critical - 0.02, critical + 0.035');
    expect(shader).not.toContain('edgeNoise');
  });

  it('人工湖与天然湖共享海洋同源的细节/风向 uniform，且只读同步海洋值', () => {
    const poolMat = createPoolWaterMaterial('crystal-clear');
    const pondMat = createPascalPondMaterial({ quality: 'clear', shoreFadeDistance: 0.5 });
    for (const key of ['uWindDir', 'uDetailScale', 'uDetailStrength'] as const) {
      expect(poolMat.uniforms[key]).toBe(poolSharedUniforms[key]);
      expect(pondMat.uniforms[key]).toBe(poolSharedUniforms[key]);
    }
    const wind = new THREE.Vector2(0.6, 0.8);
    syncPascalWaterSky(new THREE.Vector3(0.4, 0.7, 0.2), 0.35, {
      scale: 0.42,
      strength: 0.22,
      windDir: wind,
    });
    expect(poolSharedUniforms.uDetailScale.value).toBeCloseTo(0.42, 5);
    expect(poolSharedUniforms.uDetailStrength.value).toBeCloseTo(0.22, 5);
    expect(poolSharedUniforms.uWindDir.value.distanceTo(wind)).toBeLessThan(1e-6);
    expect(poolSharedUniforms.uCloudCover.value).toBeCloseTo(0.35, 5);
  });

  it('雕刻湖泊复用海洋参数定义与海洋色板，并映射到湖泊水面材质', () => {
    expect(LAKE_OCEAN_PARAM_SPECS.map((s) => s.id)).toEqual([
      'uShallowColor', 'uDeepColor', 'uFoamColor', 'uClarity', 'uDepthFalloff', 'uSSSStrength',
      'uRefractStrength', 'uSSRStrength', 'uSunGlitter', 'uRoughness', 'uDetailStrength',
      'uDetailScale', 'uFoamCoverage', 'uFoamOpacity', 'uShoreFoamWidth',
    ]);
    const defaults = resolveLakeOceanParams();
    expect(defaults['uShallowColor']).toBe('#65c5c4');
    expect(defaults['uDeepColor']).toBe('#053248');
    expect(defaults['uFoamColor']).toBe('#f9fdff');

    const mapped = mapLakeOceanToPool();
    expect(mapped.pascalOverrides.shallowWaterColor).toBe('#65c5c4');
    expect(mapped.pascalOverrides.deepWaterColor).toBe('#053248');
    expect(mapped.pascalOverrides.intersectionColor).toBe('#f9fdff');
    expect(mapped.lakeUniforms.uLakeDepthFalloff).toBeCloseTo(0.16, 5);
    expect(mapped.lakeUniforms.uLakeFoamOpacity).toBeCloseTo(0.95, 5);

    const golden = lakeOceanPresetOverrides('Golden Hour');
    expect(golden['uShallowColor']).toBe('#3f9f9a');
    expect(golden['uDeepColor']).toBe('#08283b');
    expect(golden['uFoamColor']).toBe('#fff1df');
    expect(golden['uSunGlitter']).toBe(0.55);
    expect(golden['sunElevation']).toBeUndefined();
    const goldenMapped = mapLakeOceanToPool(golden);
    expect(goldenMapped.pascalOverrides.shallowWaterColor).toBe('#3f9f9a');
    expect(goldenMapped.pascalOverrides.specularStrength).toBeGreaterThan(
      mapped.pascalOverrides.specularStrength as number,
    );

    const custom = mapLakeOceanToPool({ uShallowColor: '#112233', uDepthFalloff: 0.3 });
    expect(custom.pascalOverrides.shallowWaterColor).toBe('#112233');
    expect(custom.lakeUniforms.uLakeDepthFalloff).toBeCloseTo(0.3, 5);
  });
});
