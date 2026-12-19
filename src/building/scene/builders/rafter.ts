/**
 * 椽架（命令式构建）—— 对应 Stage.tsx 的 `RafterSkeleton` / `RafterSolidMesh` /
 * `CornerEave` / `RoundRafterBatch` / `RafterBatch`（阶段 2 批 5 替换）
 * ---------------------------------------------------------------------------
 * 数据：`getRafterData`（檐椽 / 飞椽 / 花架椽 / 脑椽 / 里口木 / 大连檐 / 角梁 /
 * 罗锅椽等）+ `getCornerRafterData`（翼角椽 / 翼角飞椽 / 两条定位线）。
 *
 * 与 R3F 对照件逐项对齐：
 *   · `rafter` / `flyrafter` 资产段合批成 InstancedMesh（`rb.${key}.${part}`，
 *     与单件路径共用 `solidSegmentMatrix` 变换，飞椽反转长轴对齐彩画椽头）；
 *   · 圆椽（无资产、程序化圆柱）按颜色合批 `CylinderGeometry(1,1,1,7,1)`，
 *     name `rafter.round.${color}`；
 *   · 其余单件（仔角梁 / 翼角飞椽挤出体、程序化方木 / 圆柱、角梁资产段）逐件建；
 *   · 翼角小连檐 `buildCornerEaveGeometry`（name `corner.eave`，DoubleSide）；
 *   · 翼角定位线走 Line2 / LineGeometry / LineMaterial（同 drei <Line>），
 *     resolution = 画布 CSS 尺寸。
 */
import {
  BoxGeometry,
  CylinderGeometry,
  DoubleSide,
  ExtrudeGeometry,
  Float32BufferAttribute,
  Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  Quaternion,
  Shape,
  Vector3,
  type BufferGeometry,
  type Material,
  type Object3D,
} from 'three';
import { Line2, LineGeometry, LineMaterial } from 'three-stdlib';
import { assetUrl } from '../../assetUrl';
import {
  SPEC_DEPS,
  getCornerRafterData,
  getPurlinPos,
  getRafterData,
  type BData,
  type RafterBisect,
  type RafterItem,
} from '../../core/spec';
import { prepareStageAsset } from '../assets';
import { buildCornerEaveGeometry } from '../corner-eave';
import { diagMirrorPoint, diagSpec, up, type Triple3 } from '../geom';
import { markShared } from './dispose';
import { markAssetResources } from './solid';

/* ---------------------------------------------------------------------------
 * 资产常量（与 Stage.tsx `SOLID_ASSET_DIM` / `SOLID_URLS` 同口径）
 * ------------------------------------------------------------------------- */

export const RAFTER_URL = assetUrl('/models/solid/rafter.glb');
export const RAFTER_BASE_DIM: [number, number, number] = [2, 0.5, 0.5];
export const FLYRAFTER_URL = assetUrl('/models/solid/flyrafter.glb');
export const FLYRAFTER_BASE_DIM: [number, number, number] = [2, 0.5, 0.5];
export const CORNERBEAM_URL = assetUrl('/models/solid/cornerbeam.glb');
export const CORNERBEAM_BASE_DIM: [number, number, number] = [5.635, 0.36, 0.24];
export const CORNERBEAM_S_URL = assetUrl('/models/solid/cornerbeam_s.glb');
export const CORNERBEAM_S_BASE_DIM: [number, number, number] = [1, 0.36, 0.24];

/** 椽件组件涉及檩位 + 檐椽 + 翼角三段依赖的并集 */
export const RAFTER_DEPS: readonly (keyof BData)[] = [
  ...new Set<keyof BData>([
    ...SPEC_DEPS.getPurlinPos,
    ...SPEC_DEPS.getRafterData,
    ...SPEC_DEPS.getCornerRafterData,
  ]),
];

/* ---------------------------------------------------------------------------
 * 样式 / 数据结构（R3F 对照组件与命令式构建器共用）
 * ------------------------------------------------------------------------- */

export const RAFTER_STYLE: Record<string, { color: string; w: number }> = {
  rafter_yan: { color: '#b8862f', w: 2 },
  rafter_hua: { color: '#9a3b2c', w: 1.6 },
  rafter_ji: { color: '#7a2f22', w: 1.6 },
  rafter_fly: { color: '#2f5d7c', w: 1.4 },
  lkm: { color: '#6b4a1e', w: 2.4 },
  dly: { color: '#3f2c12', w: 3 },
  // T4 第二轮新增：山花 / 由戗 / 老角梁 / 仔角梁 / 罗锅椽
  rafter_tympanum: { color: '#5b6b74', w: 1.2 },
  youqiang: { color: '#7a3f6d', w: 3.2 },
  jiaoliang: { color: '#8c2f1f', w: 4 },
  jiaoliang_child: { color: '#c05a34', w: 4 },
  rafter_curve: { color: '#a0522d', w: 2.6 },
  // T5：翼角椽（沿角梁散开、椽头落在翼角线上）
  corner_rafter: { color: '#d08a2a', w: 2.2 },
  // 翼角定位线（非实体件，仅示意四角的翼角曲线）
  corner_rafter_curve: { color: '#e0703a', w: 1.6 },
  // 翼角飞椽定位线（比翼角线更靠檐外）
  corner_flyrafter_curve: { color: '#e8b45a', w: 1.4 },
  // 翼角飞椽本体（vectors 局部五点折线）
  corner_flyrafter: { color: '#c98a3a', w: 2.0 },
};

