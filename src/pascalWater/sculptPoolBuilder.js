/**
 * 按用户雕刻的真实地形生成人工湖：Pascal 波动水面 + 湖边湿地岸带 + 芦苇簇。
 * 与河流雕刻同源：高度场来自 129×129 雕刻地形烘焙，不使用任何参数化池形或随机数高度场。
 */
import * as THREE from 'three';
import { COMMON, U, mulberry32, withU } from '../river/glacial/core.js';
import * as SH from '../river/glacial/shaders.js';
import { createPoolWaterMaterial } from './poolWaterEffect';
import { mapLakeOceanToPool } from './oceanLakeParams';

const TERRAIN_SIZE = 200;
const TERRAIN_SEG = 128;
const TERRAIN_COLS = TERRAIN_SEG + 1;
const TEX_RES = 256;
const REG_HALF = TERRAIN_SIZE / 1.76;
const OUTPUT_TAIL = '\n#include <tonemapping_fragment>\n#include <colorspace_fragment>\n';
const withOutput = (src) => src.replace(/\}\s*$/, OUTPUT_TAIL + '}');
const MASK_DECL = 'uniform sampler2D uSculptMask;\n';
const MASK_CLIP = `
  float _rMask = texture2D(uSculptMask, clamp(mapUV(uRegFine, vWp.xz), 0.0, 1.0)).r;
  if (_rMask < 0.02) discard;
`;

/** 湖边湿地：把原版 silt / 苔藓 / 湿带调成泥炭淤泥、苔藓与浅水草，取代沙滩卵石 */
const withWetland = (src) => src
  .replace(
    'float siltM  = (1.0 - smoothstep(0.045, 0.11, slope)) * (1.0 - smoothstep(0.9, 2.0, relH));',
    'float siltM  = (1.0 - smoothstep(0.045, 0.11, slope)) * (1.0 - smoothstep(1.3, 2.4, relH));',
  )
  .replace(
    'vec3 siltCol = mix(vec3(0.30, 0.255, 0.205), vec3(0.40, 0.36, 0.30), vnoise(uvw*7.0));',
    `vec3 siltCol = mix(vec3(0.060, 0.056, 0.038), vec3(0.120, 0.108, 0.072), vnoise(uvw*6.0));
  float marshPatch = smoothstep(0.48, 0.78, vnoise(uvw*2.4 + vec2(0.0, 1.7)));
  siltCol = mix(siltCol, vec3(0.045, 0.095, 0.035), marshPatch*0.55);`,
  )
  .replace(
    'float mossM = smoothstep(1.2, 0.3, relH) * smoothstep(0.62, 0.82, fbm(uvw*0.9 + 4.0)) * (1.0 - siltM*0.6);',
    'float mossM = smoothstep(1.75, 0.15, relH) * smoothstep(0.40, 0.70, fbm(uvw*0.9 + 4.0)) * (1.0 - siltM*0.15);',
  )
  .replace('vec3 mossCol = vec3(0.075, 0.16, 0.055);', 'vec3 mossCol = vec3(0.052, 0.115, 0.040);')
  .replace('alb = mix(alb, mossCol, mossM*0.55*(1.0 - rockM));', 'alb = mix(alb, mossCol, mossM*0.95*(1.0 - rockM));')
  .replace('alb *= 1.0 - 0.5*wetM;', 'alb *= 1.0 - 0.48*wetM;')
  .replace(
    'float ao = 1.0 - 0.30*cracks*nearW - 0.20*(1.0 - peb)*nearW*siltM;',
    'float ao = 1.0 - 0.26*cracks*nearW - 0.16*(1.0 - peb)*nearW*siltM;',
  )
  .replace(
    'siltCol = mix(siltCol, vec3(0.34, 0.31, 0.27), smoothstep(0.45, 0.85, peb)*0.45);',
    'siltCol = mix(siltCol, vec3(0.065, 0.115, 0.045), smoothstep(0.45, 0.85, peb)*0.35);',
  )
  .replace('alb = mix(alb, siltCol, siltM);', 'alb = mix(alb, siltCol, siltM);\n  grassM *= 0.25;')
  .replace(
    'vec3 col = litSurface(alb, N, vWp, vd, specAmt, rough, ao);',
    `float reedBlade = smoothstep(0.66, 0.90, vnoise(vec2(uvw.x*24.0, uvw.y*3.2)))
                   * smoothstep(-0.35, 0.30, relH) * (1.0 - smoothstep(0.8, 1.8, relH));
  alb = mix(alb, vec3(0.050, 0.105, 0.035), reedBlade*0.45);
  vec3 col = litSurface(alb, N, vWp, vd, specAmt, rough, ao);`,
  );

