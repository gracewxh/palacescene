/**
 * Pascal 天然湖 / 人工湖完整移植统一入口。
 * 与 palacescene 的地形高度图、场景组、折射通道对接；不依赖 three/webgpu / TSL。
 */
import * as THREE from 'three';
import { TERRAIN_COLS, TERRAIN_SIZE, TERRAIN_SPACING } from '../builders/terrainBuilder';
import { analyzePondBasin, buildPondSurface } from './pondBasin';
import { createPascalPondMaterial, tickPondWater } from './pondAppearance';
import { buildPondShoreGeometry, createPondShoreDistances } from './pondShoreline';
import { buildPondBedGeometry, createPondBedMaterial, type PondBedStyle } from './pondBed';
import { buildPondPropGeometry } from './pondProps';
import { createPoolWaterMaterial, poolSharedUniforms, poolWaveSimulation, setPascalWaterLighting, tickPoolWater } from './poolWaterEffect';
import { createLakeBedMaterial } from './poolFinish';
import { applyPoolExcavation, buildLakeBedGeometry, buildLakeWaterGeometry, createPoolOutline } from './poolGeometry';
import { resolveWaterSettings } from './poolPresets';
import {
  buildRiverAlluvialGeometry,
  buildRiverBedGeometry,
  buildRiverSurfaceGeometry,
} from './riverGeometry';
import {
  buildRiverProfile,
  riverCutoutOutline,
  riverPathOf,
  snapRiverPathToBed,
  terrainFieldFromHeights,
  type RiverPath,
  type RiverProfile,
} from './riverRoute';
import {
  createRiverAlluvialMaterial,
  createRiverBedMaterial,
  createRiverWaterMaterial,
  setRiverBankUniforms,
  tickRiverSystems,
} from './riverWater';
import type { PascalPool, PascalPond, PascalRiver, PascalTerrainField, PondSurface, Point2 } from './types';

export * from './types';
export * from './riverRoute';
export * from './riverGeometry';
export * from './riverWater';
export { POND_LEVEL_STEP, analyzePondBasin, buildPondSurface, buildPondContourPositions, nextPondLevel, pondSurfaceDepthAt, surfaceHeightAt } from './pondBasin';
export { createPascalPondMaterial, POND_WATER_APPEARANCE, tickPondWater, setPondSunDirection } from './pondAppearance';
export { extractPondShorelineContours, createPondShoreDistances, buildPondShoreGeometry } from './pondShoreline';
export { buildPondBedGeometry, createPondBedMaterial, POND_BED_STYLE_LABELS, POND_BED_LIFT } from './pondBed';
export type { PondBedStyle } from './pondBed';
export { buildPondPropGeometry, pondPropFitsSurface } from './pondProps';
export { poolSharedUniforms, poolWaveSimulation, tickPoolWater, createPoolWaterMaterial, setUnderwaterTransparency, setPascalWaterLighting, pascalWaterNightFactor, PASCAL_CAUSTICS_GLSL } from './poolWaterEffect';
export { createLakeBedMaterial, createPoolLinerMaterial } from './poolFinish';
export { getLakeGrassTexture, getLakePebbleTexture } from './lakeTextures';
export { WATER_PRESET_SETTINGS, WATER_PRESET_LABELS, POOL_FINISH_SETTINGS, POOL_FINISH_LABELS, WATER_PRESET_TEXTURES, WATER_ASSET_URLS, loadWaterTexture, resolveWaterSettings, WATER_MOTION_RATES } from './poolPresets';
export {
  LAKE_BED_LIFT,
  LAKE_SHORE_SOFT,
  applyPoolExcavation,
  buildLakeBedGeometry,
  buildLakeWaterGeometry,
  createPoolOutline,
  createPoolFloorGeometry,
  createPoolWallGeometry,
  createPoolCopingGeometry,
  createPoolWaterGeometry,
  lakeBedYAt,
  polygonDistance,
  poolBankWidth,
  poolInwardT,
  terrainTriangleHeightAt,
} from './poolGeometry';
export { useWaterStore, terrainHeightsWithPools } from './waterStore';

export { terrainFieldFromHeights };

/** Pascal site 多边形：地形内缩 1 格，使优先洪泛在场地边缘停止 */
export function terrainBoundary(): Point2[] {
  const half = TERRAIN_SIZE / 2 - TERRAIN_SPACING;
  return [[-half, -half], [half, -half], [half, half], [-half, half]];
}

export function pondShoreFadeDistance(): number {
  return Math.max(0.22, Math.min(1.2, TERRAIN_SPACING * 1.4));
}

