/**
 * 建筑拼接（勾连搭）裁剪面 —— 复刻 `postproc/buildingSplice.py::__unionGoulianda`
 * ---------------------------------------------------------------------------
 * 源码做法：用「主建筑正身坡线」与「副建筑瓦面」求交得到碰撞点，再用一个布尔立方体
 * 对两栋建筑的屋顶求 INTERSECT —— 主建筑裁掉越过碰撞点的部分，副建筑裁掉插进主建筑
 * 的部分（`skip_colls` 跳过台基/柱网/墙体，所以只裁屋面/梁架/椽）。
 *
 * 这是**纯 mesh 后处理**，数据层（檩位、椽件）完全不变 —— 这也是为什么
 * `diff:rafter` / `diff:purlin` 在勾连搭组合上仍然 100% 命中。渲染层不做这一步，
 * 两段屋面就会在中间互相插入 1~2 m：垂花门中「一殿」后坡与「一卷」前坡交叉，
 * 多出一段瓦垄和一堆穿出来的檩头（用户「一殿一卷垂花门不对」）。
 *
 * 这里把布尔求交换成**一个平面**：两坡的坡线在 y-z 剖面里都是一条折线，
 * 求交得到 z 坐标，前栋保留 z ≤ 交点、后栋保留 z ≥ 交点。视觉上与源码的
 * 布尔切口等价（切口都在两坡交线处），只是不裁 x 方向（勾连搭要求面阔相等）。
 */
import type { BuildingInstance } from './combo';
import { getPurlinPos } from './purlin';
import { getFloorGrid } from './floor';
import { getRafterData, type Triple } from './rafter';
import { getGridData, getTileDim } from './tile';
import { buildTileMesh, type TileMesh } from './tile-array';
import { resolveDougong } from './dougong';

/**
 * 世界坐标平面：three 的裁剪 shader 丢掉 `n·p + d > 0` 的一侧，
 * 即**保留 `n·p + d ≤ 0`**（法线指向被丢掉的那边）。
 */
export interface ClipPlane {
  n: [number, number, number];
  d: number;
}

/**
 * 一组裁剪面 + 组合方式。
 *
 * · `union`     —— 逐面裁掉、取并集：勾连搭「两坡各裁一半」。
 * · `intersect` —— 只裁掉**同时落在所有面负侧**的部分：对应源码的 bool 立方体/棱柱挖洞，
 *                  也就是「矩形范围内整段挖掉」，这是平面裁剪唯一能做到“挖洞”的写法。
 */
export interface ClipRegion {
  mode: 'union' | 'intersect';
  planes: ClipPlane[];
  /**
   * 作用范围：
   *  · `roof` —— 只裁屋面层（檩/椽/梁，对应源码 `skip_colls` 跳过台基柱网墙体）；
   *  · `tile` —— 只裁瓦作层（瓦面 + 屋脊），下面的望板/椽檩/梁架不裁：
   *    同形十字交叉（十字歇山）的切口落在另一片屋面下，瓦层以下的构件被压住
   *    看不见，留作连续垫底反而能挡住瓦缝间的斜切口；
   *  · `base` —— 除屋面以外的全部（台明/踏跺/柱网/斗栱），面条屋中段要连这些一起挖，
   *    否则地板重叠、柱子在主建筑屋里乱立；
   *  · `all`  —— 整栋。
   */
  scope?: 'roof' | 'tile' | 'base' | 'all';
  /**
   * 只裁瓦面瓦件，**不裁屋脊**（脊筒 / 垂脊 / 戗脊 / 排山 / 博脊）。
   *
   * 平行式抱厦贴主体那侧：若把屋脊一起按交线切，垂脊、戗脊等在切点处会留下
   * 没封口的空壳断面，悬在主体瓦面上（用户「垂脊与主体的瓦面相接不好」）。
   * 脊件不裁、完整铺到檐端：交线之外那段本来低于主体瓦面，自然没入主体屋面下，
   * 残端不外露。瓦面/椽望/梁架照常裁。
   */
  keepRidge?: boolean;
  /**
   * 只作用在瓦面/木构（`tile`）或只作用在屋脊（`ridge`）；缺省两者都作用。
   *
   * 工字顶穿廊端头：瓦面沿两片瓦面交线裁，但山面垂脊高于瓦面 —— 若和瓦面用同一条
   * 交线，垂脊会在瓦面交线处被拦腰截断、悬在殿瓦上方。屋脊改用「脊顶没入大殿瓦面」
   * 的交线（瓦面高度 + 脊高再求交），切点落在殿瓦之下，垂脊看起来是自然没入殿瓦。
   */
  target?: 'tile' | 'ridge';
}

/** 旧名兼容：勾连搭单刀就是 `union` 组 */
export type SpliceCut = ClipRegion;

/**
 * 拼接缝里的「内部斗拱」隐藏规则（局部坐标 = 实例自身 Blender x 面阔 / y 进深）。
 *
 * 平行式抱厦（窄抱厦贴在宽主体前檐）共用同一条柱列线：两栋各自在这条线上
 * 生成一整排斗拱 —— 主体前檐一排、抱厦后檐一排，位置重合、朝向相反，叠在
 * 一起从檐下/缝隙里看就是一堆打架的斗拱。抱厦贴在主体上后那里没有檐口，
 * 这两排斗拱都应隐藏；主体那一排在抱厦面阔之外的边间仍要保留。
 */
export interface DgMaskRule {
  /** 只命中该局部轴同号一侧（如 `y` 轴 `+1` = 进深正向那排） */
  axis: 'x' | 'y';
  side: 1 | -1;
  /** 可选：再限制到另一个轴上的局部坐标区间（如主体前檐只挖抱厦面阔内那段） */
  window?: { axis: 'x' | 'y'; min: number; max: number };
  /**
   * 带窗口的规则是否也整侧命中**通长构件**（通长枋 / 平板枋，`withWindow=false`）。
   *
   * 默认 false：通长构件没法按窗口裁中间一段，带窗口的规则对它一律不生效
   * （主体前檐边间还要这排枋，不能整根消失）。
   * 抱厦贴主体那一侧整排都埋在接缝里，可以整根收掉 —— 用 true 表示
   * 「斗拱按窗口隐藏、通长枋/平板枋按整侧隐藏」。
   */
  panel?: boolean;
}

export interface DgMask {
  rules: DgMaskRule[];
}

/** 判定某个局部 (x, y) 的斗拱是否落在隐藏规则里 */
export function dgMasked(
  mask: DgMask | null | undefined,
  x: number,
  y: number,
  withWindow = true,
): boolean {
  if (!mask) return false;
  for (const r of mask.rules) {
    const v = r.axis === 'x' ? x : y;
    if (v * r.side <= 1e-6) continue;
    if (r.window) {
      if (!withWindow && !r.panel) continue;
      if (withWindow) {
        const w = r.window.axis === 'x' ? x : y;
        if (w < r.window.min - 1e-6 || w > r.window.max + 1e-6) continue;
      }
    }
    return true;
  }
  return false;
}

/**
 * 屋面在面阔（x）方向**正身侧边**的半宽（不含翼角外挑），单位 m。
 *
 * 用于「主体屋面只在抱厦覆盖范围内裁剪」：必须取抱厦屋面在切缝进深区间内的
 * 最小覆盖宽度，宁可把主体屋面多留一点压在抱厦屋面下面（被盖住看不见），
 * 也不能多切——切宽了翼角/侧坡边缘与主体檐口之间会漏一条缝（瓦面覆盖不全）。
 *  · 四坡顶：瓦面侧边 x = `|roof_qiao_point.x| + 0.8·DK`（tile.ts 的 `sideLat`）；
 *  · 两坡顶：檩端外两档，檩位 x 最大值 + 2DK。
 */
function roofHalfX(it: BuildingInstance): number {
  const b = it.b;
  const qpx = Math.abs(b.roof_qiao_point?.[0] ?? 0);
  if (qpx > 1e-6) return qpx + 0.8 * b.DK;
  const pts = getPurlinPos(b);
  const px = pts.length ? Math.max(...pts.map((p) => Math.abs(p.x))) : getFloorGrid(b).halfX;
  return px + 2 * b.DK;
}

/**
 * 瓦面三角网查询（结构化网格加速）。
 *
 * 平行式抱厦的缝不是一条水平直线：抱厦翼角起翘 + 戗脊转折，使两片屋面的真实
 * 交线在 x≈起翘点之后先抬高再沿戗脊陡降。只用水平面去切，侧边要么切穿主体前檐
 * 留下缺口（瓦面覆盖不全），要么把翘起的翼角留在主体瓦面上戳出来。
 * 这里直接读瓦面网格（与渲染的 `buildTileMesh` 同一份数据）逐点求交线。
 */
interface MeshIndex {
  V: Triple[][];
  rows: number;
  cols: number;
  /** 行内坐标轴：X 向网格（前/后坡）列方向是 x，Y 向网格（两山）列方向是 y */
  along: 0 | 1;
  /** 每对相邻行的包围盒（剪掉绝大部分行） */
  band: { x0: number; x1: number; y0: number; y1: number }[];
}

