/**
 * Pascal 池塘 / 泳池完整移植统一入口。
 * 与 palacescene 的地形高度图、场景组、折射通道对接；不依赖 three/webgpu / TSL。
 */
import * as THREE from 'three';
import {
  TERRAIN_COLS,
  TERRAIN_SIZE,
  TERRAIN_SPACING,
  heightAt,
} from '../builders/terrainBuilder';
import { analyzePondBasin, buildPondSurface } from './pondBasin';
import { createPascalPondMaterial, tickPondWater } from './pondAppearance';
import { buildPondShoreGeometry, createPondShoreDistances } from './pondShoreline';
import { buildPondPropGeometry } from './pondProps';
import { createPoolWaterMaterial, poolSharedUniforms, poolWaveSimulation, tickPoolWater } from './poolWaterEffect';
import { createPoolLinerMaterial } from './poolFinish';
import { createPoolCopingGeometry, createPoolFloorGeometry, createPoolOutline, createPoolWallGeometry, createPoolWaterGeometry } from './poolGeometry';
import { resolveWaterSettings } from './poolPresets';
import type { PascalPool, PascalPond, PascalTerrainField, PondSurface, Point2 } from './types';

export * from './types';
export { POND_LEVEL_STEP, analyzePondBasin, buildPondSurface, buildPondContourPositions, nextPondLevel, pondSurfaceDepthAt, surfaceHeightAt } from './pondBasin';
export { createPascalPondMaterial, POND_WATER_APPEARANCE, tickPondWater, setPondSunDirection } from './pondAppearance';
export { extractPondShorelineContours, createPondShoreDistances, buildPondShoreGeometry } from './pondShoreline';
export { buildPondPropGeometry, pondPropFitsSurface } from './pondProps';
export { poolSharedUniforms, poolWaveSimulation, tickPoolWater, createPoolWaterMaterial, PASCAL_CAUSTICS_GLSL } from './poolWaterEffect';
export { createPoolLinerMaterial } from './poolFinish';
export { WATER_PRESET_SETTINGS, WATER_PRESET_LABELS, POOL_FINISH_SETTINGS, POOL_FINISH_LABELS, WATER_PRESET_TEXTURES, WATER_ASSET_URLS, loadWaterTexture, resolveWaterSettings, WATER_MOTION_RATES } from './poolPresets';
export { createPoolOutline, createPoolFloorGeometry, createPoolWallGeometry, createPoolCopingGeometry, createPoolWaterGeometry } from './poolGeometry';
export { useWaterStore, terrainHeightsWithPools } from './waterStore';

/** 把编辑器 Float 高度图量化成 Pascal Int16 地形场（step=0.01m，与 Pascal 一致） */
export function terrainFieldFromHeights(heights: ArrayLike<number>): PascalTerrainField {
  const step = 0.01;
  const data = new Int16Array(TERRAIN_COLS * TERRAIN_COLS);
  for (let i = 0; i < data.length; i += 1) {
    const h = heights[i] ?? 0;
    data[i] = Number.isFinite(h)
      ? Math.max(-32768, Math.min(32767, Math.round(h / step)))
      : 0;
  }
  return {
    origin: [-TERRAIN_SIZE / 2, -TERRAIN_SIZE / 2],
    spacing: TERRAIN_SPACING,
    cols: TERRAIN_COLS,
    rows: TERRAIN_COLS,
    step,
    heights: data,
  };
}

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

