import { describe, it, expect } from 'vitest';
import {
  DEFAULT_OCEAN_PRESET,
  OCEAN_PRESETS,
  OCEAN_PRESET_NAMES,
  applyOceanPreset,
  type OceanPresetApplier,
  type PresetGroup,
} from './presets';

interface Call {
  group: PresetGroup;
  key: string;
  value: number | string;
}

function recordingApplier(): { applier: OceanPresetApplier; calls: Call[]; sun: number[][] } {
  const calls: Call[] = [];
  const sun: number[][] = [];
  return {
    calls,
    sun,
    applier: {
      setUniform: (group, key, value) => calls.push({ group, key, value }),
      setSun: (el, az) => sun.push([el, az]),
    },
  };
}

describe('海洋预设表', () => {
  it('包含上游六套预设，默认预设存在且名称非空', () => {
    expect(OCEAN_PRESET_NAMES).toEqual([
      'Tropical Noon',
      'Golden Hour',
      'Crimson Sunset',
      'Blue Hour',
      'Clear Dawn',
      'Stormy Seas',
    ]);
    expect(OCEAN_PRESETS[DEFAULT_OCEAN_PRESET]).toBeDefined();
    expect(OCEAN_PRESET_NAMES).toContain(DEFAULT_OCEAN_PRESET);
  });

  it('每套预设都有太阳、海面与合成参数，数值均为有限数或颜色串', () => {
    for (const name of OCEAN_PRESET_NAMES) {
      const preset = OCEAN_PRESETS[name];
      expect(preset.sun, name).toBeDefined();
      expect(Number.isFinite(preset.sun?.el)).toBe(true);
      expect(Number.isFinite(preset.sun?.az)).toBe(true);
      expect(preset.ocean && Object.keys(preset.ocean).length > 0, name).toBe(true);
      expect(preset.composite && Object.keys(preset.composite).length > 0, name).toBe(true);
      for (const group of ['ocean', 'composite', 'underwater', 'clouds'] as const) {
        const values = preset[group];
        if (!values) continue;
        for (const [key, value] of Object.entries(values)) {
          if (typeof value === 'number') {
            expect(Number.isFinite(value), `${name}.${group}.${key}`).toBe(true);
          } else {
            expect(value, `${name}.${group}.${key}`).toMatch(/^#[0-9a-fA-F]{6}$/);
          }
        }
      }
    }
  });

  it('applyOceanPreset 把各分组参数与太阳角写入宿主并返回 true', () => {
    const { applier, calls, sun } = recordingApplier();
    expect(applyOceanPreset('Crimson Sunset', applier)).toBe(true);
    expect(sun).toEqual([[1.5, 250]]);
    expect(calls).toContainEqual({ group: 'ocean', key: 'uAmplitude', value: 1.0 });
    expect(calls).toContainEqual({ group: 'ocean', key: 'uDeepColor', value: '#0e1524' });
    expect(calls).toContainEqual({ group: 'composite', key: 'uExposure', value: 1.2 });
    expect(calls).toContainEqual({ group: 'underwater', key: 'uFogStrength', value: 1.1 });
    expect(calls).toContainEqual({ group: 'clouds', key: 'uCoverage', value: 0.52 });
  });

  it('未知预设返回 false 且不改动任何参数', () => {
    const { applier, calls, sun } = recordingApplier();
    expect(applyOceanPreset('No Such Preset', applier)).toBe(false);
    expect(calls).toEqual([]);
    expect(sun).toEqual([]);
  });
});
