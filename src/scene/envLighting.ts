/**
 * 历史固定舒适光照常量（COMFORT_LIGHTING）。
 *
 * 编辑器默认光照已按用户要求替换为源程序三时段光照预设
 * （见 src/weather/presets.ts，golden hour / day / night）；
 * 本文件仅保留原常量供海岸光照回归测试（coastSun.test.ts）对照使用。
 */

export interface EnvLighting {
  /** 太阳方向光位置 */
  sunPosition: { x: number; y: number; z: number };
  /** 太阳颜色（0xRRGGBB） */
  sunColor: number;
  sunIntensity: number;
  ambientIntensity: number;
  hemiIntensity: number;
  hemiColor: number;
  hemiGroundColor: number;
  skyTopColor: number;
  skyBottomColor: number;
  envIntensity: number;
  fogColor: number;
}

export const COMFORT_LIGHTING: EnvLighting = {
  // 上午偏后的斜射角：立面有明确受光面 / 背光面，长阴影但不刺眼
  sunPosition: { x: 32, y: 44, z: 20 },
  sunColor: 0xfff0d8,
  sunIntensity: 2.5,
  ambientIntensity: 0.12,
  hemiIntensity: 0.5,
  hemiColor: 0xdce9ff,
  hemiGroundColor: 0x8b7c66,
  skyTopColor: 0x8fb3d1,
  skyBottomColor: 0xe3e7e2,
  envIntensity: 0.38,
  fogColor: 0xd6dede,
};
