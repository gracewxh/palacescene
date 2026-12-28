/**
 * Pascal `@pascal-app/plugin-pool/src/shader/water-effect.ts` 完整 WebGL 移植。
 * 包括 GPU 高度场 ping-pong 求解（RGBA = height, velocity, gradientX, gradientZ）、
 * 雨滴 / 微风扰动、双层滚动法线、屏幕空间折射、Fresnel 屏幕反射、镜面高光、
 * 岸线带与接触遮蔽；池衬焦散函数 causticsAt 也在本模块提供 GLSL 源码。
 */
import * as THREE from 'three';
import {
  WATER_MOTION_RATES,
  WATER_PRESET_TEXTURES,
  loadWaterTexture,
  resolveWaterSettings,
  type WaterPresetSettings,
} from './poolPresets';
import type { WaterPreset } from './types';

const MAX_QUEUED_DROPS = 16;
const WATER_SIMULATION_HZ = 30;
const CALM_MOTION_INTENSITY = 0.45;
const CALM_SETTLE_DAMPING = 0.92;
const CALM_BREEZE = 0.08;

const FULLSCREEN_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

function makeTarget(resolution: number): THREE.WebGLRenderTarget {
  const target = new THREE.WebGLRenderTarget(resolution, resolution, {
    depthBuffer: false,
    stencilBuffer: false,
    type: THREE.HalfFloatType,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    wrapS: THREE.ClampToEdgeWrapping,
    wrapT: THREE.ClampToEdgeWrapping,
    generateMipmaps: false,
  });
  return target;
}

/** Pascal causticsAt(poolUv) 的 GLSL 片段，供泳池池底 / 池壁衬里复用 */
export const PASCAL_CAUSTICS_GLSL = /* glsl */ `
uniform sampler2D uCausticTex;
uniform sampler2D uDistortionTex;
uniform float uLinerTime;
uniform float uCausticsStrength;
uniform float uCausticsScale;
uniform float uCausticsSpeed;
float pascalCausticsAt(vec2 coordinate) {
  vec2 base = coordinate * uCausticsScale;
  float motion = uLinerTime * uCausticsSpeed * ${WATER_MOTION_RATES.caustics};
  float noise = (texture2D(uDistortionTex, base + vec2(-motion, motion * ${WATER_MOTION_RATES.causticsPrimaryY})).r * 2.0 - 1.0) * 0.035;
  vec2 uvA = base + vec2(motion, motion * ${WATER_MOTION_RATES.causticsPrimaryY}) + vec2(noise);
  vec2 uvB = base + vec2(motion * ${WATER_MOTION_RATES.causticsSecondaryX}, motion * ${WATER_MOTION_RATES.causticsSecondaryY}) - vec2(noise);
  float dual = min(texture2D(uCausticTex, uvA).r, texture2D(uCausticTex, uvB).r);
  return dual * uCausticsStrength;
}
`;

export interface PoolWaterSharedUniforms {
  uTime: { value: number };
  uMotionTime: { value: number };
  uStormIntensity: { value: number };
  uMotionIntensity: { value: number };
  uPoolState: { value: THREE.Texture | null };
  uPoolSize: { value: THREE.Vector2 };
  uHasRefraction: { value: number };
  uResolution: { value: THREE.Vector2 };
  uRefractionTex: { value: THREE.Texture | null };
  uDepthTex: { value: THREE.DepthTexture | null };
  uNear: { value: number };
  uFar: { value: number };
  uSunDir: { value: THREE.Vector3 };
  uSunColor: { value: THREE.Color };
  uSkyTop: { value: THREE.Color };
  uSkyBottom: { value: THREE.Color };
  uGroundColor: { value: THREE.Color };
  uAmbient: { value: number };
}

export const poolSharedUniforms: PoolWaterSharedUniforms = {
  uTime: { value: 0 },
  uMotionTime: { value: 0 },
  uStormIntensity: { value: 0 },
  uMotionIntensity: { value: 1 },
  uPoolState: { value: null },
  uPoolSize: { value: new THREE.Vector2(12, 6) },
  uHasRefraction: { value: 0 },
  uResolution: { value: new THREE.Vector2(1, 1) },
  uRefractionTex: { value: null },
  uDepthTex: { value: null },
  uNear: { value: 0.1 },
  uFar: { value: 8000 },
  uSunDir: { value: new THREE.Vector3(0.5, 0.8, 0.3).normalize() },
  uSunColor: { value: new THREE.Color('#fff8e7') },
  uSkyTop: { value: new THREE.Color('#1260a6') },
  uSkyBottom: { value: new THREE.Color('#d8eef9') },
  uGroundColor: { value: new THREE.Color('#4a5a52') },
  uAmbient: { value: 1 },
};

