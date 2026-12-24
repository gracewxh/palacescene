/**
 * 额枋族（命令式构建）—— 对应 Stage.tsx 的 `Fangs` / `Jinfangs` / `FangBeamMesh`
 * ---------------------------------------------------------------------------
 * 数据：`getEfangData` / `getJinfangData`（柱脚系绝对高度，见 Stage.tsx 注释）。
 *   · `efang` / `efang_small` —— 六棱柱几何（两端削尖 + 逐角倒圆）+ 一根一幅彩画；
 *   · `youedianban` —— 由额垫板，源码 addCube 方盒 + 公母草贴图 → 资产 `youedianban.glb`；
 *   · `jinfang` —— 金枋，红漆方梁 → 资产 `paint_red.glb`（每 2m 一幅）。
 *
 * 资产 / 贴图异步加载（`scene/assets.ts`）：
 *   · 彩画 8 档贴图 + fang_big / fang_small 材质基座；未全部就绪时与 R3F 的
 *     `<Suspense fallback={null}>` 同口径 —— 不产出任何枋（返回空 group）；
 *   · 由额垫板 / 金枋等 SolidAsset 见 `./solid.ts`。
 *
 * 与 R3F 对照件逐项对齐：
 *   · 六棱柱截面点序 / 倒圆段数 3 / 挤出深度 H / 循环置换矩阵 / 立方体投影 UV；
 *   · 材质基座取 GLB 首个 mesh 材质 clone + 替换 map（按槽位缓存 + 共享标记）；
 *   · 垫板 / 小额枋位置 = 父额枋位置 + 相对 z 偏移，朝向取父额枋 rotation；
 *   · 倒角宽 = FANG_BEVEL × DK / DEFAULT_DK。
 */
import {
  ExtrudeGeometry,
  Float32BufferAttribute,
  FrontSide,
  Group,
  Mesh,
  Shape,
  type BufferGeometry,
  type Material,
  type Object3D,
  type Texture,
} from 'three';
import { assetUrl } from '../../assetUrl';
import {
  DEFAULT_DK,
  getEfangData,
  getFloorGrid,
  getJinfangData,
  type BData,
  type FangItem,
  type FangSlot,
} from '../../core/spec';
import { up } from '../geom';
import { instanceQuaternion } from '../instance';
import { markShared } from './dispose';
import { buildSolidAsset } from './solid';

/* ---------------------------------------------------------------------------
 * 共享常量（R3F 对照分支从 builders 导入，避免两处漂移）
 * ------------------------------------------------------------------------- */

/** 倒角宽 `const.BEVEL_EXHIGH`（米），源码再按 `DK / DEFAULT_DK` 缩放 */
export const FANG_BEVEL = 0.04;

/** 8 张额枋彩画（`Paint.Fang.XL/L/M/S` + 异色四档） */
export const FANG_TEX_KEYS = ['xl', 'l', 'm', 's'] as const;
export const FANG_TEX_URLS = FANG_TEX_KEYS.flatMap((k) => [
  assetUrl(`/textures/fang/fang_${k}.png`),
  assetUrl(`/textures/fang/fang_${k}_alt.png`),
]);

export const FANG_BIG_URL = assetUrl('/models/solid/fang_big.glb');
export const FANG_SMALL_URL = assetUrl('/models/solid/fang_small.glb');
export const YOUEDIANBAN_URL = assetUrl('/models/solid/youedianban.glb');
export const PAINT_RED_URL = assetUrl('/models/solid/paint_red.glb');

/** 资产在 glTF 空间的原始尺寸（Stage.tsx `SOLID_ASSET_DIM.fang_big` / `fang_small`） */
export const FANG_BIG_BASE_DIM: [number, number, number] = [6.13, 0.48, 0.38];
export const FANG_SMALL_BASE_DIM: [number, number, number] = [6.13, 0.48, 0.38];

/** 由额垫板 `Plate.Grass`：长 6.13 × 高 0.16 × 厚 0.08（SOLID_ASSET_DIM.youedianban） */
export const YOUEDIANBAN_BASE_DIM: [number, number, number] = [6.13, 0.16, 0.08];
/** 红漆方梁 `Paint.Red`：长 2m（= __setTileMat cubesize） */
export const PAINT_RED_BASE_DIM: [number, number, number] = [2, 1, 1];

/* ---------------------------------------------------------------------------
 * 额枋几何（六边形截面 + 倒圆 + 立方体投影 UV）
 * ------------------------------------------------------------------------- */

