/**
 * 平面 bisect —— 等价源码 `utils.addBisect`（`utils.py:1938` 的 `bpy.ops.mesh.bisect`）。
 * ---------------------------------------------------------------------------
 * 源码里所有「切一刀」的活都走这一个函数：瓦面接缝（`buildRooftile.py:978-994`
 * 逐瓦）、歇山戗脊沿垂脊裁（`buildRooftile.py:2100`）、屋脊接缝
 * （`__bisectSeam`）、望板 / 椽架转角互裁……参数就四样：
 *
 *   plane_co  = pCut          切面上一点
 *   plane_no  = 竖直化法向     由 pStart→pEnd 的水平投影旋转 90°（direction='Z'）
 *   clear_outer / clear_inner 保留哪一侧（两者恰好相反）
 *   use_fill  = True          切完**补断面**，保证网格水密
 *
 * 这里把同一套语义搬到顶点层：半空间裁三角形（属性插值），可选按切面边界环
 * 补封口面（`use_fill`）。封口用平面内的耳切三角化，所以薄壳瓦切开后补的是
 * **壳厚那圈窄断面**，不是一张盖住整个轮廓的大平板 —— 这与 Blender 由边界环
 * 生成 n-gon 的结果一致。
 *
 * 口径与源码一致：只做**平面**裁切（源码也是逐行取一个平面，不是沿曲线精确裁）。
 */
import { BufferAttribute, BufferGeometry, Matrix3, Vector3, type Matrix4 } from 'three';

/** 三维平面：过 `co`、法向 `no`（单位向量）。`no·(p−co) > 0` 即**正侧** */
export interface BisectPlane {
  co: [number, number, number];
  no: [number, number, number];
}

export interface BisectInput {
  pos: ArrayLike<number>;
  nrm?: ArrayLike<number> | null;
  uv?: ArrayLike<number> | null;
  idx?: ArrayLike<number> | null;
}

export interface BisectOutput {
  pos: number[];
  nrm: number[];
  uv: number[];
  idx: number[];
  /** 封口补出的三角形数（`use_fill` 生效时 > 0） */
  capTris: number;
  /** 是否补出了封口（不补时=0）。用于自检区分「切在壳体上」和「整片在保留侧」 */
  capLoops: number;
}

const EPS = 1e-7;

/**
 * 半空间裁三角形 + 可选封口。
 *
 * `keepPositive=true` 保留 `no·(p−co) ≥ 0`（源码 `clear_inner`），
 * `false` 保留 `≤ 0`（`clear_outer`）。全在保留侧的原样输出、全在丢弃侧整片
 * 丢弃、跨界的按边插值落点切齐（Sutherland–Hodgman）。
 */
