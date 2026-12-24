import { describe, expect, it } from 'vitest';
import { FogExp2, Scene, type Color, type Vector3 } from 'three';
import {
  DEFAULT_PRESET,
  PRESET_NAMES,
  TIME_OF_DAY_PRESETS,
} from './presets';
import { WeatherSkyEnvironment } from './skyEnvironment';

describe('编辑器基础天空与光照预设数据（逐项对齐源程序 environment.ts）', () => {
  it('预设名与默认时段与源程序一致', () => {
    expect(PRESET_NAMES).toEqual(['golden hour', 'day', 'night']);
    expect(DEFAULT_PRESET).toBe('golden hour');
  });

  it('golden hour 全部数值与源程序一致', () => {
    const p = TIME_OF_DAY_PRESETS['golden hour'];
    expect(p.horizon).toBe(0xffc9a2);
    expect(p.zenith).toBe(0x6f9fd8);
    expect(p.haze).toBe(0xd8a98f);
    expect(p.sunColor).toBe(0xffb36b);
    expect(p.sunIntensity).toBe(3.0);
    expect(p.sunDir.x / p.sunDir.y).toBeCloseTo(0.85 / 0.42, 6);
    expect(p.sunDir.z / p.sunDir.y).toBeCloseTo(0.55 / 0.42, 6);
    expect(p.fillColor).toBe(0x8fb4e8);
    expect(p.fillIntensity).toBe(0.45);
    expect(p.ambColor).toBe(0xffe0c2);
    expect(p.ambIntensity).toBe(0.3);
    expect(p.fogColor).toBe(0xe8b896);
    expect(p.fogDensity).toBe(0.0035);
    expect(p.cloudColor).toBe(0xfff1e2);
    expect(p.cloudEmissive).toBe(0.12);
    expect(p.night).toBe(0);
    expect(p.lampIntensity).toBe(0);
    expect(p.lampEmissive).toBe(0.35);
    expect(p.glassEmissive).toBe(0);
    expect(p.exposure).toBe(1.0);
    expect(p.envIntensity).toBe(0.38);
    expect(p.bloom).toBe(0.18);
    expect(p.bloomThreshold).toBe(1.0);
    expect(p.saturation).toBe(1.12);
    expect(p.contrast).toBe(1.05);
    expect(p.vignette).toBe(0.24);
  });

  it('day 全部数值与源程序一致', () => {
    const p = TIME_OF_DAY_PRESETS.day;
    expect(p.horizon).toBe(0xbfe0f2);
    expect(p.zenith).toBe(0x4a90d9);
    expect(p.haze).toBe(0xaac6d2);
    expect(p.sunColor).toBe(0xfff3e0);
    expect(p.sunIntensity).toBe(2.7);
    expect(p.sunDir.x / p.sunDir.y).toBeCloseTo(0.6 / 0.8, 6);
    expect(p.sunDir.z / p.sunDir.y).toBeCloseTo(0.42 / 0.8, 6);
    expect(p.fillColor).toBe(0xa8c8f0);
    expect(p.fillIntensity).toBe(0.4);
    expect(p.ambColor).toBe(0xdfeaf5);
    expect(p.ambIntensity).toBe(0.32);
    expect(p.fogColor).toBe(0xc4d8e4);
    expect(p.fogDensity).toBe(0.002);
    expect(p.cloudColor).toBe(0xffffff);
    expect(p.cloudEmissive).toBe(0.05);
    expect(p.night).toBe(0);
    expect(p.lampIntensity).toBe(0);
    expect(p.lampEmissive).toBe(0.15);
    expect(p.glassEmissive).toBe(0);
    expect(p.exposure).toBe(1.0);
    expect(p.envIntensity).toBe(0.45);
    expect(p.bloom).toBe(0.1);
    expect(p.bloomThreshold).toBe(1.15);
    expect(p.saturation).toBe(1.07);
    expect(p.contrast).toBe(1.03);
    expect(p.vignette).toBe(0.18);
  });

  it('night 全部数值与源程序一致', () => {
    const p = TIME_OF_DAY_PRESETS.night;
    expect(p.horizon).toBe(0x2a3550);
    expect(p.zenith).toBe(0x0a0e1e);
    expect(p.haze).toBe(0x1c2438);
    expect(p.sunColor).toBe(0x9fb6e8);
    expect(p.sunIntensity).toBe(0.55);
    expect(p.sunDir.x / p.sunDir.y).toBeCloseTo(-0.55 / 0.75, 6);
    expect(p.sunDir.z / p.sunDir.y).toBeCloseTo(-0.4 / 0.75, 6);
    expect(p.fillColor).toBe(0x33427a);
    expect(p.fillIntensity).toBe(0.25);
    expect(p.ambColor).toBe(0x2a3552);
    expect(p.ambIntensity).toBe(0.3);
    expect(p.fogColor).toBe(0x141b2e);
    expect(p.fogDensity).toBe(0.004);
    expect(p.cloudColor).toBe(0x2e3852);
    expect(p.cloudEmissive).toBe(0.02);
    expect(p.night).toBe(1);
    expect(p.lampIntensity).toBe(14);
    expect(p.lampEmissive).toBe(3.2);
    expect(p.glassEmissive).toBe(1.35);
    expect(p.exposure).toBe(1.0);
    expect(p.envIntensity).toBe(0.12);
    expect(p.bloom).toBe(0.55);
    expect(p.bloomThreshold).toBe(0.7);
    expect(p.saturation).toBe(1.02);
    expect(p.contrast).toBe(1.05);
    expect(p.vignette).toBe(0.32);
  });

  it('三套太阳方向均为单位向量', () => {
    for (const name of PRESET_NAMES) {
      expect(TIME_OF_DAY_PRESETS[name].sunDir.length()).toBeCloseTo(1, 6);
    }
  });
});

