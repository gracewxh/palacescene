import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { Color } from 'three';
import {
  DEFAULT_OCEAN_PARAMS,
  OCEAN_PARAM_BY_ID,
  OCEAN_PARAM_COUNT,
  OCEAN_PARAM_GROUPS,
  OCEAN_PARAMS,
  applyOceanParams,
  getAllOceanParams,
  readOceanParam,
  writeOceanParam,
  type OceanParamAccessors,
} from './oceanParams';
import { OCEAN_PRESET_NAMES } from './presets';

/** 构造一个不依赖 WebGL 的参数宿主，模拟两处场景的 uniform 与属性 */
function makeHost(): OceanParamAccessors & {
  ocean: Record<string, { value: unknown }>;
  composite: Record<string, { value: unknown }>;
  underwater: Record<string, { value: unknown }>;
  clouds: Record<string, { value: unknown }>;
} {
  const ocean: Record<string, { value: unknown }> = {
    uBaseFreq: { value: (2 * Math.PI) / 150 },
  };
  const composite: Record<string, { value: unknown }> = {};
  const underwater: Record<string, { value: unknown }> = {};
  const clouds: Record<string, { value: unknown }> = {};
  const state = {
    bloomStreak: 0.3,
    gravity: 20,
    autoRotate: false,
    cloudsEnabled: true,
    cloudShadowStrength: 0.5,
    elevation: 22,
    azimuth: 108,
  };
  for (const spec of OCEAN_PARAMS) {
    const group =
      spec.target === 'ocean' ? ocean
      : spec.target === 'composite' ? composite
      : spec.target === 'underwater' ? underwater
      : spec.target === 'clouds' ? clouds
      : null;
    if (!group) continue;
    group[spec.id] = {
      value: spec.kind === 'color'
        ? new Color(String(spec.defaultValue))
        : spec.defaultValue,
    };
  }
  return {
    ocean, composite, underwater, clouds,
    uniforms: (group) => (
      group === 'ocean' ? ocean
      : group === 'composite' ? composite
      : group === 'underwater' ? underwater
      : clouds
    ),
    getBloomStreak: () => state.bloomStreak,
    setBloomStreak: (v) => { state.bloomStreak = v; },
    getGravity: () => state.gravity,
    setGravity: (v) => { state.gravity = v; },
    getAutoRotate: () => state.autoRotate,
    setAutoRotate: (v) => { state.autoRotate = v; },
    getCloudsEnabled: () => state.cloudsEnabled,
    setCloudsEnabled: (v) => { state.cloudsEnabled = v; },
    getCloudShadowStrength: () => state.cloudShadowStrength,
    setCloudShadowStrength: (v) => { state.cloudShadowStrength = v; },
    getSun: () => ({ elevation: state.elevation, azimuth: state.azimuth }),
    setSun: (el, az) => { state.elevation = el; state.azimuth = az; },
    getSwellLength: () => (2 * Math.PI) / (ocean['uBaseFreq'].value as number),
    setSwellLength: (v) => { ocean['uBaseFreq'].value = (2 * Math.PI) / v; },
  };
}

