/**
 * Pascal 人工湖几何与自然湖式湖盆实现：
 * 湖底 `pool-shell-floor`（青草岸坡 → 鹅卵石湖底）、水面 `pool-water`；
 * 旧版直壁 `pool-shell-walls` / 压顶 `pool-coping` 保留为兼容导出，不再挂到人工湖装配。
 */
import * as THREE from 'three';
import { TERRAIN_COLS, TERRAIN_SIZE, TERRAIN_SPACING } from '../builders/terrainBuilder';
import type { PascalPool, PoolShape, Point2 } from './types';

export type PoolPoint = readonly [number, number];
const EPS = 1e-8;
/** 岸线外侧软过渡带（米）：湖底裙边与水面裁剪的额外覆盖宽度，不参与地形下挖 */
export const LAKE_SHORE_SOFT = 0.55;
/** 湖底贴面沿 +Y 的微小抬升：与地形共用三角拓扑后仅需避免深度冲突 */
export const LAKE_BED_LIFT = 0.04;

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / Math.max(EPS, edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/** 岸坡水平宽度（米）：从岸线下沉到平底的过渡带 */
export function poolBankWidth(pool: Pick<PascalPool, 'rx' | 'rz' | 'bankWidth'>): number {
  const halfMin = Math.max(0.5, Math.min(pool.rx, pool.rz));
  // 岸坡不超过短半轴，保证湖心能平滑下沉到设定深度
  const maxBank = Math.min(6, halfMin * 0.9);
  if (typeof pool.bankWidth === 'number' && Number.isFinite(pool.bankWidth)) {
    return Math.max(0.8, Math.min(maxBank, pool.bankWidth));
  }
  // 默认跨约 1~2 个地形格距（1.5625m），避免高度图形成近似竖直的陡坎
  return Math.max(0.8, Math.min(3.4, Math.max(2.2, halfMin * 0.8), maxBank));
}

/** 点到世界轮廓的有符号距离：内部为负，外部为正 */
export function polygonDistance(x: number, z: number, polygon: readonly PoolPoint[]): number {
  let inside = false;
  let minSquared = Infinity;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i]!;
    const b = polygon[j]!;
    if ((a[1] > z) !== (b[1] > z) && x < ((b[0] - a[0]) * (z - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    const len2 = dx * dx + dz * dz;
    const t = len2 > 0 ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / len2)) : 0;
    const px = a[0] + dx * t;
    const pz = a[1] + dz * t;
    minSquared = Math.min(minSquared, (x - px) * (x - px) + (z - pz) * (z - pz));
  }
  return inside ? -Math.sqrt(minSquared) : Math.sqrt(minSquared);
}

/** 入湖深度归一化：岸线 = 0，平底 = 1；池外不下挖 */
export function poolInwardT(
  x: number,
  z: number,
  pool: Pick<PascalPool, 'rx' | 'rz' | 'bankWidth'>,
  outline: readonly PoolPoint[],
): number {
  const dist = polygonDistance(x, z, outline);
  return dist >= 0 ? 0 : smoothstep(0, poolBankWidth(pool), -dist);
}

/**
 * 与地形 PlaneGeometry 三角划分完全一致的插值（对角线 tx + tz = 1）。
 * terrainBuilder.heightAt 是双线性插值，不等于渲染用的三角面；
 * 湖底/水面必须以此为准，才能与地形严丝合缝、不穿模。
 */
export function terrainTriangleHeightAt(x: number, z: number, heights: ArrayLike<number>): number {
  const fx = (x + TERRAIN_SIZE / 2) / TERRAIN_SPACING;
  const fz = (z + TERRAIN_SIZE / 2) / TERRAIN_SPACING;
  const ix = Math.max(0, Math.min(TERRAIN_COLS - 2, Math.floor(fx)));
  const iz = Math.max(0, Math.min(TERRAIN_COLS - 2, Math.floor(fz)));
  const tx = Math.min(1, Math.max(0, fx - ix));
  const tz = Math.min(1, Math.max(0, fz - iz));
  const i00 = iz * TERRAIN_COLS + ix;
  const h00 = heights[i00] ?? 0;
  const h10 = heights[i00 + 1] ?? 0;
  const h01 = heights[i00 + TERRAIN_COLS] ?? 0;
  const h11 = heights[i00 + TERRAIN_COLS + 1] ?? 0;
  return tx + tz <= 1
    ? h00 + (h10 - h00) * tx + (h01 - h00) * tz
    : h11 + (h01 - h11) * (1 - tx) + (h10 - h11) * (1 - tz);
}

