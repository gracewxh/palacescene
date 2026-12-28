/**
 * Pascal `@pascal-app/plugin-environment/src/pond/props.ts` 与 `koi-motion.ts`
 * 的 WebGL 移植：睡莲（含花）、锦鲤（含尾鳍、斑纹、游动）。
 */
import * as THREE from 'three';
import { pondSurfaceDepthAt } from './pondBasin';
import type { PondProp, PondSurface } from './types';

const MAX_POND_PROPS = 128;
const MAX_KOI = 32;
const MIN_LILY_DEPTH = 0.015;
const MAX_PROP_SCALE = 2.5;
const KOI_COLORS = ['#e98532', '#efe4cf', '#d5a238'] as const;

type PropPlacement = {
  prop: PondProp;
  matrix: THREE.Matrix4;
  x: number;
  y: number;
  z: number;
  yaw: number;
  scale: number;
  colorIndex: number;
  flowered: boolean;
};

function hashString(value: string): number {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export function pondPropFitsSurface(surface: PondSurface, prop: PondProp): boolean {
  if (
    surface.level === null || surface.positions.length === 0 ||
    !Number.isFinite(prop.position[0]) || !Number.isFinite(prop.position[1]) ||
    !Number.isFinite(prop.scale) || prop.scale <= 0
  ) return false;
  const scale = Math.min(MAX_PROP_SCALE, Math.max(0.2, prop.scale));
  const yaw = Number.isFinite(prop.yaw) ? prop.yaw : 0;
  if (prop.kind === 'koi') {
    // Pascal MIN_KOI_DEPTH=0.2，并按身体足迹检查
    const radius = 0.34 * scale;
    for (let i = 0; i < 12; i += 1) {
      const a = (i / 12) * Math.PI * 2 + yaw;
      const x = prop.position[0] + Math.cos(a) * radius;
      const z = prop.position[1] - Math.sin(a) * radius;
      if (pondSurfaceDepthAt(surface, x, z) < 0.2) return false;
    }
    return true;
  }
  if (pondSurfaceDepthAt(surface, prop.position[0], prop.position[1]) < MIN_LILY_DEPTH) return false;
  const radius = 0.3 * scale;
  for (let i = 0; i < 12; i += 1) {
    const a = (i / 12) * Math.PI * 2 + yaw;
    const x = prop.position[0] + Math.cos(a) * radius;
    const z = prop.position[1] - Math.sin(a) * radius;
    if (pondSurfaceDepthAt(surface, x, z) < MIN_LILY_DEPTH) return false;
  }
  return true;
}

function resolveRenderablePondProps(props: readonly PondProp[], surface: PondSurface): PropPlacement[] {
  if (surface.level === null || surface.positions.length === 0) return [];
  const accepted: PropPlacement[] = [];
  let koiCount = 0;
  const position = new THREE.Vector3();
  const rotation = new THREE.Quaternion();
  const scale = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);
  for (const prop of props.slice(0, MAX_POND_PROPS)) {
    const x = prop.position[0];
    const z = prop.position[1];
    if (!pondPropFitsSurface(surface, prop)) continue;
    const depth = pondSurfaceDepthAt(surface, x, z);
    if (prop.kind === 'koi') {
      if (koiCount >= MAX_KOI) continue;
      koiCount += 1;
    }
    const propScale = Math.min(MAX_PROP_SCALE, Math.max(0.2, prop.scale));
    const y = prop.kind === 'water-lily'
      ? surface.level + 0.018
      : surface.level - Math.min(depth * 0.45, Math.max(0.065, propScale * 0.1));
    position.set(x, y, z);
    const yaw = Number.isFinite(prop.yaw) ? prop.yaw : 0;
    rotation.setFromAxisAngle(up, yaw);
    scale.setScalar(propScale);
    const hash = hashString(prop.id);
    accepted.push({
      prop,
      matrix: new THREE.Matrix4().compose(position, rotation, scale),
      x, y, z, yaw, scale: propScale,
      colorIndex: hash % KOI_COLORS.length,
      flowered: hash % 3 === 0,
    });
  }
  return accepted;
}

export function buildPondPropGeometry(props: readonly PondProp[], surface: PondSurface): THREE.Group {
  const group = new THREE.Group();
  group.name = 'environment-pond-props';
  const placements = resolveRenderablePondProps(props, surface);
  const lilies = placements.filter((p) => p.prop.kind === 'water-lily');
  const koi = placements.filter((p) => p.prop.kind === 'koi');
  if (lilies.length > 0) addLilyGeometry(group, lilies);
  if (koi.length > 0) addKoiGeometry(group, koi, surface);
  return group;
}