export function bisectArrays(
  src: BisectInput,
  plane: BisectPlane,
  keepPositive: boolean,
  opts: { fill?: boolean; normalizeNormal?: boolean } = {},
): BisectOutput | null {
  const [cx, cy, cz] = plane.co;
  const [nx, ny, nz] = plane.no;
  const n = src.pos.length / 3;
  if (!n) return null;
  const hasN = !!src.nrm && src.nrm.length >= n * 3;
  const hasUv = !!src.uv && src.uv.length >= n * 2;

  const d = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    d[i] =
      (src.pos[i * 3] - cx) * nx + (src.pos[i * 3 + 1] - cy) * ny + (src.pos[i * 3 + 2] - cz) * nz;
  }
  const inside = (v: number) => (keepPositive ? v >= -EPS : v <= EPS);

  const idx = src.idx;
  const triCount = idx ? Math.floor(idx.length / 3) : Math.floor(n / 3);
  const at = (k: number) => (idx ? idx[k] : k);

  const outP: number[] = [];
  const outN: number[] = [];
  const outU: number[] = [];
  const outI: number[] = [];
  /** 输出顶点到平面的有符号距离，封口时用来找切面上的顶点 */
  const outD: number[] = [];
  /** 切面上每个顶点对应的原插值点（封口环链接用） */
  const emit = (p: readonly number[], nn: readonly number[], u: readonly number[], dd: number) => {
    const id = outP.length / 3;
    outP.push(p[0], p[1], p[2]);
    outN.push(nn[0], nn[1], nn[2]);
    outU.push(u[0], u[1]);
    outD.push(dd);
    return id;
  };

  const tmp = [0, 0, 0];
  const tmpN = [0, 0, 0];
  const tmpU = [0, 0];
  const readV = (id: number) => {
    tmp[0] = src.pos[id * 3];
    tmp[1] = src.pos[id * 3 + 1];
    tmp[2] = src.pos[id * 3 + 2];
    if (hasN) {
      tmpN[0] = src.nrm![id * 3];
      tmpN[1] = src.nrm![id * 3 + 1];
      tmpN[2] = src.nrm![id * 3 + 2];
    }
    if (hasUv) {
      tmpU[0] = src.uv![id * 2];
      tmpU[1] = src.uv![id * 2 + 1];
    }
  };

  /**
   * 保留侧原样输出的三角形复用源顶点，不要逐三角形复制 ——
   * 否则整块几何退化成非索引网格，顶点数翻三倍（弯筒那种大网格吃不消）。
   */
  const remap = new Int32Array(n).fill(-1);
  const emitSrc = (id: number, dd: number) => {
    let o = remap[id];
    if (o < 0) {
      readV(id);
      o = emit(tmp, tmpN, tmpU, dd);
      remap[id] = o;
    }
    return o;
  };

  for (let t = 0; t < triCount; t++) {
    const ids = [at(t * 3), at(t * 3 + 1), at(t * 3 + 2)];
    const din = [d[ids[0]], d[ids[1]], d[ids[2]]];
    const flags = [inside(din[0]), inside(din[1]), inside(din[2])];
    const nIn = (flags[0] ? 1 : 0) + (flags[1] ? 1 : 0) + (flags[2] ? 1 : 0);
    if (nIn === 0) continue;

    if (nIn === 3) {
      for (let k = 0; k < 3; k++) outI.push(emitSrc(ids[k], din[k]));
      continue;
    }

    // 跨界：沿三角形边走一圈，保留侧顶点原样留、跨界边插值落点
    const poly: number[] = [];
    for (let i = 0; i < 3; i++) {
      const a = ids[i];
      const b = ids[(i + 1) % 3];
      const fa = flags[i];
      const fb = flags[(i + 1) % 3];
      if (fa) {
        readV(a);
        poly.push(emit(tmp, tmpN, tmpU, din[i]));
      }
      if (fa !== fb) {
        const da = din[i];
        const db = din[(i + 1) % 3];
        const den = da - db;
        const w = Math.abs(den) < 1e-12 ? 0 : da / den;
        const p = [
          src.pos[a * 3] + (src.pos[b * 3] - src.pos[a * 3]) * w,
          src.pos[a * 3 + 1] + (src.pos[b * 3 + 1] - src.pos[a * 3 + 1]) * w,
          src.pos[a * 3 + 2] + (src.pos[b * 3 + 2] - src.pos[a * 3 + 2]) * w,
        ];
        // 落点强制贴平面，消掉浮点残差（后面封口环靠坐标精确链接）
        const dd = (p[0] - cx) * nx + (p[1] - cy) * ny + (p[2] - cz) * nz;
        p[0] -= nx * dd;
        p[1] -= ny * dd;
        p[2] -= nz * dd;
        const nn = hasN
          ? [
              src.nrm![a * 3] + (src.nrm![b * 3] - src.nrm![a * 3]) * w,
              src.nrm![a * 3 + 1] + (src.nrm![b * 3 + 1] - src.nrm![a * 3 + 1]) * w,
              src.nrm![a * 3 + 2] + (src.nrm![b * 3 + 2] - src.nrm![a * 3 + 2]) * w,
            ]
          : [0, 0, 0];
        const uu = hasUv
          ? [
              src.uv![a * 2] + (src.uv![b * 2] - src.uv![a * 2]) * w,
              src.uv![a * 2 + 1] + (src.uv![b * 2 + 1] - src.uv![a * 2 + 1]) * w,
            ]
          : [0, 0];
        poly.push(emit(p, nn, uu, 0));
      }
    }
    for (let i = 1; i + 1 < poly.length; i++) outI.push(poly[0], poly[i], poly[i + 1]);
  }

  if (!outI.length) return null;

  let capTris = 0;
  let capLoops = 0;
  if (opts.fill) {
    const r = fillCut(outP, outU, outN, outI, outD, plane, keepPositive, hasN, hasUv);
    if (r) {
      outP.push(...r.pos);
      outN.push(...r.nrm);
      outU.push(...r.uv);
      outI.push(...r.idx);
      capTris = r.tris;
      capLoops = r.loops;
    }
  }

  if (opts.normalizeNormal && hasN) {
    for (let i = 0; i < outN.length; i += 3) {
      const l = Math.hypot(outN[i], outN[i + 1], outN[i + 2]) || 1;
      outN[i] /= l;
      outN[i + 1] /= l;
      outN[i + 2] /= l;
    }
  }

  return { pos: outP, nrm: outN, uv: outU, idx: outI, capTris, capLoops };
}