/** 逐角圆角（直线分段近似圆弧，段数与源码 bevel segments 一致） */
export function roundedPolygon(
  pts: Array<[number, number]>,
  r: number,
  seg: number,
): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const P = pts[i];
    const A = pts[(i - 1 + n) % n];
    const B = pts[(i + 1) % n];
    const ux = A[0] - P[0];
    const uy = A[1] - P[1];
    const vx = B[0] - P[0];
    const vy = B[1] - P[1];
    const lu = Math.hypot(ux, uy);
    const lv = Math.hypot(vx, vy);
    if (lu < 1e-9 || lv < 1e-9) {
      out.push(P);
      continue;
    }
    const ax = ux / lu;
    const ay = uy / lu;
    const bx = vx / lv;
    const by = vy / lv;
    const cosT = Math.max(-1, Math.min(1, ax * bx + ay * by));
    const half = Math.acos(cosT) / 2;
    const t = r / Math.tan(half);
    // 切线长超过邻边一半时退化为尖角（极短跨、极小截面时）
    if (!isFinite(t) || t > lu * 0.45 || t > lv * 0.45) {
      out.push(P);
      continue;
    }
    const p0: [number, number] = [P[0] + ax * t, P[1] + ay * t];
    const p1: [number, number] = [P[0] + bx * t, P[1] + by * t];
    const mx = ax + bx;
    const my = ay + by;
    const lm = Math.hypot(mx, my);
    if (lm < 1e-9) {
      out.push(P);
      continue;
    }
    const cx = P[0] + (mx / lm) * (r / Math.sin(half));
    const cy = P[1] + (my / lm) * (r / Math.sin(half));
    const a0 = Math.atan2(p0[1] - cy, p0[0] - cx);
    const a1 = Math.atan2(p1[1] - cy, p1[0] - cx);
    let da = a1 - a0;
    while (da > Math.PI) da -= 2 * Math.PI;
    while (da < -Math.PI) da += 2 * Math.PI;
    for (let k = 0; k <= seg; k++) {
      const a = a0 + (da * k) / seg;
      const q: [number, number] = [cx + Math.cos(a) * r, cy + Math.sin(a) * r];
      const prev = out[out.length - 1];
      if (prev && Math.hypot(prev[0] - q[0], prev[1] - q[1]) < 1e-7) continue;
      out.push(q);
    }
  }
  return out;
}

/**
 * 额枋几何：六边形截面（两端削尖）+ 倒圆，长轴 = three X、高 = Y、厚 = Z。
 * `L / T / H` 是 golden 的 dimensions（长、厚、高）。
 */
export function fangBeamGeometry(L: number, T: number, H: number, bevel: number): BufferGeometry {
  const off = T / Math.tan(Math.PI / 3); // 源码 offset（沿长轴内缩量）
  const hl = L / 2;
  const ht = T / 2;
  // ACA 坐标（x 长 / y 厚），截面顺序与 drawHexagon 一致
  const poly: Array<[number, number]> = [
    [-hl, 0],
    [-hl + off, ht],
    [hl - off, ht],
    [hl, 0],
    [hl - off, -ht],
    [-hl + off, -ht],
  ];
  const r = Math.min(bevel, T / 3, H / 3, off / 2);
  const pts = roundedPolygon(poly, r, 3);
  const shape = new Shape();
  shape.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) shape.lineTo(pts[i][0], pts[i][1]);
  shape.closePath();
  const geo = new ExtrudeGeometry(shape, {
    depth: H,
    bevelEnabled: false,
    steps: 1,
    curveSegments: 1,
  });
  geo.translate(0, 0, -H / 2);
  // ACA(x,y,z) → three(x,z,−y)：交换 y/z 是镜像，绕 X 转 −90° 保持绕序/法线
  geo.rotateX(-Math.PI / 2);

  // 立方体投影 UV（源码 `UvUnwrap(uvType.CUBE, scaleToBounds=True)`）：
  //   正面（±Z，厚面）u 沿长、v 沿高 —— 整幅铺满，箍头正好落在两端柱头；
  //   端头斜面（±X）u 沿厚、v 沿高；顶底面（±Y）u 沿长、v 沿厚。
  const pos = geo.getAttribute('position');
  const nor = geo.getAttribute('normal');
  const uv = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const nx = Math.abs(nor.getX(i));
    const ny = Math.abs(nor.getY(i));
    const nz = Math.abs(nor.getZ(i));
    let u: number;
    let v: number;
    if (nz >= nx && nz >= ny) {
      u = (x + hl) / L;
      v = (y + H / 2) / H;
    } else if (ny >= nx) {
      u = (x + hl) / L;
      v = (z + T / 2) / T;
    } else {
      u = (z + T / 2) / T;
      v = (y + H / 2) / H;
    }
    uv[i * 2] = u;
    uv[i * 2 + 1] = v;
  }
  geo.setAttribute('uv', new Float32BufferAttribute(uv, 2));
  geo.computeBoundingSphere();
  return geo;
}