export interface BuiltPond {
  group: THREE.Group;
  surface: PondSurface;
  basin: ReturnType<typeof analyzePondBasin>;
}

/** 构建 Pascal 天然湖（水面 + 岸线石 + 睡莲 / 锦鲤） */
export function buildPascalPond(
  pond: PascalPond,
  terrain: PascalTerrainField,
  options?: {
    foamStrength?: number;
    shoreFadeEnabled?: boolean;
    shoreWashEnabled?: boolean;
    rippleStrengthScale?: number;
    waterCover?: number;
    bedStyle?: PondBedStyle;
  },
): BuiltPond | null {
  const basin = analyzePondBasin(terrain, terrainBoundary(), pond.seed);
  if (!basin) return null;
  const surface = buildPondSurface(basin, pond.waterLevel);
  const group = new THREE.Group();
  group.name = 'environment-pond';
  group.userData.waterId = pond.id;
  group.userData.isPascalPond = true;
  group.userData.bottomLevel = basin.bottomLevel;
  group.userData.spillLevel = basin.spillLevel;
  group.userData.waterLevel = surface.level;
  group.userData.waterArea = surface.area;
  if (surface.level === null || surface.positions.length === 0) {
    return { group, surface, basin };
  }

  const fade = pondShoreFadeDistance();
  const shoreDistances = createPondShoreDistances(surface, fade);
  // 水下地形自动贴面（水草淤泥 / 鹅卵石 / 细沙），贴合盆地真实高程并在岸线淡出
  const bed = new THREE.Mesh(buildPondBedGeometry(surface, terrain, shoreDistances), createPondBedMaterial(options?.bedStyle ?? 'weed'));
  bed.name = 'environment-pond-bed';
  bed.castShadow = false;
  bed.receiveShadow = true;
  bed.renderOrder = 1;
  bed.userData.waterId = pond.id;
  group.add(bed);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(surface.positions, 3));
  geo.setAttribute('waterDepth', new THREE.Float32BufferAttribute(surface.depths, 1));
  geo.setAttribute('shoreDistance', new THREE.Float32BufferAttribute(shoreDistances, 1));
  // 与人工湖水面共享着色器需要 uv 属性（用于波相位 / 状态采样）
  const uvs = new Float32Array(surface.depths.length * 2);
  for (let i = 0; i < surface.depths.length; i += 1) {
    uvs[i * 2] = surface.positions[i * 3] / 12;
    uvs[i * 2 + 1] = surface.positions[i * 3 + 2] / 12;
  }
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  const normals = new Float32Array(surface.depths.length * 3);
  for (let i = 0; i < surface.depths.length; i += 1) normals[i * 3 + 1] = 1;
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.computeBoundingBox();
  geo.computeBoundingSphere();

  const material = createPascalPondMaterial({
    quality: pond.quality,
    shoreFadeDistance: fade,
    foamStrength: options?.foamStrength,
    shoreFadeEnabled: options?.shoreFadeEnabled,
    shoreWashEnabled: options?.shoreWashEnabled,
    rippleStrengthScale: options?.rippleStrengthScale,
    waterCover: options?.waterCover,
  });
  const water = new THREE.Mesh(geo, material);
  water.name = 'environment-pond-water';
  water.castShadow = false;
  water.receiveShadow = false;
  water.renderOrder = 2;
  water.userData.waterId = pond.id;
  water.userData.isPascalPond = true;
  group.add(water);

  if (pond.shoreline === 'rocky') {
    group.add(buildPondShoreGeometry(surface, terrain, pond.id));
  }
  if (pond.props.length > 0) {
    group.add(buildPondPropGeometry(pond.props, surface));
  }
  return { group, surface, basin };
}

export interface BuiltPool {
  group: THREE.Group;
  outline: Point2[];
  waterMaterial: THREE.ShaderMaterial;
  linerMaterial: THREE.MeshStandardMaterial;
}

/**
 * 构建人工湖（沿地形缓坡湖盆、鹅卵石湖底 + 青草岸、透明波动水面）。
 * baseHeights 为未挖此池前的地形高度（含河流河谷），用于让湖底贴合当地地面。
 */