/**
 * `use_fill`：按切面上的边界环补封口面。
 *
 * 在**输出三角形**里找出「恰好两个顶点落在切面上」的三角形 —— 那条边就是切口
 * 边界。按坐标把它们首尾连成环（切口边界由同一个插值公式产生，坐标逐位相同），
 * 再把环投影到切面 2D 做耳切三角化。薄壳瓦的切口是一个「壳厚窄环」，耳切补出来
 * 正好是那圈窄断面。
 */
function fillCut(
  pos: number[],
  uv: number[],
  _nrm: number[],
  idx: number[],
  d: number[],
  plane: BisectPlane,
  keepPositive: boolean,
  _hasN: boolean,
  hasUv: boolean,
): {
  pos: number[];
  nrm: number[];
  uv: number[];
  idx: number[];
  tris: number;
  loops: number;
} | null {
  const [nx, ny, nz] = plane.no;
  const onPlane = (i: number) => Math.abs(d[i]) <= 1e-6;

  // ① 切面边界段（每段两端都是输出顶点 id）
  const q = (v: number) => Math.round(v * 1e5) / 1e5;
  const keyOf = (i: number) => `${q(pos[i * 3])},${q(pos[i * 3 + 1])},${q(pos[i * 3 + 2])}`;
  const idOfKey = new Map<string, number>();
  for (let i = 0; i < pos.length / 3; i++) {
    if (!onPlane(i)) continue;
    const k = keyOf(i);
    if (!idOfKey.has(k)) idOfKey.set(k, i);
  }

  type Seg = { a: string; b: string };
  const segs: Seg[] = [];
  const seen = new Set<string>();
  for (let t = 0; t < idx.length; t += 3) {
    const on = [0, 1, 2].filter((k) => onPlane(idx[t + k]));
    if (on.length !== 2) continue;
    const a = keyOf(idx[t + on[0]]);
    const b = keyOf(idx[t + on[1]]);
    if (a === b) continue;
    // 同一条边被两个三角形共享时会重复登记，环链接会走乱 —— 去重
    const sk = a < b ? `${a}|${b}` : `${b}|${a}`;
    if (seen.has(sk)) continue;
    seen.add(sk);
    segs.push({ a, b });
  }
  if (!segs.length) return null;

  // ② 连成环
  const adj = new Map<string, number[]>();
  segs.forEach((s, i) => {
    (adj.get(s.a) ?? adj.set(s.a, []).get(s.a)!).push(i);
    (adj.get(s.b) ?? adj.set(s.b, []).get(s.b)!).push(i);
  });
  const used = new Uint8Array(segs.length);
  const loops: string[][] = [];
  for (let i = 0; i < segs.length; i++) {
    if (used[i]) continue;
    const chain: string[] = [];
    let cur = segs[i].a;
    let seg = i;
    for (let guard = 0; guard <= segs.length; guard++) {
      used[seg] = 1;
      const s = segs[seg];
      chain.push(s.a);
      const nxt = s.a === cur ? s.b : s.a;
      cur = nxt;
      const cand = (adj.get(cur) ?? []).filter((k) => !used[k]);
      if (!cand.length) break;
      seg = cand[0];
    }
    if (chain.length >= 3) loops.push(chain);
  }
  if (!loops.length) return null;

  // ③ 切面 2D 基（u×v = no），投影 → 耳切
  const ref: [number, number, number] = Math.abs(nx) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const ux = ref[1] * nz - ref[2] * ny;
  const uy = ref[2] * nx - ref[0] * nz;
  const uz = ref[0] * ny - ref[1] * nx;
  const ul = Math.hypot(ux, uy, uz) || 1;
  const U: [number, number, number] = [ux / ul, uy / ul, uz / ul];
  const V: [number, number, number] = [
    ny * U[2] - nz * U[1],
    nz * U[0] - nx * U[2],
    nx * U[1] - ny * U[0],
  ];
  const capNo: [number, number, number] = keepPositive ? [-nx, -ny, -nz] : [nx, ny, nz];

  const outP: number[] = [];
  const outN: number[] = [];
  const outU: number[] = [];
  const outI: number[] = [];
  let loopsDone = 0;
  /**
   * 只补「外环」的盘，**跳过套在里面的环**（脊筒是空心管，切口边界是外皮环 +
   * 内皮环两条独立闭环）。
   *
   * 逐环各补一张盘的话，内皮那张盘和外皮那张盘**共面重叠**：z-fighting 出锯齿，
   * 加上内外环朝向相反、`earClip` 各自归一化后有一半三角形绕向与法线相反，
   * DoubleSide 下法线被翻两次发暗（用户：戗脊切口的地方有的法线方向不对）。
   * 外环的盘本来就把内环整个盖住（断面多填了管腔，封口仍水密），内环不必再补。
   */
  const loop2d = loops.map((chain) =>
    chain.map((k) => {
      const id = idOfKey.get(k)!;
      const x = pos[id * 3];
      const y = pos[id * 3 + 1];
      const z = pos[id * 3 + 2];
      return [x * U[0] + y * U[1] + z * U[2], x * V[0] + y * V[1] + z * V[2]] as [number, number];
    }),
  );
  const areaOf = (p: readonly [number, number][]) => {
    let a = 0;
    for (let i = 0; i < p.length; i++) {
      const q = p[(i + 1) % p.length];
      a += p[i][0] * q[1] - q[0] * p[i][1];
    }
    return Math.abs(a) * 0.5;
  };
  const areas = loop2d.map(areaOf);
  const inside = (p: [number, number], poly: readonly [number, number][]) => {
    let hit = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const a = poly[i];
      const b = poly[j];
      if (
        a[1] > p[1] !== b[1] > p[1] &&
        p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]
      )
        hit = !hit;
    }
    return hit;
  };
  for (let li = 0; li < loops.length; li++) {
    const chain = loops[li];
    // 被别的（更大的）环包住 → 内环，跳过
    let nested = false;
    for (let k = 0; k < loops.length; k++) {
      if (k !== li && areas[k] > areas[li] && inside(loop2d[li][0], loop2d[k])) {
        nested = true;
        break;
      }
    }
    if (nested) continue;
    const pts2: [number, number][] = chain.map((k) => {
      const id = idOfKey.get(k)!;
      const x = pos[id * 3];
      const y = pos[id * 3 + 1];
      const z = pos[id * 3 + 2];
      return [x * U[0] + y * U[1] + z * U[2], x * V[0] + y * V[1] + z * V[2]];
    });
    const tris = earClip(pts2);
    if (tris.length < 1) continue;
    // 封口顶点另起一份（法线要朝断口，不能污染原有壁面顶点）
    const base = outP.length / 3;
    let us = 0;
    let vs = 0;
    let ucnt = 0;
    for (const k of chain) {
      const id = idOfKey.get(k)!;
      outP.push(pos[id * 3], pos[id * 3 + 1], pos[id * 3 + 2]);
      outN.push(capNo[0], capNo[1], capNo[2]);
      if (hasUv) {
        outU.push(uv[id * 2], uv[id * 2 + 1]);
        us += uv[id * 2];
        vs += uv[id * 2 + 1];
        ucnt++;
      } else outU.push(0, 0);
    }
    if (hasUv && ucnt) {
      const au = us / ucnt;
      const av = vs / ucnt;
      for (let i = 0; i < chain.length; i++) {
        outU[(base + i) * 2] = au;
        outU[(base + i) * 2 + 1] = av;
      }
    }
    for (const t of tris) {
      const a = base + t[0];
      const b = base + t[1];
      const c = base + t[2];
      // 逆时针（u,v）→ 法线 +no；封口朝向断口侧
      if (keepPositive) outI.push(a, c, b);
      else outI.push(a, b, c);
    }
    loopsDone++;
  }
  if (!loopsDone) return null;
  return { pos: outP, nrm: outN, uv: outU, idx: outI, tris: outI.length / 3, loops: loopsDone };
}

