/**
 * 自然河流几何：
 * - 河床与水线裁剪后的水面完全同源（与地形三角插值一致），岸坡由真实地形青草承载，
 *   无 discard 硬边、无褐色假岸带、无穿模；
 * - 水面沿连续纵坡缓降，跌坎处拆成多股不规则跌水舌落入下游深潭；
 * - 岩石沿全河聚簇分布、大小分级并半嵌入河床。
 */
import * as THREE from 'three';
import { RIVER_BANK_MASK_SIZE, TERRAIN_SIZE } from '../builders/terrainBuilder';
import { LAKE_BED_LIFT, terrainTriangleHeightAt } from './poolGeometry';
import { createRockGeometry } from './pondShoreline';
import {
  riverCorridorWidths,
  riverPathOf,
  sampleRiverStation,
  type RiverPath,
  type RiverProfile,
} from './riverRoute';
import type { PascalRiver, PascalTerrainField } from './types';

const SAMPLES_ACROSS = 16;
const SAMPLES_FALL_ACROSS = 28;
const SAMPLES_FALL_DOWN = 18;
const RIVER_BED_LIFT = LAKE_BED_LIFT;

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function smoothstep(e0: number, e1: number, x: number): number {
  if (e1 <= e0) return x >= e1 ? 1 : 0;
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

function hash(seed: string, index: number): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i += 1) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  h = Math.imul(h ^ index, 16777619);
  return ((h >>> 0) % 100000) / 100000;
}

/** 把 Pascal 量化地形场还原成 Float32 高度图，供三角高度插值使用 */
export function riverHeightsFromField(terrain: PascalTerrainField): Float32Array {
  return Float32Array.from(terrain.heights, (v) => v * terrain.step);
}

/** 沿程 + 左右岸不对称噪声，让岸线不是两条平行直线 */
function bankWobble(s: number, side: number, seed: number): number {
  const a = Math.sin(s * 0.31 + side * 2.7 + seed * 0.0017);
  const b = Math.cos(s * 0.73 - side * 1.9 + seed * 0.0031);
  const c = Math.sin(s * 1.47 + side * 4.3 + seed * 0.0009);
  return (a * 0.55 + b * 0.3 + c * 0.15) * 0.38;
}

/** 河道在桩号 s 的实际水面半宽（含沿程不规则扰动） */
function waterHalfWidth(river: PascalRiver, path: RiverPath, s: number): number {
  const st = sampleRiverStation(path, s);
  const seed = river.randomSeed ?? 0;
  const wobble = bankWobble(s, 1, seed) + bankWobble(s, -1, seed);
  return Math.max(0.6, st.width * 0.5 + wobble * 0.5);
}

/** 河床参考高程：连续纵坡的谷底，局部浅滩 / 深潭起伏由噪声给出 */
export function riverBedHeightAt(
  river: PascalRiver,
  path: RiverPath,
  profile: RiverProfile,
  terrain: PascalTerrainField,
  s: number,
  offset: number,
): number {
  const st = sampleRiverStation(path, s);
  const x = st.x + st.nx * offset;
  const z = st.z + st.nz * offset;
  const carved = riverHeightsFromField(terrain);
  const ground = terrainTriangleHeightAt(x, z, carved);
  const waterY = profile.surfaceAt(s);
  // 以真实雕刻地形为底，浅滩略抬、深潭略深，水面以下不超过设计水深
  const poolRipple = bankWobble(s, offset >= 0 ? 1 : -1, river.randomSeed ?? 0) * 0.25;
  return Math.min(waterY - 0.05, ground + RIVER_BED_LIFT + poolRipple);
}

interface WaterVertex {
  x: number;
  y: number;
  z: number;
  depth: number;
  s: number;
  offset: number;
  tx: number;
  tz: number;
  lip: number;
  wake: number;
  foot: number;
  endFade: number;
  /** 到平滑水线的有符号距离：水域内为正，岸上为负 */
  shore: number;
}

function interpolateVertex(a: WaterVertex, b: WaterVertex, carved: Float32Array): WaterVertex {
  // 地形三角高度沿横断面分段线性：二分细化交点，保证水线精确落在真实地形水线上
  const depthAt = (u: number): number =>
    a.y + (b.y - a.y) * u - terrainTriangleHeightAt(a.x + (b.x - a.x) * u, a.z + (b.z - a.z) * u, carved);
  const increasing = depthAt(1) > depthAt(0);
  let lo = 0;
  let hi = 1;
  for (let k = 0; k < 12; k += 1) {
    const mid = (lo + hi) * 0.5;
    if ((depthAt(mid) > 0) === increasing) hi = mid;
    else lo = mid;
  }
  const t = (lo + hi) * 0.5;
  const x = a.x + (b.x - a.x) * t;
  const y = a.y + (b.y - a.y) * t;
  const z = a.z + (b.z - a.z) * t;
  return {
    x, y, z,
    depth: Math.max(0.001, y - terrainTriangleHeightAt(x, z, carved)),
    s: a.s + (b.s - a.s) * t,
    offset: a.offset + (b.offset - a.offset) * t,
    tx: a.tx + (b.tx - a.tx) * t,
    tz: a.tz + (b.tz - a.tz) * t,
    lip: a.lip + (b.lip - a.lip) * t,
    wake: a.wake + (b.wake - a.wake) * t,
    foot: a.foot + (b.foot - a.foot) * t,
    endFade: a.endFade + (b.endFade - a.endFade) * t,
    shore: a.shore + (b.shore - a.shore) * t,
  };
}