/** 构建 Pascal 池塘（水面 + 岸线石 + 睡莲 / 锦鲤） */
export function buildPascalPond(
  pond: PascalPond,
  terrain: PascalTerrainField,
  options?: {
    foamStrength?: number;
    shoreFadeEnabled?: boolean;
    shoreWashEnabled?: boolean;
    rippleStrengthScale?: number;
    waterCover?: number;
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
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(surface.positions, 3));
  geo.setAttribute('waterDepth', new THREE.Float32BufferAttribute(surface.depths, 1));
  geo.setAttribute('shoreDistance', new THREE.Float32BufferAttribute(createPondShoreDistances(surface, fade), 1));
  // 与泳池水面共享着色器需要 uv 属性（用于波相位 / 状态采样）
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

/** 构建 Pascal 泳池（真实瓷砖池底 / 池壁 + 压顶 + 透明波动水面） */
export function buildPascalPool(pool: PascalPool, groundY: number): BuiltPool {
  const local = createPoolOutline(pool.shape, pool.rx, pool.rz);
  const outline: Point2[] = local.map(([x, z]) => [x + pool.x, z + pool.z] as Point2);
  const settings = resolveWaterSettings(pool.waterPreset, pool.waterOverrides);
  poolWaveSimulation.setSettings(settings, pool.waterMode);
  poolWaveSimulation.setBoundary(outline.map(([x, z]) => [x, z]));

  const linerMaterial = createPoolLinerMaterial(pool.interiorFinish, pool.waterPreset, pool.waterOverrides);
  const waterMaterial = createPoolWaterMaterial(pool.waterPreset, pool.waterOverrides, pool.waterMode);

  const group = new THREE.Group();
  group.name = 'pool-assembly';
  group.position.set(pool.x, groundY, pool.z);
  group.userData.waterId = pool.id;
  group.userData.isPascalPool = true;

  const floor = new THREE.Mesh(createPoolFloorGeometry(local, pool.depth), linerMaterial);
  floor.name = 'pool-shell-floor';
  floor.receiveShadow = true;
  floor.userData.waterId = pool.id;
  group.add(floor);

  const walls = new THREE.Mesh(createPoolWallGeometry(local, pool.depth, 0.02), linerMaterial);
  walls.name = 'pool-shell-walls';
  walls.castShadow = true;
  walls.receiveShadow = true;
  walls.userData.waterId = pool.id;
  group.add(walls);

  const coping = new THREE.Mesh(
    createPoolCopingGeometry(local, 0.35, 0.02, 0.06),
    new THREE.MeshStandardMaterial({ color: 0xd8d4c8, roughness: 0.82, metalness: 0 }),
  );
  coping.name = 'pool-coping';
  coping.castShadow = true;
  coping.receiveShadow = true;
  coping.userData.waterId = pool.id;
  group.add(coping);

  const water = new THREE.Mesh(createPoolWaterGeometry(local, pool.waterLevel), waterMaterial);
  water.name = 'pool-water';
  water.renderOrder = 1;
  water.raycast = () => undefined;
  water.userData.waterId = pool.id;
  water.userData.isPoolWater = true;
  group.add(water);

  return { group, outline, waterMaterial, linerMaterial };
}

/**
 * 在地形高度图上挖出泳池坑（真实下沉，池底瓷砖不会埋在地下）。
 * 池内高度降至 groundY - depth - 0.12，外缘按地形网格间距平滑过渡。
 */
export function applyPoolExcavation(heights: Float32Array, pools: readonly PascalPool[]): Float32Array {
  if (pools.length === 0) return heights;
  const out = new Float32Array(heights);
  for (const pool of pools) {
    const groundY = heightAt(pool.x, pool.z, heights);
    // 轮廓必须平移到世界坐标，与地形顶点 (x, z) 同坐标系比较
    const outline: Point2[] = createPoolOutline(pool.shape, pool.rx, pool.rz).map(
      ([x, z]) => [x + pool.x, z + pool.z] as Point2,
    );
    const target = groundY - pool.depth - 0.12;
    // 地形网格间距 1.5625m：把开挖内缘外扩约一格，避免斜跨池壁的地形三角面插进池内
    const inner = TERRAIN_SPACING * 0.85;
    const margin = inner + 0.7;
    const minX = pool.x - pool.rx - margin;
    const maxX = pool.x + pool.rx + margin;
    const minZ = pool.z - pool.rz - margin;
    const maxZ = pool.z + pool.rz + margin;
    const c0 = Math.max(0, Math.floor((minX + TERRAIN_SIZE / 2) / TERRAIN_SPACING));
    const c1 = Math.min(TERRAIN_COLS - 1, Math.ceil((maxX + TERRAIN_SIZE / 2) / TERRAIN_SPACING));
    const r0 = Math.max(0, Math.floor((minZ + TERRAIN_SIZE / 2) / TERRAIN_SPACING));
    const r1 = Math.min(TERRAIN_COLS - 1, Math.ceil((maxZ + TERRAIN_SIZE / 2) / TERRAIN_SPACING));
    for (let r = r0; r <= r1; r += 1) {
      const z = -TERRAIN_SIZE / 2 + r * TERRAIN_SPACING;
      for (let c = c0; c <= c1; c += 1) {
        const x = -TERRAIN_SIZE / 2 + c * TERRAIN_SPACING;
        const dist = polygonDistance(x, z, outline);
        if (dist < inner) {
          out[r * TERRAIN_COLS + c] = Math.min(out[r * TERRAIN_COLS + c]!, target);
        } else if (dist < margin) {
          const t = (dist - inner) / (margin - inner);
          const smooth = t * t * (3 - 2 * t);
          const blended = target * (1 - smooth) + groundY * smooth;
          out[r * TERRAIN_COLS + c] = Math.min(out[r * TERRAIN_COLS + c]!, blended);
        }
      }
    }
  }
  return out;
}

/**
 * 地形雕刻时从「已开挖显示高度」反推基础高度，避免泳池坑在每次笔刷抬笔后重复叠加下沉。
 * 做法：对当前基础高度单独计算每座泳池的开挖结果，把实测高度与该结果的差值累加回基础高度。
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

function polygonDistance(x: number, z: number, polygon: readonly Point2[]): number {
  let inside = false;
  let minSquared = Infinity;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i]!;
    const b = polygon[j]!;
    if ((a[1] > z) !== (b[1] > z) && x < ((b[0] - a[0]) * (z - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    const len2 = dx * dx + dz * dz;
    const t = len2 > 0 ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / len2)) : 0;
    const px = a[0] + dx * t;
    const pz = a[1] + dz * t;
    minSquared = Math.min(minSquared, (x - px) * (x - px) + (z - pz) * (z - pz));
  }
  return inside ? -Math.sqrt(minSquared) : Math.sqrt(minSquared);
}

export function tickPascalWater(dt: number): void {
  tickPondWater(dt);
  tickPoolWater(dt);
}

/** 折射 Pass 中只隐藏水面，保留瓷砖池底 / 池壁与地形水底可见 */
export function setPascalWaterSurfaceVisible(scene: THREE.Scene | null, visible: boolean): void {
  const root = scene?.getObjectByName('pascal-water');
  if (!root) return;
  root.traverse((obj) => {
    if (obj.name === 'pool-water' || obj.name === 'environment-pond-water') {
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
  // 池塘与泳池共享同一张无水面折射副本与同一套 uniform，透出真实水底并按波纹扭曲
}