function buildMeshIndex(m: TileMesh, dir: 'x' | 'y'): MeshIndex {
  const V = m.verts as unknown as Triple[][];
  const band: MeshIndex['band'] = [];
  for (let j = 0; j < m.rows - 1; j++) {
    let x0 = Infinity;
    let x1 = -Infinity;
    let y0 = Infinity;
    let y1 = -Infinity;
    for (let i = 0; i < m.cols; i++) {
      for (const p of [V[j][i], V[j + 1][i]]) {
        if (p[0] < x0) x0 = p[0];
        if (p[0] > x1) x1 = p[0];
        if (p[1] < y0) y0 = p[1];
        if (p[1] > y1) y1 = p[1];
      }
    }
    band.push({ x0, x1, y0, y1 });
  }
  return { V, rows: m.rows, cols: m.cols, along: dir === 'x' ? 0 : 1, band };
}

/** 点 (x, y) 落在该三角网哪块面上，返回高度 z（取盖在上面的那面） */
function meshHeight(idx: MeshIndex, x: number, y: number): number | null {
  const { V, rows, cols, along, band } = idx;
  if (rows < 2 || cols < 2) return null;
  let best: number | null = null;
  for (let j = 0; j < rows - 1; j++) {
    const bb = band[j];
    if (x < bb.x0 - 1e-6 || x > bb.x1 + 1e-6 || y < bb.y0 - 1e-6 || y > bb.y1 + 1e-6) continue;
    const r0 = V[j];
    const v = along === 0 ? x : y;
    const asc = r0[cols - 1][along] >= r0[0][along];
    const vLo = asc ? r0[0][along] : r0[cols - 1][along];
    const vHi = asc ? r0[cols - 1][along] : r0[0][along];
    if (v < vLo - 1e-6 || v > vHi + 1e-6) continue;
    let lo = 0;
    let hi = cols - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      const cm = r0[mid][along];
      if (asc ? cm <= v : cm >= v) lo = mid;
      else hi = mid;
    }
    for (let c = Math.max(0, lo - 1); c <= Math.min(cols - 2, lo + 1); c++) {
      const a = V[j][c];
      const b = V[j][c + 1];
      const c1 = V[j + 1][c];
      const d = V[j + 1][c + 1];
      for (const [A, B, C] of [
        [a, b, d],
        [a, d, c1],
      ] as const) {
        const den = (B[1] - C[1]) * (A[0] - C[0]) + (C[0] - B[0]) * (A[1] - C[1]);
        if (Math.abs(den) < 1e-12) continue;
        const u = ((B[1] - C[1]) * (x - C[0]) + (C[0] - B[0]) * (y - C[1])) / den;
        const w = ((C[1] - A[1]) * (x - C[0]) + (A[0] - C[0]) * (y - C[1])) / den;
        const t = 1 - u - w;
        if (u < -1e-5 || w < -1e-5 || t < -1e-5) continue;
        const z = u * A[2] + w * B[2] + t * C[2];
        if (best === null || z > best) best = z;
      }
    }
  }
  return best;
}

export interface RoofSurface {
  /** 局部坐标（相对本栋中心，面阔 x / 进深 z）→ 世界高度 y */
  h: (lx: number, lz: number) => number | null;
  /** 瓦面在面阔方向的最大半宽（含翼角外挑） */
  maxX: number;
  /** 瓦面在进深方向的最大半宽（含出檐 / 翼角） */
  maxY: number;
}

/**
 * 一栋建筑的瓦面高度场（平行式抱厦用，旋转按 0/180° 处理 —— 屋面关于两轴对称，
 * 取 |x|、|z| 即覆盖与 180° 的情况）。
 *
 * 歇山/庑殿有两张网：X 向（前后坡，铺满整个面阔）与 Y 向（两山，只到收山/戗脊）。
 * 两张网重合处真实外皮是**低的那张**（高出的部分已被两山瓦面互裁裁掉）；
 * 只有一张网覆盖的地方直接用那张。与 `ridge-geo.cornerCurveFrom` 的求交口径一致。
 */
export function roofSurface(it: BuildingInstance): RoofSurface | null {
  const b = it.b;
  const pts = getPurlinPos(b);
  const raft = getRafterData(b, pts);
  const rafterPos = resolveDougong(b).extend > 1e-9 ? pts.slice(1) : pts;
  const dim = getTileDim(b);
  const grids = getGridData(b, raft, rafterPos, dim);
  if (!grids.length) return null;
  const idx = grids.map((g) => buildMeshIndex(buildTileMesh(g), g.direction === 'Y' ? 'y' : 'x'));
  const base = it.location[2] + b.platform_height + b.pillar_height;
  let maxX = 0;
  let maxY = 0;
  for (const q of idx) {
    for (let j = 0; j < q.rows; j++)
      for (let i = 0; i < q.cols; i++) {
        const vx = Math.abs(q.V[j][i][0]);
        const vy = Math.abs(q.V[j][i][1]);
        if (vx > maxX) maxX = vx;
        if (vy > maxY) maxY = vy;
      }
  }
  return {
    maxX,
    maxY,
    h(lx, lz) {
      const x = Math.abs(lx);
      const y = Math.abs(lz);
      let z: number | null = null;
      for (const q of idx) {
        const v = meshHeight(q, x, y);
        if (v != null && (z === null || v < z)) z = v;
      }
      return z === null ? null : base + z;
    },
  };
}

/** 折线抽稀（Ramer–Douglas–Peucker，按竖直偏差） */
function simplifyCurve(pts: { x: number; z: number }[], tol: number): { x: number; z: number }[] {
  if (pts.length <= 2) return pts;
  const keep = new Array<boolean>(pts.length).fill(false);
  keep[0] = true;
  keep[pts.length - 1] = true;
  const stack: [number, number][] = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const pa = pts[a];
    const pb = pts[b];
    const dx = pb.x - pa.x;
    const dz = pb.z - pa.z;
    const len = Math.hypot(dx, dz) || 1e-9;
    let maxD = 0;
    let at = -1;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs(dx * (pts[i].z - pa.z) - dz * (pts[i].x - pa.x)) / len;
      if (d > maxD) {
        maxD = d;
        at = i;
      }
    }
    if (at >= 0 && maxD > tol) {
      keep[at] = true;
      stack.push([a, at], [at, b]);
    }
  }
  return pts.filter((_, i) => keep[i]);
}

/**
 * 交集裁剪用的平面（负侧 = 矩形内部，`.intersect` 只挖掉这个交叠区）。
 *
 * 约定：three 的裁剪 shader 是 `if (dot(pos, n) > w) discard`，**丢 n 指向的一侧**，
 * 也就是保留 `n·p + d ≤ 0`。所以每个面写「丢外侧的那半边」，四个面的交集正好是矩形内部。
 */
function rectPlanes(x0: number, x1: number, z0: number, z1: number): ClipPlane[] {
  return [
    { n: [1, 0, 0], d: -x0 }, // 丢 x > x0
    { n: [-1, 0, 0], d: x1 }, // 丢 x < x1
    { n: [0, 0, 1], d: -z0 }, // 丢 z > z0
    { n: [0, 0, -1], d: z1 }, // 丢 z < z1
  ];
}

/**
 * 单刀（勾连搭）。
 *
 * 注意语义与名字相反（历史原因，A/B 实测过：docs/render-ab-*）：
 *  · `keep: 'low'`  → 实际保留 **z ≥ 刀口**（靠近后栋的那半）；
 *  · `keep: 'high'` → 实际保留 **z ≤ 刀口**。
 * three 的裁剪 shader 是「丢掉 n·p + d > 0 的一侧」，两栋各留自己檐口那一半，
 * 裁完的断面在刀口处对齐。
 */
function cutPlane(z: number, keep: 'low' | 'high'): ClipPlane {
  return keep === 'low' ? { n: [0, 0, -1], d: z } : { n: [0, 0, 1], d: -z };
}

/** 檐出 = 檐椽平出 14DK + 飞椽平出 7DK（const.py:242-243） */
const EAVE_DK = 14 + 7;

interface Rect {
  x0: number;
  x1: number;
  z0: number;
  z1: number;
}

/** 实例在**世界**里的平面矩形：柱网外皮（net）与屋面挑出后的（eave） */
function roofRects(it: BuildingInstance): { net: Rect; eave: Rect } {
  const g = getFloorGrid(it.b);
  const eave = EAVE_DK * it.b.DK;
  // 源码只按 0 / 90° 摆抱厦，这里也只处理这两种朝向（转 90° 时面阔进深互换）
  const swap = Math.abs(Math.sin(it.rotation[2])) > 0.5;
  const hx = swap ? g.halfY : g.halfX;
  const hz = swap ? g.halfX : g.halfY;
  const cx = it.location[0];
  const cz = it.location[1];
  return {
    net: { x0: cx - hx, x1: cx + hx, z0: cz - hz, z1: cz + hz },
    eave: { x0: cx - hx - eave, x1: cx + hx + eave, z0: cz - hz - eave, z1: cz + hz + eave },
  };
}

