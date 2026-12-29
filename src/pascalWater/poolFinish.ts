/**
 * Pascal `@pascal-app/plugin-pool` 池底 / 池壁瓷砖衬里材质与自然湖式卵石湖底材质：
 * `design/pool-finish-surface.ts` 的 6 类程序化表面 + `shader/water-effect.ts:causticsAt`
 * 的双滚动焦散（焦散只画在池衬，绝不画在水面）。
 */
import * as THREE from 'three';
import {
  POOL_FINISH_SETTINGS,
  WATER_PRESET_TEXTURES,
  loadWaterTexture,
  resolveWaterSettings,
} from './poolPresets';
import { PASCAL_CAUSTICS_GLSL, poolSharedUniforms } from './poolWaterEffect';
import { getLakeGrassTexture, getLakePebbleTexture } from './lakeTextures';
import type { PoolFinish, WaterPreset } from './types';

function roughnessFor(kind: string): number {
  if (kind === 'mosaic') return 0.38;
  if (kind === 'glass') return 0.28;
  if (kind === 'polished') return 0.46;
  if (kind === 'solid') return 0.72;
  return 0.78;
}

export function createPoolLinerMaterial(
  finishId: PoolFinish,
  preset: WaterPreset,
  overrides?: Partial<Record<string, number | string>>,
): THREE.MeshStandardMaterial {
  const finish = POOL_FINISH_SETTINGS[finishId] ?? POOL_FINISH_SETTINGS['light-mosaic'];
  const water = resolveWaterSettings(preset, overrides);
  const tex = WATER_PRESET_TEXTURES[water.waterPreset] ?? WATER_PRESET_TEXTURES['crystal-clear'];
  const material = new THREE.MeshStandardMaterial({
    color: new THREE.Color(finish.base),
    metalness: 0,
    roughness: roughnessFor(finish.kind),
    side: THREE.DoubleSide,
  });
  material.name = `pool-interior-${finishId}`;

  const uniforms = {
    uLinerTime: poolSharedUniforms.uTime,
    uCausticTex: { value: loadWaterTexture(tex.caustic) },
    uDistortionTex: { value: loadWaterTexture(tex.distortion) },
    uCausticsStrength: { value: water.causticsStrength },
    uCausticsScale: { value: water.causticsScale },
    uCausticsSpeed: { value: water.causticsSpeed },
    uFinishBase: { value: new THREE.Color(finish.base) },
    uFinishAccent: { value: new THREE.Color(finish.accent) },
    uFinishHighlight: { value: new THREE.Color(finish.highlight) },
    uFinishGrout: { value: new THREE.Color(finish.grout) },
    uFinishScale: { value: finish.scale },
    uFinishContrast: { value: finish.contrast },
    uFinishSparkle: { value: finish.sparkle },
  };
  material.userData.poolUniforms = uniforms;
  material.userData.poolFinishKind = finish.kind;

  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
attribute vec2 aPoolUv;
varying vec2 vPoolUv;
varying vec3 vPoolLocalPos;
varying vec3 vPoolLocalNormal;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
vPoolUv = aPoolUv;
vPoolLocalPos = position;
vPoolLocalNormal = normal;`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform vec3 uFinishBase;
uniform vec3 uFinishAccent;
uniform vec3 uFinishHighlight;
uniform vec3 uFinishGrout;
uniform float uFinishScale;
uniform float uFinishContrast;
uniform float uFinishSparkle;
varying vec2 vPoolUv;
varying vec3 vPoolLocalPos;
varying vec3 vPoolLocalNormal;
${PASCAL_CAUSTICS_GLSL}`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
  vec3 pAbsNormal = abs(vPoolLocalNormal);
  float pIsFloor = step(0.65, pAbsNormal.y);
  float pWallU = pAbsNormal.x > pAbsNormal.z ? vPoolLocalPos.z : vPoolLocalPos.x;
  float pSourceU = mix(pWallU, vPoolLocalPos.x, pIsFloor);
  float pSourceV = mix(vPoolLocalPos.y, vPoolLocalPos.z, pIsFloor);
  vec3 pSurface = uFinishBase;
  ${finishKindGLSL(finish.kind)}
  float pUnderwater = smoothstep(0.04, 0.35, -vPoolLocalPos.y);
  float pCaustic = pascalCausticsAt(vPoolUv) * pUnderwater * 0.5;
  diffuseColor.rgb = pSurface + vec3(pCaustic);
`,
      );
  };
  material.customProgramCacheKey = () => `pascal-pool-liner-v1-${finishId}-${preset}`;
  return material;
}

/** 自然湖式池底：鹅卵石湖底 + 岸边青草 + 水下焦散，边缘淡出与地形无缝衔接 */
export function createLakeBedMaterial(
  finishId: PoolFinish,
  preset: WaterPreset,
  overrides?: Partial<Record<string, number | string>>,
): THREE.MeshStandardMaterial {
  const finish = POOL_FINISH_SETTINGS[finishId] ?? POOL_FINISH_SETTINGS['natural-pebble-aqua'];
  const water = resolveWaterSettings(preset, overrides);
  const tex = WATER_PRESET_TEXTURES[water.waterPreset] ?? WATER_PRESET_TEXTURES['crystal-clear'];
  const material = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.92,
    metalness: 0,
    transparent: true,
    depthWrite: true,
    side: THREE.FrontSide,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -2,
  });
  material.name = `pascal-lake-bed-${finishId}`;
  const uniforms = {
    uPebbleTex: { value: getLakePebbleTexture() },
    uGrassTex: { value: getLakeGrassTexture() },
    // 鹅卵石自带多色卵石纹理， tint 只做轻微色调倾向，避免深色乘算掩掉卵石细节
    uPebbleTint: {
      value: new THREE.Color(finish.base).lerp(new THREE.Color(0xffffff), finish.kind === 'pebble' ? 0.72 : 0.25),
    },
    uLinerTime: poolSharedUniforms.uTime,
    uCausticTex: { value: loadWaterTexture(tex.caustic) },
    uDistortionTex: { value: loadWaterTexture(tex.distortion) },
    uCausticsStrength: { value: water.causticsStrength },
    uCausticsScale: { value: water.causticsScale },
    uCausticsSpeed: { value: water.causticsSpeed },
    uWaterY: { value: -0.12 },
  };
  material.userData.poolUniforms = uniforms;

  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
attribute float aShore;
attribute float aEdgeFade;
attribute vec2 aPoolUv;
varying float vShore;
varying float vEdgeFade;
varying vec2 vPoolUv;
varying vec2 vLakeUv;
varying vec3 vLakePos;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
vShore = aShore;
vEdgeFade = aEdgeFade;
vPoolUv = aPoolUv;
vLakeUv = uv;
vLakePos = position;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform sampler2D uPebbleTex;
uniform sampler2D uGrassTex;
uniform vec3 uPebbleTint;
uniform float uWaterY;
varying float vShore;
varying float vEdgeFade;
varying vec2 vPoolUv;
varying vec2 vLakeUv;
varying vec3 vLakePos;
${PASCAL_CAUSTICS_GLSL}`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
  vec3 pebble = texture2D(uPebbleTex, vLakeUv).rgb;
  pebble = mix(pebble, pebble * uPebbleTint * 1.45, 0.32);
  vec3 grass = texture2D(uGrassTex, vLakeUv * 0.2353).rgb;
  float grassW = 1.0 - smoothstep(0.04, 0.46, vShore);
  float submerged = smoothstep(0.02, 0.32, uWaterY - vLakePos.y);
  vec3 bed = mix(pebble, grass, grassW);
  bed *= mix(1.0, 0.76, grassW * submerged);
  float caustic = pascalCausticsAt(vPoolUv * 2.4) * submerged * 0.42;
  diffuseColor.rgb = bed + vec3(caustic);
  diffuseColor.a *= vEdgeFade;`,
      );
  };
  material.customProgramCacheKey = () => `pascal-lake-bed-v1-${finishId}-${preset}`;
  return material;
}

/** Pascal `createPoolFinishSurface` 逐公式 GLSL 等价 */
function finishKindGLSL(kind: string): string {
  if (kind === 'mosaic') {
    return /* glsl */ `
  float pTileU = pSourceU * uFinishScale + sin(pSourceV * 2.8) * 0.035;
  float pTileV = pSourceV * uFinishScale + sin(pSourceU * 2.4) * 0.035;
  float pCellU = floor(pTileU);
  float pCellV = floor(pTileV);
  float pWithinU = fract(pTileU);
  float pWithinV = fract(pTileV);
  float pEdgeU = min(pWithinU, 1.0 - pWithinU);
  float pEdgeV = min(pWithinV, 1.0 - pWithinV);
  float pTileMask = smoothstep(0.035, 0.07, min(pEdgeU, pEdgeV));
  float pVariation = fract(sin(pCellU * 12.9898 + pCellV * 78.233) * 43758.5453);
  pSurface = mix(uFinishGrout, mix(uFinishAccent, uFinishHighlight, pVariation), pTileMask);`;
  }
  if (kind === 'solid') return '';
  return /* glsl */ `
  float pGrain = (sin(pSourceU * uFinishScale * 1.7) + sin(pSourceV * uFinishScale * 2.1)) * 0.25 + 0.5;
  float pSpeckle = fract(sin(pSourceU * uFinishScale * 17.13 + pSourceV * uFinishScale * 23.71) * 43758.5453);
  float pThreshold = ${kind === 'pebble' ? '0.68' : '0.78'};
  float pSize = ${kind === 'pebble' ? '0.14' : '0.07'};
  float pAggregate = smoothstep(pThreshold, pThreshold + pSize, pSpeckle);
  vec3 pBlended = mix(uFinishBase, uFinishAccent, pAggregate * uFinishContrast);
  pSurface = mix(pBlended, uFinishHighlight, pGrain * 0.08);
  if (uFinishSparkle > 0.0) {
    pSurface += uFinishHighlight * (smoothstep(0.93, 0.985, pSpeckle) * uFinishSparkle);
  }`;
}
