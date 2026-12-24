import { describe, it, expect } from 'vitest';
import {
  COAST_HALF,
  COAST_SEABED_Y,
  COAST_SEA_LEVEL_MAX,
  COAST_SEA_LEVEL_MIN,
  COAST_SKIRT_WIDTH,
  DEFAULT_COAST_SEA_LEVEL,
  clampCoastSeaLevel,
  coastGroundY,
  coastWaterDepth,
  pickShoreViewpoint,
} from './coastGround';
import { TERRAIN_VERTEX_COUNT, heightAt } from '../builders/terrainBuilder';

function flatHeights(value = 0): Float32Array {
  return new Float32Array(TERRAIN_VERTEX_COUNT).fill(value);
}

describe('coastGroundY', () => {
  it('地形范围内与地形高度场完全一致', () => {
    const heights = flatHeights(2.5);
    for (const [x, z] of [
      [0, 0],
      [-50, 30],
      [COAST_HALF, -COAST_HALF],
      [COAST_HALF, 0.001],
    ] as const) {
      expect(coastGroundY(x, z, heights)).toBeCloseTo(heightAt(x, z, heights), 6);
    }
  });

  it('地形边界处连续：裙边从地形边缘高度起步', () => {
    const heights = flatHeights(1.2);
    for (const [x, z] of [
      [COAST_HALF, 0],
      [-COAST_HALF, 12],
      [0, COAST_HALF],
      [30, -COAST_HALF],
    ] as const) {
      expect(coastGroundY(x, z, heights)).toBeCloseTo(1.2, 6);
    }
  });

  it('向外单调下坡，裙边外缘到达海床，再远保持海床高度', () => {
    const heights = flatHeights(0);
    let prev = coastGroundY(COAST_HALF, 0, heights);
    for (let d = 2; d <= COAST_SKIRT_WIDTH; d += 2) {
      const y = coastGroundY(COAST_HALF + d, 0, heights);
      expect(y).toBeLessThan(prev);
      prev = y;
    }
    expect(coastGroundY(COAST_HALF + COAST_SKIRT_WIDTH, 0, heights)).toBeCloseTo(COAST_SEABED_Y, 6);
    // 裙边半程 = 中点 smoothstep(0.5) = 0.5
    expect(coastGroundY(COAST_HALF + COAST_SKIRT_WIDTH / 2, 0, heights)).toBeCloseTo(
      COAST_SEABED_Y / 2,
      6,
    );
    // 超出裙边宽度后维持海床高度
    expect(coastGroundY(COAST_HALF + COAST_SKIRT_WIDTH + 80, 0, heights)).toBeCloseTo(
      COAST_SEABED_Y,
      6,
    );
    expect(coastGroundY(COAST_HALF + 30, COAST_HALF + 40, heights)).toBeCloseTo(COAST_SEABED_Y, 6);
  });

  it('裙边以最近的地形边界点为起点（角点区域沿对角线向外）', () => {
    const heights = flatHeights(0);
    const dx = Math.SQRT1_2;
    const dz = Math.SQRT1_2;
    // 从角点 (half, half) 向外 40m 的任意方向都应到达海床
    const yCorner = coastGroundY(
      COAST_HALF + dx * COAST_SKIRT_WIDTH,
      COAST_HALF + dz * COAST_SKIRT_WIDTH,
      heights,
    );
    expect(yCorner).toBeCloseTo(COAST_SEABED_Y, 6);
    // 对角半程（离角点 20m）高度与沿坐标轴方向半程一致：只取决于离边界距离
    expect(coastGroundY(COAST_HALF + dx * 20, COAST_HALF + dz * 20, heights)).toBeCloseTo(
      COAST_SEABED_Y / 2,
      6,
    );
  });
});

describe('coastWaterDepth', () => {
  it('水面以下的深度 = 海平面 - 地面高度，水线以上为 0', () => {
    const heights = flatHeights(0);
    expect(coastWaterDepth(0, 0, heights, 0)).toBe(0);
    expect(coastWaterDepth(COAST_HALF, 0, heights, 0)).toBe(0);
    expect(coastWaterDepth(COAST_HALF + COAST_SKIRT_WIDTH, 0, heights, 0)).toBeCloseTo(22, 6);
    expect(coastWaterDepth(COAST_HALF + 20, 0, heights, 0)).toBeCloseTo(11, 6);
    // 海平面高于地面时陆地被淹没
    expect(coastWaterDepth(0, 0, heights, 2)).toBeCloseTo(2, 6);
  });
});

describe('海平面默认值与兜底', () => {
  it('默认海平面与上游 OCEAN_CONFIG.surfaceY 一致，并在可调范围内', () => {
    expect(DEFAULT_COAST_SEA_LEVEL).toBe(0);
    expect(DEFAULT_COAST_SEA_LEVEL).toBeGreaterThanOrEqual(COAST_SEA_LEVEL_MIN);
    expect(DEFAULT_COAST_SEA_LEVEL).toBeLessThanOrEqual(COAST_SEA_LEVEL_MAX);
  });

  it('调节范围覆盖地形雕刻小岛的大幅水位变化', () => {
    expect(COAST_SEA_LEVEL_MIN).toBeLessThanOrEqual(-20);
    expect(COAST_SEA_LEVEL_MAX).toBeGreaterThanOrEqual(20);
  });

  it('非有限数回退默认值，越界夹到上下限，合法值原样返回', () => {
    expect(clampCoastSeaLevel(Number.NaN)).toBe(DEFAULT_COAST_SEA_LEVEL);
    expect(clampCoastSeaLevel(Number.POSITIVE_INFINITY)).toBe(DEFAULT_COAST_SEA_LEVEL);
    expect(clampCoastSeaLevel(100)).toBe(COAST_SEA_LEVEL_MAX);
    expect(clampCoastSeaLevel(-100)).toBe(COAST_SEA_LEVEL_MIN);
    expect(clampCoastSeaLevel(-12.5)).toBe(-12.5);
    expect(clampCoastSeaLevel(18)).toBe(18);
  });
});

describe('pickShoreViewpoint', () => {
  it('平地时落在默认东侧：边界内侧 4m，朝东看海', () => {
    const heights = flatHeights(0);
    const spot = pickShoreViewpoint(heights);
    expect(spot.x).toBeCloseTo(COAST_HALF - 4, 6);
    expect(spot.z).toBeCloseTo(0, 6);
    expect(spot.groundY).toBeCloseTo(0, 6);
    expect(spot.lookX).toBe(1);
    expect(spot.lookZ).toBe(0);
    // 朝外走到海边 12m 处已在水下
    expect(coastGroundY(spot.x + spot.lookX * 12, spot.z, heights)).toBeLessThan(
      DEFAULT_COAST_SEA_LEVEL,
    );
  });

  it('西侧地形边缘更低时改选西侧落脚点', () => {
    const heights = flatHeights(0);
    // 西边中段 5 列顶点（x ∈ [-100, -93.75]，z 不贴角）压到 -4m
    for (let iz = 10; iz < 120; iz += 1) {
      for (let ix = 0; ix <= 4; ix += 1) heights[iz * 129 + ix] = -4;
    }
    const spot = pickShoreViewpoint(heights);
    expect(spot.lookX).toBe(-1);
    expect(spot.lookZ).toBe(0);
    expect(spot.x).toBeCloseTo(-COAST_HALF + 4, 6);
    expect(spot.groundY).toBeCloseTo(-4, 4);
    // 落脚点在边界内侧（地形范围内）
    expect(Math.abs(spot.x)).toBeLessThan(COAST_HALF);
  });
});