/** 几何缓存（同跨同断面的枋共用一个 geometry；标记共享，重建时不释放） */
const fangGeoCache = new Map<string, BufferGeometry>();
export function fangBeamGeometryCached(
  L: number,
  T: number,
  H: number,
  bevel: number,
): BufferGeometry {
  const key = `${L.toFixed(4)}|${T.toFixed(4)}|${H.toFixed(4)}|${bevel.toFixed(4)}`;
  let g = fangGeoCache.get(key);
  if (!g) {
    g = markShared(fangBeamGeometry(L, T, H, bevel));
    fangGeoCache.set(key, g);
  }
  return g;
}

/* ---------------------------------------------------------------------------
 * 额枋材质（GLB 基座 clone + 替换彩画 map；按「基座场景 + 槽位」缓存）
 * ------------------------------------------------------------------------- */

interface MaterialCarrier {
  isMesh?: boolean;
  material?: Material | Material[];
}

function firstMaterial(scene: Object3D): Material | null {
  let base: Material | null = null;
  scene.traverse((o) => {
    const mesh = o as unknown as MaterialCarrier;
    if (base || mesh.isMesh !== true) return;
    const raw = mesh.material;
    base = Array.isArray(raw) ? (raw[0] ?? null) : (raw ?? null);
  });
  return base;
}

interface CachedFangMaterial {
  tex: Texture;
  mat: Material;
}

/** 材质基座场景 → (槽位 key → { 贴图, 克隆材质 }) */
const fangMatCaches = new WeakMap<Object3D, Map<string, CachedFangMaterial>>();

/**
 * 取某个彩画槽位的材质。`textures` 为 `FANG_TEX_URLS` 同序数组（全部就绪）。
 * 基座场景或贴图缺失时返回 null（调用方跳过该件）。
 *
 * `frontSide`：是否把克隆材质的 side 归一到 FrontSide。对照分支里 `fang_big`
 * 的共享基座材质会被 DgFangs 的 `SolidAsset`（useSolidAsset → prepareAsset）
 * 改成 FrontSide，而 `fang_small` 没走 SolidAsset、保持 GLB 原始 DoubleSide；
 * 命令式分支的 GLTF 缓存不经过那次副作用，必须按基座分别对齐（否则阴影渲染
 * 面不同，额枋会比对照分支亮/暗一档）。
 */
export function fangMaterialOf(
  baseScene: Object3D | null | undefined,
  textures: readonly Texture[] | null | undefined,
  slot: FangSlot,
  frontSide = false,
): Material | null {
  if (!baseScene || !textures) return null;
  const idx = FANG_TEX_KEYS.indexOf(slot.tex) * 2 + (slot.alt ? 1 : 0);
  const tex = textures[idx];
  if (tex === undefined) return null;
  const key = `${slot.tex}${slot.alt ? '_alt' : ''}${frontSide ? '|front' : ''}`;
  let cache = fangMatCaches.get(baseScene);
  if (cache === undefined) {
    cache = new Map();
    fangMatCaches.set(baseScene, cache);
  }
  const hit = cache.get(key);
  if (hit !== undefined && hit.tex === tex) return hit.mat;
  const base = firstMaterial(baseScene);
  if (base === null) return null;
  const mat = base.clone();
  if (frontSide) mat.side = FrontSide;
  (mat as unknown as { map: Texture }).map = tex;
  mat.needsUpdate = true;
  markShared(mat);
  cache.set(key, { tex, mat });
  return mat;
}

/* ---------------------------------------------------------------------------
 * 构建器
 * ------------------------------------------------------------------------- */

export interface EfangAssets {
  bigBase?: Object3D | null;
  smallBase?: Object3D | null;
  youedianban?: Object3D | null;
  /** `FANG_TEX_URLS` 同序 8 张贴图；未全部就绪传 null */
  textures?: readonly Texture[] | null;
}

export interface EfangBuildInput {
  b: BData;
  /** 实测柱网（缺省由 getFloorGrid 计算） */
  netX?: readonly number[];
  netY?: readonly number[];
  assets?: EfangAssets;
  /**
   * 组合建筑里要隐藏的额枋柱对 ID（来自 `hidden_ids` 的 `fang#` 项）。
   * 大额枋 / 由额垫板 / 小额枋 1:1 共用 fangID，按同一集合过滤。
   * 单栋传空集（缺省）时行为不变。
   */
  hiddenFangIds?: ReadonlySet<string>;
}

