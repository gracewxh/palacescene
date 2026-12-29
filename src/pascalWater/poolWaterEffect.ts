/**
 * Pascal `@pascal-app/plugin-pool/src/shader/water-effect.ts` WebGL 移植与波浪增强。
 * 包括 GPU 高度场 ping-pong 求解（RGBA = height, velocity, gradientX, gradientZ）、
 * 雨滴 / 微风扰动、多方向色散波场 + 双层扭曲滚动法线、屏幕空间折射、
 * Fresnel 屏幕反射、镜面高光、岸线带与接触遮蔽；
 * 池衬焦散函数 causticsAt 也在本模块提供 GLSL 源码。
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
import { ATMOSPHERE, DETAIL_NORMAL, NOISE } from '../ocean/shaders/common.js';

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

/** Pascal causticsAt(poolUv) 的 GLSL 片段，供人工湖湖底与河床复用 */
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
  /** 0 = 白天，1 = 天文夜；统一抑制夜间泡沫、波光与水下泛光 */
  uNightFactor: { value: number };
  /** 相机 view-projection，供水下斯涅尔窗按真实折射方向采样当前帧外界 */
  uViewProj: { value: THREE.Matrix4 };
  /** 水下斯涅尔窗以外（全内反射区）的透明度，0 = 不透明，越大越通透 */
  uUnderwaterTransparency: { value: number };
  /** 与海洋天空同源的云覆盖率，驱动 ATMOSPHERE 反射 */
  uCloudCover: { value: number };
  /** 与海洋涟漪细节同源，驱动水下斯涅尔窗的细碎花边 */
  uWindDir: { value: THREE.Vector2 };
  uDetailScale: { value: number };
  uDetailStrength: { value: number };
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
  uNightFactor: { value: 0 },
  uViewProj: { value: new THREE.Matrix4() },
  uUnderwaterTransparency: { value: 0.56 },
  uCloudCover: { value: 1 },
  // 默认与 OCEAN_CONFIG 同源，开启海洋时由 CoastEnvironment 只读同步
  uWindDir: { value: new THREE.Vector2(0.8, 0.6).normalize() },
  uDetailScale: { value: 0.3 },
  uDetailStrength: { value: 0.14 },
};

/** 白天 / 夜晚水面共享光照端点（与 ocean shaders/common.js、coastSun.ts 同口径） */
const DAY_SUN_COLOR = new THREE.Color('#fff8e7');
const NIGHT_MOON_COLOR = new THREE.Color('#9fb6e8').multiplyScalar(0.42);
const DAY_SKY_TOP = new THREE.Color('#1260a6');
const DAY_SKY_BOTTOM = new THREE.Color('#d8eef9');
const NIGHT_SKY_TOP = new THREE.Color('#0e192f');
const NIGHT_SKY_BOTTOM = new THREE.Color('#263859');
const DAY_GROUND_COLOR = new THREE.Color('#4a5a52');
const NIGHT_GROUND_COLOR = new THREE.Color('#162033');
const DAY_AMBIENT = 1.0;
// 与海洋夜间 deepColor*(0.5+0.5*sunElev) 及夜间环境光 0.045 同量级：
// Pascal 白天的青绿水体基色较亮，夜间必须压到 ~0.06 才不会在夜景里发出青蓝光
const NIGHT_AMBIENT = 0.06;

/** 0 = 地平线，1 = -18° 天文暮光结束；与 oceanNightFactor / CoastEnvironment 同源 */
export function pascalWaterNightFactor(sunDir: THREE.Vector3): number {
  return THREE.MathUtils.smoothstep(-sunDir.y, 0, 0.31);
}

/**
 * 把真实天文太阳方向同步到所有 Pascal 水面共享光照 uniform。
 * 与海洋 Ocean.js 完全同源：太阳落到地平线以下后保留真实太阳方向（y<0），
 * 由着色器内的 oceanLightDir / atmosphere 夜景分支切换月光与夜空，
 * 使湖面 / 河面与海面在昼夜交替时亮度、反射和波光一致。
 */
export function setPascalWaterLighting(sunDir: THREE.Vector3): void {
  const dir = sunDir.clone().normalize();
  const night = pascalWaterNightFactor(dir);
  const u = poolSharedUniforms;
  u.uNightFactor.value = night;
  u.uSunDir.value.copy(dir);
  u.uSunColor.value.copy(DAY_SUN_COLOR).lerp(NIGHT_MOON_COLOR, night);
  u.uSkyTop.value.copy(DAY_SKY_TOP).lerp(NIGHT_SKY_TOP, night);
  u.uSkyBottom.value.copy(DAY_SKY_BOTTOM).lerp(NIGHT_SKY_BOTTOM, night);
  u.uGroundColor.value.copy(DAY_GROUND_COLOR).lerp(NIGHT_GROUND_COLOR, night);
  u.uAmbient.value = THREE.MathUtils.lerp(DAY_AMBIENT, NIGHT_AMBIENT, night);
}

