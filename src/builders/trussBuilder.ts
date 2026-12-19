/**
 * 屋架 / 露明椽檩（Truss）—— 原版「屋架」段迁移（抬梁式）。
 *
 * 和屋顶完全独立的一种构件：先立屋架，坡屋顶再盖上去，两者互不依赖。
 * - 檩：顺屋脊方向的圆木 —— 挑檐檩（最外最低）/ 檐檩 / 金檩 / 脊檩；
 * - 椽：垂直于檐口铺在檩上的细圆木，中距 = 椽距；
 * - 柱梁（可关）：大梁 → 金柱 → 三架梁 → 脊瓜柱；四坡 / 歇山 / 攒尖另加角梁，
 *   攒尖有雷公柱 + 井字梁。
 * - 局部坐标与屋顶完全一致：x 顺屋脊，z 顺进深，y = 0 是檐口（墙顶）平面；
 *   屋面几何复用 roofBuilder 的 roofShell()，椽檩正好贴住板底。
 * - 摆放：buildTruss 返回的 Group 已按 (cx, roofBaseY, cz) 与 roofYaw 就位。
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { ColorValue } from '../types';
import { TRUSS_DEFAULTS } from '../serializer/defaults';
import { faceBasis, orientRing, roofBaseY, roofMetrics, roofShell, roofYaw } from './roofBuilder';
import type { RoofMetrics, RoofShell, RoofShellInput } from './roofBuilder';

export const TRUSS_RAFTER_R = 0.042; // 圆椽 φ84
export const TRUSS_PURLIN_R = 0.075; // 圆檩 φ150
export const TRUSS_BEAM_W = 0.15;
export const TRUSS_BEAM_H = 0.24;
export const TRUSS_COLOR_DEFAULT = 0x9a8f7a;
export const TRUSS_RAFTER_GAP_DEFAULT = TRUSS_DEFAULTS.rafterGap;

export interface BuildTrussParams extends RoofShellInput {
  id?: number;
  level?: number;
  cx?: number;
  cz?: number;
  rot?: number;
  /** 檐口标高（米，世界坐标；与屋顶共用墙头基准） */
  eaveY?: number;
  /** 椽当（椽条中距，米），默认 0.32 */
  rafterGap?: number;
  /** 抬梁式柱梁开关，默认 true */
  beams?: boolean;
  color?: ColorValue | null;
}

export type PurlinKind = 'eave' | 'gold' | 'lip' | 'ridge';

export interface PurlinRow {
  a: THREE.Vector3;
  b: THREE.Vector3;
  r: number;
  kind: PurlinKind;
}

export interface PurlinHit {
  z: number;
  y: number;
  bottom: number;
}

export interface SlopeFrame {
  ring: THREE.Vector3[];
  n: THREE.Vector3;
  eu: THREE.Vector3;
  su: THREE.Vector3;
  p0: THREE.Vector3;
  uv: (p: THREE.Vector3) => [number, number];
  /** (u, v) → 局部坐标，再沿法线往板底方向沉 drop */
  at: (u: number, v: number, drop?: number) => THREE.Vector3;
}

export type UvPoint = [number, number];

/* ---------------------------------------------------------
   木构件几何（UV 按米展开）
   --------------------------------------------------------- */

/** 一根圆木 a→b（UV 按米展开，木纹顺着杆子走，短杆上也不会糊成一片） */
export function roundTimberGeo(
  a: THREE.Vector3,
  b: THREE.Vector3,
  r: number,
): THREE.BufferGeometry | null {
  const dir = new THREE.Vector3().subVectors(b, a);
  const len = dir.length();
  if (len < 0.03) return null;
  const geo = new THREE.CylinderGeometry(r, r, len, 8, 1, false);
  geo.rotateX(Math.PI / 2); // 轴从 +Y 转到 +Z
  const uv = geo.attributes.uv;
  for (let i = 0; i < uv.count; i += 1) {
    uv.setXY(i, uv.getX(i) * 6.2832 * r, uv.getY(i) * len);
  }
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), dir.normalize());
  geo.applyQuaternion(q);
  geo.translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
  return geo;
}

