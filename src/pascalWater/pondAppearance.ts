/**
 * Pascal 天然湖水质参数与「人工湖水面形式」的池水材质。
 * 天然湖直接复用人工湖的 POOL_WATER_VERTEX_SHADER / POOL_WATER_FRAGMENT_SHADER
 * 与同一张屏幕折射副本，透出真实地形水底；仅以 Pascal 四档水质的浅/深水色、
 * 顶点水深与岸线参数驱动 uniform，不再使用平涂雾面水色覆盖。
 */
import * as THREE from 'three';
import {
  POOL_WATER_FRAGMENT_SHADER,
  POOL_WATER_VERTEX_SHADER,
  poolSharedUniforms,
  setPascalWaterLighting,
  tickPoolWater,
} from './poolWaterEffect';
import { WATER_PRESET_TEXTURES, loadWaterTexture } from './poolPresets';
import type { WaterQuality } from './types';

export type PondWaterAppearance = {
  shallowColor: string;
  deepColor: string;
  foamColor: string;
  foamStrength: number;
  roughness: number;
  shoreRoughness: number;
  rippleStrength: number;
  waveScale: number;
  speedScale: number;
  opacity: readonly [shallow: number, deep: number];
  depthRange: readonly [shallow: number, deep: number];
  shoreAbsorptionDepth: number;
  floorplanColor: string;
};

/** 与 Pascal POND_WATER_APPEARANCE 逐值一致 */
export const POND_WATER_APPEARANCE: Readonly<Record<WaterQuality, PondWaterAppearance>> = {
  pure: {
    shallowColor: '#bdeee8',
    deepColor: '#58a7ad',
    foamColor: '#e7f7f1',
    foamStrength: 0.08,
    roughness: 0.14,
    shoreRoughness: 0.3,
    rippleStrength: 0.24,
    waveScale: 1.35,
    speedScale: 0.34,
    opacity: [0.36, 0.56],
    depthRange: [0.05, 1.25],
    shoreAbsorptionDepth: 0.18,
    floorplanColor: '#8bd5cf',
  },
  clear: {
    shallowColor: '#71c6c6',
    deepColor: '#1f6577',
    foamColor: '#c5e4d8',
    foamStrength: 0.18,
    roughness: 0.22,
    shoreRoughness: 0.45,
    rippleStrength: 0.36,
    waveScale: 1.15,
    speedScale: 0.4,
    opacity: [0.44, 0.7],
    depthRange: [0.06, 1.5],
    shoreAbsorptionDepth: 0.12,
    floorplanColor: '#58aeb7',
  },
  deep: {
    shallowColor: '#347d8f',
    deepColor: '#102f48',
    foamColor: '#8fb8b6',
    foamStrength: 0.14,
    roughness: 0.29,
    shoreRoughness: 0.56,
    rippleStrength: 0.44,
    waveScale: 0.88,
    speedScale: 0.32,
    opacity: [0.64, 0.88],
    depthRange: [0.04, 1.1],
    shoreAbsorptionDepth: 0.08,
    floorplanColor: '#286779',
  },
  swampy: {
    shallowColor: '#7f8652',
    deepColor: '#34432a',
    foamColor: '#aaa779',
    foamStrength: 0.04,
    roughness: 0.54,
    shoreRoughness: 0.82,
    rippleStrength: 0.16,
    waveScale: 0.72,
    speedScale: 0.2,
    opacity: [0.72, 0.92],
    depthRange: [0.03, 0.72],
    shoreAbsorptionDepth: 0.055,
    floorplanColor: '#697348',
  },
};

/** 兼容旧导出的天然湖共享时钟（时钟实体已统一到 poolSharedUniforms） */
export const pondSharedUniforms = {
  get uPondTime() { return poolSharedUniforms.uTime; },
  get uPondSunDir() { return poolSharedUniforms.uSunDir; },
  get uPondSunColor() { return poolSharedUniforms.uSunColor; },
  get uPondSkyTop() { return poolSharedUniforms.uSkyTop; },
  get uPondSkyHorizon() { return poolSharedUniforms.uSkyBottom; },
  get uPondRefractionTex() { return poolSharedUniforms.uRefractionTex; },
  get uPondDepthTex() { return poolSharedUniforms.uDepthTex; },
  get uPondRefractionRes() { return poolSharedUniforms.uResolution; },
  get uPondHasRefraction() { return poolSharedUniforms.uHasRefraction; },
};

export function tickPondWater(dt: number): void {
  tickPoolWater(dt);
  // 仅有天然湖（无人工湖）时仍推进双层滚动法线；有人工湖时由波模拟按固定步长覆盖
  poolSharedUniforms.uMotionTime.value += dt;
}

/** 与主场景太阳 / 月光方向同步，保证水面镜面反射、昼夜亮度与建筑阴影一致 */
export function setPondSunDirection(dir: THREE.Vector3): void {
  setPascalWaterLighting(dir);
}

export interface PascalPondMaterialOptions {
  quality: WaterQuality;
  /** 岸线羽化距离（米）；Pascal 为 clamp(terrain.spacing*1.4, 0.22, 1.2) */
  shoreFadeDistance: number;
  /** 检查器可选覆盖 */
  foamStrength?: number;
  shoreFadeEnabled?: boolean;
  /** 岸边洗刷白沫带开关（与本项目的柔岸开关联动） */
  shoreWashEnabled?: boolean;
  /** 波纹强度倍率 */
  rippleStrengthScale?: number;
  /** 水色浓度：越小越能看清真实水底 */
  waterCover?: number;
}