/** 平面多边形耳切三角化（返回顶点下标三元组；失败时退化为扇形） */
function earClip(pts: readonly [number, number][]): [number, number, number][] {
  const n = pts.length;
  if (n < 3) return [];
  const order = [...Array(n).keys()];
  let area = 0;
  for (let i = 0; i < n; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % n];
    area += p[0] * q[1] - q[0] * p[1];
  }
  if (area < 0) order.reverse();
  const out: [number, number, number][] = [];
  const cross2 = (a: [number, number], b: [number, number], c: [number, number]) =>
    (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const inTri = (
    p: [number, number],
    a: [number, number],
    b: [number, number],
    c: [number, number],
  ) => {
    const d1 = cross2(a, b, p);
    const d2 = cross2(b, c, p);
    const d3 = cross2(c, a, p);
    return (d1 > 1e-12 && d2 > 1e-12 && d3 > 1e-12) || (d1 < -1e-12 && d2 < -1e-12 && d3 < -1e-12);
  };
  let guard = 0;
  while (order.length > 3 && guard++ < 4096) {
    let cut = false;
    for (let i = 0; i < order.length; i++) {
      const i0 = order[(i + order.length - 1) % order.length];
      const i1 = order[i];
      const i2 = order[(i + 1) % order.length];
      const a = pts[i0];
      const b = pts[i1];
      const c = pts[i2];
      if (cross2(a, b, c) <= 1e-12) continue;
      let bad = false;
      for (const j of order) {
        if (j === i0 || j === i1 || j === i2) continue;
        if (inTri(pts[j], a, b, c)) {
          bad = true;
          break;
        }
      }
      if (bad) continue;
      out.push([i0, i1, i2]);
      order.splice(i, 1);
      cut = true;
      break;
    }
    if (!cut) break;
  }
  if (order.length === 3) out.push([order[0], order[1], order[2]]);
  else if (!out.length) {
    for (let i = 1; i + 1 < n; i++) out.push([0, i, i + 1]);
  }
  return out;
}

