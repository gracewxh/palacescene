/**
 * 地形（Terrain）—— 原版「地形」段迁移。
 *
 * - 尺寸：TERRAIN_SIZE = 200m，TERRAIN_SEG = 128 段，SPACING = 200/128，COLS = 129；
 * - 几何：PlaneGeometry(200, 200, 128, 128).rotateX(-π/2)，高度写在 position.y（高度图）；
 * - heightAt(x, z) 双线性插值（比每帧 raycast 快）；1 层地面跟地形，2 层及以上固定在楼板标高；
 * - sculpt 雕刻 4 模式：raise 抬高 / lower 下压 / flatten 平整 / smooth 平滑
 *   （半径 BRUSH_R=3.2、强度 BRUSH_STRENGTH=0.14、高度 clamp(-12, 24)、falloff=(1-d/R)^2）；
 * - splat 着色器：草 / 沙 / 岩三档高度混合 + 遮罩 R 路 / B 河 + 两层不同速度的水纹。
 *   需要贴图对象（由上层传入），本文件不碰 DOM / Canvas。
 */
import * as THREE from 'three';
import type { Point2D, TerrainMode } from '../types';
import { levelBaseY } from './shared';

export const TERRAIN_SIZE = 200;
export const TERRAIN_SEG = 128;
/** 网格间距（米） */
export const TERRAIN_SPACING = TERRAIN_SIZE / TERRAIN_SEG;
/** 每行顶点数 = 段数 + 1 */
export const TERRAIN_COLS = TERRAIN_SEG + 1;
export const TERRAIN_VERTEX_COUNT = TERRAIN_COLS * TERRAIN_COLS;

/** 雕刻笔刷默认参数（原版 BRUSH_R / BRUSH_STRENGTH） */
export const BRUSH_R = 3.2;
export const BRUSH_STRENGTH = 0.14;
export const HEIGHT_MIN = -12;
export const HEIGHT_MAX = 24;

/** 高度混合阈值（按默认平地 y=0 标定：平地纯草，深坑转沙，4m 以上转岩） */
export const SAND_RANGE: readonly [number, number] = [-1.8, -0.6];
export const ROCK_RANGE: readonly [number, number] = [4.0, 7.5];

export interface BuildTerrainParams {
  /** 已有几何：传入时直接复用（不再新建），并套用 heights（若同时给） */
  geometry?: THREE.BufferGeometry;
  /** 高度图：按顶点顺序（iz * COLS + ix）的 y 值；长度不足则忽略 */
  heights?: ArrayLike<number>;
  /** 自定义材质；缺省按 splat 配置生成（无贴图时是纯白标准材质） */
  material?: THREE.Material;
  /** splat 贴图组；缺省不挂 splat 着色器 */
  splat?: TerrainSplatTextures;
  /** 是否使用用户自定义水面贴图（影响水底色混合比例） */
  waterCustom?: boolean;
  /** 拿到已编译的 splat shader 句柄（上层用来推进 uTime / 替换贴图） */
  onSplatShader?: (shader: TerrainSplatShaderLike) => void;
}

export interface TerrainSplatTextures {
  grass: THREE.Texture;
  rock: THREE.Texture;
  sand: THREE.Texture;
  road: THREE.Texture;
  water: THREE.Texture;
  mask: THREE.Texture;
}

/** 仅暴露上层需要的最小 shader 句柄接口（避免泄漏 three 内部类型细节） */
export interface TerrainSplatShaderLike {
  uniforms: Record<string, { value: unknown }>;
}

export interface TerrainSplatOptions {
  textures: TerrainSplatTextures;
  waterCustom?: boolean;
  terrainSize?: number;
  sandRange?: [number, number];
  rockRange?: [number, number];
  onShader?: (shader: TerrainSplatShaderLike) => void;
}

/** 新建空白高度图（全 0，长度 TERRAIN_VERTEX_COUNT） */
export function createTerrainHeights(): Float32Array {
  return new Float32Array(TERRAIN_VERTEX_COUNT);
}