describe('上游 WaterThreeJS 全量 53 个参数', () => {
  it('参数表与上游 main.js 的 10 个 GUI 文件夹、53 个可调控件一一对应', () => {
    expect(OCEAN_PARAM_GROUPS.map((g) => g.id)).toEqual([
      'cinematic', 'time', 'waves', 'surface', 'color',
      'foam', 'objects', 'clouds', 'underwater', 'post',
    ]);
    expect(OCEAN_PARAMS.length).toBe(52);
    expect(OCEAN_PARAM_COUNT).toBe(53);
    expect(OCEAN_PARAM_BY_ID.size).toBe(52);
    expect(OCEAN_PRESET_NAMES.length).toBe(6);
    // 按组统计与上游 GUI 对照：1+2+6+6+6+7+1+13+2+8 = 52，加预设共 53
    const countByGroup = Object.fromEntries(
      OCEAN_PARAM_GROUPS.map((g) => [g.id, OCEAN_PARAMS.filter((s) => s.group === g.id).length]),
    );
    expect(countByGroup).toEqual({
      cinematic: 1, time: 2, waves: 6, surface: 6, color: 6,
      foam: 7, objects: 1, clouds: 13, underwater: 2, post: 8,
    });
    expect(OCEAN_PARAM_BY_ID.has('uDirSpread')).toBe(true);
    expect(OCEAN_PARAM_BY_ID.has('uSteps')).toBe(true);
    expect(OCEAN_PARAM_BY_ID.has('uCA')).toBe(true);
  });

  it('范围与步长逐项对齐上游 GUI', () => {
    expect(OCEAN_PARAM_BY_ID.get('uAmplitude')).toMatchObject({ min: 0.1, max: 3.5, step: 0.05 });
    expect(OCEAN_PARAM_BY_ID.get('uWaveCount')).toMatchObject({ min: 4, max: 40, step: 1 });
    expect(OCEAN_PARAM_BY_ID.get('swellLength')).toMatchObject({ min: 40, max: 320, step: 5 });
    expect(OCEAN_PARAM_BY_ID.get('uNoiseScale')).toMatchObject({ min: 0.002, max: 0.02, step: 0.0005 });
    expect(OCEAN_PARAM_BY_ID.get('uSteps')).toMatchObject({ min: 16, max: 80, step: 2 });
    expect(OCEAN_PARAM_BY_ID.get('gravity')).toMatchObject({ min: 0, max: 45, step: 0.5 });
    expect(OCEAN_PARAM_BY_ID.get('uVignetteAir')).toMatchObject({ min: 0, max: 0.6, step: 0.02 });
  });

  it('全部 52 项均可读写，默认值与上游一致', () => {
    const host = makeHost();
    expect(getAllOceanParams(host)).toEqual(DEFAULT_OCEAN_PARAMS);
    for (const spec of OCEAN_PARAMS) {
      const value = readOceanParam(spec, host);
      expect(value, spec.id).toBe(spec.defaultValue);
      writeOceanParam(spec, value, host);
      expect(readOceanParam(spec, host), spec.id).toBe(value);
    }
  });

  it('数值按范围夹紧、颜色走 sRGB、涌浪波长换算 uBaseFreq', () => {
    const host = makeHost();
    writeOceanParam(OCEAN_PARAM_BY_ID.get('uAmplitude')!, 99, host);
    expect(host.ocean['uAmplitude'].value).toBe(3.5);
    writeOceanParam(OCEAN_PARAM_BY_ID.get('uAmplitude')!, -99, host);
    expect(host.ocean['uAmplitude'].value).toBe(0.1);

    writeOceanParam(OCEAN_PARAM_BY_ID.get('uDeepColor')!, '#123456', host);
    expect((host.ocean['uDeepColor'].value as Color).getHexString()).toBe('123456');
    expect(readOceanParam(OCEAN_PARAM_BY_ID.get('uDeepColor')!, host)).toBe('#123456');

    writeOceanParam(OCEAN_PARAM_BY_ID.get('swellLength')!, 75, host);
    expect(host.ocean['uBaseFreq'].value).toBeCloseTo((2 * Math.PI) / 75, 8);
    expect(readOceanParam(OCEAN_PARAM_BY_ID.get('swellLength')!, host)).toBeCloseTo(75, 6);

    writeOceanParam(OCEAN_PARAM_BY_ID.get('sunElevation')!, 40, host);
    writeOceanParam(OCEAN_PARAM_BY_ID.get('sunAzimuth')!, 210, host);
    expect(host.getSun()).toEqual({ elevation: 40, azimuth: 210 });

    writeOceanParam(OCEAN_PARAM_BY_ID.get('cloudShadowStrength')!, 0.8, host);
    expect(host.getCloudShadowStrength()).toBe(0.8);
    writeOceanParam(OCEAN_PARAM_BY_ID.get('cloudsEnabled')!, false, host);
    expect(host.getCloudsEnabled()).toBe(false);
  });

  it('批量恢复参数快照生效', () => {
    const host = makeHost();
    applyOceanParams({
      uDirSpread: 1.2,
      uFoamEdge: 0.35,
      uGrain: 0.12,
      uSunStrength: 5.0,
      gravity: 30,
      cinematicCamera: true,
    }, host);
    expect(host.ocean['uDirSpread'].value).toBe(1.2);
    expect(host.ocean['uFoamEdge'].value).toBe(0.35);
    expect(host.composite['uGrain'].value).toBe(0.12);
    expect(host.clouds['uSunStrength'].value).toBe(5.0);
    expect(host.getGravity()).toBe(30);
    expect(host.getAutoRotate()).toBe(true);
  });

  it('两处海洋宿主均开放全量参数读写接口', () => {
    const coast = readFileSync(fileURLToPath(new URL('./CoastEnvironment.ts', import.meta.url)), 'utf8');
    const scene = readFileSync(fileURLToPath(new URL('./OceanScene.ts', import.meta.url)), 'utf8');
    for (const src of [coast, scene]) {
      expect(src).toContain('getOceanParam(id: string)');
      expect(src).toContain('setOceanParam(id: string, value: OceanParamValue)');
      expect(src).toContain('getAllOceanParams(): OceanParamValues');
      expect(src).toContain('makeAccessors(): OceanParamAccessors');
    }
  });
});