describe('三时段天空穹顶与程序化云星', () => {
  it('天空球命名 sky 供海岸环境接管，云与星全部由 shader 程序绘制（无低模几何）', () => {
    const scene = new Scene();
    const env = new WeatherSkyEnvironment(scene);
    expect(env.dome.name).toBe('sky');
    expect(scene.getObjectByName('sky')).toBe(env.dome);
    expect(scene.children.length).toBe(1);
    expect(env.dome.geometry.type).toBe('SphereGeometry');

    const u = env.skyMaterial.uniforms;
    expect((u['uHorizon'].value as Color).getHex()).toBe(0xffc9a2);
    expect((u['uZenith'].value as Color).getHex()).toBe(0x6f9fd8);
    expect((u['uCloudColor'].value as Color).getHex()).toBe(0xfff1e2);
    expect(u['uCloudEmissive'].value).toBe(0.12);
    expect(u['uNight'].value).toBe(0);
    expect(u['uCloudsVisible'].value).toBe(1);

    const frag = env.skyMaterial.fragmentShader;
    expect(frag).toContain('pow(s, 350.0)');
    expect(frag).toContain('cloudDensity');
    expect(frag).toContain('starLayer');
    expect(frag).toContain('milkyBand');
    expect(frag).not.toContain('IcosahedronGeometry');

    env.applyPreset(TIME_OF_DAY_PRESETS.night);
    expect((u['uHorizon'].value as Color).getHex()).toBe(0x2a3550);
    expect((u['uCloudColor'].value as Color).getHex()).toBe(0x2e3852);
    expect(u['uCloudEmissive'].value).toBe(0.02);
    expect((u['uSunDir'].value as Vector3).x).toBeCloseTo(TIME_OF_DAY_PRESETS.night.sunDir.x, 6);
    expect(u['uNight'].value).toBe(1);

    env.setCloudsVisible(false);
    expect(u['uCloudsVisible'].value).toBe(0);
    env.setCloudsVisible(true);
    expect(u['uCloudsVisible'].value).toBe(1);

    env.tick(1);
    expect(u['uTime'].value).toBe(1);

    env.dispose();
    expect(scene.getObjectByName('sky')).toBeUndefined();
  });

  it('FogExp2 参数与预设完全一致', () => {
    const f = new FogExp2(TIME_OF_DAY_PRESETS.day.fogColor, TIME_OF_DAY_PRESETS.day.fogDensity);
    expect(f.color.getHex()).toBe(0xc4d8e4);
    expect(f.density).toBe(0.002);
  });
});