/** 创建地形几何：PlaneGeometry(200,200,128,128).rotateX(-π/2) */
export function createTerrainGeometry(heights?: ArrayLike<number>): THREE.BufferGeometry {
  const geo = new THREE.PlaneGeometry(TERRAIN_SIZE, TERRAIN_SIZE, TERRAIN_SEG, TERRAIN_SEG);
  geo.rotateX(-Math.PI / 2);
  if (heights) applyTerrainHeights(geo, heights);
  return geo;
}

/** 从几何的 position 读取高度图（y 分量） */
export function readTerrainHeights(geo: THREE.BufferGeometry): Float32Array {
  const pos = geo.attributes.position;
  const out = new Float32Array(pos.count);
  for (let i = 0; i < pos.count; i += 1) out[i] = pos.getY(i);
  return out;
}

/** 把高度图写入几何（并重算法线） */
export function applyTerrainHeights(geo: THREE.BufferGeometry, heights: ArrayLike<number>): void {
  const pos = geo.attributes.position;
  const n = Math.min(pos.count, heights.length);
  for (let i = 0; i < n; i += 1) {
    const h = heights[i];
    if (typeof h === 'number' && Number.isFinite(h)) pos.setY(i, h);
  }
  pos.needsUpdate = true;
  geo.computeVertexNormals();
}

/* ---------------------------------------------------------
   默认地形顶点色：平地草绿 / 低洼深绿 / 高处沙岩 / 陡坡岩灰
   --------------------------------------------------------- */

const TERRAIN_LOW_COLOR = new THREE.Color(0x486642);
const TERRAIN_FLAT_COLOR = new THREE.Color(0x76915c);
const TERRAIN_HIGH_COLOR = new THREE.Color(0xa39a78);
const TERRAIN_ROCK_COLOR = new THREE.Color(0x7b8583);

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function smoothstep(from: number, to: number, value: number): number {
  const t = clamp01((value - from) / (to - from));
  return t * t * (3 - 2 * t);
}

/** 按高度 / 坡度写入顶点色，并叠加轻微噪声，让默认地面不再是一片白 */
export function applyTerrainColors(geo: THREE.BufferGeometry): void {
  const position = geo.getAttribute('position');
  const normal = geo.getAttribute('normal');
  const colors = new Float32Array(position.count * 3);
  const color = new THREE.Color();

  for (let i = 0; i < position.count; i += 1) {
    const x = position.getX(i);
    const y = position.getY(i);
    const z = position.getZ(i);
    const lowW = 1 - smoothstep(-2.2, -0.2, y);
    const highW = smoothstep(1.2, 6.5, y);
    const slope = normal === undefined ? 0 : 1 - Math.abs(normal.getY(i));
    const rockW = clamp01(slope * 1.6 - highW * 0.15);
    const grain = 1 + (Math.sin(x * 0.43) * Math.cos(z * 0.31) + Math.cos((x - z) * 0.17)) * 0.035;

    color.copy(TERRAIN_FLAT_COLOR).lerp(TERRAIN_LOW_COLOR, lowW * 0.85);
    color.lerp(TERRAIN_HIGH_COLOR, highW * 0.8);
    color.lerp(TERRAIN_ROCK_COLOR, rockW * 0.7);
    colors[i * 3] = clamp01(color.r * grain);
    colors[i * 3 + 1] = clamp01(color.g * grain);
    colors[i * 3 + 2] = clamp01(color.b * grain);
  }

  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
}

/* 地形高度（双线性插值，比每帧 raycast 快）。
   索引与 PlaneGeometry 顶点顺序一致：i = iz * COLS + ix。 */
export function heightAt(x: number, z: number, heights: ArrayLike<number>): number {
  const fx = (x + TERRAIN_SIZE / 2) / TERRAIN_SPACING;
  const fz = (z + TERRAIN_SIZE / 2) / TERRAIN_SPACING;
  const ix = Math.max(0, Math.min(TERRAIN_SEG - 1, Math.floor(fx)));
  const iz = Math.max(0, Math.min(TERRAIN_SEG - 1, Math.floor(fz)));
  const tx = Math.min(1, Math.max(0, fx - ix));
  const tz = Math.min(1, Math.max(0, fz - iz));
  const i00 = iz * TERRAIN_COLS + ix;
  const i10 = i00 + 1;
  const i01 = i00 + TERRAIN_COLS;
  const i11 = i01 + 1;
  const h00 = heights[i00] ?? 0;
  const h10 = heights[i10] ?? 0;
  const h01 = heights[i01] ?? 0;
  const h11 = heights[i11] ?? 0;
  return (h00 * (1 - tx) + h10 * tx) * (1 - tz) + (h01 * (1 - tx) + h11 * tx) * tz;
}

