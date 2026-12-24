/**
 * 屋顶（Roof）—— 原版「屋顶」段迁移。
 *
 * 五种形式：双坡 gable / 单坡 shed / 四坡 hip / 歇山 gable_hip / 攒尖 pyramid。
 * - 屋面几何 = 「房身矩形 + 出檐」推出来的几片斜面。坡度给的是角度，
 *   举高 = 半跨 × tan(坡度)，改坡度屋脊就跟着升降，不用另外填高度；
 * - 屋脊自动顺着长边：进深比面宽大时 swap = true，几何转 90° 造出来，摆放时 roofYaw 再转回去；
 * - 局部坐标以「檐口（滴水）」为 y=0，整组由 roofBaseY / roofYaw 决定摆放（本文件 buildRoof 已设好）；
 * - 两面山墙（硬山 flush）默认封三角，改成悬山 span 则屋面挑出山墙。
 *
 * 所有几何函数（roofMetrics / roofShell / prismFromPolygon …）同时导出给 trussBuilder 复用。
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { ColorValue, EndStyle, RoofMaterialId, RoofType } from '../types';
import { ROOF_MATERIAL_IDS, ROOF_TYPES } from '../types';
import { ROOF_DEFAULTS } from '../serializer/defaults';

export const ROOF_DEFAULT_TYPE: RoofType = ROOF_DEFAULTS.type;
export const ROOF_WALL_RISE = 0.45;

/** 每种形式记一个自己习惯的坡度：单坡的「跨」是整进深，用双坡的 30° 会高得像教堂 */
export const ROOF_PITCH_BY_TYPE: Record<RoofType, number> = {
  gable: 30,
  shed: 18,
  hip: 28,
  gable_hip: 30,
  pyramid: 35,
};

/** 瓦面预设色（材质贴图系统尚未迁移，先以纯色代替；待材质库接入后替换 map） */
export const ROOF_MATERIAL_COLORS: Record<RoofMaterialId, number> = {
  tile: 0x4a5054,
  tile_red: 0x9c4a3a,
  thatch: 0xb39b6a,
  slate: 0x3f454b,
};

const FILL_COLOR = 0xcac4b6; // 山墙封堵
const RIDGE_COLOR = 0x353b3f; // 屋脊压顶

export interface RoofMetricsInput {
  w?: number;
  d?: number;
  type?: RoofType | string;
  pitch?: number;
  overhang?: number;
  endStyle?: EndStyle | string;
}

export interface RoofShellInput extends RoofMetricsInput {
  thick?: number;
  ridge?: boolean;
  gableFill?: boolean;
}

export interface BuildRoofParams extends RoofShellInput {
  id?: number;
  level?: number;
  cx?: number;
  cz?: number;
  rot?: number;
  /** 檐口标高（米，世界坐标；实际是墙头标高 + 出檐沿坡面下沉） */
  eaveY?: number;
  materialId?: RoofMaterialId;
  color?: ColorValue | null;
}

export interface RoofMetrics {
  ov: number;
  endOv: number;
  swap: boolean;
  /** 顺屋脊方向总长（含两端出檐） */
  spanW: number;
  /** 进深方向总长（含前后出檐） */
  spanD: number;
  /** 山墙处的墙体进深（不含出檐） */
  foD: number;
  hw: number;
  hd: number;
  tan: number;
  rise: number;
  /** 檐口相对墙头的高差（可为负：深出檐的檐口比墙头低） */
  yE: number;
  /** 墙头在屋面局部坐标里的高度 */
  wallLocal: number;
}

export interface RoofFaceRing {
  ring: THREE.Vector3[];
  want: THREE.Vector3;
  off?: THREE.Vector3;
}

export interface RoofShell {
  surfRings: RoofFaceRing[];
  fillRings: RoofFaceRing[];
  /** 屋脊 [a, b, 宽, 高] */
  bars: Array<[THREE.Vector3, THREE.Vector3, number, number]>;
  finialY: number | null;
  th: number;
  cosP: number;
  gableX: number;
  under: (h: number) => number;
  type: RoofType;
}

export interface FaceBasis {
  p0: THREE.Vector3;
  eu: THREE.Vector3;
  su: THREE.Vector3;
  n: THREE.Vector3;
}