export function buildPascalPool(
  pool: PascalPool,
  groundY: number,
  baseHeights?: ArrayLike<number>,
): BuiltPool {
  const local = createPoolOutline(pool.shape, pool.rx, pool.rz);
  const outline: Point2[] = local.map(([x, z]) => [x + pool.x, z + pool.z] as Point2);
  const settings = resolveWaterSettings(pool.waterPreset, pool.waterOverrides);
  poolWaveSimulation.setSettings(settings, pool.waterMode);
  poolWaveSimulation.setBoundary(outline.map(([x, z]) => [x, z]));

  const linerMaterial = createLakeBedMaterial(pool.interiorFinish, pool.waterPreset, pool.waterOverrides);
  linerMaterial.userData.poolUniforms['uWaterY'].value = pool.waterLevel;
  // 自然湖岸边无需羽化与白沫，浅水色与地形青草过渡柔和
  const waterOverrides = {
    shallowWaterColor: '#6ab59a',
    shorelineStrength: 0,
    intersectionStrength: 0,
    ...pool.waterOverrides,
  };
  const waterMaterial = createPoolWaterMaterial(pool.waterPreset, waterOverrides, pool.waterMode);

  const group = new THREE.Group();
  group.name = 'pool-assembly';
  group.position.set(pool.x, groundY, pool.z);
  group.userData.waterId = pool.id;
  group.userData.isPascalPool = true;

  const base = baseHeights ?? new Float32Array(TERRAIN_COLS * TERRAIN_COLS);
  const floor = new THREE.Mesh(buildLakeBedGeometry(pool, outline, base, groundY), linerMaterial);
  floor.name = 'pool-shell-floor';
  floor.receiveShadow = true;
  floor.userData.waterId = pool.id;
  group.add(floor);

  const water = new THREE.Mesh(buildLakeWaterGeometry(pool, outline, base, groundY), waterMaterial);
  water.name = 'pool-water';
  water.renderOrder = 1;
  water.raycast = () => undefined;
  water.userData.waterId = pool.id;
  water.userData.isPoolWater = true;
  group.add(water);

  return { group, outline, waterMaterial, linerMaterial };
}

export interface BuiltRiver {
  group: THREE.Group;
  path: RiverPath;
  profile: RiverProfile;
  /** 地形裁剪轮廓（世界 XZ），传给 setTerrainPoolCutouts */
  outline: Point2[];
}

/** 构建写实自然河流（非对称冲积滩 + 连续纵坡多层流向波水面 + 湿润岸线） */
export function buildPascalRiver(river: PascalRiver, terrain: PascalTerrainField): BuiltRiver | null {
  setRiverBankUniforms(river);
  let path = riverPathOf(river);
  if (path.stations.length < 2 || path.length < 2) return null;
  // 注入已有河床：轻微吸附到真实槽心，使流动水精准落入事先挖好的河槽
  if (river.useExistingBed) path = snapRiverPathToBed(path, river, terrain);
  const profile = buildRiverProfile(river, path, terrain);
  const outline = riverCutoutOutline(river, path);
  if (outline.length < 3) return null;

  const impactsUniform: THREE.IUniform<THREE.Vector4[]> = {
    value: Array.from({ length: 8 }, () => new THREE.Vector4(0, 0, -100, 0)),
  };
  const countUniform: THREE.IUniform<number> = { value: 0 };
  const rockWakesUniform: THREE.IUniform<THREE.Vector4[]> = {
    value: Array.from({ length: 16 }, () => new THREE.Vector4(0, 0, 1, 0)),
  };
  const wakeCountUniform: THREE.IUniform<number> = { value: 0 };

  const group = new THREE.Group();
  group.name = 'river-assembly';
  group.userData.waterId = river.id;
  group.userData.waterKind = 'river';
  group.userData.isPascalRiver = true;
  group.userData.waterLevels = [...profile.levels];
  group.userData.fallPositions = [...profile.fallPositions];

  const bed = new THREE.Mesh(
    buildRiverBedGeometry(river, path, profile, terrain),
    createRiverBedMaterial(river),
  );
  bed.name = 'river-bed';
  bed.castShadow = false;
  bed.receiveShadow = true;
  bed.userData.waterId = river.id;
  bed.userData.waterKind = 'river';
  group.add(bed);

  // 凸岸冲积滩与两岸湿润深色过渡带（贴真实地形，接收暖阳软阴影）
  const alluvial = new THREE.Mesh(
    buildRiverAlluvialGeometry(river, path, profile, terrain),
    createRiverAlluvialMaterial(),
  );
  alluvial.name = 'river-alluvial';
  alluvial.castShadow = false;
  alluvial.receiveShadow = true;
  alluvial.renderOrder = 1;
  alluvial.userData.waterId = river.id;
  alluvial.userData.waterKind = 'river';
  group.add(alluvial);

  const waterMaterial = createRiverWaterMaterial(
    river, impactsUniform, countUniform, rockWakesUniform, wakeCountUniform,
  );
  // 单一连续纵坡水面贯穿全河：跌坎处顺坡陡降，不再切出横向断边露出河床
  const surfaceGeo = buildRiverSurfaceGeometry(river, path, profile, terrain, 'all');
  if (surfaceGeo) {
    const water = new THREE.Mesh(surfaceGeo, waterMaterial);
    water.name = 'river-water-0';
    water.renderOrder = 2;
    water.userData.waterId = river.id;
    water.userData.waterKind = 'river';
    group.add(water);
  }

  return { group, path, profile, outline };
}