function addPlacedMesh(
  group: THREE.Group,
  name: string,
  geometry: THREE.BufferGeometry,
  material: THREE.MeshStandardMaterial,
  placements: readonly PropPlacement[],
): THREE.InstancedMesh {
  const instances = new THREE.InstancedMesh(geometry, material, placements.length);
  instances.name = name;
  instances.castShadow = false;
  instances.receiveShadow = false;
  placements.forEach(({ matrix }, index) => instances.setMatrixAt(index, matrix));
  instances.instanceMatrix.needsUpdate = true;
  material.addEventListener('dispose', () => instances.dispose());
  group.add(instances);
  return instances;
}

function addLilyGeometry(group: THREE.Group, placements: readonly PropPlacement[]): void {
  const padGeometry = createLilyPadGeometry();
  const padMaterial = new THREE.MeshStandardMaterial({ color: '#3f8449', metalness: 0, roughness: 0.78, side: THREE.DoubleSide });
  addPlacedMesh(group, 'Pond lily pads', padGeometry, padMaterial, placements);
  const flowers = placements.filter((p) => p.flowered);
  if (flowers.length === 0) return;
  const petalGeometry = createFlowerPetalGeometry();
  const petalMaterial = new THREE.MeshStandardMaterial({ color: '#f0b9ca', metalness: 0, roughness: 0.7, flatShading: true });
  addPlacedMesh(group, 'Pond lily flowers', petalGeometry, petalMaterial, flowers);
  const centerGeometry = new THREE.SphereGeometry(0.027, 6, 3);
  centerGeometry.translate(0, 0.054, 0);
  const centerMaterial = new THREE.MeshStandardMaterial({ color: '#e9b33d', metalness: 0, roughness: 0.72, flatShading: true });
  addPlacedMesh(group, 'Pond lily flower centers', centerGeometry, centerMaterial, flowers);
}

function addKoiGeometry(group: THREE.Group, placements: readonly PropPlacement[], surface: PondSurface): void {
  const bodyGeometry = new THREE.SphereGeometry(1, 8, 5);
  bodyGeometry.scale(0.32, 0.085, 0.125);
  const tailGeometry = createKoiTailGeometry();
  for (let colorIndex = 0; colorIndex < KOI_COLORS.length; colorIndex += 1) {
    const colored = placements.filter((p) => p.colorIndex === colorIndex);
    if (colored.length === 0) continue;
    const bodyMaterial = new THREE.MeshStandardMaterial({ color: KOI_COLORS[colorIndex], metalness: 0, roughness: 0.62, flatShading: true });
    addPlacedMesh(group, `Pond koi bodies ${colorIndex + 1}`, bodyGeometry.clone(), bodyMaterial, colored);
    const tailMaterial = new THREE.MeshStandardMaterial({ color: KOI_COLORS[colorIndex], metalness: 0, roughness: 0.68, side: THREE.DoubleSide, flatShading: true });
    addPlacedMesh(group, `Pond koi tails ${colorIndex + 1}`, tailGeometry.clone(), tailMaterial, colored);
  }
  bodyGeometry.dispose();
  tailGeometry.dispose();
  const markingGeometry = new THREE.SphereGeometry(1, 6, 3);
  markingGeometry.scale(0.085, 0.018, 0.055);
  markingGeometry.translate(0.06, 0.078, 0.025);
  const markingMaterial = new THREE.MeshStandardMaterial({ color: '#f6eee0', metalness: 0, roughness: 0.66, flatShading: true });
  addPlacedMesh(group, 'Pond koi markings', markingGeometry, markingMaterial, placements);
  const eyeGeometry = new THREE.SphereGeometry(0.018, 5, 3);
  eyeGeometry.translate(0.245, 0.052, 0);
  const eyeMaterial = new THREE.MeshStandardMaterial({ color: '#30261f', metalness: 0, roughness: 0.8, flatShading: true });
  addPlacedMesh(group, 'Pond koi head marks', eyeGeometry, eyeMaterial, placements);
  // 简单水面内游动动画（Pascal attachPondKoiMotion 等价：沿局部椭圆巡游 + 尾摆）
  if (surface.level !== null) {
    const motion = { time: 0, base: placements, surface };
    group.userData.koiMotion = motion;
    group.userData.updateKoiMotion = (dt: number) => updateKoiMotion(group, dt);
  }
}