/** 设置水下斯涅尔窗以外区域的透明度（0..0.9，越大越能透出真实水下景物） */
export function setUnderwaterTransparency(value: number): void {
  poolSharedUniforms.uUnderwaterTransparency.value = Math.min(0.9, Math.max(0, value));
}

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

/** 单一全局高度场求解器：与 Pascal 一样每帧只跑一次 GPU 模拟，所有人工湖共享 */
poolSharedUniforms.uPoolState.value = null; // 首次 update 后由模拟结果填充
export const poolWaveSimulation = new PoolWaveSimulation(
  resolveWaterSettings('crystal-clear'),
  256,
);

/**
 * Pascal 人工湖水面共享着色器：人工湖与天然湖字面使用同一段顶点/片元着色器，
 * 通过 uUseVertexDepth / uAbsorbBaseColor 等 uniform 适配天然湖水深属性与四档水质。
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

/**
 * 多方向色散波分量：[方向X, 方向Z, 空间频率, 相速, 波幅]。
 * 方向覆盖四个象限，频率与相速递增（长波慢、短波快），避免单列平面波形成平行线。
 */
export const MULTI_WAVE_COMPONENTS: readonly (readonly [number, number, number, number, number])[] = [
  [ 0.93,  0.37, 1.10, 1.65, 0.052],
  [-0.58,  0.81, 1.63, 2.05, 0.034],
  [ 0.24, -0.97, 2.31, 2.55, 0.022],
  [-0.88, -0.47, 3.17, 3.10, 0.014],
  [ 0.76, -0.65, 4.20, 3.75, 0.009],
  [-0.18,  0.98, 5.45, 4.45, 0.006],
  [ 0.99, -0.11, 6.90, 5.20, 0.004],
  [-0.52, -0.85, 8.60, 6.10, 0.0025],
];

/** 多方向色散波场：行波叠加 + 低频空间扭曲弯曲波前，返回 vec3(斜率X, 斜率Z, 波高) */
const MULTI_WAVE_GLSL = /* glsl */ `
vec2 waterWaveWarp(vec2 p, float t) {
  return vec2(
    sin(p.y * 0.34 + t * 0.47) + 0.65 * cos(p.x * 0.27 - p.y * 0.21 - t * 0.31),
    cos(p.x * 0.29 - t * 0.39) + 0.65 * sin(p.x * 0.19 + p.y * 0.31 + t * 0.27)
  ) * 0.42;
}
vec3 addWaterWave(vec3 field, vec2 dir, float freq, float speed, float amp, vec2 q, float t) {
  vec2 d = normalize(dir);
  float ph = dot(d, q) * freq - t * speed;
  field.xy += d * (amp * freq * cos(ph));
  field.z += amp * sin(ph);
  return field;
}
vec3 multiDirectionWaves(vec2 p, float t) {
  vec2 q = p + waterWaveWarp(p, t);
  vec3 field = vec3(0.0);
${MULTI_WAVE_COMPONENTS.map(
  ([dx, dy, freq, speed, amp]) =>
    `  field = addWaterWave(field, vec2(${dx}, ${dy}), ${freq}, ${speed}, ${amp}, q, t);`,
).join('\n')}
  field.xy *= 0.55;
  return field;
}
`;