/** 椽件实体断面：圆椽（radius）或方木（section = [进深, 高]） */
export type RafterSection = { round: boolean; radius: number; section: [number, number] };

/**
 * 一根椽件实体（three 坐标折线，1 段=直线件，多段=折线件）；assetKey 为资产化替换用。
 * extrudeY>0 表示 pts 是一个闭合截面轮廓（X-Z 平面），沿 three Y 挤出该厚度。
 */
export type RafterSolid = {
  pts: Triple3[];
  color: string;
  shape: RafterSection;
  assetKey?: string;
  extrudeY?: number;
};

/** 非实体定位线（翼角曲线，pyd 侧无 loc/rot/dim） */
export type RafterGuide = { pts: Triple3[]; color: string; w: number };

/** 由 RafterItem 推断实体断面口径（单位米） */
export function rafterSectionOf(it: RafterItem, dk: number): RafterSection {
  // 罗锅椽：bevel 曲线，深度即椽半径
  if (it.type === 'rafter_curve') {
    const r = it.bevel_depth ?? 0.05;
    return { round: true, radius: r, section: [2 * r, 2 * r] };
  }
  // 飞椽是**方椽**：golden 的 rafter_fly 无 radius、断面 0.12×0.12 见方。
  if (it.type === 'rafter_fly') {
    const d1 = it.dimensions[1] || 1.5 * dk;
    const d2 = it.dimensions[2] || 1.5 * dk;
    return { round: false, radius: 0, section: [d1, d2] };
  }
  // 翼角椽本体：截面 1.5DK 见方；DK 由 radius 反推（corner_rafter 带 radius）
  if (it.radius) {
    return { round: true, radius: it.radius, section: [2 * it.radius, 2 * it.radius] };
  }
  if (it.type === 'corner_flyrafter') {
    // golden 无 dimensions，飞椽断面固定 1.5DK×1.5DK
    const f = 1.5 * dk;
    return { round: false, radius: 0, section: [f, f] };
  }
  // 方木：里口木 / 大连檐 / 角梁 / 由戗 —— dimensions[1]×[2] 是进深×高
  const d1 = it.dimensions[1] || 0.15;
  const d2 = it.dimensions[2] || 0.2;
  return { round: false, radius: 0, section: [d1, d2] };
}

/**
 * 按 RafterBisect 的竖直裁平面把一段椽裁成保留的那一截（或直接丢弃）。
 * 平面由 pStart→pEnd 的 XY 投影定义：源码 utils.addBisect(direction='Z') 取
 *   n = rotZ90(pEnd−pStart) 并归一化，平面过 pCut；
 *   clear_outer=true 删「法线正侧」、clear_inner=true 删「法线负侧」。
 */
export function clipSegmentByBisect(a: Triple3, b: Triple3, bis: RafterBisect): Triple3[] | null {
  const dx = bis.pEnd[0] - bis.pStart[0];
  const dy = bis.pEnd[1] - bis.pStart[1];
  const nl = Math.hypot(dx, dy);
  if (nl < 1e-12) return [a, b];
  // rotZ90: (dx, dy) → (-dy, dx)
  const nx = -dy / nl;
  const ny = dx / nl;
  const d = (p: Triple3) => (p[0] - bis.pCut[0]) * nx + (p[1] - bis.pCut[1]) * ny;
  const da = d(a);
  const db = d(b);
  // clear_outer 删正侧(留 d<=0)；clear_inner 删负侧(留 d>=0)
  const keep = (v: number) => (bis.clear_outer ? v <= 1e-9 : bis.clear_inner ? v >= -1e-9 : true);
  const ka = keep(da);
  const kb = keep(db);
  if (ka && kb) return [a, b];
  if (!ka && !kb) return null;
  const denom = da - db;
  if (Math.abs(denom) < 1e-12) return null;
  const t = da / denom;
  const cut: Triple3 = [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ];
  return ka ? [a, cut] : [cut, b];
}

/**
 * 把 RafterItem.vectors（相对 location 的局部点，已套 setOrigin/changeOriginRotation）
 * 按 rotation=[0,ry,rz]（rx=0）还原到世界坐标。R = Rz·Ry。
 */
export function vectorsToWorld(it: RafterItem): Triple3[] {
  const ry = it.rotation[1],
    rz = it.rotation[2];
  const cy = Math.cos(ry),
    sy = Math.sin(ry),
    cz = Math.cos(rz),
    sz = Math.sin(rz);
  const Xc: Triple3 = [cz * cy, sz * cy, -sy];
  const Yc: Triple3 = [-sz, cz, 0];
  const Zc: Triple3 = [cz * sy, sz * sy, cy];
  const o = it.location;
  return (it.vectors ?? []).map((v): Triple3 => [
    o[0] + Xc[0] * v[0] + Yc[0] * v[1] + Zc[0] * v[2],
    o[1] + Xc[1] * v[0] + Yc[1] * v[1] + Zc[1] * v[2],
    o[2] + Xc[2] * v[0] + Yc[2] * v[1] + Zc[2] * v[2],
  ]);
}

/**
 * 程序化方木的朝向：长轴（局部 Y=len）对齐 dir，且让截面的"高"轴尽量朝世界竖直。
 * boxGeometry=[d1,len,d2] 中 d1=进深、d2=高；用 Gram-Schmidt 显式构造右手基。
 */
export function boxQuaternionUpright(dir: Vector3): Quaternion {
  const t = dir.clone().normalize();
  const up = new Vector3(0, 1, 0);
  let bz = up.clone().addScaledVector(t, -up.dot(t));
  if (bz.lengthSq() < 1e-8) bz = new Vector3(0, 0, 1).addScaledVector(t, -t.z);
  bz.normalize();
  const bx = new Vector3().crossVectors(t, bz).normalize();
  return new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(bx, t, bz));
}