/** 一根方木 a→b（梁 / 瓜柱），UV 同样按米 */
export function squareTimberGeo(
  a: THREE.Vector3,
  b: THREE.Vector3,
  w: number,
  h: number,
): THREE.BufferGeometry | null {
  const dir = new THREE.Vector3().subVectors(b, a);
  const len = dir.length();
  if (len < 0.03) return null;
  const geo = new THREE.BoxGeometry(w, h, len);
  const pos = geo.attributes.position;
  const uv = geo.attributes.uv;
  for (let f = 0; f < 6; f += 1) {
    for (let k = 0; k < 4; k += 1) {
      const i = f * 4 + k;
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      if (f < 2)
        uv.setXY(i, z, y); // 两端头
      else if (f < 4)
        uv.setXY(i, z, x); // 上下两个面
      else uv.setXY(i, x, y); // 前后两个面
    }
  }
  uv.needsUpdate = true;
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), dir.normalize());
  geo.applyQuaternion(q);
  geo.translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
  return geo;
}

/* 把一个坡面参数化成 (u, v)：u 沿檐口、v 顺坡向上，都按米算。
   法线先用 orientRing 校到朝外，椽檩才会往板底下沉而不是浮到屋面上去。 */
export function slopeFrame(ring: THREE.Vector3[], want?: THREE.Vector3 | null): SlopeFrame {
  const r = orientRing(ring.slice(), want);
  const { p0, eu, su, n } = faceBasis(r);
  return {
    ring: r,
    n,
    eu,
    su,
    p0,
    uv: (p: THREE.Vector3): [number, number] => {
      const d = new THREE.Vector3().subVectors(p, p0);
      return [d.dot(eu), d.dot(su)];
    },
    at: (u: number, v: number, drop?: number): THREE.Vector3 =>
      p0
        .clone()
        .addScaledVector(eu, u)
        .addScaledVector(su, v)
        .addScaledVector(n, -(drop || 0)),
  };
}

/** 一条直线（u = val 或 v = val）与多边形相交的若干区间（偶数-奇数配对） */
export function polyLineSpans(poly: UvPoint[], axis: 0 | 1, val: number): Array<[number, number]> {
  const oth = 1 - axis;
  const hit: number[] = [];
  for (let i = 0; i < poly.length; i += 1) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const den = b[axis] - a[axis];
    if (Math.abs(den) < 1e-9) continue;
    const t = (val - a[axis]) / den;
    if (t < -1e-9 || t > 1 + 1e-9) continue;
    hit.push(a[oth] + (b[oth] - a[oth]) * t);
  }
  hit.sort((x, y) => x - y);
  const out: Array<[number, number]> = [];
  for (let i = 0; i + 1 < hit.length; i += 2) out.push([hit[i], hit[i + 1]]);
  return out;
}

/** 点在坡面多边形的水平投影内吗（边界算在内，榀架恰好压在檐口/正脊上时不会漏判） */
export function polyContainsXZ(ring: THREE.Vector3[], x: number, z: number): boolean {
  const eps = 1e-4;
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const a = ring[i];
    const b = ring[j];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const L2 = dx * dx + dz * dz;
    let tt = L2 > 1e-12 ? ((x - a.x) * dx + (z - a.z) * dz) / L2 : 0;
    tt = Math.max(0, Math.min(1, tt));
    if (Math.hypot(x - (a.x + tt * dx), z - (a.z + tt * dz)) < eps) return true;
    if (a.z > z !== b.z > z && x < ((b.x - a.x) * (z - a.z)) / (b.z - a.z) + a.x) {
      inside = !inside;
    }
  }
  return inside;
}

/* 屋面在 (x, z) 处的标高：解坡面平面方程。四坡 / 歇山 / 攒尖的投影正好铺满矩形，
   共用边上会同时命中两片，取较高那个即可。 */
export function roofSurfaceY(shell: RoofShell, x: number, z: number): number {
  let best: number | null = null;
  for (const f of shell.surfRings) {
    const ring = f.ring;
    if (!polyContainsXZ(ring, x, z)) continue;
    const n = polyNormalFromRing(ring);
    if (Math.abs(n.y) < 1e-6) continue;
    const p0 = ring[0];
    const y = p0.y - (n.x * (x - p0.x) + n.z * (z - p0.z)) / n.y;
    if (best == null || y > best) best = y;
  }
  return best == null ? 0 : best;
}