/** 当前层地面 y 基准：层 1 跟随地形；层 2+ 固定在楼板标高 */
export function groundYAt(
  level: number,
  x: number,
  z: number,
  heights: ArrayLike<number>,
  wallHeight: number,
): number {
  const lv = Math.max(1, Math.floor(level));
  return lv === 1 ? heightAt(x, z, heights) : levelBaseY(lv, wallHeight);
}

/* 3×3 邻域平均高度（平滑模式用）。越界邻居跳过，边缘不会向外塌陷 */
export function smoothNeighborY(
  pos: THREE.BufferAttribute | THREE.InterleavedBufferAttribute,
  ix: number,
  iz: number,
): number {
  let sum = 0;
  let n = 0;
  for (let dz = -1; dz <= 1; dz += 1) {
    for (let dx = -1; dx <= 1; dx += 1) {
      const jx = ix + dx;
      const jz = iz + dz;
      if (jx < 0 || jx >= TERRAIN_COLS || jz < 0 || jz >= TERRAIN_COLS) continue;
      sum += pos.getY(jz * TERRAIN_COLS + jx);
      n += 1;
    }
  }
  return n ? sum / n : pos.getY(iz * TERRAIN_COLS + ix);
}

export interface SculptOptions {
  radius?: number;
  strength?: number;
}

/* 地形雕刻：一笔（按下 → 抬起）落一步，撤销一次退回整笔。
   直接改几何 position.y（与高度图同一份数据），返回是否有顶点发生变化。
   - flatten 的参考高度 = 笔刷中心当前地形高度（拖动时实时更新，
     所以「平整」的实际效果是「把笔刷内地形向鼠标当前处的高度收敛」）；
   - smooth 要读邻域，必须先把新值全算完再统一写入：否则同遍内会读到本轮
     已改的顶点，结果按顶点遍历方向偏斜。 */
export function sculptTerrain(
  geo: THREE.BufferGeometry,
  point: Point2D,
  mode: TerrainMode,
  opts?: SculptOptions,
): boolean {
  const pos = geo.attributes.position;
  const R = Math.max(0.1, opts?.radius ?? BRUSH_R);
  const S = opts?.strength ?? BRUSH_STRENGTH;
  let changed = false;

  if (mode === 'smooth') {
    const updates: Array<{ i: number; h: number }> = [];
    for (let i = 0; i < pos.count; i += 1) {
      const vx = pos.getX(i);
      const vz = pos.getZ(i);
      const d = Math.hypot(vx - point.x, vz - point.z);
      if (d > R) continue;
      const falloff = Math.pow(1 - d / R, 2);
      const ix = i % TERRAIN_COLS;
      const iz = Math.floor(i / TERRAIN_COLS);
      const avg = smoothNeighborY(pos, ix, iz);
      const cur = pos.getY(i);
      const h = cur + (avg - cur) * S * falloff;
      updates.push({ i, h: THREE.MathUtils.clamp(h, HEIGHT_MIN, HEIGHT_MAX) });
    }
    for (const u of updates) {
      if (pos.getY(u.i) !== u.h) changed = true;
      pos.setY(u.i, u.h);
    }
  } else {
    // 平整的参考高度：笔刷中心的当前地形高度
    const refY = mode === 'flatten' ? heightAt(point.x, point.z, readTerrainHeights(geo)) : 0;
    for (let i = 0; i < pos.count; i += 1) {
      const vx = pos.getX(i);
      const vz = pos.getZ(i);
      const d = Math.hypot(vx - point.x, vz - point.z);
      if (d > R) continue;
      const falloff = Math.pow(1 - d / R, 2);
      let h = pos.getY(i);
      if (mode === 'raise') {
        h += S * falloff;
      } else if (mode === 'lower') {
        h -= S * falloff;
      } else if (mode === 'flatten') {
        h += (refY - h) * S * falloff;
      }
      const clamped = THREE.MathUtils.clamp(h, HEIGHT_MIN, HEIGHT_MAX);
      if (clamped !== pos.getY(i)) changed = true;
      pos.setY(i, clamped);
    }
  }

  if (changed) {
    pos.needsUpdate = true;
    geo.computeVertexNormals();
    geo.attributes.position.needsUpdate = true;
  }
  return changed;
}