/* ---------------------------------------------------------
   基础几何工具
   --------------------------------------------------------- */

/** 屋面一个「面」的平面法线（Newell）：顶点顺序决定正负，后面统一用 orientRing 校正 */
export function polyNormal(ring: THREE.Vector3[]): THREE.Vector3 {
  const n = new THREE.Vector3();
  for (let i = 0; i < ring.length; i += 1) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    n.x += (a.y - b.y) * (a.z + b.z);
    n.y += (a.z - b.z) * (a.x + b.x);
    n.z += (a.x - b.x) * (a.y + b.y);
  }
  return n.normalize();
}

/** 顶点绕向不对时直接反转：比逐个面手推绕向可靠得多 */
export function orientRing(ring: THREE.Vector3[], want?: THREE.Vector3 | null): THREE.Vector3[] {
  if (want && polyNormal(ring).dot(want) < 0) ring.reverse();
  return ring;
}

/* 坡面的「檐口基」：u 沿最低且最长的水平边（檐口），v 沿面内垂直于它、指向上坡。
   不能直接用 ring[0]→ring[1]：orientRing 为了校法线绕向可能把环整个反过来，
   三角形反过来之后第一条边就成了「尖顶 → 檐角」的斜边，把 y 抹平以后 eu 根本
   不在这个坡面里（四坡两端的三角面误差可达 1.5 m），椽檩和瓦面 UV 会一起歪掉。 */
export function faceBasis(ring: THREE.Vector3[]): FaceBasis {
  const n = polyNormal(ring);
  let k = -1;
  let best = -Infinity;
  for (let i = 0; i < ring.length; i += 1) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    if (Math.abs(a.y - b.y) > 1e-6) continue;
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    if (len < 1e-6) continue;
    const score = len - (a.y + b.y) * 4; // 越低、越长越像檐口
    if (score > best) {
      best = score;
      k = i;
    }
  }
  if (k < 0) k = 0; // 兜底：没有水平边就退回第一条边
  const a = ring[k];
  const b = ring[(k + 1) % ring.length];
  let p0 = a;
  const eu = new THREE.Vector3().subVectors(b, a);
  eu.y = 0;
  if (eu.lengthSq() < 1e-8) eu.set(1, 0, 0);
  eu.normalize();
  const su = new THREE.Vector3().crossVectors(n, eu);
  if (su.lengthSq() < 1e-8) su.set(0, 1, 0);
  su.normalize();
  if (su.y < 0) {
    // v 一律指向上坡
    p0 = b;
    eu.negate();
    su.negate();
  }
  return { p0, eu, su, n };
}

/** 面的 UV 基：u 沿檐口、v 顺坡向上 —— 瓦垄正好顺着坡走 */
export function faceUvFn(ring: THREE.Vector3[]): (p: THREE.Vector3) => [number, number] {
  const { p0, eu, su } = faceBasis(ring);
  return (p: THREE.Vector3): [number, number] => {
    const dx = p.x - p0.x;
    const dy = p.y - p0.y;
    const dz = p.z - p0.z;
    return [dx * eu.x + dz * eu.z, dx * su.x + dy * su.y + dz * su.z];
  };
}

/* 把一个平面多边形沿 off 挤出成一块「有厚度的板」：
   顶面 + 底面 + 四周侧面，法线按三角形自己算（不依赖顶点法线）。
   屋面用 off=(0,-thick,0)，山墙用 off=(±0.1,0,0)。 */
