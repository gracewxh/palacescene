/** 固定舒适光照预设：不再按 0~24 小时切换，验证主光 / 补光比例与冷暖搭配。 */
import { describe, expect, it } from 'vitest';
import { COMFORT_LIGHTING } from './envLighting';

describe('固定舒适光照预设（COMFORT_LIGHTING）', () => {
  it('主光明显强于环境光 / 环境反射，立面与地面有明暗层次', () => {
    const env = COMFORT_LIGHTING;
    expect(env.sunIntensity).toBeGreaterThan(2.3);
    expect(env.sunIntensity).toBeGreaterThan(env.hemiIntensity * 4);
    expect(env.ambientIntensity).toBeLessThan(0.2);
    expect(env.envIntensity).toBeLessThan(0.5);
    expect(env.sunPosition.y).toBeGreaterThan(env.sunPosition.x);
  });

  it('暖色太阳 + 冷色天空 / 半球光 + 浅色雾，整体明亮但不刺眼', () => {
    const env = COMFORT_LIGHTING;
    expect(env.sunColor).toBe(0xfff0d8);
    expect(env.hemiColor).toBe(0xdce9ff);
    expect(env.hemiGroundColor).toBe(0x8b7c66);
    expect(env.hemiColor).not.toBe(env.hemiGroundColor);
    expect(env.skyTopColor).toBe(0x8fb3d1);
    expect(env.skyBottomColor).toBe(0xe3e7e2);
    expect(env.fogColor).toBe(0xd6dede);
    expect(env.skyBottomColor).not.toBe(0x0d0f12);
  });
});