/** 轮廓点里相距最远的两点连线 ≈ 梁长轴（不依赖 vectors 的排列顺序） */
export function longestAxis(P: Vector3[]): Vector3 {
  let best = new Vector3(1, 0, 0);
  let d2 = -1;
  for (let i = 0; i < P.length; i++) {
    for (let j = i + 1; j < P.length; j++) {
      const d = new Vector3().subVectors(P[j], P[i]);
      const l = d.lengthSq();
      if (l > d2) {
        d2 = l;
        best = d;
      }
    }
  }
  return best.normalize();
}

/**
 * 仔角梁挤出体的贴图预处理（docs/47）：底面（法线朝下）→ slot1 转角龙，
 * 其余 → slot0 深绿漆；UV 按面内正交基正投影，u 沿梁长、v = n×u，密度 1/cubesize。
 */
export function dressJiaoliangGeometry(
  geo: BufferGeometry,
  P: Vector3[],
  cubesize: number,
): BufferGeometry {
  const g = geo.index ? geo.toNonIndexed() : geo.clone();
  const pos = g.getAttribute('position');
  const uv = new Float32Array(pos.count * 2);
  const A = longestAxis(P);
  // 源码 __setCCB：cubesize = 仔角梁宽（=3DK），correctAspect=False → u/v 同一密度
  const dens = 1 / Math.max(cubesize, 1e-6);
  const a = new Vector3();
  const b = new Vector3();
  const c = new Vector3();
  const n = new Vector3();
  const uDir = new Vector3();
  const vDir = new Vector3();
  const down: number[] = [];
  const side: number[] = [];
  const tris = pos.count / 3;
  for (let t = 0; t < tris; t++) {
    const o = t * 3;
    a.fromBufferAttribute(pos, o);
    b.fromBufferAttribute(pos, o + 1);
    c.fromBufferAttribute(pos, o + 2);
    n.subVectors(b, a).cross(new Vector3().subVectors(c, a)).normalize();
    // 面内正交基：u 尽量沿梁长，v = n × u（面内、垂直 u）。
    if (Math.abs(n.dot(A)) > 0.85) uDir.crossVectors(A, n).normalize();
    else uDir.copy(A);
    vDir.crossVectors(n, uDir).normalize();
    for (let k = 0; k < 3; k++) {
      const p = k === 0 ? a : k === 1 ? b : c;
      uv[(o + k) * 2] = p.dot(uDir) * dens;
      uv[(o + k) * 2 + 1] = p.dot(vDir) * dens;
    }
    // 源码判据：normal·(0,0,-1) > 0.5 即朝下的面 → slot1「龙肚子」
    (n.y < -0.6 ? down : side).push(o, o + 1, o + 2);
  }
  g.setAttribute('uv', new Float32BufferAttribute(uv, 2));
  g.setIndex([...down, ...side]);
  g.clearGroups();
  g.addGroup(0, down.length, 1); // 1 = 转角龙（底面）
  g.addGroup(down.length, side.length, 0); // 0 = 深绿漆
  return g;
}

/**
 * 一根椽件的折线 → 若干「资产段」（位置 / 方向 / 长度）。
 * 合批与单件渲染共用这一份拆分。
 */
export function solidAssetParts(s: RafterSolid): { mid: Vector3; dir: Vector3; len: number }[] {
  const out: { mid: Vector3; dir: Vector3; len: number }[] = [];
  for (let i = 0; i < s.pts.length - 1; i++) {
    const a = new Vector3(...s.pts[i]);
    const b = new Vector3(...s.pts[i + 1]);
    const dir = b.clone().sub(a);
    const len = dir.length();
    if (len < 1e-6) continue;
    out.push({ mid: a.clone().add(b).multiplyScalar(0.5), dir, len });
  }
  return out;
}

const RAFTER_ASSET_DIM: Record<string, readonly [number, number, number]> = {
  rafter: RAFTER_BASE_DIM,
  flyrafter: FLYRAFTER_BASE_DIM,
  cornerbeam: CORNERBEAM_BASE_DIM,
  cornerbeam_s: CORNERBEAM_S_BASE_DIM,
  jiaoliang_child: CORNERBEAM_S_BASE_DIM,
};

/**
 * 一段椽 → 资产实例的变换矩阵（纯函数，不碰 Object3D）。
 * 显式正交基：长轴 X=axis，断面“高”轴(glTF Y)尽量朝世界竖直；
 * reverseAxis：把 glTF −X 端（飞椽彩画椽头）对齐到 dir 指向的檐外端。
 */
export function solidSegmentMatrix(
  assetKey: string,
  mid: Vector3,
  dir: Vector3,
  len: number,
  section: [number, number],
  reverseAxis = false,
  out = new Matrix4(),
): Matrix4 {
  const base = RAFTER_ASSET_DIM[assetKey] ?? RAFTER_BASE_DIM;
  // 资产断面 Y/Z 对应 section[0]/[1]；长轴 X 缩放到 len
  const scale = new Vector3(len / base[0], section[0] / base[1], section[1] / base[2]);
  const axis = reverseAxis ? dir.clone().negate() : dir.clone();
  const t = axis.clone().normalize();
  const up = new Vector3(0, 1, 0);
  let ey = up.clone().addScaledVector(t, -up.dot(t));
  if (ey.lengthSq() < 1e-8) ey = new Vector3(0, 0, 1).addScaledVector(t, -t.z);
  ey.normalize();
  const ez = new Vector3().crossVectors(t, ey).normalize();
  // glTF X→t, Y→ey(竖直), Z→ez
  const q = new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(t, ey, ez));
  return out.compose(mid, q, scale);
}

