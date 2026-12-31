/**
 * 按用户雕刻的真实地形生成原版冰川河卵石与河水（不含山体、不含程序随机数高度场）。
 *
 * 高度场 = 用户雕刻后的 terrainHeights（129×129）烘焙成的浮点纹理；
 * 卵石   = 原版 terrainFrag(COMMON) 的卵石着色，按雕刻掩码裁剪；
 * 河水   = 原版 waterFrag(COMMON) 的折射 / 焦散 / 岩粉青绿 / 泡沫，按掩码与真实水深裁剪。
 */
import * as THREE from 'three';
import { U, withU, COMMON, mulberry32 } from './core.js';
import * as SH from './shaders.js';
import { poolSharedUniforms } from '../../pascalWater/poolWaterEffect';
import { flowDirFromAngle, waterFragWithFlow } from './flowDirection.js';
import { waterFragWithUnderwater } from './underwaterView.js';

const TERRAIN_SIZE = 200;
const TERRAIN_SEG = 128;
const TERRAIN_COLS = TERRAIN_SEG + 1;
const TEX_RES = 256;
// 原版 regionMask 在 max|uv-0.5| = 0.44 处开始渐隐；让 0.44 覆盖整个地形边界
const REG_HALF = TERRAIN_SIZE / 1.76;
const OUTPUT_TAIL = '\n#include <tonemapping_fragment>\n#include <colorspace_fragment>\n';
const withOutput = (src) => src.replace(/\}\s*$/, OUTPUT_TAIL + '}');
const MASK_DECL = 'uniform sampler2D uSculptMask;\n';
const MASK_CLIP = `
  float _rMask = texture2D(uSculptMask, clamp(mapUV(uRegFine, vWp.xz), 0.0, 1.0)).r;
  if (_rMask < 0.02) discard;
`;
/**
 * 河岸沙滩亮度校准：原版湿带把沙砾反照率压到 0.5 倍，近景 AO 再压 0.3~0.5，
 * 岸滩从 0.30~0.40 塌到约 0.10~0.15；原版草地同属暗色反照率所以不显突兀，
 * 而场景草地是 PBR 亮绿，反差被放大。这里只抬岸滩反照率、放缓湿带与 AO 压暗，
 * 不改 shaders.js，也不动水面光照。
 */
const withShoreLight = (src) => src
  .replace(
    'vec3 siltCol = mix(vec3(0.30, 0.255, 0.205), vec3(0.40, 0.36, 0.30), vnoise(uvw*7.0));',
    'vec3 siltCol = mix(vec3(0.32, 0.275, 0.22), vec3(0.42, 0.38, 0.315), vnoise(uvw*7.0));',
  )
  .replace('alb *= 1.0 - 0.5*wetM;', 'alb *= 1.0 - 0.40*wetM;')
  .replace(
    'float ao = 1.0 - 0.30*cracks*nearW - 0.20*(1.0 - peb)*nearW*siltM;',
    'float ao = 1.0 - 0.25*cracks*nearW - 0.17*(1.0 - peb)*nearW*siltM;',
  );

function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }

/** 双线性采样 129×129 高度图 */
function sampleHeight(heights, x, z) {
  const spacing = TERRAIN_SIZE / TERRAIN_SEG;
  const fx = clamp((x + TERRAIN_SIZE / 2) / spacing, 0, TERRAIN_SEG - 1e-5);
  const fz = clamp((z + TERRAIN_SIZE / 2) / spacing, 0, TERRAIN_SEG - 1e-5);
  const ix = Math.floor(fx), iz = Math.floor(fz);
  const tx = fx - ix, tz = fz - iz;
  const a = heights[iz * TERRAIN_COLS + ix];
  const b = heights[iz * TERRAIN_COLS + ix + 1];
  const c = heights[(iz + 1) * TERRAIN_COLS + ix];
  const d = heights[(iz + 1) * TERRAIN_COLS + ix + 1];
  return a * (1 - tx) * (1 - tz) + b * tx * (1 - tz) + c * (1 - tx) * tz + d * tx * tz;
}

/** 双线性采样雕刻掩码 */
function sampleMask(mask, x, z) {
  const spacing = TERRAIN_SIZE / TERRAIN_SEG;
  const fx = clamp((x + TERRAIN_SIZE / 2) / spacing, 0, TERRAIN_SEG - 1e-5);
  const fz = clamp((z + TERRAIN_SIZE / 2) / spacing, 0, TERRAIN_SEG - 1e-5);
  const ix = Math.floor(fx), iz = Math.floor(fz);
  const tx = fx - ix, tz = fz - iz;
  const a = mask[iz * TERRAIN_COLS + ix] / 255;
  const b = mask[iz * TERRAIN_COLS + ix + 1] / 255;
  const c = mask[(iz + 1) * TERRAIN_COLS + ix] / 255;
  const d = mask[(iz + 1) * TERRAIN_COLS + ix + 1] / 255;
  return a * (1 - tx) * (1 - tz) + b * tx * (1 - tz) + c * (1 - tx) * tz + d * tx * tz;
}

