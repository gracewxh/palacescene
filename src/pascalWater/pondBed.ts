/**
 * 天然湖水面下的自动贴合贴面：
 * 依据 Pascal 水面三角形（水位处精确裁剪）与地形高度场生成水下地形覆盖层，
 * 提供「水草淤泥 / 鹅卵石 / 细沙」三种程序化无缝贴图与轻微水下焦散。
 */
import * as THREE from 'three';
import { PASCAL_CAUSTICS_GLSL, poolSharedUniforms } from './poolWaterEffect';
import { getLakePebbleTexture, getPondSandTexture, getPondWeedTexture } from './lakeTextures';
import { WATER_PRESET_TEXTURES, loadWaterTexture, resolveWaterSettings } from './poolPresets';
import { surfaceHeightAt } from './pondBasin';
import type { PascalTerrainField, PondSurface } from './types';

export type PondBedStyle = 'weed' | 'pebble' | 'sand';

export const POND_BED_STYLE_LABELS: Record<PondBedStyle, string> = {
  weed: '水草',
  pebble: '卵石',
  sand: '细沙',
};

/** 略高于地形三角面，避免深度冲突；不会改变真实地形高度与漫游采样 */
export const POND_BED_LIFT = 0.045;

/**
 * 从水位裁剪后的水面三角形构建贴合地形的水下贴面：
 * - 顶点高程取 surfaceHeightAt（与地形三角划分同源）+ POND_BED_LIFT；
 * - aDepth 为顶点水深，aShoreFade 让岸线淡入地形青草，不产生硬边。
 */
export function buildPondBedGeometry(
  surface: PondSurface,
  terrain: PascalTerrainField,
  shoreDistances: ArrayLike<number>,
): THREE.BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const depths: number[] = [];
  const fades: number[] = [];
  const normals: number[] = [];
  const smoothstep = (e0: number, e1: number, x: number): number => {
    const t = Math.max(0, Math.min(1, (x - e0) / Math.max(1e-6, e1 - e0)));
    return t * t * (3 - 2 * t);
  };
  const push = (index: number): void => {
    const offset = index * 3;
    const x = surface.positions[offset] ?? 0;
    const z = surface.positions[offset + 2] ?? 0;
    const y = surfaceHeightAt(terrain, x, z) + POND_BED_LIFT;
    const depth = Math.max(0, surface.depths[index] ?? 0);
    const shore = shoreDistances[index] ?? 0;
    positions.push(x, y, z);
    uvs.push(x * 0.36, z * 0.36);
    depths.push(depth);
    fades.push(Math.min(smoothstep(0.01, 0.32, depth), smoothstep(0.02, 0.42, shore)));
    normals.push(0, 1, 0);
  };
  for (let tri = 0; tri + 2 < surface.depths.length; tri += 3) {
    const ax = surface.positions[tri * 3] ?? 0;
    const az = surface.positions[tri * 3 + 2] ?? 0;
    const bx = surface.positions[(tri + 1) * 3] ?? 0;
    const bz = surface.positions[(tri + 1) * 3 + 2] ?? 0;
    const cx = surface.positions[(tri + 2) * 3] ?? 0;
    const cz = surface.positions[(tri + 2) * 3 + 2] ?? 0;
    // XZ 平面 cross < 0 对应 3D 法线 +Y（朝上）
    const cross = (bx - ax) * (cz - az) - (bz - az) * (cx - ax);
    const order = cross < 0 ? [tri, tri + 1, tri + 2] : [tri, tri + 2, tri + 1];
    for (const index of order) push(index);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('aDepth', new THREE.Float32BufferAttribute(depths, 1));
  geo.setAttribute('aShoreFade', new THREE.Float32BufferAttribute(fades, 1));
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

function bedTexture(style: PondBedStyle): THREE.Texture {
  if (style === 'pebble') return getLakePebbleTexture();
  if (style === 'sand') return getPondSandTexture();
  return getPondWeedTexture();
}

/** 天然湖水底材质：与地形共享受光/阴影，叠加 Pascal 焦散与岸线淡出 */
export function createPondBedMaterial(style: PondBedStyle = 'weed'): THREE.MeshStandardMaterial {
  const water = resolveWaterSettings('crystal-clear');
  const tex = WATER_PRESET_TEXTURES[water.waterPreset] ?? WATER_PRESET_TEXTURES['crystal-clear'];
  const material = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.94,
    metalness: 0,
    transparent: true,
    depthWrite: true,
    side: THREE.FrontSide,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -2,
  });
  material.name = `pascal-pond-bed-${style}`;
  const uniforms = {
    uBedTex: { value: bedTexture(style) },
    uBedTint: {
      value: new THREE.Color(style === 'sand' ? '#d8cfb4' : style === 'pebble' ? '#dfe4dd' : '#c8d2bd'),
    },
    uLinerTime: poolSharedUniforms.uTime,
    uCausticTex: { value: loadWaterTexture(tex.caustic) },
    uDistortionTex: { value: loadWaterTexture(tex.distortion) },
    uCausticsStrength: { value: water.causticsStrength },
    uCausticsScale: { value: water.causticsScale },
    uCausticsSpeed: { value: water.causticsSpeed },
  };
  material.userData.pondBedUniforms = uniforms;

  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
attribute float aDepth;
attribute float aShoreFade;
varying float vDepth;
varying float vShoreFade;
varying vec2 vBedUv;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
vDepth = aDepth;
vShoreFade = aShoreFade;
vBedUv = uv;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform sampler2D uBedTex;
uniform vec3 uBedTint;
varying float vDepth;
varying float vShoreFade;
varying vec2 vBedUv;
${PASCAL_CAUSTICS_GLSL}`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
  vec3 bed = texture2D(uBedTex, vBedUv).rgb * uBedTint;
  float deeper = smoothstep(0.08, 0.9, vDepth);
  bed *= mix(1.08, 0.88, deeper);
  float caustic = pascalCausticsAt(vBedUv * 0.55) * smoothstep(0.02, 0.25, vDepth) * 0.34;
  diffuseColor.rgb = bed + vec3(caustic);
  diffuseColor.a *= vShoreFade;`,
      );
  };
  material.customProgramCacheKey = () => `pascal-pond-bed-v1-${style}`;
  return material;
}
