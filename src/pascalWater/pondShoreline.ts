/**
 * Pascal `@pascal-app/plugin-environment/src/pond/shoreline.ts` 完整移植。
 * 从水面三角形提取零深度岸线、计算水平岸距、沿等高线实例化岩石。
 */
import * as THREE from 'three';
import { normalAt, surfaceHeightAt } from './pondBasin';
import type { PascalTerrainField, Point2, PondSurface } from './types';

export const POND_SHORE_ROCK_BUDGET = 256;
type PondShorelineContour = ReadonlyArray<Point2>;
type SurfaceVertex = { point: Point2; depth: number; key: string };
type BoundaryEdge = { first: SurfaceVertex; second: SurfaceVertex; count: number };
type ShoreSegment = { first: Point2; second: Point2 };
type RockCandidate = { point: Point2; score: number };
type RockPlacement = {
  position: THREE.Vector3;
  rotation: THREE.Quaternion;
  scale: THREE.Vector3;
  color: THREE.Color;
};

const SHORE_DEPTH_TOLERANCE = 1e-5;
const ROCK_MATERIAL_COLOR = '#858278';
const UP = new THREE.Vector3(0, 1, 0);

function hashString(value: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}
function seededUnit(seed: string, domain: string): number {
  return hashString(`${seed}:${domain}`) / 0x100000000;
}
function seededRange(seed: string, domain: string, min: number, max: number): number {
  return min + (max - min) * seededUnit(seed, domain);
}

export function extractPondShorelineContours(
  surface: PondSurface,
  depthTolerance = SHORE_DEPTH_TOLERANCE,
): PondShorelineContour[] {
  if (surface.level === null || surface.positions.length === 0) return [];
  const edges = new Map<string, BoundaryEdge>();
  for (let positionOffset = 0, depthOffset = 0; positionOffset + 8 < surface.positions.length; positionOffset += 9, depthOffset += 3) {
    const vertices = [0, 1, 2].map((index): SurfaceVertex => {
      const offset = positionOffset + index * 3;
      const point = [surface.positions[offset]!, surface.positions[offset + 2]!] as const;
      return { point, depth: surface.depths[depthOffset + index] ?? 0, key: pointKey(point) };
    });
    registerEdge(edges, vertices[0]!, vertices[1]!);
    registerEdge(edges, vertices[1]!, vertices[2]!);
    registerEdge(edges, vertices[2]!, vertices[0]!);
  }
  const boundary = [...edges.values()]
    .filter((edge) => edge.count === 1 && edge.first.depth <= depthTolerance && edge.second.depth <= depthTolerance)
    .sort((l, r) => edgeKey(l.first, l.second).localeCompare(edgeKey(r.first, r.second)));
  if (boundary.length === 0) return [];

  const adjacency = new Map<string, number[]>();
  const points = new Map<string, Point2>();
  for (let index = 0; index < boundary.length; index += 1) {
    const edge = boundary[index]!;
    points.set(edge.first.key, edge.first.point);
    points.set(edge.second.key, edge.second.point);
    appendAdjacent(adjacency, edge.first.key, index);
    appendAdjacent(adjacency, edge.second.key, index);
  }
  const used = new Uint8Array(boundary.length);
  const contours: Point2[][] = [];
  for (let edgeIndex = 0; edgeIndex < boundary.length; edgeIndex += 1) {
    if (used[edgeIndex] === 1) continue;
    const edge = boundary[edgeIndex]!;
    const firstDegree = adjacency.get(edge.first.key)?.length ?? 0;
    const secondDegree = adjacency.get(edge.second.key)?.length ?? 0;
    const start = firstDegree === 1 ? edge.first.key
      : secondDegree === 1 ? edge.second.key
      : edge.first.key < edge.second.key ? edge.first.key : edge.second.key;
    const contour: Point2[] = [];
    let current = start;
    for (let guard = 0; guard <= boundary.length; guard += 1) {
      const point = points.get(current);
      if (!point) break;
      contour.push(point);
      const nextEdgeIndex = (adjacency.get(current) ?? [])
        .filter((candidate) => used[candidate] === 0)
        .sort((l, r) => otherKey(boundary[l]!, current).localeCompare(otherKey(boundary[r]!, current)))[0];
      if (nextEdgeIndex === undefined) break;
      used[nextEdgeIndex] = 1;
      current = otherKey(boundary[nextEdgeIndex]!, current);
      if (current === start) {
        contour.push(points.get(start)!);
        break;
      }
    }
    if (contour.length >= 2) contours.push(contour);
  }
  return contours;
}

