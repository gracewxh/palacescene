/**
 * 海洋电影感预设表（上游 WaterThreeJS main.js 的六套预设）与共享应用函数。
 *
 * 全屏海洋场景（OceanScene）与编辑器内的海岸环境（CoastEnvironment）共用同一份参数，
 * 避免两处各维护一套数值。预设键名直接对应各自模块的 uniform 名，应用方只负责
 * 把值写进对应的 uniform 组。
 */

export type PresetGroup = 'ocean' | 'composite' | 'underwater' | 'clouds';

/** 预设应用目标：由渲染宿主实现（OceanScene / CoastEnvironment） */
export interface OceanPresetApplier {
  /** 写一个 uniform：数值直接赋给 .value，颜色字符串（#rrggbb）调用 Color.set */
  setUniform(group: PresetGroup, key: string, value: number | string): void;
  /** 设置太阳高度角 / 方位角（度）并刷新受光者 */
  setSun(el: number, az: number): void;
}

export interface OceanPreset {
  sun?: { el: number; az: number };
  /** 海面 uniform（Ocean.js）：波动 / 水色 / 泡沫 / 粗糙度等 */
  ocean?: Record<string, number | string>;
  /** 最终合成 uniform（Post.js compositeMat）：曝光 / 泛光 / 饱和度 */
  composite?: Record<string, number>;
  /** 水下体积光 uniform（Post.js underwaterMat）：雾浓度 / 光柱密度 */
  underwater?: Record<string, number>;
  /** 体积云 uniform（Clouds.js）：云量 / 云密度 */
  clouds?: Record<string, number>;
}