/** 把单元件资产实例摆到一段折线上（X 轴对齐 dir，断面按 dim 缩放） */
export function placeSolidSegment(
  tpl: Object3D,
  assetKey: string,
  mid: Vector3,
  dir: Vector3,
  len: number,
  section: [number, number],
  reverseAxis = false,
): Object3D {
  const o = tpl.clone(true);
  solidSegmentMatrix(assetKey, mid, dir, len, section, reverseAxis).decompose(
    o.position,
    o.quaternion,
    o.scale,
  );
  return o;
}

export const RAFTER_BATCH_KEYS = new Set(['rafter', 'flyrafter']);

/** 圆椽合批单位圆柱（模块级共享，随构建保留不释放） */
export const ROUND_RAFTER_GEO = markShared(new CylinderGeometry(1, 1, 1, 7, 1));

/* ---------------------------------------------------------------------------
 * 数据收集（与 R3F RafterSkeleton 同口径）
 * ------------------------------------------------------------------------- */

/** 椽件清单：去掉重叠的 rafter_tympanum；非八角亭再追加翼角椽 / 定位线 */
export function buildRafterItems(b: BData, octagon = false): RafterItem[] {
  const pts = getPurlinPos(b);
  const base = getRafterData(b, pts);
  // 歇山山花补齐椽是 FB 檐椽的复制品，跳过避免全长重叠 z-fighting
  const main = base.filter((x) => x.type !== 'rafter_tympanum');
  if (octagon) return main;
  return [...main, ...getCornerRafterData(b, pts, base)];
}

export interface RafterBuilt {
  solids: RafterSolid[];
  guides: RafterGuide[];
  eaves: RafterItem[];
}