export function createPondShoreDistances(surface: PondSurface, maximumDistance: number): Float32Array {
  const distances = new Float32Array(surface.depths.length);
  if (!(maximumDistance > 0) || !Number.isFinite(maximumDistance)) return distances;
  distances.fill(maximumDistance);
  const segments = contourSegments(extractPondShorelineContours(surface));
  if (segments.length === 0) return distances;

  const buckets = new Map<string, number[]>();
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index]!;
    const minX = Math.floor((Math.min(segment.first[0], segment.second[0]) - maximumDistance) / maximumDistance);
    const maxX = Math.floor((Math.max(segment.first[0], segment.second[0]) + maximumDistance) / maximumDistance);
    const minZ = Math.floor((Math.min(segment.first[1], segment.second[1]) - maximumDistance) / maximumDistance);
    const maxZ = Math.floor((Math.max(segment.first[1], segment.second[1]) + maximumDistance) / maximumDistance);
    for (let x = minX; x <= maxX; x += 1) {
      for (let z = minZ; z <= maxZ; z += 1) appendAdjacent(buckets, `${x}:${z}`, index);
    }
  }
  const maximumSquared = maximumDistance * maximumDistance;
  for (let index = 0; index < distances.length; index += 1) {
    const x = surface.positions[index * 3]!;
    const z = surface.positions[index * 3 + 2]!;
    const key = `${Math.floor(x / maximumDistance)}:${Math.floor(z / maximumDistance)}`;
    let nearestSquared = maximumSquared;
    for (const segmentIndex of buckets.get(key) ?? []) {
      nearestSquared = Math.min(nearestSquared, pointSegmentDistanceSquared(x, z, segments[segmentIndex]!));
    }
    distances[index] = Math.sqrt(nearestSquared);
  }
  return distances;
}

export function buildPondShoreGeometry(
  surface: PondSurface,
  terrain: PascalTerrainField,
  seed: string,
): THREE.Group {
  const group = new THREE.Group();
  group.name = 'environment-pond-shore';
  if (surface.level === null || surface.positions.length === 0) return group;
  const contours = extractPondShorelineContours(surface);
  const placements = planRockPlacements(contours, terrain, seed);
  if (placements.length === 0) return group;
  const source = createRockGeometry();
  const material = new THREE.MeshStandardMaterial({
    color: '#ffffff',
    flatShading: true,
    metalness: 0,
    roughness: 0.94,
  });
  material.name = 'Pond shoreline stone';
  const transform = new THREE.Matrix4();
  const rocks = new THREE.InstancedMesh(source, material, placements.length);
  rocks.name = 'environment-pond-shore-rocks';
  for (let index = 0; index < placements.length; index += 1) {
    const placement = placements[index]!;
    rocks.setMatrixAt(index, transform.compose(placement.position, placement.rotation, placement.scale));
    rocks.setColorAt(index, placement.color);
  }
  rocks.instanceMatrix.needsUpdate = true;
  if (rocks.instanceColor) rocks.instanceColor.needsUpdate = true;
  rocks.computeBoundingBox();
  rocks.computeBoundingSphere();
  rocks.castShadow = false;
  rocks.receiveShadow = true;
  material.addEventListener('dispose', () => rocks.dispose());
  group.add(rocks);
  group.userData.rockCount = placements.length;
  group.userData.rockBudget = POND_SHORE_ROCK_BUDGET;
  return group;
}