/** 依当地基础地面平滑下挖的湖底高程（岸线处等于原地形，无竖直壁） */
export function lakeBedYAt(
  x: number,
  z: number,
  pool: Pick<PascalPool, 'depth' | 'rx' | 'rz' | 'bankWidth'>,
  outline: readonly PoolPoint[],
  baseHeights: ArrayLike<number>,
): number {
  return terrainTriangleHeightAt(x, z, baseHeights) - pool.depth * poolInwardT(x, z, pool, outline);
}

/** 对高度图按人工湖轮廓平滑下挖（只下挖不抬高；多池叠加取更深处） */
export function applyPoolExcavation(heights: Float32Array, pools: readonly PascalPool[]): Float32Array {
  if (pools.length === 0) return heights;
  const out = new Float32Array(heights);
  for (const pool of pools) {
    const outline: Point2[] = createPoolOutline(pool.shape, pool.rx, pool.rz).map(
      ([x, z]) => [x + pool.x, z + pool.z] as Point2,
    );
    const margin = TERRAIN_SPACING;
    const minX = pool.x - pool.rx - margin;
    const maxX = pool.x + pool.rx + margin;
    const minZ = pool.z - pool.rz - margin;
    const maxZ = pool.z + pool.rz + margin;
    const c0 = Math.max(0, Math.floor((minX + TERRAIN_SIZE / 2) / TERRAIN_SPACING));
    const c1 = Math.min(TERRAIN_COLS - 1, Math.ceil((maxX + TERRAIN_SIZE / 2) / TERRAIN_SPACING));
    const r0 = Math.max(0, Math.floor((minZ + TERRAIN_SIZE / 2) / TERRAIN_SPACING));
    const r1 = Math.min(TERRAIN_COLS - 1, Math.ceil((maxZ + TERRAIN_SIZE / 2) / TERRAIN_SPACING));
    for (let r = r0; r <= r1; r += 1) {
      const z = -TERRAIN_SIZE / 2 + r * TERRAIN_SPACING;
      for (let c = c0; c <= c1; c += 1) {
        const x = -TERRAIN_SIZE / 2 + c * TERRAIN_SPACING;
        // 岸坡末端略提前达到满深，抵消 1.5625m 格网与池心错位造成的深度不足
        const t = Math.min(1, poolInwardT(x, z, pool, outline) / 0.94);
        if (t <= 0) continue;
        const rim = heights[r * TERRAIN_COLS + c] ?? 0;
        const idx = r * TERRAIN_COLS + c;
        out[idx] = Math.min(out[idx]!, rim - pool.depth * t);
      }
    }
  }
  return out;
}

/** Pascal 池形轮廓（相对中心，世界 XZ） */
export function createPoolOutline(shape: PoolShape, rx: number, rz: number): PoolPoint[] {
  const rX = Math.max(0.5, rx);
  const rZ = Math.max(0.5, rz);
  if (shape === 'circle') {
    const n = 48;
    return Array.from({ length: n }, (_, i) => {
      const a = (i / n) * Math.PI * 2;
      return [Math.cos(a) * rX, Math.sin(a) * rZ] as const;
    });
  }
  if (shape === 'kidney') {
    const n = 48;
    return Array.from({ length: n }, (_, i) => {
      const a = (i / n) * Math.PI * 2;
      const bulge = 1 + 0.18 * Math.sin(a * 2 + 0.6) - 0.08 * Math.cos(a * 3);
      return [Math.cos(a) * rX * bulge, Math.sin(a) * rZ * (1 + 0.12 * Math.sin(a))] as const;
    });
  }
  if (shape === 'lagoon') {
    const n = 48;
    return Array.from({ length: n }, (_, i) => {
      const a = (i / n) * Math.PI * 2;
      const wobble = 1 + 0.09 * Math.sin(a * 3 + 0.4) + 0.06 * Math.cos(a * 5 - 0.8);
      return [Math.cos(a) * rX * wobble, Math.sin(a) * rZ * wobble] as const;
    });
  }
  if (shape === 'roman') {
    // 半圆端 + 直边
    const pts: PoolPoint[] = [];
    const straight = Math.max(0.1, rX - rZ * 0.6);
    for (let i = 0; i <= 20; i += 1) {
      const a = -Math.PI / 2 + (i / 20) * Math.PI;
      pts.push([straight + Math.cos(a) * rZ, Math.sin(a) * rZ]);
    }
    for (let i = 0; i <= 20; i += 1) {
      const a = Math.PI / 2 + (i / 20) * Math.PI;
      pts.push([-straight + Math.cos(a) * rZ, Math.sin(a) * rZ]);
    }
    return pts;
  }
  if (shape === 'l-shape') {
    const a = rX;
    const b = rZ;
    const arm = 0.48;
    return [
      [-a, -b], [a, -b], [a, -b + b * 2 * arm],
      [-a + a * 2 * arm, -b + b * 2 * arm], [-a + a * 2 * arm, b], [-a, b],
    ];
  }
  // rectangle / lap-rectangle
  return [[-rX, -rZ], [rX, -rZ], [rX, rZ], [-rX, rZ]];
}