export function tickPoolWater(dt: number): void {
  poolSharedUniforms.uTime.value += dt;
}

/** GPU 波动方程 ping-pong 模拟（对齐 Pascal PoolWaterEffect.update） */
export class PoolWaveSimulation {
  readonly resolution: number;
  private read: THREE.WebGLRenderTarget;
  private write: THREE.WebGLRenderTarget;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly quad: THREE.Mesh;
  private readonly updateMaterial: THREE.ShaderMaterial;
  private readonly dropMaterial: THREE.ShaderMaterial;
  private readonly clearMaterial: THREE.ShaderMaterial;
  private readonly copyMaterial: THREE.ShaderMaterial;
  private readonly texel: THREE.Vector2;
  private readonly dropData = Array.from({ length: MAX_QUEUED_DROPS }, () => new THREE.Vector4());
  private readonly dropCount = { value: 0 };
  private readonly poolSize = new THREE.Vector2(12, 6);
  private readonly damping = { value: 0.9976 };
  private readonly settleDamping = { value: 1 };
  private readonly simulationDetail = { value: 1.6 };
  private readonly drops: Array<[number, number, number, number]> = [];
  private settings: WaterPresetSettings;
  private boundary: Array<[number, number]> = [];
  private holes: Array<Array<[number, number]>> = [];
  private origin: [number, number] = [0, 0];
  private mode: 'base' | 'calm' | 'storm' = 'base';
  private initialized = false;
  private accumulator = 0;
  private rainAccumulator = 0;
  private breezeAccumulator = 0;
  private _stormIntensity = 0;
  private _motionIntensity = 1;
  private _motionTime = 0;