/**
 * 三角形绕向按顶点法线校正：`(v1−v0)×(v2−v0)` 与三顶点平均法线反向就换 b/c。
 *
 * 切口邻近的三角形（切出来的壁面 + 耳切封口）实测有一小撮绕向与法线相反
 * （`audit-ridge-cut.mjs`：`ridge.cut` 241/8173、260/3098 反向；未切的资产 0）。
 * `DoubleSide` 下 three 会按 `gl_FrontFacing` 再翻一次法线 —— 反向面被翻两次
 * 就发暗，切口看着像有黑块 / 有的法线不对（用户原话）。
 * 绕向对不上法线时以**法线为准**（法线是逐顶点插值/封口给的，方向可靠）。
 */
export function fixWindingByNormals(geo: BufferGeometry): void {
  const pos = geo.getAttribute('position');
  const nrm = geo.getAttribute('normal');
  if (!pos || !nrm) return;
  const idx = geo.getIndex();
  if (!idx) return;
  const a = idx.array as unknown as { [i: number]: number; length: number };
  for (let t = 0; t + 2 < a.length; t += 3) {
    const i0 = a[t];
    const i1 = a[t + 1];
    const i2 = a[t + 2];
    const ax = pos.getX(i0),
      ay = pos.getY(i0),
      az = pos.getZ(i0);
    const bx = pos.getX(i1) - ax,
      by = pos.getY(i1) - ay,
      bz = pos.getZ(i1) - az;
    const cx = pos.getX(i2) - ax,
      cy = pos.getY(i2) - ay,
      cz = pos.getZ(i2) - az;
    const gx = by * cz - bz * cy;
    const gy = bz * cx - bx * cz;
    const gz = bx * cy - by * cx;
    const nx = nrm.getX(i0) + nrm.getX(i1) + nrm.getX(i2);
    const ny = nrm.getY(i0) + nrm.getY(i1) + nrm.getY(i2);
    const nz = nrm.getZ(i0) + nrm.getZ(i1) + nrm.getZ(i2);
    if (gx * nx + gy * ny + gz * nz < 0) {
      a[t + 1] = i2;
      a[t + 2] = i1;
    }
  }
  idx.needsUpdate = true;
}

