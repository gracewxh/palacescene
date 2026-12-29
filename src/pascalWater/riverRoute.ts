/**
 * 自然河流中心线、连续纵坡与断面轮廓。
 *
 * 中心线由多尺度确定性噪声驱动，形成不对称蜿蜒；
 * 纵坡由「级内缓流浅滩 + 局部陡坎跌水」组成，总落差精确等于 river.drop，
 * 河道两侧在地形高度图上雕出平滑非对称谷坡，与地形青草岸自然衔接。
 * 坐标口径与项目一致：+Z 北 / -Z 南 / -X 东 / +X 西，单位米。
 */
import { TERRAIN_COLS, TERRAIN_SIZE, TERRAIN_SPACING } from '../builders/terrainBuilder';
import { surfaceHeightAt } from './pondBasin';
import type { PascalRiver, PascalTerrainField, Point2 } from './types';

/** 把编辑器 Float 高度图量化成 Pascal Int16 地形场（step=0.01m，与 Pascal 一致） */
export function terrainFieldFromHeights(heights: ArrayLike<number>): PascalTerrainField {
  const step = 0.01;
  const data = new Int16Array(TERRAIN_COLS * TERRAIN_COLS);
  for (let i = 0; i < data.length; i += 1) {
    const h = heights[i] ?? 0;
    data[i] = Number.isFinite(h)
      ? Math.max(-32768, Math.min(32767, Math.round(h / step)))
      : 0;
  }
  return {
    origin: [-TERRAIN_SIZE / 2, -TERRAIN_SIZE / 2],
    spacing: TERRAIN_SPACING,
    cols: TERRAIN_COLS,
    rows: TERRAIN_COLS,
    step,
    heights: data,
  };
}

export interface RiverStation {
  /** 沿中心线累计弧长（米） */
  s: number;
  x: number;
  z: number;
  /** 单位切向（上游 → 下游） */
  tx: number;
  tz: number;
  /** 单位法向（切向右手侧） */
  nx: number;
  nz: number;
  /** 该站点的局部河宽（米，由 widthVariation + randomSeed 确定性生成） */
  width: number;
  /** 有符号曲率（1/m）：>0 表示向 +n 侧弯曲，+n 为凸岸冲积滩、-n 为凹岸陡壁 */
  curvature: number;
}

export interface RiverPath {
  stations: readonly RiverStation[];
  length: number;
}

export interface RiverPathOptions {
  spacing?: number;
  /** 河岸曲率强度 0..1 */
  curvature?: number;
  /** 河宽起伏幅度 0..1 */
  widthVariation?: number;
  /** 基准河宽（米） */
  width?: number;
  /** 曲率 / 河宽共用的随机种子 */
  seed?: number;
}

/** 由中心线推导稳定默认种子（兼容旧存档） */
export function defaultRiverSeed(centerline: readonly Point2[]): number {
  let h = 2166136261;
  for (const p of centerline) {
    h = Math.imul(h ^ Math.round(p[0] * 100), 16777619);
    h = Math.imul(h ^ Math.round(p[1] * 100), 16777619);
  }
  return (h >>> 0) % 1000000;
}

/** 创建河流时取一个新的随机种子 */
export function randomRiverSeed(): number {
  return Math.floor(Math.random() * 1000000);
}

function seededRandom(seed: number, index: number): number {
  let h = Math.imul((Math.trunc(seed) | 0) ^ 0x9e3779b9, 0x85ebca6b);
  h = Math.imul(h ^ index, 0xc2b2ae35);
  h ^= h >>> 16;
  return ((h >>> 0) % 100000) / 100000;
}

