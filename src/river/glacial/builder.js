/**
 * 在原版 glacial-valley 高度场 / 着色器 / 昼夜色板基础上，
 * 只在用户拖动画出的中心线上生成河流（不含任何山体）。
 * 公式、噪声、bakeShadows、gridTexture、COMMON、terrainFrag、waterFrag 全部调用 ./core.js 与 ./shaders.js 原版。
 */
import * as THREE from 'three';
import {
  SUN_MORN, SUN_EVE,
  clamp, lerp, sstep,
  meanderC, halfWidth, terrainH,
  makeGrid, bakeShadows, gridTexture,
  U, withU, COMMON,
} from './core.js';
import * as SH from './shaders.js';
import { poolSharedUniforms } from '../../pascalWater/poolWaterEffect';
import { flowDirFromAngle, waterFragWithFlow } from './flowDirection.js';
import { waterFragWithUnderwater } from './underwaterView.js';

const FINE_RES = 1024;
const COARSE_RES = 256;
const TERRAIN_SEG = 512;
const WATER_NZ = 36;
const ORIGINAL_HALF_WIDTH = 62;
const ORIGINAL_DEPTH = 1.7;
const ORIGINAL_WATER_SPAN = 170;
// 原版 shaders.js 输出线性 HDR（原版由自带 ACES 后期映射）；
// 接入 palacescene 时交由渲染器的 ACES + sRGB 输出，保证色板一致。
const OUTPUT_TAIL = '\n#include <tonemapping_fragment>\n#include <colorspace_fragment>\n';
const withOutput = (src) => src.replace(/\}\s*$/, OUTPUT_TAIL + '}');

/** 将用户拖拽的控制点重采样为等弧长折线，附带切线与法线 */
function resampleCenterline(points, step = 0.4) {
  const dense = [];
  for (let i = 0; i < points.length - 1; i += 1) {
    const [ax, az] = points[i];
    const [bx, bz] = points[i + 1];
    const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / step));
    for (let k = 0; k < n; k += 1) dense.push([ax + (bx - ax) * k / n, az + (bz - az) * k / n]);
  }
  const last = points[points.length - 1];
  dense.push([last[0], last[1]]);

  const out = [];
  let s = 0;
  for (let i = 0; i < dense.length; i += 1) {
    if (i > 0) s += Math.hypot(dense[i][0] - dense[i - 1][0], dense[i][1] - dense[i - 1][1]);
    const a = dense[Math.max(0, i - 1)];
    const b = dense[Math.min(dense.length - 1, i + 1)];
    let tx = b[0] - a[0], tz = b[1] - a[1];
    const len = Math.hypot(tx, tz) || 1;
    tx /= len; tz /= len;
    out.push({ x: dense[i][0], z: dense[i][1], s, nx: -tz, nz: tx });
  }
  return out;
}

/** 线段空间索引：让 1024×1024 高度场每个纹素都能快速找到最近的折线段 */
function buildIndex(samples, minX, minZ, cell, cols, rows) {
  const buckets = Array.from({ length: cols * rows }, () => []);
  for (let i = 0; i < samples.length - 1; i += 1) {
    const a = samples[i], b = samples[i + 1];
    const x0 = Math.max(0, Math.floor((Math.min(a.x, b.x) - cell - minX) / cell));
    const x1 = Math.min(cols - 1, Math.floor((Math.max(a.x, b.x) + cell - minX) / cell));
    const z0 = Math.max(0, Math.floor((Math.min(a.z, b.z) - cell - minZ) / cell));
    const z1 = Math.min(rows - 1, Math.floor((Math.max(a.z, b.z) + cell - minZ) / cell));
    for (let jz = z0; jz <= z1; jz += 1) {
      for (let ix = x0; ix <= x1; ix += 1) buckets[jz * cols + ix].push(i);
    }
  }
  return buckets;
}

function mapLocal(wx, wz, samples, buckets, minX, minZ, cell, cols, rows) {
  const ix = clamp(Math.floor((wx - minX) / cell), 0, cols - 1);
  const iz = clamp(Math.floor((wz - minZ) / cell), 0, rows - 1);
  let list = buckets[iz * cols + ix];
  if (list.length === 0) {
    // 远离折线时仍然按最近端估算，不影响河岸混合
    let best = 0, bd = Infinity;
    for (let i = 0; i < samples.length; i += 1) {
      const d = (samples[i].x - wx) ** 2 + (samples[i].z - wz) ** 2;
      if (d < bd) { bd = d; best = i; }
    }
    const p = samples[best];
    const d = (wx - p.x) * p.nx + (wz - p.z) * p.nz;
    return { s: p.s, d };
  }
  let bestD2 = Infinity, bestS = 0, bestD = 0;
  for (let k = 0; k < list.length; k += 1) {
    const i = list[k];
    const a = samples[i], b = samples[i + 1];
    const vx = b.x - a.x, vz = b.z - a.z;
    const len2 = vx * vx + vz * vz || 1;
    const t = clamp(((wx - a.x) * vx + (wz - a.z) * vz) / len2, 0, 1);
    const px = a.x + vx * t, pz = a.z + vz * t;
    const d2 = (wx - px) ** 2 + (wz - pz) ** 2;
    if (d2 < bestD2) {
      bestD2 = d2;
      bestS = lerp(a.s, b.s, t);
      bestD = (wx - px) * a.nx + (wz - pz) * a.nz;
    }
  }
  return { s: bestS, d: bestD };
}

