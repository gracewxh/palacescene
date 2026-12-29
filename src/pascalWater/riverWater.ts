/**
 * 自然河流材质与击石水花：
 * - 专用连续流动水面着色器：多方向旋转湍流 + 色散行波 + 屏幕折射 / 深度吸收；
 *   绝不使用单向拉伸纹理或单列正弦波，消除平行条纹；
 * - 河床复用无缝鹅卵石贴图 + 多向焦散，岸边青草自然过渡；
 * - 跌水按多股水舌绘制不规则白沫，落水击石用柔边泡沫与细密飞溅粒子。
 */
import * as THREE from 'three';
import { getLakeGrassTexture, getLakePebbleTexture, getPondSandTexture } from './lakeTextures';
import { PASCAL_CAUSTICS_GLSL, poolSharedUniforms } from './poolWaterEffect';
import { ATMOSPHERE, NOISE } from '../ocean/shaders/common.js';
import { WATER_PRESET_TEXTURES, loadWaterTexture } from './poolPresets';
import type { RiverRockPlacement } from './riverGeometry';
import { clearRiverFloaters, tickRiverFloaters } from './riverFloaters';
import type { PascalRiver, WaterQuality } from './types';

const MAX_IMPACTS = 8;
const MAX_ROCK_WAKES = 16;
const PARTICLES_PER_IMPACT = 14;

/** 河岸衔接参数：水面渐隐宽度与湿润过渡带宽度，由检查器实时驱动 */
export const riverBankUniforms = {
  uBankFadeWidth: { value: 0.62 },
  uWetBankWidth: { value: 1.35 },
};

/** 按河流实例同步岸边衔接参数（限幅防止除零或过渡带溢出网格） */
export function setRiverBankUniforms(river?: Pick<PascalRiver, 'bankFadeWidth' | 'wetBankWidth'>): void {
  const fade = river?.bankFadeWidth;
  const wet = river?.wetBankWidth;
  riverBankUniforms.uBankFadeWidth.value = Math.max(
    0,
    Math.min(1.4, typeof fade === 'number' && Number.isFinite(fade) ? fade : 0.62),
  );
  riverBankUniforms.uWetBankWidth.value = Math.max(
    0.2,
    Math.min(2.8, typeof wet === 'number' && Number.isFinite(wet) ? wet : 1.35),
  );
}

interface ImpactPoint {
  x: number;
  z: number;
  y: number;
  strength: number;
}

interface RiverSplashSystem {
  riverId: string;
  impacts: readonly ImpactPoint[];
  impactsUniform: THREE.IUniform<THREE.Vector4[]>;
  countUniform: THREE.IUniform<number>;
  points: THREE.Points | null;
  positions: Float32Array | null;
  velocities: Float32Array | null;
  life: Float32Array | null;
  foamMaterials: THREE.ShaderMaterial[];
  nextPulse: number;
}

const activeSystems = new Set<RiverSplashSystem>();

export function clearRiverSystems(): void {
  activeSystems.clear();
  clearRiverFloaters();
}

