/**
 * 固定舒适光照预设：不再提供 0~24 小时时间滑块。
 *
 * 主光偏暖、强度高；环境光与环境反射压低，天空 / 半球光为冷色补光，
 * 让地面与建筑保持清晰的明暗层次，同时整体不刺眼。SceneManager 只负责把
 * 这些数值写进 THREE 对象，测试可直接对预设做断言（无需 WebGL）。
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