/**
 * 按矩阵变换到世界系后 bisect，返回**世界坐标**的新几何（不再需要实例矩阵）。
 * 瓦面接缝用这个（瓦是实例化的，平面在世界系里算）。
 */
export function bisectGeometry(
  geo: BufferGeometry,
  matrix: Matrix4,
  plane: BisectPlane,
  keepPositive: boolean,
  opts: { fill?: boolean } = {},
): BufferGeometry | null {
  return bisectGeometryStats(geo, matrix, plane, keepPositive, opts).geometry;
}

/** 同 `bisectGeometry`，但把封口统计（补了几个环、几片三角形）一并带出来 */
export function bisectGeometryStats(
  geo: BufferGeometry,
  matrix: Matrix4,
  plane: BisectPlane,
  keepPositive: boolean,
  opts: { fill?: boolean } = {},
): { geometry: BufferGeometry | null; capTris: number; capLoops: number } {
  const pos = geo.getAttribute('position');
  if (!pos) return { geometry: null, capTris: 0, capLoops: 0 };
  const nrmAttr = geo.getAttribute('normal');
  const uvAttr = geo.getAttribute('uv');
  const n = pos.count;
  const wp = new Float32Array(n * 3);
  const wn = nrmAttr ? new Float32Array(n * 3) : null;
  const nm = new Matrix3().getNormalMatrix(matrix);
  const v = new Vector3();
  const vn = new Vector3();
  for (let i = 0; i < n; i++) {
    v.fromBufferAttribute(pos, i).applyMatrix4(matrix);
    wp[i * 3] = v.x;
    wp[i * 3 + 1] = v.y;
    wp[i * 3 + 2] = v.z;
    if (nrmAttr && wn) {
      vn.fromBufferAttribute(nrmAttr, i).applyMatrix3(nm);
      if (vn.lengthSq() > 0) vn.normalize();
      wn[i * 3] = vn.x;
      wn[i * 3 + 1] = vn.y;
      wn[i * 3 + 2] = vn.z;
    }
  }
  const idx = geo.getIndex();
  const srcIdx = idx
    ? (() => {
        const a = new Uint32Array(idx.count);
        for (let i = 0; i < idx.count; i++) a[i] = idx.getX(i);
        return a;
      })()
    : null;

  const r = bisectArrays(
    { pos: wp, nrm: wn, uv: uvAttr ? (uvAttr.array as Float32Array) : null, idx: srcIdx },
    plane,
    keepPositive,
    { fill: opts.fill, normalizeNormal: true },
  );
  if (!r || !r.idx.length) return { geometry: null, capTris: 0, capLoops: 0 };

  const out = new BufferGeometry();
  out.setAttribute('position', new BufferAttribute(new Float32Array(r.pos), 3));
  if (r.nrm.length) out.setAttribute('normal', new BufferAttribute(new Float32Array(r.nrm), 3));
  if (r.uv.length) out.setAttribute('uv', new BufferAttribute(new Float32Array(r.uv), 2));
  out.setIndex(r.idx);
  return { geometry: out, capTris: r.capTris, capLoops: r.capLoops };
}