export function tickRiverSystems(dt: number): void {
  tickRiverFloaters(dt);
  for (const sys of activeSystems) {
    const array = sys.impactsUniform.value;
    sys.nextPulse -= dt;
    if (sys.nextPulse <= 0 && sys.impacts.length > 0) {
      sys.nextPulse = 0.42;
      const now = poolSharedUniforms.uTime.value;
      for (let i = 0; i < Math.min(MAX_IMPACTS, sys.impacts.length); i += 1) {
        const impact = sys.impacts[i]!;
        array[i]!.set(impact.x, impact.z, now, impact.strength);
      }
      sys.countUniform.value = Math.min(MAX_IMPACTS, sys.impacts.length);
    }
    if (!sys.points || !sys.positions || !sys.velocities || !sys.life) continue;
    const count = sys.life.length;
    for (let i = 0; i < count; i += 1) {
      let age = sys.life[i]! + dt;
      const impact = sys.impacts[i % Math.max(1, sys.impacts.length)];
      if (!impact || age > 0.52) {
        age = (i * 0.031) % 0.52;
        const angle = (i * 2.39996) % (Math.PI * 2);
        const spread = 0.04 + ((i * 37) % 13) * 0.014;
        sys.positions[i * 3] = impact ? impact.x + Math.cos(angle) * spread : 0;
        sys.positions[i * 3 + 1] = impact ? impact.y + 0.02 : 0;
        sys.positions[i * 3 + 2] = impact ? impact.z + Math.sin(angle) * spread : 0;
        const speed = 1.1 + ((i * 17) % 9) * 0.14;
        sys.velocities[i * 3] = Math.cos(angle) * speed * 0.24 * impact!.strength;
        sys.velocities[i * 3 + 1] = speed * (0.55 + ((i * 13) % 7) * 0.05);
        sys.velocities[i * 3 + 2] = Math.sin(angle) * speed * 0.24 * impact!.strength;
      } else {
        sys.positions[i * 3] += sys.velocities[i * 3]! * dt;
        sys.positions[i * 3 + 1] += sys.velocities[i * 3 + 1]! * dt;
        sys.positions[i * 3 + 2] += sys.velocities[i * 3 + 2]! * dt;
        sys.velocities[i * 3 + 1] -= 8.4 * dt;
      }
      sys.life[i] = age;
    }
    (sys.points.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    (sys.points.geometry.getAttribute('aLife') as THREE.BufferAttribute).needsUpdate = true;
  }
}

/**
 * 沿河道局部弯曲流向推进的多层湍流 GLSL：
 * 输入 flow = vec2(沿流弧长 s, 横向 offset)，所有波纹与噪声均沿 +s 顺流滚动，
 * 因此波速自动跟随河道弯曲方向，不出现世界坐标下的平行直线条纹。
 */
const RIVER_TURBULENCE_GLSL = /* glsl */ `
vec3 riverTurbulence(vec2 flow, float t) {
  vec2 qA = vec2(flow.x * 0.21 - t * 0.52, flow.y * 0.56);
  vec2 qB = vec2(flow.x * 0.54 - t * 1.04, flow.y * 1.28 + 0.37);
  vec2 qC = vec2(flow.x * 1.26 - t * 1.82, flow.y * 2.54 - 0.21);
  vec2 nA = texture2D(uNormalTex, qA).xy * 2.0 - 1.0;
  vec2 nB = texture2D(uNormalTex, qB).xy * 2.0 - 1.0;
  vec2 nC = texture2D(uNormalTex, qC).xy * 2.0 - 1.0;
  vec2 slope = vec2(nA.x * 0.46 + nB.x * 0.34 + nC.x * 0.20,
                    nA.y * 0.42 + nB.y * 0.32 + nC.y * 0.18);
  // 低频湍流泡沫斑，供急流与岸线泡沫线打碎使用
  float foamNoise = texture2D(uDistortionTex, vec2(flow.x * 0.28 - t * 0.62, flow.y * 0.85)).r * 0.62
                  + texture2D(uDistortionTex, vec2(flow.x * 0.62 - t * 0.96, flow.y * 1.7)).r * 0.38;
  return vec3(slope, foamNoise);
}
`;

/** 大波 + 中波 + 毛细波三层色散波叠加，全部沿弯曲河道流向 propagation */
const RIVER_WAVE_GLSL = /* glsl */ `
vec2 riverMultiWaves(vec2 flow, float t, float rapid) {
  // 大波：长波沿流向推进，波前由横向低频扰动弯曲
  float warpA = sin(flow.y * 0.68 + flow.x * 0.09 - t * 0.38) * 0.55
              + sin(flow.y * 1.85 - flow.x * 0.06 + t * 0.24) * 0.24;
  float phA = (flow.x + warpA) * 1.08 - t * 1.95;
  vec2 slope = vec2(cos(phA) * 0.036, sin(flow.y * 0.82 + phA * 0.42) * 0.011);
  // 中波：两组相对流向斜交的交叉波，形成自然菱形波面
  float phB1 = (flow.x * 0.86 + flow.y * 0.51) * 2.55 - t * 3.15;
  float phB2 = (flow.x * 0.91 - flow.y * 0.42) * 3.10 - t * 3.75;
  slope += vec2(cos(phB1) * 0.017 + cos(phB2) * 0.014,
                sin(phB1) * 0.011 - sin(phB2) * 0.009);
  // 小波 / 毛细波：高频色散，急流处更明显
  float phC = (flow.x + sin(flow.y * 3.1 - t * 0.65) * 0.14) * 5.7 - t * 5.4;
  slope += vec2(cos(phC) * 0.0065, sin(phC * 1.65 + flow.y * 4.0) * 0.005);
  return slope * (1.0 + rapid * 0.55);
}
`;

export const RIVER_WATER_VERTEX_SHADER = /* glsl */ `
attribute float waterDepth;
attribute vec2 aFlowUv;
attribute vec2 aFlowTangent;
attribute float aFallLip;
attribute float aFallWake;
attribute float aFallFoot;
attribute float aEndFade;
attribute float aShore;
uniform float uSurfaceLift;
varying float vShore;
varying float vWaterDepth;
varying float vEndFade;
varying vec2 vUv;
varying vec3 vWorldPos;
varying vec3 vViewPos;
varying vec2 vFlowUv;
varying vec2 vFlowTangent;
varying float vFallLip;
varying float vFallWake;
varying float vFallFoot;
void main() {
  vUv = uv;
  vWaterDepth = waterDepth;
  vFlowUv = aFlowUv;
  vFlowTangent = aFlowTangent;
  vFallLip = aFallLip;
  vFallWake = aFallWake;
  vFallFoot = aFallFoot;
  vEndFade = aEndFade;
  vShore = aShore;
  vec4 world = modelMatrix * vec4(position + vec3(0.0, uSurfaceLift, 0.0), 1.0);
  vWorldPos = world.xyz;
  vec4 viewPos = viewMatrix * world;
  vViewPos = viewPos.xyz;
  gl_Position = projectionMatrix * viewPos;
}
`;

export const RIVER_WATER_FRAGMENT_SHADER = /* glsl */ `
precision highp float;
uniform sampler2D uNormalTex;
uniform sampler2D uDistortionTex;
uniform sampler2D uRefractionTex;
uniform sampler2D uDepthTex;
uniform float uHasRefraction;
uniform vec2 uResolution;
uniform float uNear;
uniform float uFar;
uniform float uTime;
uniform float uFlowSpeed;
uniform float uSplashStrength;
uniform float uBankFadeWidth;
uniform float uRefractionStrength;
uniform float uAbsorption;
uniform float uAmbient;
uniform float uNightFactor;
uniform float uCloudCover;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uSkyTop;
uniform vec3 uSkyBottom;
uniform vec3 uGroundColor;
uniform vec3 uShallowColor;
uniform vec3 uDeepColor;
uniform vec4 uRiverImpacts[${MAX_IMPACTS}];
uniform int uRiverImpactCount;
uniform vec4 uRockWakes[${MAX_ROCK_WAKES}];
uniform int uRockWakeCount;
varying float vWaterDepth;
varying vec2 vUv;
varying vec3 vWorldPos;
varying vec3 vViewPos;
varying vec2 vFlowUv;
varying vec2 vFlowTangent;
varying float vFallLip;
varying float vFallWake;
varying float vFallFoot;
varying float vEndFade;
varying float vShore;
${NOISE}
${ATMOSPHERE}
${RIVER_TURBULENCE_GLSL}
${RIVER_WAVE_GLSL}
float riverLinearEyeZ(float depthSample) {
  float z = depthSample * 2.0 - 1.0;
  return (2.0 * uNear * uFar) / (uFar + uNear - z * (uFar - uNear));
}
void main() {
  // 与海洋 / 湖同源：真实天文太阳驱动夜空反射与月光方向
  vec3 solarDir = normalize(uSunDir);
  vec3 lightDir = oceanLightDir(solarDir);
  float t = uTime * uFlowSpeed;
  vec2 tangent = normalize(vFlowTangent + vec2(0.0001));
  vec2 perp = vec2(-tangent.y, tangent.x);
  // 局部流向坐标：所有波与噪声沿 +s 顺流推进，自动跟随弯曲河道
  vec2 flow = vFlowUv;
  vec3 turb = riverTurbulence(flow, t);
  float rapid = smoothstep(0.35, 1.0, vFallLip * 0.6 + vFallWake * 0.9 + vFallFoot * 0.75 + (1.0 - smoothstep(0.4, 1.6, vWaterDepth)) * 0.42);
  vec2 flowWave = riverMultiWaves(flow, t, rapid);
  float gain = 0.16 + rapid * 0.09 + vFallFoot * 0.14 + uSplashStrength * 0.03;
  vec2 flowSlope = vec2(turb.x * gain + flowWave.x, turb.y * gain + flowWave.y);
  vec2 worldSlope = tangent * flowSlope.x + perp * flowSlope.y;

  // 露出水面岩石的弓形壅水与 V 形 Kelvin 绕流尾迹
  vec2 wakeSlope = vec2(0.0);
  float wakeFoam = 0.0;
  for (int i = 0; i < ${MAX_ROCK_WAKES}; i++) {
    if (i >= uRockWakeCount) break;
    vec4 rock = uRockWakes[i];
    vec2 delta = vWorldPos.xz - rock.xy;
    vec2 local = vec2(dot(delta, tangent), dot(delta, perp));
    float radius = max(0.18, rock.z);
    float ds = local.x;
    float dn = local.y;
    if (ds < -radius * 2.2 || ds > radius * 9.0 || abs(dn) > radius * 4.2) continue;
    // 石前弓形壅水波
    float bow = exp(-pow((length(local) - radius * 1.4) / (radius * 0.45), 2.0))
              * smoothstep(radius * 0.5, -radius * 0.2, ds);
    // 石后扩散 V 形尾迹与回流波纹
    float spread = abs(dn) - (radius * 0.48 + max(0.0, ds) * 0.28);
    float vWave = exp(-pow(spread / (radius * 0.36 + 0.06), 2.0))
                * smoothstep(0.0, radius * 0.55, ds)
                * exp(-max(0.0, ds) / (radius * 2.6));
    float osc = sin((ds - abs(dn) * 1.55) * 8.2 - t * 4.4);
    float breakUp = smoothstep(0.32, 0.72, turb.z);
    vec2 dir = normalize(delta + vec2(0.0001));
    wakeSlope += (dir * bow * 0.065 + perp * sign(dn + 0.0001) * vWave * osc * 0.04) * rock.w;
    wakeFoam += (bow * 0.2 + vWave * max(0.0, osc) * 0.13 * breakUp) * rock.w;
  }

  // 跌坎落水击石脉冲涟漪
  vec2 impactSlope = vec2(0.0);
  for (int i = 0; i < ${MAX_IMPACTS}; i++) {
    if (i >= uRiverImpactCount) break;
    vec4 imp = uRiverImpacts[i];
    float age = uTime - imp.z;
    if (age < 0.0 || age > 2.4) continue;
    vec2 delta = vWorldPos.xz - imp.xy;
    float dist = length(delta);
    float front = age * 1.35;
    float ring = exp(-pow((dist - front) * 2.4, 2.0)) * exp(-age * 1.5);
    impactSlope += normalize(delta + vec2(0.0001)) * sin((dist - front) * 5.2) * ring * imp.w * 0.045;
  }
  vec3 surfaceNormal = normalize(vec3(worldSlope.x + wakeSlope.x + impactSlope.x, 1.0, worldSlope.y + wakeSlope.y + impactSlope.y));
  if (!gl_FrontFacing) surfaceNormal = -surfaceNormal;

  // 低对比顺流水脉：弱化旧版深蓝平行条纹，保留流动层次
  float streak = texture2D(uDistortionTex, vec2(flow.x * 0.11 - t * 0.68, flow.y * 0.48)).r;
  float streak2 = texture2D(uNormalTex, vec2(flow.x * 0.24 - t * 1.05, flow.y * 0.92 + 0.31)).r;
  float current = streak * 0.62 + streak2 * 0.38;

  vec3 eye = normalize(cameraPosition - vWorldPos);
  float facing = max(dot(surfaceNormal, eye), 0.0);
  vec2 screenUV = gl_FragCoord.xy / uResolution;
  vec3 sceneColor = vec3(0.0);
  float depthDelta = 1.0;
  if (uHasRefraction > 0.5) {
    float sceneEye = riverLinearEyeZ(texture2D(uDepthTex, screenUV).r);
    float fragmentEye = -vViewPos.z;
    depthDelta = max(sceneEye - fragmentEye, 0.0);
    float waterDepth = max(vWaterDepth, depthDelta * 0.35);
    vec2 refractOffset = surfaceNormal.xz * uRefractionStrength * 0.022;
    vec2 offsetUv = clamp(screenUV + refractOffset, 0.001, 0.999);
    float offsetDepth = riverLinearEyeZ(texture2D(uDepthTex, offsetUv).r);
    float keepOffset = step(fragmentEye - offsetDepth, 0.0);
    vec2 refractedUv = clamp(screenUV + refractOffset * keepOffset, 0.001, 0.999);
    sceneColor = texture2D(uRefractionTex, refractedUv).rgb;
    float shallow = clamp(exp(-waterDepth / 0.95), 0.0, 1.0);
    vec3 baseColor = mix(uDeepColor, uShallowColor, shallow);
    float attenuation = exp(-uAbsorption * min(waterDepth, 3.0));
    vec3 refracted = mix(baseColor * uAmbient * 0.78 + uGroundColor * 0.02, sceneColor, uRefractionStrength * (0.3 + attenuation * 0.36));
    refracted *= 0.94 + current * 0.12;

    // Schlick 菲涅耳 + 与天空穹顶同源的大气环境反射
    vec3 reflectedDir = reflect(-eye, surfaceNormal);
    vec3 Rsky = reflectedDir; Rsky.y = abs(Rsky.y);
    vec3 sky = atmosphere(Rsky, solarDir);
    float fresnel = 0.02 + 0.98 * pow(max(1.0 - facing, 0.0), 5.0);
    vec3 color = mix(refracted, sky, fresnel * 0.78);

    // 顺流拉长的闪烁阳光高光：沿流向拉伸的水脉掩码 × 低角度暖阳反射
    float glintNoise = texture2D(uDistortionTex, vec2(flow.x * 0.16 - t * 0.86, flow.y * 0.38)).r;
    float glintStreak = smoothstep(0.44, 0.82, glintNoise);
    float specAlign = max(dot(reflectedDir, lightDir), 0.0);
    float specular = pow(specAlign, 26.0) * (0.2 + glintStreak * 1.75)
                   + pow(specAlign, 120.0) * glintStreak * 1.05;
    vec3 warmSun = mix(uSunColor, vec3(1.0, 0.78, 0.46), 0.48 * (1.0 - uNightFactor));
    color += warmSun * specular * mix(1.15, 0.16, uNightFactor);

    // 岸边细窄断续泡沫线 + 急流白沫 + 绕流尾沫，夜间按月光收暗
    float fade = max(0.001, uBankFadeWidth);
    float shoreBand = smoothstep(fade * 0.226, fade * 0.516, vShore)
                    * (1.0 - smoothstep(fade * 0.71, fade * 1.48, vShore));
    float shoreBreak = smoothstep(0.4, 0.72, turb.z * 0.6 + streak * 0.4);
    float shoreFoam = shoreBand * shoreBreak * (0.42 + 0.38 * uSplashStrength);
    float whitewater = smoothstep(0.52, 0.82, turb.z * 0.58 + current * 0.42);
    float rapidFoam = whitewater * clamp(vFallWake * 0.95 + vFallLip * 0.55, 0.0, 1.0) * uSplashStrength * 0.85;
    // 落差坡脚翻滚白浪：跌水落点泡沫最密，被高频湍流打碎成碎浪而非整片白带
    float footFine = texture2D(uDistortionTex, vec2(flow.x * 0.85 - t * 1.7, flow.y * 1.9 + 0.17)).r;
    float footBreak = smoothstep(0.22, 0.72, turb.z * 0.28 + current * 0.24 + footFine * 0.48);
    float footWave = vFallFoot * (0.28 + footBreak * 0.86) * (0.72 + uSplashStrength * 0.28);
    float foam = clamp((shoreFoam + rapidFoam + footWave + wakeFoam * 0.55) * vEndFade, 0.0, 0.92);
    vec3 foamTint = mix(vec3(0.95, 0.97, 0.94), uSkyBottom * 1.4, uNightFactor);
    color = mix(color, foamTint, foam);

    // 浅水透明渐变：越靠岸越通透，直接露出河床卵石与泥沙
    float shoreShallow = 1.0 - smoothstep(0.04, 0.52, vWaterDepth);
    // 以平滑水线控制透明渐隐，粗地形三角锯齿被完全淡化，水面自然融入湿润岸坡
    float edgeFade = smoothstep(0.0, fade, vShore) * smoothstep(0.004, 0.1, vWaterDepth);
    float alpha = edgeFade * (mix(0.95, 0.74, shoreShallow) + foam * 0.34 + rapid * 0.05) * vEndFade;
    if (alpha < 0.01) discard;
    gl_FragColor = vec4(color, alpha);
  } else {
    vec3 Rsky = reflect(-eye, surfaceNormal); Rsky.y = abs(Rsky.y);
    vec3 sky = atmosphere(Rsky, solarDir);
    gl_FragColor = vec4(mix(uDeepColor, uShallowColor, 0.5) * 0.68 * uAmbient + sky * 0.25, 0.82);
  }
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

/** 自然河水写实水色（青灰绿 / 棕绿，避免卡通高饱和蓝） */
const RIVER_TINTS: Record<WaterQuality, { shallow: string; deep: string }> = {
  pure: { shallow: '#78a59c', deep: '#3c6660' },
  clear: { shallow: '#66938c', deep: '#315650' },
  deep: { shallow: '#56847e', deep: '#264844' },
  swampy: { shallow: '#607a66', deep: '#2a4036' },
};

/** 连续流动河面材质：多层流向波 + 菲涅耳天空反射 + 顺流拉长高光 + 绕流尾迹 */
export function createRiverWaterMaterial(
  river: PascalRiver,
  impactsUniform: THREE.IUniform<THREE.Vector4[]>,
  countUniform: THREE.IUniform<number>,
  rockWakes?: THREE.IUniform<THREE.Vector4[]>,
  wakeCount?: THREE.IUniform<number>,
): THREE.ShaderMaterial {
  const tint = RIVER_TINTS[river.quality];
  const tex = WATER_PRESET_TEXTURES['crystal-clear'];
  const cover = Math.min(0.9, Math.max(0.1, river.waterCover ?? 0.42));
  const uniforms: Record<string, THREE.IUniform> = {
    uNormalTex: { value: loadWaterTexture(tex.normal) },
    uDistortionTex: { value: loadWaterTexture(tex.distortion) },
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
    uCloudCover: poolSharedUniforms.uCloudCover,
    uTime: poolSharedUniforms.uTime,
    uFlowSpeed: { value: river.flowSpeed ?? 1 },
    uSplashStrength: { value: river.splashStrength },
    uBankFadeWidth: riverBankUniforms.uBankFadeWidth,
    uRefractionStrength: { value: Math.min(0.9, Math.max(0.74, 1.02 - cover * 0.38)) },
    uAbsorption: { value: 0.36 / (0.45 / cover) },
    uShallowColor: { value: new THREE.Color(tint.shallow) },
    uDeepColor: { value: new THREE.Color(tint.deep) },
    uSurfaceLift: { value: 0 },
    uRiverImpacts: impactsUniform,
    uRiverImpactCount: countUniform,
    uRockWakes: rockWakes ?? { value: Array.from({ length: MAX_ROCK_WAKES }, () => new THREE.Vector4(0, 0, 1, 0)) },
    uRockWakeCount: wakeCount ?? { value: 0 },
  };
  const mat = new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    side: THREE.DoubleSide,
    vertexShader: RIVER_WATER_VERTEX_SHADER,
    fragmentShader: RIVER_WATER_FRAGMENT_SHADER,
  });
  mat.name = `river-water-${river.id}`;
  mat.customProgramCacheKey = () => 'pascal-river-smoothshore-v7';
  return mat;
}

/** 河床 / 岸坡材质：无缝鹅卵石贴图 + 温和多向焦散，岸边自然过渡到青草 */
export function createRiverBedMaterial(river: PascalRiver): THREE.MeshStandardMaterial {
  const tex = WATER_PRESET_TEXTURES['crystal-clear'];
  const material = new THREE.MeshStandardMaterial({
    color: '#ffffff',
    vertexColors: true,
    roughness: 0.92,
    metalness: 0,
    flatShading: false,
    transparent: true,
    depthWrite: true,
  });
  material.name = `river-bed-${river.id}`;
  const uniforms = {
    uPebbleTex: { value: getLakePebbleTexture() },
    uGrassTex: { value: getLakeGrassTexture() },
    uCausticTex: { value: loadWaterTexture(tex.caustic) },
    uDistortionTex: { value: loadWaterTexture(tex.distortion) },
    uLinerTime: poolSharedUniforms.uTime,
    uCausticsStrength: { value: river.quality === 'swampy' ? 0.05 : 0.14 },
    uBankFadeWidth: riverBankUniforms.uBankFadeWidth,
    uCausticsScale: { value: 2.1 },
    uCausticsSpeed: { value: 0.95 },
  };
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec2 aBedUv;\nattribute float aWetness;\nattribute float aEndFade;\nattribute float aShore;\nvarying vec2 vBedUv;\nvarying float vWetness;\nvarying float vEndFade;\nvarying float vBedShore;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvBedUv = aBedUv;\nvWetness = aWetness;\nvEndFade = aEndFade;\nvBedShore = aShore;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nuniform sampler2D uPebbleTex;\nuniform sampler2D uGrassTex;\nuniform float uBankFadeWidth;\nvarying vec2 vBedUv;\nvarying float vWetness;\nvarying float vEndFade;\nvarying float vBedShore;\n${PASCAL_CAUSTICS_GLSL}`)
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
// 河床与水面共享平滑水线渐隐，避免浅水卵石在岸边形成锯齿土色牙边
// 河床卵石只在水面已完全不透明的深水区显现；浅岸由同源真实地形承接，
// 避免 1.56m 粗地形三角折棱与浅色卵石在水面渐隐带里露出一串亮斑 / 土色带
float bedFade = max(0.001, uBankFadeWidth);
float bedShoreFade = smoothstep(bedFade * 2.2, bedFade * 3.4, vBedShore);
float bedAlpha = vWetness * vEndFade * bedShoreFade;
if (bedAlpha < 0.03) discard;
vec3 pebbles = texture2D(uPebbleTex, vBedUv * 0.95).rgb;
vec3 grass = texture2D(uGrassTex, vBedUv * 0.42).rgb;
vec3 submergedPebbles = pebbles * vec3(0.62, 0.74, 0.66);
vec3 bed = mix(grass, submergedPebbles, vWetness);
// 水陆交界湿润深色过渡带：靠岸浅水两岸颜色压深、反光略强
float wetBand = smoothstep(0.0, 0.08, vWetness) * (1.0 - smoothstep(0.24, 0.68, vWetness));
bed = mix(bed, vec3(0.22, 0.2, 0.15) * (0.68 + 0.42 * pebbles.r), wetBand * 0.85);
float caustic = pascalCausticsAt(vBedUv * 0.8) * vWetness * bedShoreFade * 0.16;
diffuseColor.rgb = bed + vec3(0.72, 0.84, 0.82) * caustic;
diffuseColor.a *= bedAlpha;`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
float wetBandR = smoothstep(0.0, 0.08, vWetness) * (1.0 - smoothstep(0.24, 0.68, vWetness));
roughnessFactor = mix(roughnessFactor, 0.34, wetBandR * 0.8);`,
      );
  };
  material.customProgramCacheKey = () => 'pascal-river-bed-pebble-v7';
  return material;
}