export function prismFromPolygon(
  ring: THREE.Vector3[],
  off: THREE.Vector3,
  uvFn: (p: THREE.Vector3) => [number, number],
): THREE.BufferGeometry {
  const pos: number[] = [];
  const nor: number[] = [];
  const uvs: number[] = [];
  const idx: number[] = [];
  const n = ring.length;
  if (n < 3) return new THREE.BufferGeometry();
  const nTop = polyNormal(ring);
  const centroid = new THREE.Vector3();
  for (const p of ring) centroid.add(p);
  centroid.multiplyScalar(1 / n);
  const UP = new THREE.Vector3(0, 1, 0);

  const push = (p: THREE.Vector3, nn: THREE.Vector3): number => {
    pos.push(p.x, p.y, p.z);
    nor.push(nn.x, nn.y, nn.z);
    const t = uvFn(p);
    uvs.push(t[0], t[1]);
    return pos.length / 3 - 1;
  };

  // 顶面 —— 必须走三角剖分：歇山的前后坡是凹六边形，扇形会剖到面外去
  let base = pos.length / 3;
  for (const p of ring) push(p, nTop);
  const ex = new THREE.Vector3().subVectors(ring[1] || ring[0], ring[0]);
  if (ex.lengthSq() < 1e-9) ex.set(1, 0, 0);
  ex.normalize();
  const ey = new THREE.Vector3().crossVectors(nTop, ex).normalize(); // ex × ey = nTop
  const pts2 = ring.map((p) => new THREE.Vector2(p.dot(ex), p.dot(ey)));
  let raw = THREE.ShapeUtils.triangulateShape(pts2, []);
  if (!raw || !raw.length) {
    raw = [];
    for (let i = 1; i < n - 1; i += 1) raw.push([0, i, i + 1]);
  }
  const tris: Array<[number, number, number]> = [];
  for (const t of raw) {
    const a = t[0];
    const b = t[1];
    const c = t[2];
    const cr =
      (pts2[b].x - pts2[a].x) * (pts2[c].y - pts2[a].y) -
      (pts2[b].y - pts2[a].y) * (pts2[c].x - pts2[a].x);
    tris.push(cr >= 0 ? [a, b, c] : [a, c, b]); // 统一成 +n 方向的逆时针
  }
  for (const t of tris) idx.push(base + t[0], base + t[1], base + t[2]);

  // 底面（顶点反序，法线翻过来；索引按反序映射，绕向自然相反）
  const nBot = nTop.clone().negate();
  base = pos.length / 3;
  for (let i = n - 1; i >= 0; i -= 1) push(ring[i].clone().add(off), nBot);
  for (const t of tris) {
    idx.push(base + (n - 1 - t[0]), base + (n - 1 - t[1]), base + (n - 1 - t[2]));
  }

  // 侧面：每个棱一条竖直四边形。绕向按「朝外」校正，否则从某个角度看会破洞
  for (let i = 0; i < n; i += 1) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    const a2 = a.clone().add(off);
    const b2 = b.clone().add(off);
    const d = new THREE.Vector3().subVectors(b, a);
    const mid = a.clone().lerp(b, 0.5);
    const outDir = mid.clone().sub(centroid).setY(0);
    if (outDir.lengthSq() < 1e-8) outDir.set(1, 0, 0);
    outDir.normalize();
    let fn = new THREE.Vector3().crossVectors(off, d);
    if (fn.lengthSq() < 1e-8) fn = new THREE.Vector3().crossVectors(d, UP);
    if (fn.lengthSq() < 1e-8) continue;
    fn.normalize();
    let quad = [a, a2, b2, b];
    if (fn.dot(outDir) < 0) {
      quad = [a, b, b2, a2];
      fn.negate();
    }
    base = pos.length / 3;
    for (const p of quad) push(p, fn);
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }

  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  g.setIndex(idx);
  return g;
}

/* ---------------------------------------------------------
   尺寸 / 标高
   --------------------------------------------------------- */

/* 由「房身尺寸 + 出檐 + 坡度」推出所有关键标高与平面尺寸。
   swap：屋脊永远顺长边，所以进深比面宽大时整体转 90°。
   局部坐标仍以「檐口（滴水）」为 y=0：rise = hd*tan 保证坡度是常数。
   真正决定整栋房子标高的是墙头：屋面在墙头处固定高出 ROOF_WALL_RISE，
   所以整组要平移 yE = ROOF_WALL_RISE - ov*tan —— 出檐越大，檐口越低；
   正脊 = 墙头 + ROOF_WALL_RISE + (foD/2)*tan，与 ov 完全无关。 */