/** 把雕刻后的地形烘焙为原版 COMMON 使用的 RGBA 浮点高度纹理（G=1 → 无晨昏山体阴影） */
function bakeHeightTexture(heights) {
  const data = new Float32Array(TEX_RES * TEX_RES * 4);
  for (let j = 0; j < TEX_RES; j += 1) {
    const v = (j + 0.5) / TEX_RES;
    const wz = (v - 0.5) * 2 * REG_HALF;
    for (let i = 0; i < TEX_RES; i += 1) {
      const u = (i + 0.5) / TEX_RES;
      const wx = (u - 0.5) * 2 * REG_HALF;
      const o = (j * TEX_RES + i) * 4;
      data[o] = sampleHeight(heights, wx, wz);
      data[o + 1] = 1;
      data[o + 2] = 1;
      data[o + 3] = 1;
    }
  }
  const tex = new THREE.DataTexture(data, TEX_RES, TEX_RES, THREE.RGBAFormat, THREE.FloatType);
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

function bakeMaskTexture(mask) {
  const data = new Uint8Array(TEX_RES * TEX_RES * 4);
  for (let j = 0; j < TEX_RES; j += 1) {
    const v = (j + 0.5) / TEX_RES;
    const wz = (v - 0.5) * 2 * REG_HALF;
    for (let i = 0; i < TEX_RES; i += 1) {
      const u = (i + 0.5) / TEX_RES;
      const wx = (u - 0.5) * 2 * REG_HALF;
      const o = (j * TEX_RES + i) * 4;
      const m = Math.round(clamp(sampleMask(mask, wx, wz), 0, 1) * 255);
      data[o] = m;
      data[o + 1] = m;
      data[o + 2] = m;
      data[o + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, TEX_RES, TEX_RES, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

/**
 * @param {object} opts
 * @param {import('../pascalWater/types').PascalRiver} opts.river
 * @param {ArrayLike<number>} opts.heights 雕刻后的场景地形高度
 * @param {Uint8Array} opts.mask 雕刻卵石 / 水面掩码（129×129）
 * @param {number} opts.waterLevel 水面标高
 * @param {THREE.Scene} opts.scene
 * @param {THREE.Texture|null} opts.refractionTexture
 * @param {{value: THREE.Vector2}} opts.resolution
 */
export function buildSculptRiver({ river, heights, mask, waterLevel, scene, refractionTexture, resolution }) {
  const reg = new THREE.Vector3(0, 0, REG_HALF);
  const texHeight = bakeHeightTexture(heights);
  const texMask = bakeMaskTexture(mask);

  const riverU = withU({
    uMapCoarse: { value: texHeight },
    uMapFine: { value: texHeight },
    uRegCoarse: { value: reg },
    uRegFine: { value: reg },
    uWaterY: { value: waterLevel },
    uSculptMask: { value: texMask },
    uFlowDir: { value: flowDirFromAngle(river.flowDirection) },
  });

  // 雕刻区 AABB（仅覆盖掩码非零范围 + 2 米）
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  const spacing = TERRAIN_SIZE / TERRAIN_SEG;
  for (let iz = 0; iz <= TERRAIN_SEG; iz += 1) {
    const wz = -TERRAIN_SIZE / 2 + iz * spacing;
    for (let ix = 0; ix <= TERRAIN_SEG; ix += 1) {
      if (mask[iz * TERRAIN_COLS + ix] <= 2) continue;
      const wx = -TERRAIN_SIZE / 2 + ix * spacing;
      minX = Math.min(minX, wx); maxX = Math.max(maxX, wx);
      minZ = Math.min(minZ, wz); maxZ = Math.max(maxZ, wz);
    }
  }
  if (!Number.isFinite(minX)) {
    minX = -2; maxX = 2; minZ = -2; maxZ = 2;
  }
  minX = Math.max(-TERRAIN_SIZE / 2, minX - 2);
  maxX = Math.min(TERRAIN_SIZE / 2, maxX + 2);
  minZ = Math.max(-TERRAIN_SIZE / 2, minZ - 2);
  maxZ = Math.min(TERRAIN_SIZE / 2, maxZ + 2);

  // 卵石河床覆盖层：贴合用户雕刻后的地形，原版 terrainFrag 卵石着色，按掩码裁剪
  const vn = TERRAIN_COLS;
  const pos = new Float32Array(vn * vn * 3);
  let k = 0;
  for (let iz = 0; iz <= TERRAIN_SEG; iz += 1) {
    const wz = -TERRAIN_SIZE / 2 + iz * spacing;
    for (let ix = 0; ix <= TERRAIN_SEG; ix += 1) {
      const wx = -TERRAIN_SIZE / 2 + ix * spacing;
      pos[k++] = wx;
      pos[k++] = heights[iz * TERRAIN_COLS + ix] + 0.025;
      pos[k++] = wz;
    }
  }
  const idx = new Uint32Array(TERRAIN_SEG * TERRAIN_SEG * 6);
  let q = 0;
  for (let iz = 0; iz < TERRAIN_SEG; iz += 1) for (let ix = 0; ix < TERRAIN_SEG; ix += 1) {
    const a = iz * vn + ix, b = a + 1, c = a + vn, d = c + 1;
    idx[q++] = a; idx[q++] = c; idx[q++] = b;
    idx[q++] = b; idx[q++] = c; idx[q++] = d;
  }
  const terrainGeo = new THREE.BufferGeometry();
  terrainGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  terrainGeo.setIndex(new THREE.BufferAttribute(idx, 1));
  terrainGeo.computeVertexNormals();
  const terrainMat = new THREE.ShaderMaterial({
    uniforms: Object.assign({}, riverU, {
      uTrackA: { value: new THREE.Vector2(1e6, 1e6) },
      uTrackB: { value: new THREE.Vector2(1e6, 1e6) },
    }),
    vertexShader: MASK_DECL + SH.terrainVert,
    fragmentShader: withOutput(
      MASK_DECL + withShoreLight(SH.terrainFrag(COMMON)).replace('void main(){', 'void main(){' + MASK_CLIP),
    ),
  });
  const terrain = new THREE.Mesh(terrainGeo, terrainMat);
  terrain.name = 'river-bed-fine';
  terrainMat.polygonOffset = true;
  terrainMat.polygonOffsetFactor = -1;
  terrainMat.polygonOffsetUnits = -1;
  terrain.frustumCulled = false;
  terrain.renderOrder = 1;

  // 水面：位于雕刻区 AABB 上的水平面，原版 waterFrag 按真实水深决定折射 / 泡沫 / 青绿吸收
  const nx = clamp(Math.round((maxX - minX) / 0.8), 8, 200);
  const nz = clamp(Math.round((maxZ - minZ) / 0.8), 8, 200);
  const wv = (nx + 1) * (nz + 1);
  const wpos = new Float32Array(wv * 3);
  let wk = 0;
  for (let j = 0; j <= nz; j += 1) {
    const wz = minZ + (maxZ - minZ) * j / nz;
    for (let i = 0; i <= nx; i += 1) {
      const wx = minX + (maxX - minX) * i / nx;
      wpos[wk++] = wx;
      wpos[wk++] = waterLevel;
      wpos[wk++] = wz;
    }
  }
  const widx = new Uint32Array(nx * nz * 6);
  let wq = 0;
  for (let j = 0; j < nz; j += 1) for (let i = 0; i < nx; i += 1) {
    const a = j * (nx + 1) + i, b = a + 1, c = a + nx + 1, d = c + 1;
    widx[wq++] = a; widx[wq++] = c; widx[wq++] = b;
    widx[wq++] = b; widx[wq++] = c; widx[wq++] = d;
  }
  const waterGeo = new THREE.BufferGeometry();
  waterGeo.setAttribute('position', new THREE.BufferAttribute(wpos, 3));
  waterGeo.setIndex(new THREE.BufferAttribute(widx, 1));
  waterGeo.computeVertexNormals();
  const waterMat = new THREE.ShaderMaterial({
    uniforms: Object.assign({}, riverU, {
      tRefr: { value: refractionTexture },
      uResolution: resolution,
      uDepthTex: poolSharedUniforms.uDepthTex,
      uViewProj: poolSharedUniforms.uViewProj,
      uUnderwaterTransparency: poolSharedUniforms.uUnderwaterTransparency,
    }),
    vertexShader: MASK_DECL + SH.waterVert,
    fragmentShader: withOutput(
      MASK_DECL + waterFragWithUnderwater(waterFragWithFlow(SH.waterFrag(COMMON))).replace(
        'void main(){',
        'void main(){' + MASK_CLIP + '  if (uWaterY - groundH(vWp.xz) <= 0.01) discard;\n',
      ),
    ),
    side: THREE.DoubleSide,
    transparent: true,
    depthWrite: false,
  });
  const water = new THREE.Mesh(waterGeo, waterMat);
  water.name = 'river-water-glacial';
  water.frustumCulled = false;
  water.renderOrder = 2;

  // 原版 9000 个实例化 3D 卵石（岩石几何 + rockVert/rockFrag），按原版每平方米密度
  // 沿雕刻掩码分布在水下与近岸；高度取自雕刻后的真实地形。
  const ORIG_PEBBLE_COUNT = 9000;
  // 原版 9000 颗并非均匀铺满 70m 半径圆，而是落在水位 -0.7..+1.6 的有效岸带；
  // 按有效岸带面积换算密度，使雕刻岸边的卵石覆盖度与原版一致。
  const ORIG_SHORE_AREA = Math.PI * 70 * 70 * 0.33;
  const area = (maxX - minX) * (maxZ - minZ);
  const targetCount = clamp(Math.round(ORIG_PEBBLE_COUNT * area / ORIG_SHORE_AREA), 80, ORIG_PEBBLE_COUNT);
  const baseGeo = new THREE.IcosahedronGeometry(1, 1);
  const pebbleGeo = new THREE.InstancedBufferGeometry();
  pebbleGeo.index = baseGeo.index;
  pebbleGeo.attributes = baseGeo.attributes;
  pebbleGeo.instanceCount = targetCount;
  const offsets = new Float32Array(targetCount * 3);
  const params = new Float32Array(targetCount * 4);
  pebbleGeo.setAttribute('aOffset', new THREE.InstancedBufferAttribute(offsets, 3));
  pebbleGeo.setAttribute('aParam', new THREE.InstancedBufferAttribute(params, 4));

  const slopeAt = (x, z) => {
    const e = 0.6;
    const dx = (sampleHeight(heights, x + e, z) - sampleHeight(heights, x - e, z)) / (2 * e);
    const dz = (sampleHeight(heights, x, z + e) - sampleHeight(heights, x, z - e)) / (2 * e);
    return Math.hypot(dx, dz);
  };
  const prng = mulberry32(555); // 与原版 pebbles 相同的随机种子
  let n = 0;
  for (let tries = 0; n < targetCount && tries < targetCount * 16; tries += 1) {
    const x = minX + prng() * (maxX - minX);
    const z = minZ + prng() * (maxZ - minZ);
    if (sampleMask(mask, x, z) < 0.15) continue;
    const y = sampleHeight(heights, x, z);
    if (y < waterLevel - 0.7 || y > waterLevel + 1.6) continue;
    if (slopeAt(x, z) > 0.5) continue;
    const s = 0.02 + Math.pow(prng(), 2.5) * 0.10;
    offsets[n * 3] = x;
    offsets[n * 3 + 1] = y + s * 0.25;
    offsets[n * 3 + 2] = z;
    params[n * 4] = s;
    params[n * 4 + 1] = prng() * Math.PI * 2;
    params[n * 4 + 2] = prng() * 100;
    params[n * 4 + 3] = 0.45 + prng() * 0.35;
    n += 1;
  }
  pebbleGeo.instanceCount = n;
  const pebbleMat = new THREE.ShaderMaterial({
    uniforms: Object.assign({}, riverU),
    vertexShader: SH.rockVert(COMMON, false),
    fragmentShader: withOutput(SH.rockFrag(COMMON)),
  });
  const pebbles = new THREE.Mesh(pebbleGeo, pebbleMat);
  pebbles.name = 'river-pebbles-glacial';
  pebbles.frustumCulled = false;
  pebbles.renderOrder = 1;
  pebbles.raycast = () => {};

  const group = new THREE.Group();
  group.name = `glacial-river-${river.id}`;
  group.userData['waterKind'] = 'river';
  group.userData['waterId'] = river.id;
  group.add(terrain, pebbles, water);
  let root = scene.getObjectByName('glacial-river-root');
  if (!root) {
    root = new THREE.Group();
    root.name = 'glacial-river-root';
    scene.add(root);
  }
  root.add(group);

  return {
    id: river.id,
    group, terrain, pebbles, water, U: riverU, waterY: waterLevel,
    dispose() {
      group.parent?.remove(group);
      terrainGeo.dispose(); terrainMat.dispose();
      pebbleGeo.dispose(); pebbleMat.dispose();
      waterGeo.dispose(); waterMat.dispose();
      texHeight.dispose(); texMask.dispose();
    },
  };
}
