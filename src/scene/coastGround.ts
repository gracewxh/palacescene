/**
 * 海岸地面高度：编辑器地形（200×200m 高度场）+ 四周向海床倾斜的沙滩裙边。
 *
 * 所有「站在海边 / 下水」的物理都走这里，保证三处一致：
 * - 渲染：CoastEnvironment 用 coastGroundY 生成裙边网格顶点，与地形边缘严丝合缝；
 * - 漫游：WalkController 采样脚下地面（地形内取高度场，地形外取裙边）；
 * - UI：「站在海边漫游」按钮用 pickShoreViewpoint 选一个面向大海的落脚点。
 *
 * 纯函数、不依赖 THREE / DOM，可直接单测。
 */
import { TERRAIN_SIZE, heightAt } from '../builders/terrainBuilder';

export {
  COAST_SEA_LEVEL_MAX,
  COAST_SEA_LEVEL_MIN,
  DEFAULT_COAST_SEA_LEVEL,
  clampCoastSeaLevel,
} from './coastDefaults';

/** 地形半边长（米）：±100 */
export const COAST_HALF = TERRAIN_SIZE / 2;
/** 沙滩裙边从地形边缘向外的宽度（米） */
export const COAST_SKIRT_WIDTH = 40;
/** 裙边外缘 / 深海海床高度：与海洋 Floor 的默认深度一致 */
export const COAST_SEABED_Y = -22;

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

/**
 * 海岸地面高度（世界 Y）：
 * - 点在地形范围内：直接取地形高度；
 * - 地形外：以最近的边界点为起点，沿向外的距离做 smoothstep 下坡，直到海床高度。
 *   边缘处与地形高度连续，越往外越深，海平面与裙边的交线自然形成海岸线。
 */
export function coastGroundY(x: number, z: number, heights: ArrayLike<number>): number {
  const cx = clamp(x, -COAST_HALF, COAST_HALF);
  const cz = clamp(z, -COAST_HALF, COAST_HALF);
  const edgeH = heightAt(cx, cz, heights);
  const d = Math.hypot(x - cx, z - cz);
  if (d <= 1e-6) return edgeH;
  const t = Math.min(1, d / COAST_SKIRT_WIDTH);
  const s = t * t * (3 - 2 * t);
  return edgeH + (COAST_SEABED_Y - edgeH) * s;
}

/** 该点水面以下的深度（米）；不在水下的点返回 0 */
export function coastWaterDepth(
  x: number,
  z: number,
  heights: ArrayLike<number>,
  seaLevel: number,
): number {
  return Math.max(0, seaLevel - coastGroundY(x, z, heights));
}

export interface ShoreViewpoint {
  x: number;
  z: number;
  /** 落脚点地面高度（漫游时再加眼高） */
  groundY: number;
  /** 面向大海的水平方向（单位向量） */
  lookX: number;
  lookZ: number;
}

/**
 * 选一个面向大海的岸边落脚点：沿地形四边采样，取边界高度最低的一侧
 * （同高度时保留默认的东侧正中），站在边界内侧 4m 处并朝外看。
 */
export function pickShoreViewpoint(heights: ArrayLike<number>): ShoreViewpoint {
  const half = COAST_HALF;
  let bestX = half;
  let bestZ = 0;
  let bestH = heightAt(half, 0, heights);
  let bestNx = 1;
  let bestNz = 0;
  const steps = 32;
  for (let i = 1; i < steps; i += 1) {
    const v = -half + (i / steps) * half * 2;
    const samples: ReadonlyArray<{ x: number; z: number; nx: number; nz: number }> = [
      { x: v, z: -half, nx: 0, nz: -1 },
      { x: v, z: half, nx: 0, nz: 1 },
      { x: -half, z: v, nx: -1, nz: 0 },
      { x: half, z: v, nx: 1, nz: 0 },
    ];
    for (const s of samples) {
      const h = heightAt(s.x, s.z, heights);
      if (h < bestH - 1e-6) {
        bestH = h;
        bestX = s.x;
        bestZ = s.z;
        bestNx = s.nx;
        bestNz = s.nz;
      }
    }
  }
  const inset = 4;
  const x = bestX - bestNx * inset;
  const z = bestZ - bestNz * inset;
  return { x, z, groundY: coastGroundY(x, z, heights), lookX: bestNx, lookZ: bestNz };
}
