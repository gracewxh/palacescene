/**
 * 放开太阳下限 + 自动夜间分支的参数与着色器契约。
 *
 * 白天（sunElevation >= 0）严格沿用上游 WaterThreeJS-main 的路径；
 * 夜间由同一个 sunDir 自动驱动天空、星点、月亮、体积云、海面、海床、水下光柱与编辑器光照。
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ATMOSPHERE, NOISE } from './shaders/common.js';
import { OCEAN_PARAM_BY_ID } from './oceanParams';
import { ENV_PARAM_BY_ID } from './environmentParams';

const source = (rel: string): string =>
  readFileSync(resolve(__dirname, rel), 'utf8');

describe('24 小时环境：太阳下限与自动夜间分支', () => {
  it('太阳高度下限放开到 -90°，统一环境参数同步生效', () => {
    const spec = OCEAN_PARAM_BY_ID.get('sunElevation');
    expect(spec).toBeDefined();
    expect(spec?.min).toBe(-90);
    expect(spec?.max).toBe(89);
    expect(ENV_PARAM_BY_ID.get('sunElevation')?.min).toBe(-90);
    expect(ENV_PARAM_BY_ID.get('sunElevation')?.max).toBe(89);
  });

  it('共用大气着色器保留白天路径，并含暮光 → 夜空、三层星点与月亮分支', () => {
    expect(NOISE).toContain('vec3 oceanMoonDir(vec3 sunDir)');
    expect(NOISE).toContain('vec3 oceanLightDir(vec3 sunDir)');
    expect(ATMOSPHERE).toContain('if (sunDir.y < 0.0)');
    expect(ATMOSPHERE).toContain('for (int layer = 0; layer < 3; layer++)');
    expect(ATMOSPHERE).toContain('float moonDisk');
    expect(ATMOSPHERE).toContain('vec3 moonDir = oceanMoonDir(sunDir)');
    // 白天入口保持不变
    expect(ATMOSPHERE).toContain('float sunElev = clamp(sunDir.y, 0.0, 1.0);');
    expect(ATMOSPHERE).toContain('vec3 zenith  = mix(vec3(0.06, 0.19, 0.52)');
  });

  it('体积云 / 海面 / 海床 / 水下光柱全部接入同一个月光方向', () => {
    for (const file of ['Clouds.js', 'Ocean.js', 'Floor.js', 'Post.js']) {
      const code = source(file);
      expect(code, `${file} 应引用 oceanLightDir`).toContain('oceanLightDir');
      expect(code, `${file} 保留了真实太阳方向 uSunDir`).toContain('uSunDir');
    }
    // Clouds.setSun 夜间转为冷蓝月光色（B 通道权重高于 R）
    cloudsNightColorCheck();
  });
});

function cloudsNightColorCheck(): void {
  const code = source('Clouds.js');
  expect(code).toContain('if (sunDir.y < 0.0)');
  expect(code).toContain('0.055 * night');
  expect(code).toContain('0.135 * night');
}