/** 按水线裁剪三角形：只保留 depth > 0 的水域部分 */
function clipWaterTriangle(
  tri: readonly [WaterVertex, WaterVertex, WaterVertex],
  carved: Float32Array,
): WaterVertex[][] {
  const inside = (v: WaterVertex): boolean => v.depth > 0.002;
  const out: WaterVertex[][] = [];
  const kept = tri.filter(inside);
  if (kept.length === 3) {
    out.push([tri[0]!, tri[1]!, tri[2]!]);
    return out;
  }
  if (kept.length === 0) return out;
  const result: WaterVertex[] = [];
  for (let i = 0; i < 3; i += 1) {
    const a = tri[i]!;
    const b = tri[(i + 1) % 3]!;
    const aIn = inside(a);
    const bIn = inside(b);
    if (aIn) result.push(a);
    if (aIn !== bIn) result.push(interpolateVertex(a, b, carved));
  }
  if (result.length >= 3) out.push(result.slice(0, 3));
  return out;
}

/** 跌坎上游临水唇部权重（0..1，用于急流加速与微弱白沫） */
function fallLipAt(profile: RiverProfile, s: number): number {
  let value = 0;
  for (const fp of profile.fallPositions) {
    const lip = fp - profile.fallWidth * 0.5;
    value = Math.max(value, 1 - smoothstep(0, 2.6, Math.max(0, lip - s)));
  }
  return value;
}

/** 跌坎下游翻滚尾流权重（0..1，用于与跌水底部泡沫衔接） */
function fallWakeAt(profile: RiverProfile, s: number): number {
  let value = 0;
  for (const fp of profile.fallPositions) {
    const foot = fp + profile.fallWidth * 0.5;
    value = Math.max(value, 1 - smoothstep(0, 3.8, Math.max(0, s - foot)));
  }
  return value;
}

/** 跌坎坡脚落点权重（0..1）：落水撞击处最强，向下游拖出渐淡翻滚尾迹 */
function fallFootAt(profile: RiverProfile, s: number): number {
  let value = 0;
  for (const fp of profile.fallPositions) {
    const foot = fp + profile.fallWidth * 0.5;
    const band = Math.exp(-Math.pow((s - foot) / (profile.fallWidth * 0.7), 2));
    const tail = s > foot ? Math.exp(-(s - foot) / 3.0) * 0.42 : 0;
    value = Math.max(value, Math.max(band, tail));
  }
  return value;
}

interface RiverMeshData {
  triangles: WaterVertex[][];
  rows: number;
  cols: number;
}

/** 生成连续纵坡河面的水线裁剪三角形；河床网格由同一批三角形派生 */
function buildRiverWaterTriangles(
  river: PascalRiver,
  path: RiverPath,
  profile: RiverProfile,
  terrain: PascalTerrainField,
  s0: number,
  s1: number,
): RiverMeshData {
  const carved = riverHeightsFromField(terrain);
  const waterline = buildRiverWaterline(river, path, profile, terrain);
  // 纵坡在跌坎处陡降，行距加密到 0.18m 使急流折线平顺、不出现台阶式折痕
  const rows = Math.max(4, Math.ceil((s1 - s0) / 0.18) + 1);
  const cols = (river.useExistingBed ? 24 : SAMPLES_ACROSS) + 1;
  const grid: WaterVertex[][] = [];
  for (let i = 0; i < rows; i += 1) {
    const s = s0 + (i / (rows - 1)) * (s1 - s0);
    const st = sampleRiverStation(path, s);
    // 横向网格外扩到足以包住缓坡冲积滩 / 手挖宽槽上的真实水线，避免网格边界截断成直缝
    const half = waterHalfWidth(river, path, s) + (river.useExistingBed ? 5.5 : 2.6);
    const waterY = profile.surfaceAt(s);
    const row: WaterVertex[] = [];
    for (let j = 0; j < cols; j += 1) {
      const offset = -half + (j / (cols - 1)) * half * 2;
      const x = st.x + st.nx * offset;
      const z = st.z + st.nz * offset;
      // 严格用真实地形三角高度裁剪，水面几何绝不越过实地水面
      const bed = terrainTriangleHeightAt(x, z, carved);
      // 可见岸线以平滑水线为准，避免粗地形三角锯齿直接变成水面硬边
      const shore = sampleRiverWaterline(waterline, s, offset >= 0 ? 1 : -1) - Math.abs(offset);
      // 起止端柔和淡出，避免河道像被刀切一样突然终止在平地上
      const endFade = smoothstep(0, 1.6, s) * (1 - smoothstep(path.length - 2.6, path.length - 0.15, s));
      row.push({
        x, y: waterY, z, depth: waterY - bed,
        s, offset, tx: st.tx, tz: st.tz,
        lip: fallLipAt(profile, s),
        wake: fallWakeAt(profile, s),
        foot: fallFootAt(profile, s),
        endFade,
        shore,
      });
    }
    grid.push(row);
  }
  const triangles: WaterVertex[][] = [];
  for (let i = 0; i < rows - 1; i += 1) {
    for (let j = 0; j < cols - 1; j += 1) {
      const a = grid[i]![j]!;
      const b = grid[i + 1]![j]!;
      const c = grid[i]![j + 1]!;
      const d = grid[i + 1]![j + 1]!;
      for (const tri of clipWaterTriangle([a, c, b], carved)) triangles.push(tri);
      for (const tri of clipWaterTriangle([b, c, d], carved)) triangles.push(tri);
    }
  }
  return { triangles, rows, cols };
}