export const POOL_WATER_FRAGMENT_SHADER = /* glsl */ `
precision highp float;
uniform vec2 uWindDir;
${NOISE}
${DETAIL_NORMAL}
${MULTI_WAVE_GLSL}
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
uniform float uNightFactor;
uniform float uCloudCover;
uniform float uTime;
uniform float uMotionTime;
uniform float uStormIntensity;
uniform float uMotionIntensity;
uniform vec2 uPoolSize;
uniform float uSurfaceDetail;
uniform float uUseVertexDepth;
uniform vec3 uAbsorbBaseColor;
uniform mat4 uViewProj;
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
uniform float uUnderwaterTransparency;
uniform float uDetailScale;
uniform float uDetailStrength;
varying float vWaterDepth;
varying vec2 vUv;
varying vec3 vWorldPos;
varying vec3 vViewPos;

float linearEyeZ(float depthSample) {
  float z = depthSample * 2.0 - 1.0;
  return (2.0 * uNear * uFar) / (uFar + uNear - z * (uFar - uNear));
}
// 与海洋 Ocean.js 同源的 Schlick Fresnel，用于水→空气临界角的窗缘衰减
float fresnelF(float c, float f0) {
  return f0 + (1.0 - f0) * pow(clamp(1.0 - c, 0.0, 1.0), 5.0);
}
vec2 worldWaterUv() {
  return vWorldPos.xz * vec2(0.1, -0.1);
}
vec3 normalSample() {
  vec2 base = worldWaterUv();
  // 低频空间扭曲让滚动法线也不出现规则平铺条纹
  vec2 warp = waterWaveWarp(vWorldPos.xz, uMotionTime) * 0.035;
  float panA = uMotionTime * ${WATER_MOTION_RATES.normalPrimary};
  float panB = uMotionTime * ${WATER_MOTION_RATES.normalSecondary};
  vec2 uvA = base * (uNormalScale * 0.5) + vec2(panA) + warp;
  vec2 uvB = base * uNormalScale + vec2(panB) - warp * 0.7;
  return (mix(texture2D(uNormalTex, uvA).rgb, texture2D(uNormalTex, uvB).rgb, 0.5) * 2.0 - 1.0);
}
${ATMOSPHERE}
void main() {
  // 与海洋 Ocean.js 同源的昼夜光照：真实太阳驱动 atmosphere 夜景分支，
  // 太阳落到地平线以下时切到反向月光，波光按 lightElev 大幅收暗
  vec3 solarDir = normalize(uSunDir);
  vec3 lightDir = oceanLightDir(solarDir);
  float nightAmt = smoothstep(0.0, 0.31, -solarDir.y);
  float specScale = mix(1.0, 0.14, nightAmt);
  vec4 state = texture2D(uState, vUv);
  vec3 waves = multiDirectionWaves(vWorldPos.xz, uMotionTime);
  vec3 mapped = normalSample();
  vec3 surfaceNormal = normalize(vec3(
    mapped.x * uNormalStrength * uMotionIntensity - state.b * uSurfaceDetail + waves.x * uStormIntensity,
    1.0,
    mapped.y * uNormalStrength * uMotionIntensity - state.a * uSurfaceDetail + waves.y * uStormIntensity
  ));
  // 从水下仰视：按水→空气临界角（n=1.333，θc≈48.6°，cosθc≈0.661）构造斯涅尔窗。
  // 窗内由 GLSL refract 给出真实折射方向，投影到当前帧无水面副本采样外界
  // （树 / 岸 / 天空 / 太阳只出现一次，随多向波弯曲）；窗外为通透的全内反射，
  // 轻薄青绿水体与焦散波光叠加模糊湖底倒影，并透出真实水下景物。
  if (!gl_FrontFacing) {
    vec2 screenUV = gl_FragCoord.xy / uResolution;
    vec3 toSurface = normalize(vWorldPos - cameraPosition);
    vec3 normalUp = surfaceNormal.y >= 0.0 ? surfaceNormal : -surfaceNormal;
    // 与海洋 Ocean.js 同源的三层递进细节法线（宏观 → 毛细波），
    // 用高频涟漪打碎临界角边界，形成细碎起伏的斯涅尔窗花边
    float detFade = exp(-length(vWorldPos - cameraPosition) * 0.012);
    vec3 dN1 = detailNormal(vWorldPos.xz * uDetailScale, uMotionTime, 1.0);
    vec3 dN2 = detailNormal(vWorldPos.xz * uDetailScale * 3.7 + 11.0, uMotionTime * 1.35, 1.0);
    vec3 dN3 = detailNormal(vWorldPos.xz * uDetailScale * 11.0 + 31.0, uMotionTime * 1.9, 1.0);
    vec3 dN4 = detailNormal(vWorldPos.xz * uDetailScale * 26.0 + 73.0, uMotionTime * 2.5, 1.0);
    vec2 dsum = dN1.xz * uDetailStrength
              + dN2.xz * uDetailStrength * 0.5 * mix(0.35, 1.0, detFade)
              + dN3.xz * uDetailStrength * 0.28 * detFade
              + dN4.xz * uDetailStrength * 0.16 * detFade;
    vec3 snellNormal = normalize(vec3(normalUp.x + dsum.x, normalUp.y, normalUp.z + dsum.y));
    vec3 refr = refract(toSurface, -snellNormal, 1.333);
    float ci = clamp(abs(dot(snellNormal, toSurface)), 0.0, 1.0);
    float fres = fresnelF(ci, 0.02);
    float critical = 0.6614;
    // 物理全内反射判定 + 极窄软化带：边缘由高频涟漪切出细碎花边，而非连续渐变圆环
    float window = step(1e-4, dot(refr, refr))
                 * smoothstep(critical - 0.005, critical + 0.005, ci)
                 * (1.0 - fres);
    vec2 waveOffset = normalUp.xz * (uRefractionStrength * 0.055 + uReflectionDistortion * 0.045);

    // 斯涅尔窗：宏观折射方向 → 屏幕 UV，精确采样当前帧无水面副本，保证树 / 岸 / 天空透视不抖散；
    // 高频细节法线只负责打碎窗缘花边
    vec3 refrView = refr;
    if (dot(refr, refr) > 1e-4) refrView = refract(toSurface, -normalUp, 1.333);
    vec4 clip = uViewProj * vec4(cameraPosition + refrView * 1000.0, 1.0);
    vec2 winUv = clip.w > 0.0
      ? clamp(clip.xy / clip.w * 0.5 + 0.5 + waveOffset, vec2(0.002), vec2(0.998))
      : clamp(screenUV + waveOffset, vec2(0.002), vec2(0.998));
    vec2 dispersion = (winUv - vec2(0.5)) * 0.004 * (1.0 - ci);
    vec3 outside;
    outside.r = texture2D(uRefractionTex, clamp(winUv + dispersion, vec2(0.002), vec2(0.998))).r;
    outside.g = texture2D(uRefractionTex, winUv).g;
    outside.b = texture2D(uRefractionTex, clamp(winUv - dispersion, vec2(0.002), vec2(0.998))).b;
    outside *= mix(vec3(0.80, 0.93, 0.98), vec3(1.0), ci);
    // 天空方向与海洋 Ocean.js 完全同源：用 atmosphere(refr, sunDir) 作为窗内天空，
    // 树 / 岸 / 建筑仍由上方屏幕折射副本提供真实透视（深度 < 1 的几何体）
    float isSky = smoothstep(0.9999, 1.0, texture2D(uDepthTex, winUv).r);
    vec3 refrSkyDir = normalize(vec3(refrView.x, max(abs(refrView.y), 0.05), refrView.z));
    vec3 winSky = atmosphere(refrSkyDir, uSunDir);
    float skyLum = max(winSky.r, max(winSky.g, winSky.b));
    winSky = mix(winSky, vec3(0.80, 0.90, 1.0) * skyLum, 0.4); // 与海洋同源：柔化云形
    winSky *= 1.25;
    outside = mix(outside, winSky, isSky * 0.92);

    // 全内反射：水面如水平镜映出湖底（无水面副本的下半幅），五点模糊 + 水体吸收
    vec2 bedUv = clamp(
      vec2(screenUV.x + waveOffset.x * 1.4, screenUV.y * 0.42 + waveOffset.y * 0.7),
      vec2(0.02), vec2(0.56)
    );
    vec3 bed = texture2D(uRefractionTex, bedUv).rgb * 0.32;
    bed += texture2D(uRefractionTex, bedUv + vec2(0.042, 0.030)).rgb * 0.17;
    bed += texture2D(uRefractionTex, bedUv + vec2(-0.042, -0.030)).rgb * 0.17;
    bed += texture2D(uRefractionTex, bedUv + vec2(0.030, -0.044)).rgb * 0.17;
    bed += texture2D(uRefractionTex, bedUv + vec2(-0.030, 0.044)).rgb * 0.17;
    float nightLight = mix(1.0, 0.22, uNightFactor);
    vec3 waterBody = mix(uAbsorbBaseColor, uDeepColor, 0.36) * uAmbient;
    vec3 tir = mix(waterBody, bed * vec3(0.48, 0.70, 0.68) * nightLight, 0.24);
    float shimmer = texture2D(
      uCausticTex,
      vWorldPos.xz * 0.42 + vec2(uMotionTime * 0.022, -uMotionTime * 0.016)
    ).r;
    float rippleGlow = shimmer * 0.11 + smoothstep(0.01, 0.11, waves.z) * 0.09;
    tir += vec3(0.42, 0.72, 0.76) * rippleGlow * 0.55 * nightLight;
    outside = mix(outside, outside + vec3(0.52, 0.80, 0.86) * rippleGlow * nightLight, 0.55);

    // 与海洋 Ocean.js 同源的细碎银亮波光：窗内天花板与窗缘被高频涟漪切成细碎花边
    float ceilShimmer = fbm(vWorldPos.xz * 0.5 + uWindDir * uMotionTime * 0.5, 4);
    ceilShimmer = smoothstep(0.52, 0.92, ceilShimmer);
    float edgeBand = exp(-pow((ci - critical) / 0.06, 2.0));
    // 窗缘银亮折射环（多向波驱动），夜间随月光一起收暗
    float rim = window * (1.0 - window) * 4.0;
    vec3 color = mix(tir, outside, window)
      + vec3(0.9, 0.98, 1.0) * ceilShimmer * (1.0 - fres) * (0.35 + 0.28 * edgeBand) * nightLight
      + rim * vec3(0.72, 0.92, 0.98) * 0.10 * nightLight;
    // 窗外全内反射区保持通透：降低不透明度，让真实湖底、水草、岩石与岸坡直接透出，
    // 只覆一层轻薄青绿水色与波光；窗内仍由折射外界主导以免与背景重影
    float alpha = mix(1.0 - uUnderwaterTransparency, 0.96, smoothstep(0.0, 0.8, window));
    gl_FragColor = vec4(color, alpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    return;
  }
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
    // 人工湖完全使用屏幕深度差；天然湖叠加真实顶点水深，让浅滩与深水吸收贴合盆地地形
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
    vec3 Rsky = reflectedDirection; Rsky.y = abs(Rsky.y);
    vec3 sky = atmosphere(Rsky, solarDir);
    vec2 reflectionOffset = surfaceNormal.xz * (uReflectionDistortion * 0.035);
    vec2 reflectedUv = clamp(screenUV + vec2(-reflectionOffset.x, reflectionOffset.y), 0.001, 0.999);
    float screenEdge = min(min(screenUV.x, screenUV.y), min(1.0 - screenUV.x, 1.0 - screenUV.y));
    float reflectionConfidence = smoothstep(0.015, 0.12, screenEdge) * smoothstep(0.02, 0.3, 1.0 - facing);
    vec3 reflectedScene = mix(sky, texture2D(uRefractionTex, reflectedUv).rgb, reflectionConfidence * 0.38);
    float fresnel = pow(max(1.0 - facing, 1e-5), uReflectionFresnel) * uReflectionStrength;
    float phong = pow(max(dot(reflectedDirection, lightDir), 0.0), 96.0);
    float hardSpecular = smoothstep(1.0 - uSpecularSize, 1.15 - uSpecularSize, phong);
    vec3 specular = mix(phong, hardSpecular, uSpecularHardness) * uSpecularStrength * uSunColor
      * specScale;
    float secondaryLight = clamp(uAmbient, 0.03, 1.1) * mix(1.0, 0.42, uNightFactor);
    vec3 contactTint = uGroundColor * 0.22;
    vec3 layered = mix(refracted, contactTint, contactOcclusion);
    layered += intersectionBand * uIntersectionColor * secondaryLight;
    layered += shorelineBand * vec3(0.949, 1.0, 1.0) * secondaryLight;
    float foamNoise = texture2D(uDistortionTex, worldWaterUv() * 18.0 + vec2(uTime * 0.03)).r;
    // 浪花沿多向波峰零散出现，而不是单列平行带
    float foam = smoothstep(0.085, 0.135, waves.z) * uStormIntensity * 0.22
      * smoothstep(0.25, 0.7, foamNoise);
    foam = clamp(foam, 0.0, 0.8);
    vec3 foamColor = mix(vec3(0.914, 1.0, 1.0), uSkyBottom, 0.18) * secondaryLight;
    vec3 color = mix(mix(layered, reflectedScene, fresnel) + specular, foamColor, foam);
    gl_FragColor = vec4(color, shoreFade);
  } else {
    vec3 Rsky = reflect(-eye, surfaceNormal); Rsky.y = abs(Rsky.y);
    vec3 sky = atmosphere(Rsky, solarDir);
    gl_FragColor = vec4(mix(uDeepColor, uShallowColor, 0.5) * 0.55 * uAmbient + sky * 0.28, 0.82);
  }
  // 折射 RT 为线性色彩，按渲染器输出口径补齐色调映射与 sRGB 编码，避免水面比湖底偏暗
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

/** 按 Pascal `createWaterMaterial` 逐公式移植的人工湖水面材质 */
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
    side: THREE.DoubleSide,
    vertexShader: POOL_WATER_VERTEX_SHADER,
    fragmentShader: POOL_WATER_FRAGMENT_SHADER,
  });
  material.name = `pascal-pool-water-${s.waterPreset}-${mode}`;
  material.userData.poolWaterSettings = s;
  return material;
}