  constructor(settings: WaterPresetSettings, resolution = 256) {
    this.settings = settings;
    this.resolution = resolution;
    this.read = makeTarget(resolution);
    this.write = makeTarget(resolution);
    this.texel = new THREE.Vector2(1 / resolution, 1 / resolution);
    this.damping.value = this.computeDamping();
    this.simulationDetail.value = settings.surfaceDetail;

    const common = /* glsl */ `
uniform sampler2D uState;
uniform vec2 uTexel;
varying vec2 vUv;
vec4 sampleState(vec2 uv) { return texture2D(uState, clamp(uv, 0.0, 1.0)); }
`;
    this.updateMaterial = new THREE.ShaderMaterial({
      uniforms: {
        uState: { value: this.read.texture },
        uTexel: { value: this.texel },
        uDamping: this.damping,
        uSettleDamping: this.settleDamping,
        uSimulationDetail: this.simulationDetail,
      },
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: `${common}
uniform float uDamping;
uniform float uSettleDamping;
uniform float uSimulationDetail;
void main() {
  vec4 current = sampleState(vUv);
  vec4 left = sampleState(vUv - vec2(uTexel.x, 0.0));
  vec4 right = sampleState(vUv + vec2(uTexel.x, 0.0));
  vec4 down = sampleState(vUv - vec2(0.0, uTexel.y));
  vec4 up = sampleState(vUv + vec2(0.0, uTexel.y));
  float average = (left.r + right.r + down.r + up.r) * 0.25;
  float velocity = (current.g + (average - current.r) * 2.0) * uDamping * uSettleDamping;
  float height = clamp((current.r + velocity) * uSettleDamping, -0.35, 0.35);
  float gradientX = (right.r - left.r) * uSimulationDetail;
  float gradientZ = (up.r - down.r) * uSimulationDetail;
  gl_FragColor = vec4(height, velocity, gradientX, gradientZ);
}`,
      depthTest: false,
      depthWrite: false,
    });

    this.dropMaterial = new THREE.ShaderMaterial({
      uniforms: {
        uState: { value: this.read.texture },
        uPoolSize: { value: this.poolSize },
        uDrops: { value: this.dropData },
        uDropCount: this.dropCount,
      },
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: `${common}
uniform vec2 uPoolSize;
uniform vec4 uDrops[${MAX_QUEUED_DROPS}];
uniform int uDropCount;
void main() {
  vec4 current = sampleState(vUv);
  float total = 0.0;
  for (int i = 0; i < ${MAX_QUEUED_DROPS}; i++) {
    if (i >= uDropCount) break;
    vec4 drop = uDrops[i];
    float distance = length((vUv - drop.xy) * uPoolSize) / max(uPoolSize.y, 0.001);
    float influence = smoothstep(drop.z, 0.0, distance);
    float shaped = 0.5 - cos(influence * 3.14159265359) * 0.5;
    total += shaped * drop.w;
  }
  gl_FragColor = vec4(current.r + total, current.g, current.b, current.a);
}`,
      depthTest: false,
      depthWrite: false,
    });

    this.clearMaterial = new THREE.ShaderMaterial({
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: 'void main() { gl_FragColor = vec4(0.0); }',
      depthTest: false,
      depthWrite: false,
    });
    this.copyMaterial = new THREE.ShaderMaterial({
      uniforms: { uState: { value: this.read.texture } },
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: `${common}void main() { gl_FragColor = sampleState(vUv); }`,
      depthTest: false,
      depthWrite: false,
    });
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.clearMaterial);
    this.quad.frustumCulled = false;
    this.scene.add(this.quad);
  }

  get stateTexture(): THREE.Texture {
    return this.read.texture;
  }

  get poolSizeValue(): THREE.Vector2 {
    return this.poolSize;
  }

  get time(): number {
    return poolSharedUniforms.uTime.value;
  }
  get motionTime(): number {
    return this._motionTime;
  }
  get stormIntensity(): number {
    return this._stormIntensity;
  }
  get motionIntensity(): number {
    return this._motionIntensity;
  }

  setSettings(settings: WaterPresetSettings, mode: 'base' | 'calm' | 'storm' = 'base'): void {
    this.settings = settings;
    this.damping.value = this.computeDamping();
    this.simulationDetail.value = settings.surfaceDetail;
    this.mode = mode;
    this.settleDamping.value = mode === 'calm' ? CALM_SETTLE_DAMPING : 1;
    if (mode === 'calm') this.drops.length = 0;
  }

  setBoundary(points: Array<[number, number]>, holes: Array<Array<[number, number]>> = []): void {
    this.boundary = points;
    this.holes = holes;
    if (points.length === 0) {
      this.origin = [0, 0];
      this.poolSize.set(12, 6);
      poolSharedUniforms.uPoolSize.value.copy(this.poolSize);
      return;
    }
    this.origin = [Math.min(...points.map((p) => p[0])), Math.min(...points.map((p) => p[1]))];
    this.poolSize.set(
      Math.max(0.001, Math.max(...points.map((p) => p[0])) - this.origin[0]),
      Math.max(0.001, Math.max(...points.map((p) => p[1])) - this.origin[1]),
    );
    poolSharedUniforms.uPoolSize.value.copy(this.poolSize);
  }

  addDrop(u: number, v: number, radius?: number, strength = 0.055): void {
    if (this.drops.length >= MAX_QUEUED_DROPS || !this.contains(u, v)) return;
    const normalizedRadius = (radius ?? this.settings.rippleSize / 1000) * 1.5;
    this.drops.push([
      Math.max(0, Math.min(1, u)),
      Math.max(0, Math.min(1, v)),
      Math.max(0.004, normalizedRadius),
      strength,
    ]);
  }

  addDropAt(x: number, z: number, radius?: number, strength = 0.055): void {
    this.addDrop((x - this.origin[0]) / this.poolSize.x, (z - this.origin[1]) / this.poolSize.y, radius, strength);
  }

  private contains(u: number, v: number): boolean {
    if (!this.boundary.length) return true;
    const x = this.origin[0] + u * this.poolSize.x;
    const y = this.origin[1] + v * this.poolSize.y;
    const inside = (polygon: Array<[number, number]>) => {
      let result = false;
      for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
        const a = polygon[i]!;
        const b = polygon[j]!;
        if ((a[1] > y) !== (b[1] > y) && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]) result = !result;
      }
      return result;
    };
    return inside(this.boundary) && !this.holes.some(inside);
  }

  private computeDamping(): number {
    return 0.9993 - this.settings.viscosity * 0.006;
  }

  private pass(renderer: THREE.WebGLRenderer, material: THREE.ShaderMaterial): void {
    this.quad.material = material;
    renderer.setRenderTarget(this.write);
    renderer.render(this.scene, this.camera);
    [this.read, this.write] = [this.write, this.read];
    this.updateMaterial.uniforms['uState']!.value = this.read.texture;
    this.dropMaterial.uniforms['uState']!.value = this.read.texture;
    this.copyMaterial.uniforms['uState']!.value = this.read.texture;
  }

  update(renderer: THREE.WebGLRenderer, delta: number): void {
    delta = Math.max(0, Math.min(Number.isFinite(delta) ? delta : 0, 0.05));
    const previousTarget = renderer.getRenderTarget();
    const previousAutoClear = renderer.autoClear;
    renderer.autoClear = true;
    try {
      const blend = 1 - Math.exp(-delta * 2);
      this._stormIntensity += ((this.mode === 'storm' ? 1 : 0) - this._stormIntensity) * blend;
      const targetMotion = this.mode === 'calm'
        ? CALM_MOTION_INTENSITY
        : this.mode === 'storm' ? 1.6 : 1;
      this._motionIntensity += (targetMotion - this._motionIntensity) * blend;
      this._motionTime += delta * this.settings.normalSpeed * this._motionIntensity;
      this.settleDamping.value = Math.min(1, this.settleDamping.value + Math.min(delta, 0.05) * 0.1);
      if (!this.initialized) {
        this.pass(renderer, this.clearMaterial);
        this.pass(renderer, this.clearMaterial);
        this.initialized = true;
      }
      this.rainAccumulator += delta * (this.mode === 'calm' ? 0 : this.mode === 'storm' ? this._stormIntensity * 0.75 : this.settings.rain) * 48;
      while (this.rainAccumulator >= 1) {
        this.rainAccumulator -= 1;
        this.addDrop(Math.random(), Math.random(), 0.01 + Math.random() * 0.012, 0.025 + Math.random() * 0.04);
      }
      const breeze = this.mode === 'calm' ? CALM_BREEZE : this.mode === 'base' ? this.settings.breeze : 0;
      this.breezeAccumulator += delta * breeze * 18;
      while (this.breezeAccumulator >= 1) {
        this.breezeAccumulator -= 1;
        this.addDrop(Math.random(), Math.random(), 0.05 + Math.random() * 0.08, (Math.random() - 0.5) * 0.012);
      }
      if (this.drops.length) {
        this.dropCount.value = this.drops.length;
        for (let index = 0; index < this.drops.length; index += 1) {
          this.dropData[index]!.set(...this.drops[index]!);
        }
        this.drops.length = 0;
        this.pass(renderer, this.dropMaterial);
      }
      this.accumulator += Math.min(delta, 0.05);
      const stepDuration = 1 / WATER_SIMULATION_HZ;
      let steps = 0;
      while (this.accumulator >= stepDuration && steps < 1) {
        this.pass(renderer, this.updateMaterial);
        this.pass(renderer, this.updateMaterial);
        this.accumulator -= stepDuration;
        steps += 1;
      }
      poolSharedUniforms.uPoolState.value = this.stateTexture;
      poolSharedUniforms.uPoolSize.value.copy(this.poolSize);
      poolSharedUniforms.uMotionTime.value = this._motionTime;
      poolSharedUniforms.uStormIntensity.value = this._stormIntensity;
      poolSharedUniforms.uMotionIntensity.value = this._motionIntensity;
    } finally {
      renderer.setRenderTarget(previousTarget);
      renderer.autoClear = previousAutoClear;
    }
  }

  dispose(): void {
    this.read.dispose();
    this.write.dispose();
    this.updateMaterial.dispose();
    this.dropMaterial.dispose();
    this.clearMaterial.dispose();
    this.copyMaterial.dispose();
    this.quad.geometry.dispose();
  }
}