/** 椽件 → 实体折线 / 定位线 / 翼角小连檐扫掠源（逐行对应 R3F `built` useMemo） */
export function buildRafterSolids(b: BData, items: readonly RafterItem[]): RafterBuilt {
  const solids: RafterSolid[] = [];
  const guides: RafterGuide[] = [];
  /** 翼角小连檐：数据层没有独立实体件，是「里口木截面 × 翼角参考线」扫掠出来的 */
  const eaves: RafterItem[] = [];

  for (const it of items) {
    const st = RAFTER_STYLE[it.type] ?? { color: '#8a8171', w: 1.2 };
    const shape = rafterSectionOf(it, b.DK);

    /**
     * 两条翼角定位线先拦下：它们的 curve_points 是绝对坐标，
     * 而后面的罗锅椽分支按「x 恒 0、y/z 绝对」解释。
     */
    if (it.type.endsWith('_curve') && it.type.startsWith('corner_') && it.curve_points?.length) {
      const cmx = it.mirror_axis?.[0] ?? false;
      const cmy = it.mirror_axis?.[1] ?? false;
      const dg = diagSpec(it);
      const forms: Triple3[][] = [it.curve_points as Triple3[]];
      if (dg)
        forms.push((it.curve_points as Triple3[]).map((p) => diagMirrorPoint(p, dg.c, dg.phi)));
      for (const form of forms) {
        for (const sx of cmx ? [1, -1] : [1]) {
          for (const sy of cmy ? [1, -1] : [1]) {
            guides.push({
              pts: form.map((p) => up(p[0] * sx, p[1] * sy, p[2])),
              color: st.color,
              w: st.w,
            });
          }
        }
      }
      // 同一条曲线也是小连檐的扫掠轴（源码二者共用 crCurve）
      eaves.push(it);
      continue;
    }

    /**
     * 翼角飞椽本体：vectors 是闭合截面轮廓，取主轴 (v4 椽尾 → (v1+v2)/2 椽头中点)
     * 摆一根 flyrafter 资产，保留椽头回纹彩画。
     */
    if (it.type === 'corner_flyrafter' && it.vectors?.length) {
      const world = vectorsToWorld(it);
      const dg = diagSpec(it);
      const tail = world[4];
      const head: Triple3 = [
        (world[1][0] + world[2][0]) / 2,
        (world[1][1] + world[2][1]) / 2,
        (world[1][2] + world[2][2]) / 2,
      ];
      const spine: Triple3[] = [tail, head];
      const forms: Triple3[][] = [spine];
      if (dg) forms.push(spine.map((p) => diagMirrorPoint(p, dg.c, dg.phi)));
      for (const form of forms) {
        for (const sx of it.mirror_axis?.[0] ? [1, -1] : [1]) {
          for (const sy2 of it.mirror_axis?.[1] ? [1, -1] : [1]) {
            solids.push({
              pts: form.map((p) => up(p[0] * sx, p[1] * sy2, p[2])),
              color: st.color,
              shape,
              assetKey: 'flyrafter',
            });
          }
        }
      }
      continue;
    }

    /**
     * 仔角梁（jiaoliang_child）：6 个 vectors 是闭合六边形截面，沿 Y 挤出 3DK 厚度
     * 成一根变截面梁。
     */
    if (it.type === 'jiaoliang_child' && it.vectors?.length === 6) {
      const w = vectorsToWorld(it);
      const outline: Triple3[] = w;
      for (const sx of it.mirror_axis?.[0] ? [1, -1] : [1]) {
        for (const sy of it.mirror_axis?.[1] ? [1, -1] : [1]) {
          solids.push({
            pts: outline.map((p) => up(p[0] * sx, p[1] * sy, p[2])),
            color: st.color,
            shape,
            extrudeY: 3 * b.DK,
            assetKey: 'jiaoliang_child',
          });
        }
      }
      continue;
    }

    const [, ry, rz] = it.rotation;
    const L = it.dimensions[0];
    const c = it.location;
    const mx = it.mirror_axis?.[0] ?? false;
    const my = it.mirror_axis?.[1] ?? false;

    // 局部基：x̂ 沿件长（rotation 作用后），ŷ 沿阵列
    const ax: Triple3 = [Math.cos(ry) * Math.cos(rz), Math.cos(ry) * Math.sin(rz), -Math.sin(ry)];
    const ay: Triple3 = [-Math.sin(rz), Math.cos(rz), 0];

    /**
     * 阵列方向取决于 offset 落在哪个局部轴上：
     *   · 前后檐件 rotation=[0,θ,π/2], offset=[0,−spacing,0] → 沿局部 Y = 世界 −X
     *   · 两山件   rotation=[0,θ,0],   offset=[0,+spacing,0] → 沿局部 Y = 世界 +Y
     *   · 罗锅椽   offset=[+spacing,0,0]                    → 沿局部 X = 世界 +X
     */
    const off = it.array?.offset ?? [0, 0, 0];
    const useY = Math.abs(off[1]) >= Math.abs(off[0]);
    const axis: Triple3 = useY ? ay : ax;
    const stepLen = useY ? off[1] : off[0];

    const n = it.array?.count ?? 1;
    // 实体化满铺：每根椽都出实体
    for (let k = 0; k < n; k++) {
      const shift: Triple3 = [k * stepLen * axis[0], k * stepLen * axis[1], k * stepLen * axis[2]];
      for (const sx of mx ? [1, -1] : [1]) {
        for (const sy of my ? [1, -1] : [1]) {
          if (it.curve_points?.length) {
            // 罗锅椽：折线。curve_points 的 x 恒 0，y/z 已是绝对坐标
            const wx = (c[0] + shift[0]) * sx;
            solids.push({
              pts: it.curve_points.map((p) => up(wx, p[1] * sy, p[2] + shift[2])),
              color: st.color,
              shape,
            });
          } else {
            // 飞椽的 vectors 从 location(椽根) 起算到 location+L(椽头)
            const isFly = it.type === 'rafter_fly';
            const t0 = isFly ? 0 : -L / 2;
            const t1 = isFly ? L : L / 2;
            const raw0: Triple3 = [
              c[0] + shift[0] + t0 * ax[0],
              c[1] + shift[1] + t0 * ax[1],
              c[2] + shift[2] + t0 * ax[2],
            ];
            const raw1: Triple3 = [
              c[0] + shift[0] + t1 * ax[0],
              c[1] + shift[1] + t1 * ax[1],
              c[2] + shift[2] + t1 * ax[2],
            ];
            const forms: Triple3[][] = [[raw0, raw1]];
            if (it.type === 'corner_rafter') {
              const dg = diagSpec(it);
              if (dg) {
                forms.push([
                  diagMirrorPoint(raw0, dg.c, dg.phi),
                  diagMirrorPoint(raw1, dg.c, dg.phi),
                ]);
              }
            }
            let assetKey: string | undefined;
            if (it.type === 'rafter_fly') assetKey = 'flyrafter';
            else if (
              it.type === 'rafter_yan' ||
              it.type === 'rafter_hua' ||
              it.type === 'rafter_ji' ||
              it.type === 'corner_rafter'
            )
              assetKey = 'rafter';
            else if (it.type === 'jiaoliang') assetKey = 'cornerbeam';
            for (const form of forms) {
              // 源码顺序：先 bisect 再 mirror
              const clipped = it.bisect ? clipSegmentByBisect(form[0], form[1], it.bisect) : form;
              if (!clipped) continue;
              solids.push({
                pts: [
                  up(clipped[0][0] * sx, clipped[0][1] * sy, clipped[0][2]),
                  up(clipped[1][0] * sx, clipped[1][1] * sy, clipped[1][2]),
                ],
                color: st.color,
                shape,
                assetKey,
              });
            }
          }
        }
      }
    }
  }

  /**
   * 翼角大连檐（docs/44）—— 渲染层合成增补，不进数据层。
   * 中心线 = 翼角飞椽定位线点 + 下皮→中心偏移；截面向正身 dly 看齐。
   */
  const dlyFb = items.find((x) => x.aca_type === 'rafter_dly_fb');
  const flyCurveIt = items.find((x) => x.aca_type === 'corner_flyrafter_curve');
  const cfrs = items.filter((x) => x.aca_type === 'corner_flyrafter');
  if (dlyFb && flyCurveIt?.curve_points?.length && cfrs.length) {
    const cp = flyCurveIt.curve_points as Triple3[];
    const f0 = cp[0];
    const f3 = cp[cp.length - 1];
    const offY = dlyFb.location[1] - f0[1];
    const offZ = dlyFb.location[2] - f0[2];
    const start: Triple3 = [f0[0], dlyFb.location[1], dlyFb.location[2]];
    const heads = cfrs.map((c) => {
      const h = (c.cfrHead as Triple3) ?? [0, 0, 0];
      return [h[0], h[1] + offY, h[2] + offZ] as Triple3;
    });
    const end: Triple3 = [f3[0], f3[1] + offY, f3[2] + offZ];
    const dg = diagSpec(flyCurveIt);
    const runs: Triple3[][] = [[start, ...heads, end]];
    if (dg) {
      runs.push(
        [start, ...heads, end].map((p, i, a) =>
          i === a.length - 1 ? p : diagMirrorPoint(p, dg.c, dg.phi),
        ),
      );
    }

    const sec: [number, number] = [
      dlyFb.dimensions[1] || 1.5 * b.DK,
      dlyFb.dimensions[2] || 3 * b.DK,
    ];
    const EXT = 0.03;
    for (const run of runs) {
      const dirs: Triple3[] = [];
      for (let i = 0; i < run.length - 1; i++) {
        const d: Triple3 = [
          run[i + 1][0] - run[i][0],
          run[i + 1][1] - run[i][1],
          run[i + 1][2] - run[i][2],
        ];
        const l = Math.hypot(d[0], d[1], d[2]);
        dirs.push(l > 1e-9 ? [d[0] / l, d[1] / l, d[2] / l] : [1, 0, 0]);
      }
      /** 相邻两段夹角的一半 → 斜接外伸 = 半宽·tan(θ/2)，夹在 [0, 5cm] */
      const miter = (i: number, j: number): number => {
        if (i < 0 || j >= dirs.length) return 0;
        const dot = Math.max(
          -1,
          Math.min(1, dirs[i][0] * dirs[j][0] + dirs[i][1] * dirs[j][1] + dirs[i][2] * dirs[j][2]),
        );
        return Math.min(0.05, (sec[0] / 2) * Math.tan(Math.acos(dot) / 2));
      };
      for (const sx of [1, -1]) {
        for (const sy of [1, -1]) {
          for (let i = 0; i < run.length - 1; i++) {
            const a = run[i];
            const c = run[i + 1];
            const u = dirs[i];
            const len = Math.hypot(c[0] - a[0], c[1] - a[1], c[2] - a[2]);
            if (len < 1e-6) continue;
            const e0 = i === 0 ? EXT : miter(i - 1, i);
            const e1 = i === run.length - 2 ? EXT : miter(i, i + 1);
            solids.push({
              pts: [
                up((a[0] - u[0] * e0) * sx, (a[1] - u[1] * e0) * sy, a[2] - u[2] * e0),
                up((c[0] + u[0] * e1) * sx, (c[1] + u[1] * e1) * sy, c[2] + u[2] * e1),
              ],
              color: RAFTER_STYLE.dly.color,
              shape: { round: false, radius: 0, section: sec },
            });
          }
        }
      }
    }
  }

  return { solids, guides, eaves };
}

