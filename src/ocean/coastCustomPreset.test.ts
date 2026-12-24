import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { CoastEnvironment } from './CoastEnvironment';
import { CUSTOM_OCEAN_PRESET, customParamsFromState } from './customOceanParams';
import { oceanSunDirection } from '../scene/coastSun';
import { OCEAN_PRESETS } from './presets';

function makeCoast(
  getCustomParams: () => ReturnType<typeof customParamsFromState> | null,
  onSunChange?: (dir: THREE.Vector3) => void,
): CoastEnvironment {
  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(0xd6dede, 70, 190);
  const camera = new THREE.PerspectiveCamera(55, 1, 0.1, 8000);
  const renderer = {
    getClearColor: (c: THREE.Color) => c.setHex(0x000000),
    getClearAlpha: () => 1,
    setClearColor: () => {},
    setRenderTarget: () => {},
    setScissorTest: () => {},
  } as unknown as THREE.WebGLRenderer;
  return new CoastEnvironment(scene, renderer, camera, {
    preset: 'Tropical Noon',
    getCustomParams,
    onSunChange,
  });
}

function uniformsOf(coast: CoastEnvironment) {
  return coast as unknown as {
    ocean: { uniforms: Record<string, { value: unknown }> };
    post: { compositeMat: { uniforms: Record<string, { value: unknown }> } };
  };
}

describe('海岸预设「自定义」调用全屏海洋快照', () => {
  const snapshot = customParamsFromState(
    {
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
    },
    'Tropical Noon',
  );

  it('无快照时选「自定义」不改动当前预设与参数', () => {
    const coast = makeCoast(() => null);
    coast.setPreset(CUSTOM_OCEAN_PRESET);
    expect(coast.getPreset()).toBe('Tropical Noon');
    expect(uniformsOf(coast).ocean.uniforms.uAmplitude.value).toBe(
      OCEAN_PRESETS['Tropical Noon'].ocean?.uAmplitude,
    );
    coast.dispose();
  });

  it('应用快照的太阳角 / 波浪 / 曝光，并同步共享太阳；切回其他预设不受影响', () => {
    const sunDirs: THREE.Vector3[] = [];
    const coast = makeCoast(() => snapshot, (dir) => sunDirs.push(dir.clone()));
    coast.setPreset(CUSTOM_OCEAN_PRESET);
    const u = uniformsOf(coast);
    expect(coast.getPreset()).toBe('自定义');
    expect(u.ocean.uniforms.uAmplitude.value).toBe(2.25);
    expect(u.ocean.uniforms.uWaveCount.value).toBe(30);
    expect(u.post.compositeMat.uniforms.uExposure.value).toBe(1.42);
    expect((u.ocean.uniforms.uSunDir.value as THREE.Vector3).distanceTo(oceanSunDirection(15, 210))).toBeLessThan(1e-6);
    expect(sunDirs[sunDirs.length - 1].distanceTo(oceanSunDirection(15, 210))).toBeLessThan(1e-6);

    // 其他预设完全保留上游数值
    coast.setPreset('Golden Hour');
    expect(coast.getPreset()).toBe('Golden Hour');
    expect(u.ocean.uniforms.uAmplitude.value).toBe(OCEAN_PRESETS['Golden Hour'].ocean?.uAmplitude);
    expect(u.post.compositeMat.uniforms.uExposure.value).toBe(
      OCEAN_PRESETS['Golden Hour'].composite?.uExposure,
    );
    coast.dispose();
  });
});