interface Pt {
  /** 世界 z（进深） */
  z: number;
  /** 世界高度 */
  h: number;
}

/**
 * 屋面坡线（半边剖面，脊 → 檐），单位 m、世界坐标。
 *
 * `getPurlinPos` 的 pts 是「+y 半边」：`pts[0]` 在檐口（y=+halfY），
 * 最后一点在脊（y=0），z 相对柱顶。这里镜像出另一半，并把檐端沿坡向
 * 延长一个出檐（檩只到檐檩，屋面还要再挑出 21DK）。
 */
function roofLines(inst: BuildingInstance): { plus: Pt[]; minus: Pt[] } {
  const b = inst.b;
  const pts = getPurlinPos(b);
  /** Blender 里 location = (x, y=进深, z=标高)，three 的 up() 把进深换到 z 轴 */
  const base = inst.location[2] + b.platform_height + b.pillar_height;
  const locZ = inst.location[1];
  const eave = EAVE_DK * b.DK;

  const toPt = (y: number, z: number): Pt => ({ z: locZ + y, h: base + z });
  const raw = pts.map((p) => toPt(p.y, p.z));
  // 脊在最后一个点（y=0），檐在第一个点；折线必须**单调**（脊 → 檐 → 出檐外端点），
  // 否则求交的分段会跨越整条坡（写成「檐→脊→外」时最后一段会横穿回去）。
  const ridge = raw[raw.length - 1];
  const eavePt = raw[0];
  const dy = eavePt.z - ridge.z;
  const dh = eavePt.h - ridge.h;
  const len = Math.hypot(dy, dh) || 1;
  const ext: Pt = { z: eavePt.z + (dy / len) * eave, h: eavePt.h + (dh / len) * eave };

  const plus = [...raw].reverse();
  plus.push(ext);
  const minus = raw.map((p) => ({ z: 2 * locZ - p.z, h: p.h })).reverse();
  minus.push({ z: 2 * locZ - ext.z, h: ext.h });
  return { plus, minus };
}

/** 两折线求交，返回交点 z（取第一个落在两段内的解） */
function intersect(a: Pt[], b: Pt[]): number | null {
  for (let i = 0; i < a.length - 1; i++) {
    const p1 = a[i];
    const p2 = a[i + 1];
    for (let j = 0; j < b.length - 1; j++) {
      const q1 = b[j];
      const q2 = b[j + 1];
      const d1z = p2.z - p1.z;
      const d1h = p2.h - p1.h;
      const d2z = q2.z - q1.z;
      const d2h = q2.h - q1.h;
      const den = d1z * d2h - d1h * d2z;
      if (Math.abs(den) < 1e-9) continue;
      const t = ((q1.z - p1.z) * d2h - (q1.h - p1.h) * d2z) / den;
      const u = ((q1.z - p1.z) * d1h - (q1.h - p1.h) * d1z) / den;
      if (t < -1e-6 || t > 1 + 1e-6 || u < -1e-6 || u > 1 + 1e-6) continue;
      return p1.z + t * d1z;
    }
  }
  return null;
}

/** 折线在给定 z 处的高度（线性插值） */
function heightAt(line: Pt[], z: number): number | null {
  for (let i = 0; i < line.length - 1; i++) {
    const a = line[i];
    const b = line[i + 1];
    const lo = Math.min(a.z, b.z);
    const hi = Math.max(a.z, b.z);
    if (z < lo - 1e-9 || z > hi + 1e-9) continue;
    if (Math.abs(b.z - a.z) < 1e-9) return (a.h + b.h) / 2;
    const t = (z - a.z) / (b.z - a.z);
    return a.h + t * (b.h - a.h);
  }
  return null;
}

/**
 * 平行式抱厦两片瓦面的真实交线 `z = g(x)`（x 为世界坐标，按抱厦中心向两侧采样）。
 *
 * 做法：沿进深逐点比较「抱厦瓦面高度 − 主体瓦面高度」，在上一采样点附近的窗口里
 * 找变号并线性插值（窗口限制避免串到别的坡段上）；两侧向外一路追踪，直到某一侧
 * 不再有交点（抱厦瓦面到边了）。最后 RDP 抽稀成少量折线节点给分段平面裁剪用。
 */
function seamCurve(
  wide: BuildingInstance,
  narrow: BuildingInstance,
  sw: RoofSurface,
  sn: RoofSurface,
  zc: number,
): { x: number; z: number }[] | null {
  const wx0 = wide.location[0];
  const wz0 = wide.location[1];
  const nx0 = narrow.location[0];
  const nz0 = narrow.location[1];
  const hW = (x: number, z: number) => sw.h(x - wx0, z - wz0);
  const hN = (x: number, z: number) => sn.h(x - nx0, z - nz0);
  const WIN = 0.32;
  const DZ = 0.02;
  const searchZ = (x: number, near: number): number | null => {
    let prevD: number | null = null;
    let prevZ = 0;
    let best: number | null = null;
    let bestDist = Infinity;
    for (let z = near - WIN; z <= near + WIN + 1e-9; z += DZ) {
      const a = hN(x, z);
      const m = hW(x, z);
      const d = a == null || m == null ? null : a - m;
      if (d != null && prevD != null && d * prevD < 0) {
        const t = prevD / (prevD - d);
        const zc0 = prevZ + t * (z - prevZ);
        const dist = Math.abs(zc0 - near);
        if (dist < bestDist) {
          bestDist = dist;
          best = zc0;
        }
      }
      prevD = d;
      prevZ = z;
    }
    return best;
  };
  const x0 = nx0;
  const z0 = searchZ(x0, zc);
  if (z0 == null) return null;
  const stepX = 0.1;
  const maxX = sn.maxX + 0.15;
  const raw: { x: number; z: number }[] = [];
  let zp = z0;
  for (let x = x0; x <= x0 + maxX + 1e-9; x += stepX) {
    const z = x === x0 ? z0 : searchZ(x, zp);
    if (z == null) break;
    raw.push({ x, z });
    zp = z;
  }
  const left: { x: number; z: number }[] = [];
  zp = z0;
  for (let x = x0 - stepX; x >= x0 - maxX - 1e-9; x -= stepX) {
    const z = searchZ(x, zp);
    if (z == null) break;
    left.push({ x, z });
    zp = z;
  }
  left.reverse();
  const pts = [...left, ...raw];
  if (pts.length < 2) return null;
  let tol = 0.02;
  let simp = simplifyCurve(pts, tol);
  while (simp.length - 1 > 10 && tol < 0.2) {
    tol *= 1.8;
    simp = simplifyCurve(pts, tol);
  }
  if (simp.length - 1 > 10) {
    const stride = Math.ceil((simp.length - 1) / 10);
    simp = simp.filter((_, i) => i === 0 || i === simp.length - 1 || i % stride === 0);
  }
  return simp;
}

/** 实例的瓦面高度场（世界坐标）：把世界点按实例朝向换到局部 (面阔, 进深) 再查网格 */
function worldHeightFn(
  it: BuildingInstance,
  surf: RoofSurface,
): (x: number, z: number) => number | null {
  const th = it.rotation[2];
  const ux = Math.cos(th);
  const uz = -Math.sin(th);
  const vx = Math.sin(th);
  const vz = Math.cos(th);
  const cx = it.location[0];
  const cz = it.location[1];
  return (x, z) => {
    const dx = x - cx;
    const dz = z - cz;
    return surf.h(dx * ux + dz * uz, dx * vx + dz * vz);
  };
}

interface ButtSeam {
  /** 两片瓦面真实交线在平面上的投影（世界 x/z，按 x 升序给着色器分段用） */
  pts: { x: number; z: number }[];
  /** P 的局部 x 正(+1)/负(-1)端贴着 M */
  sigma: 1 | -1;
}

/**
 * 「端部贴檐」型拼接的真实交线 —— 工字顶的穿廊端头贴在前/后殿的长檐上。
 *
 * 与平行式抱厦（两条长檐并排对缝，缝在中部近似一条 z 直线）不同：
 * 穿廊端头是它的歇山山面（撒头坡 + 翼角），从脊端往檐口越走越低，扎进大殿的
 * 长坡里；两片屋面的交线在平面上是一条**折线**：中间贴着大殿檐柱线（z≈±7.02），
 * 两侧随穿廊举架 / 翼角甩开、最后收到大殿檐口边缘（|x|≈±4.4）。
 *
 * 做法：在穿廊自己的坐标系里，沿「面阔」轴 s 从穿廊中心向大殿扫，逐列（w = 沿
 * 进深 / 宽度方向）比较 `hP − hM`，取第一个「穿廊高 → 大殿高」的过零点 s*(w)，
 * 再换回世界 x/z。只认上包络：过零点一侧穿廊高（留穿廊、裁大殿），另一侧大殿高
 * （留大殿、裁穿廊），与平行式抱厦的 seamCurve 同一套原理，但不用假设同朝向。
 */