export function roofMetrics(roof: RoofMetricsInput): RoofMetrics {
  const ov = Math.max(0, roof.overhang != null ? roof.overhang : ROOF_DEFAULTS.overhang);
  const endOv = roof.endStyle === 'span' ? ov : 0;
  const swap = (roof.d || 0) > (roof.w || 0);
  const spanW = (swap ? roof.d || 0 : roof.w || 0) + endOv * 2; // 顺屋脊方向（含两端出檐）
  const spanD = (swap ? roof.w || 0 : roof.d || 0) + ov * 2; // 进深方向（含前后出檐）
  const foD = swap ? roof.w || 0 : roof.d || 0; // 山墙处的墙体进深（不含出檐）
  const hw = spanW / 2;
  const hd = spanD / 2;
  const tan = Math.tan(
    THREE.MathUtils.degToRad(roof.pitch != null ? roof.pitch : ROOF_DEFAULTS.pitch),
  );
  let rise: number;
  if (roof.type === 'shed') rise = spanD * tan;
  else if (roof.type === 'pyramid') rise = Math.min(hw, hd) * tan;
  else rise = hd * tan;
  rise = Math.max(0.08, rise);
  const yE = ROOF_WALL_RISE - ov * tan; // 檐口相对墙头（可为负：深出檐的檐口比墙头低）
  const wallLocal = -yE; // 墙头在屋面局部坐标里的高度
  return { ov, endOv, swap, spanW, spanD, foD, hw, hd, tan, rise, yE, wallLocal };
}

/** 屋顶 / 屋架整组的放置高度：eaveY 存的是墙头标高，出檐只让檐口沿坡面下沉 */
export function roofBaseY(o: RoofMetricsInput & { eaveY?: number }): number {
  return (o.eaveY || 0) + roofMetrics(o).yE;
}

/** 屋顶整体的朝向：用户给的 rot + 「屋脊顺长边」带来的 90° */
export function roofYaw(roof: RoofMetricsInput & { rot?: number }): number {
  return (roof.rot || 0) + (roofMetrics(roof).swap ? Math.PI / 2 : 0);
}

/** 屋面材质：瓦面预设 + 可选整体染色（保留贴图接口，当前无贴图纯色） */
export function roofSurfaceMaterial(roof: {
  materialId?: RoofMaterialId;
  color?: ColorValue | null;
}): THREE.MeshStandardMaterial {
  const spec: RoofMaterialId =
    roof.materialId && (ROOF_MATERIAL_IDS as readonly string[]).includes(roof.materialId)
      ? roof.materialId
      : ROOF_DEFAULTS.materialId;
  const mat = new THREE.MeshStandardMaterial({
    color: ROOF_MATERIAL_COLORS[spec],
    roughness: 0.7,
    metalness: 0,
    side: THREE.FrontSide,
  });
  if (typeof roof.color === 'number' && Number.isFinite(roof.color)) {
    mat.color.setHex(Math.max(0, Math.min(0xffffff, Math.floor(roof.color))));
  } else if (typeof roof.color === 'string' && roof.color.trim()) {
    try {
      mat.color.set(roof.color.trim());
    } catch {
      // 非法颜色字符串：维持预设色
    }
  }
  mat.name = 'roof-' + spec;
  return mat;
}

/* ---------------------------------------------------------
   骨架（屋面 / 山墙 / 屋脊线）
   --------------------------------------------------------- */

/* 屋面的「骨架」：五种形式各自给出瓦面多边形（surfRings）、山墙封堵（fillRings）、
   屋脊线（bars）。屋顶和屋架共用这一份，瓦面与椽檩才能严丝合缝地对上。 */