/**
 * 分流：能合批的（rafter / flyrafter）走 InstancedMesh，圆椽程序化柱合批，
 * 其余（挤出体 / 方木 / 角梁 / 资产段）保持单件。
 */
export function splitRafterSolids(solids: readonly RafterSolid[]): {
  batch: RafterSolid[];
  round: RafterSolid[];
  single: RafterSolid[];
} {
  const batch: RafterSolid[] = [];
  const round: RafterSolid[] = [];
  const single: RafterSolid[] = [];
  for (const s of solids) {
    if (!s.extrudeY && s.assetKey && RAFTER_BATCH_KEYS.has(s.assetKey)) batch.push(s);
    else if (!s.extrudeY && !s.assetKey && s.shape.round) round.push(s);
    else single.push(s);
  }
  return { batch, round, single };
}

/* ---------------------------------------------------------------------------
 * 构建
 * ------------------------------------------------------------------------- */

/** 准备模板（clone → prepareStageAsset → 资源共享标记；与 R3F `useSolidAsset` 同口径） */
export function prepareRafterTemplate(scene: Object3D | null | undefined): Object3D | null {
  if (!scene) return null;
  const tpl = scene.clone(true);
  prepareStageAsset(tpl);
  markAssetResources(tpl);
  return tpl;
}

/** 椽件挤出几何（翼角飞椽 / 仔角梁等闭合截面轮廓）；失败返回 null */
export function buildRafterExtrudeGeometry(s: RafterSolid): BufferGeometry | null {
  if (!s.extrudeY || s.pts.length < 3) return null;
  const t = s.extrudeY;
  const P = s.pts.map((p) => new Vector3(p[0], p[1], p[2]));
  const p0 = P[0];
  // 找不共线的三点求法线 n，取首段为平面内 u，v = n × u
  let n = new Vector3();
  for (let i = 1; i + 1 < P.length && n.lengthSq() < 1e-12; i++) {
    n = new Vector3().subVectors(P[i], p0).cross(new Vector3().subVectors(P[i + 1], p0));
  }
  if (n.lengthSq() < 1e-12) return null;
  n.normalize();
  const u = new Vector3().subVectors(P[1], p0).normalize();
  const v = new Vector3().crossVectors(n, u).normalize();
  const shape = new Shape();
  P.forEach((p, i) => {
    const d = new Vector3().subVectors(p, p0);
    const a = d.dot(u),
      b = d.dot(v);
    if (i === 0) shape.moveTo(a, b);
    else shape.lineTo(a, b);
  });
  shape.closePath();
  const g = new ExtrudeGeometry(shape, { depth: t, bevelEnabled: false, curveSegments: 1 });
  // 局部 (a,b,depth) → 世界 p0 + u*a + v*b + n*(depth - t/2)，挤出居中
  const o = new Vector3().copy(p0).addScaledVector(n, -t / 2);
  g.applyMatrix4(
    new Matrix4().set(u.x, v.x, n.x, o.x, u.y, v.y, n.y, o.y, u.z, v.z, n.z, o.z, 0, 0, 0, 1),
  );
  g.computeVertexNormals();
  if (s.assetKey !== 'jiaoliang_child') return g;
  const dressed = dressJiaoliangGeometry(g, P, t);
  if (dressed !== g) g.dispose();
  return dressed;
}

