/**
 * 写实河流漂浮物：落叶与木质浮标沿弯曲河道持续顺流漂动。
 * 位置按弧长 s 单调推进，速度随河宽 / 流速变化，朝向沿局部切向，
 * 横向轻微摆动并贴合连续纵坡水面，循环回上游形成持续水流感。
 */
import * as THREE from 'three';
import { sampleRiverStation, type RiverPath, type RiverProfile } from './riverRoute';
import type { PascalRiver } from './types';

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

interface FloaterState {
  s: number;
  offsetRatio: number;
  swayPhase: number;
  speedScale: number;
  spin: number;
  yaw: number;
}

export interface RiverFloaterSystem {
  riverId: string;
  path: RiverPath;
  profile: RiverProfile;
  flowSpeed: number;
  leaves: THREE.InstancedMesh;
  buoys: THREE.InstancedMesh;
  leafStates: FloaterState[];
  buoyStates: FloaterState[];
}

const activeFloaters = new Set<RiverFloaterSystem>();

export function clearRiverFloaters(): void {
  activeFloaters.clear();
}

function hash(seed: string, index: number): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i += 1) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  h = Math.imul(h ^ index, 16777619);
  return ((h >>> 0) % 100000) / 100000;
}

/** 略卷曲的落叶几何（带叶尖、叶柄和中脉隆起） */
function createLeafGeometry(): THREE.BufferGeometry {
  const positions = new Float32Array([
    0, 0, -0.14,   -0.055, 0.008, -0.04,   0, 0.018, -0.035,
    0, 0, -0.14,    0, 0.018, -0.035,      0.055, 0.008, -0.04,
    -0.055, 0.008, -0.04,  -0.062, 0.006, 0.045,  0, 0.018, -0.035,
    0, 0.018, -0.035,     -0.062, 0.006, 0.045,   0, 0.014, 0.055,
    0.055, 0.008, -0.04,   0, 0.018, -0.035,      0.062, 0.006, 0.045,
    0, 0.018, -0.035,     0, 0.014, 0.055,        0.062, 0.006, 0.045,
    -0.062, 0.006, 0.045,  0, 0.014, 0.055,       0, 0.002, 0.14,
    0.062, 0.006, 0.045,   0, 0.002, 0.14,        0, 0.014, 0.055,
  ]);
  const colors = new Float32Array((positions.length / 3) * 3);
  const root = new THREE.Color('#8b7350');
  const tip = new THREE.Color('#d3b06d');
  const c = new THREE.Color();
  for (let i = 0; i < positions.length / 3; i += 1) {
    const t = clamp((positions[i * 3 + 2] + 0.14) / 0.28, 0, 1);
    c.copy(root).lerp(tip, t);
    colors[i * 3] = c.r;
    colors[i * 3 + 1] = c.g;
    colors[i * 3 + 2] = c.b;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return geo;
}

/** 木质软木浮标（圆柱体 + 顶部圆帽，带轻微色差） */
function createBuoyGeometry(): THREE.BufferGeometry {
  const body = new THREE.CylinderGeometry(0.1, 0.115, 0.18, 10, 1);
  body.translate(0, 0.055, 0);
  const cap = new THREE.SphereGeometry(0.082, 10, 6);
  cap.translate(0, 0.16, 0);
  const merged = new THREE.BufferGeometry();
  const ba = body.toNonIndexed();
  const ca = cap.toNonIndexed();
  const bp = ba.getAttribute('position').array as Float32Array;
  const cp = ca.getAttribute('position').array as Float32Array;
  const positions = new Float32Array(bp.length + cp.length);
  positions.set(bp, 0);
  positions.set(cp, bp.length);
  merged.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  const colors = new Float32Array((positions.length / 3) * 3);
  const wood = new THREE.Color('#b58e5c');
  const painted = new THREE.Color('#b85c44');
  const c = new THREE.Color();
  for (let i = 0; i < positions.length / 3; i += 1) {
    c.copy(positions[i * 3 + 1]! > 0.14 ? painted : wood);
    colors[i * 3] = c.r;
    colors[i * 3 + 1] = c.g;
    colors[i * 3 + 2] = c.b;
  }
  merged.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  merged.computeVertexNormals();
  merged.computeBoundingSphere();
  body.dispose();
  cap.dispose();
  ba.dispose();
  ca.dispose();
  return merged;
}

function makeStates(river: PascalRiver, path: RiverPath, count: number, tag: string): FloaterState[] {
  const out: FloaterState[] = [];
  const seed = `${river.id}:${tag}:${river.randomSeed ?? 0}`;
  for (let i = 0; i < count; i += 1) {
    out.push({
      s: ((i + hash(seed, i * 7 + 1) * 0.6) / count) * path.length,
      offsetRatio: (hash(seed, i * 7 + 2) - 0.5) * 1.18,
      swayPhase: hash(seed, i * 7 + 3) * Math.PI * 2,
      speedScale: 0.82 + hash(seed, i * 7 + 4) * 0.36,
      spin: (hash(seed, i * 7 + 5) - 0.5) * 0.8,
      yaw: hash(seed, i * 7 + 6) * Math.PI * 2,
    });
  }
  return out;
}

/** 构建落叶与浮标实例，并注册到漂流系统 */
export function buildRiverFloaters(
  river: PascalRiver,
  path: RiverPath,
  profile: RiverProfile,
): { group: THREE.Group; system: RiverFloaterSystem } {
  const group = new THREE.Group();
  group.name = 'river-floaters';
  const leafCount = Math.floor(clamp(Math.round(path.length / 4.2), 5, 38));
  const buoyCount = Math.floor(clamp(Math.round(path.length / 24), 1, 6));
  const leafStates = makeStates(river, path, leafCount, 'leaf');
  const buoyStates = makeStates(river, path, buoyCount, 'buoy');

  const leafGeo = createLeafGeometry();
  const leafMat = new THREE.MeshStandardMaterial({
    color: '#ffffff',
    vertexColors: true,
    side: THREE.DoubleSide,
    roughness: 0.86,
    metalness: 0,
  });
  leafMat.name = 'Pascal river leaf';
  const leaves = new THREE.InstancedMesh(leafGeo, leafMat, leafCount);
  leaves.name = 'river-leaves';
  const leafPalette = ['#c9a15c', '#a4743f', '#8c5a34', '#b99355', '#7d6b3c', '#a85837'];
  const leafColor = new THREE.Color();
  for (let i = 0; i < leafCount; i += 1) {
    leafColor.set(leafPalette[Math.floor(hash(`${river.id}:leafcolor`, i) * leafPalette.length) % leafPalette.length]!);
    leaves.setColorAt(i, leafColor);
  }
  if (leaves.instanceColor) leaves.instanceColor.needsUpdate = true;
  leaves.castShadow = false;
  leaves.receiveShadow = true;
  leaves.raycast = () => undefined;
  leaves.frustumCulled = false;
  group.add(leaves);

  const buoyGeo = createBuoyGeometry();
  const buoyMat = new THREE.MeshStandardMaterial({
    color: '#ffffff',
    vertexColors: true,
    roughness: 0.68,
    metalness: 0.02,
  });
  buoyMat.name = 'Pascal river buoy';
  const buoys = new THREE.InstancedMesh(buoyGeo, buoyMat, buoyCount);
  buoys.name = 'river-buoys';
  buoys.castShadow = true;
  buoys.receiveShadow = true;
  buoys.raycast = () => undefined;
  buoys.frustumCulled = false;
  group.add(buoys);

  const system: RiverFloaterSystem = {
    riverId: river.id,
    path,
    profile,
    flowSpeed: river.flowSpeed ?? 1,
    leaves,
    buoys,
    leafStates,
    buoyStates,
  };
  activeFloaters.add(system);
  updateFloaterSystem(system, 0);
  return { group, system };
}

function updateFloaterSystem(sys: RiverFloaterSystem, dt: number): void {
  const matrix = new THREE.Matrix4();
  const quat = new THREE.Quaternion();
  const euler = new THREE.Euler();
  const pos = new THREE.Vector3();
  const scale = new THREE.Vector3();
  const place = (mesh: THREE.InstancedMesh, states: FloaterState[], baseScale: number, isLeaf: boolean) => {
    for (let i = 0; i < states.length; i += 1) {
      const st = states[i]!;
      st.s += dt * sys.flowSpeed * (isLeaf ? 1.15 : 0.85) * st.speedScale;
      if (st.s >= sys.path.length) st.s -= sys.path.length;
      const station = sampleRiverStation(sys.path, st.s);
      const half = Math.max(0.4, station.width * 0.5);
      const offset = clamp(
        (st.offsetRatio + Math.sin(st.s * 0.22 + st.swayPhase) * 0.06) * half,
        -half * 0.72,
        half * 0.72,
      );
      const x = station.x + station.nx * offset;
      const z = station.z + station.nz * offset;
      const waterY = sys.profile.surfaceAt(st.s);
      const bob = Math.sin(st.s * 2.4 + st.swayPhase) * 0.009;
      pos.set(x, waterY + (isLeaf ? 0.014 : -0.012) + bob, z);
      const tangentYaw = Math.atan2(station.tx, station.tz);
      if (isLeaf) {
        st.yaw += dt * sys.flowSpeed * st.spin * 0.45;
        euler.set(
          Math.sin(st.s * 1.7 + st.swayPhase) * 0.06,
          tangentYaw + st.yaw,
          Math.cos(st.s * 1.3 + st.swayPhase) * 0.08,
        );
        const s = baseScale * (0.8 + (i % 5) * 0.11);
        scale.set(s, s, s);
      } else {
        // 浮标随河道转向并轻微摇摆，始终立在水面
        euler.set(
          Math.sin(st.s * 1.1 + st.swayPhase) * 0.07,
          tangentYaw + st.spin * 0.3,
          Math.cos(st.s * 0.9 + st.swayPhase) * 0.08,
        );
        scale.setScalar(baseScale);
      }
      quat.setFromEuler(euler);
      mesh.setMatrixAt(i, matrix.compose(pos, quat, scale));
    }
    mesh.instanceMatrix.needsUpdate = true;
  };
  place(sys.leaves, sys.leafStates, 1.05, true);
  place(sys.buoys, sys.buoyStates, 1.0, false);
}

/** 每帧推进所有河流的漂浮物 */
export function tickRiverFloaters(dt: number): void {
  for (const sys of activeFloaters) updateFloaterSystem(sys, Math.min(0.1, Math.max(0, dt)));
}
