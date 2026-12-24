/**
 * 编辑器静态基础天空与光照数据（源自 BasicProceduralBuilding-main/src/environment.ts）。
 *
 * 全部 26 个字段与源程序 PRESETS 逐项对齐；现仅取 golden hour 作为无海岸 / 无天气时的
 * 编辑器基础光照与静态天空穹顶，不再提供三时段切换 UI（天气统一继承海岸环境层）。
 */
import { Vector3 } from 'three';

export type PresetName = 'golden hour' | 'day' | 'night';

export const PRESET_NAMES: readonly PresetName[] = ['golden hour', 'day', 'night'];

export const PRESET_LABELS: Record<PresetName, string> = {
  'golden hour': '黄金时刻',
  day: '白天',
  night: '夜晚',
};

export const DEFAULT_PRESET: PresetName = 'golden hour';

export interface TimeOfDayPreset {
  /** 天空渐变：地平线 / 天顶 / 地平线以下薄雾 */
  horizon: number;
  zenith: number;
  haze: number;
  /** 主光（太阳 / 月亮） */
  sunColor: number;
  sunIntensity: number;
  sunDir: Vector3;
  /** 补光 */
  fillColor: number;
  fillIntensity: number;
  /** 环境光 */
  ambColor: number;
  ambIntensity: number;
  /** 指数雾 */
  fogColor: number;
  fogDensity: number;
  /** 云 */
  cloudColor: number;
  cloudEmissive: number;
  /** 0..1 夜空星星可见度 */
  night: number;
  /** 浮岛路灯 / 窗玻璃发光（源程序原值，未引入道具时仅作参数保留） */
  lampIntensity: number;
  lampEmissive: number;
  glassEmissive: number;
  /** 渲染器曝光与环境贴图强度 */
  exposure: number;
  envIntensity: number;
  /** 电影后处理联动（切换时段时写入 PostFX，与源程序 applyPreset(name, post) 一致） */
  bloom: number;
  bloomThreshold: number;
  saturation: number;
  contrast: number;
  vignette: number;
}

export const TIME_OF_DAY_PRESETS: Record<PresetName, TimeOfDayPreset> = {
  'golden hour': {
    horizon: 0xffc9a2,
    zenith: 0x6f9fd8,
    haze: 0xd8a98f,
    sunColor: 0xffb36b,
    sunIntensity: 3.0,
    sunDir: new Vector3(0.85, 0.42, 0.55).normalize(),
    fillColor: 0x8fb4e8,
    fillIntensity: 0.45,
    ambColor: 0xffe0c2,
    ambIntensity: 0.3,
    fogColor: 0xe8b896,
    fogDensity: 0.0035,
    cloudColor: 0xfff1e2,
    cloudEmissive: 0.12,
    night: 0,
    lampIntensity: 0,
    lampEmissive: 0.35,
    glassEmissive: 0,
    exposure: 1.0,
    envIntensity: 0.38,
    bloom: 0.18,
    bloomThreshold: 1.0,
    saturation: 1.12,
    contrast: 1.05,
    vignette: 0.24,
  },
  day: {
    horizon: 0xbfe0f2,
    zenith: 0x4a90d9,
    haze: 0xaac6d2,
    sunColor: 0xfff3e0,
    sunIntensity: 2.7,
    sunDir: new Vector3(0.6, 0.8, 0.42).normalize(),
    fillColor: 0xa8c8f0,
    fillIntensity: 0.4,
    ambColor: 0xdfeaf5,
    ambIntensity: 0.32,
    fogColor: 0xc4d8e4,
    fogDensity: 0.002,
    cloudColor: 0xffffff,
    cloudEmissive: 0.05,
    night: 0,
    lampIntensity: 0,
    lampEmissive: 0.15,
    glassEmissive: 0,
    exposure: 1.0,
    envIntensity: 0.45,
    bloom: 0.1,
    bloomThreshold: 1.15,
    saturation: 1.07,
    contrast: 1.03,
    vignette: 0.18,
  },
  night: {
    horizon: 0x2a3550,
    zenith: 0x0a0e1e,
    haze: 0x1c2438,
    sunColor: 0x9fb6e8,
    sunIntensity: 0.55,
    sunDir: new Vector3(-0.55, 0.75, -0.4).normalize(),
    fillColor: 0x33427a,
    fillIntensity: 0.25,
    ambColor: 0x2a3552,
    ambIntensity: 0.3,
    fogColor: 0x141b2e,
    fogDensity: 0.004,
    cloudColor: 0x2e3852,
    cloudEmissive: 0.02,
    night: 1,
    lampIntensity: 14,
    lampEmissive: 3.2,
    glassEmissive: 1.35,
    exposure: 1.0,
    envIntensity: 0.12,
    bloom: 0.55,
    bloomThreshold: 0.7,
    saturation: 1.02,
    contrast: 1.05,
    vignette: 0.32,
  },
};

export function isPresetName(value: string): value is PresetName {
  return value === 'golden hour' || value === 'day' || value === 'night';
}
