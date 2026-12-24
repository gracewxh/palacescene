/**
 * 雨雪叠加参数定义（移植自 BasicProceduralBuilding-main）。
 *
 * 数值与范围逐项对齐源程序 `src/main.ts` 的 lil-gui 定义及 `snow.ts` /
 * `rain.ts` / `snowAccum.ts` / `wet.ts` 的 uniform 默认值；
 * 电影后处理 8 项与三时段光照预设已不再单独设定，改由海岸环境层（Sky / Clouds / Post.js）统一提供，
 * 这里保留其默认字段仅作源程序数据记录，不进入 ENV_PARAMS 与运行时渲染链路。
 */

export interface WeatherState {
  // ---- 主开关（雪与雨互斥，与源程序一致） ----
  snowEnabled: boolean;
  rainEnabled: boolean;

  // ---- 降雪 snowfall ----
  snowDensity: number;
  snowSpeed: number;
  snowSize: number;
  snowSway: number;
  snowOpacity: number;
  snowColor: string;
  snowFallHeight: number;
  snowWindStrength: number;
  snowWindDirection: number;

  // ---- 积雪 accumulation ----
  snowCoverage: number;
  snowScale: number;
  snowEdge: number;
  snowHeightVar: number;
  snowSeedX: number;
  snowSeedY: number;
  snowFlatThreshold: number;
  snowSurfaceColor: string;
  snowRoughness: number;
  snowBump: number;
  snowBumpScale: number;
  snowSparkle: number;
  snowSparkleScale: number;
  /** 源程序 uniform 默认值 0.01（GUI 未暴露，保留以便完全复刻） */
  snowThickness: number;

  // ---- 降雨 rainfall ----
  rainDensity: number;
  rainSpeed: number;
  rainLength: number;
  rainWidth: number;
  rainOpacity: number;
  rainColor: string;
  rainFallHeight: number;
  rainWindStrength: number;
  rainWindDirection: number;

  // ---- 湿滑 wetness ----
  wetPuddleCoverage: number;
  wetPuddleScale: number;
  wetPuddleEdge: number;
  wetPuddleHeightVar: number;
  wetPuddleSeedX: number;
  wetPuddleSeedY: number;
  wetness: number;
  waterDarkness: number;
  puddleRoughness: number;
  dropletAmount: number;
  dropletScale: number;
  topPuddle: number;
  flatThreshold: number;
  rainRipple: number;
  rippleScale: number;
  rippleSpeed: number;
  rippleDensity: number;

  // ---- 电影级后处理 cinematic ----
  bloom: number;
  bloomThreshold: number;
  vignette: number;
  vignetteSize: number;
  grain: number;
  chroma: number;
  saturation: number;
  contrast: number;
}

export const DEFAULT_WEATHER_STATE: WeatherState = {
  snowEnabled: false,
  rainEnabled: false,

  snowDensity: 0.5,
  snowSpeed: 3.2,
  snowSize: 0.07,
  snowSway: 0.5,
  snowOpacity: 0.9,
  snowColor: '#ffffff',
  snowFallHeight: 40,
  snowWindStrength: 2,
  snowWindDirection: 20,

  snowCoverage: 0.7,
  snowScale: 0.6,
  snowEdge: 0.15,
  snowHeightVar: 0.35,
  snowSeedX: 3,
  snowSeedY: 7,
  snowFlatThreshold: 0.35,
  snowSurfaceColor: '#eaf1ff',
  snowRoughness: 0.85,
  snowBump: 0.4,
  snowBumpScale: 3,
  snowSparkle: 0.5,
  snowSparkleScale: 120,
  snowThickness: 0.01,

  rainDensity: 0.4,
  rainSpeed: 22,
  rainLength: 1.4,
  rainWidth: 0.012,
  rainOpacity: 0.5,
  rainColor: '#b4b8bf',
  rainFallHeight: 40,
  rainWindStrength: 3,
  rainWindDirection: 20,

  wetPuddleCoverage: 0.6,
  wetPuddleScale: 0.35,
  wetPuddleEdge: 0.1,
  wetPuddleHeightVar: 0.6,
  wetPuddleSeedX: 13.7,
  wetPuddleSeedY: 4.2,
  wetness: 0.85,
  waterDarkness: 0.45,
  puddleRoughness: 0.05,
  dropletAmount: 0.6,
  dropletScale: 14,
  topPuddle: 0.7,
  flatThreshold: 0.65,
  rainRipple: 0.05,
  rippleScale: 12,
  rippleSpeed: 1.3,
  rippleDensity: 0.2,

  bloom: 0.22,
  bloomThreshold: 0.82,
  vignette: 0.22,
  vignetteSize: 0.42,
  grain: 0.035,
  chroma: 0.0018,
  saturation: 1.06,
  contrast: 1.03,
};