/** 雕刻起笔快照：整份高度图拷一份，抬笔时配合 heightsChanged 判断是否要提交撤销 */
export function snapshotHeights(geo: THREE.BufferGeometry): Float32Array {
  return readTerrainHeights(geo);
}

/** 与快照比较：只是按住没拖动时返回 false（不占撤销位） */
export function heightsChanged(geo: THREE.BufferGeometry, snapshot: ArrayLike<number>): boolean {
  const pos = geo.attributes.position;
  const n = Math.min(pos.count, snapshot.length);
  for (let i = 0; i < n; i += 1) {
    if (pos.getY(i) !== snapshot[i]) return true;
  }
  return n !== pos.count;
}

/* ---------------------------------------------------------
   splat 材质（草 / 沙 / 岩 + 路 / 河遮罩）
   --------------------------------------------------------- */

/* ---------------------------------------------------------
   Pascal 人工湖地形开洞：轮廓内片元丢弃，池外地面保持原高度
   --------------------------------------------------------- */
const MAX_POOL_CUTOUTS = 8;
const MAX_POOL_CUTOUT_POINTS = 64;
const CUTOUT_POINT_CAPACITY = MAX_POOL_CUTOUTS * MAX_POOL_CUTOUT_POINTS;

export const terrainPoolCutoutUniforms = {
  uPoolCutoutPoints: {
    value: Array.from({ length: CUTOUT_POINT_CAPACITY }, () => new THREE.Vector2(0, 0)),
  },
  uPoolCutoutCounts: { value: new Int32Array(MAX_POOL_CUTOUTS) },
};

/** 河谷湿润带遮罩：抑制高度自动铺出的沙带在河岸形成锯齿土色边 */
export const RIVER_BANK_MASK_SIZE = 256;
const emptyBankMask = new Uint8Array(RIVER_BANK_MASK_SIZE * RIVER_BANK_MASK_SIZE);
export const terrainRiverBankMaskUniform = {
  value: new THREE.DataTexture(
    emptyBankMask,
    RIVER_BANK_MASK_SIZE,
    RIVER_BANK_MASK_SIZE,
    THREE.RedFormat,
  ),
};
terrainRiverBankMaskUniform.value.magFilter = THREE.LinearFilter;
terrainRiverBankMaskUniform.value.minFilter = THREE.LinearFilter;
terrainRiverBankMaskUniform.value.wrapS = THREE.ClampToEdgeWrapping;
terrainRiverBankMaskUniform.value.wrapT = THREE.ClampToEdgeWrapping;
terrainRiverBankMaskUniform.value.needsUpdate = true;

export function setTerrainRiverBankMask(mask: Uint8Array): void {
  const tex = terrainRiverBankMaskUniform.value;
  const data = tex.image.data as Uint8Array;
  data.fill(0);
  data.set(mask.subarray(0, data.length));
  tex.needsUpdate = true;
}

/** 更新人工湖轮廓裁剪多边形（世界 XZ）；不修改地形高度图，池外完全平整 */
export function setTerrainPoolCutouts(
  outlines: ReadonlyArray<ReadonlyArray<readonly [number, number]>>,
): void {
  const points = terrainPoolCutoutUniforms.uPoolCutoutPoints.value;
  const counts = terrainPoolCutoutUniforms.uPoolCutoutCounts.value;
  counts.fill(0);
  for (let p = 0; p < Math.min(outlines.length, MAX_POOL_CUTOUTS); p += 1) {
    const poly = outlines[p]!;
    const n = Math.min(poly.length, MAX_POOL_CUTOUT_POINTS);
    counts[p] = n;
    for (let i = 0; i < n; i += 1) {
      points[p * MAX_POOL_CUTOUT_POINTS + i]!.set(poly[i]![0], poly[i]![1]);
    }
  }
}