// 局部 Newell 法线（避免与 roofBuilder 循环依赖，语义同 polyNormal）
function polyNormalFromRing(ring: THREE.Vector3[]): THREE.Vector3 {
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

/* ---------------------------------------------------------
   柱梁定位辅助
   --------------------------------------------------------- */

/* 某一榀 x 处、离 zHint 最近的一根圆檩：返回轴线位置与檩底标高。
   （柱位、柱顶、梁顶一律由 trussTimbers() 实测的檩轴线反推 —— 檩沿坡面法线
   下沉时会同时往坡内挪一点，用名义 z 会对不齐；四坡 / 歇山转角处檩随屋面降低，
   放不下三架梁时自动退成独立立柱。） */
export function purlinRowAt(
  rows: PurlinRow[],
  x: number,
  zHint: number,
  maxDist: number | null | undefined,
  kind?: PurlinKind,
): PurlinHit | null {
  let best: PurlinHit | null = null;
  let bd = Infinity;
  for (const row of rows) {
    if (kind && row.kind !== kind) continue;
    const x0 = Math.min(row.a.x, row.b.x);
    const x1 = Math.max(row.a.x, row.b.x);
    if (x < x0 - 0.02 || x > x1 + 0.02) continue;
    const span = row.b.x - row.a.x;
    const k = Math.abs(span) < 1e-6 ? 0 : Math.max(0, Math.min(1, (x - row.a.x) / span));
    const z = row.a.z + (row.b.z - row.a.z) * k;
    const y = row.a.y + (row.b.y - row.a.y) * k;
    const d = Math.abs(Math.abs(z) - Math.abs(zHint));
    if (d < bd && d <= (maxDist == null ? Infinity : maxDist)) {
      bd = d;
      best = { z, y, bottom: y - row.r };
    }
  }
  return best;
}

/* 抬梁式柱梁 —— 五种形式通用，跟双坡那套「大梁 / 金柱 / 三架梁 / 脊瓜柱」一个模样。
   关键：圆檩必须压在方柱 / 方梁的上面，既不能悬空，也不能从柱身里穿过去。 */
export function beamFrameGeos(
  mm: RoofMetrics,
  shell: RoofShell,
  push: (geo: THREE.BufferGeometry | null) => void,
  dropR: number,
  dropP: number,
  yRidge: number | null,
  purlinRows: PurlinRow[],
): void {
  const type = shell.type;
  const V = (x: number, y: number, z: number): THREE.Vector3 => new THREE.Vector3(x, y, z);
  const wallW = mm.spanW - mm.endOv * 2;
  const depth = mm.foD;
  if (depth < 0.8 || wallW < 0.8) return;
  const usable = Math.max(0.4, wallW - 0.5);
  // 榀数取偶数，正中必有一榀（正脊 / 攒尖尖顶下面不能空着）；四坡转角多立两榀
  const nF =
    type === 'gable'
      ? Math.max(1, Math.round(usable / 2.7))
      : Math.max(2, 2 * Math.round((usable + 0.2) / 4.4)); // +0.2 躲开 6.6/4.4 这类浮点边界
  const stepX = usable / nF;
  const zJ = mm.hd / 2;
  const H = TRUSS_BEAM_H;
  const W = TRUSS_BEAM_W;
  /* 大柁（最下面那道梁）「坐在」檐柱柱头 / 墙头上：梁底 = 墙头 = 天花板标高，
     梁顶 = 墙头 + 梁高，瓜柱再从梁顶往上顶檩。这样梁架全在顶棚之上，
     不会像以前那样从天花板底下吊下来一截。 */
  const bBottom = mm.wallLocal;
  const bTop = bBottom + H;
  const clrP = dropP * shell.cosP + TRUSS_PURLIN_R + 0.01; // 檩底离屋面的竖向净空（没有实测檩时兜底）
  const rows = purlinRows;
  const ridgeHalf =
    type === 'hip'
      ? Math.max(0.02, mm.hw - mm.hd)
      : type === 'gable_hip'
        ? mm.hw - 0.45 * mm.hd
        : type === 'pyramid'
          ? 0
          : mm.hw;

  for (let i = 0; i <= nF; i += 1) {
    const x = -usable / 2 + stepX * i;
    // 本榀的三道圆檩：檐檩 / 金檩 / 脊檩 —— 柱梁一律以它们的底面为准
    const eaveP = purlinRowAt(rows, x, mm.hd * 0.85, mm.hd * 0.55, 'eave');
    const goldP = purlinRowAt(rows, x, mm.foD * 0.25, mm.hd * 0.55, 'gold');
    const ridgeP = purlinRowAt(rows, x, 0, 0.25, 'ridge');
    // 大梁（压在前后墙顶，梁底与墙头 / 天花板齐平）
    push(
      squareTimberGeo(V(x, bBottom + H / 2, -depth / 2), V(x, bBottom + H / 2, depth / 2), W, H),
    );
    // 檐柱 / 柁墩：正对檐檩，柱顶恰好托住檩底 —— 圆檩必须压在方柱上面
    if (eaveP && eaveP.bottom - bTop > 0.05) {
      for (const sz of [1, -1]) {
        const zp = sz * Math.abs(eaveP.z);
        push(squareTimberGeo(V(x, bTop, zp), V(x, eaveP.bottom, zp), 0.15, 0.15));
      }
    }
    // 挑檐木：水平埋在墙头里、往外挑出，外端托住「挑檐檩」；没有挑檐檩时仍斜挑托檐椽
    for (const sz of [1, -1]) {
      const lipP = purlinRowAt(rows, x, mm.hd - 0.12, 0.35, 'lip');
      // 圆檩沿坡面法线下沉，水平位置比檐口内收一点；挑檐木要正好停在它下面
      const zEnd = sz * (lipP ? Math.abs(lipP.z) : mm.hd - 0.12);
      if (Math.abs(zEnd) > depth / 2 + 0.05) {
        if (lipP) {
          const yC = lipP.bottom - 0.075; // 梁头顶面正好托住挑檐檩底
          push(squareTimberGeo(V(x, yC, (sz * depth) / 2), V(x, yC, zEnd), 0.11, 0.16));
        } else {
          // 出檐极浅：没有挑檐檩，斜挑一段直接托住檐椽
          const yOut = Math.min(
            bBottom + H / 2 + 0.02,
            roofSurfaceY(shell, x, zEnd) - dropR - 0.08,
          );
          push(
            squareTimberGeo(V(x, bBottom + H / 2, (sz * depth) / 2), V(x, yOut, zEnd), 0.11, 0.16),
          );
        }
      }
    }

    const yJ1 = roofSurfaceY(shell, x, zJ);
    const yJ2 = roofSurfaceY(shell, x, -zJ);
    const yC = roofSurfaceY(shell, x, 0);
    const zGold = goldP ? Math.abs(goldP.z) : zJ - 0.16;
    const t3Top = goldP ? goldP.bottom : Math.min(yJ1, yJ2) - clrP; // 三架梁顶 = 金檩底
    const cTop = ridgeP
      ? ridgeP.bottom // 脊瓜柱顶 = 脊檩底
      : type !== 'pyramid' && yRidge != null && Math.abs(x) <= ridgeHalf + 0.02
        ? yRidge - TRUSS_PURLIN_R
        : yC - clrP;

    if (depth > 1.2 && t3Top - H > bTop + 0.05) {
      // 三架梁 + 两根金柱（瓜柱）+ 脊瓜柱：梁顶托金檩，圆柱正压在方柱 / 方梁上面
      push(
        squareTimberGeo(
          V(x, t3Top - H / 2, -zGold - 0.02),
          V(x, t3Top - H / 2, zGold + 0.02),
          W,
          H,
        ),
      );
      const postTop = t3Top - H;
      if (postTop - bTop > 0.12) {
        for (const sz of [1, -1]) {
          const zp = sz * zGold; // 金柱正对金檩，不再偏到檩外
          push(squareTimberGeo(V(x, bTop, zp), V(x, postTop, zp), 0.15, 0.15));
        }
      }
      if (cTop - t3Top > 0.12) {
        push(squareTimberGeo(V(x, t3Top, 0), V(x, cTop, 0), 0.16, 0.16));
      }
    } else {
      // 屋面太矮（四坡转角、单坡低檐）：三架梁放不下，直接立柱顶到各自檩底
      const zE = eaveP ? Math.abs(eaveP.z) : zJ - 0.16;
      const colRows: Array<[number, PurlinHit | null]> = [
        [zE, eaveP],
        [-zE, eaveP],
        [0, ridgeP],
      ];
      for (const [z, row] of colRows) {
        const top = row ? row.bottom : roofSurfaceY(shell, x, z) - clrP;
        if (top - bTop > 0.14) push(squareTimberGeo(V(x, bTop, z), V(x, top, z), 0.15, 0.15));
      }
    }

    // 单坡：沿坡向加一根斜梁（顺梁），把递升的立柱串成一榀
    if (type === 'shed') {
      const yLow = Math.max(bTop + 0.08, roofSurfaceY(shell, x, mm.hd) - clrP);
      const yHigh = roofSurfaceY(shell, x, -mm.hd) - clrP;
      if (yHigh - yLow > 0.3) {
        push(squareTimberGeo(V(x, yLow, depth / 2), V(x, yHigh, -depth / 2), 0.14, 0.18));
      }
    }
  }

  // 角梁（戗脊下的斜梁）：四坡 / 歇山 / 攒尖的四个转角都要有，从檐角收向正脊端
  if (type === 'hip' || type === 'gable_hip' || type === 'pyramid') {
    const rEnd =
      type === 'pyramid'
        ? 0
        : type === 'hip'
          ? Math.max(0.02, mm.hw - mm.hd)
          : mm.hw - 0.45 * mm.hd;
    for (const sx of [1, -1]) {
      for (const sz of [1, -1]) {
        const a = V(sx * mm.hw, 0.02, sz * mm.hd);
        const b =
          type === 'pyramid'
            ? V(0, Math.max(0.3, mm.rise - clrP), 0)
            : V(
                sx * rEnd,
                Math.max(
                  0.14,
                  roofSurfaceY(shell, sx * rEnd, sz * (type === 'gable_hip' ? mm.hd * 0.55 : 0)) -
                    clrP,
                ),
                sz * (type === 'gable_hip' ? mm.hd * 0.55 : 0),
              );
        if (a.distanceTo(b) > 0.4) push(squareTimberGeo(a, b, 0.16, 0.2));
      }
    }
  }

  // 攒尖：雷公柱直通到墙顶 + 井字梁拉住四角
  if (type === 'pyramid') {
    const apexY = Math.max(0.3, mm.rise - clrP);
    push(squareTimberGeo(V(0, bTop, 0), V(0, apexY, 0), 0.18, 0.18));
    push(
      squareTimberGeo(
        V(-mm.hw * 0.86, bBottom + H / 2, 0),
        V(mm.hw * 0.86, bBottom + H / 2, 0),
        0.14,
        0.18,
      ),
    );
    push(
      squareTimberGeo(
        V(0, bBottom + H / 2, -mm.hd * 0.86),
        V(0, bBottom + H / 2, mm.hd * 0.86),
        0.14,
        0.18,
      ),
    );
  }
}

/* ---------------------------------------------------------
   全部木构件
   --------------------------------------------------------- */

/** 屋架的全部木构件（合并成一份几何之前的一堆 BufferGeometry） */
export function trussTimbers(
  t: BuildTrussParams,
  mm: RoofMetrics,
  shell: RoofShell,
): THREE.BufferGeometry[] {
  const geos: THREE.BufferGeometry[] = [];
  const purlinRows: PurlinRow[] = []; // 每根圆檩的实测轴线，柱梁按它定位（檩底 = 柱顶 / 梁顶）
  const type = shell.type;
  const gap = Math.max(0.2, Math.min(0.6, t.rafterGap || TRUSS_DEFAULTS.rafterGap));
  const cosP = Math.max(0.3, shell.cosP);
  // 椽紧贴屋面板底，檩再压在椽下面（现实里就是椽搁在檩上）
  const dropR = shell.th * cosP + TRUSS_RAFTER_R + 0.004;
  const dropP = dropR + TRUSS_RAFTER_R + TRUSS_PURLIN_R + 0.004;
  const push = (geo: THREE.BufferGeometry | null): void => {
    if (geo) geos.push(geo);
  };

  for (const f of shell.surfRings) {
    if (!f.ring || f.ring.length < 3) continue;
    const fr = slopeFrame(f.ring, f.want);
    const poly: UvPoint[] = fr.ring.map(fr.uv);
    const us = poly.map((q) => q[0]);
    const vs = poly.map((q) => q[1]);
    const uMin = Math.min(...us);
    const uMax = Math.max(...us);
    const vMax = Math.max(...vs);

    // ---- 檩：檐檩落在墙头 / 檐柱柱头，金檩在半坡 ----
    // 从滴水檐口沿坡面内移「一个出檐 + 0.4 m」＝正好落在墙头内侧 0.4 m，
    // 这里才安檐檩，柱头 / 梁头顶面托得住它。整组随出檐平移（见 roofBaseY），
    // 所以这根檩在世界坐标里的高度与 ov 无关 —— 出檐只改椽子挑出的那一段。
    const vE = Math.min(vMax * 0.8, Math.max(0.12, (mm.hd - mm.foD / 2) / cosP + 0.4));
    // 金檩按「檐檩 → 正脊」这段步架的一半定位（清式步架自檐檩量起），
    // 不能按「檐口 → 正脊」的一半：出檐一变，檐口就挪了，金檩会跟着往下漂。
    const vGold = vE + (vMax - vE) * (type === 'shed' ? 0.52 : 0.5);
    const vList = type === 'pyramid' ? [] : [vE, vGold];
    for (let vi = 0; vi < vList.length; vi += 1) {
      const v = vList[vi];
      for (const [a, b] of polyLineSpans(poly, 1, v)) {
        if (b - a < 0.5) continue;
        const p1 = fr.at(a + 0.06, v, dropP);
        const p2 = fr.at(b - 0.06, v, dropP);
        const kind: PurlinKind = vi === 0 ? 'eave' : 'gold';
        const g = roundTimberGeo(p1, p2, TRUSS_PURLIN_R);
        if (g) {
          g.userData = { purlin: kind };
          push(g);
        }
        purlinRows.push({ a: p1, b: p2, r: TRUSS_PURLIN_R, kind });
      }
    }

    /* ---- 挑檐檩（撩檐桁）：最底下、最外一圈还有一根 ----
       清式小式：「匝梁头前端承接挑檐檩，柱中心线上承接正心檩」—— 出檐那段檐椽
       正是架在这两根檩之间：里侧正心檩 = 上面的檐檩（压在檐柱 / 梁头上），
       外侧挑檐檩坐在挑檐木外端，随坡面往外、往下走，所以它是整副屋架最低的一根檩。
       没有挑檐木时（出檐极浅）不设，免得这根檩撞进墙里的大梁。 */
    const vLip = Math.min(vMax * 0.3, 0.12 / cosP); // 与挑檐木外端 z = hd-0.12 对齐
    if (mm.ov >= 0.32 && (type === 'pyramid' || vLip < vE - 0.12)) {
      for (const [a, b] of polyLineSpans(poly, 1, vLip)) {
        if (b - a < 0.5) continue;
        const p1 = fr.at(a + 0.06, vLip, dropP);
        const p2 = fr.at(b - 0.06, vLip, dropP);
        const g = roundTimberGeo(p1, p2, TRUSS_PURLIN_R);
        if (g) {
          g.userData = { purlin: 'lip' };
          push(g);
        }
        purlinRows.push({ a: p1, b: p2, r: TRUSS_PURLIN_R, kind: 'lip' });
      }
    }

    // ---- 椽 ----
    if (type === 'pyramid') {
      // 攒尖：椽从檐口放射到攒尖点
      const A = poly[0];
      const B = poly[1];
      const AP = poly[2];
      const nR = Math.max(3, Math.round(Math.hypot(B[0] - A[0], B[1] - A[1]) / gap));
      for (let i = 0; i <= nR; i += 1) {
        const tt = i / nR;
        const u = A[0] + (B[0] - A[0]) * tt;
        const v = A[1] + (B[1] - A[1]) * tt;
        // 从檐口收到尖顶：两头各留一点，不戳出檐口、也不在尖上挤成一团
        push(
          roundTimberGeo(
            fr.at(u + (AP[0] - u) * 0.93, v + (AP[1] - v) * 0.93, dropR),
            fr.at(u + (AP[0] - u) * 0.02, v + (AP[1] - v) * 0.02, dropR),
            TRUSS_RAFTER_R,
          ),
        );
      }
    } else {
      const m = 0.05;
      // 檐椽稍微出头一点：盖了瓦以后，檐口下沿还能看见一排椽头
      const eaveOut = Math.min(0.07, (mm.ov || 0) * 0.5);
      for (let u = uMin + m; u <= uMax - m + 1e-6; u += gap) {
        for (const [a, b] of polyLineSpans(poly, 0, u)) {
          if (b - a < 0.25) continue;
          push(
            roundTimberGeo(fr.at(u, a - eaveOut, dropR), fr.at(u, b - 0.03, dropR), TRUSS_RAFTER_R),
          );
        }
      }
    }
  }

  // ---- 脊檩：正脊下面一根通长的圆木 ----
  let yRidge: number | null = null;
  if (type !== 'pyramid' && shell.bars.length) {
    const [a, b] = shell.bars[0];
    const dy = dropR / cosP + TRUSS_PURLIN_R;
    const p1 = new THREE.Vector3(a.x, a.y - dy, a.z);
    const p2 = new THREE.Vector3(b.x, b.y - dy, b.z);
    const rg = roundTimberGeo(p1, p2, TRUSS_PURLIN_R);
    if (rg) {
      rg.userData = { purlin: 'ridge' };
      push(rg);
    }
    purlinRows.push({ a: p1, b: p2, r: TRUSS_PURLIN_R, kind: 'ridge' });
    yRidge = a.y - dy;
  }

  // ---- 攒尖：梁架关掉时，尖顶下仍留一小截雷公柱收头 ----
  if (type === 'pyramid' && t.beams === false) {
    const top = new THREE.Vector3(0, mm.rise - dropP / cosP, 0);
    push(squareTimberGeo(top, top.clone().setY(Math.max(0.05, top.y - 0.62)), 0.15, 0.15));
  }

  // ---- 柱梁：五种形式通用（梁架开关控制） ----
  if (t.beams !== false) {
    beamFrameGeos(mm, shell, push, dropR, dropP, yRidge, purlinRows);
  }

  return geos;
}

/** 屋架材质：木色预设 + 可选整体染色（贴图材质库尚未迁移，先纯色） */
export function trussFrameMaterial(t: { color?: ColorValue | null }): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({
    color: TRUSS_COLOR_DEFAULT,
    roughness: 0.82,
    metalness: 0,
  });
  if (typeof t.color === 'number' && Number.isFinite(t.color)) {
    mat.color.setHex(Math.max(0, Math.min(0xffffff, Math.floor(t.color))));
  } else if (typeof t.color === 'string' && t.color.trim()) {
    try {
      mat.color.set(t.color.trim());
    } catch {
      // 非法颜色字符串：维持预设木色
    }
  }
  mat.name = 'truss-wood';
  return mat;
}