export type WeatherParamKey = keyof WeatherState;
export type WeatherParamKind = 'number' | 'color';

export interface WeatherParamSpec {
  key: WeatherParamKey;
  label: string;
  min?: number;
  max?: number;
  step?: number;
  kind?: WeatherParamKind;
}

export interface WeatherParamGroup {
  id: string;
  label: string;
  params: readonly WeatherParamSpec[];
}

/** 面板分组与参数范围，逐项对应源程序 main.ts 的 GUI 控件 */
export const WEATHER_PARAM_GROUPS: readonly WeatherParamGroup[] = [
  {
    id: 'snowfall',
    label: '降雪 Snowfall',
    params: [
      { key: 'snowDensity', label: '密度', min: 0, max: 1, step: 0.01 },
      { key: 'snowSpeed', label: '下落速度', min: 0.5, max: 12, step: 0.1 },
      { key: 'snowSize', label: '雪花大小', min: 0.01, max: 0.25, step: 0.001 },
      { key: 'snowSway', label: '摇曳', min: 0, max: 3, step: 0.01 },
      { key: 'snowOpacity', label: '不透明度', min: 0, max: 1, step: 0.01 },
      { key: 'snowColor', label: '颜色', kind: 'color' },
      { key: 'snowFallHeight', label: '下落高度', min: 10, max: 80, step: 1 },
      { key: 'snowWindStrength', label: '风力', min: 0, max: 25, step: 0.1 },
      { key: 'snowWindDirection', label: '风向', min: 0, max: 360, step: 1 },
    ],
  },
  {
    id: 'accumulation',
    label: '积雪 Accumulation',
    params: [
      { key: 'snowCoverage', label: '覆盖率', min: 0, max: 1, step: 0.01 },
      { key: 'snowScale', label: '斑块尺度', min: 0.1, max: 4, step: 0.01 },
      { key: 'snowEdge', label: '边缘柔和度', min: 0.01, max: 0.4, step: 0.005 },
      { key: 'snowHeightVar', label: '高度变化', min: 0, max: 2, step: 0.01 },
      { key: 'snowSeedX', label: '种子 X', min: -50, max: 50, step: 0.1 },
      { key: 'snowSeedY', label: '种子 Y', min: -50, max: 50, step: 0.1 },
      { key: 'snowFlatThreshold', label: '平坦度', min: 0, max: 1, step: 0.01 },
      { key: 'snowSurfaceColor', label: '积雪颜色', kind: 'color' },
      { key: 'snowRoughness', label: '粗糙度', min: 0.3, max: 1, step: 0.01 },
      { key: 'snowBump', label: '起伏强度', min: 0, max: 1.5, step: 0.01 },
      { key: 'snowBumpScale', label: '起伏尺度', min: 0.5, max: 8, step: 0.05 },
      { key: 'snowSparkle', label: '闪耀', min: 0, max: 1, step: 0.01 },
      { key: 'snowSparkleScale', label: '闪耀密度', min: 30, max: 300, step: 1 },
      { key: 'snowThickness', label: '雪层厚度', min: 0, max: 0.2, step: 0.001 },
    ],
  },
  {
    id: 'rainfall',
    label: '降雨 Rainfall',
    params: [
      { key: 'rainDensity', label: '密度', min: 0, max: 1, step: 0.01 },
      { key: 'rainSpeed', label: '下落速度', min: 2, max: 60, step: 0.5 },
      { key: 'rainLength', label: '雨丝长度', min: 0.2, max: 4, step: 0.01 },
      { key: 'rainWidth', label: '雨丝宽度', min: 0.002, max: 0.05, step: 0.001 },
      { key: 'rainOpacity', label: '不透明度', min: 0, max: 1, step: 0.01 },
      { key: 'rainColor', label: '颜色', kind: 'color' },
      { key: 'rainFallHeight', label: '下落高度', min: 10, max: 80, step: 1 },
      { key: 'rainWindStrength', label: '风力', min: 0, max: 25, step: 0.1 },
      { key: 'rainWindDirection', label: '风向', min: 0, max: 360, step: 1 },
    ],
  },
  {
    id: 'wetness',
    label: '湿滑 Wetness',
    params: [
      { key: 'wetPuddleCoverage', label: '水洼覆盖率', min: 0, max: 1, step: 0.01 },
      { key: 'wetPuddleScale', label: '遮罩尺度', min: 0.02, max: 2, step: 0.01 },
      { key: 'wetPuddleEdge', label: '边缘柔和度', min: 0.001, max: 0.4, step: 0.001 },
      { key: 'wetPuddleHeightVar', label: '高度变化', min: 0, max: 2, step: 0.01 },
      { key: 'wetPuddleSeedX', label: '种子 X', min: -50, max: 50, step: 0.1 },
      { key: 'wetPuddleSeedY', label: '种子 Y', min: -50, max: 50, step: 0.1 },
      { key: 'wetness', label: '表面湿度', min: 0, max: 1, step: 0.01 },
      { key: 'waterDarkness', label: '湿润变暗', min: 0, max: 1, step: 0.01 },
      { key: 'puddleRoughness', label: '水洼光泽', min: 0, max: 0.5, step: 0.001 },
      { key: 'dropletAmount', label: '水珠强度', min: 0, max: 1, step: 0.01 },
      { key: 'dropletScale', label: '水珠密度', min: 2, max: 40, step: 0.5 },
      { key: 'topPuddle', label: '顶部积水', min: 0, max: 1, step: 0.01 },
      { key: 'flatThreshold', label: '平坦度', min: 0.2, max: 0.99, step: 0.01 },
      { key: 'rainRipple', label: '涟漪强度', min: 0, max: 0.3, step: 0.001 },
      { key: 'rippleScale', label: '涟漪尺度', min: 1, max: 20, step: 0.1 },
      { key: 'rippleSpeed', label: '涟漪速度', min: 0, max: 4, step: 0.01 },
      { key: 'rippleDensity', label: '涟漪密度', min: 0, max: 1, step: 0.01 },
    ],
  },
  {
    id: 'cinematic',
    label: '电影后处理 Cinematic',
    params: [
      { key: 'bloom', label: '泛光', min: 0, max: 1.5, step: 0.01 },
      { key: 'bloomThreshold', label: '泛光阈值', min: 0, max: 1.5, step: 0.01 },
      { key: 'vignette', label: '暗角', min: 0, max: 1, step: 0.01 },
      { key: 'vignetteSize', label: '暗角范围', min: 0, max: 1, step: 0.01 },
      { key: 'grain', label: '胶片颗粒', min: 0, max: 0.2, step: 0.005 },
      { key: 'chroma', label: '色差', min: 0, max: 0.01, step: 0.0001 },
      { key: 'saturation', label: '饱和度', min: 0, max: 2, step: 0.01 },
      { key: 'contrast', label: '对比度', min: 0.7, max: 1.6, step: 0.01 },
    ],
  },
];

export function createDefaultWeatherState(): WeatherState {
  return { ...DEFAULT_WEATHER_STATE };
}
