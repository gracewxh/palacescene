/**
 * 三时段程序化真实天空穹顶（渐变 + 太阳光晕 + 体积感柔和云带 + 多层色温星点 + 银河）。
 *
 * 色板 / 太阳 / 云色 / 夜间系数沿用 BasicProceduralBuilding-main/src/environment.ts
 * 的预设；云与银河的噪声在启动时由 CPU 程序化烘焙为 DataTexture（无外部图片、
 * 无低模几何云团），片元着色器仅做采样、自阴影与大气透视，保证真实观感与渲染性能。
 */
import {
  BackSide,
  Color,
  DataTexture,
  LinearFilter,
  Mesh,
  RepeatWrapping,
  RGBAFormat,
  ShaderMaterial,
  SphereGeometry,
  UnsignedByteType,
  Vector3,
  type Scene,
} from 'three';
import type { TimeOfDayPreset } from './presets';

const TEX_W = 512;
const TEX_H = 256;

function hashCell(x: number, y: number, seed: number): number {
  let h = Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

function periodicNoise(x: number, y: number, px: number, py: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const wrap = (a: number, p: number): number => ((a % p) + p) % p;
  const h = (a: number, b: number): number => hashCell(wrap(a, px), wrap(b, py), seed);
  const a = h(ix, iy);
  const b = h(ix + 1, iy);
  const c = h(ix, iy + 1);
  const d = h(ix + 1, iy + 1);
  return (a * (1 - ux) + b * ux) * (1 - uy) + (c * (1 - ux) + d * ux) * uy;
}

function periodicFbm(
  x: number,
  y: number,
  px: number,
  py: number,
  seed: number,
  octaves: number,
): number {
  let v = 0;
  let amp = 0.5;
  let norm = 0;
  for (let i = 0; i < octaves; i += 1) {
    v += amp * periodicNoise(x, y, px, py, seed + i * 7);
    norm += amp;
    x *= 2;
    y *= 2;
    px *= 2;
    py *= 2;
    amp *= 0.5;
  }
  return v / norm;
}

/** 程序化烘焙云密度（R）、细碎边缘（G）与银河暗尘（B）到一张 equirectangular 纹理 */
function buildSkyNoiseTexture(): DataTexture {
  const data = new Uint8Array(TEX_W * TEX_H * 4);
  for (let y = 0; y < TEX_H; y += 1) {
    const v = y / TEX_H;
    for (let x = 0; x < TEX_W; x += 1) {
      const u = x / TEX_W;
      const wx = (periodicNoise(u * 12, v * 6, 12, 6, 11) - 0.5) * 0.035;
      const wy = (periodicNoise(u * 12, v * 6, 12, 6, 29) - 0.5) * 0.025;
      const uu = u + wx;
      const vv = v + wy;
      const body = periodicFbm(uu * 24, vv * 12, 24, 12, 17, 5);
      const wisp = periodicFbm(uu * 56, vv * 28, 56, 28, 31, 3);
      const cloud = Math.min(1, Math.max(0, body * 0.78 + wisp * 0.22));
      const milky = periodicFbm(u * 10, v * 5, 10, 5, 53, 4);
      const idx = (y * TEX_W + x) * 4;
      data[idx] = Math.round(cloud * 255);
      data[idx + 1] = Math.round(wisp * 255);
      data[idx + 2] = Math.round(milky * 255);
      data[idx + 3] = 255;
    }
  }
  const tex = new DataTexture(data, TEX_W, TEX_H, RGBAFormat, UnsignedByteType);
  tex.wrapS = RepeatWrapping;
  tex.wrapT = RepeatWrapping;
  tex.minFilter = LinearFilter;
  tex.magFilter = LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

const SKY_VERT = /* glsl */ `
  varying vec3 vDir;
  void main() {
    vDir = position;
    vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    gl_Position = p.xyww; // pin to the far plane
  }
`;

const SKY_FRAG = /* glsl */ `
  uniform vec3 uHorizon, uZenith, uHaze, uSunColor;
  uniform vec3 uSunDir, uCloudColor;
  uniform float uCloudEmissive, uNight, uTime, uCloudsVisible;
  uniform sampler2D uSkyNoise;
  varying vec3 vDir;

  float hash13(vec3 p) {
    p = fract(p * 0.1031);
    p += dot(p, p.zyx + 31.32);
    return fract((p.x + p.y) * p.z);
  }

  /** 程序化烘焙的云密度采样 */
  float cloudDensity(vec2 uv) {
    return texture2D(uSkyNoise, uv).r;
  }

  /** 多层圆形星点，含色温、星等与微弱光晕 */
  vec3 starLayer(vec3 d, float scale, float threshold, float t) {
    vec3 p = d * scale;
    vec3 cell = floor(p);
    vec3 f = fract(p);
    float r = hash13(cell);
    float alive = step(threshold, r);
    vec3 center = vec3(hash13(cell + 1.7), hash13(cell + 4.3), hash13(cell + 8.9));
    float dist = length(f - center);
    float radius = mix(0.09, 0.24, hash13(cell + 2.4));
    float core = 1.0 - smoothstep(0.0, radius, dist);
    float halo = exp(-dist * 9.0) * 0.2;
    float mag = (r - threshold) / max(1.0 - threshold, 0.001);
    float tw = 0.7 + 0.3 * sin(t * (1.1 + hash13(cell + 5.0) * 2.2) + hash13(cell + 7.0) * 40.0);
    float temp = hash13(cell + 11.0);
    vec3 tint = mix(vec3(0.72, 0.84, 1.0), vec3(1.0, 0.86, 0.72), temp);
    return alive * (core + halo) * mix(0.22, 1.0, mag) * tw * tint;
  }

  void main() {
    vec3 d = normalize(vDir);
    float h = clamp(d.y, -1.0, 1.0);
    // above horizon: warm band melting into zenith; below: soft haze
    vec3 sky = mix(uHorizon, uZenith, pow(clamp(h, 0.0, 1.0), 0.55));
    vec3 below = mix(uHorizon, uHaze, clamp(-h * 4.0, 0.0, 1.0));
    vec3 col = mix(below, sky, smoothstep(-0.03, 0.06, h));

    // sun disc + wide glow
    float s = clamp(dot(d, uSunDir), 0.0, 1.0);
    col += uSunColor * (pow(s, 350.0) * 1.6 + pow(s, 12.0) * 0.28);

    vec2 dirUV = vec2(atan(d.z, d.x) / 6.2831853 + 0.5, asin(h) / 3.14159265 + 0.5);

    // 程序化云带：域扭曲 FBM 密度 + 朝太阳方向自阴影 / 银边 + 地平线大气透视
    float alpha = 0.0;
    float band = smoothstep(-0.015, 0.055, h) * (1.0 - smoothstep(0.55, 0.98, h)) * uCloudsVisible;
    if (band > 0.001) {
      // 横向拉伸云带，形成自然延展的层积云形态
      vec2 cuv = vec2(dirUV.x * 0.75, dirUV.y * 1.45) + vec2(uTime * 0.002, 0.0);
      float shape = cloudDensity(cuv);
      alpha = smoothstep(0.47, 0.70, shape) * band;
      if (alpha > 0.001) {
        vec2 sunStep = normalize(uSunDir.xz + vec2(0.0001)) * 0.012;
        float lightShape = cloudDensity(cuv + sunStep);
        float sunLit = clamp((shape - lightShape) * 3.2 + 0.52, 0.0, 1.0);
        float silver = pow(s, 4.0) * (1.0 - uNight) * (1.0 - alpha) * 0.9;
        vec3 shadowCol = mix(uCloudColor * 0.42, uHaze, 0.30);
        vec3 litCol = uCloudColor + uSunColor * (0.22 * (1.0 - uNight)) + uCloudColor * uCloudEmissive;
        vec3 cloudCol = mix(shadowCol, litCol, sunLit) + uSunColor * silver;
        cloudCol = mix(cloudCol, uHorizon, (1.0 - smoothstep(0.0, 0.14, h)) * 0.42 * (1.0 - uNight));
        col = mix(col, cloudCol, alpha * 0.86);
      }
    }

    // 夜晚：三层星等 + 银河亮带与暗尘带；低仰角受大气消光，云层遮挡星点
    if (uNight > 0.001 && h > 0.0) {
      float extinction = smoothstep(0.0, 0.10, h);
      float starMask = (1.0 - alpha * 0.92) * uNight * extinction;
      vec3 stars = starLayer(d, 165.0, 0.972, uTime) * 0.85;
      stars += starLayer(d, 95.0, 0.986, uTime) * 1.25;
      stars += starLayer(d, 48.0, 0.994, uTime) * 2.1;
      vec3 galN = normalize(vec3(0.35, 0.75, -0.56));
      float milkyBand = exp(-pow(dot(d, galN) * 3.4, 2.0));
      float dust = smoothstep(0.32, 0.68, texture2D(uSkyNoise, dirUV).b);
      float milky = milkyBand * (0.45 + 0.55 * dust) * 0.22;
      col += vec3(0.74, 0.82, 1.0) * milky * starMask;
      col += stars * starMask * mix(vec3(1.0, 0.85, 0.72), vec3(1.0), extinction);
    }

    gl_FragColor = vec4(col, 1.0);
  }
`;

export class WeatherSkyEnvironment {
  /** 天空球保持名称 'sky'：海岸环境会自动隐藏 / 恢复，避免两套天空叠加 */
  readonly dome: Mesh;
  readonly skyMaterial: ShaderMaterial;
  private readonly noiseTexture: DataTexture;

  constructor(scene: Scene) {
    this.noiseTexture = buildSkyNoiseTexture();
    this.skyMaterial = new ShaderMaterial({
      side: BackSide,
      depthWrite: false,
      fog: false,
      uniforms: {
        uHorizon: { value: new Color(0xffc9a2) },
        uZenith: { value: new Color(0x6f9fd8) },
        uHaze: { value: new Color(0xd8a98f) },
        uSunDir: { value: new Vector3(0.85, 0.42, 0.55).normalize() },
        uSunColor: { value: new Color(0xffb36b) },
        uCloudColor: { value: new Color(0xfff1e2) },
        uCloudEmissive: { value: 0.12 },
        uNight: { value: 0 },
        uTime: { value: 0 },
        uCloudsVisible: { value: 1 },
        uSkyNoise: { value: this.noiseTexture },
      },
      vertexShader: SKY_VERT,
      fragmentShader: SKY_FRAG,
    });
    this.dome = new Mesh(new SphereGeometry(400, 32, 16), this.skyMaterial);
    this.dome.name = 'sky';
    this.dome.frustumCulled = false;
    scene.add(this.dome);
  }

  applyPreset(preset: TimeOfDayPreset): void {
    const u = this.skyMaterial.uniforms;
    (u['uHorizon'].value as Color).setHex(preset.horizon);
    (u['uZenith'].value as Color).setHex(preset.zenith);
    (u['uHaze'].value as Color).setHex(preset.haze);
    (u['uSunDir'].value as Vector3).copy(preset.sunDir);
    (u['uSunColor'].value as Color).setHex(preset.sunColor);
    (u['uCloudColor'].value as Color).setHex(preset.cloudColor);
    u['uCloudEmissive'].value = preset.cloudEmissive;
    u['uNight'].value = preset.night;
  }

  /** 海岸环境接管天空时隐藏程序化云带 */
  setCloudsVisible(visible: boolean): void {
    this.skyMaterial.uniforms['uCloudsVisible'].value = visible ? 1 : 0;
  }

  /** 云缓慢漂移 + 星星闪烁 */
  tick(dt: number): void {
    this.skyMaterial.uniforms['uTime'].value += dt;
  }

  dispose(): void {
    this.dome.removeFromParent();
    this.dome.geometry.dispose();
    this.skyMaterial.dispose();
    this.noiseTexture.dispose();
  }
}