/** 单一全局高度场求解器：与 Pascal 一样每帧只跑一次 GPU 模拟，所有泳池共享 */
poolSharedUniforms.uPoolState.value = null; // 首次 update 后由模拟结果填充
export const poolWaveSimulation = new PoolWaveSimulation(
  resolveWaterSettings('crystal-clear'),
  256,
);

/**
 * Pascal 泳池水面共享着色器：泳池与池塘字面使用同一段顶点/片元着色器，
 * 通过 uUseVertexDepth / uAbsorbBaseColor 等 uniform 适配池塘水深属性与四档水质。
 */
export const POOL_WATER_VERTEX_SHADER = /* glsl */ `
attribute float waterDepth;
uniform float uSurfaceLift;
varying float vWaterDepth;
varying vec2 vUv;
varying vec3 vWorldPos;
varying vec3 vViewPos;
void main() {
  vUv = uv;
  vWaterDepth = waterDepth;
  vec4 world = modelMatrix * vec4(position + vec3(0.0, uSurfaceLift, 0.0), 1.0);
  vWorldPos = world.xyz;
  vec4 viewPos = viewMatrix * world;
  vViewPos = viewPos.xyz;
  gl_Position = projectionMatrix * viewPos;
}
`;

export const POOL_WATER_FRAGMENT_SHADER = /* glsl */ `
precision highp float;
uniform sampler2D uState;
uniform sampler2D uNormalTex;
uniform sampler2D uShorelineTex;
uniform sampler2D uDistortionTex;
uniform sampler2D uCausticTex;
uniform sampler2D uRefractionTex;
uniform sampler2D uDepthTex;
uniform float uHasRefraction;
uniform vec2 uResolution;
uniform float uNear;
uniform float uFar;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uSkyTop;
uniform vec3 uSkyBottom;
uniform vec3 uGroundColor;
uniform float uAmbient;
uniform float uTime;
uniform float uMotionTime;
uniform float uStormIntensity;
uniform float uMotionIntensity;
uniform vec2 uPoolSize;
uniform float uSurfaceDetail;
uniform float uUseVertexDepth;
uniform vec3 uAbsorbBaseColor;
uniform vec3 uShallowColor;
uniform vec3 uDeepColor;
uniform float uNormalScale;
uniform float uNormalStrength;
uniform float uReflectionStrength;
uniform float uReflectionFresnel;
uniform float uReflectionDistortion;
uniform float uRefractionStrength;
uniform float uCausticsStrength;
uniform float uCausticsScale;
uniform float uCausticsSpeed;
uniform float uIntersectionStrength;
uniform vec3 uIntersectionColor;
uniform float uIntersectionWidth;
uniform float uShorelineStrength;
uniform float uShorelineWidth;
uniform float uShorelineSpeed;
uniform float uSpecularStrength;
uniform float uSpecularSize;
uniform float uSpecularHardness;
uniform float uAbsorption;
varying float vWaterDepth;
varying vec2 vUv;
varying vec3 vWorldPos;
varying vec3 vViewPos;

float linearEyeZ(float depthSample) {
  float z = depthSample * 2.0 - 1.0;
  return (2.0 * uNear * uFar) / (uFar + uNear - z * (uFar - uNear));
}
vec2 worldWaterUv() {
  return vWorldPos.xz * vec2(0.1, -0.1);
}
vec3 normalSample() {
  vec2 base = worldWaterUv();
  float panA = uMotionTime * ${WATER_MOTION_RATES.normalPrimary};
  float panB = uMotionTime * ${WATER_MOTION_RATES.normalSecondary};
  vec2 uvA = base * (uNormalScale * 0.5) + vec2(panA);
  vec2 uvB = base * uNormalScale + vec2(panB);
  return (mix(texture2D(uNormalTex, uvA).rgb, texture2D(uNormalTex, uvB).rgb, 0.5) * 2.0 - 1.0);
}
void main() {
  vec4 state = texture2D(uState, vUv);
  vec2 local = vUv * uPoolSize;
  float phase = local.x * 2.1 + local.y * 1.3 - uTime * 3.4;
  float phase2 = local.x * -1.2 + local.y * 2.8 - uTime * 4.1;
  vec3 mapped = normalSample();
  vec3 surfaceNormal = normalize(vec3(
    mapped.x * uNormalStrength * uMotionIntensity - state.b * uSurfaceDetail + cos(phase) * uStormIntensity * 0.18,
    1.0,
    mapped.y * uNormalStrength * uMotionIntensity - state.a * uSurfaceDetail + cos(phase2) * uStormIntensity * 0.15
  ));
  vec3 eye = normalize(cameraPosition - vWorldPos);
  float facing = max(dot(surfaceNormal, eye), 0.0);
  vec2 screenUV = gl_FragCoord.xy / uResolution;
  vec3 sceneColor = vec3(0.0);
  float depthDelta = 1.0;
  float shoreFade = 1.0;
  if (uHasRefraction > 0.5) {
    float sceneEye = linearEyeZ(texture2D(uDepthTex, screenUV).r);
    float fragmentEye = -vViewPos.z;
    depthDelta = max(sceneEye - fragmentEye, 0.0);
    // 泳池完全使用屏幕深度差；池塘叠加真实顶点水深，让浅滩与深水吸收贴合盆地地形
    float waterDepth = mix(depthDelta, max(vWaterDepth, depthDelta * 0.2), uUseVertexDepth);
    float shallowMask = clamp(exp(-waterDepth / 0.3), 0.0, 1.0);
    shoreFade = smoothstep(0.005, 0.18, depthDelta) * 0.78 + 0.22;
    vec2 refractionOffset = surfaceNormal.xz * uRefractionStrength * (uReflectionDistortion * 0.025);
    vec2 offsetUv = clamp(screenUV + refractionOffset, 0.001, 0.999);
    float offsetDepth = linearEyeZ(texture2D(uDepthTex, offsetUv).r);
    float keepOffset = step(fragmentEye - offsetDepth, 0.0);
    vec2 refractedUv = clamp(screenUV + refractionOffset * keepOffset, 0.001, 0.999);
    sceneColor = texture2D(uRefractionTex, refractedUv).rgb;

    float shallowForBase = shallowMask;
    vec3 baseColor = mix(uDeepColor, uShallowColor, shallowForBase);
    float attenuation = exp(uAbsorption * min(waterDepth, 4.0));
    vec3 absorbedBase = mix(uAbsorbBaseColor, baseColor, attenuation);
    vec3 absorbed = absorbedBase * uAmbient + uGroundColor * 0.04;
    vec3 refracted = mix(absorbed, sceneColor, uRefractionStrength);

    float shorelinePhase = (1.0 - shallowMask) * 8.0 - uTime * uShorelineSpeed * 0.35;
    float shorelineTexture = texture2D(uShorelineTex, worldWaterUv() * 4.0 + vec2(uTime * 0.01)).r;
    float shorelineBand = smoothstep(1.0 - uShorelineWidth, 1.0, sin(shorelinePhase) * 0.5 + 0.5)
      * shallowMask * uShorelineStrength;
    float intersectionBand = smoothstep(0.15, min(uIntersectionWidth, 1.95) * 0.45 + 0.15, shallowMask)
      * (1.0 - smoothstep(0.82, 1.0, shallowMask)) * uIntersectionStrength;
    float contactWidth = uIntersectionWidth * 0.16 + 0.025;
    float contactOcclusion = (1.0 - smoothstep(0.008, contactWidth, waterDepth)) * (uIntersectionStrength * 0.42);

    vec3 reflectedDirection = reflect(-eye, surfaceNormal);
    vec3 sky = mix(uSkyBottom, uSkyTop, smoothstep(-0.1, 0.8, reflectedDirection.y));
    vec2 reflectionOffset = surfaceNormal.xz * (uReflectionDistortion * 0.035);
    vec2 reflectedUv = clamp(screenUV + vec2(-reflectionOffset.x, reflectionOffset.y), 0.001, 0.999);
    float screenEdge = min(min(screenUV.x, screenUV.y), min(1.0 - screenUV.x, 1.0 - screenUV.y));
    float reflectionConfidence = smoothstep(0.015, 0.12, screenEdge) * smoothstep(0.02, 0.3, 1.0 - facing);
    vec3 reflectedScene = mix(sky, texture2D(uRefractionTex, reflectedUv).rgb, reflectionConfidence * 0.38);
    float fresnel = pow(max(1.0 - facing, 1e-5), uReflectionFresnel) * uReflectionStrength;
    float phong = pow(max(dot(reflectedDirection, uSunDir), 0.0), 96.0);
    float hardSpecular = smoothstep(1.0 - uSpecularSize, 1.15 - uSpecularSize, phong);
    vec3 specular = mix(phong, hardSpecular, uSpecularHardness) * uSpecularStrength * uSunColor;
    float secondaryLight = clamp(uAmbient, 0.3, 1.1);
    vec3 contactTint = uGroundColor * 0.22;
    vec3 layered = mix(refracted, contactTint, contactOcclusion);
    layered += intersectionBand * uIntersectionColor * secondaryLight;
    layered += shorelineBand * vec3(0.949, 1.0, 1.0) * secondaryLight;
    float foamNoise = texture2D(uDistortionTex, worldWaterUv() * 18.0 + vec2(uTime * 0.03)).r;
    float foam = smoothstep(0.85, 1.0, sin(phase)) * uStormIntensity * 0.22
      * smoothstep(0.25, 0.7, foamNoise);
    foam = clamp(foam, 0.0, 0.8);
    vec3 foamColor = mix(vec3(0.914, 1.0, 1.0), uSkyBottom, 0.18) * secondaryLight;
    vec3 color = mix(mix(layered, reflectedScene, fresnel) + specular, foamColor, foam);
    gl_FragColor = vec4(color, shoreFade);
  } else {
    vec3 sky = mix(uSkyBottom, uSkyTop, smoothstep(-0.1, 0.8, reflect(-eye, surfaceNormal).y));
    gl_FragColor = vec4(mix(uDeepColor, uShallowColor, 0.5) * 0.55 + sky * 0.28, 0.82);
  }
}
`;