export function roofShell(roof: RoofShellInput, mm: RoofMetrics): RoofShell {
  const { hw, hd, rise, foD } = mm;
  const wY = mm.wallLocal; // 墙头在局部坐标里的高度（山墙封堵的底边）
  const th = roof.thick || ROOF_DEFAULTS.thick;
  const cosP = Math.max(
    0.25,
    Math.cos(THREE.MathUtils.degToRad(roof.pitch != null ? roof.pitch : 30)),
  );
  const V = (x: number, y: number, z: number): THREE.Vector3 => new THREE.Vector3(x, y, z);
  const under = (h: number): number => Math.max(wY, h - th / cosP); // 顶面高度 → 底面高度（不低于墙头）
  const gableX = hw - mm.endOv; // 山墙平面（硬山时正好落在屋面端头）

  const surfRings: RoofFaceRing[] = []; // 瓦面
  const fillRings: RoofFaceRing[] = []; // 山墙封堵
  const bars: Array<[THREE.Vector3, THREE.Vector3, number, number]> = []; // 屋脊 [a, b, w, h]
  let finialY: number | null = null; // 攒尖的宝顶高度

  const type: RoofType =
    roof.type && (ROOF_TYPES as readonly string[]).includes(roof.type)
      ? (roof.type as RoofType)
      : 'gable';

  if (type === 'shed') {
    // 单坡：z=+hd 是低檐，z=-hd 是高檐
    surfRings.push({
      ring: [V(-hw, 0, hd), V(hw, 0, hd), V(hw, rise, -hd), V(-hw, rise, -hd)],
      want: V(0, 1, 1),
    });
    const topAt = (z: number): number => (rise * (hd - z)) / (2 * hd);
    if (roof.gableFill) {
      for (const sx of [1, -1]) {
        const x = sx * gableX;
        const yA = under(topAt(-foD / 2));
        const yB = under(topAt(foD / 2));
        if (yA < 0.03 && yB < 0.03) continue;
        fillRings.push({
          ring: [V(x, wY, -foD / 2), V(x, wY, foD / 2), V(x, yB, foD / 2), V(x, yA, -foD / 2)],
          want: V(sx, 0, 0),
          off: new THREE.Vector3(sx * 0.1, 0, 0),
        });
      }
      // 后檐墙：单坡的高边比墙顶高出一大截，不补一片竖墙，背后就是一个大窟窿
      const yBack = under(topAt(-foD / 2));
      if (yBack > 0.06) {
        fillRings.push({
          ring: [
            V(-gableX, wY, -foD / 2),
            V(gableX, wY, -foD / 2),
            V(gableX, yBack, -foD / 2),
            V(-gableX, yBack, -foD / 2),
          ],
          want: V(0, 0, -1),
          off: new THREE.Vector3(0, 0, -0.1),
        });
      }
    }
    if (roof.ridge) bars.push([V(-hw, rise, -hd), V(hw, rise, -hd), 0.26, 0.17]);
  } else if (type === 'pyramid') {
    const apex = V(0, rise, 0);
    const c = [V(-hw, 0, hd), V(hw, 0, hd), V(hw, 0, -hd), V(-hw, 0, -hd)];
    const wants = [V(0, 1, 1), V(1, 1, 0), V(0, 1, -1), V(-1, 1, 0)];
    for (let i = 0; i < 4; i += 1) {
      surfRings.push({ ring: [c[i], c[(i + 1) % 4], apex], want: wants[i] });
    }
    if (roof.ridge) {
      for (let i = 0; i < 4; i += 1) {
        // 四根垂脊都停在离尖顶还有一小段的地方，尖上再用宝顶盖住
        bars.push([c[i], apex.clone().lerp(c[i], 0.12), 0.14, 0.1]);
      }
    }
    finialY = rise;
  } else if (type === 'hip' || (type === 'gable_hip' && hw - hd < 0.04)) {
    // 四坡（庑殿）：屋脊内收 hd，两端戗脊直上
    const r = Math.max(0.02, hw - hd);
    surfRings.push({
      ring: [V(-hw, 0, hd), V(hw, 0, hd), V(r, rise, 0), V(-r, rise, 0)],
      want: V(0, 1, 1),
    });
    surfRings.push({
      ring: [V(hw, 0, -hd), V(-hw, 0, -hd), V(-r, rise, 0), V(r, rise, 0)],
      want: V(0, 1, -1),
    });
    surfRings.push({ ring: [V(hw, 0, -hd), V(hw, 0, hd), V(r, rise, 0)], want: V(1, 1, 0) });
    surfRings.push({ ring: [V(-hw, 0, hd), V(-hw, 0, -hd), V(-r, rise, 0)], want: V(-1, 1, 0) });
    if (roof.ridge) {
      bars.push([V(-r, rise, 0), V(r, rise, 0), 0.26, 0.18]);
      for (const sx of [1, -1]) {
        for (const sz of [1, -1]) {
          bars.push([V(sx * hw, 0, sz * hd), V(sx * r, rise, 0), 0.13, 0.1]);
        }
      }
    }
  } else if (type === 'gable_hip') {
    // 歇山：下半截是四坡的撒头，上半截是竖直的山花，正脊比庑殿长
    // 关键：前后坡的端边必须「先顺戗脊收到山花下缘 → 再顺垂脊升到正脊端」，
    // 直接檐角拉正脊端会多出一块伸到山花外面的三角面
    const hg = rise * 0.45;
    const xg = hw - hd * (hg / rise);
    const zg = hd * (1 - hg / rise);
    surfRings.push({
      ring: [
        V(-hw, 0, hd),
        V(hw, 0, hd),
        V(xg, hg, zg),
        V(xg, rise, 0),
        V(-xg, rise, 0),
        V(-xg, hg, zg),
      ],
      want: V(0, 1, 1),
    });
    surfRings.push({
      ring: [
        V(hw, 0, -hd),
        V(-hw, 0, -hd),
        V(-xg, hg, -zg),
        V(-xg, rise, 0),
        V(xg, rise, 0),
        V(xg, hg, -zg),
      ],
      want: V(0, 1, -1),
    });
    surfRings.push({
      ring: [V(hw, 0, -hd), V(hw, 0, hd), V(xg, hg, zg), V(xg, hg, -zg)],
      want: V(1, 1, 0),
    });
    surfRings.push({
      ring: [V(-hw, 0, hd), V(-hw, 0, -hd), V(-xg, hg, -zg), V(-xg, hg, zg)],
      want: V(-1, 1, 0),
    });
    if (roof.gableFill) {
      fillRings.push({
        ring: [V(xg, hg, -zg), V(xg, hg, zg), V(xg, rise, 0)],
        want: V(1, 0, 0),
        off: new THREE.Vector3(0.1, 0, 0),
      });
      fillRings.push({
        ring: [V(-xg, hg, zg), V(-xg, hg, -zg), V(-xg, rise, 0)],
        want: V(-1, 0, 0),
        off: new THREE.Vector3(-0.1, 0, 0),
      });
    }
    if (roof.ridge) {
      bars.push([V(-xg, rise, 0), V(xg, rise, 0), 0.26, 0.18]);
      for (const sx of [1, -1]) {
        for (const sz of [1, -1]) {
          bars.push([V(sx * hw, 0, sz * hd), V(sx * xg, hg, sz * zg), 0.13, 0.1]); // 戗脊
          bars.push([V(sx * xg, hg, sz * zg), V(sx * xg, rise, 0), 0.11, 0.08]); // 垂脊
        }
      }
    }
  } else {
    // 双坡（硬山 / 悬山）
    surfRings.push({
      ring: [V(-hw, 0, hd), V(hw, 0, hd), V(hw, rise, 0), V(-hw, rise, 0)],
      want: V(0, 1, 1),
    });
    surfRings.push({
      ring: [V(hw, 0, -hd), V(-hw, 0, -hd), V(-hw, rise, 0), V(hw, rise, 0)],
      want: V(0, 1, -1),
    });
    if (roof.gableFill) {
      // 山墙尖的轮廓跟着屋面底面走：檐口处的肩、靠近屋脊的顶，中间是一个五边形
      const yEdge = under(rise * (1 - foD / 2 / hd));
      const yTop = under(rise);
      for (const sx of [1, -1]) {
        const x = sx * gableX;
        fillRings.push({
          ring: [
            V(x, wY, -foD / 2),
            V(x, wY, foD / 2),
            V(x, yEdge, foD / 2),
            V(x, yTop, 0),
            V(x, yEdge, -foD / 2),
          ],
          want: V(sx, 0, 0),
          off: new THREE.Vector3(sx * 0.1, 0, 0),
        });
      }
    }
    if (roof.ridge) {
      bars.push([V(-hw, rise, 0), V(hw, rise, 0), 0.26, 0.18]);
      for (const sx of [1, -1]) {
        for (const sz of [1, -1]) {
          bars.push([V(sx * hw, 0, sz * hd), V(sx * hw, rise, 0), 0.13, 0.11]); // 排山脊
        }
      }
    }
  }

  return { surfRings, fillRings, bars, finialY, th, cosP, gableX, under, type };
}