/**
 * 额枋族：`efang` / `efang_small`（六棱柱 + 彩画）与 `youedianban`（垫板资产）。
 * 根 group 下每件一个 mesh（name `fang.<type>.<fangID>`），与 R3F `Fangs` 一致。
 */
export function buildEfang({ b, netX, netY, assets, hiddenFangIds }: EfangBuildInput): Group {
  const root = new Group();
  root.name = 'efang';
  const grid = getFloorGrid(b);
  const xs = netX !== undefined ? [...netX] : grid.netX;
  const ys = netY !== undefined ? [...netY] : grid.netY;
  const all = getEfangData(b, xs, ys);
  const items =
    hiddenFangIds === undefined || hiddenFangIds.size === 0
      ? all
      : all.filter((it) => !hiddenFangIds.has(it.fangID));
  if (items.length === 0) return root;

  /** 倒角宽随斗口缩放（源码 `addModifierBevel` 内 `width × DK/DEFAULT_DK`） */
  const bevel = FANG_BEVEL * (b.DK / DEFAULT_DK);
  /** fangID → 额枋（垫板/小额枋的定位与朝向母本） */
  const parent = new Map<string, FangItem>();
  for (const it of items) if (it.type === 'efang') parent.set(it.fangID, it);

  const bigBase = assets?.bigBase ?? null;
  const smallBase = assets?.smallBase ?? null;
  const textures = assets?.textures ?? null;
  const youedianban = assets?.youedianban ?? null;

  for (const it of items) {
    const p = parent.get(it.fangID);
    // 额枋自己就是绝对坐标；其余两件 = 父额枋位置 + 相对偏移
    const base: [number, number, number] =
      it.type === 'efang' || !p
        ? [it.location[0], it.location[1], it.location[2]]
        : [p.location[0], p.location[1], p.location[2] + it.location[2]];
    const [span, depth, height] = it.dimensions;
    const rot = it.type === 'efang' ? it.rotation : (p?.rotation ?? it.rotation);

    // 由额垫板：源码 `addCube` 方盒 + 公母草贴图 → 资产 `Plate.Grass`
    if (it.type === 'youedianban') {
      const node = buildSolidAsset({
        scene: youedianban,
        baseDim: YOUEDIANBAN_BASE_DIM,
        dim: [span, height, depth],
        location: base,
        rotation: rot,
        name: `fang.${it.type}.${it.fangID}`,
      });
      if (node) root.add(node);
      continue;
    }

    const slot = it.slot ?? { tex: 'xl' as const, alt: false };
    const mat = fangMaterialOf(
      it.type === 'efang' ? bigBase : smallBase,
      textures,
      slot,
      it.type === 'efang',
    );
    if (mat === null) continue;
    const mesh = new Mesh(fangBeamGeometryCached(span, depth, height, bevel), mat);
    mesh.name = `fang.${it.type}.${it.fangID}`;
    mesh.position.set(...up(base[0], base[1], base[2]));
    mesh.quaternion.copy(instanceQuaternion(rot));
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    root.add(mesh);
  }
  return root;
}

export interface JinfangBuildInput {
  b: BData;
  /** 实测柱网（缺省由 getFloorGrid 计算） */
  netX?: readonly number[];
  netY?: readonly number[];
  /** paint_red.glb 资产模板；未就绪传 null（与 Suspense fallback 同口径） */
  scene?: Object3D | null;
}

/** 金枋（红漆方梁，资产 paint_red；name `jinfang.<fangID>`） */
export function buildJinfang({ b, netX, netY, scene }: JinfangBuildInput): Group {
  const root = new Group();
  root.name = 'jinfang';
  const grid = getFloorGrid(b);
  const xs = netX !== undefined ? [...netX] : grid.netX;
  const ys = netY !== undefined ? [...netY] : grid.netY;
  const items = getJinfangData(b, xs, ys);
  if (items.length === 0 || !scene) return root;

  for (const it of items) {
    const node = buildSolidAsset({
      scene,
      baseDim: PAINT_RED_BASE_DIM,
      // 数据 [长, 厚, 高] → 资产 [长, 高, 厚]
      dim: [it.dimensions[0], it.dimensions[2], it.dimensions[1]],
      location: it.location,
      rotation: it.rotation,
      name: `jinfang.${it.fangID}`,
    });
    if (node) root.add(node);
  }
  return root;
}