function registerEdge(edges: Map<string, BoundaryEdge>, first: SurfaceVertex, second: SurfaceVertex): void {
  const key = edgeKey(first, second);
  const current = edges.get(key);
  if (current) current.count += 1;
  else edges.set(key, { first, second, count: 1 });
}
function edgeKey(first: SurfaceVertex, second: SurfaceVertex): string {
  return first.key < second.key ? `${first.key}|${second.key}` : `${second.key}|${first.key}`;
}
function pointKey(point: Point2): string {
  return `${Math.round(point[0] * 1e6)}:${Math.round(point[1] * 1e6)}`;
}
function appendAdjacent(map: Map<string, number[]>, key: string, value: number): void {
  const values = map.get(key);
  if (values) values.push(value);
  else map.set(key, [value]);
}
function otherKey(edge: BoundaryEdge, key: string): string {
  return edge.first.key === key ? edge.second.key : edge.first.key;
}
function contourSegments(contours: readonly PondShorelineContour[]): ShoreSegment[] {
  const segments: ShoreSegment[] = [];
  for (const contour of contours) {
    for (let index = 1; index < contour.length; index += 1) {
      const first = contour[index - 1];
      const second = contour[index];
      if (first && second && squaredDistance(first, second) > 1e-12) segments.push({ first, second });
    }
  }
  return segments;
}
function pointSegmentDistanceSquared(x: number, z: number, segment: ShoreSegment): number {
  const dx = segment.second[0] - segment.first[0];
  const dz = segment.second[1] - segment.first[1];
  const lengthSquared = dx * dx + dz * dz;
  if (lengthSquared <= 1e-12) {
    const px = x - segment.first[0];
    const pz = z - segment.first[1];
    return px * px + pz * pz;
  }
  const amount = Math.max(0, Math.min(1, ((x - segment.first[0]) * dx + (z - segment.first[1]) * dz) / lengthSquared));
  const nx = segment.first[0] + dx * amount;
  const nz = segment.first[1] + dz * amount;
  return (x - nx) * (x - nx) + (z - nz) * (z - nz);
}
function planRockPlacements(
  contours: readonly PondShorelineContour[],
  terrain: PascalTerrainField,
  seed: string,
): RockPlacement[] {
  const spacing = Math.max(0.42, Math.min(0.9, terrain.spacing * 1.1));
  const candidates: RockCandidate[] = [];
  for (let contourIndex = 0; contourIndex < contours.length; contourIndex += 1) {
    const contour = contours[contourIndex]!;
    const segments = contourSegments([contour]);
    const length = segments.reduce((sum, segment) => sum + Math.sqrt(squaredDistance(segment.first, segment.second)), 0);
    if (length <= 1e-6) continue;
    let distance = length < spacing
      ? length * seededUnit(seed, `shore:${contourIndex}:short`)
      : spacing * seededUnit(seed, `shore:${contourIndex}:offset`);
    let candidateIndex = 0;
    do {
      const point = pointAlongSegments(segments, Math.min(distance, length * 0.999999));
      if (point) {
        const domain = `shore:${Math.round(point[0] * 1000)}:${Math.round(point[1] * 1000)}`;
        candidates.push({ point, score: seededUnit(seed, `${domain}:priority`) });
      }
      distance += spacing * seededRange(seed, `shore:${contourIndex}:${candidateIndex}:gap`, 0.82, 1.18);
      candidateIndex += 1;
    } while (distance < length && candidateIndex < POND_SHORE_ROCK_BUDGET * 8);
  }
  candidates.sort((l, r) => l.score - r.score || pointKey(l.point).localeCompare(pointKey(r.point)));
  const accepted: RockCandidate[] = [];
  const minimumDistanceSquared = (spacing * 0.62) ** 2;
  for (const candidate of candidates) {
    if (accepted.some((other) => squaredDistance(candidate.point, other.point) < minimumDistanceSquared)) continue;
    accepted.push(candidate);
    if (accepted.length === POND_SHORE_ROCK_BUDGET) break;
  }
  const normal = new THREE.Vector3();
  const terrainRotation = new THREE.Quaternion();
  const yawRotation = new THREE.Quaternion();
  return accepted.map(({ point }, index): RockPlacement => {
    const domain = `shore-rock:${Math.round(point[0] * 1000)}:${Math.round(point[1] * 1000)}:${index}`;
    const width = spacing * seededRange(seed, `${domain}:width`, 0.68, 1.08);
    const height = width * seededRange(seed, `${domain}:height`, 0.36, 0.62);
    const depth = width * seededRange(seed, `${domain}:depth`, 0.68, 1.08);
    const sampledNormal = normalAt(terrain, point[0], point[1]);
    normal.set(sampledNormal[0], Math.max(0.35, sampledNormal[1]), sampledNormal[2]).normalize();
    terrainRotation.setFromUnitVectors(UP, normal);
    yawRotation.setFromAxisAngle(UP, seededRange(seed, `${domain}:yaw`, -Math.PI, Math.PI));
    const rotation = terrainRotation.clone().multiply(yawRotation);
    const embedDepth = Math.min(0.12, height * seededRange(seed, `${domain}:embed`, 0.2, 0.34));
    const ground = surfaceHeightAt(terrain, point[0], point[1]);
    return {
      position: new THREE.Vector3(point[0], ground + height * 0.5 - embedDepth, point[1]),
      rotation,
      scale: new THREE.Vector3(width, height, depth),
      color: new THREE.Color(ROCK_MATERIAL_COLOR).multiplyScalar(seededRange(seed, `${domain}:tone`, 0.82, 1.08)),
    };
  });
}
function pointAlongSegments(segments: readonly ShoreSegment[], targetDistance: number): Point2 | null {
  let remaining = targetDistance;
  for (const segment of segments) {
    const length = Math.sqrt(squaredDistance(segment.first, segment.second));
    if (remaining <= length) {
      const amount = length > 0 ? remaining / length : 0;
      return [
        segment.first[0] + (segment.second[0] - segment.first[0]) * amount,
        segment.first[1] + (segment.second[1] - segment.first[1]) * amount,
      ];
    }
    remaining -= length;
  }
  return segments.at(-1)?.second ?? null;
}
export function createRockGeometry(): THREE.IcosahedronGeometry {
  const geometry = new THREE.IcosahedronGeometry(0.5, 0);
  const positions = geometry.getAttribute('position');
  for (let index = 0; index < positions.count; index += 1) {
    const x = positions.getX(index);
    const y = positions.getY(index);
    const z = positions.getZ(index);
    const bulge = 1 + Math.sin(x * 9 + z * 6) * 0.12 + Math.cos(y * 11 - x * 5) * 0.08;
    positions.setXYZ(index, x * bulge + y * 0.08, y * bulge, z * bulge);
  }
  geometry.computeBoundingBox();
  const size = geometry.boundingBox!.getSize(new THREE.Vector3());
  geometry.center();
  geometry.scale(1 / size.x, 1 / size.y, 1 / size.z);
  geometry.computeVertexNormals();
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}
function squaredDistance(first: Point2, second: Point2): number {
  const dx = second[0] - first[0];
  const dz = second[1] - first[1];
  return dx * dx + dz * dz;
}
