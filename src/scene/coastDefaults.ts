/**
 * 海岸环境的基础数值与取值兜底（无任何依赖，供 store / 渲染 / UI 共同引用）。
 * 单独成文件是为了避免 useEditorStore ↔ builders 之间出现循环依赖。
 *
 * 海平面默认高度与海洋物理参数均保持上游 WaterThreeJS-main 原值（surfaceY = 0）；
 * 这里只放宽编辑器里海平面滑块的调节范围，方便用地形工具雕刻小岛后大幅升降水位。
 */

/** 海平面默认高度：与上游 OCEAN_CONFIG.surfaceY 一致 */
export const DEFAULT_COAST_SEA_LEVEL = 0;
/** 海平面可调范围（世界 Y）：覆盖大范围地形雕刻与海床以下的水位 */
export const COAST_SEA_LEVEL_MIN = -30;
export const COAST_SEA_LEVEL_MAX = 30;

/** 海平面数值兜底：非有限数回退默认值，并夹到允许范围 */
export function clampCoastSeaLevel(value: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_COAST_SEA_LEVEL;
  return Math.min(COAST_SEA_LEVEL_MAX, Math.max(COAST_SEA_LEVEL_MIN, value));
}