function signedArea(points: readonly PoolPoint[]): number {
  let area = 0;
  for (let i = 0; i < points.length; i += 1) {
    const a = points[i]!;
    const b = points[(i + 1) % points.length]!;
    area += a[0] * b[1] - b[0] * a[1];
  }
  return area / 2;
}

function boundsOf(points: readonly PoolPoint[]): { minX: number; maxX: number; minZ: number; maxZ: number } {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const [x, z] of points) {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minZ = Math.min(minZ, z);
    maxZ = Math.max(maxZ, z);
  }
  return { minX, maxX, minZ, maxZ };
}

function poolUvOf(x: number, z: number, b: ReturnType<typeof boundsOf>): [number, number] {
  return [
    Math.max(0, Math.min(1, (x - b.minX) / Math.max(EPS, b.maxX - b.minX))),
    Math.max(0, Math.min(1, (z - b.minZ) / Math.max(EPS, b.maxZ - b.minZ))),
  ];
}

function makeGeometry(
  positions: number[],
  normals: number[],
  uvs: number[],
  poolUvs: number[],
): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('aPoolUv', new THREE.Float32BufferAttribute(poolUvs, 2));
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

function pushTri(
  dest: { positions: number[]; normals: number[]; uvs: number[]; poolUvs: number[] },
  a: [number, number, number],
  b: [number, number, number],
  c: [number, number, number],
  normal: [number, number, number],
  bounds: ReturnType<typeof boundsOf>,
): void {
  for (const v of [a, b, c]) {
    dest.positions.push(v[0], v[1], v[2]);
    dest.normals.push(normal[0], normal[1], normal[2]);
    dest.uvs.push(v[0] * 0.5 + 0.5, v[2] * 0.5 + 0.5);
    const [u, w] = poolUvOf(v[0], v[2], bounds);
    dest.poolUvs.push(u, w);
  }
}

/** Pascal `pool-shell-floor`：平底瓷砖池底 */
export function createPoolFloorGeometry(outline: readonly PoolPoint[], depth: number): THREE.BufferGeometry {
  const pts = signedArea(outline) < 0 ? [...outline].reverse() : outline;
  const contour = pts.map(([x, z]) => new THREE.Vector2(x, z));
  const indices = THREE.ShapeUtils.triangulateShape(contour, []);
  const bounds = boundsOf(pts);
  const dest = { positions: [], normals: [], uvs: [], poolUvs: [] };
  for (const tri of indices) {
    const p0 = pts[tri[0]]!;
    const p1 = pts[tri[1]]!;
    const p2 = pts[tri[2]]!;
    const cross = (p1[0] - p0[0]) * (p2[1] - p0[1]) - (p1[1] - p0[1]) * (p2[0] - p0[0]);
    // XZ 平面中 cross < 0 对应的 3D 叉积法线为 +Y（向上）
    const triPts = cross < 0 ? [p0, p1, p2] : [p0, p2, p1];
    pushTri(dest, [triPts[0][0], -depth, triPts[0][1]], [triPts[1][0], -depth, triPts[1][1]], [triPts[2][0], -depth, triPts[2][1]], [0, 1, 0], bounds);
  }
  return makeGeometry(dest.positions, dest.normals, dest.uvs, dest.poolUvs);
}