/**
 * 在用户指定中心线上构建原版冰川河。
 * @param {object} opts
 * @param {import('../pascalWater/types').PascalRiver} opts.river
 * @param {(x:number,z:number)=>number} opts.baseHeightAt palacescene 原地形高度采样
 * @param {THREE.Scene} opts.scene
 * @param {THREE.Texture|null} opts.refractionTexture
 * @param {{value: THREE.Vector2}} opts.resolution
 */
export function buildGlacialRiver({ river, baseHeightAt, scene, refractionTexture, resolution }) {
  const samples = resampleCenterline(river.centerline, 0.4);
  const length = samples[samples.length - 1].s;
  const S = clamp((river.width ?? 12) / (2 * ORIGINAL_HALF_WIDTH), 0.02, 1.5);
  const V = clamp((river.depth ?? 1.5) / ORIGINAL_DEPTH, 0.1, 4);
  const barAmp = river.bedAmplitude ?? 1.3;
  const seed = river.randomSeed ?? 17;
  const seedX = (seed % 997) * 13.1;

  // 水面标高：沿用户中心线取原地形均值，略低于两岸地面
  let sumBase = 0;
  for (const p of samples) sumBase += baseHeightAt(p.x, p.z);
  const meanBase = sumBase / samples.length;
  const waterY = meanBase - 0.35 * V;
  U.uWaterY.value = waterY;

  const span = ORIGINAL_WATER_SPAN * S;
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const p of samples) {
    minX = Math.min(minX, p.x - span); maxX = Math.max(maxX, p.x + span);
    minZ = Math.min(minZ, p.z - span); maxZ = Math.max(maxZ, p.z + span);
  }
  const cx = (minX + maxX) * 0.5, cz = (minZ + maxZ) * 0.5;
  const half = Math.max(maxX - minX, maxZ - minZ) * 0.52;
  const cell = Math.max(1.0, half / 64);
  const cols = Math.ceil((2 * half) / cell) + 1;
  const rows = cols;
  const gridMinX = cx - half, gridMinZ = cz - half;
  const buckets = buildIndex(samples, gridMinX, gridMinZ, cell, cols, rows);

  // 双层高度场：R=原版 terrainH 河床高程，G/B=晨昏光线步进阴影（原版 bakeShadows）
  const fine = makeGrid(FINE_RES, cx, cz, half, 0);
  const coarse = makeGrid(COARSE_RES, cx, cz, half, 1);
  const fillGrid = (grid, lod) => {
    const { res, h, step } = grid;
    for (let j = 0; j < res; j += 1) {
      const wz = grid.cz - grid.half + j * step;
      for (let i = 0; i < res; i += 1) {
        const wx = grid.cx - grid.half + i * step;
        const { s, d } = mapLocal(wx, wz, samples, buckets, gridMinX, gridMinZ, cell, cols, rows);
        // 把用户画出的线映射成原版河床坐标：
        // s 沿流向，d 为横向距离；bz 以原版 meanderC(bx) 为中心，
        // 使 terrainH 中 dz = bz - meanderC(bx) = d/S，河道严格落在用户画的线上。
        const bx = (s + seedX) / S;
        const bz = meanderC(bx) + d / S;
        const hw = halfWidth(bx);
        const ad = Math.abs(d) / S;
        const hOrig = terrainH(bx, bz, lod, barAmp);
        const baseHere = baseHeightAt(wx, wz);
        const ci = clamp(Math.round(s / 0.4), 0, samples.length - 1);
        const baseCenter = baseHeightAt(samples[ci].x, samples[ci].z);
        const hRiver = waterY + V * hOrig + (baseHere - baseCenter);
        const fade = (1 - sstep(hw * 1.05, hw * 2.25, ad)) *
          sstep(0, 1.5, s) * sstep(0, 1.5, length - s);
        h[j * res + i] = lerp(baseHere, hRiver, fade);
      }
    }
  };
  fillGrid(fine, 0);
  fillGrid(coarse, 1);

  const fineVisM = bakeShadows(fine, SUN_MORN);
  const fineVisE = bakeShadows(fine, SUN_EVE);
  const coarseVisM = bakeShadows(coarse, SUN_MORN);
  const coarseVisE = bakeShadows(coarse, SUN_EVE);
  const texFine = gridTexture(fine, fineVisM, fineVisE);
  const texCoarse = gridTexture(coarse, coarseVisM, coarseVisE);

  const riverU = withU({
    uMapCoarse: { value: texCoarse },
    uMapFine: { value: texFine },
    uRegCoarse: { value: new THREE.Vector3(cx, cz, half) },
    uRegFine: { value: new THREE.Vector3(cx, cz, half) },
    uWaterY: { value: waterY },
    uFlowDir: { value: flowDirFromAngle(river.flowDirection) },
  });

  // 精细河床网格：使用原版 terrainVert / terrainFrag(COMMON)
  const N = TERRAIN_SEG, VN = N + 1;
  const pos = new Float32Array(VN * VN * 3);
  let k = 0;
  for (let j = 0; j < VN; j += 1) {
    const wz = cz - half + (2 * half) * j / N;
    for (let i = 0; i < VN; i += 1) {
      const wx = cx - half + (2 * half) * i / N;
      pos[k++] = wx; pos[k++] = fine.sample(wx, wz); pos[k++] = wz;
    }
  }
  const idx = new Uint32Array(N * N * 6);
  let q = 0;
  for (let j = 0; j < N; j += 1) for (let i = 0; i < N; i += 1) {
    const a = j * VN + i, b = a + 1, c = a + VN, d = c + 1;
    idx[q++] = a; idx[q++] = c; idx[q++] = b; idx[q++] = b; idx[q++] = c; idx[q++] = d;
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
    vertexShader: SH.terrainVert,
    fragmentShader: withOutput(SH.terrainFrag(COMMON)),
  });
  const terrain = new THREE.Mesh(terrainGeo, terrainMat);
  terrain.name = 'river-bed-fine';
  // 与雕刻后的场景地形在河岸渐隐带重合，轻微前移避免 z-fighting
  terrainMat.polygonOffset = true;
  terrainMat.polygonOffsetFactor = -1;
  terrainMat.polygonOffsetUnits = -1;
  terrain.frustumCulled = false;
  terrain.renderOrder = 1;

  // 水面：沿用户中心线铺展的原版 y=WATER_Y 条带，靠深度缓冲自动裁出辫状分汊
  const NX = clamp(Math.round(length / 0.35), 60, 900);
  const WV = (NX + 1) * (WATER_NZ + 1);
  const wpos = new Float32Array(WV * 3);
  let wk = 0;
  for (let i = 0; i <= NX; i += 1) {
    const targetS = length * i / NX;
    let si = clamp(Math.round(targetS / 0.4), 0, samples.length - 1);
    while (si > 0 && samples[si].s > targetS) si -= 1;
    while (si < samples.length - 1 && samples[si + 1].s < targetS) si += 1;
    const p = samples[si];
    for (let j = 0; j <= WATER_NZ; j += 1) {
      const d = (j / WATER_NZ * 2 - 1) * span;
      wpos[wk++] = p.x + p.nx * d;
      wpos[wk++] = waterY;
      wpos[wk++] = p.z + p.nz * d;
    }
  }
  const widx = new Uint32Array(NX * WATER_NZ * 6);
  let wq = 0;
  for (let i = 0; i < NX; i += 1) for (let j = 0; j < WATER_NZ; j += 1) {
    const a = i * (WATER_NZ + 1) + j, b = a + 1, c = a + WATER_NZ + 1, d = c + 1;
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
    vertexShader: SH.waterVert,
    fragmentShader: withOutput(waterFragWithUnderwater(waterFragWithFlow(SH.waterFrag(COMMON)))),
    side: THREE.DoubleSide,
    transparent: true,
    depthWrite: false,
  });
  const water = new THREE.Mesh(waterGeo, waterMat);
  water.name = 'river-water-glacial';
  water.frustumCulled = false;
  water.renderOrder = 2;

  const group = new THREE.Group();
  group.name = `glacial-river-${river.id}`;
  group.userData['waterKind'] = 'river';
  group.userData['waterId'] = river.id;
  group.add(terrain, water);
  let root = scene.getObjectByName('glacial-river-root');
  if (!root) {
    root = new THREE.Group();
    root.name = 'glacial-river-root';
    scene.add(root);
  }
  root.add(group);

  return {
    id: river.id,
    group, terrain, water, U: riverU, waterY,
    /** 供场景地形按同一高度场下挖，避免原地面盖住水面 */
    sampleHeight(wx, wz) { return fine.sample(wx, wz); },
    dispose() {
      group.parent?.remove(group);
      terrainGeo.dispose(); terrainMat.dispose();
      waterGeo.dispose(); waterMat.dispose();
      texFine.dispose(); texCoarse.dispose();
    },
  };
}
