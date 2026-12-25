import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { COMFORT_LIGHTING } from './envLighting';
import {
  editorSunFromOceanSun,
  oceanMoonDirection,
  oceanNightFactor,
  oceanSunDirection,
} from './coastSun';
import { applyOceanPreset, OCEAN_PRESETS } from '../ocean/presets';
import { CoastEnvironment } from '../ocean/CoastEnvironment';

/** 编辑器原主光距离：SUN_POSITION = (32, 44, 20) */
const SUN_DISTANCE = new THREE.Vector3(32, 44, 20).length();

describe('海岸共享太阳：海洋 sunDir → 编辑器场景光照', () => {
  it('主光位置与海洋太阳方向同向，距离保持原值以保住阴影相机范围', () => {
    const dir = oceanSunDirection(22, 108);
    const mapped = editorSunFromOceanSun(dir, SUN_DISTANCE);
    expect(mapped.position.clone().normalize().distanceTo(dir)).toBeLessThan(1e-6);
    expect(mapped.position.length()).toBeCloseTo(SUN_DISTANCE, 6);
  });

  it('强度 / 色温沿用 OceanScene 与 Clouds 的上游口径（正午 → 日落 → 蓝调）', () => {
    const noon = editorSunFromOceanSun(oceanSunDirection(60, 125), SUN_DISTANCE);
    expect(noon.intensity).toBeCloseTo(0.6 + 3.0 * Math.sin(THREE.MathUtils.degToRad(60)), 6);
    expect(noon.color.r).toBeCloseTo(1.0, 6);
    expect(noon.color.g).toBeCloseTo(0.55 + 0.4 * Math.sin(THREE.MathUtils.degToRad(60)), 6);
    expect(noon.color.b).toBeCloseTo(0.32 + 0.6 * Math.sin(THREE.MathUtils.degToRad(60)), 6);

    const golden = editorSunFromOceanSun(oceanSunDirection(8, 205), SUN_DISTANCE);
    const sunset = editorSunFromOceanSun(oceanSunDirection(1.5, 250), SUN_DISTANCE);
    expect(noon.intensity).toBeGreaterThan(golden.intensity);
    expect(golden.intensity).toBeGreaterThan(sunset.intensity);
    // 太阳越低，色温越偏橙红（绿色分量更低）
    expect(noon.color.g).toBeGreaterThan(golden.color.g);
    expect(golden.color.g).toBeGreaterThan(sunset.color.g);
    expect(sunset.color.b).toBeLessThan(noon.color.b);
  });

  it('半球光随太阳高度角降低，正午接近固定舒适光照，日落明显变暗', () => {
    const noon = editorSunFromOceanSun(oceanSunDirection(60, 125), SUN_DISTANCE);
    const sunset = editorSunFromOceanSun(oceanSunDirection(1.5, 250), SUN_DISTANCE);
    expect(noon.hemiIntensity).toBeCloseTo(0.4531, 3);
    expect(Math.abs(noon.hemiIntensity - COMFORT_LIGHTING.hemiIntensity)).toBeLessThan(0.06);
    expect(sunset.hemiIntensity).toBeLessThan(noon.hemiIntensity * 0.5);
  });

  it('从预设名经 applyOceanPreset 到编辑器主光的完整链路：方位角决定阴影方向', () => {
    for (const name of Object.keys(OCEAN_PRESETS)) {
      const sun = OCEAN_PRESETS[name].sun;
      expect(sun, `${name} 应有太阳角`).toBeTruthy();
      let direction = new THREE.Vector3();
      applyOceanPreset(name, {
        setUniform: () => {},
        setSun: (el, az) => {
          direction = oceanSunDirection(el, az);
        },
      });
      const mapped = editorSunFromOceanSun(direction, SUN_DISTANCE);
      expect(mapped.position.clone().normalize().distanceTo(direction)).toBeLessThan(1e-6);
      expect(mapped.intensity).toBeGreaterThan(0);
    }
    // 罗盘方位：125°=东南偏东（+X 东、-Z 南），292°=西北偏西（-X 西、+Z 北）
    const noon = editorSunFromOceanSun(oceanSunDirection(60, 125), SUN_DISTANCE);
    const blueHour = editorSunFromOceanSun(oceanSunDirection(2.5, 292), SUN_DISTANCE);
    expect(noon.position.x).toBeGreaterThan(0);
    expect(noon.position.z).toBeLessThan(0);
    expect(blueHour.position.x).toBeLessThan(0);
    expect(blueHour.position.z).toBeGreaterThan(0);
  });

  it('CoastEnvironment 初始化与切换预设时都把同一个太阳方向回调给编辑器场景', () => {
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
    const sunDirs: THREE.Vector3[] = [];
    const coast = new CoastEnvironment(scene, renderer, camera, {
      preset: 'Tropical Noon',
      onSunChange: (dir) => sunDirs.push(dir.clone()),
    });
    expect(sunDirs.length).toBeGreaterThan(0);
    expect(sunDirs[sunDirs.length - 1].distanceTo(oceanSunDirection(60, 125))).toBeLessThan(1e-6);
    const ocean = coast as unknown as { ocean: { uniforms: { uSunDir: { value: THREE.Vector3 } } } };
    expect(ocean.ocean.uniforms.uSunDir.value.distanceTo(sunDirs[sunDirs.length - 1])).toBeLessThan(1e-6);

    coast.setPreset('Golden Hour');
    expect(sunDirs[sunDirs.length - 1].distanceTo(oceanSunDirection(8, 205))).toBeLessThan(1e-6);
    expect(ocean.ocean.uniforms.uSunDir.value.distanceTo(sunDirs[sunDirs.length - 1])).toBeLessThan(1e-6);

    coast.dispose();
    expect(scene.fog).not.toBeNull();
  });

  it('夜间分支：太阳落到地平线以下后转为冷蓝月光，主光 / 补光 / 环境光同步衰减', () => {
    const sunset = editorSunFromOceanSun(oceanSunDirection(0, 250), SUN_DISTANCE);
    const dusk = editorSunFromOceanSun(oceanSunDirection(-3, 250), SUN_DISTANCE);
    const night = editorSunFromOceanSun(oceanSunDirection(-18, 250), SUN_DISTANCE);
    const midnight = editorSunFromOceanSun(oceanSunDirection(-60, 250), SUN_DISTANCE);

    // 月亮方向始终在地平线以上，且与太阳水平方向相反
    for (const mapped of [dusk, night, midnight]) {
      expect(mapped.position.y).toBeGreaterThan(0);
      expect(mapped.position.length()).toBeCloseTo(SUN_DISTANCE, 6);
    }
    const moon = oceanMoonDirection(oceanSunDirection(-18, 250));
    expect(night.position.clone().normalize().distanceTo(moon)).toBeLessThan(1e-6);

    // 余晖 → 月光：亮度单调下降，色温从暖橙转冷蓝
    expect(sunset.intensity).toBeGreaterThan(dusk.intensity);
    expect(dusk.intensity).toBeGreaterThan(night.intensity);
    expect(night.intensity).toBeCloseTo(0.10, 3);
    expect(night.color.b).toBeGreaterThan(night.color.r);
    expect(night.hemiIntensity).toBeLessThan(dusk.hemiIntensity);
    expect(night.ambientIntensity).toBeLessThan(sunset.ambientIntensity * 0.3);
    expect(night.fillIntensity).toBeLessThan(sunset.fillIntensity * 0.3);
    expect(night.envIntensity).toBeLessThan(sunset.envIntensity * 0.3);
    expect(midnight.intensity).toBeCloseTo(night.intensity, 3);
    expect(oceanNightFactor(oceanSunDirection(-18, 250))).toBeCloseTo(1, 3);
    expect(oceanNightFactor(oceanSunDirection(0, 250))).toBeCloseTo(0, 3);
  });

  it('through CoastEnvironment.setOceanParam 太阳高度可以为负值并回调同一方向', () => {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(55, 1, 0.1, 8000);
    const renderer = {
      getClearColor: (c: THREE.Color) => c.setHex(0x000000),
      getClearAlpha: () => 1,
      setClearColor: () => {},
      setRenderTarget: () => {},
      setScissorTest: () => {},
    } as unknown as THREE.WebGLRenderer;
    const sunDirs: THREE.Vector3[] = [];
    const coast = new CoastEnvironment(scene, renderer, camera, {
      preset: 'Tropical Noon',
      seaEnabled: false,
      onSunChange: (dir) => sunDirs.push(dir.clone()),
    });
    coast.setOceanParam('sunElevation', -30);
    expect(sunDirs[sunDirs.length - 1].distanceTo(oceanSunDirection(-30, 125))).toBeLessThan(1e-6);
    const clouds = coast as unknown as {
      clouds: { material: { uniforms: { uSunColor: { value: THREE.Color } } } };
    };
    expect(clouds.clouds.material.uniforms.uSunColor.value.b).toBeGreaterThan(
      clouds.clouds.material.uniforms.uSunColor.value.r,
    );
    coast.dispose();
  });
});
