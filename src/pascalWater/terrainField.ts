/** 把编辑器 Float 高度图量化成 Pascal Int16 地形场（step=0.01m，与 Pascal 一致） */
import { TERRAIN_COLS, TERRAIN_SIZE, TERRAIN_SPACING } from '../builders/terrainBuilder';
import type { PascalTerrainField } from './types';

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