const POND_CLARITY: Readonly<Record<WaterQuality, number>> = {
  pure: 1.5,
  clear: 1.05,
  deep: 0.72,
  swampy: 0.45,
};

/**
 * 直接复用 Pascal 人工湖水面着色器构建天然湖水面：
 * 屏幕空间深度差折射 + 双层滚动法线 + Fresnel 反射 + 镜面高光 + 接触遮蔽，
 * Pascal 四档水质决定浅/深水色与吸收强度，真实地形水底始终可见。
 */
export function createPascalPondMaterial(options: PascalPondMaterialOptions): THREE.ShaderMaterial {
  const ap = POND_WATER_APPEARANCE[options.quality] ?? POND_WATER_APPEARANCE.clear;
  const tex = WATER_PRESET_TEXTURES['crystal-clear'];
  const cover = Math.min(0.9, Math.max(0.1, options.waterCover ?? 0.42));
  const clarity = POND_CLARITY[options.quality] * (0.42 / cover);
  const rippleScale = options.rippleStrengthScale ?? 10;

  const uniforms: Record<string, THREE.IUniform> = {
    uState: poolSharedUniforms.uPoolState,
    uPoolSize: poolSharedUniforms.uPoolSize,
    uNormalTex: { value: loadWaterTexture(tex.normal) },
    uShorelineTex: { value: loadWaterTexture(tex.shoreline) },
    uDistortionTex: { value: loadWaterTexture(tex.distortion) },
    uCausticTex: { value: loadWaterTexture(tex.caustic) },
    uRefractionTex: poolSharedUniforms.uRefractionTex,
    uDepthTex: poolSharedUniforms.uDepthTex,
    uHasRefraction: poolSharedUniforms.uHasRefraction,
    uResolution: poolSharedUniforms.uResolution,
    uNear: poolSharedUniforms.uNear,
    uFar: poolSharedUniforms.uFar,
    uSunDir: poolSharedUniforms.uSunDir,
    uSunColor: poolSharedUniforms.uSunColor,
    uSkyTop: poolSharedUniforms.uSkyTop,
    uSkyBottom: poolSharedUniforms.uSkyBottom,
    uGroundColor: poolSharedUniforms.uGroundColor,
    uAmbient: poolSharedUniforms.uAmbient,
    uNightFactor: poolSharedUniforms.uNightFactor,
    uUnderwaterTransparency: poolSharedUniforms.uUnderwaterTransparency,
    uCloudCover: poolSharedUniforms.uCloudCover,
    uWindDir: poolSharedUniforms.uWindDir,
    uDetailScale: poolSharedUniforms.uDetailScale,
    uDetailStrength: poolSharedUniforms.uDetailStrength,
    uTime: poolSharedUniforms.uTime,
    uMotionTime: poolSharedUniforms.uMotionTime,
    uStormIntensity: poolSharedUniforms.uStormIntensity,
    uMotionIntensity: poolSharedUniforms.uMotionIntensity,
    uSurfaceDetail: { value: 0 },
    uUseVertexDepth: { value: 1 },
    uSurfaceLift: { value: 0.012 },
    uAbsorbBaseColor: { value: new THREE.Color(0.024, 0.290, 0.380).lerp(new THREE.Color(ap.deepColor), 0.35) },
    uShallowColor: { value: new THREE.Color(ap.shallowColor) },
    uDeepColor: { value: new THREE.Color(ap.deepColor) },
    uNormalScale: { value: 5 / ap.waveScale },
    uNormalStrength: { value: Math.min(1.6, Math.max(0.05, ap.rippleStrength * rippleScale * 0.09)) },
    uReflectionStrength: { value: 0.55 },
    uReflectionFresnel: { value: 5 },
    uReflectionDistortion: { value: 1.2 },
    // 与 Pascal crystal-clear 人工湖一致的核心透射参数（0.2）：
    // 水色为主体、真实水底清晰透出并按波纹扭曲；「水色浓度」越小越通透
    uRefractionStrength: { value: Math.min(0.75, Math.max(0.1, 0.85 - cover * 1.5)) },
    uCausticsStrength: { value: 0 },
    uCausticsScale: { value: 2.76 },
    uCausticsSpeed: { value: 1.3 },
    uShorelineStrength: {
      value: options.shoreWashEnabled === false ? 0 : Math.max(0, (options.foamStrength ?? ap.foamStrength) * 2),
    },
    uShorelineWidth: { value: ap.shoreRoughness * 0.6 },
    uShorelineSpeed: { value: 0 },
    uIntersectionStrength: { value: options.shoreFadeEnabled === false ? 0 : 0.18 },
    uIntersectionColor: { value: new THREE.Color(ap.foamColor) },
    uIntersectionWidth: { value: 1.17 },
    uSpecularStrength: { value: 1.35 },
    uSpecularSize: { value: 0.52 },
    uSpecularHardness: { value: 0.82 },
    uAbsorption: { value: -0.62 / clarity },
  };

  const material = new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -4,
    vertexShader: POOL_WATER_VERTEX_SHADER,
    fragmentShader: POOL_WATER_FRAGMENT_SHADER,
  });
  material.name = `environment-pond-water-${options.quality}`;
  material.userData.pondUniforms = uniforms;
  material.customProgramCacheKey = () => 'pascal-pond-pool-style-v1';
  return material;
}