export function buildTruss(params: BuildTrussParams): THREE.Object3D {
  const g = new THREE.Group();
  g.name = 'truss';

  const mm = roofMetrics(params);
  // 只要骨架：不封山墙，但保留正脊线（脊檩按它定位）
  const shell = roofShell(Object.assign({}, params, { gableFill: false, ridge: true }), mm);
  const geos = trussTimbers(params, mm, shell);
  const mat = trussFrameMaterial(params);
  let timberCount = 0;
  if (geos.length) {
    timberCount = geos.length;
    const geo = geos.length === 1 ? geos[0] : mergeGeometries(geos, false);
    if (geos.length > 1) for (const gg of geos) gg.dispose();
    if (geo) {
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.userData.trussFrame = true;
      mesh.userData.timbers = timberCount;
      g.add(mesh);
    } else {
      mat.dispose();
      timberCount = 0;
    }
  } else {
    mat.dispose();
  }

  // 与屋顶共用同一套墙头基准：柱脚 / 大梁底始终落在墙头，出檐不动屋架
  const baseY = roofBaseY(params);
  const yaw = roofYaw(params);
  g.position.set(params.cx || 0, baseY, params.cz || 0);
  g.rotation.y = yaw;
  g.userData.trussId = params.id;
  g.userData.timbers = timberCount;
  g.userData.placement = { baseY, yaw };
  return g;
}
