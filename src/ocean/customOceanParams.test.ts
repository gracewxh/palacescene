import { beforeEach, describe, expect, it } from 'vitest';
import {
  CUSTOM_OCEAN_PRESET,
  applyCustomOceanParams,
  customParamsFromState,
  isCustomParamsEqual,
  useCustomOceanParams,
  type CustomOceanApplier,
  type CustomOceanParams,
} from './customOceanParams';
import { OCEAN_PRESETS } from './presets';

function makeApplier() {
  const uniforms: Record<string, Record<string, number | string>> = {
    ocean: {},
    composite: {},
    underwater: {},
    clouds: {},
  };
  const sun: Array<[number, number]> = [];
  let cloudEnabled: boolean | null = null;
  const applier: CustomOceanApplier & {
    uniforms: typeof uniforms;
    sun: typeof sun;
    getCloudEnabled: () => boolean | null;
  } = {
    uniforms,
    sun,
    getCloudEnabled: () => cloudEnabled,
    setUniform: (group, key, value) => {
      uniforms[group][key] = value;
    },
    setSun: (el, az) => {
      sun.push([el, az]);
    },
    setCloudEnabled: (on) => {
      cloudEnabled = on;
    },
  };
  return applier;
}

const sample: CustomOceanParams = {
  basePreset: 'Tropical Noon',
  sunElevation: 15,
  sunAzimuth: 210,
  amplitude: 2.25,
  choppy: 0.85,
  speed: 1.4,
  waveCount: 30,
  clarity: 2.1,
  exposure: 1.42,
  bloom: 0.8,
  saturation: 1.15,
  cloudEnabled: false,
  cloudCoverage: 0.6,
  cloudDensity: 1.3,
};

describe('全屏海洋 → 海岸「自定义」参数桥接', () => {
  beforeEach(() => {
    useCustomOceanParams.getState().clearCustom();
  });

  it('自定义预设键名与默认快照状态', () => {
    expect(CUSTOM_OCEAN_PRESET).toBe('自定义');
    expect(useCustomOceanParams.getState().custom).toBeNull();
    useCustomOceanParams.getState().setCustom(sample);
    expect(useCustomOceanParams.getState().custom).toEqual(sample);
    useCustomOceanParams.getState().clearCustom();
    expect(useCustomOceanParams.getState().custom).toBeNull();
  });

  it('customParamsFromState 收拢全部可调字段并保留来源预设名', () => {
    const snapshot = customParamsFromState(sample, 'Golden Hour');
    expect(snapshot.basePreset).toBe('Golden Hour');
    expect(snapshot).toMatchObject({
      sunElevation: 15,
      sunAzimuth: 210,
      amplitude: 2.25,
      exposure: 1.42,
      cloudEnabled: false,
    });
  });

  it('先用来源预设铺底色，再覆盖手调的太阳角 / 波浪 / 曝光 / 云，6 套原预设数值不变', () => {
    const applier = makeApplier();
    expect(applyCustomOceanParams(sample, applier)).toBe(true);
    // 未在面板暴露的颜色 / 水下参数来自 Tropical Noon
    expect(applier.uniforms.ocean.uDeepColor).toBe(OCEAN_PRESETS['Tropical Noon'].ocean?.uDeepColor);
    expect(applier.uniforms.underwater.uFogStrength).toBe(
      OCEAN_PRESETS['Tropical Noon'].underwater?.uFogStrength,
    );
    // 手调项覆盖预设值
    expect(applier.uniforms.ocean.uAmplitude).toBe(2.25);
    expect(applier.uniforms.ocean.uChoppy).toBe(0.85);
    expect(applier.uniforms.ocean.uSpeed).toBe(1.4);
    expect(applier.uniforms.ocean.uWaveCount).toBe(30);
    expect(applier.uniforms.ocean.uClarity).toBe(2.1);
    expect(applier.uniforms.composite.uExposure).toBe(1.42);
    expect(applier.uniforms.composite.uBloom).toBe(0.8);
    expect(applier.uniforms.composite.uSaturation).toBe(1.15);
    expect(applier.uniforms.clouds.uCoverage).toBe(0.6);
    expect(applier.uniforms.clouds.uDensity).toBe(1.3);
    expect(applier.getCloudEnabled()).toBe(false);
    expect(applier.sun[applier.sun.length - 1]).toEqual([15, 210]);
  });

  it('isCustomParamsEqual 逐字段比较快照，用于判断当前参数是否已保存', () => {
    expect(isCustomParamsEqual(sample, { ...sample })).toBe(true);
    const keys = Object.keys(sample) as Array<keyof typeof sample>;
    for (const key of keys) {
      const changed = { ...sample, [key]: key === 'cloudEnabled' ? !sample.cloudEnabled : key === 'basePreset' ? 'Golden Hour' : sample[key] as number + 0.01 };
      expect(isCustomParamsEqual(sample, changed), `${key} 变化应判定为未保存`).toBe(false);
    }
  });

  it('无效来源预设返回 false，不写入任何 uniform 或太阳', () => {
    const applier = makeApplier();
    expect(applyCustomOceanParams({ ...sample, basePreset: 'Not A Preset' }, applier)).toBe(false);
    expect(applier.sun).toEqual([]);
    expect(applier.uniforms.ocean).toEqual({});
  });
});