/** 不对称冲积滩材质：泥沙 + 卵石 + 岸边湿润深色过渡带，接收暖阳软阴影 */
export function createRiverAlluvialMaterial(): THREE.MeshStandardMaterial {
  const material = new THREE.MeshStandardMaterial({
    color: '#ffffff',
    roughness: 0.92,
    metalness: 0,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  material.name = 'Pascal river alluvial bar';
  const uniforms = {
    uSandTex: { value: getPondSandTexture() },
    uPebbleTex: { value: getLakePebbleTexture() },
    uGrassTex: { value: getLakeGrassTexture() },
    uBankFadeWidth: riverBankUniforms.uBankFadeWidth,
    uWetBankWidth: riverBankUniforms.uWetBankWidth,
  };
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aDepth;\nattribute float aEdgeFade;\nattribute float aFlowS;\nattribute float aBar;\nattribute float aShore;\nvarying float vAlluvialDepth;\nvarying float vAlluvialFade;\nvarying float vAlluvialS;\nvarying float vBar;\nvarying float vShore;\nvarying vec2 vAlluvialUv;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvAlluvialDepth = aDepth;\nvAlluvialFade = aEdgeFade;\nvAlluvialS = aFlowS;\nvBar = aBar;\nvShore = aShore;\nvAlluvialUv = uv;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform sampler2D uSandTex;\nuniform sampler2D uPebbleTex;\nuniform sampler2D uGrassTex;\nuniform float uBankFadeWidth;\nuniform float uWetBankWidth;\nvarying float vAlluvialDepth;\nvarying float vAlluvialFade;\nvarying float vAlluvialS;\nvarying float vBar;\nvarying float vShore;\nvarying vec2 vAlluvialUv;')
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
// 以平滑水线为基准的连续湿润过渡带：水下渐显、水线最实、向草地柔和隐没
float span = uWetBankWidth + vBar * 0.5;
float innerFade = 1.0 - smoothstep(0.0, max(0.001, uBankFadeWidth), vShore);
float outerFade = smoothstep(-span, -0.2, vShore);
float alpha = vAlluvialFade * innerFade * outerFade * 0.36;
if (alpha < 0.02) discard;
float tLand = 1.0 - smoothstep(-span, 0.02, vShore);
vec3 pebble = texture2D(uPebbleTex, vAlluvialUv * 1.25).rgb;
vec3 grass = texture2D(uGrassTex, vAlluvialUv * 0.85).rgb;
vec3 dampGrass = grass * vec3(0.6, 0.66, 0.54);
vec3 wetSoil = vec3(0.09, 0.12, 0.08) * (0.7 + 0.4 * pebble.r);
vec3 bed = mix(wetSoil, dampGrass, smoothstep(0.0, 0.55, tLand));
diffuseColor.rgb = bed;
diffuseColor.a *= alpha;`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
float tLandR = 1.0 - smoothstep(-(uWetBankWidth + vBar * 0.5), 0.02, vShore);
float wetR = 1.0 - smoothstep(0.0, 0.45, tLandR);
roughnessFactor = mix(roughnessFactor, 0.62, wetR * 0.65);`,
      );
  };
  material.customProgramCacheKey = () => 'pascal-river-alluvial-v5';
  return material;
}