/** 河床贴面：与水面 XZ 完全同源、贴地形三角抬升微量，不露出水面也不被地形穿透 */
export function buildRiverBedGeometry(
  river: PascalRiver,
  path: RiverPath,
  profile: RiverProfile,
  terrain: PascalTerrainField,
): THREE.BufferGeometry {
  const { triangles } = buildRiverWaterTriangles(river, path, profile, terrain, 0, path.length);
  const carved = riverHeightsFromField(terrain);
  const positions: number[] = [];
  const colors: number[] = [];
  const wetness: number[] = [];
  const endFades: number[] = [];
  const shores: number[] = [];
  const uvs: number[] = [];
  const bedUvs: number[] = [];
  const pebbleColor = new THREE.Color('#8d9788');
  const grassColor = new THREE.Color('#75816b');
  const tmp = new THREE.Color();
  const pushTri = (tri: readonly WaterVertex[]) => {
    const ax = tri[0]!.x, az = tri[0]!.z;
    const bx = tri[1]!.x, bz = tri[1]!.z;
    const cx = tri[2]!.x, cz = tri[2]!.z;
    if (Math.abs((bx - ax) * (cz - az) - (bz - az) * (cx - ax)) < 1e-5) return;
    for (const v of tri) {
      const bed = terrainTriangleHeightAt(v.x, v.z, carved) + 0.008;
      const y = Math.min(bed, v.y - 0.003);
      positions.push(v.x, y, v.z);
      // 紧贴真实水线渐显河床湿泥 / 卵石，消除水面与岸坡之间的绿色空档
      const edgeFade = smoothstep(0.0, 0.2, v.depth);
      tmp.copy(grassColor).lerp(pebbleColor, edgeFade);
      colors.push(tmp.r, tmp.g, tmp.b);
      wetness.push(edgeFade);
      endFades.push(v.endFade);
      shores.push(v.shore);
      uvs.push(v.x * 0.72, v.z * 0.72);
      bedUvs.push(v.s / 5.5, v.offset / 5.5);
    }
  };
  for (const tri of triangles) pushTri(tri);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setAttribute('aWetness', new THREE.Float32BufferAttribute(wetness, 1));
  geo.setAttribute('aEndFade', new THREE.Float32BufferAttribute(endFades, 1));
  geo.setAttribute('aShore', new THREE.Float32BufferAttribute(shores, 1));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('aBedUv', new THREE.Float32BufferAttribute(bedUvs, 2));
  geo.computeVertexNormals();
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

/**
 * 河面几何：'all' 生成贯穿全河的连续纵坡水面（跌坎处顺着真实纵坡陡降、无横向断边）；
 * 传数字则保留单级水面供历史调用与单级测试使用。
 */
export function buildRiverSurfaceGeometry(
  river: PascalRiver,
  path: RiverPath,
  profile: RiverProfile,
  terrain: PascalTerrainField,
  levelIndex: number | 'all',
): THREE.BufferGeometry | null {
  const steps = profile.levels.length;
  let s0 = 0;
  let s1 = path.length;
  if (levelIndex !== 'all') {
    if (levelIndex < 0 || levelIndex >= steps) return null;
    s0 = levelIndex === 0
      ? 0
      : Math.min(path.length, (profile.fallPositions[levelIndex - 1] ?? profile.stepStarts[levelIndex]!) + profile.fallWidth * 0.55);
    s1 = levelIndex === steps - 1
      ? path.length
      : Math.max(s0 + 0.2, (profile.fallPositions[levelIndex] ?? profile.stepStarts[levelIndex + 1]!) - profile.fallWidth * 0.55);
  }
  if (s1 - s0 < 0.2) return null;
  const { triangles } = buildRiverWaterTriangles(river, path, profile, terrain, s0, s1);
  if (triangles.length === 0) return null;
  const positions: number[] = [];
  const depths: number[] = [];
  const uvs: number[] = [];
  const normals: number[] = [];
  const flowUvs: number[] = [];
  const flowTangents: number[] = [];
  const fallLips: number[] = [];
  const fallWakes: number[] = [];
  const fallFeet: number[] = [];
  const endFades: number[] = [];
  const shores: number[] = [];
  const pushTri = (tri: readonly WaterVertex[]) => {
    const ax = tri[0]!.x, az = tri[0]!.z;
    const bx = tri[1]!.x, bz = tri[1]!.z;
    const cx = tri[2]!.x, cz = tri[2]!.z;
    if (Math.abs((bx - ax) * (cz - az) - (bz - az) * (cx - ax)) < 1e-5) return;
    for (const v of tri) {
      positions.push(v.x, v.y, v.z);
      depths.push(Math.max(0.001, v.depth));
      uvs.push(v.x / 12, v.z / 12);
      normals.push(0, 1, 0);
      flowUvs.push(v.s, v.offset);
      flowTangents.push(v.tx, v.tz);
      fallLips.push(v.lip);
      fallWakes.push(v.wake);
      fallFeet.push(v.foot);
      endFades.push(v.endFade);
      shores.push(v.shore);
    }
  };
  for (const tri of triangles) pushTri(tri);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('waterDepth', new THREE.Float32BufferAttribute(depths, 1));
  geo.setAttribute('aFlowUv', new THREE.Float32BufferAttribute(flowUvs, 2));
  geo.setAttribute('aFlowTangent', new THREE.Float32BufferAttribute(flowTangents, 2));
  geo.setAttribute('aFallLip', new THREE.Float32BufferAttribute(fallLips, 1));
  geo.setAttribute('aFallWake', new THREE.Float32BufferAttribute(fallWakes, 1));
  geo.setAttribute('aFallFoot', new THREE.Float32BufferAttribute(fallFeet, 1));
  geo.setAttribute('aEndFade', new THREE.Float32BufferAttribute(endFades, 1));
  geo.setAttribute('aShore', new THREE.Float32BufferAttribute(shores, 1));
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

/**
 * 跌坎急流白水覆层：紧贴连续纵坡水面上方 2cm，沿整幅河宽覆盖陡降段，
 * 两端与水面平滑淡出融合，使落差处呈现连续奔涌的跌水而不是断开的平板。
 */
export function buildRiverFallGeometry(
  river: PascalRiver,
  path: RiverPath,
  profile: RiverProfile,
  fallIndex: number,
): THREE.BufferGeometry | null {
  const fp = profile.fallPositions[fallIndex];
  if (fp === undefined) return null;
  const span = profile.fallWidth * 1.15;
  const s0 = clamp(fp - span, 0, path.length);
  const s1 = clamp(fp + span, 0, path.length);
  if (s1 - s0 < 0.4) return null;
  const upper = profile.surfaceAt(s0);
  const lower = profile.surfaceAt(s1);
  if (upper - lower < 0.05) return null;
  const seed = `${river.id}:fall:${fallIndex}`;
  const rows = SAMPLES_FALL_DOWN + 1;
  const cols = SAMPLES_FALL_ACROSS + 1;
  const positions: number[] = [];
  const uvs: number[] = [];
  const flow: number[] = [];
  const across: number[] = [];
  const intensity: number[] = [];
  const indices: number[] = [];
  for (let i = 0; i < rows; i += 1) {
    const v = i / SAMPLES_FALL_DOWN;
    // 中心密、两端疏的采样，让最陡的唇部与落点拥有更多几何细分
    const s = s0 + (s1 - s0) * v;
    const st = sampleRiverStation(path, s);
    const half = waterHalfWidth(river, path, s) + 0.55;
    for (let j = 0; j < cols; j += 1) {
      const u = j / SAMPLES_FALL_ACROSS;
      const baseOffset = (u - 0.5) * half * 2;
      // 沿横断面连续变化的水脉强度（0.58..1.0），股间仍有水、不透出干河床
      const vein = 0.78 + 0.14 * Math.sin(u * 15.7 + hash(seed, 3) * 6.28)
        + 0.08 * Math.sin(u * 31.3 + hash(seed, 5) * 6.28);
      const sway = (hash(seed, 71) - 0.5) * 0.14 * Math.sin(v * Math.PI);
      const offset = baseOffset + sway;
      const x = st.x + st.nx * offset;
      const z = st.z + st.nz * offset;
      // 与连续水面完全同源，仅叠加细微波面起伏，杜绝悬空或断层
      const ripple = (
        Math.sin(u * 9.1 + s * 1.8 + hash(seed, 61) * 6.28) * 0.012
        + Math.sin(u * 21.3 - s * 3.4 + hash(seed, 63) * 6.28) * 0.006
      ) * Math.sin(v * Math.PI);
      const y = profile.surfaceAt(s) + 0.022 + ripple;
      positions.push(x, y, z);
      uvs.push((offset + s) * 0.35, v * 2.4);
      flow.push(v);
      across.push(u);
      intensity.push(clamp(vein, 0.58, 1.0));
    }
  }
  for (let i = 0; i < rows - 1; i += 1) {
    for (let j = 0; j < cols - 1; j += 1) {
      const a = i * cols + j;
      const b = (i + 1) * cols + j;
      const c = i * cols + j + 1;
      const d = (i + 1) * cols + j + 1;
      indices.push(a, b, c, b, d, c);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('aFlowT', new THREE.Float32BufferAttribute(flow, 1));
  geo.setAttribute('aAcross', new THREE.Float32BufferAttribute(across, 1));
  geo.setAttribute('aStreamIntensity', new THREE.Float32BufferAttribute(intensity, 1));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

export interface RiverRockPlacement {
  position: THREE.Vector3;
  rotation: THREE.Euler;
  scale: THREE.Vector3;
  color: THREE.Color;
  /** 是否局部露出水面，露出水面的岩石会生成绕流尾迹 */
  emergent?: boolean;
}

/** 沿全河聚簇布置漂石 / 中石 / 卵石，跌坎与凹岸加密，半嵌入真实河床 */
export function planRiverRocks(
  river: PascalRiver,
  path: RiverPath,
  profile: RiverProfile,
  maxRocks = 140,
  terrain?: PascalTerrainField,
): RiverRockPlacement[] {
  const out: RiverRockPlacement[] = [];
  if (river.rockDensity <= 0.02 || path.length < 2) return out;
  const carved = terrain ? riverHeightsFromField(terrain) : null;
  const palette = ['#5e645c', '#6c7166', '#7a7d70', '#4e554f', '#667268', '#85877a'];
  const stride = Math.max(1.15, 3.2 - river.rockDensity * 2.1);
  for (let s = stride * 0.6; s < path.length - 0.5 && out.length < maxRocks; s += stride) {
    const seed = `${river.id}:rock:${Math.round(s * 10)}`;
    const nearFall = profile.fallPositions.some((fp) => Math.abs(fp - s) < profile.fallWidth * 2.4);
    const clusterChance = (nearFall ? 0.9 : 0.42) * river.rockDensity;
    if (hash(seed, 1) > clusterChance) continue;
    const count = nearFall ? 2 + Math.floor(hash(seed, 2) * 3) : 1 + Math.floor(hash(seed, 2) * 2);
    for (let k = 0; k < count && out.length < maxRocks; k += 1) {
      const rockSeed = `${seed}:${k}`;
      const st = sampleRiverStation(path, s + (hash(rockSeed, 3) - 0.5) * stride * 0.8);
      const half = waterHalfWidth(river, path, st.s);
      // 大石偏河岸与跌坎，小卵石偏河道中央
      const edgeBias = hash(rockSeed, 4) < 0.65 ? (hash(rockSeed, 5) < 0.5 ? -1 : 1) : 0;
      const offset = edgeBias * half * (0.32 + hash(rockSeed, 6) * 0.44)
        + (hash(rockSeed, 7) - 0.5) * half * 0.42;
      const x = st.x + st.nx * offset;
      const z = st.z + st.nz * offset;
      const rank = hash(rockSeed, 8);
      const isBoulder = rank > 0.82;
      const size = isBoulder
        ? 0.62 + hash(rockSeed, 9) * 0.72
        : 0.16 + Math.pow(rank, 1.6) * 0.55;
      const ground = carved
        ? terrainTriangleHeightAt(x, z, carved)
        : profile.bedAt(st.s);
      const waterY = profile.surfaceAt(st.s);
      const sy = size * (0.55 + hash(rockSeed, 14) * 0.45);
      // 浅水处的大石半嵌河床并露出水面，形成真实绕流；小卵石沉在水下
      const emergent = isBoulder && waterY - ground < size * 1.25;
      const y = emergent
        ? waterY + sy * 0.5 - (0.04 + hash(rockSeed, 17) * 0.09)
        : Math.min(waterY + size * 0.02, ground + size * 0.22);
      out.push({
        position: new THREE.Vector3(x, y, z),
        rotation: new THREE.Euler(
          (hash(rockSeed, 10) - 0.5) * 0.7,
          hash(rockSeed, 11) * Math.PI * 2,
          (hash(rockSeed, 12) - 0.5) * 0.7,
        ),
        scale: new THREE.Vector3(
          size * (0.9 + hash(rockSeed, 13) * 0.75),
          sy,
          size * (0.85 + hash(rockSeed, 15) * 0.7),
        ),
        color: new THREE.Color(palette[Math.floor(hash(rockSeed, 16) * palette.length) % palette.length]!),
        emergent,
      });
    }
  }
  return out;
}

/** 岩块 InstancedMesh（湿润灰褐 + 苔藓色变化，半嵌河床） */
export function buildRiverRockGeometry(placements: readonly RiverRockPlacement[]): THREE.InstancedMesh {
  const source = createRockGeometry();
  const material = new THREE.MeshStandardMaterial({
    color: '#ffffff',
    flatShading: false,
    metalness: 0.02,
    roughness: 0.72,
  });
  material.name = 'Pascal river rock';
  const rocks = new THREE.InstancedMesh(source, material, Math.max(1, placements.length));
  rocks.name = 'river-rocks';
  rocks.count = placements.length;
  const matrix = new THREE.Matrix4();
  const quat = new THREE.Quaternion();
  for (let i = 0; i < placements.length; i += 1) {
    const p = placements[i]!;
    quat.setFromEuler(p.rotation);
    rocks.setMatrixAt(i, matrix.compose(p.position, quat, p.scale));
    rocks.setColorAt(i, p.color);
  }
  rocks.instanceMatrix.needsUpdate = true;
  if (rocks.instanceColor) rocks.instanceColor.needsUpdate = true;
  rocks.castShadow = true;
  rocks.receiveShadow = true;
  rocks.computeBoundingBox();
  rocks.computeBoundingSphere();
  material.addEventListener('dispose', () => source.dispose());
  return rocks;
}

/** 沿断面从中心向外求真实地形与水面交点（水线距中心线距离），保证岸线零缝隙 */
function waterlineOffset(
  path: RiverPath,
  profile: RiverProfile,
  carved: Float32Array,
  s: number,
  side: number,
  maxOffset: number,
): number {
  const st = sampleRiverStation(path, s);
  const waterY = profile.surfaceAt(s);
  if (!Number.isFinite(waterY)) return maxOffset;
  const steps = 28;
  let prevOff = 0;
  let prevG = 0;
  let inWater = false;
  for (let k = 0; k <= steps; k += 1) {
    const off = (k / steps) * maxOffset;
    const x = st.x + st.nx * side * off;
    const z = st.z + st.nz * side * off;
    const g = terrainTriangleHeightAt(x, z, carved);
    // 陡坎处粗地形三角尖峰偶尔穿过河心：先越过尖峰进入真实水域，再找上岸交点
    if (!inWater) {
      if (g < waterY) inWater = true;
      prevOff = off;
      prevG = g;
      continue;
    }
    if (g >= waterY) {
      const denom = g - prevG;
      const frac = denom > 1e-4 ? clamp((waterY - prevG) / denom, 0, 1) : 0;
      return prevOff + (off - prevOff) * frac;
    }
    prevOff = off;
    prevG = g;
  }
  return maxOffset;
}

/** 平滑解析水线：与真实地形水线同源，但消除 1.56m 粗地形三角造成的锯齿与跳变 */
export interface RiverWaterline {
  readonly stations: readonly number[];
  readonly left: Float32Array;
  readonly right: Float32Array;
}

/**
 * 河谷遮罩（0..255）：河道与两岸附近为 1，向外柔和渐隐为 0。
 * 供地形 splat 抑制自动高度沙带，避免粗地形等值线在岸边形成锯齿土色边。
 */
export function buildRiverBankMask(
  rivers: readonly PascalRiver[],
  size = RIVER_BANK_MASK_SIZE,
): Uint8Array {
  const mask = new Uint8Array(size * size);
  const cell = TERRAIN_SIZE / size;
  for (const river of rivers) {
    const path = riverPathOf(river);
    if (path.stations.length < 2) continue;
    for (const st of path.stations) {
      const { outerHalf } = riverCorridorWidths(river, st.width);
      const inner = outerHalf * 0.62;
      const fade = outerHalf + 2.4;
      const rad = Math.ceil(fade / cell) + 1;
      const cc = Math.round((st.x + TERRAIN_SIZE / 2) / cell);
      const rr = Math.round((st.z + TERRAIN_SIZE / 2) / cell);
      for (let r = Math.max(0, rr - rad); r <= Math.min(size - 1, rr + rad); r += 1) {
        const z = (0.5 - (r + 0.5) / size) * TERRAIN_SIZE;
        for (let c = Math.max(0, cc - rad); c <= Math.min(size - 1, cc + rad); c += 1) {
          const x = ((c + 0.5) / size - 0.5) * TERRAIN_SIZE;
          const d = Math.hypot(x - st.x, z - st.z);
          if (d >= fade) continue;
          const w = 1 - smoothstep(inner, fade, d);
          const idx = r * size + c;
          mask[idx] = Math.max(mask[idx]!, Math.round(w * 255));
        }
      }
    }
  }
  return mask;
}

/** 中值滤波剔除陡坎尖峰造成的个别异常水线站 */
function medianFilter(values: readonly number[], radius = 2): number[] {
  return values.map((_, i) => {
    const win: number[] = [];
    for (let k = -radius; k <= radius; k += 1) {
      const v = values[clamp(i + k, 0, values.length - 1)];
      if (v !== undefined) win.push(v);
    }
    win.sort((a, b) => a - b);
    return win[Math.floor(win.length / 2)] ?? 0;
  });
}

/** 下包络：保证水线始终落在真实水域内，水面不会在粗三角处露出锯齿硬边 */
function lowerEnvelope(values: readonly number[], radius = 2): number[] {
  return values.map((_, i) => {
    let min = Infinity;
    for (let k = -radius; k <= radius; k += 1) {
      min = Math.min(min, values[clamp(i + k, 0, values.length - 1)] ?? Infinity);
    }
    return min;
  });
}

/** 二项核 [1,2,1]/4 多轮平滑：消除下包络 min 算子造成的平台与尖角 */
function binomialSmooth(values: readonly number[], passes = 1): number[] {
  let cur: number[] = values.map((v) => v);
  for (let p = 0; p < passes; p += 1) {
    cur = cur.map((v, i) => {
      const a = cur[Math.max(0, i - 1)] ?? v;
      const b = cur[Math.min(cur.length - 1, i + 1)] ?? v;
      return (a + 2 * v + b) * 0.25;
    });
  }
  return cur;
}

export function buildRiverWaterline(
  river: PascalRiver,
  path: RiverPath,
  profile: RiverProfile,
  terrain: PascalTerrainField,
): RiverWaterline {
  const carved = riverHeightsFromField(terrain);
  const stations = path.stations.map((st) => st.s);
  const rawLeft: number[] = [];
  const rawRight: number[] = [];
  const extra = river.useExistingBed ? 4.8 : 2.8;
  for (const st of path.stations) {
    const nominal = waterHalfWidth(river, path, st.s);
    const maxOffset = nominal + extra;
    const lo = river.useExistingBed ? 0.25 : nominal * 0.55;
    const hi = nominal + extra - 0.2;
    rawLeft.push(clamp(waterlineOffset(path, profile, carved, st.s, -1, maxOffset), lo, hi));
    rawRight.push(clamp(waterlineOffset(path, profile, carved, st.s, 1, maxOffset), lo, hi));
  }
  const smoothSide = (raw: readonly number[]): Float32Array => {
    const median = medianFilter(raw, 2);
    // 下包络保证落在真实水域内，再多轮二项平滑消除 min 算子的尖角 / 平台；
    // 内收量随水面渐隐宽度联动，保证透明渐隐完整落在真实水域内而不出现裁切硬边
    const inset = clamp(river.bankFadeWidth ?? 0.62, 0, 1.4);
    const envelope = lowerEnvelope(median, 2);
    return Float32Array.from(binomialSmooth(envelope, 4), (v) => v - inset);
  };
  return { stations, left: smoothSide(rawLeft), right: smoothSide(rawRight) };
}

/** 按桩号插值平滑水线距中心线的半宽 */
export function sampleRiverWaterline(wl: RiverWaterline, s: number, side: number): number {
  const arr = side > 0 ? wl.right : wl.left;
  const stations = wl.stations;
  if (stations.length === 0) return 0;
  if (s <= stations[0]!) return arr[0] ?? 0;
  const last = stations.length - 1;
  if (s >= stations[last]!) return arr[last] ?? 0;
  let lo = 0;
  let hi = last;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if ((stations[mid] ?? 0) <= s) lo = mid;
    else hi = mid;
  }
  const span = (stations[hi] ?? 0) - (stations[lo] ?? 0);
  const t = span > 1e-8 ? (s - (stations[lo] ?? 0)) / span : 0;
  return (arr[lo] ?? 0) + ((arr[hi] ?? 0) - (arr[lo] ?? 0)) * t;
}

/**
 * 不对称冲积滩与水陆交界湿润带贴面：
 * 精确锚定真实地形水线，凸岸宽缓、凹岸窄陡，向水侧渐降到水下浅滩，
 * 向陆侧渐隐回青草岸坡，避免任何硬直土色岸带。
 */
export function buildRiverAlluvialGeometry(
  river: PascalRiver,
  path: RiverPath,
  profile: RiverProfile,
  terrain: PascalTerrainField,
): THREE.BufferGeometry {
  const carved = riverHeightsFromField(terrain);
  const waterline = buildRiverWaterline(river, path, profile, terrain);
  const rows = Math.max(8, Math.ceil(path.length / 0.4) + 1);
  const cols = 11;
  const positions: number[] = [];
  const uvs: number[] = [];
  const depths: number[] = [];
  const edgeFades: number[] = [];
  const flowS: number[] = [];
  const bars: number[] = [];
  const shores: number[] = [];
  const indices: number[] = [];
  const seed = river.randomSeed ?? 0;
  for (let i = 0; i < rows; i += 1) {
    const s = (i / (rows - 1)) * path.length;
    const st = sampleRiverStation(path, s);
    const waterY = profile.surfaceAt(s);
    const endFade = smoothstep(0, 1.4, s) * (1 - smoothstep(path.length - 2.2, path.length - 0.1, s));
    for (const side of [-1, 1] as const) {
      const bend = clamp(side * st.curvature * 8.5, -1, 1);
      const bar = Math.max(0, bend);
      const landSpan = clamp(river.wetBankWidth ?? 1.35, 0.2, 2.8)
        + bar * 0.5 + Math.max(0, bankWobble(s * 0.8, side, seed)) * 0.15;
      const waterSpan = Math.max(0.08, clamp(river.bankFadeWidth ?? 0.62, 0, 1.4));
      const edge = sampleRiverWaterline(waterline, s, side);
      for (let j = 0; j < cols; j += 1) {
        // d: 相对平滑水线的有符号距离（负=水下浅滩，正=岸上湿润过渡带）
        const t = j / (cols - 1);
        const d = -waterSpan + t * (waterSpan + landSpan);
        const offset = side * (edge + d);
        const x = st.x + st.nx * offset;
        const z = st.z + st.nz * offset;
        const ground = terrainTriangleHeightAt(x, z, carved);
        positions.push(x, ground + 0.018, z);
        uvs.push(x / 3.4, z / 3.4);
        depths.push(waterY - ground);
        edgeFades.push(endFade);
        flowS.push(s);
        bars.push(bar);
        // 与水面一致的符号口径：水域内为正，岸上为负
        shores.push(-d);
      }
    }
  }
  const stride = cols * 2;
  for (let i = 0; i < rows - 1; i += 1) {
    for (let half = 0; half < 2; half += 1) {
      const off = half * cols;
      for (let j = 0; j < cols - 1; j += 1) {
        const a = i * stride + off + j;
        const b = (i + 1) * stride + off + j;
        const c = a + 1;
        const d = b + 1;
        if (half === 0) indices.push(a, c, b, b, c, d);
        else indices.push(a, b, c, b, d, c);
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('aDepth', new THREE.Float32BufferAttribute(depths, 1));
  geo.setAttribute('aEdgeFade', new THREE.Float32BufferAttribute(edgeFades, 1));
  geo.setAttribute('aFlowS', new THREE.Float32BufferAttribute(flowS, 1));
  geo.setAttribute('aBar', new THREE.Float32BufferAttribute(bars, 1));
  geo.setAttribute('aShore', new THREE.Float32BufferAttribute(shores, 1));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

export interface RiverGrassPlacement {
  position: THREE.Vector3;
  rotation: THREE.Euler;
  scale: THREE.Vector3;
  color: THREE.Color;
  phase: number;
}

/** 沿两岸湿润带外侧散布草丛，凸岸冲积滩更密，绝不侵入水面 */
export function planRiverGrass(
  river: PascalRiver,
  path: RiverPath,
  profile: RiverProfile,
  limit = 320,
  terrain?: PascalTerrainField,
): RiverGrassPlacement[] {
  const out: RiverGrassPlacement[] = [];
  if (path.length < 2) return out;
  const carved = terrain ? riverHeightsFromField(terrain) : null;
  const palette = ['#5e7a42', '#6b8748', '#7b9450', '#526d3d', '#8a9752', '#718452'];
  const stride = 0.56;
  for (let s = 0.9; s < path.length - 0.9 && out.length < limit; s += stride) {
    const st = sampleRiverStation(path, s);
    const waterY = profile.surfaceAt(s);
    const half = waterHalfWidth(river, path, s);
    for (const side of [-1, 1] as const) {
      const bend = clamp(side * st.curvature * 8.5, -1, 1);
      const chance = 0.52 + Math.max(0, bend) * 0.36;
      const h = hash(`${river.id}:grass:${Math.round(s * 10)}:${side}`, 1);
      if (h > chance) continue;
      const span = 0.35 + Math.max(0, bend) * 1.7;
      const offset = side * (half + 0.12 + hash(`${river.id}:grass:${Math.round(s * 10)}:${side}`, 2) * span);
      const x = st.x + st.nx * offset;
      const z = st.z + st.nz * offset;
      const ground = carved ? terrainTriangleHeightAt(x, z, carved) : profile.groundAt(s);
      // 只在高于水面 2cm 以上、靠近水线的湿润岸坡生长
      if (ground < waterY + 0.02 || ground > waterY + 1.25) continue;
      const size = 0.22 + hash(`${river.id}:grass:${Math.round(s * 10)}:${side}`, 3) * 0.34;
      out.push({
        position: new THREE.Vector3(x, ground + 0.01, z),
        rotation: new THREE.Euler(0, hash(`${river.id}:grass:${Math.round(s * 10)}:${side}`, 4) * Math.PI * 2, 0),
        scale: new THREE.Vector3(size, size * (0.85 + hash(`${river.id}:grass:${Math.round(s * 10)}:${side}`, 5) * 0.7), size),
        color: new THREE.Color(palette[Math.floor(hash(`${river.id}:grass:${Math.round(s * 10)}:${side}`, 6) * palette.length) % palette.length]!),
        phase: hash(`${river.id}:grass:${Math.round(s * 10)}:${side}`, 7) * Math.PI * 2,
      });
    }
  }
  return out;
}

/** 交叉细叶草簇 InstancedMesh（接收暖阳软阴影，轻微风摆） */
export function buildRiverGrassGeometry(
  placements: readonly RiverGrassPlacement[],
  windUniform?: THREE.IUniform<number>,
): THREE.InstancedMesh {
  // 6 片交叉弯曲叶片组成的草簇，根部暗绿、叶尖亮绿
  const positions: number[] = [];
  const colors: number[] = [];
  const phases: number[] = [];
  const blades = 6;
  const rootColor = new THREE.Color('#3d5430');
  const tipColor = new THREE.Color('#8ea768');
  for (let b = 0; b < blades; b += 1) {
    const angle = (b / blades) * Math.PI * 2 + (b % 2) * 0.31;
    const dx = Math.cos(angle);
    const dz = Math.sin(angle);
    const px = -dz;
    const pz = dx;
    const lean = 0.22 + (b % 3) * 0.07;
    const height = 0.78 + (b % 2) * 0.22;
    const baseW = 0.075;
    const ax = dx * 0.03 + px * baseW;
    const az = dz * 0.03 + pz * baseW;
    const bx = dx * 0.03 - px * baseW;
    const bz = dz * 0.03 - pz * baseW;
    const mx = dx * lean * 0.45;
    const mz = dz * lean * 0.45;
    const tx = dx * lean;
    const tz = dz * lean;
    // 下段梯形 + 上段尖叶
    positions.push(ax, 0, az, bx, 0, bz, mx + px * baseW * 0.45, height * 0.55, mz + pz * baseW * 0.45);
    positions.push(bx, 0, bz, mx - px * baseW * 0.45, height * 0.55, mz - pz * baseW * 0.45, mx + px * baseW * 0.45, height * 0.55, mz + pz * baseW * 0.45);
    positions.push(mx + px * baseW * 0.45, height * 0.55, mz + pz * baseW * 0.45, mx - px * baseW * 0.45, height * 0.55, mz - pz * baseW * 0.45, tx, height, tz);
    for (let v = 0; v < 9; v += 1) {
      const y = positions[positions.length - 9 + v * 3 + 1] ?? 0;
      const c = rootColor.clone().lerp(tipColor, clamp(y / height, 0, 1));
      colors.push(c.r, c.g, c.b);
      phases.push(b * 0.7);
    }
  }
  const source = new THREE.BufferGeometry();
  source.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  source.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  source.setAttribute('aPhase', new THREE.Float32BufferAttribute(phases, 1));
  source.computeVertexNormals();
  const material = new THREE.MeshStandardMaterial({
    color: '#ffffff',
    vertexColors: true,
    side: THREE.DoubleSide,
    roughness: 0.94,
    metalness: 0,
  });
  material.name = 'Pascal river grass';
  const uTime = windUniform ?? { value: 0 };
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uGrassTime = uTime;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aPhase;\nattribute float aInstancePhase;\nuniform float uGrassTime;')
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
float phase = aPhase + aInstancePhase;
float sway = sin(uGrassTime * 1.45 + phase) * 0.05 + sin(uGrassTime * 2.7 + phase * 1.9) * 0.02;
transformed.x += sway * max(0.0, position.y);
transformed.z += sway * 0.6 * max(0.0, position.y);`,
      );
  };
  material.customProgramCacheKey = () => 'pascal-river-grass-v1';
  const inst = new THREE.InstancedMesh(source, material, Math.max(1, placements.length));
  inst.name = 'river-grass';
  inst.count = placements.length;
  const matrix = new THREE.Matrix4();
  const quat = new THREE.Quaternion();
  const extraPhase = new Float32Array(Math.max(1, placements.length));
  for (let i = 0; i < placements.length; i += 1) {
    const p = placements[i]!;
    quat.setFromEuler(p.rotation);
    inst.setMatrixAt(i, matrix.compose(p.position, quat, p.scale));
    inst.setColorAt(i, p.color);
    extraPhase[i] = p.phase;
  }
  source.setAttribute('aInstancePhase', new THREE.InstancedBufferAttribute(extraPhase, 1));
  inst.instanceMatrix.needsUpdate = true;
  if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
  inst.castShadow = true;
  inst.receiveShadow = true;
  inst.computeBoundingBox();
  inst.computeBoundingSphere();
  material.addEventListener('dispose', () => source.dispose());
  return inst;
}