/* ---------------------------------------------------------
   屋脊 / 宝顶
   --------------------------------------------------------- */

export function makeRidgeBar(
  a: THREE.Vector3,
  b: THREE.Vector3,
  w: number,
  h: number,
  mat: THREE.Material,
  shrink?: number,
): THREE.Mesh | null {
  const dir = new THREE.Vector3().subVectors(b, a);
  const raw = dir.length();
  const len = Math.max(0.06, raw - (shrink || 0));
  if (raw < 0.02) return null;
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, len), mat);
  mesh.position.copy(a).add(b).multiplyScalar(0.5);
  mesh.position.y += h * 0.26; // 大部分压在屋脊线上，只露上面一大半
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), dir.normalize());
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

/** 攒尖顶上的宝顶：一个小座 + 一个球 + 一个尖，正好盖住四根垂脊交汇的那一小片杂乱 */
export function makeFinial(y: number, mat: THREE.Material): THREE.Group {
  const g = new THREE.Group();
  const base = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.26, 0.1, 14), mat);
  base.position.y = y + 0.05;
  const ball = new THREE.Mesh(new THREE.SphereGeometry(0.17, 14, 10), mat);
  ball.position.y = y + 0.22;
  const tip = new THREE.Mesh(new THREE.ConeGeometry(0.1, 0.2, 14), mat);
  tip.position.y = y + 0.41;
  for (const m of [base, ball, tip]) {
    m.castShadow = true;
    m.receiveShadow = true;
    g.add(m);
  }
  return g;
}