const POOL_CUTOUT_GLSL = /* glsl */ `
uniform vec2 uPoolCutoutPoints[${CUTOUT_POINT_CAPACITY}];
uniform int uPoolCutoutCounts[${MAX_POOL_CUTOUTS}];
bool pascalInsidePoolCutout(vec2 p) {
  for (int pool = 0; pool < ${MAX_POOL_CUTOUTS}; pool++) {
    int count = uPoolCutoutCounts[pool];
    if (count < 3) continue;
    bool inside = false;
    int base = pool * ${MAX_POOL_CUTOUT_POINTS};
    for (int i = 0; i < ${MAX_POOL_CUTOUT_POINTS}; i++) {
      if (i >= count) break;
      int j = i == 0 ? count - 1 : i - 1;
      vec2 a = uPoolCutoutPoints[base + i];
      vec2 b = uPoolCutoutPoints[base + j];
      if (((a.y > p.y) != (b.y > p.y)) &&
          (p.x < (b.x - a.x) * (p.y - a.y) / (b.y - a.y) + a.x)) inside = !inside;
    }
    if (inside) return true;
  }
  return false;
}
`;

/** 给地形材质注入轮廓裁剪（幂等，兼容已有 onBeforeCompile） */
export function installTerrainPoolCutout(terrain: THREE.Object3D): void {
  if (terrain.userData.poolCutoutInstalled === true) return;
  const material = (terrain as THREE.Mesh).material;
  if (!material) return;
  const materials = Array.isArray(material) ? material : [material];
  for (const mat of materials) {
    const prevCompile = mat.onBeforeCompile.bind(mat);
    const prevKey = mat.customProgramCacheKey.bind(mat);
    mat.onBeforeCompile = (shader, renderer) => {
      prevCompile(shader, renderer);
      shader.uniforms.uPoolCutoutPoints = terrainPoolCutoutUniforms.uPoolCutoutPoints;
      shader.uniforms.uPoolCutoutCounts = terrainPoolCutoutUniforms.uPoolCutoutCounts;
      shader.uniforms.uRiverBankMask = terrainRiverBankMaskUniform;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec2 vPoolCutoutPos;')
        .replace(
          '#include <begin_vertex>',
          '#include <begin_vertex>\nvPoolCutoutPos = (modelMatrix * vec4(position, 1.0)).xz;',
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>\nvarying vec2 vPoolCutoutPos;\n${POOL_CUTOUT_GLSL}`,
        )
        .replace(
          '#include <clipping_planes_fragment>',
          '#include <clipping_planes_fragment>\nif (pascalInsidePoolCutout(vPoolCutoutPos)) discard;',
        );
    };
    mat.customProgramCacheKey = () => `${prevKey()}-pascal-pool-cutout`;
    mat.needsUpdate = true;
  }
  terrain.userData.poolCutoutInstalled = true;
}

export function terrainSplatMaterial(opts: TerrainSplatOptions): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.95,
    metalness: 0,
  });
  const { textures } = opts;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.texGrass = { value: textures.grass };
    shader.uniforms.texRock = { value: textures.rock };
    shader.uniforms.texSand = { value: textures.sand };
    shader.uniforms.texRoad = { value: textures.road };
    shader.uniforms.texWater = { value: textures.water };
    shader.uniforms.texMask = { value: textures.mask };
    shader.uniforms.uTime = { value: 0 };
    shader.uniforms.uTerrainSize = { value: opts.terrainSize ?? TERRAIN_SIZE };
    const sand = opts.sandRange ?? SAND_RANGE;
    const rock = opts.rockRange ?? ROCK_RANGE;
    shader.uniforms.uSandRange = { value: new THREE.Vector2(sand[0], sand[1]) };
    shader.uniforms.uRockRange = { value: new THREE.Vector2(rock[0], rock[1]) };
    shader.uniforms.uWaterCustom = { value: opts.waterCustom ? 1 : 0 };
    shader.uniforms.uRiverBankMask = terrainRiverBankMaskUniform;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
      varying vec3 vTerrainPos;
      varying float vTerrainH;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
      vTerrainPos = position;
      vTerrainH = position.y;`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
      uniform sampler2D texGrass;
      uniform sampler2D texRock;
      uniform sampler2D texSand;
      uniform sampler2D texRoad;
      uniform sampler2D texWater;
      uniform sampler2D texMask;
      uniform float uTime;
      uniform float uTerrainSize;
      uniform vec2 uSandRange;
      uniform vec2 uRockRange;
      uniform float uWaterCustom;
      uniform sampler2D uRiverBankMask;
      varying vec3 vTerrainPos;
      varying float vTerrainH;`,
      )
      .replace(
        '#include <map_fragment>',
        `
      vec2 tp = vTerrainPos.xz;
      vec2 mUv = vec2(0.5 + tp.x / uTerrainSize, 0.5 - tp.y / uTerrainSize);

      // 1. 高度混合：草（常态）→ 沙（低洼）→ 岩（高处）
      // 河谷带抑制自动沙色，避免 1.56m 粗地形高度等值线在岸边咬出锯齿土色边
      vec3 splat = texture2D(texGrass, tp * 0.20).rgb;
      float bankMask = texture2D(uRiverBankMask, mUv).r;
      float sandW = (1.0 - smoothstep(uSandRange.x, uSandRange.y, vTerrainH)) * (1.0 - bankMask);
      splat = mix(splat, texture2D(texSand, tp * 0.45).rgb, sandW);
      float rockW = smoothstep(uRockRange.x, uRockRange.y, vTerrainH);
      splat = mix(splat, texture2D(texRock, tp * 0.16).rgb, rockW);
      // 提高草地/沙岩之间的层次，避免整片地面发灰
      splat = clamp((splat - 0.5) * 1.16 + 0.5, 0.0, 1.0);

      // 2. 遮罩：R 通道铺路，B 通道挖河（河压在路上面）
      vec4 mk = texture2D(texMask, mUv);
      splat = mix(splat, texture2D(texRoad, tp * 0.28).rgb, clamp(mk.r, 0.0, 1.0));

      float waterW = clamp(mk.b, 0.0, 1.0);
      if (waterW > 0.002) {
        // 两层不同速度 / 比例的水纹叠加，看起来像缓慢流动的水面
        vec2 wUv = tp * 0.30 + vec2(uTime * 0.020, uTime * 0.008);
        vec3 w1 = texture2D(texWater, wUv).rgb;
        vec3 w2 = texture2D(texWater, wUv * 1.7 + vec2(0.37, 0.11)).rgb;
        vec3 wcol = mix(vec3(0.055, 0.115, 0.145), (w1 + w2) * 0.5, mix(0.85, 1.0, uWaterCustom));
        splat = mix(splat, wcol, waterW * 0.9);
      }

      diffuseColor.rgb *= splat;
    `,
      );

    if (opts.onShader) opts.onShader(shader as unknown as TerrainSplatShaderLike);
  };
  return mat;
}

/* ---------------------------------------------------------
   入口
   --------------------------------------------------------- */

export function buildTerrain(params: BuildTerrainParams = {}): THREE.Object3D {
  const geo = params.geometry ?? createTerrainGeometry(params.heights);
  if (params.geometry && params.heights) applyTerrainHeights(geo, params.heights);

  let material = params.material;
  if (!material) {
    if (params.splat) {
      material = terrainSplatMaterial({
        textures: params.splat,
        waterCustom: params.waterCustom,
        onShader: params.onSplatShader,
      });
    } else {
      applyTerrainColors(geo);
      material = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        roughness: 0.95,
        metalness: 0,
        vertexColors: true,
      });
    }
  }

  const mesh = new THREE.Mesh(geo, material);
  mesh.name = 'terrain';
  mesh.receiveShadow = true;
  mesh.userData.isTerrain = true;
  installTerrainPoolCutout(mesh);
  return mesh;
}