function buttSeamCurve(
  P: BuildingInstance,
  hP: (x: number, z: number) => number | null,
  M: BuildingInstance,
  hM: (x: number, z: number) => number | null,
  maxW: number,
): ButtSeam | null {
  const th = P.rotation[2];
  const ux = Math.cos(th);
  const uz = -Math.sin(th);
  const vx = Math.sin(th);
  const vz = Math.cos(th);
  const px = P.location[0];
  const pz = P.location[1];
  const alongU = (M.location[0] - px) * ux + (M.location[1] - pz) * uz;
  if (Math.abs(alongU) < 1e-3) return null;
  const sigma = (alongU > 0 ? 1 : -1) as 1 | -1;
  /** 穿廊端柱线到自身的距离：缝落在端柱线 ± 一个小窗口内 */
  const sEnd = getFloorGrid(P.b).halfX;
  const at = (s: number, w: number): [number, number] => [
    px + sigma * s * ux + w * vx,
    pz + sigma * s * uz + w * vz,
  ];
  const dAt = (s: number, w: number): number | null => {
    const [x, z] = at(s, w);
    const a = hP(x, z);
    const m = hM(x, z);
    return a == null || m == null ? null : a - m;
  };
  /** 沿 s 从穿廊侧向主体扫，取第一个 +（穿廊高）→ −（大殿高）过零点（0.02 m 精度） */
  const crossAt = (w: number, center: number, win: number): number | null => {
    const step = 0.02;
    let prevD: number | null = null;
    let prevS = 0;
    for (let s = Math.max(0.2, center - win); s <= center + win + 1e-9; s += step) {
      const d = dAt(s, w);
      if (prevD != null && d != null) {
        if (prevD > 0 && d <= 0) return prevS + (s - prevS) * (prevD / (prevD - d));
        if (prevD <= 0 && d > 0) return null; // 已在大殿一侧，后面不再有正→负交线
      }
      if (d != null) {
        prevD = d;
        prevS = s;
      }
    }
    return null;
  };
  const s0 = crossAt(0, sEnd, 2.4);
  if (s0 == null) return null;
  const trace = (dir: 1 | -1): { w: number; s: number }[] => {
    const out: { w: number; s: number }[] = [];
    let prev = s0;
    let miss = 0;
    const steps = Math.ceil(maxW / 0.1);
    for (let k = 1; k <= steps; k++) {
      const w = dir * k * 0.1;
      let s = crossAt(w, prev, 0.5);
      if (s == null) s = crossAt(w, sEnd, 2.4);
      if (s == null) {
        if (++miss >= 3) break;
        continue;
      }
      miss = 0;
      out.push({ w, s });
      prev = s;
    }
    return out;
  };
  const right = trace(1);
  const left = trace(-1).reverse();
  const all = [...left, { w: 0, s: s0 }, ...right];
  if (all.length < 3) return null;
  const pts = all.map(({ w, s }) => {
    const [x, z] = at(s, w);
    return { x, z };
  });
  return { pts, sigma };
}

/**
 * 把平面折线（交线投影，x 为参数、z = g(x)）变成一串竖直切平面的 `intersect` 区域。
 *
 * 每段 [a, b] 一个 3 面区域：x ∈ [a.x−ε, b.x+ε] ∩ (z < g(x) 或 z > g(x))，
 * 与平行式抱厦分段裁剪同一口径。
 * `keepRidge` 默认 true = 瓦面照裁、屋脊不裁（平行式抱厦的垂脊要整条没入主体瓦面）；
 * 工字顶穿廊传 false：穿廊山面脊件比大殿瓦面高，不裁会整条压在殿瓦上（用户反馈）。
 */
function pushSeamRegions(
  cuts: (ClipRegion[] | null)[],
  idx: number,
  curve: { x: number; z: number }[],
  discardBelow: boolean,
  maxSegs: number,
  keepRidge = true,
  target?: 'tile' | 'ridge',
) {
  const sorted = [...curve].sort((a, b) => a.x - b.x);
  const pts: { x: number; z: number }[] = [];
  for (const p of sorted) {
    if (pts.length && p.x - pts[pts.length - 1].x < 1e-3) continue;
    pts.push(p);
  }
  if (pts.length < 2) return;
  let tol = 0.015;
  let simp = simplifyCurve(pts, tol);
  while (simp.length - 1 > maxSegs && tol < 0.3) {
    tol *= 1.7;
    simp = simplifyCurve(pts, tol);
  }
  if (simp.length - 1 > maxSegs) {
    const stride = Math.ceil((simp.length - 1) / maxSegs);
    simp = simp.filter((_, i) => i === 0 || i === simp.length - 1 || i % stride === 0);
  }
  const arr = cuts[idx] ?? [];
  const EPS_X = 0.01;
  for (let k = 0; k < simp.length - 1; k++) {
    const a = simp[k];
    const b = simp[k + 1];
    if (b.x - a.x < 1e-5) continue;
    const m = (b.z - a.z) / (b.x - a.x);
    const c = a.z - m * a.x;
    arr.push({
      mode: 'intersect',
      scope: 'roof',
      ...(keepRidge ? { keepRidge: true } : {}),
      ...(target ? { target } : {}),
      planes: [
        { n: [1, 0, 0], d: EPS_X - a.x }, // x > a.x − ε
        { n: [-1, 0, 0], d: b.x + EPS_X }, // x < b.x + ε
        discardBelow
          ? { n: [m, 0, -1], d: c } // z < m·x + c
          : { n: [-m, 0, 1], d: -c }, // z > m·x + c
      ],
    });
  }
  cuts[idx] = arr;
}

/**
 * 计算组合里每个实例的裁剪区域（没有则 null）。
 *
 * 两类：
 *  1. **勾连搭**（`__unionGoulianda`）：前后平行、面阔有重叠的一对，前栋裁后坡、
 *     后栋裁前坡 —— 一刀平面，`mode: 'union'`。
 *  2. **十字 / 抱厦交叉**（`__union_X_Cross` / `__union_T_Cross`）：同一中心、薄而长的
 *     「屋面条」从主建筑中间穿过（四出抱厦的两条抱厦就是 39 m 长的面条屋），
 *     源码用 bool 棱柱把它挖成四个短抱厦。这里换成「主建筑柱网矩形内整段挖掉」
 *     （`mode: 'intersect'`）：切口落在主建筑檐檩线上，外面正好是抱厦该有的长度，
 *     切口被主檐压住看不见。
 */
export interface SpliceResult {
  cuts: (ClipRegion[] | null)[];
  /** 每个实例需要隐藏的内部斗拱（规则为局部坐标，见 DgMask） */
  dgMasks: (DgMask | null)[];
}

/** 只要裁剪区域的旧入口（校验脚本用） */
export function computeSpliceCuts(insts: BuildingInstance[]): (ClipRegion[] | null)[] {
  return computeSplice(insts).cuts;
}