export interface RiverProfile {
  /** 河床设计标高 bed(s) */
  bedAt: (s: number) => number;
  /** 沿河连续纵坡地面标高 groundAt(s)（地形雕刻的目标剖面） */
  groundAt: (s: number) => number;
  /** 连续水面标高 surfaceAt(s)：级内浅滩缓降、跌坎处陡降 */
  surfaceAt: (s: number) => number;
  /** 各级水平水面标高（长度 = steps） */
  levels: readonly number[];
  /** 各级起始桩号（长度 = steps + 1） */
  stepStarts: readonly number[];
  /** 跌坎中心桩号（长度 = steps - 1；无落差时为空） */
  fallPositions: readonly number[];
  /** 跌坎过渡带宽度（米） */
  fallWidth: number;
  startGround: number;
  startBed: number;
  endBed: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/** 确定性一维平滑值噪声（-1..1），用于自然蜿蜒与河宽起伏 */
function noise1D(x: number, seed: number): number {
  const i = Math.floor(x);
  const f = x - i;
  const u = f * f * (3 - 2 * f);
  return seededRandom(seed, i) * (1 - u) + seededRandom(seed, i + 1) * u;
}

/** 多尺度分形噪声（-1..1）：低频决定大弯，高频提供岸线不规则细节 */
function fbm1D(x: number, seed: number, octaves = 3): number {
  let sum = 0;
  let amp = 0.55;
  let freq = 1;
  let norm = 0;
  for (let k = 0; k < octaves; k += 1) {
    sum += (noise1D(x * freq, seed + k * 131) * 2 - 1) * amp;
    norm += amp;
    amp *= 0.48;
    freq *= 2.07;
  }
  return sum / norm;
}

function dist2(a: Point2, b: Point2): number {
  const dx = b[0] - a[0];
  const dz = b[1] - a[1];
  return Math.hypot(dx, dz);
}

/** Catmull-Rom 样条插值 + 等弧长重采样，把用户拖拽的折线变为平顺河道中心线 */
export function resampleCenterline(
  points: readonly Point2[],
  spacing = 0.75,
): Point2[] {
  const clean: Point2[] = [];
  for (const p of points) {
    if (!Number.isFinite(p[0]) || !Number.isFinite(p[1])) continue;
    if (clean.length === 0 || dist2(clean[clean.length - 1]!, p) > 1e-4) clean.push([p[0], p[1]]);
  }
  if (clean.length < 2) return [];
  const step = Math.max(0.3, spacing);
  const dense: Point2[] = [clean[0]!];
  for (let i = 0; i < clean.length - 1; i += 1) {
    const p0 = clean[Math.max(0, i - 1)]!;
    const p1 = clean[i]!;
    const p2 = clean[i + 1]!;
    const p3 = clean[Math.min(clean.length - 1, i + 2)]!;
    // 按控制点间距自适应细分，避免长段样条被 10 段直线近似出折角
    const subs = Math.min(80, Math.max(10, Math.ceil(dist2(p1, p2) / 0.25)));
    for (let k = 1; k <= subs; k += 1) {
      const t = k / subs;
      const t2 = t * t;
      const t3 = t2 * t;
      const x = 0.5 * (
        2 * p1[0] +
        (-p0[0] + p2[0]) * t +
        (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 +
        (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3
      );
      const z = 0.5 * (
        2 * p1[1] +
        (-p0[1] + p2[1]) * t +
        (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 +
        (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3
      );
      dense.push([x, z]);
    }
  }
  const out: Point2[] = [dense[0]!];
  let carry = 0;
  for (let i = 1; i < dense.length; i += 1) {
    const prev = dense[i - 1]!;
    const cur = dense[i]!;
    const seg = dist2(prev, cur);
    if (seg <= 1e-8) continue;
    let remaining = seg;
    let from = prev;
    while (carry + remaining >= step) {
      const need = step - carry;
      const t = need / remaining;
      const nx = from[0] + (cur[0] - from[0]) * t;
      const nz = from[1] + (cur[1] - from[1]) * t;
      out.push([nx, nz]);
      from = [nx, nz];
      remaining -= need;
      carry = 0;
    }
    carry += remaining;
  }
  if (dist2(out[out.length - 1]!, dense[dense.length - 1]!) > step * 0.4) {
    out.push([dense[dense.length - 1]![0], dense[dense.length - 1]![1]]);
  }
  return out.length >= 2 ? out : [];
}

/** 二项核 [1,2,1]/4 平滑：消除离散噪声的曲率尖点，端点值保持不变 */
function smoothSeries(values: readonly number[], passes = 1): number[] {
  let cur: number[] = values.map((v) => v);
  for (let p = 0; p < passes; p += 1) {
    cur = cur.map((v, i) => {
      if (i === 0 || i === cur.length - 1) return v;
      const a = cur[i - 1] ?? v;
      const b = cur[i + 1] ?? v;
      return (a + 2 * v + b) * 0.25;
    });
  }
  return cur;
}

/** 逐点二项低通（固定首尾端点），用于迭代削减中心线尖角 */
function smoothPoints(points: readonly Point2[]): Point2[] {
  return points.map((p, i) => {
    if (i === 0 || i === points.length - 1) return p;
    const a = points[i - 1]!;
    const b = points[i + 1]!;
    return [(a[0] + 2 * p[0] + b[0]) * 0.25, (a[1] + 2 * p[1] + b[1]) * 0.25] as Point2;
  });
}

/** 相邻段最大转向角（度）：0 表示完全直线 */
function maxTurnAngleDeg(points: readonly Point2[]): number {
  let max = 0;
  for (let i = 1; i < points.length - 1; i += 1) {
    const ax = points[i - 1]![0] - points[i]![0];
    const az = points[i - 1]![1] - points[i]![1];
    const bx = points[i + 1]![0] - points[i]![0];
    const bz = points[i + 1]![1] - points[i]![1];
    const denom = Math.hypot(ax, az) * Math.hypot(bx, bz);
    if (denom < 1e-8) continue;
    max = Math.max(max, Math.acos(clamp((ax * bx + az * bz) / denom, -1, 1)));
  }
  return (max * 180) / Math.PI;
}

/**
 * 在用户拖拽的折线基础上叠加确定式的河岸蜿蜒（曲率 + 随机种子）。
 * 两端包络为 0 且一阶导数为 0，保证起点 / 终点与用户绘制顺滑重合；同一 seed 结果完全可复现。
 * 振幅按河长约束，并经曲率受限低通，保证任意种子 / 河长下都不会出现折线尖角。
 */
export function meanderCenterline(
  centerline: readonly Point2[],
  options: RiverPathOptions = {},
): Point2[] {
  const spacing = options.spacing ?? 0.75;
  const points = resampleCenterline(centerline, spacing);
  const curvature = clamp(options.curvature ?? 0, 0, 1);
  if (points.length < 2 || curvature <= 0.001) return points;
  const seed = options.seed ?? defaultRiverSeed(centerline);
  let length = 0;
  for (let i = 1; i < points.length; i += 1) length += dist2(points[i - 1]!, points[i]!);
  if (length < 2) return points;
  const step = length / (points.length - 1);
  const baseWidth = options.width ?? 4.2;
  // 振幅受河长约束：短河道不会因过大横移形成急弯折线
  const amplitude = curvature * Math.min(length * 0.24, Math.max(4.2, baseWidth * 2.6));
  const phase = seededRandom(seed, 73) * Math.PI * 2;
  const lobes = 1.6 + seededRandom(seed, 79) * 1.1;
  // 最短波长至少跨越 14 个采样点（Nyquist 安全裕量），保证中心线 C1 顺滑
  const minWave = Math.max(12, step * 14);
  const primaryWave = Math.max(minWave * 1.5, length / 5.2);
  const detailWave = Math.max(minWave, length / 8.5);
  const rawOffsets = points.map((_, i) => {
    const u = i / (points.length - 1);
    const s = u * length;
    // 端点一阶导数为 0 的包络：不会在起止点折出尖角
    const envelope = Math.pow(Math.sin(Math.PI * u), 1.4);
    // 主导 S 弯 + 米制低通扰动：每种种子都形成明显而不同的蜿蜒，且两端与用户绘制重合
    const meander =
      0.72 * Math.sin(u * Math.PI * lobes + phase) +
      0.44 * (noise1D(s / primaryWave + seededRandom(seed, 17) * 10, seed + 17) - 0.5) +
      0.12 * (noise1D(s / detailWave + seededRandom(seed, 991) * 10, seed + 991) - 0.5);
    return envelope * amplitude * meander;
  });
  const offsets = smoothSeries(rawOffsets, 3);
  let curved: Point2[] = points.map((p, i) => {
    const prev = points[Math.max(0, i - 1)]!;
    const next = points[Math.min(points.length - 1, i + 1)]!;
    let tx = next[0] - prev[0];
    let tz = next[1] - prev[1];
    const len = Math.hypot(tx, tz) || 1;
    tx /= len;
    tz /= len;
    const nx = -tz;
    const nz = tx;
    const off = offsets[i] ?? 0;
    return [p[0] + nx * off, p[1] + nz * off] as Point2;
  });
  // 曲率受限：相邻段转向超过 5° 时迭代低通，直到曲线在采样尺度上真正顺滑
  for (let pass = 0; pass < 48 && maxTurnAngleDeg(curved) > 5; pass += 1) {
    curved = smoothPoints(curved);
  }
  return curved;
}

/** 由等距中心线点构建带切向 / 法向 / 桩号 / 局部河宽的路径 */
export function buildRiverPath(
  centerline: readonly Point2[],
  options: RiverPathOptions = {},
): RiverPath {
  const points = meanderCenterline(centerline, options);
  if (points.length < 2) return { stations: [], length: 0 };
  const baseWidth = options.width ?? 4.2;
  const variation = clamp(options.widthVariation ?? 0, 0, 1);
  const seed = options.seed ?? defaultRiverSeed(centerline);
  const bendScale = Math.max(1.6, points.length * 0.75 / 22);
  const stations: RiverStation[] = [];
  let s = 0;
  for (let i = 0; i < points.length; i += 1) {
    const cur = points[i]!;
    if (i > 0) s += dist2(points[i - 1]!, cur);
    const prev = points[Math.max(0, i - 1)]!;
    const next = points[Math.min(points.length - 1, i + 1)]!;
    let tx = next[0] - prev[0];
    let tz = next[1] - prev[1];
    const len = Math.hypot(tx, tz) || 1;
    tx /= len;
    tz /= len;
    const u = i / (points.length - 1);
    // 下游汇水渐宽 + 多尺度河宽起伏，全部由 variation 缩放，保证 0 时宽度严格不变
    const widen = 0.1 * u;
    const wobble = 0.55 * fbm1D(u * bendScale * 3.1, seed + 211, 3) +
      0.22 * fbm1D(u * bendScale * 8.4, seed + 733, 2);
    const widthScale = clamp(1 + variation * (widen + wobble), 0.58, 1.55);
    stations.push({
      s, x: cur[0], z: cur[1], tx, tz, nx: -tz, nz: tx,
      width: baseWidth * widthScale,
      curvature: 0,
    });
  }
  // 有符号曲率（经 5 点平滑）：决定哪一侧是凹岸冲刷、哪一侧是凸岸冲积滩
  const raw: number[] = stations.map((_, i) => {
    const a = stations[Math.max(0, i - 1)]!;
    const b = stations[Math.min(stations.length - 1, i + 1)]!;
    const ds = Math.max(0.001, b.s - a.s);
    return ((b.tx - a.tx) * a.nx + (b.tz - a.tz) * a.nz) / ds;
  });
  for (let i = 0; i < stations.length; i += 1) {
    let sum = 0;
    let n = 0;
    for (let k = -2; k <= 2; k += 1) {
      const j = i + k;
      if (j >= 0 && j < raw.length) { sum += raw[j]!; n += 1; }
    }
    stations[i]!.curvature = sum / Math.max(1, n);
  }
  return { stations, length: s };
}

/** 从 PascalRiver 生成路径；注入已有河床时严格沿用户中心线，不叠加程序蜿蜒 */
export function riverPathOf(river: PascalRiver, spacing?: number): RiverPath {
  return buildRiverPath(river.centerline, {
    spacing,
    curvature: river.useExistingBed ? 0 : (river.curvature ?? 0.55),
    widthVariation: river.widthVariation ?? 0.4,
    width: river.width,
    seed: river.randomSeed ?? defaultRiverSeed(river.centerline),
  });
}

/** 查询任意世界坐标到中心线的最近站点与横向有符号距离 */
export function nearestRiverStation(
  path: RiverPath,
  x: number,
  z: number,
): { station: RiverStation; distance: number; signed: number } | null {
  let best: RiverStation | null = null;
  let bestSq = Infinity;
  for (const st of path.stations) {
    const dx = x - st.x;
    const dz = z - st.z;
    const sq = dx * dx + dz * dz;
    if (sq < bestSq) {
      bestSq = sq;
      best = st;
    }
  }
  if (!best) return null;
  const signed = (x - best.x) * best.nx + (z - best.z) * best.nz;
  return { station: best, distance: Math.sqrt(bestSq), signed };
}

/** 按桩号线性插值站点（用于跌坎 / 水面横断面精确采样） */
export function sampleRiverStation(path: RiverPath, s: number): RiverStation {
  const stations = path.stations;
  if (stations.length === 0) return { s: 0, x: 0, z: 0, tx: 0, tz: 1, nx: -1, nz: 0, width: 4.2, curvature: 0 };
  if (s <= 0) return stations[0]!;
  if (s >= path.length) return stations[stations.length - 1]!;
  let lo = 0;
  let hi = stations.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if ((stations[mid]?.s ?? 0) <= s) lo = mid;
    else hi = mid;
  }
  const a = stations[lo]!;
  const b = stations[hi]!;
  const span = b.s - a.s;
  const t = span > 1e-8 ? (s - a.s) / span : 0;
  let tx = a.tx + (b.tx - a.tx) * t;
  let tz = a.tz + (b.tz - a.tz) * t;
  const len = Math.hypot(tx, tz) || 1;
  tx /= len;
  tz /= len;
  return {
    s,
    x: a.x + (b.x - a.x) * t,
    z: a.z + (b.z - a.z) * t,
    tx,
    tz,
    nx: -tz,
    nz: tx,
    width: a.width + (b.width - a.width) * t,
    curvature: a.curvature + (b.curvature - a.curvature) * t,
  };
}

export interface RiverCorridor {
  /** 河底平段半宽 */
  flat: number;
  /** 河床网格外缘半宽 */
  bankHalf: number;
  /** 地形裁剪半宽（略窄于河床网格外缘，形成搭接） */
  cutoutHalf: number;
  /** 阶梯河谷向外接回原地面的半宽 */
  outerHalf: number;
}

/** 固定窄带断面（支持局部随机河宽）：高度差由真实地形河谷承载，不随落差外扩 */
export function riverCorridorWidths(river: PascalRiver, localWidth = river.width): RiverCorridor {
  const flat = localWidth * 0.42;
  const bankHalf = localWidth * 0.5 + 0.7;
  const cutoutHalf = bankHalf - 0.5;
  const outerHalf = bankHalf + Math.max(3.4, Math.min(5.2, 0.9 * river.drop + 1.4));
  return { flat, bankHalf, cutoutHalf, outerHalf };
}

/**
 * 按河流参数生成纵坡阶梯：地面与河床在跌坎处以 smoothstep 陡降，
 * 总落差精确等于 river.drop，河床相对当地阶梯地面始终保持 depth 深度。
 */
export function buildRiverProfile(
  river: PascalRiver,
  path: RiverPath,
  terrain: PascalTerrainField,
): RiverProfile {
  // 注入模式：水位与跌坎全部来自已挖好的真实河床，不再套用参数化纵坡
  if (river.useExistingBed) return buildInjectedRiverProfile(river, path, terrain);
  const length = Math.max(0.001, path.length);
  const steps = clamp(Math.round(river.steps), 1, 5);
  const drop = clamp(river.drop, 0, 20);
  const start = path.stations[0] ?? { x: 0, z: 0, nx: -1, nz: 0 };
  // 在河谷开挖带之外采样上游原地面，保证重复雕刻 / 改参数时 startGround 不漂移
  const probe = riverCorridorWidths(river, river.width * 1.55).outerHalf + TERRAIN_SPACING * 3;
  const startGround = 0.5 * (
    surfaceHeightAt(terrain, start.x + start.nx * probe, start.z + start.nz * probe) +
    surfaceHeightAt(terrain, start.x - start.nx * probe, start.z - start.nz * probe)
  );
  // 跌坎留出自然跌水段宽度，配合级内浅滩缓降，避免「平板 + 垂直玻璃墙」的阶梯感
  const fallWidth = clamp(river.width * 0.48, 1.3, 2.6);
  const stepStarts = Array.from({ length: steps + 1 }, (_, k) => (k * length) / steps);
  const fallCount = steps - 1;
  const perFall = fallCount > 0 ? drop / fallCount : 0;
  const riffleDrop = perFall * 0.34;
  const fallDrop = perFall - riffleDrop;
  const seed = river.randomSeed ?? defaultRiverSeed(river.centerline);
  const fallPositions: number[] = [];
  if (drop > 0.05) {
    for (let k = 0; k < fallCount; k += 1) {
      const span = stepStarts[k + 1]! - stepStarts[k]!;
      // 跌坎落在每一级的中后段，位置带确定性偏移，不机械等距
      const ratio = 0.66 + (seededRandom(seed, 41 + k) - 0.5) * 0.18;
      fallPositions.push(clamp(stepStarts[k]! + span * ratio, fallWidth, length - fallWidth * 0.5));
    }
  }
  const dropAt = (s: number): number => {
    // 平缓河道（drop <= 0.05）没有跌坎，直接返回零落差，避免读取空 fallPositions 产生 NaN
    if (fallPositions.length === 0) return 0;
    const clamped = clamp(s, 0, length);
    let fall = 0;
    for (let k = 0; k < fallCount; k += 1) {
      const fp = fallPositions[k];
      if (fp === undefined) continue;
      const lip = fp - fallWidth * 0.5;
      // 级内浅滩：缓慢而连续地下降；跌坎：集中落差形成急流 / 跌水
      fall += riffleDrop * smoothstep(stepStarts[k]!, lip, clamped);
      fall += fallDrop * smoothstep(lip, fp + fallWidth * 0.5, clamped);
    }
    return fall;
  };
  // 连续纵坡的河谷地面标高：由地形高度图真实雕刻承载高度差
  const groundAt = (s: number): number => startGround - dropAt(s);
  const surfaceAt = (s: number): number => groundAt(s) - river.depth * 0.28;
  const bedAt = (s: number): number => groundAt(s) - river.depth - 0.15;
  const levels = Array.from({ length: steps }, (_, k) => surfaceAt(stepStarts[k]!));
  const startBed = bedAt(0);
  return {
    bedAt,
    groundAt,
    surfaceAt,
    levels,
    stepStarts,
    fallPositions,
    fallWidth,
    startGround,
    startBed,
    endBed: bedAt(length),
  };
}

/**
 * 生成地形裁剪用的河道带状多边形（世界 XZ）。
 * 控制点数限制在 48 以内，与 terrainBuilder 的 MAX_POOL_CUTOUT_POINTS=64 兼容。
 */
export function riverCutoutOutline(
  river: PascalRiver,
  path: RiverPath,
  maxPerSide = 30,
): Point2[] {
  const stations = path.stations;
  if (stations.length < 2) return [];
  const count = Math.min(maxPerSide, stations.length);
  const left: Point2[] = [];
  const right: Point2[] = [];
  for (let i = 0; i < count; i += 1) {
    const idx = Math.round((i / Math.max(1, count - 1)) * (stations.length - 1));
    const st = stations[idx]!;
    const half = riverCorridorWidths(river, st.width).cutoutHalf;
    left.push([st.x + st.nx * half, st.z + st.nz * half]);
    right.push([st.x - st.nx * half, st.z - st.nz * half]);
  }
  return [...left, ...right.reverse()];
}

/**
 * 在基础地形高度图上真实雕刻自然河谷（只下挖、不抬高，结果幂等）。
 *
 * - 河槽中心降至 bedAt(s)，水面悬浮其上，地形本身就是青草岸坡与河床；
 * - 谷岸为非对称缓坡，宽度受多尺度噪声扰动，外缘平滑接回原地形，
 *   不再对地形做 discard 裁剪，消除硬直土色岸带与边缘锯齿。
 */
export function applyRiverExcavation(
  baseHeights: Float32Array,
  rivers: readonly PascalRiver[],
): Float32Array {
  // 「使用已有河床」的河流不参与地形雕刻，保留用户事先挖好的槽
  const autoRivers = rivers.filter((r) => !r.useExistingBed);
  if (autoRivers.length === 0) return baseHeights;
  const out = Float32Array.from(baseHeights);
  const baseField = terrainFieldFromHeights(baseHeights);
  for (const river of autoRivers) {
    const path = riverPathOf(river);
    if (path.stations.length < 2) continue;
    const profile = buildRiverProfile(river, path, baseField);
    const seed = river.randomSeed ?? defaultRiverSeed(river.centerline);
    const maxOuter = riverCorridorWidths(river, river.width * 1.55).outerHalf + 1.2;
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const st of path.stations) {
      minX = Math.min(minX, st.x - maxOuter);
      maxX = Math.max(maxX, st.x + maxOuter);
      minZ = Math.min(minZ, st.z - maxOuter);
      maxZ = Math.max(maxZ, st.z + maxOuter);
    }
    const c0 = Math.max(0, Math.floor((minX + TERRAIN_SIZE / 2) / TERRAIN_SPACING));
    const c1 = Math.min(TERRAIN_COLS - 1, Math.ceil((maxX + TERRAIN_SIZE / 2) / TERRAIN_SPACING));
    const r0 = Math.max(0, Math.floor((minZ + TERRAIN_SIZE / 2) / TERRAIN_SPACING));
    const r1 = Math.min(TERRAIN_COLS - 1, Math.ceil((maxZ + TERRAIN_SIZE / 2) / TERRAIN_SPACING));
    for (let r = r0; r <= r1; r += 1) {
      const z = -TERRAIN_SIZE / 2 + r * TERRAIN_SPACING;
      for (let c = c0; c <= c1; c += 1) {
        const x = -TERRAIN_SIZE / 2 + c * TERRAIN_SPACING;
        const near = nearestRiverStation(path, x, z);
        if (!near) continue;
        const { cutoutHalf } = riverCorridorWidths(river, near.station.width);
        const s = near.station.s;
        const side = near.signed >= 0 ? 1 : -1;
        // 有符号曲率决定凹凸岸：河道向 +n 弯时，+n 为凸岸淤积浅滩，-n 为凹岸冲刷陡壁
        const bend = clamp(side * near.station.curvature * 8.5, -1, 1);
        const bar = Math.max(0, bend);
        const cut = Math.max(0, -bend);
        // 河岸紧贴设计河宽抬升：凸岸略缓、凹岸略陡，避免粗地形在过宽的缓坡上穿出河心形成三角岛
        const bankNoise = fbm1D(s * 0.38 + side * 7.3, seed + 409, 2);
        const inner = Math.max(
          0.18,
          cutoutHalf * 0.62 + bankNoise * 0.2 + bar * cutoutHalf * 0.2 - cut * cutoutHalf * 0.14,
        );
        const outer = cutoutHalf + 1.55 + bankNoise * 0.35 + bar * 0.9 - cut * 0.35;
        const dist = near.distance
          + (side > 0 ? 0.25 : -0.2) * cutoutHalf * 0.4
          - bar * cutoutHalf * 0.22;
        if (dist > outer) continue;
        const idx = r * TERRAIN_COLS + c;
        const base = baseHeights[idx] ?? 0;
        // 谷壁外缘以「不低于上游地面的原地面」为锚点，保证重复雕刻幂等
        const rim = Math.max(base, profile.startGround);
        // 凸岸谷底略抬形成水下浅滩，幅度始终低于岸顶锚点
        const barLift = Math.min(Math.max(0, (rim - profile.bedAt(s)) * 0.2), 0.42) * bar;
        const valley = profile.bedAt(s) + barLift;
        const t = smoothstep(inner, outer, dist);
        const target = valley * (1 - t) + rim * t;
        out[idx] = Math.min(out[idx]!, target);
      }
    }
  }
  return out;
}

/** 中值滤波：剔除粗地形三角尖峰造成的个别异常槽底采样 */
function medianSeries(values: readonly number[], radius = 2): number[] {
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

/** 非增最小二乘回归（PAVA）：合并反坡相邻段，得到严格单调下降的自然纵坡 */
function nonIncreasingRegression(values: readonly number[]): number[] {
  const blocks: Array<{ sum: number; count: number; start: number; end: number }> = [];
  for (let i = 0; i < values.length; i += 1) {
    blocks.push({ sum: values[i] ?? 0, count: 1, start: i, end: i });
    while (blocks.length >= 2) {
      const b = blocks[blocks.length - 1]!;
      const a = blocks[blocks.length - 2]!;
      if (a.sum / a.count >= b.sum / b.count) break;
      blocks.splice(blocks.length - 2, 2, {
        sum: a.sum + b.sum,
        count: a.count + b.count,
        start: a.start,
        end: b.end,
      });
    }
  }
  const out = new Array<number>(values.length).fill(0);
  for (const block of blocks) {
    const mean = block.sum / block.count;
    for (let i = block.start; i <= block.end; i += 1) out[i] = mean;
  }
  return out;
}

/** 沿横断面取已挖河槽的最低槽底高程 */
function carvedBedFloorAt(terrain: PascalTerrainField, st: RiverStation, half: number): number {
  const steps = 9;
  let min = Infinity;
  for (let k = 0; k <= steps; k += 1) {
    const off = -half + (k / steps) * half * 2;
    const h = surfaceHeightAt(terrain, st.x + st.nx * off, st.z + st.nz * off);
    if (Number.isFinite(h) && h < min) min = h;
  }
  return Number.isFinite(min) ? min : 0;
}

/**
 * 注入模式：把中心线轻微吸附到已挖槽心，避免参数曲线与手挖河槽横向错开。
 * 修正量严格限幅，只做局部纠偏，不会跳到相邻沟谷。
 */
export function snapRiverPathToBed(
  path: RiverPath,
  river: PascalRiver,
  terrain: PascalTerrainField,
): RiverPath {
  if (path.stations.length < 2) return path;
  const maxSnap = Math.min(2.0, Math.max(0.6, river.width * 0.45));
  const search = maxSnap + Math.max(1.0, river.width * 0.4);
  const offsets = path.stations.map((st) => {
    const steps = Math.max(11, Math.ceil((search * 2) / 0.35));
    let bestOff = 0;
    let bestH = Infinity;
    for (let k = 0; k <= steps; k += 1) {
      const off = -search + (k / steps) * search * 2;
      const h = surfaceHeightAt(terrain, st.x + st.nx * off, st.z + st.nz * off);
      if (Number.isFinite(h) && h < bestH) {
        bestH = h;
        bestOff = off;
      }
    }
    return clamp(bestOff, -maxSnap, maxSnap);
  });
  const smooth = smoothSeries(smoothSeries(offsets, 2), 2);
  const snapped = path.stations.map((st, i) => ({
    ...st,
    x: st.x + st.nx * (smooth[i] ?? 0),
    z: st.z + st.nz * (smooth[i] ?? 0),
  }));
  let s = 0;
  for (let i = 0; i < snapped.length; i += 1) {
    const cur = snapped[i]!;
    if (i > 0) {
      const prevPt = snapped[i - 1]!;
      s += dist2([prevPt.x, prevPt.z], [cur.x, cur.z]);
    }
    cur.s = s;
    const prev = snapped[Math.max(0, i - 1)]!;
    const next = snapped[Math.min(snapped.length - 1, i + 1)]!;
    let tx = next.x - prev.x;
    let tz = next.z - prev.z;
    const len = Math.hypot(tx, tz) || 1;
    tx /= len;
    tz /= len;
    cur.tx = tx;
    cur.tz = tz;
    cur.nx = -tz;
    cur.nz = tx;
  }
  return { stations: snapped, length: s };
}

/**
 * 注入模式纵坡：沿已挖槽底采样 → 中值去尖峰 → 单调非增回归 → 抬高水位。
 * 跌坎位置由纵坡显著陡降处自动识别，用于坡脚翻滚白浪；平缓河床无跌坎。
 */
export function buildInjectedRiverProfile(
  river: PascalRiver,
  path: RiverPath,
  terrain: PascalTerrainField,
): RiverProfile {
  const length = Math.max(0.001, path.length);
  const offset = clamp(river.waterLevelOffset ?? 0.35, -0.3, 2.5);
  const halfBed = Math.max(0.8, river.width * 0.38);
  const raw = path.stations.map((st) => carvedBedFloorAt(terrain, st, halfBed) + offset);
  const trend = nonIncreasingRegression(smoothSeries(medianSeries(raw, 2), 2));
  const surfaceValues = nonIncreasingRegression(smoothSeries(trend, 2));

  const surfaceAt = (s: number): number => {
    const clamped = clamp(s, 0, length);
    const stations = path.stations;
    if (stations.length === 0) return 0;
    if (clamped <= (stations[0]?.s ?? 0)) return surfaceValues[0] ?? 0;
    let lo = 0;
    let hi = stations.length - 1;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if ((stations[mid]?.s ?? 0) <= clamped) lo = mid;
      else hi = mid;
    }
    const span = (stations[hi]?.s ?? 0) - (stations[lo]?.s ?? 0);
    const t = span > 1e-8 ? (clamped - (stations[lo]?.s ?? 0)) / span : 0;
    const a = surfaceValues[lo] ?? 0;
    const b = surfaceValues[hi] ?? a;
    return a + (b - a) * t;
  };

  // 从真实纵坡陡降处识别跌坎：显著大于平均坡降的连续陡坡聚为一处
  const fallWidth = clamp(river.width * 0.48, 1.3, 2.6);
  const slopes: Array<{ s: number; slope: number }> = [];
  for (let i = 1; i < path.stations.length; i += 1) {
    const ds = Math.max(1e-4, (path.stations[i]?.s ?? 0) - (path.stations[i - 1]?.s ?? 0));
    slopes.push({
      s: path.stations[i]?.s ?? 0,
      slope: ((surfaceValues[i - 1] ?? 0) - (surfaceValues[i] ?? 0)) / ds,
    });
  }
  const meanSlope = slopes.reduce((sum, v) => sum + v.slope, 0) / Math.max(1, slopes.length);
  const threshold = Math.max(0.085, meanSlope * 2.4);
  const clusters: Array<{ sumS: number; sumW: number; maxS: number; maxSlope: number }> = [];
  for (const item of slopes) {
    if (item.slope < threshold || item.s <= fallWidth || item.s >= length - fallWidth * 0.5) continue;
    const last = clusters[clusters.length - 1];
    if (last && item.s - last.maxS < fallWidth * 2.2) {
      last.sumS += item.s * item.slope;
      last.sumW += item.slope;
      if (item.slope > last.maxSlope) {
        last.maxSlope = item.slope;
        last.maxS = item.s;
      }
    } else {
      clusters.push({ sumS: item.s * item.slope, sumW: item.slope, maxS: item.s, maxSlope: item.slope });
    }
  }
  const fallPositions = clusters
    .slice(0, 4)
    .map((c) => c.sumS / Math.max(1e-6, c.sumW))
    .sort((a, b) => a - b);

  const stepStarts = [0, ...fallPositions.map((fp) => clamp(fp + fallWidth * 0.5, 0, length)), length];
  const levels = stepStarts.slice(0, -1).map((v) => surfaceAt(v));
  const groundAt = (s: number): number => surfaceAt(s) + river.depth * 0.28;
  const bedAt = (s: number): number => surfaceAt(s) - river.depth - 0.15;
  return {
    bedAt,
    groundAt,
    surfaceAt,
    levels,
    stepStarts,
    fallPositions,
    fallWidth,
    startGround: groundAt(0),
    startBed: bedAt(0),
    endBed: bedAt(length),
  };
}