/**
 * 地形雕刻时从「已开挖显示高度」反推基础高度，避免人工湖坑在每次笔刷抬笔后重复叠加下沉。
 * 做法：对当前基础高度单独计算每座人工湖的开挖结果，把实测高度与该结果的差值累加回基础高度。
 */
export function undoPoolExcavation(heights: Float32Array, pools: readonly PascalPool[]): Float32Array {
  if (pools.length === 0) return heights;
  const base = Float32Array.from(heights);
  for (const pool of pools) {
    const display = applyPoolExcavation(base, [pool]);
    for (let i = 0; i < base.length; i += 1) base[i] += heights[i]! - display[i]!;
  }
  return base;
}

export function tickPascalWater(dt: number): void {
  tickPondWater(dt);
  tickPoolWater(dt);
  tickRiverSystems(dt);
}

/** 折射 Pass 中只隐藏水面 / 水帘 / 飞溅，保留瓷砖池底、河床岩石与地形可见 */
export function setPascalWaterSurfaceVisible(scene: THREE.Scene | null, visible: boolean): void {
  const root = scene?.getObjectByName('pascal-water');
  if (!root) return;
  root.traverse((obj) => {
    if (obj.name === 'pool-water' || obj.name === 'environment-pond-water') {
      obj.visible = visible;
    } else if (
      obj.name.startsWith('river-') &&
      obj.name !== 'river-bed' &&
      obj.name !== 'river-rocks' &&
      obj.name !== 'river-alluvial' &&
      obj.name !== 'river-grass'
    ) {
      obj.visible = visible;
    }
  });
}

export function hasPascalWater(scene: THREE.Scene | null): boolean {
  const root = scene?.getObjectByName('pascal-water');
  return Boolean(root && root.children.length > 0);
}

export function setPoolRefractionTarget(
  color: THREE.Texture | null,
  depth: THREE.DepthTexture | null,
  width: number,
  height: number,
  near?: number,
  far?: number,
): void {
  poolSharedUniforms.uRefractionTex.value = color;
  poolSharedUniforms.uDepthTex.value = depth;
  poolSharedUniforms.uHasRefraction.value = color !== null && depth !== null ? 1 : 0;
  poolSharedUniforms.uResolution.value.set(width, height);
  if (typeof near === 'number' && Number.isFinite(near)) poolSharedUniforms.uNear.value = near;
  if (typeof far === 'number' && Number.isFinite(far)) poolSharedUniforms.uFar.value = far;
  // 天然湖与人工湖共享同一张无水面折射副本与同一套 uniform，透出真实水底并按波纹扭曲
}

/**
 * 将当前真实太阳方向、天空云覆盖率与海洋涟漪细节（只读）同步到湖 / 河水面。
 * 细节法线与海洋完全同源，使水下斯涅尔窗边缘同样细碎起伏。
 */
export function syncPascalWaterSky(
  sunDir: THREE.Vector3,
  cloudCover: number,
  detail?: { scale?: number; strength?: number; windDir?: THREE.Vector2 },
): void {
  setPascalWaterLighting(sunDir);
  poolSharedUniforms.uCloudCover.value = cloudCover;
  if (typeof detail?.scale === 'number' && Number.isFinite(detail.scale)) {
    poolSharedUniforms.uDetailScale.value = detail.scale;
  }
  if (typeof detail?.strength === 'number' && Number.isFinite(detail.strength)) {
    poolSharedUniforms.uDetailStrength.value = detail.strength;
  }
  if (detail?.windDir) {
    poolSharedUniforms.uWindDir.value.copy(detail.windDir);
  }
}

/** 同步相机 view-projection，供水下斯涅尔窗按真实折射方向采样当前帧无水面副本 */
export function setPoolUnderwaterMatrices(camera: THREE.Camera): void {
  camera.updateMatrixWorld();
  poolSharedUniforms.uViewProj.value
    .copy(camera.projectionMatrix)
    .multiply(camera.matrixWorldInverse);
}