/** 仔角梁的双材质：GLB 的两个槽 [Paint.Green.Dark, Paint.samll-corner-rafter] */
function cornerBeamMaterials(tpl: Object3D | null): [Material, Material] | null {
  if (!tpl) return null;
  const arr: Material[] = [];
  tpl.traverse((o) => {
    const m = o as unknown as { isMesh?: boolean; material?: Material | Material[] };
    if (m.isMesh !== true || !m.material) return;
    for (const x of Array.isArray(m.material) ? m.material : [m.material]) {
      if (!arr.includes(x)) arr.push(x);
    }
  });
  if (arr.length < 2) return null;
  // 名字匹配优先（GLB 顺序改了就靠这个兜底），失败按槽序
  const green = arr.find((m) => /Green\.Dark/i.test(m.name)) ?? arr[0];
  const dragon = arr.find((m) => /samll|corner.?rafter|dragon/i.test(m.name)) ?? arr[1];
  return [green, dragon];
}

/** rafter 合批（对应 R3F `RafterBatch`）；始终返回 `rafter.batch` group（可空） */
export function buildRafterBatch(
  solids: readonly RafterSolid[],
  tplRafter: Object3D | null,
  tplFlyrafter: Object3D | null,
  castShadow = true,
): Group {
  const root = new Group();
  root.name = 'rafter.batch';

  // 按资产收集实例矩阵
  const groups = new Map<string, Matrix4[]>();
  for (const s of solids) {
    const key = s.assetKey;
    if (!key || !RAFTER_BATCH_KEYS.has(key)) continue;
    let list = groups.get(key);
    if (!list) groups.set(key, (list = []));
    for (const p of solidAssetParts(s)) {
      list.push(solidSegmentMatrix(key, p.mid, p.dir, p.len, s.shape.section, key === 'flyrafter'));
    }
  }
  const src: Record<string, Object3D | null> = {
    rafter: tplRafter,
    flyrafter: tplFlyrafter,
  };
  const out: InstancedMesh[] = [];
  for (const [key, mats] of groups) {
    const tpl = src[key];
    if (!tpl || !mats.length) continue;
    tpl.traverse((o) => {
      const m = o as Mesh;
      if (!m.isMesh || !m.geometry || !m.material) return;
      const inst = new InstancedMesh(m.geometry, m.material, mats.length);
      for (let i = 0; i < mats.length; i++) inst.setMatrixAt(i, mats[i]);
      inst.instanceMatrix.needsUpdate = true;
      inst.castShadow = castShadow;
      inst.receiveShadow = true;
      // 整批覆盖整栋，逐批视锥剔除反而多一次计算
      inst.frustumCulled = false;
      inst.name = `rb.${key}.${m.name || out.length}`;
      inst.computeBoundingSphere();
      out.push(inst);
    });
  }
  for (const inst of out) root.add(inst);
  return root;
}

/** 圆椽合批（对应 R3F `RoundRafterBatch`）：按颜色分组，单位圆柱矩阵缩放 */
export function buildRoundRafters(solids: readonly RafterSolid[]): InstancedMesh[] {
  const map = new Map<string, { color: string; material: Material; matrices: Matrix4[] }>();
  for (const s of solids) {
    if (s.extrudeY || s.assetKey || !s.shape.round) continue;
    const k = s.color;
    let g = map.get(k);
    if (!g) {
      g = {
        color: k,
        material: new MeshStandardMaterial({ color: k, roughness: 0.8 }),
        matrices: [],
      };
      map.set(k, g);
    }
    for (const p of solidAssetParts(s)) {
      const q = new Quaternion().setFromUnitVectors(
        new Vector3(0, 1, 0),
        p.dir.clone().normalize(),
      );
      g.matrices.push(
        new Matrix4().compose(p.mid, q, new Vector3(s.shape.radius, p.len, s.shape.radius)),
      );
    }
  }
  const out: InstancedMesh[] = [];
  for (const g of map.values()) {
    if (!g.matrices.length) continue;
    const inst = new InstancedMesh(ROUND_RAFTER_GEO, g.material, g.matrices.length);
    inst.name = `rafter.round.${g.color}`;
    for (let i = 0; i < g.matrices.length; i++) inst.setMatrixAt(i, g.matrices[i]);
    inst.instanceMatrix.needsUpdate = true;
    inst.castShadow = true;
    inst.receiveShadow = true;
    inst.frustumCulled = false;
    inst.computeBoundingSphere();
    out.push(inst);
  }
  return out;
}

export interface RafterAssetTemplates {
  rafter: Object3D | null;
  flyrafter: Object3D | null;
  cornerbeam: Object3D | null;
  cornerbeamS: Object3D | null;
}

function templateForAsset(tpls: RafterAssetTemplates, key: string): Object3D | null {
  if (key === 'rafter') return tpls.rafter;
  if (key === 'flyrafter') return tpls.flyrafter;
  if (key === 'cornerbeam') return tpls.cornerbeam;
  if (key === 'jiaoliang_child' || key === 'cornerbeam_s') return tpls.cornerbeamS;
  return null;
}