/* ---------------------------------------------------------
   建造入口
   --------------------------------------------------------- */

export function buildRoof(params: BuildRoofParams): THREE.Object3D {
  const g = new THREE.Group();
  g.name = 'roof';

  const mm = roofMetrics(params);
  const sh = roofShell(params, mm);
  const { surfRings, fillRings, bars, finialY } = sh;
  const off = new THREE.Vector3(0, -sh.th, 0);

  // ---- 瓦面 ----
  const surfMat = roofSurfaceMaterial(params);
  const surfGeos = surfRings.map((f) => {
    const ring = orientRing(f.ring.slice(), f.want);
    return prismFromPolygon(ring, off, faceUvFn(ring));
  });
  if (surfGeos.length) {
    const geo = surfGeos.length === 1 ? surfGeos[0] : mergeGeometries(surfGeos, false);
    if (surfGeos.length > 1) for (const gg of surfGeos) gg.dispose();
    if (geo) {
      const mesh = new THREE.Mesh(geo, surfMat);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.userData.roofSurface = true;
      g.add(mesh);
    } else {
      surfMat.dispose();
    }
  } else {
    surfMat.dispose();
  }

  // ---- 山墙封堵 ----
  if (fillRings.length) {
    const fillMat = new THREE.MeshStandardMaterial({
      color: FILL_COLOR,
      roughness: 0.95,
      metalness: 0,
    });
    const fillGeos = fillRings.map((f) => {
      const ring = orientRing(f.ring.slice(), f.want);
      const fillOff = f.off || new THREE.Vector3(f.want.x >= 0 ? 0.1 : -0.1, 0, 0);
      // UV：竖直面上用「水平展开 + 高度」，贴上贴图也不会拉成一条
      return prismFromPolygon(ring, fillOff, (p: THREE.Vector3) => [
        p.x * 0.7071 + p.z * 0.7071,
        p.y,
      ]);
    });
    const geo = fillGeos.length === 1 ? fillGeos[0] : mergeGeometries(fillGeos, false);
    if (fillGeos.length > 1) for (const gg of fillGeos) gg.dispose();
    if (geo) {
      const mesh = new THREE.Mesh(geo, fillMat);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.userData.roofFill = true;
      g.add(mesh);
    } else {
      fillMat.dispose();
    }
  }

  // ---- 屋脊压顶 ----
  if (bars.length) {
    const ridgeMat = new THREE.MeshStandardMaterial({
      color: RIDGE_COLOR,
      roughness: 0.6,
      metalness: 0,
    });
    for (const [a, b, w, h] of bars) {
      const bar = makeRidgeBar(a, b, w, h, ridgeMat);
      if (bar) g.add(bar);
    }
    if (finialY != null) g.add(makeFinial(finialY - 0.04, ridgeMat));
  }

  // 摆放：局部坐标建好以后整组移到 (cx, roofBaseY, cz) 并按 roofYaw 转向
  const baseY = roofBaseY(params);
  const yaw = roofYaw(params);
  g.position.set(params.cx || 0, baseY, params.cz || 0);
  g.rotation.y = yaw;
  g.userData.roofId = params.id;
  g.userData.placement = { baseY, yaw };
  return g;
}
