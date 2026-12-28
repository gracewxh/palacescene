/**
 * Pascal `@pascal-app/plugin-pool` 泳池几何等价实现：
 * 真实池底 `pool-shell-floor`、池壁 `pool-shell-walls`、池沿 `pool-coping`、
 * 水面 `pool-water`；池衬提供 `aPoolUv` 供 causticsAt 采样。
 */
import * as THREE from 'three';
import type { PoolShape } from './types';

export type PoolPoint = readonly [number, number];
const EPS = 1e-8;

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