/** 跌坎多股水舌材质：各向同性湍流 + 股内羽化 + 底部翻滚白沫，无平行竖纹 */
export function createRiverFallMaterial(river: PascalRiver): THREE.ShaderMaterial {
  const tex = WATER_PRESET_TEXTURES['crystal-clear'];
  const tint = RIVER_TINTS[river.quality];
  const uniforms: Record<string, THREE.IUniform> = {
    uNormalTex: { value: loadWaterTexture(tex.normal) },
    uDistortionTex: { value: loadWaterTexture(tex.distortion) },
    uTime: poolSharedUniforms.uTime,
    uFlowSpeed: { value: river.flowSpeed ?? 1 },
    uSunDir: poolSharedUniforms.uSunDir,
    uSunColor: poolSharedUniforms.uSunColor,
    uSkyTop: poolSharedUniforms.uSkyTop,
    uSkyBottom: poolSharedUniforms.uSkyBottom,
    uNightFactor: poolSharedUniforms.uNightFactor,
    uSplashStrength: { value: river.splashStrength },
    uWaterTint: {
      value: new THREE.Color(tint.shallow).lerp(new THREE.Color(tint.deep), 0.26),
    },
  };
  const mat = new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
attribute float aFlowT;
attribute float aAcross;
attribute float aStreamIntensity;
varying float vFlow;
varying float vAcross;
varying float vIntensity;
varying vec3 vWorldPos;
void main() {
  vFlow = aFlowT;
  vAcross = aAcross;
  vIntensity = aStreamIntensity;
  vec4 world = modelMatrix * vec4(position, 1.0);
  vWorldPos = world.xyz;
  gl_Position = projectionMatrix * viewMatrix * world;
}
`,
    fragmentShader: /* glsl */ `
precision highp float;
uniform sampler2D uNormalTex;
uniform sampler2D uDistortionTex;
uniform float uTime;
uniform float uFlowSpeed;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uSkyTop;
uniform vec3 uSkyBottom;
uniform float uNightFactor;
uniform float uSplashStrength;
uniform vec3 uWaterTint;
varying float vFlow;
varying float vAcross;
varying float vIntensity;
varying vec3 vWorldPos;
vec2 rot2(vec2 v, float a) {
  float c = cos(a);
  float s = sin(a);
  return vec2(c * v.x - s * v.y, s * v.x + c * v.y);
}
void main() {
  float t = uTime * uFlowSpeed;
  // 横密纵疏的噪声采样形成不规则纵向水脉，随水流向下滚动
  vec2 qA = vec2(vAcross * 11.0, vFlow * 0.38 - t * 1.05);
  vec2 qB = vec2(vAcross * 22.0 + 0.37, vFlow * 0.72 - t * 1.45);
  float streakA = texture2D(uDistortionTex, qA).r;
  float streakB = texture2D(uNormalTex, qB).r;
  vec2 swirl = rot2(vWorldPos.xz * 0.42, 0.7) + vec2(t * 0.08, -t * 0.55);
  float turbulence = texture2D(uDistortionTex, swirl).r;
  float streak = (streakA * 0.62 + streakB * 0.38) * 0.78 + turbulence * 0.22;
  float sideFade = smoothstep(0.0, 0.09, vAcross) * smoothstep(1.0, 0.91, vAcross);
  // 两端与连续水面柔和融合，不再存在从透明淡入造成的流水断层
  float endFade = smoothstep(0.0, 0.16, vFlow) * smoothstep(1.0, 0.82, vFlow);
  float bottomFoam = smoothstep(0.22, 0.85, vFlow) * (0.3 + streak * 0.56) * (0.55 + uSplashStrength * 0.45);
  float veinFoam = smoothstep(0.4, 0.75, streak) * 0.42;
  float foam = clamp((bottomFoam + veinFoam) * vIntensity, 0.0, 0.78);
  vec3 water = mix(uWaterTint * 0.82, vec3(0.62, 0.84, 0.92), 0.22 + streak * 0.28) * mix(1.0, 0.22, uNightFactor);
  vec3 foamTint = mix(vec3(0.96, 0.99, 1.0), uSkyBottom * 1.5, uNightFactor);
  vec3 color = mix(water, foamTint, foam);
  float sun = pow(max(dot(normalize(vec3((streak - 0.5) * 0.5, 0.7, 1.0)), uSunDir), 0.0), 64.0);
  color += uSunColor * sun * 0.25 * mix(1.0, 0.6, uNightFactor);
  color = mix(color, mix(uSkyBottom, uSkyTop, 0.25), 0.06);
  float alpha = clamp(sideFade * endFade * (0.7 + foam * 0.28), 0.0, 0.95);
  gl_FragColor = vec4(color, alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`,
  });
  mat.name = `river-fall-${river.id}`;
  return mat;
}

const FOAM_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const FOAM_FRAG = /* glsl */ `
precision highp float;
uniform sampler2D uDistortionTex;
uniform float uTime;
uniform float uStrength;
uniform float uNightFactor;
varying vec2 vUv;
void main() {
  vec2 p = vUv * 2.0 - 1.0;
  // 顺流略微拉长，边缘由噪声打碎，不再是一个标准圆盘
  p.x *= 0.82;
  float r = length(p);
  if (r > 1.05) discard;
  float angle = atan(p.y, p.x);
  float noise = texture2D(uDistortionTex, vec2(angle * 0.21 + uTime * 0.14, r * 1.6 - uTime * 0.72)).r;
  float edge = 0.72 + noise * 0.32;
  float mask = 1.0 - smoothstep(edge * 0.55, edge, r);
  float foam = clamp(mask * (0.35 + noise * 0.5) * uStrength, 0.0, 1.0);
  vec3 tint = mix(vec3(0.95, 0.99, 1.0), vec3(0.28, 0.38, 0.58), uNightFactor);
  gl_FragColor = vec4(tint, foam);
}
`;

const SPLASH_VERT = /* glsl */ `
attribute float aLife;
varying float vLife;
void main() {
  vLife = aLife;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = clamp((1.0 - aLife * 0.75) * 95.0 / max(1.0, -mv.z), 1.0, 4.0);
  gl_Position = projectionMatrix * mv;
}
`;

const SPLASH_FRAG = /* glsl */ `
precision highp float;
uniform float uNightFactor;
varying float vLife;
void main() {
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  float r = length(p);
  if (r > 1.0) discard;
  float alpha = (1.0 - smoothstep(0.3, 1.0, r)) * (1.0 - smoothstep(0.28, 0.62, vLife));
  vec3 tint = mix(vec3(0.95, 0.99, 1.0), vec3(0.28, 0.38, 0.58), uNightFactor);
  gl_FragColor = vec4(tint, alpha * 0.7);
}
`;

/** 构建击石泡沫与细密飞溅粒子，并把击石点注入水面涟漪 uniform */
export function buildRiverSplashGroup(
  river: PascalRiver,
  rocks: readonly RiverRockPlacement[],
  impactsUniform: THREE.IUniform<THREE.Vector4[]>,
  countUniform: THREE.IUniform<number>,
  profile?: { fallPositions: readonly number[]; fallWidth: number },
  path?: { stations: readonly { s: number; x: number; z: number }[] },
): { group: THREE.Group; impacts: ImpactPoint[] } {
  const group = new THREE.Group();
  group.name = 'river-splash';
  const impacts: ImpactPoint[] = [];
  const foamMaterials: THREE.ShaderMaterial[] = [];
  // 仅在跌坎 / 急流段附近且贴近水面的岩石产生击水泡沫，岸上石头不起水花
  const candidates = profile && path
    ? rocks.filter((rock) => {
      let best = Infinity;
      let bestS = 0;
      for (const st of path.stations) {
        const d = (rock.position.x - st.x) ** 2 + (rock.position.z - st.z) ** 2;
        if (d < best) {
          best = d;
          bestS = st.s;
        }
      }
      return profile.fallPositions.some((fp) => Math.abs(fp - bestS) < profile.fallWidth * 2.2) && best < 36;
    })
    : rocks;
  const stride = Math.max(1, Math.floor(candidates.length / MAX_IMPACTS));
  for (let i = 0; i < candidates.length && impacts.length < MAX_IMPACTS; i += stride) {
    const rock = candidates[i]!;
    impacts.push({
      x: rock.position.x,
      z: rock.position.z,
      y: rock.position.y + rock.scale.y * 0.35,
      strength: Math.max(0.1, river.splashStrength),
    });
  }

  if (impacts.length === 0 || river.splashStrength <= 0.01) {
    activeSystems.add({
      riverId: river.id, impacts, impactsUniform, countUniform,
      points: null, positions: null, velocities: null, life: null, foamMaterials, nextPulse: 0,
    });
    return { group, impacts };
  }

  const disc = new THREE.CircleGeometry(Math.max(0.32, river.width * 0.1), 20);
  disc.rotateX(-Math.PI / 2);
  for (const impact of impacts) {
    const foamMat = new THREE.ShaderMaterial({
      uniforms: {
        uDistortionTex: { value: loadWaterTexture(WATER_PRESET_TEXTURES['crystal-clear'].distortion) },
        uTime: poolSharedUniforms.uTime,
        uStrength: { value: river.splashStrength * 0.55 },
        uNightFactor: poolSharedUniforms.uNightFactor,
      },
      vertexShader: FOAM_VERT,
      fragmentShader: FOAM_FRAG,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    foamMat.name = 'river-impact-foam';
    foamMaterials.push(foamMat);
    const mesh = new THREE.Mesh(disc.clone(), foamMat);
    mesh.name = 'river-foam-disc';
    mesh.position.set(impact.x, impact.y + 0.03, impact.z);
    mesh.renderOrder = 3;
    mesh.raycast = () => undefined;
    group.add(mesh);
  }
  disc.dispose();

  const count = impacts.length * PARTICLES_PER_IMPACT;
  const positions = new Float32Array(count * 3);
  const velocities = new Float32Array(count * 3);
  const life = new Float32Array(count);
  for (let i = 0; i < count; i += 1) life[i] = (i * 0.031) % 0.52;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('aLife', new THREE.BufferAttribute(life, 1));
  const mat = new THREE.ShaderMaterial({
    uniforms: { uNightFactor: poolSharedUniforms.uNightFactor },
    vertexShader: SPLASH_VERT,
    fragmentShader: SPLASH_FRAG,
    transparent: true,
    depthWrite: false,
  });
  mat.name = 'river-splash-particles';
  const points = new THREE.Points(geo, mat);
  points.name = 'river-splash-particles';
  points.renderOrder = 4;
  points.raycast = () => undefined;
  points.frustumCulled = false;
  group.add(points);

  activeSystems.add({
    riverId: river.id, impacts, impactsUniform, countUniform,
    points, positions, velocities, life, foamMaterials, nextPulse: 0,
  });
  return { group, impacts };
}