/** Pascal `pool-shell-walls`：直壁瓷砖池壁（含外缘唇口） */
export function createPoolWallGeometry(outline: readonly PoolPoint[], depth: number, lipY = 0.02): THREE.BufferGeometry {
  const pts = signedArea(outline) > 0 ? [...outline].reverse() : outline;
  const bounds = boundsOf(pts);
  const dest = { positions: [], normals: [], uvs: [], poolUvs: [] };
  for (let i = 0; i < pts.length; i += 1) {
    const a = pts[i]!;
    const b = pts[(i + 1) % pts.length]!;
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    const len = Math.hypot(dx, dz);
    if (len <= EPS) continue;
    // XZ 平面 signedArea < 0（从 +Y 俯视逆时针）时，内法线为 (dz, -dx) / len
    const nx = dz / len;
    const nz = -dx / len;
    const normal: [number, number, number] = [nx, 0, nz];
    const aBot: [number, number, number] = [a[0], -depth, a[1]];
    const bBot: [number, number, number] = [b[0], -depth, b[1]];
    const bTop: [number, number, number] = [b[0], lipY, b[1]];
    const aTop: [number, number, number] = [a[0], lipY, a[1]];
    pushTri(dest, aBot, bTop, bBot, normal, bounds);
    pushTri(dest, aBot, aTop, bTop, normal, bounds);
  }
  return makeGeometry(dest.positions, dest.normals, dest.uvs, dest.poolUvs);
}