function updateKoiMotion(group: THREE.Group, dt: number): void {
  const motion = group.userData.koiMotion as
    | { time: number; base: PropPlacement[]; surface: PondSurface }
    | undefined;
  if (!motion || motion.surface.level === null) return;
  motion.time += dt;
  const koiMeshes = group.children.filter((c) => c instanceof THREE.InstancedMesh && c.name.includes('koi'));
  const koiPlacements = motion.base.filter((p) => p.prop.kind === 'koi');
  const m = new THREE.Matrix4();
  const pos = new THREE.Vector3();
  const quat = new THREE.Quaternion();
  const scl = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);
  for (let i = 0; i < koiPlacements.length; i += 1) {
    const p = koiPlacements[i]!;
    const a = motion.time * (0.28 + (i % 3) * 0.07) + p.yaw + i * 1.7;
    const radius = 0.22 + (i % 3) * 0.08;
    const x = p.x + Math.cos(a) * radius * p.scale;
    const z = p.z + Math.sin(a) * radius * p.scale;
    if (pondSurfaceDepthAt(motion.surface, x, z) < 0.2) continue;
    const yaw = Math.atan2(Math.cos(a), -Math.sin(a));
    pos.set(x, p.y + Math.sin(motion.time * 2 + i) * 0.006, z);
    quat.setFromAxisAngle(up, yaw);
    scl.setScalar(p.scale);
    m.compose(pos, quat, scl);
    const idx = motion.base.indexOf(p);
    for (const mesh of koiMeshes) {
      if (idx < (mesh as THREE.InstancedMesh).count) (mesh as THREE.InstancedMesh).setMatrixAt(idx, m);
    }
  }
  for (const mesh of koiMeshes) (mesh as THREE.InstancedMesh).instanceMatrix.needsUpdate = true;
}

function createLilyPadGeometry(): THREE.ShapeGeometry {
  const shape = new THREE.Shape();
  const radius = 0.3;
  const notchHalfAngle = 0.38;
  shape.moveTo(0, 0);
  for (let index = 0; index <= 12; index += 1) {
    const angle = notchHalfAngle + ((Math.PI * 2 - notchHalfAngle * 2) * index) / 12;
    shape.lineTo(Math.cos(angle) * radius, Math.sin(angle) * radius);
  }
  shape.closePath();
  const geometry = new THREE.ShapeGeometry(shape, 1);
  geometry.rotateX(-Math.PI / 2);
  return geometry;
}

function createFlowerPetalGeometry(): THREE.BufferGeometry {
  const petals: THREE.BufferGeometry[] = [];
  for (let index = 0; index < 5; index += 1) {
    const angle = (index / 5) * Math.PI * 2;
    const petal = new THREE.SphereGeometry(1, 6, 3);
    petal.scale(0.058, 0.014, 0.028);
    petal.rotateY(-angle);
    petal.translate(Math.cos(angle) * 0.047, 0.048, Math.sin(angle) * 0.047);
    petals.push(petal);
  }
  const merged = mergeSimple(petals);
  for (const petal of petals) petal.dispose();
  return merged;
}

function createKoiTailGeometry(): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([
    -0.25, 0, 0, -0.48, 0.015, 0.17, -0.4, 0.02, 0,
    -0.25, 0, 0, -0.4, 0.02, 0, -0.48, 0.015, -0.17,
  ], 3));
  geometry.computeVertexNormals();
  return geometry;
}

function mergeSimple(geos: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  for (const geo of geos) {
    const nonIndexed = geo.index ? geo.toNonIndexed() : geo;
    const p = nonIndexed.getAttribute('position');
    const n = nonIndexed.getAttribute('normal');
    const u = nonIndexed.getAttribute('uv');
    for (let i = 0; i < p.count; i += 1) {
      positions.push(p.getX(i), p.getY(i), p.getZ(i));
      if (n) normals.push(n.getX(i), n.getY(i), n.getZ(i));
      else normals.push(0, 1, 0);
      if (u) uvs.push(u.getX(i), u.getY(i));
      else uvs.push(0, 0);
    }
    if (nonIndexed !== geo) nonIndexed.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  out.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  out.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  return out;
}