export const OCEAN_PRESETS: Record<string, OceanPreset> = {
  'Tropical Noon': {
    sun: { el: 60, az: 125 },
    ocean: {
      uAmplitude: 0.7,
      uChoppy: 0.5,
      uSpeed: 1.0,
      uWaveCount: 26,
      uClarity: 1.3,
      uDepthFalloff: 0.16,
      uSunGlitter: 0,
      uSSSStrength: 0.35,
      uDeepColor: '#063049',
      uShallowColor: '#5fc6c2',
      uFoamColor: '#f6fdff',
      uFoamCoverage: 0.9,
      uCrestFoamStart: 1.4,
      uRoughness: 0.06,
    },
    composite: { uExposure: 1.05, uBloom: 0.5, uSaturation: 1.08 },
    underwater: { uFogStrength: 1.0, uShaftDensity: 0.05 },
    clouds: { uCoverage: 0.34 },
  },
  'Golden Hour': {
    sun: { el: 8, az: 205 },
    ocean: {
      uAmplitude: 0.9,
      uChoppy: 0.6,
      uSpeed: 0.9,
      uWaveCount: 26,
      uClarity: 1.0,
      uDepthFalloff: 0.18,
      uSunGlitter: 0.55,
      uSSSStrength: 0.55,
      uDeepColor: '#08283b',
      uShallowColor: '#3f9f9a',
      uFoamColor: '#fff1df',
      uFoamCoverage: 0.85,
      uCrestFoamStart: 1.5,
      uRoughness: 0.09,
    },
    composite: { uExposure: 1.15, uBloom: 0.95, uSaturation: 1.1 },
    underwater: { uFogStrength: 1.0, uShaftDensity: 0.06 },
    clouds: { uCoverage: 0.45 },
  },
  'Crimson Sunset': {
    sun: { el: 1.5, az: 250 },
    ocean: {
      uAmplitude: 1.0,
      uChoppy: 0.7,
      uSpeed: 0.95,
      uWaveCount: 24,
      uClarity: 0.9,
      uDepthFalloff: 0.2,
      uSunGlitter: 0.6,
      uSSSStrength: 0.5,
      uDeepColor: '#0e1524',
      uShallowColor: '#33707a',
      uFoamColor: '#ffe4cf',
      uFoamCoverage: 0.9,
      uCrestFoamStart: 1.4,
      uRoughness: 0.11,
    },
    composite: { uExposure: 1.2, uBloom: 1.15, uSaturation: 1.12 },
    underwater: { uFogStrength: 1.1, uShaftDensity: 0.05 },
    clouds: { uCoverage: 0.52 },
  },
  'Blue Hour': {
    sun: { el: 2.5, az: 292 },
    ocean: {
      uAmplitude: 0.6,
      uChoppy: 0.5,
      uSpeed: 0.8,
      uWaveCount: 24,
      uClarity: 1.0,
      uDepthFalloff: 0.2,
      uSunGlitter: 0.4,
      uSSSStrength: 0.3,
      uDeepColor: '#050f1e',
      uShallowColor: '#295a72',
      uFoamColor: '#dbe8f2',
      uFoamCoverage: 0.9,
      uCrestFoamStart: 1.5,
      uRoughness: 0.08,
    },
    composite: { uExposure: 0.9, uBloom: 0.6, uSaturation: 1.0 },
    underwater: { uFogStrength: 1.1, uShaftDensity: 0.04 },
    clouds: { uCoverage: 0.42 },
  },
  'Clear Dawn': {
    sun: { el: 14, az: 95 },
    ocean: {
      uAmplitude: 0.55,
      uChoppy: 0.45,
      uSpeed: 0.85,
      uWaveCount: 26,
      uClarity: 1.4,
      uDepthFalloff: 0.15,
      uSunGlitter: 0.45,
      uSSSStrength: 0.4,
      uDeepColor: '#073246',
      uShallowColor: '#63c7c0',
      uFoamColor: '#eefaff',
      uFoamCoverage: 0.85,
      uCrestFoamStart: 1.6,
      uRoughness: 0.06,
    },
    composite: { uExposure: 1.05, uBloom: 0.7, uSaturation: 1.06 },
    underwater: { uFogStrength: 1.0, uShaftDensity: 0.06 },
    clouds: { uCoverage: 0.28 },
  },
  'Stormy Seas': {
    sun: { el: 18, az: 100 },
    ocean: {
      uAmplitude: 1.8,
      uChoppy: 1.05,
      uSpeed: 1.6,
      uWaveCount: 32,
      uClarity: 0.7,
      uDepthFalloff: 0.22,
      uSunGlitter: 0.2,
      uSSSStrength: 0.25,
      uDeepColor: '#0a1a20',
      uShallowColor: '#38666a',
      uFoamColor: '#eef3f5',
      uFoamCoverage: 1.05,
      uCrestFoamStart: 1.3,
      uRoughness: 0.22,
    },
    composite: { uExposure: 0.95, uBloom: 0.4, uSaturation: 0.92 },
    underwater: { uFogStrength: 1.35, uShaftDensity: 0.05 },
    clouds: { uCoverage: 0.7, uDensity: 1.5 },
  },
};

export const OCEAN_PRESET_NAMES: string[] = Object.keys(OCEAN_PRESETS);

export const DEFAULT_OCEAN_PRESET = 'Tropical Noon';

/** 把指定预设应用到渲染宿主；未知预设返回 false（不改动任何 uniform） */
export function applyOceanPreset(name: string, applier: OceanPresetApplier): boolean {
  const preset = OCEAN_PRESETS[name];
  if (!preset) return false;
  if (preset.sun) applier.setSun(preset.sun.el, preset.sun.az);
  const applyGroup = (
    group: PresetGroup,
    values: Record<string, number | string> | undefined,
  ): void => {
    if (!values) return;
    for (const [key, value] of Object.entries(values)) applier.setUniform(group, key, value);
  };
  applyGroup('ocean', preset.ocean);
  applyGroup('composite', preset.composite);
  applyGroup('underwater', preset.underwater);
  applyGroup('clouds', preset.clouds);
  return true;
}