/** Pascal `pool-coping`：池沿石材压顶 */
export function createPoolCopingGeometry(
  outline: readonly PoolPoint[],
  width = 0.35,
  y = 0.02,
  thickness = 0.06,
): THREE.BufferGeometry {
  const pts = signedArea(outline) > 0 ? [...outline].reverse() : outline;
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  for (let i = 0; i < pts.length; i += 1) {
    const prev = pts[(i - 1 + pts.length) % pts.length]!;
    const a = pts[i]!;
    const b = pts[(i + 1) % pts.length]!;
    const next = pts[(i + 2) % pts.length]!;
    const outward = (p: PoolPoint, before: PoolPoint, after: PoolPoint): [number, number] => {
      const d1x = p[0] - before[0];
      const d1z = p[1] - before[1];
      const d2x = after[0] - p[0];
      const d2z = after[1] - p[1];
      const l1 = Math.max(EPS, Math.hypot(d1x, d1z));
      const l2 = Math.max(EPS, Math.hypot(d2x, d2z));
      // signedArea < 0 轮廓下，两条相邻边的外法线分别为 (-d1z, d1x)、(-d2z, d2x)
      const bx = -d1z / l1 - d2z / l2;
      const bz = d1x / l1 + d2x / l2;
      const bl = Math.max(EPS, Math.hypot(bx, bz));
      return [bx / bl, bz / bl];
    };
    const na = outward(a, prev, b);
    const nb = outward(b, a, next);
    const ao: PoolPoint = [a[0] + na[0] * width, a[1] + na[1] * width];
    const bo: PoolPoint = [b[0] + nb[0] * width, b[1] + nb[1] * width];
    const quads: Array<[[number, number, number], [number, number, number], [number, number, number]]> = [
      [[a[0], y + thickness, a[1]], [bo[0], y + thickness, bo[1]], [b[0], y + thickness, b[1]]],
      [[a[0], y + thickness, a[1]], [ao[0], y + thickness, ao[1]], [bo[0], y + thickness, bo[1]]],
    ];
    for (const tri of quads) {
      for (const v of tri) {
        positions.push(v[0], v[1], v[2]);
        normals.push(0, 1, 0);
        uvs.push(v[0] * 0.5 + 0.5, v[2] * 0.5 + 0.5);
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

/** Pascal `pool-water`：平面水面（高度场在像素着色器里扰动法线，无需高细分） */
export function createPoolWaterGeometry(outline: readonly PoolPoint[], waterY: number): THREE.BufferGeometry {
  const pts = signedArea(outline) < 0 ? [...outline].reverse() : outline;
  const contour = pts.map(([x, z]) => new THREE.Vector2(x, z));
  const indices = THREE.ShapeUtils.triangulateShape(contour, []);
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const bounds = boundsOf(pts);
  for (const tri of indices) {
    const p = [pts[tri[0]]!, pts[tri[1]]!, pts[tri[2]]!];
    const cross = (p[1][0] - p[0][0]) * (p[2][1] - p[0][1]) - (p[1][1] - p[0][1]) * (p[2][0] - p[0][0]);
    const ordered = cross < 0 ? [p[0], p[1], p[2]] : [p[0], p[2], p[1]];
    for (const v of ordered) {
      positions.push(v[0], waterY, v[1]);
      normals.push(0, 1, 0);
      const [u, w] = poolUvOf(v[0], v[1], bounds);
      uvs.push(u, w);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

interface LakeVertex {
  x: number;
  z: number;
  /** 水面高出湖底表面的有效水深（已扣除湖底抬升量） */
  depth: number;
}

/** 水面三角形在水线处裁剪；略微伸入岸坡 3cm，覆盖三角插值误差，杜绝岸边穿模锯齿 */
const WATER_SHORE_OVERLAP = 0.03;

function clipWaterTriangle(tri: readonly [LakeVertex, LakeVertex, LakeVertex]): LakeVertex[][] {
  const inside = (v: LakeVertex): boolean => v.depth > -WATER_SHORE_OVERLAP;
  const cut = (a: LakeVertex, b: LakeVertex): LakeVertex => {
    const t = (a.depth + WATER_SHORE_OVERLAP) / (a.depth - b.depth);
    return { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t, depth: -WATER_SHORE_OVERLAP };
  };
  const out: LakeVertex[] = [];
  for (let i = 0; i < 3; i += 1) {
    const a = tri[i]!;
    const b = tri[(i + 1) % 3]!;
    const ain = inside(a);
    const bin = inside(b);
    if (ain) out.push(a);
    if (ain !== bin) out.push(cut(a, b));
  }
  const clean: LakeVertex[] = [];
  for (const v of out) {
    const prev = clean[clean.length - 1];
    if (prev && Math.hypot(v.x - prev.x, v.z - prev.z) < 1e-5) continue;
    clean.push(v);
  }
  if (clean.length > 2 && Math.hypot(clean[0]!.x - clean[clean.length - 1]!.x, clean[0]!.z - clean[clean.length - 1]!.z) < 1e-5) {
    clean.pop();
  }
  if (clean.length < 3) return [];
  const result: LakeVertex[][] = [];
  for (let i = 1; i < clean.length - 1; i += 1) result.push([clean[0]!, clean[i]!, clean[i + 1]!]);
  return result;
}

/**
 * 湖底贴面：直接从水线裁剪后的水面三角形派生，保证与水面 XZ 拓扑完全一致、
 * 岸上（水位以上）绝不露出鹅卵石尖角；高程取地形三角插值 + LAKE_BED_LIFT，
 * 与地形三角面同源，避免地形穿透；浅水处按水深淡出到地形青草，无硬边。
 */
export function buildLakeBedGeometry(
  pool: PascalPool,
  outline: readonly PoolPoint[],
  baseHeights: ArrayLike<number>,
  groundY: number,
): THREE.BufferGeometry {
  const surface = buildLakeWaterGeometry(pool, outline, baseHeights, groundY);
  const sPos = surface.getAttribute('position');
  const carved = applyPoolExcavation(Float32Array.from(baseHeights), [pool]);
  const bounds = boundsOf(outline);
  const positions: number[] = [];
  const uvs: number[] = [];
  const poolUvs: number[] = [];
  const shore: number[] = [];
  const edgeFade: number[] = [];
  for (let i = 0; i < sPos.count; i += 1) {
    const lx = sPos.getX(i);
    const lz = sPos.getZ(i);
    const x = lx + pool.x;
    const z = lz + pool.z;
    // 严格压在水面之下，杜绝水线处水底贴面露出水面
    const y = Math.min(terrainTriangleHeightAt(x, z, carved) + LAKE_BED_LIFT, pool.waterLevel - 0.002);
    const depth = Math.max(0, pool.waterLevel - (y - groundY));
    positions.push(lx, y - groundY, lz);
    uvs.push(x * 0.85, z * 0.85);
    poolUvs.push(
      (x - bounds.minX) / Math.max(EPS, bounds.maxX - bounds.minX),
      (z - bounds.minZ) / Math.max(EPS, bounds.maxZ - bounds.minZ),
    );
    shore.push(poolInwardT(x, z, pool, outline));
    edgeFade.push(smoothstep(0.006, 0.18, depth));
  }
  surface.dispose();
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('aPoolUv', new THREE.Float32BufferAttribute(poolUvs, 2));
  geo.setAttribute('aShore', new THREE.Float32BufferAttribute(shore, 1));
  geo.setAttribute('aEdgeFade', new THREE.Float32BufferAttribute(edgeFade, 1));
  geo.computeVertexNormals();
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

/** 湖面网格：以地形三角面水线精确裁剪，浅滩随水深渐隐并保留 Pascal 折射链 */
export function buildLakeWaterGeometry(
  pool: PascalPool,
  outline: readonly PoolPoint[],
  baseHeights: ArrayLike<number>,
  groundY: number,
): THREE.BufferGeometry {
  const bounds = boundsOf(outline);
  // 水面网格向外多覆盖软岸带，保证水线求交不被轮廓包围盒硬截断
  const pad = LAKE_SHORE_SOFT + 0.15;
  const minX = bounds.minX - pad;
  const maxX = bounds.maxX + pad;
  const minZ = bounds.minZ - pad;
  const maxZ = bounds.maxZ + pad;
  const cols = Math.max(8, Math.min(96, Math.ceil((maxX - minX) / 0.28) + 1));
  const rows = Math.max(8, Math.min(96, Math.ceil((maxZ - minZ) / 0.28) + 1));
  const spanX = Math.max(EPS, maxX - minX);
  const spanZ = Math.max(EPS, maxZ - minZ);
  const carved = applyPoolExcavation(Float32Array.from(baseHeights), [pool]);
  const waterY = groundY + pool.waterLevel;
  const vertices: LakeVertex[] = [];
  for (let r = 0; r < rows; r += 1) {
    const z = minZ + (r / (rows - 1)) * spanZ;
    for (let c = 0; c < cols; c += 1) {
      const x = minX + (c / (cols - 1)) * spanX;
      const bed = terrainTriangleHeightAt(x, z, carved) + LAKE_BED_LIFT;
      vertices.push({ x, z, depth: waterY - bed });
    }
  }
  const positions: number[] = [];
  const depths: number[] = [];
  const uvs: number[] = [];
  const shoreDistances: number[] = [];
  const normals: number[] = [];
  const pushTri = (a: LakeVertex, b: LakeVertex, c: LakeVertex): void => {
    const cross = (b.x - a.x) * (c.z - a.z) - (b.z - a.z) * (c.x - a.x);
    if (Math.abs(cross) < 1e-5) return;
    const tri = cross < 0 ? [a, b, c] : [a, c, b];
    for (const v of tri) {
      positions.push(v.x - pool.x, pool.waterLevel, v.z - pool.z);
      depths.push(Math.max(0.004, v.depth + 0.02));
      uvs.push(v.x / 12, v.z / 12);
      shoreDistances.push(Math.max(0, v.depth));
      normals.push(0, 1, 0);
    }
  };
  for (let r = 0; r < rows - 1; r += 1) {
    for (let c = 0; c < cols - 1; c += 1) {
      const a = vertices[r * cols + c]!;
      const b = vertices[(r + 1) * cols + c]!;
      const cc = vertices[r * cols + c + 1]!;
      const d = vertices[(r + 1) * cols + c + 1]!;
      for (const clipped of clipWaterTriangle([a, b, cc])) pushTri(clipped[0]!, clipped[1]!, clipped[2]!);
      for (const clipped of clipWaterTriangle([b, d, cc])) pushTri(clipped[0]!, clipped[1]!, clipped[2]!);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('waterDepth', new THREE.Float32BufferAttribute(depths, 1));
  geo.setAttribute('shoreDistance', new THREE.Float32BufferAttribute(shoreDistances, 1));
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}
