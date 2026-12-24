import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { Ocean, OCEAN_CONFIG } from './Ocean.js';
import { Sky } from './Sky.js';
import { OCEAN_PRESETS } from './presets';

/**
 * 回归：海洋 / 海岸模块以 WaterThreeJS-main 原样迁移，物理与画面参数保持上游原值。
 * 编辑器只把相机 far 调为 8000 对齐上游视距，不引入近岸消浪、雾密度或天空球缩放等改动。
 */
describe('上游 WaterThreeJS-main 原参数', () => {
  it('OCEAN_CONFIG 关键默认值与上游一致', () => {
    expect(OCEAN_CONFIG.amplitude).toBe(0.72);
    expect(OCEAN_CONFIG.choppy).toBe(0.5);
    expect(OCEAN_CONFIG.waveCount).toBe(26);
    expect(OCEAN_CONFIG.baseWavelength).toBe(150.0);
    expect(OCEAN_CONFIG.surfaceY).toBe(0.0);
    expect(OCEAN_CONFIG.clarity).toBe(1.0);
    expect(OCEAN_CONFIG.depthFalloff).toBe(0.16);
    expect(OCEAN_CONFIG.sssStrength).toBe(0.35);
    expect(OCEAN_CONFIG.ssrStrength).toBe(0.85);
    expect(OCEAN_CONFIG.foamCoverage).toBe(1.0);
    expect(OCEAN_CONFIG.roughness).toBe(0.08);
  });

  it('Ocean uniforms 保留上游默认，且未引入近岸消浪扩展', () => {
    const ocean = new Ocean(new THREE.Vector3(0, 1, 0), new THREE.Vector2(1280, 720));
    expect(ocean.uniforms.uAmplitude.value).toBe(0.72);
    expect(ocean.uniforms.uChoppy.value).toBe(0.5);
    expect(ocean.uniforms.uWaveCount.value).toBe(26);
    expect(ocean.uniforms.uSurfaceY.value).toBe(0);
    expect(ocean.uniforms.uFar.value).toBe(8000);
    // 上游把远景雾密度硬编码在 shader 里（exp(-dist * 0.00045)），未抽成可调 uniform
    const uniforms = ocean.uniforms as Record<string, unknown>;
    expect(uniforms.uFogDensity).toBeUndefined();
    expect(uniforms.uShoreDamp).toBeUndefined();
    expect(uniforms.uShoreHalf).toBeUndefined();
    expect(uniforms.uShoreWidth).toBeUndefined();
    const oceanSrc = readFileSync(fileURLToPath(new URL('./Ocean.js', import.meta.url)), 'utf8');
    expect(oceanSrc).toContain('exp(-dist * 0.00045)');
  });

  it('Sky 天空球半径保持上游 6000m（编辑器 far=8000 可完整显示）', () => {
    const sky = new Sky(new THREE.Vector3(0, 1, 0));
    sky.mesh.geometry.computeBoundingSphere();
    expect(sky.mesh.geometry.boundingSphere?.radius).toBeCloseTo(6000, 3);
    expect(sky.mesh.scale.x).toBe(1);
  });

  it('六套电影预设与上游 main.js 数值一致', () => {
    expect(OCEAN_PRESETS['Tropical Noon'].sun).toEqual({ el: 60, az: 125 });
    expect(OCEAN_PRESETS['Tropical Noon'].ocean?.uAmplitude).toBe(0.7);
    expect(OCEAN_PRESETS['Tropical Noon'].composite?.uExposure).toBe(1.05);
    expect(OCEAN_PRESETS['Stormy Seas'].ocean?.uAmplitude).toBe(1.8);
    expect(OCEAN_PRESETS['Stormy Seas'].ocean?.uChoppy).toBe(1.05);
    expect(OCEAN_PRESETS['Stormy Seas'].clouds?.uDensity).toBe(1.5);
    expect(OCEAN_PRESETS['Crimson Sunset'].underwater?.uFogStrength).toBe(1.1);
  });
});
