/**
 * 全屏海洋 → 海岸漫游的「自定义」参数桥接。
 *
 * 全屏海洋场景（OceanScene）里调好的太阳角 / 波浪 / 清澈度 / 云 / 曝光等参数
 * 存成一份会话内快照；海岸预设下拉新增「自定义」选项后，把这份快照应用到
 * CoastEnvironment（先铺来源预设的颜色 / 水下等底色，再覆盖手调项）。
 * 原有 6 套电影预设表 OCEAN_PRESETS 一个数值都不改。
 */
import { create } from 'zustand';
import { applyOceanPreset, type OceanPresetApplier, type PresetGroup } from './presets';

/** 海岸预设下拉中「自定义」的键名 */
export const CUSTOM_OCEAN_PRESET = '自定义';

/** 全屏海洋可调参数的可序列化子集（与 OceanScene.getUiState() 字段一致） */
export interface OceanAdjustableState {
  sunElevation: number;
  sunAzimuth: number;
  amplitude: number;
  choppy: number;
  speed: number;
  waveCount: number;
  clarity: number;
  exposure: number;
  bloom: number;
  saturation: number;
  cloudEnabled: boolean;
  cloudCoverage: number;
  cloudDensity: number;
}

/** 自定义海洋参数快照：basePreset 用于先铺颜色 / 水下等未在面板暴露的 uniform 底色 */
export interface CustomOceanParams extends OceanAdjustableState {
  basePreset: string;
}

/** 应用目标：在预设 applier 基础上支持体积云开关 */
export interface CustomOceanApplier extends OceanPresetApplier {
  setCloudEnabled?: (enabled: boolean) => void;
}

/** 把全屏海洋面板当前状态收拢为一份自定义快照 */
export function customParamsFromState(
  state: OceanAdjustableState,
  basePreset: string,
): CustomOceanParams {
  return {
    basePreset,
    sunElevation: state.sunElevation,
    sunAzimuth: state.sunAzimuth,
    amplitude: state.amplitude,
    choppy: state.choppy,
    speed: state.speed,
    waveCount: state.waveCount,
    clarity: state.clarity,
    exposure: state.exposure,
    bloom: state.bloom,
    saturation: state.saturation,
    cloudEnabled: state.cloudEnabled,
    cloudCoverage: state.cloudCoverage,
    cloudDensity: state.cloudDensity,
  };
}

/** 两份快照是否完全一致（用于判断海洋面板当前参数是否已保存） */
export function isCustomParamsEqual(a: CustomOceanParams, b: CustomOceanParams): boolean {
  return (
    a.basePreset === b.basePreset &&
    a.sunElevation === b.sunElevation &&
    a.sunAzimuth === b.sunAzimuth &&
    a.amplitude === b.amplitude &&
    a.choppy === b.choppy &&
    a.speed === b.speed &&
    a.waveCount === b.waveCount &&
    a.clarity === b.clarity &&
    a.exposure === b.exposure &&
    a.bloom === b.bloom &&
    a.saturation === b.saturation &&
    a.cloudEnabled === b.cloudEnabled &&
    a.cloudCoverage === b.cloudCoverage &&
    a.cloudDensity === b.cloudDensity
  );
}

/** 将快照应用到海洋宿主；返回 false 表示来源预设无效 */
export function applyCustomOceanParams(
  params: CustomOceanParams,
  applier: CustomOceanApplier,
): boolean {
  if (!applyOceanPreset(params.basePreset, applier)) return false;
  const set = (group: PresetGroup, key: string, value: number): void =>
    applier.setUniform(group, key, value);
  set('ocean', 'uAmplitude', params.amplitude);
  set('ocean', 'uChoppy', params.choppy);
  set('ocean', 'uSpeed', params.speed);
  set('ocean', 'uWaveCount', params.waveCount);
  set('ocean', 'uClarity', params.clarity);
  set('composite', 'uExposure', params.exposure);
  set('composite', 'uBloom', params.bloom);
  set('composite', 'uSaturation', params.saturation);
  set('clouds', 'uCoverage', params.cloudCoverage);
  set('clouds', 'uDensity', params.cloudDensity);
  applier.setCloudEnabled?.(params.cloudEnabled);
  // 最后设太阳：OceanScene / CoastEnvironment 的 setSun 会刷新全部 uSunDir 与共享太阳回调
  applier.setSun(params.sunElevation, params.sunAzimuth);
  return true;
}

interface CustomOceanParamsState {
  /** 全屏海洋最近一次调参的快照；null = 尚未调过 */
  custom: CustomOceanParams | null;
  setCustom: (params: CustomOceanParams) => void;
  clearCustom: () => void;
}

/** 会话内共享的自定义参数（不写入项目 JSON，与编辑器 coastPreset 分开存放） */
export const useCustomOceanParams = create<CustomOceanParamsState>((set) => ({
  custom: null,
  setCustom: (custom) => set({ custom }),
  clearCustom: () => set({ custom: null }),
}));