/** 单根椽件（对应 R3F `RafterSolidMesh`）：挤出体或若干资产段 / 程序化几何 */
export function buildRafterSolid(s: RafterSolid, tpls: RafterAssetTemplates): Object3D {
  const extrudeGeo = buildRafterExtrudeGeometry(s);
  if (extrudeGeo) {
    if (s.assetKey === 'jiaoliang_child') {
      // 仔角梁的双材质：GLB 的两个槽 [Paint.Green.Dark, Paint.samll-corner-rafter]
      const mats = cornerBeamMaterials(tpls.cornerbeamS);
      if (mats) {
        const mesh = new Mesh(extrudeGeo, mats);
        mesh.name = 'jl.extrude';
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        return mesh;
      }
    }
    const mesh = new Mesh(
      extrudeGeo,
      new MeshStandardMaterial({ color: s.color, roughness: 0.78, side: DoubleSide }),
    );
    mesh.name = 'jl.plain';
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    return mesh;
  }

  const group = new Group();
  group.name = 'rafter.solid';
  const tpl = s.assetKey ? templateForAsset(tpls, s.assetKey) : null;
  for (const seg of solidAssetParts(s)) {
    if (s.assetKey && tpl) {
      // 资产长轴 glTF X → 对齐到段方向 dir；飞椽反向对齐保留椽头彩画
      group.add(
        placeSolidSegment(
          tpl,
          s.assetKey,
          seg.mid,
          seg.dir,
          seg.len,
          s.shape.section,
          s.assetKey === 'flyrafter',
        ),
      );
      continue;
    }
    if (s.shape.round) {
      const mesh = new Mesh(
        new CylinderGeometry(s.shape.radius, s.shape.radius, seg.len, 7, 1),
        new MeshStandardMaterial({ color: s.color, roughness: 0.8 }),
      );
      mesh.name = 'rafter.cyl';
      mesh.position.copy(seg.mid);
      mesh.quaternion.setFromUnitVectors(new Vector3(0, 1, 0), seg.dir.clone().normalize());
      mesh.castShadow = true;
      group.add(mesh);
    } else {
      const [d1, d2] = s.shape.section;
      const mesh = new Mesh(
        new BoxGeometry(d1, seg.len, d2),
        new MeshStandardMaterial({ color: s.color, roughness: 0.82 }),
      );
      mesh.name = 'rafter.box';
      mesh.position.copy(seg.mid);
      mesh.quaternion.copy(boxQuaternionUpright(seg.dir));
      mesh.castShadow = true;
      group.add(mesh);
    }
  }
  return group;
}

/** 翼角定位线（对应 drei `<Line>`）：Line2 + LineGeometry + LineMaterial */
export function buildRafterGuide(
  g: RafterGuide,
  resolution: readonly [number, number],
  name?: string,
): Line2 {
  const geom = new LineGeometry();
  geom.setPositions(g.pts.flat());
  const mat = new LineMaterial();
  mat.color.set(g.color);
  mat.resolution.set(resolution[0], resolution[1]);
  mat.linewidth = g.w;
  const line = new Line2(geom, mat);
  if (name) line.name = name;
  line.computeLineDistances();
  return line;
}

/** 翼角小连檐（对应 R3F `CornerEave`） */
export function buildCornerEave(it: RafterItem, dk: number): Mesh | null {
  const geo = buildCornerEaveGeometry(it, dk);
  if (!geo) return null;
  const mesh = new Mesh(
    geo,
    new MeshStandardMaterial({
      color: RAFTER_STYLE.lkm.color,
      roughness: 0.85,
      side: DoubleSide,
    }),
  );
  mesh.name = 'corner.eave';
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

export interface RafterAssets {
  /** `rafter.glb` */
  rafter?: Object3D | null;
  /** `flyrafter.glb` */
  flyrafter?: Object3D | null;
  /** `cornerbeam.glb` */
  cornerbeam?: Object3D | null;
  /** `cornerbeam_s.glb`（仔角梁材质 / 几何样板） */
  cornerbeamS?: Object3D | null;
}

export interface RafterBuildInput {
  b: BData;
  octagon?: boolean;
  /** 画布 CSS 尺寸（定位线 LineMaterial.resolution） */
  resolution: readonly [number, number];
  assets?: RafterAssets;
}

/**
 * 椽架层根（对应 Stage.tsx `<RafterSkeleton>`）。
 * 子节点顺序与 R3F 一致：`rafter.batch` → 圆椽合批 → 单件 → 小连檐 → 定位线；
 * 模板未就绪时对应部分为空 group（与 Suspense fallback 同口径）。
 */
export function buildRafters({ b, octagon = false, resolution, assets }: RafterBuildInput): Group {
  const root = new Group();
  root.name = 'rafter';

  const items = buildRafterItems(b, octagon);
  const built = buildRafterSolids(b, items);
  const tpls: RafterAssetTemplates = {
    rafter: prepareRafterTemplate(assets?.rafter),
    flyrafter: prepareRafterTemplate(assets?.flyrafter),
    cornerbeam: prepareRafterTemplate(assets?.cornerbeam),
    cornerbeamS: prepareRafterTemplate(assets?.cornerbeamS),
  };
  const { batch, round, single } = splitRafterSolids(built.solids);

  root.add(buildRafterBatch(batch, tpls.rafter, tpls.flyrafter));
  for (const inst of buildRoundRafters(round)) root.add(inst);
  for (const s of single) root.add(buildRafterSolid(s, tpls));
  for (const it of built.eaves) {
    const eave = buildCornerEave(it, b.DK);
    if (eave) root.add(eave);
  }
  built.guides.forEach((g, i) => root.add(buildRafterGuide(g, resolution, `rafter.guide.${i}`)));
  return root;
}