function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }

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

function bakeHeightTexture(heights) {
  const data = new Float32Array(TEX_RES * TEX_RES * 4);
  for (let j = 0; j < TEX_RES; j += 1) {
    const wz = ((j + 0.5) / TEX_RES - 0.5) * 2 * REG_HALF;
    for (let i = 0; i < TEX_RES; i += 1) {
      const wx = ((i + 0.5) / TEX_RES - 0.5) * 2 * REG_HALF;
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
    const wz = ((j + 0.5) / TEX_RES - 0.5) * 2 * REG_HALF;
    for (let i = 0; i < TEX_RES; i += 1) {
      const wx = ((i + 0.5) / TEX_RES - 0.5) * 2 * REG_HALF;
      const m = Math.round(clamp(sampleMask(mask, wx, wz), 0, 1) * 255);
      const o = (j * TEX_RES + i) * 4;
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

/** 三片交叉细长叶片，供原版 grassVert 的风摆与草色着色使用 */
function reedBladeGeometry() {
  const positions = [];
  const normals = [];
  for (let k = 0; k < 3; k += 1) {
    const a = (k / 3) * Math.PI;
    const dx = Math.cos(a) * 0.055;
    const dz = Math.sin(a) * 0.055;
    const nx = -Math.sin(a);
    const nz = Math.cos(a);
    positions.push(-dx, 0, -dz, dx, 0, dz, 0, 1.0, 0);
    normals.push(nx, 0.25, nz, nx, 0.25, nz, nx, 0.25, nz);
  }
  const geo = new THREE.InstancedBufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  return geo;
}

/**
 * @param {object} opts
 * @param {import('./types').PascalPool} opts.pool
 * @param {ArrayLike<number>} opts.heights 雕刻后的场景地形高度
 * @param {Uint8Array} opts.mask 雕刻湿地 / 水面掩码（129×129）
 * @param {number} opts.waterLevel 水面标高
 */
export function buildSculptPool({ pool, heights, mask, waterLevel }) {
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
  });

  // 雕刻区 AABB（掩码非零范围 + 2 米）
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
  if (!Number.isFinite(minX)) { minX = -2; maxX = 2; minZ = -2; maxZ = 2; }
  minX = Math.max(-TERRAIN_SIZE / 2, minX - 2);
  maxX = Math.min(TERRAIN_SIZE / 2, maxX + 2);
  minZ = Math.max(-TERRAIN_SIZE / 2, minZ - 2);
  maxZ = Math.min(TERRAIN_SIZE / 2, maxZ + 2);

  const group = new THREE.Group();
  group.name = 'sculpt-pool-assembly';
  group.userData.waterId = pool.id;
  group.userData.isPascalPool = true;
  group.userData.isSculptPool = true;

  // 湿地岸带覆盖层：贴合雕刻地形，原版 terrainFrag 注入湿地色板，按掩码裁剪
  const vn = TERRAIN_COLS;
  const pos = new Float32Array(vn * vn * 3);
  let k = 0;
  for (let iz = 0; iz <= TERRAIN_SEG; iz += 1) {
    const wz = -TERRAIN_SIZE / 2 + iz * spacing;
    for (let ix = 0; ix <= TERRAIN_SEG; ix += 1) {
      const wx = -TERRAIN_SIZE / 2 + ix * spacing;
      pos[k++] = wx;
      pos[k++] = heights[iz * TERRAIN_COLS + ix] + 0.03;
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
  const wetlandGeo = new THREE.BufferGeometry();
  wetlandGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  wetlandGeo.setIndex(new THREE.BufferAttribute(idx, 1));
  wetlandGeo.computeVertexNormals();
  const wetlandMat = new THREE.ShaderMaterial({
    uniforms: Object.assign({}, riverU, {
      uTrackA: { value: new THREE.Vector2(1e6, 1e6) },
      uTrackB: { value: new THREE.Vector2(1e6, 1e6) },
    }),
    vertexShader: MASK_DECL + SH.terrainVert,
    fragmentShader: withOutput(
      MASK_DECL + withWetland(SH.terrainFrag(COMMON)).replace('void main(){', 'void main(){' + MASK_CLIP),
    ),
  });
  wetlandMat.polygonOffset = true;
  wetlandMat.polygonOffsetFactor = -1;
  wetlandMat.polygonOffsetUnits = -1;
  const wetland = new THREE.Mesh(wetlandGeo, wetlandMat);
  wetland.name = 'pool-wetland';
  wetland.frustumCulled = false;
  wetland.renderOrder = 1;
  wetland.userData.waterId = pool.id;
  group.add(wetland);

  // Pascal 水面：保留水预设 / 波场 / 水下斯涅尔窗，按真实雕刻水深与掩码裁剪
  const nx = clamp(Math.round((maxX - minX) / 0.8), 8, 200);
  const nz = clamp(Math.round((maxZ - minZ) / 0.8), 8, 200);
  const wv = (nx + 1) * (nz + 1);
  const wpos = new Float32Array(wv * 3);
  const wdep = new Float32Array(wv);
  const wuv = new Float32Array(wv * 2);
  let wk = 0;
  for (let j = 0; j <= nz; j += 1) {
    const wz = minZ + (maxZ - minZ) * j / nz;
    for (let i = 0; i <= nx; i += 1) {
      const wx = minX + (maxX - minX) * i / nx;
      wpos[wk * 3] = wx;
      wpos[wk * 3 + 1] = waterLevel;
      wpos[wk * 3 + 2] = wz;
      wdep[wk] = Math.max(0, waterLevel - sampleHeight(heights, wx, wz));
      wuv[wk * 2] = wx / 12;
      wuv[wk * 2 + 1] = wz / 12;
      wk += 1;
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
  waterGeo.setAttribute('waterDepth', new THREE.BufferAttribute(wdep, 1));
  waterGeo.setAttribute('uv', new THREE.BufferAttribute(wuv, 2));
  waterGeo.setIndex(new THREE.BufferAttribute(widx, 1));
  waterGeo.computeBoundingSphere();

  // 湖水颜色与光学参数完全参照海洋面板（OCEAN_PARAMS / OCEAN_PRESETS），再映射到湖泊水面材质
  const { pascalOverrides, lakeUniforms } = mapLakeOceanToPool(pool.waterOverrides);
  const waterMat = createPoolWaterMaterial(
    pool.waterPreset,
    pascalOverrides,
    pool.waterMode,
  );
  waterMat.uniforms['uUseVertexDepth'].value = 1;
  waterMat.uniforms['uSculptMask'] = { value: texMask };
  for (const [key, val] of Object.entries(lakeUniforms)) {
    waterMat.uniforms[key] = { value: val };
  }
  const LAKE_UNIFORM_DECL = `
uniform float uLakeDepthFalloff;
uniform float uLakeFoamOpacity;
uniform float uLakeDetailStrength;
uniform float uLakeDetailScale;
`;
  waterMat.fragmentShader = ('uniform sampler2D uSculptMask;\n' + LAKE_UNIFORM_DECL + waterMat.fragmentShader)
    .replace(
      'void main() {',
      `void main() {
  float _poolMask = texture2D(uSculptMask, (vWorldPos.xz + ${REG_HALF.toFixed(4)}) / ${(2 * REG_HALF).toFixed(4)}).r;
  if (_poolMask < 0.02 || vWaterDepth <= 0.01) discard;`,
    )
    // 海洋式水深衰减 / 泡沫色 / 泡沫不透明度 / 细节涟漪，独立于全局海洋 uniform
    .replace(
      'float attenuation = exp(uAbsorption * min(waterDepth, 4.0));',
      'float attenuation = exp(-uLakeDepthFalloff * 3.875 * min(waterDepth, 4.0));',
    )
    .replace(
      'vec3 foamColor = mix(vec3(0.914, 1.0, 1.0), uSkyBottom, 0.18) * secondaryLight;',
      'vec3 foamColor = uIntersectionColor * secondaryLight * uLakeFoamOpacity;',
    )
    .replace('foam = clamp(foam, 0.0, 0.8);', 'foam = clamp(foam * uLakeFoamOpacity, 0.0, 0.8);')
    .replace(
      'layered += shorelineBand * vec3(0.949, 1.0, 1.0) * secondaryLight;',
      'layered += shorelineBand * uIntersectionColor * secondaryLight * uLakeFoamOpacity;',
    )
    .replace(
      'vec3 waterBody = mix(uAbsorbBaseColor, uDeepColor, 0.36) * uAmbient;',
      'vec3 waterBody = mix(uShallowColor * 0.35, uDeepColor, 0.55) * uAmbient;',
    )
    .replace(/vWorldPos\.xz \* uDetailScale/g, 'vWorldPos.xz * uLakeDetailScale')
    .replace('dN1.xz * uDetailStrength', 'dN1.xz * uLakeDetailStrength')
    .replace('dN2.xz * uDetailStrength * 0.5', 'dN2.xz * uLakeDetailStrength * 0.5')
    .replace('dN3.xz * uDetailStrength * 0.28', 'dN3.xz * uLakeDetailStrength * 0.28')
    .replace('dN4.xz * uDetailStrength * 0.16', 'dN4.xz * uLakeDetailStrength * 0.16');
  const water = new THREE.Mesh(waterGeo, waterMat);
  water.name = 'pool-water';
  water.renderOrder = 2;
  water.raycast = () => undefined;
  water.userData.waterId = pool.id;
  water.userData.isPoolWater = true;
  water.userData.isSculptPool = true;
  group.add(water);

  // 湿地芦苇簇：水位附近 -0.15..+0.75m 的泥滩与浅水区，原版 grassVert/grassFrag 随风摆动
  const rand = mulberry32(777);
  const offsets = [];
  const params = [];
  const step = 0.55;
  for (let z = minZ; z <= maxZ; z += step) {
    for (let x = minX; x <= maxX; x += step) {
      const jx = x + (rand() - 0.5) * step * 0.85;
      const jz = z + (rand() - 0.5) * step * 0.85;
      const m = sampleMask(mask, jx, jz);
      if (m < 0.12) continue;
      const gy = sampleHeight(heights, jx, jz);
      const rel = gy - waterLevel;
      if (rel < -0.35 || rel > 1.10) continue;
      const s0 = sampleHeight(heights, jx - 0.4, jz);
      const s1 = sampleHeight(heights, jx + 0.4, jz);
      const s2 = sampleHeight(heights, jx, jz - 0.4);
      const s3 = sampleHeight(heights, jx, jz + 0.4);
      if (Math.hypot(s1 - s0, s3 - s2) > 0.90) continue;
      if (rand() > 0.72 * m) continue;
      offsets.push(jx, gy + 0.02, jz);
      params.push(
        0.55 + rand() * 0.85,  // scale
        rand() * Math.PI * 2,  // yaw
        rand() * 60,           // phase
        0.35 + rand() * 0.55,  // hue
      );
      if (offsets.length / 3 >= 3200) break;
    }
    if (offsets.length / 3 >= 3200) break;
  }
  let reeds = null;
  if (offsets.length > 0) {
    const reedGeo = reedBladeGeometry();
    reedGeo.setAttribute('aOffset', new THREE.InstancedBufferAttribute(new Float32Array(offsets), 3));
    reedGeo.setAttribute('aParam', new THREE.InstancedBufferAttribute(new Float32Array(params), 4));
    reedGeo.instanceCount = offsets.length / 3;
    const reedMat = new THREE.ShaderMaterial({
      uniforms: Object.assign({}, riverU),
      vertexShader: SH.grassVert(COMMON),
      fragmentShader: withOutput(SH.grassFrag(COMMON)),
      side: THREE.DoubleSide,
    });
    reeds = new THREE.Mesh(reedGeo, reedMat);
    reeds.name = 'pool-wetland-reeds';
    reeds.frustumCulled = false;
    reeds.raycast = () => undefined;
    reeds.userData.waterId = pool.id;
    group.add(reeds);
  }

  return {
    group,
    water,
    wetland,
    reeds,
    dispose() {
      wetlandGeo.dispose();
      wetlandMat.dispose();
      waterGeo.dispose();
      waterMat.dispose();
      texHeight.dispose();
      texMask.dispose();
      if (reeds) {
        reeds.geometry.dispose();
        reeds.material.dispose();
      }
    },
  };
}