/** 按 Pascal `createWaterMaterial` 逐公式移植的泳池水面材质 */
export function createPoolWaterMaterial(
  preset: WaterPreset,
  overrides?: Partial<Record<string, number | string>>,
  mode: 'base' | 'calm' | 'storm' = 'base',
): THREE.ShaderMaterial {
  const s = resolveWaterSettings(preset, overrides);
  const tex = WATER_PRESET_TEXTURES[s.waterPreset] ?? WATER_PRESET_TEXTURES['crystal-clear'];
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
    uTime: poolSharedUniforms.uTime,
    uMotionTime: poolSharedUniforms.uMotionTime,
    uStormIntensity: poolSharedUniforms.uStormIntensity,
    uMotionIntensity: poolSharedUniforms.uMotionIntensity,
    uSurfaceDetail: { value: s.surfaceDetail },
    uShallowColor: { value: new THREE.Color(s.shallowWaterColor) },
    uDeepColor: { value: new THREE.Color(s.deepWaterColor) },
    uNormalScale: { value: s.normalScale },
    uNormalStrength: { value: s.normalStrength },
    uReflectionStrength: { value: s.reflectionStrength },
    uReflectionFresnel: { value: s.reflectionFresnel },
    uReflectionDistortion: { value: s.reflectionDistortion },
    uRefractionStrength: { value: s.refractionStrength },
    uCausticsStrength: { value: s.causticsStrength },
    uCausticsScale: { value: s.causticsScale },
    uCausticsSpeed: { value: s.causticsSpeed },
    uIntersectionStrength: { value: s.intersectionStrength },
    uIntersectionColor: { value: new THREE.Color(s.intersectionColor) },
    uIntersectionWidth: { value: s.intersectionWidth },
    uShorelineStrength: { value: s.shorelineStrength },
    uShorelineWidth: { value: s.shorelineWidth },
    uShorelineSpeed: { value: s.shorelineSpeed },
    uSpecularStrength: { value: s.specularStrength },
    uSpecularSize: { value: s.specularSize },
    uSpecularHardness: { value: s.specularHardness },
    uAbsorption: { value: -0.62 / s.clarity },
    uUseVertexDepth: { value: 0 },
    uSurfaceLift: { value: 0 },
    uAbsorbBaseColor: { value: new THREE.Color(0.024, 0.290, 0.380) },
  };

  const material = new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    side: THREE.FrontSide,
    vertexShader: POOL_WATER_VERTEX_SHADER,
    fragmentShader: POOL_WATER_FRAGMENT_SHADER,
  });
  material.name = `pascal-pool-water-${s.waterPreset}-${mode}`;
  material.userData.poolWaterSettings = s;
  return material;
}