export function computeSplice(insts: BuildingInstance[]): SpliceResult {
  const cuts: (ClipRegion[] | null)[] = insts.map(() => null);
  const dgMasks: (DgMask | null)[] = insts.map(() => null);
  /** 瓦面高度场按实例缓存（同一栋会被多个拼接对用到，避免重复建网格索引） */
  const surfCache = new Map<BuildingInstance, RoofSurface | null>();
  const surfaceOf = (it: BuildingInstance): RoofSurface | null => {
    if (!surfCache.has(it)) surfCache.set(it, roofSurface(it));
    return surfCache.get(it)!;
  };
  const pushPlane = (i: number, p: ClipPlane) => {
    const arr = cuts[i] ?? [];
    let reg = arr.find((r) => r.mode === 'union');
    if (!reg) {
      reg = { mode: 'union', planes: [] };
      arr.push(reg);
    }
    reg.planes.push(p);
    cuts[i] = arr;
  };

  /** 只有真正出屋面的实例参与（台明/平坐/纯柱网不算） */
  const roofIdx = insts
    .map((it, i) => ({ it, i }))
    .filter(({ it }) => {
      if (it.b.combo_type === 'combo_terrace') return false;
      if (it.b.roof_style === 9) return false;
      return !!(it.b.is_showBeam || it.b.is_showRafter || it.b.is_showTiles);
    });

  for (let a = 0; a < roofIdx.length; a++) {
    for (let b = a + 1; b < roofIdx.length; b++) {
      const A = roofIdx[a];
      const B = roofIdx[b];
      // 上下叠层（楼阁 / 重檐）不是勾连搭：标高差不能太大
      if (Math.abs(A.it.location[2] - B.it.location[2]) > 0.5) continue;
      // 必须同向平行（十字歇山 / 抱厦是转 90° 的）
      const ra = A.it.rotation[2];
      const rb = B.it.rotation[2];
      if (Math.abs(Math.sin(ra - rb)) > 0.05) continue;
      if (Math.abs(A.it.location[0] - B.it.location[0]) > 0.6) continue;
      const front = A.it.location[1] <= B.it.location[1] ? A : B;
      const back = front === A ? B : A;
      const gap = back.it.location[1] - front.it.location[1];
      if (gap < 0.2) continue;
      /**
       * 只认「进深方向上真的挨着」的一对。上下叠层的楼阁（塔各层 location 差 12 m）
       * 也会被当成前后排，这里用两栋进深之和的一半 + 出檐做上限过滤。
       */
      const depth = (it: BuildingInstance) => 2 * getFloorGrid(it.b).halfY + 2 * EAVE_DK * it.b.DK;
      if (gap > (depth(front.it) + depth(back.it)) / 2) continue;

      // 面阔要重叠（勾连搭要求平行且面阔相等）
      const ax0 = Math.min(...front.it.netX) + front.it.location[0];
      const ax1 = Math.max(...front.it.netX) + front.it.location[0];
      const bx0 = Math.min(...back.it.netX) + back.it.location[0];
      const bx1 = Math.max(...back.it.netX) + back.it.location[0];
      if (Math.min(ax1, bx1) - Math.max(ax0, bx0) < 0.3) continue;

      const la = roofLines(front.it);
      const lb = roofLines(back.it);
      // 前栋的后坡（+z 侧）与后栋的前坡（-z 侧）
      const zc = intersect(la.plus, lb.minus);
      if (zc == null) continue;
      // 交点要真的落在两栋之间（排除坡线在自身脊/檐处自交）
      if (zc <= front.it.location[1] + 0.4 || zc >= back.it.location[1] - 0.4) continue;

      /**
       * 切口两侧的屋面高度必须接近：平面裁剪是「各裁一半」，若两栋檐高/坡度差太多，
       * 裁完两边的断面不在同一高度 —— 中间会漏一条缝（三卷勾连搭就踩这个）。
       * 源码用布尔求交，交线天然对齐；这里用高度差兜底，差太多就不裁。
       */
      const hA = heightAt(la.plus, zc);
      const hB = heightAt(lb.minus, zc);
      if (hA == null || hB == null || Math.abs(hA - hB) > 0.12) continue;

      const hxFront = getFloorGrid(front.it.b).halfX;
      const hxBack = getFloorGrid(back.it.b).halfX;
      const hxNarrow = Math.min(hxFront, hxBack);
      const hxWide = Math.max(hxFront, hxBack);
      if (hxNarrow < hxWide * 0.85) {
        /**
         * 平行式抱厦（窄抱厦贴在宽主体一侧），不是等宽勾连搭：
         *  · 抱厦裁掉插进主体的后半（沿两面真实交线，见下方 `seamCurve`），
         *  · 主体只裁被抱厦屋面盖住的那块（交线之前），两侧边间檐口要保留 ——
         *    否则主体整条前檐都被切掉，抱厦宽度之外露出大洞（瓦面覆盖不全）；
         *  · 交线在翼角段是弯的：抱厦翼角起翘使其先抬高、过戗脊后沿山面陡降，
         *    所以用分段平面（每个 `intersect` 区域 = x 区间 ∩ 单侧斜面）贴着 g(x) 切，
         *    而不是一刀水平面。
         */
        const narrow = hxFront <= hxBack ? front.it : back.it;
        const wide = narrow === front.it ? back.it : front.it;
        const narrowIdx = narrow === front.it ? front.i : back.i;
        const wideIdx = wide === front.it ? front.i : back.i;
        const th = wide.rotation[2];
        /** 局部 x（面阔）/ y（进深）在世界 xz 里的方向 */
        const ux = Math.cos(th);
        const uz = -Math.sin(th);
        const vx = Math.sin(th);
        const vz = Math.cos(th);
        const dx = narrow.location[0] - wide.location[0];
        const dz = narrow.location[1] - wide.location[1];
        const offsetU = dx * ux + dz * uz;
        const cu = wide.location[0] * ux + wide.location[1] * uz;
        const isFrontNarrow = narrow === front.it;
        const isFrontWide = wide === front.it;
        // 前栋保留 z ≤ zc（丢 z > zc）；后栋保留 z ≥ zc（丢 z < zc）
        const dropAbove = (zc0: number): ClipPlane => ({ n: [0, 0, 1], d: -zc0 });
        const dropBelow = (zc0: number): ClipPlane => ({ n: [0, 0, -1], d: zc0 });
        /**
         * 真实交线 z = g(x)：抱厦翼角起翘 + 戗脊让缝在侧边呈曲线（中部平、翼角处先抬后陡降），
         * 用一个水平面切会在翼角段把主体瓦面切出缺口或让抱厦瓦面露在主体瓦面上。
         * 沿抱厦瓦面宽度逐列采样两片瓦面的交线，分段平面沿 g(x) 切：
         *  · 抱厦（前栋）丢 z > g(x)（后坡插进主体那半），主体丢 z < g(x)；
         *  · 后栋抱厦反过来。
         * 交线以外（抱厦瓦面宽度之外）不裁 —— 主体边间前檐保留，主体在那里本来就高于抱厦。
         */
        const sw = surfaceOf(wide);
        const sn = surfaceOf(narrow);
        const curve = sw && sn ? seamCurve(wide, narrow, sw, sn, zc) : null;
        if (curve && curve.length >= 2) {
          const addSegments = (idx: number, discardBelow: boolean) => {
            const arr = cuts[idx] ?? [];
            const EPS_X = 0.01;
            for (let k = 0; k < curve.length - 1; k++) {
              const a = curve[k];
              const b = curve[k + 1];
              if (b.x - a.x < 1e-6) continue;
              const m = (b.z - a.z) / (b.x - a.x);
              const c = a.z - m * a.x;
              arr.push({
                mode: 'intersect',
                scope: 'roof',
                keepRidge: true,
                planes: [
                  { n: [1, 0, 0], d: EPS_X - a.x }, // x > a.x − ε
                  { n: [-1, 0, 0], d: b.x + EPS_X }, // x < b.x + ε
                  discardBelow
                    ? { n: [m, 0, -1], d: c } // z < m·x + c
                    : { n: [-m, 0, 1], d: -c }, // z > m·x + c
                ],
              });
            }
            cuts[idx] = arr;
          };
          if (isFrontNarrow) {
            addSegments(narrowIdx, false);
            addSegments(wideIdx, true);
          } else {
            addSegments(narrowIdx, true);
            addSegments(wideIdx, false);
          }
        } else {
          // 拿不到瓦面网格（未显示瓦作等）时退回水平面 + 面阔带
          const halfW = roofHalfX(narrow);
          const t0 = cu + offsetU - halfW;
          const t1 = cu + offsetU + halfW;
          cuts[narrowIdx] = [
            ...(cuts[narrowIdx] ?? []),
            {
              mode: 'intersect',
              scope: 'roof',
              keepRidge: true,
              planes: [isFrontNarrow ? dropAbove(zc) : dropBelow(zc)],
            },
          ];
          cuts[wideIdx] = [
            ...(cuts[wideIdx] ?? []),
            {
              mode: 'intersect',
              scope: 'roof',
              keepRidge: true,
              planes: [
                { n: [ux, 0, uz], d: -t0 }, // t > t0
                { n: [-ux, 0, -uz], d: t1 }, // t < t1
                isFrontWide ? dropAbove(zc) : dropBelow(zc),
              ],
            },
          ];
        }
        // 共用柱列线上的两排斗拱都藏在接缝里：抱厦只隐藏贴主体那一排（后檐檐列线），
        // 两山面的斗拱（含后角角科）留在外圈可见；主体那一侧只隐藏抱厦面阔覆盖的区间
        // （边间檐口下那排照常保留）。
        // dx/dz = 抱厦 − 主体；抱厦→主体要取反，主体→抱厦就是它本身
        const sideWide = (Math.sign(dx * vx + dz * vz) || 1) as 1 | -1; // 主体 → 抱厦 的局部 y 侧
        const sideNarrow = (Math.sign(-dx * vx - dz * vz) || 1) as 1 | -1; // 抱厦 → 主体 的局部 y 侧
        const nNetX = narrow.netX?.length ? narrow.netX : getFloorGrid(narrow.b).netX;
        const dgT0 = offsetU + Math.min(...nNetX);
        const dgT1 = offsetU + Math.max(...nNetX);
        /**
         * 抱厦：贴主体那一排的斗拱（后檐柱头科 / 平身科 / 角科）整排隐藏；
         * 窗口把两山面（x = ±柱网半宽，含后角角科）排除在外 —— 它们属于抱厦外圈，
         * 之前按「整侧 y」一刀切把两山后半段 3 攒平身科 + 后角角科也藏了（每侧缺 4 攒）。
         * `panel: true` 让通长枋 / 平板枋仍按整侧收掉（后檐整根埋在接缝里）。
         */
        const nHalfX = Math.max(...nNetX.map(Math.abs));
        dgMasks[narrowIdx] = {
          rules: [
            {
              axis: 'y',
              side: sideNarrow,
              window: { axis: 'x', min: -nHalfX + 1e-3, max: nHalfX - 1e-3 },
              panel: true,
            },
          ],
        };
        // 内部斗拱的范围按**柱网**界定，不是出檐/瓦面：只隐藏落在抱厦柱网
        // 面阔区间内的那几朵；抱厦柱网之外的边间前檐檐口仍在，那几朵照常保留。
        dgMasks[wideIdx] = {
          rules: [
            {
              axis: 'y',
              side: sideWide,
              window: { axis: 'x', min: dgT0, max: dgT1 },
            },
          ],
        };
      } else {
        pushPlane(front.i, cutPlane(zc, 'low'));
        pushPlane(back.i, cutPlane(zc, 'high'));
      }
    }
  }

  /**
   * ---- 十字 / 丁字抱厦（`__union_X_Cross` / `__union_T_Cross`） -------------
   *
   * 源码做的是**双向布尔**：
   *  · 抱厦瓦面 INTERSECT 裁剪体 → 抱厦插进主建筑里面的那段被切掉；
   *  · 主建筑瓦面 DIFFERENCE 裁剪体 → 主檐被抱厦捅穿的地方挖出缺口。
   * 裁剪体本身是「两片屋面交线在平面上的投影，向外 45° 张开，再沿 -Z 挤出」，
   * 也就是**竖向棱柱**。上一次只按柱网矩形挖掉了抱厦中段（正好埋在主体屋面上方，
   * 画面上零像素变化 —— A/B 实测 0/981000），主檐缺口没做，所以看着没裁。
   *
   * 这里换成**三维楔形**（凸区域，落在里面就丢）：
   *  · 抱厦侧：{抱厦带} ∩ {在主建筑柱网以内} ∩ {高于主建筑屋面} —— 切出来的边
   *    正好是两片屋面的交线（斜的），和源码布尔完全一致；
   *  · 主建筑侧：{抱厦带} ∩ {低于抱厦屋面} —— 把被抱厦罩住的那块主檐挖掉，
   *    抱厦的脊/山花才能从缺口里冒出来。
   */
  const planOf = (it: BuildingInstance) => {
    const g = getFloorGrid(it.b);
    const th = it.rotation[2];
    return {
      cx: it.location[0],
      cz: it.location[1],
      /** 面阔方向（世界 xz 单位向量）：局部 x → (cosθ, −sinθ) */
      u: [Math.cos(th), -Math.sin(th)] as [number, number],
      /** 进深方向：局部 z → (sinθ, cosθ) */
      v: [Math.sin(th), Math.cos(th)] as [number, number],
      halfU: g.halfX,
      halfV: g.halfY,
      eave: EAVE_DK * it.b.DK,
      base: it.location[2] + it.b.platform_height + it.b.pillar_height,
    };
  };

  /** 举架剖面（世界高度）：从檐（t 大）到顶（t 小），t 为距本栋中心的距离 */
  const slopeOf = (it: BuildingInstance, axis: 'u' | 'v') => {
    const p = planOf(it);
    const pts = getPurlinPos(it.b);
    const scale = axis === 'u' ? p.halfU / (p.halfV || 1) : 1;
    return pts.map((q) => ({ t: q.y * scale, h: p.base + q.z }));
  };

  /** 竖直半空间：沿 d 的坐标 t = d·(p − c)。sign=+1 丢 t > t0，-1 丢 t < t0 */
  const planeT = (d: [number, number], sign: 1 | -1, t0: number): ClipPlane => ({
    n: [d[0] * sign, 0, d[1] * sign],
    d: -t0 * sign,
  });
  /** 斜面：丢「高于 y = a + b·t」的一侧（t 沿 d） */
  const above = (d: [number, number], b: number, a: number): ClipPlane => ({
    n: [-b * d[0], 1, -b * d[1]],
    d: -a,
  });
  /** 斜面：丢「低于 y = a + b·t」的一侧 */
  const below = (d: [number, number], b: number, a: number): ClipPlane => ({
    n: [b * d[0], -1, b * d[1]],
    d: a,
  });

  /**
   * 一段剖面 → 楔形（抱厦与主檐互相插进去的那一块）。
   *
   * 两片屋面相交，唯一自洽的做法是「保留上包络」：每个点只留高的那片，
   * 低的那片丢掉（它被盖住了 / 本来就不该存在）。
   *  · 抱厦：丢「**低于**主檐屋面」的那半 —— `drop: 'below'`；
   *  · 主檐：丢「**低于**抱厦屋面」的那半 —— 同样是 `'below'`。
   * 两侧必须都丢低侧，缺口和补面才会严丝合缝。一旦一侧丢了高侧，
   * 那个位置两边一起消失 —— 直接是个看得到天的洞（工字顶就栽在这）。
   */
  const wedge = (
    d: [number, number],
    w: number,
    t0: number,
    t1: number,
    b: number,
    a: number,
    scope: 'roof' | 'base',
    drop: 'above' | 'below',
  ): ClipRegion => {
    const px = -d[1];
    const pz = d[0];
    // 剖面是「檐→顶」给的（t 由大到小），这里统一成 tLo < tHi，
    // 否则 {t ≥ t0} ∩ {t ≤ t1} 直接是空集（工字顶穿廊就栽在这）。
    const tLo = Math.min(t0, t1);
    const tHi = Math.max(t0, t1);
    return {
      mode: 'intersect',
      scope,
      planes: [
        planeT(d, 1, tLo), // t > tLo
        planeT(d, -1, tHi), // t < tHi
        { n: [px, 0, pz], d: w }, // q·p > −w
        { n: [-px, 0, -pz], d: w }, // q·p < w
        drop === 'above' ? above(d, b, a) : below(d, b, a),
      ],
    };
  };

  for (let ia = 0; ia < roofIdx.length; ia++) {
    for (let ib = 0; ib < roofIdx.length; ib++) {
      if (ia === ib) continue;
      const P = roofIdx[ia].it; // 抱厦 / 穿廊
      const M = roofIdx[ib].it; // 主体
      if (Math.abs(P.location[2] - M.location[2]) > 0.5) continue;
      const pp = planOf(P);
      const pm = planOf(M);
      // 主体必须是「团块」，不能本身是面条屋（两条面条互相命中时挡在这里）
      const mU = 2 * pm.halfU;
      const mV = 2 * pm.halfV;
      if (Math.min(mU, mV) < Math.max(mU, mV) * 0.32) continue;
      // 抱厦必须比主体窄得多（横穿方向的半宽）
      if (2 * pp.halfV > 0.7 * Math.min(mU, mV)) continue;
      // 中心横穿方向偏移不能太大（四出抱厦 / 工字顶 都是居中）
      const perpOf = (d: [number, number]): [number, number] => [-d[1], d[0]];

      /**
       * ---- 端部贴檐型（工字顶的穿廊）：沿真实瓦面交线裁剪 + 内部斗拱隐藏 ----
       *
       * 穿廊 P（窄长条）的面阔方向垂直于大殿 M 的面阔方向，端柱线正好贴在
       * M 的长檐柱网线上（工字顶：`|中心距| == M.halfV + P.halfU`，穿廊端
       * z=±7.04 与前后殿檐柱线重合）。原来的楔形法用「穿廊脊→檐割线」
       * 一条直线当屋面，没有进深变化：大殿檐口内侧被多切（和穿廊侧一起
       * 丢 → 屋面上留洞），穿廊翼角段又切不到。这里改用两片真实瓦面网格
       * 求交线 z=g(x)（`buttSeamCurve`），和**平行式抱厦**一样分段竖直切：
       *   · 穿廊：丢交线以里（插进大殿、比大殿低）的那半；
       *   · 大殿：丢交线以外（被穿廊盖住、比穿廊低）的那半；
       * 两侧共用同一条曲线、严格互补，既不留洞也不叠面。屋脊不设 `keepRidge`：
       * 工字顶的穿廊山面脊件比大殿瓦面高，豁免会整条留在殿瓦上（用户反馈），
       * 所以垂脊/戗脊/走兽/博脊随瓦面一起按同一交线裁掉。
       *
       * 内部斗拱（共用柱列线两排打架）：
       *   · 穿廊贴大殿的那个山面：整排隐藏，但保留两角角科（外圈转角仍要）；
       *     隐藏窗口按**柱网** `±max|netY|` 把角列线排除在外；
       *   · 大殿贴穿廊那排檐口：只隐藏穿廊柱网（进深 netY）区间内的几攒，
       *     两边间檐口照常保留。
       */
      if (Math.abs(pp.u[0] * pm.u[0] + pp.u[1] * pm.u[1]) < 0.25) {
        const cxP = pp.cx - pm.cx;
        const czP = pp.cz - pm.cz;
        const alongMu = cxP * pm.u[0] + czP * pm.u[1];
        const alongMv = cxP * pm.v[0] + czP * pm.v[1];
        const abuts = Math.abs(Math.abs(alongMv) - (pm.halfV + pp.halfU)) < 0.6;
        if (abuts && Math.abs(alongMu) < 1.0) {
          const pIdx = roofIdx[ia].i;
          const mIdx = roofIdx[ib].i;
          const addRule = (idx: number, rule: DgMaskRule) => {
            const cur = dgMasks[idx];
            dgMasks[idx] = cur ? { rules: [...cur.rules, rule] } : { rules: [rule] };
          };
          // 穿廊端别（局部 x 符号）：由自身中心指向大殿中心，投到穿廊面阔轴
          const towardMx = -cxP * pp.u[0] - czP * pp.u[1];
          const sideP = (Math.sign(towardMx) || 1) as 1 | -1;
          const netYP = P.netY?.length ? P.netY : getFloorGrid(P.b).netY;
          const yMaxP = Math.max(...netYP.map(Math.abs));
          addRule(pIdx, {
            axis: 'x',
            side: sideP,
            window: { axis: 'y', min: -yMaxP + 1e-3, max: yMaxP - 1e-3 },
            panel: true,
          });
          // 大殿贴穿廊那一排：局部 y 侧 + 穿廊柱网在面阔方向的窗口
          const vM: [number, number] = pm.v;
          const sideM = (Math.sign(cxP * vM[0] + czP * vM[1]) || 1) as 1 | -1;
          const vP: [number, number] = pp.v;
          const pOnU = vP[0] * pm.u[0] + vP[1] * pm.u[1]; // ±1：穿廊进深轴 → 大殿面阔轴
          const xs = netYP.map((w) => alongMu + w * pOnU);
          addRule(mIdx, {
            axis: 'y',
            side: sideM,
            window: { axis: 'x', min: Math.min(...xs), max: Math.max(...xs) },
          });
          const sp = surfaceOf(P);
          const sm = surfaceOf(M);
          if (sp && sm) {
            const hP = worldHeightFn(P, sp);
            const hM = worldHeightFn(M, sm);
            const seam = buttSeamCurve(P, hP, M, hM, sp.maxY + 0.25);
            if (seam && seam.pts.length >= 3) {
              // 丢「朝大殿」那侧：沿 P 面阔 σ 方向的 z 分量决定是 z<g 还是 z>g
              const dirZ = seam.sigma * pp.u[1];
              const discardBelowP = dirZ < 0;
              const maxW = sp.maxY + 0.25;
              const sorted = [...seam.pts].sort((a, b) => a.x - b.x);
              const zL = sorted[0].z;
              const zR = sorted[sorted.length - 1].z;
              /**
               * 交线追踪在中段走完（约 x=±4.2）后，穿廊翼角（x 到 ±4.76 的
               * 翼角外挑）仍在范围内。翼角整块都在大殿屋面覆盖区内，若不管
               * 会从檐下伸进殿内（用户「穿廊的翼角伸进正殿部分没有被切除」）。
               * 把穿廊侧交线两端沿 x 平推到翼角外缘（同 z 边界）—— 整块切掉；
               * 大殿侧不动（那里本来就不是穿廊盖住大殿）。
               */
              pushSeamRegions(
                cuts,
                pIdx,
                [{ x: -maxW, z: zL }, ...sorted, { x: maxW, z: zR }],
                discardBelowP,
                12,
                false,
                'tile',
              );
              // 大殿贴穿廊那排：瓦面/木构/屋脊都按瓦面交线裁（殿本身没有脊件落在窗口内）。
              pushSeamRegions(cuts, mIdx, sorted, !discardBelowP, 10, false);

              /**
               * 屋脊（穿廊两山垂脊/戗脊/走兽）：不能和瓦面共用交线 ——
               * 瓦面交线处垂脊还高出瓦面一个脊高，直接切会在瓦面上方拦腰截断
               * （用户「两山面的垂脊被切割一半，不合理、不好看」）。
               *
               * 把穿廊瓦面抬一个脊高再与大殿瓦面求交（`hP + ridgeH = hM`）：
               * 切点落在殿瓦之下，脊件末段被殿瓦盖住、看起来是自然没入殿瓦。
               * 殿瓦不动。抬升量取资产脊筒高度最大值，保证切口断面全在殿瓦下。
               * 翼角段仍按瓦面交线的边界平推切净（别让翼角脊兽留在殿里）。
               */
              /**
               * 抬升量必须盖住「脊筒 + 走兽/垂兽」全高：翼角戗脊 + 7 只走兽的
               * 实测顶点最高高出本栋瓦面 1.43 m（脊筒顶约 0.98、走兽顶 1.4+），
               * 只抬 `ridge*Height`（≈0.5~0.7）会在殿瓦上方把走兽/戗脊从半腰切
               * 出一截悬空断面。取脊顶高 + 0.55（≈1.53）留余量，整段切口都在
               * 殿瓦之下。
               */
              const dimP = getTileDim(P.b);
              const ridgeH =
                Math.max(
                  dimP.ridgeFrontHeight,
                  dimP.ridgeBackHeight,
                  dimP.ridgeEndHeight,
                  dimP.ridgeTopHeight,
                ) + 0.55;
              const ridgeCurve = buttSeamCurve(
                P,
                (x, z) => {
                  const v = hP(x, z);
                  return v == null ? null : v + ridgeH;
                },
                M,
                hM,
                maxW,
              );
              if (ridgeCurve && ridgeCurve.pts.length >= 3) {
                const rs = [...ridgeCurve.pts].sort((a, b) => a.x - b.x);
                pushSeamRegions(
                  cuts,
                  pIdx,
                  [{ x: -maxW, z: zL }, ...rs, { x: maxW, z: zR }],
                  discardBelowP,
                  12,
                  false,
                  'ridge',
                );
              } else {
                // 求不到脊顶交线时退化为与瓦面同线（至少不把脊留在殿里）
                pushSeamRegions(
                  cuts,
                  pIdx,
                  [{ x: -maxW, z: zL }, ...sorted, { x: maxW, z: zR }],
                  discardBelowP,
                  12,
                  false,
                  'ridge',
                );
              }
              continue;
            }
          }
        }
      }

      const profP = slopeOf(P, 'v');
      const hRidge = Math.max(...profP.map((q) => q.h));
      const hEaveP = Math.min(...profP.map((q) => q.h));
      const w = pp.halfV + pp.eave;
      /** 抱厦横坡（脊→檐的割线斜率） */
      const sP = pp.halfV > 0.5 ? (hRidge - hEaveP) / pp.halfV : 0;

      for (const sign of [1, -1] as const) {
        const d: [number, number] = [pp.u[0] * sign, pp.u[1] * sign];
        const perp = perpOf(d);
        /**
         * 两套坐标要分清：`prof` 的 t 是**相对主体中心**量的，平面却钉在世界坐标上，
         * 必须把主体中心在 d / perp 上的投影加回去。四出抱厦主体在原点，漏加也看不出；
         * 工字顶前殿在 z=−13.38、后殿在 z=+11.26，漏加就整体偏 13 m、区域全落在屋外（空裁）。
         */
        const tc = (t: number) => t + d[0] * pm.cx + d[1] * pm.cz;
        /** 主体中心在 d 上的投影（`above` 的截距也要跟着它平移） */
        const tc0 = d[0] * pm.cx + d[1] * pm.cz;
        /** 横穿带的零点取抱厦自身中心，不能假定主客体都压在原点 */
        const pc = perp[0] * pp.cx + perp[1] * pp.cz;
        const tEnd = (pp.cx - pm.cx) * d[0] + (pp.cz - pm.cz) * d[1] + pp.halfU;
        const alongM = Math.abs(d[0] * pm.u[0] + d[1] * pm.u[1]) > 0.5;
        const tHalfM = alongM ? pm.halfU : pm.halfV;
        // 抱厦末端要真的插进主体柱网（贴边也算）
        if (tEnd < tHalfM + 0.25) continue;
        // 横穿方向要对得上
        const off = Math.abs((pp.cx - pm.cx) * perp[0] + (pp.cz - pm.cz) * perp[1]);
        if (off > 1.2) continue;

        const prof = slopeOf(M, alongM ? 'u' : 'v');

        /** 抱厦侧：主檐柱网以内 + 高于主檐屋面 → 丢（切口 = 两片屋面交线） */
        const porchRegs: ClipRegion[] = [];
        // 剖面分段太多时抽稀到 3 段，避免着色器里塞几十个 if
        const step = Math.max(1, Math.ceil((prof.length - 1) / 3));
        for (let i = 0; i < prof.length - 1; i += step) {
          const p0 = prof[i];
          const p1 = prof[Math.min(i + step, prof.length - 1)];
          if (p0.t - p1.t < 0.05) continue;
          if (p1.h > hRidge + 0.3) continue; // 高于抱厦脊的部分不会相交
          const b = (p1.h - p0.h) / (p1.t - p0.t);
          // y = a + b·t 里的 t 是相对主体中心的，换成世界 t 要把截距挪 −b·tc0
          const a = p0.h - b * p0.t - b * tc0;
          // 抱厦丢「低于主檐屋面」的那半：埋在主体里的部分
          porchRegs.push(wedge(d, w, tc(p0.t), tc(p1.t), b, a, 'roof', 'below'));
        }
        // 主体侧：被抱厦屋面**盖住**的那块主檐（抱厦脊高过主檐时才出现）。
        // 内侧边界取**抱厦真正伸到的地方**（t ≥ tInner），不能放到主建筑内部去。
        const tInner = (pp.cx - pm.cx) * d[0] + (pp.cz - pm.cz) * d[1] - pp.halfU - pp.eave;
        const mainRegs: ClipRegion[] = [];
        for (const s2 of [1, -1] as const) {
          const q: [number, number] = [perp[0] * s2, perp[1] * s2];
          mainRegs.push({
            mode: 'intersect',
            scope: 'roof',
            planes: [
              { n: [q[0], 0, q[1]], d: -pc }, // 带内：q·p ≥ pc
              { n: [-q[0], 0, -q[1]], d: pc + w }, // 带内：q·p ≤ pc + w
              planeT(d, 1, tc(tInner)), // t ≥ 抱厦内端
              below(q, -sP, hRidge + sP * pc), // 主檐低于抱厦屋面 → 被抱厦盖住 → 丢
            ],
          });
        }

        if (porchRegs.length) {
          cuts[roofIdx[ia].i] = [...(cuts[roofIdx[ia].i] ?? []), ...porchRegs];
        }
        cuts[roofIdx[ib].i] = [...(cuts[roofIdx[ib].i] ?? []), ...mainRegs];
      }
    }
  }

  /**
   * ---- 同形十字交叉（十字歇山） -------------------------------------------
   *
   * 与「抱厦」不同，十字歇山的两栋屋顶**同形、同大、同标高、绕同一点转 90°**
   * （X：正脊沿 x；Y：正脊沿 z）。之前这里只有「面条屋穿团块」一条规则，
   * 两栋都是团块 → 一条裁剪都没有，画面只是两片完整歇山叠在一起（屋脊交叉、
   * 被埋住的坡面与山花全部透出来）。
   *
   * 这种对称交叉的交线可以解析求出来：设两栋是同一个屋面高度场 h，
   * Y 是 X 转 90°（且每栋自身关于 x / z 轴都镜像对称），则
   *
   *     h_Y(x, z) = h_X(|z|, |x|)
   *
   * 于是两条 45° 对角线上 |x| = |z| 有 h_X = h_Y —— 两片屋面**恰好相交**；
   * 两条对角线把平面分成四个象限，每个象限里各有一栋更高（离自己的正脊更近）。
   * 真实屋顶 = 两片屋面的「上包络」，所以：
   *
   *   · 正脊沿 u 的屋顶只保留 |q·v| ≤ |q·u| 的两条臂（沿 ±u）；
   *   · 丢掉的正好是 |q·v| > |q·u| 的两个楔形（v = u 转 90°）。
   *
   * 因为对角线上的交线高度逐点相等，竖直切下去两片瓦面在切口严丝合缝，
   * 不需要任何补面 —— 这是平面裁剪能表达的「真裁剪」：被另一片压住的
   * 坡面/翼角/山花/戗脊整段消失，而不是叠着盖住。四个切面各两个半空间，
   * 一栋 2 个楔形，走现有 `SpliceGroup` uniform 裁剪即可。
   *
   * 只在「同形」时成立（X/Y 同一份 bdata，仅 rotation 差 90°）：需要
   * 平面正方形、举架剖面一致、瓦面参数一致；不同形的十字/丁字抱厦继续走
   * 上面的普通楔形规则。
   */
  for (let a = 0; a < roofIdx.length; a++) {
    for (let b = a + 1; b < roofIdx.length; b++) {
      const A = roofIdx[a].it;
      const B = roofIdx[b].it;
      // 同一点、同一标高（十字歇山 X/Y 与屋身都在原点）
      if (Math.abs(A.location[2] - B.location[2]) > 0.05) continue;
      if (Math.hypot(A.location[0] - B.location[0], A.location[1] - B.location[1]) > 0.05) continue;
      // 必须正好差 90°（cos=0）
      if (Math.abs(Math.cos(A.rotation[2] - B.rotation[2])) > 0.02) continue;
      if (A.b.roof_style !== B.b.roof_style) continue;
      if (Math.abs(A.b.DK - B.b.DK) > 1e-4) continue;
      if (A.b.use_double_eave !== B.b.use_double_eave || A.b.use_hallway !== B.b.use_hallway)
        continue;
      const ga = getFloorGrid(A.b);
      const gb = getFloorGrid(B.b);
      // 转 90° 后柱网外皮重合，且每栋自身是方平面（|x|=|z| 这条对称轴才存在）
      if (Math.abs(ga.halfX - gb.halfY) > 1e-3 || Math.abs(ga.halfY - gb.halfX) > 1e-3) continue;
      if (Math.abs(ga.halfX - ga.halfY) > 1e-3) continue;
      // 举架剖面（檩位）逐点一致：两栋屋顶是同一个曲面转 90°
      const pa = getPurlinPos(A.b);
      const pb = getPurlinPos(B.b);
      if (pa.length !== pb.length || pa.length < 2) continue;
      let sameProfile = true;
      for (let i = 0; i < pa.length; i++) {
        if (Math.abs(pa[i].y - pb[i].y) > 1e-3 || Math.abs(pa[i].z - pb[i].z) > 1e-3) {
          sameProfile = false;
          break;
        }
      }
      if (!sameProfile) continue;
      // 瓦面网格参数（三条曲线由屋顶参数 + 瓦件尺寸推出来）
      const tileKeys = [
        'tile_scale',
        'tile_width',
        'tile_length',
        'shoushan',
        'tuishan',
        'juzhe',
        'roof_height',
      ] as const;
      if (tileKeys.some((k) => Math.abs((A.b[k] as number) - (B.b[k] as number)) > 1e-4)) continue;
      const qa = A.b.roof_qiao_point;
      const qb = B.b.roof_qiao_point;
      if (!!qa !== !!qb) continue;

      const EPS_CROSS = 1e-4;
      const addCrossCut = (which: number, it: BuildingInstance) => {
        const th = it.rotation[2];
        const ux = Math.cos(th);
        const uz = Math.sin(th);
        const vx = -Math.sin(th);
        const vz = Math.cos(th);
        const cx = it.location[0];
        const cz = it.location[1];
        /** 丢 { L·q > ε }（q = p − 中心）。plane 写成 n·p + d > 0 */
        const planeOf = (nx: number, nz: number): ClipPlane => ({
          n: [nx, 0, nz],
          d: -(nx * cx + nz * cz) - EPS_CROSS,
        });
        // 楔形 1：q·v > |q·u|  → (v−u)·q>0 且 (v+u)·q>0
        // 楔形 2：q·v < −|q·u| → (−v−u)·q>0 且 (−v+u)·q>0
        const regs: ClipRegion[] = [
          {
            mode: 'intersect',
            scope: 'tile',
            planes: [planeOf(vx - ux, vz - uz), planeOf(vx + ux, vz + uz)],
          },
          {
            mode: 'intersect',
            scope: 'tile',
            planes: [planeOf(-vx - ux, -vz - uz), planeOf(-vx + ux, -vz + uz)],
          },
        ];
        const arr = cuts[which] ?? [];
        arr.push(...regs);
        cuts[which] = arr;
      };
      addCrossCut(roofIdx[a].i, A);
      addCrossCut(roofIdx[b].i, B);
    }
  }

  /**
   * 面条屋的中段还要整段挖掉：抱厦跨过主体中心，剩下的两截才是抱厦。
   * 只对「非屋面」生效（`scope: 'base'`）—— 屋面靠上面的楔形切，
   * 用矩形挖会把交线以内本该露出的那圈屋面一起挖掉（漏缝）。
   */
  for (let a = 0; a < roofIdx.length; a++) {
    for (let b = 0; b < roofIdx.length; b++) {
      if (a === b) continue;
      const strip = roofIdx[a].it;
      const main = roofIdx[b].it;
      if (Math.abs(strip.location[2] - main.location[2]) > 0.5) continue;
      if (
        Math.hypot(strip.location[0] - main.location[0], strip.location[1] - main.location[1]) > 0.6
      )
        continue;
      const rs = roofRects(strip);
      const rm = roofRects(main);
      const sx = rs.net.x1 - rs.net.x0;
      const sz = rs.net.z1 - rs.net.z0;
      const sMin = Math.min(sx, sz);
      const sMax = Math.max(sx, sz);
      if (sMin > sMax * 0.4) continue; // 不是面条屋
      if (sMin * 2.5 > Math.min(rm.net.x1 - rm.net.x0, rm.net.z1 - rm.net.z0)) continue;
      if (sMax < Math.max(rm.net.x1 - rm.net.x0, rm.net.z1 - rm.net.z0) - 0.5) continue;

      const planes = rectPlanes(rm.net.x0, rm.net.x1, rm.net.z0, rm.net.z1);
      const arr = cuts[roofIdx[a].i] ?? [];
      if (arr.some((r) => r.scope === 'base')) continue;
      // 两段都要挖：台明/柱网（否则地板重叠、柱子在主屋里乱立）+ 屋面中段
      // （否则面条屋的脊从主体屋顶中间穿出来 —— 用户「没看出裁剪」就是这个）
      arr.push({ mode: 'intersect', scope: 'base', planes });
      arr.push({ mode: 'intersect', scope: 'roof', planes });
      cuts[roofIdx[a].i] = arr;
    }
  }

  return { cuts, dgMasks };
}
