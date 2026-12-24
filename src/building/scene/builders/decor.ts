/**
 * 装修层命令式构建器 —— 严格按 ACA 建筑古韵源码构建
 * ---------------------------------------------------------------------------
 * 所有尺寸 / 位置 / 部件序列来自 `core/spec/decorAca.ts`（逐行对齐 ACA 的
 * const.py / buildWall.py / buildDoor.py / buildBalcony.py），本文件只负责把
 * 部件表转成 Three.js 几何，不含任何手调的近似尺寸：
 *
 *   · 盒体 / 六棱柱 / 门轴圆柱 / 三棱棂条 → BoxGeometry / 自定义 BufferGeometry
 *   · 门环 / 门钉 / 门簪 / 望柱 / 净瓶 → `public/models/decor/*.glb` 预制实例
 *   · 漆色 / 棂心 / 裙板 / 绦环 / 抹灰 / 砖石 → `public/models/decor/tex/*` 贴图
 *
 * 局部坐标系：x = 沿开间、y = 进深、z = 标高（Blender 系，z=0 台明面），
 * 经 `up()` 转 three Y-up，绕 Y 转 -rotZ 对齐开间朝向。
 */
import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  CylinderGeometry,
  DoubleSide,
  Group,
  Mesh,
  MeshStandardMaterial,
  RepeatWrapping,
  type Material,
  type Object3D,
  type Texture,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { assetUrl } from '../../assetUrl';
import {
  BUILDING_OPENING_MAX_ANGLE,
  type BuildingOpeningKind,
  type BuildingOpeningMeta,
} from '../../buildingOpenings';
import type { DecorItem } from '../../decor';
import { getFloorGrid, type BData } from '../../core/spec';
import {
  ACA,
  GESHAN_LEAF_ASSET_BASE,
  GESHAN_WINDOW_LEAF_ASSET_BASE,
  MAINDOOR_LEAF_ASSET_BASE,
  acaBarWindow,
  acaBench,
  acaFlipWindowSashes,
  acaFrame,
  FLIPWINDOW_SASH_OPEN_ANGLE,
  acaGeshanLeaves,
  acaKankuang,
  acaMainDoorLeaf,
  acaMainDoorLeafMetrics,
  acaRailing,
  acaWall,
  type AcaBox,
  type AcaFrame,
  type AcaMat,
} from '../../core/spec/decorAca';
import { decorBayGeom, validDecorBayIds } from '../../core/spec/decorLayout';
import { up } from '../geom';
import { isSharedResource, markShared } from './dispose';
import { markAssetResources } from './solid';
import { prepareStageAsset } from '../assets';

/* ---------------------------------------------------------------------------
 * 资产 URL（供 BuildingOverlay 一次性预取）
 * ------------------------------------------------------------------------- */
const DECOR_ASSET_PATHS = [
  'models/decor/door-knocker.glb',
  'models/decor/door-nail.glb',
  'models/decor/door-pin.glb',
  'models/decor/railing-pillar.glb',
  'models/decor/railing-vase.glb',
  'models/decor/wall-eave.glb',
  'models/decor/pendent-fish.glb',
  // 板门扇真实模型（ACA 生成导出）：原扇 / 镜像扇；原点在门轴（铰链）中心
  'models/decor/door-main-leaf.glb',
  'models/decor/door-main-leaf-mirror.glb',
  // 隔扇门扇真实模型（ACA「硬山建筑」模板导出，无内嵌贴图）：原扇 / 镜像扇；原点在门轴中心
  'models/decor/geshan-leaf.glb',
  'models/decor/geshan-leaf-mirror.glb',
  // 隔扇窗扇真实模型（ACA「三间悬山」模板导出，无内嵌贴图）：原扇 / 镜像扇；原点在门轴中心
  'models/decor/geshan-window-leaf.glb',
  'models/decor/geshan-window-leaf-mirror.glb',
] as const;

export const DOOR_KNOCKER_URL = assetUrl(DECOR_ASSET_PATHS[0]);
export const DOOR_NAIL_URL = assetUrl(DECOR_ASSET_PATHS[1]);
export const DOOR_PIN_URL = assetUrl(DECOR_ASSET_PATHS[2]);
export const RAILING_PILLAR_URL = assetUrl(DECOR_ASSET_PATHS[3]);
export const RAILING_VASE_URL = assetUrl(DECOR_ASSET_PATHS[4]);
export const WALL_EAVE_URL = assetUrl(DECOR_ASSET_PATHS[5]);
export const PENDENT_FISH_URL = assetUrl(DECOR_ASSET_PATHS[6]);
export const DOOR_MAIN_LEAF_URL = assetUrl(DECOR_ASSET_PATHS[7]);
export const DOOR_MAIN_LEAF_MIRROR_URL = assetUrl(DECOR_ASSET_PATHS[8]);
export const GESHAN_LEAF_URL = assetUrl(DECOR_ASSET_PATHS[9]);
export const GESHAN_LEAF_MIRROR_URL = assetUrl(DECOR_ASSET_PATHS[10]);
export const GESHAN_WINDOW_LEAF_URL = assetUrl(DECOR_ASSET_PATHS[11]);
export const GESHAN_WINDOW_LEAF_MIRROR_URL = assetUrl(DECOR_ASSET_PATHS[12]);
export const DECOR_ASSET_URLS: readonly string[] = DECOR_ASSET_PATHS.map(assetUrl);

/**
 * ACA 材质角色 → 贴图（texture.py 的 aData.mat_* 载体对象导出名）。
 * 默认即 paint_style 0「清-和玺彩画」：框/门扇红漆，裙板/绦环板彩画，棂心三交六椀红，
 * 直棂条绿漆、金件纯色（空串 = 无底色贴图，用 FALLBACK_COLORS）。
 */
const TEX_PATHS: Record<AcaMat, string> = {
  window: 'models/decor/tex/matcube-paint-Paint.Red.png',
  wallHead: 'models/decor/tex/matcube-paint-Paint.Red.png',
  wall: 'models/decor/tex/matcube-plaster-Plaster.Red.png',
  wallBottom: 'models/decor/tex/matcube-rock.png',
  doorRing: 'models/decor/tex/paint-bandpanel.jpg',
  doorBottom: 'models/decor/tex/paint-skirtpanel.jpg',
  lattice: 'models/decor/tex/paint-latticepanel-Paint.Lattice.Red.png',
  latticeWan: 'models/decor/tex/paint-lattice-wan-Paint.Lattice.Wan.Red.png',
  green: '', // mat_green：Paint.Green.Dark 纯色
  gold: '', // mat_gold：Paint.Gold 纯色
  rock: 'models/decor/tex/matcube-rock.png',
  wood: 'models/decor/tex/matcube-wood.png',
  asset: '', // GLB 自带材质
};

/**
 * paint_style 1「酱油色」（texture.py paintStyle=='1'）：
 * 框/门扇/裙板/绦环板/直棂条全改棕漆（无彩画），棂心/万字锦改棕，墙抹灰改白。
 */
const BROWN_PATHS: Partial<Record<AcaMat, string>> = {
  window: 'models/decor/tex/matcube-paint-Paint.Brown.png',
  wallHead: 'models/decor/tex/matcube-paint-Paint.Brown.png',
  doorRing: 'models/decor/tex/matcube-paint-Paint.Brown.png',
  doorBottom: 'models/decor/tex/matcube-paint-Paint.Brown.png',
  lattice: 'models/decor/tex/paint-latticepanel-Paint.Lattice.Brown.png',
  latticeWan: 'models/decor/tex/paint-lattice-wan-Paint.Lattice.Wan.Brown.png',
  green: 'models/decor/tex/matcube-paint-Paint.Brown.png',
  wall: 'models/decor/tex/matcube-plaster-Plaster.White.png',
};

/**
 * paint_style 3「红漆无彩画」（texture.py paintStyle=='3'）：
 * 裙板/绦环板/直棂条不画彩画改回红漆；框/棂心/墙等其余角色同和玺样式（红漆）。
 */
const RED_NOCAI_PATHS: Partial<Record<AcaMat, string>> = {
  doorRing: 'models/decor/tex/matcube-paint-Paint.Red.png',
  doorBottom: 'models/decor/tex/matcube-paint-Paint.Red.png',
  green: 'models/decor/tex/matcube-paint-Paint.Red.png',
};

/** 按 ACA 彩画样式取贴图路径（style 2 白模项目未用，按样式 0 处理） */
function decorTexPath(role: AcaMat, paintStyle: number): string {
  if (paintStyle === 1) return BROWN_PATHS[role] ?? TEX_PATHS[role];
  if (paintStyle === 3) return RED_NOCAI_PATHS[role] ?? TEX_PATHS[role];
  return TEX_PATHS[role];
}

/**
 * 全部贴图 URL（含棕漆 / 红漆无彩画变体），供 BuildingOverlay 预取。
 * 必须是 `assetUrl()` 解析后的可请求 URL：BuildingOverlay 用本数组作为 textures Map 的 key，
 * materialFor 也按 `assetUrl(path)` 查表——两边必须同一字符串，否则装修贴图全部退回纯色。
 */
export const DECOR_TEXTURE_URLS: readonly string[] = [
  ...new Set(
    [
      ...Object.values(TEX_PATHS),
      ...Object.values(BROWN_PATHS),
      ...Object.values(RED_NOCAI_PATHS),
    ].filter((u) => u.length > 0),
  ),
].map(assetUrl);

/** 兼容旧导出：装修贴图角色键（现由 ACA 材质角色决定） */
export type DecorTexKey = AcaMat;

export interface DecorAssets {
  doorKnocker?: Object3D | null;
  doorNail?: Object3D | null;
  doorPin?: Object3D | null;
  railingPillar?: Object3D | null;
  railingVase?: Object3D | null;
  wallEave?: Object3D | null;
  pendentFish?: Object3D | null;
  /** 板门扇真实模型（door-main-leaf.glb，原点在门轴中心） */
  doorMainLeaf?: Object3D | null;
  /** 板门扇镜像侧（door-main-leaf-mirror.glb，供局部 −X 那一扇用） */
  doorMainLeafMirror?: Object3D | null;
  /** 隔扇门扇真实模型（geshan-leaf.glb，原点在门轴中心） */
  geshanLeaf?: Object3D | null;
  /** 隔扇门扇镜像侧（geshan-leaf-mirror.glb） */
  geshanLeafMirror?: Object3D | null;
  /** 隔扇窗扇真实模型（geshan-window-leaf.glb，原点在门轴中心） */
  geshanWindowLeaf?: Object3D | null;
  /** 隔扇窗扇镜像侧（geshan-window-leaf-mirror.glb） */
  geshanWindowLeafMirror?: Object3D | null;
  /** URL → 已加载贴图（BuildingOverlay 从 useStageTextures 汇总） */
  textures?: ReadonlyMap<string, Texture | null> | null;
}

export interface DecorBuildInput {
  b: BData;
  netX?: readonly number[];
  netY?: readonly number[];
  items?: readonly DecorItem[];
  assets?: DecorAssets;
  /**
   * 静态件几何合批（可选，默认 false）：把每个开间里「无 opening、无资产」的静态子组
   * 按材质合并成单个 Mesh，减少 draw call。默认关闭以保持逐件可拾取 / 按名诊断；
   * 生产整栋构建时开启。门扇 pivot 与 GLB 资产扇不受影响。
   */
  batchStatics?: boolean;
}

/** 材质缓存：贴图来自全局缓存，材质本身标共享，重建时不释放 */
const materialCache = new Map<string, MeshStandardMaterial>();

/** 棂心角色：贴图为 RGBA 透明三交六椀（缝隙 alpha=0），需 alphaTest 镂空并按尺寸平铺 */
const LATTICE_ROLES: ReadonlySet<AcaMat> = new Set(['lattice', 'latticeWan']);

/**
 * 取装修材质（缓存键含贴图路径 / 彩画样式 / UV 约定 / 贴图是否已加载）。
 *   · `space = 'three'`：程序化几何（BufferGeometry / BoxGeometry，v=0 底部），
 *     配 TextureLoader 默认 flipY=true；
 *   · `space = 'gltf'`：ACA 导出 GLB（glTF UV 约定 v=0 顶部），贴图需 flipY=false；
 *     GLB 的 UV 按尺寸平铺（常超出 0..1，如框 UV v −0.36..1.36）→ RepeatWrapping；
 *   · 棂心（lattice / latticeWan）：按尺寸平铺的透明三交六椀 → RepeatWrapping + alphaTest 镂空。
 */
function materialFor(
  assets: DecorAssets,
  role: AcaMat,
  b: BData,
  space: 'three' | 'gltf' = 'three',
): MeshStandardMaterial | null {
  if (role === 'asset') return null;
  const path = decorTexPath(role, b.paint_style);
  const fallback = FALLBACK_COLORS[role] ?? '#9c4030';
  const lattice = LATTICE_ROLES.has(role);
  // 贴图是否已加载也进缓存键：先以无贴图（纯色）建过材质后，贴图到位重建时必须生成新材质
  const src = path.length > 0 ? (assets.textures?.get(assetUrl(path)) ?? null) : null;
  const cacheKey = `${path}|${fallback}|${space}|${src !== null ? 'tex' : 'flat'}|${lattice ? 'cut' : 'solid'}`;
  const hit = materialCache.get(cacheKey);
  if (hit !== undefined) return hit;
  let map = src;
  if (map !== null && (space === 'gltf' || lattice)) {
    // 克隆一份再改采样参数（不改全局贴图缓存，程序化 / GLB 两种 UV 约定共用同一源贴图）
    map = map.clone();
    if (space === 'gltf') map.flipY = false;
    map.wrapS = RepeatWrapping;
    map.wrapT = RepeatWrapping;
    map.needsUpdate = true;
  }
  if (src !== null && map === src) markShared(src);
  const mat = new MeshStandardMaterial({
    color: map === null ? fallback : '#ffffff',
    map,
    roughness: 0.86,
    metalness: 0,
    side: DoubleSide,
    alphaTest: lattice ? 0.5 : 0,
  });
  // 名字 = 贴图路径|底色（供测试与诊断区分彩画样式）；缓存键另含 UV 约定 / 贴图状态 / 镂空
  mat.name = `${path}|${fallback}`;
  markShared(mat);
  materialCache.set(cacheKey, mat);
  return mat;
}

const FALLBACK_COLORS: Partial<Record<AcaMat, string>> = {
  window: '#9c4030',
  wallHead: '#9c4030',
  wall: '#d8cdbb',
  wallBottom: '#8d8172',
  doorRing: '#8d6448',
  doorBottom: '#8a4f35',
  lattice: '#9b4a38',
  latticeWan: '#9b4a38',
  green: '#3f6b4a',
  gold: '#c8a13a',
  rock: '#8d8172',
  wood: '#c8a06a',
};

/* ---------------------------------------------------------------------------
 * 几何原语
 * ------------------------------------------------------------------------- */

/**
 * 带斜切倒角的方盒（24 顶点 = 6 个内缩 b 的主面 + 12 条棱的斜面 + 8 个角三角）。
 * three 局部轴 x=沿开间(w)、y=高(h)、z=进深(d)；单段倒角，与 ACA bevel modifier 1 段一致。
 */
function chamferBoxGeometry(w: number, d: number, h: number, b: number): BufferGeometry {
  const hw = w / 2;
  const hh = h / 2;
  const hd = d / 2;
  const bb = Math.min(b, hw * 0.45, hh * 0.45, hd * 0.45);
  type V = [number, number, number];
  // 三类顶点：分别落在 ±x / ±y / ±z 主面上（另两个轴各内缩 bb）
  const vx = (sx: number, sy: number, sz: number): V => [sx * hw, sy * (hh - bb), sz * (hd - bb)];
  const vy = (sx: number, sy: number, sz: number): V => [sx * (hw - bb), sy * hh, sz * (hd - bb)];
  const vz = (sx: number, sy: number, sz: number): V => [sx * (hw - bb), sy * (hh - bb), sz * hd];
  const quads: V[][] = [];
  const tris: V[][] = [];
  // 6 个主面
  for (const s of [-1, 1]) {
    quads.push([vx(s, -1, -1), vx(s, 1, -1), vx(s, 1, 1), vx(s, -1, 1)]);
    quads.push([vy(-1, s, -1), vy(1, s, -1), vy(1, s, 1), vy(-1, s, 1)]);
    quads.push([vz(-1, -1, s), vz(1, -1, s), vz(1, 1, s), vz(-1, 1, s)]);
  }
  // 12 条棱的斜面：沿 x（y、z 面之间）4 条、沿 y（x、z 面之间）4 条、沿 z（x、y 面之间）4 条
  for (const sy of [-1, 1]) {
    for (const sz of [-1, 1]) {
      quads.push([vy(-1, sy, sz), vy(1, sy, sz), vz(1, sy, sz), vz(-1, sy, sz)]);
    }
  }
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      quads.push([vx(sx, -1, sz), vx(sx, 1, sz), vz(sx, 1, sz), vz(sx, -1, sz)]);
    }
    for (const sy of [-1, 1]) {
      quads.push([vx(sx, sy, -1), vx(sx, sy, 1), vy(sx, sy, 1), vy(sx, sy, -1)]);
    }
  }
  // 8 个角三角
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      for (const sz of [-1, 1]) {
        tris.push([vx(sx, sy, sz), vy(sx, sy, sz), vz(sx, sy, sz)]);
      }
    }
  }
  const out: number[] = [];
  const emit = (a: V, b2: V, c: V): void => {
    // 凸体中心在原点：法向应朝外（与面心同向），否则翻转绕序
    const ux = b2[0] - a[0];
    const uy = b2[1] - a[1];
    const uz = b2[2] - a[2];
    const wx = c[0] - a[0];
    const wy = c[1] - a[1];
    const wz = c[2] - a[2];
    const nx = uy * wz - uz * wy;
    const ny = uz * wx - ux * wz;
    const nz = ux * wy - uy * wx;
    const cx = (a[0] + b2[0] + c[0]) / 3;
    const cy = (a[1] + b2[1] + c[1]) / 3;
    const cz = (a[2] + b2[2] + c[2]) / 3;
    if (nx * cx + ny * cy + nz * cz >= 0) out.push(...a, ...b2, ...c);
    else out.push(...a, ...c, ...b2);
  };
  for (const q of quads) {
    emit(q[0], q[1], q[2]);
    emit(q[0], q[2], q[3]);
  }
  for (const t of tris) emit(t[0], t[1], t[2]);
  const geom = new BufferGeometry();
  geom.setAttribute('position', new BufferAttribute(new Float32Array(out), 3));
  geom.computeVertexNormals();
  return geom;
}

/** 立方体：dim 为 Blender 轴序 [沿开间, 厚, 高] */
function addBox(root: Group, box: AcaBox, mat: MeshStandardMaterial | null): Mesh {
  const [w, d, h] = box.dim;
  const ww = Math.max(0.001, w);
  const dd = Math.max(0.001, d);
  const hh = Math.max(0.001, h);
  const bevel = box.bevel ?? 0;
  const geometry =
    bevel > 0 ? chamferBoxGeometry(ww, dd, hh, bevel) : new BoxGeometry(ww, hh, dd);
  if (box.uvRepeat !== undefined && bevel === 0) {
    // 棂心贴图按物理尺寸平铺（三交六椀 0.17344×0.1m / 万字锦 0.25×0.25m）。
    // 不能直接乘 BoxGeometry 默认 UV：three 的 -Z 面（朝外一面）U 是反的，
    // 会把万字锦镜像；这里按面法线做局部平面投影，前后两面 U 都随 +x、V 都随 +y
    // （与 ACA 实测两面 u/x、v/z 同向一致）。
    const uv = geometry.getAttribute('uv');
    const pos = geometry.getAttribute('position');
    const nor = geometry.getAttribute('normal');
    const [ru, rv] = box.uvRepeat;
    const periU = ww / ru;
    const periV = hh / rv;
    for (let i = 0; i < uv.count; i += 1) {
      const nx = Math.abs(nor.getX(i));
      const ny = Math.abs(nor.getY(i));
      const nz = Math.abs(nor.getZ(i));
      // 以面板中心对齐贴图单元中心 (0.5, 0.5)：ACA 实测坐凳牙子棂心
      // X 中心 → U=0.5、Z 中心 → V=0.5（纹样居中，不切掉半个万字）
      const px = pos.getX(i);
      const py = pos.getY(i);
      const pz = pos.getZ(i);
      let u: number;
      let v: number;
      if (nz >= nx && nz >= ny) {
        u = 0.5 + px / periU;
        v = 0.5 + py / periV;
      } else if (nx >= ny) {
        u = 0.5 + pz / periU;
        v = 0.5 + py / periV;
      } else {
        u = 0.5 + px / periU;
        v = 0.5 + pz / periV;
      }
      uv.setXY(i, u, v);
    }
    uv.needsUpdate = true;
  }
  const mesh = new Mesh(
    geometry,
    mat ?? new MeshStandardMaterial({ color: FALLBACK_COLORS[box.mat] ?? '#9c4030' }),
  );
  mesh.name = box.name;
  mesh.position.set(...up(box.loc[0], box.loc[1], box.loc[2]));
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  root.add(mesh);
  return mesh;
}

/**
 * 隔扇扇心仔边（ACA `buildDoor.__buildZibian`）：45° 倾斜方形剖面的矩形框环。
 * 实测导出 GLB：外框 = 净空 w×h，在扇面内宽 2u1 = border（=ZIBIAN_WIDTH*pd），
 * 进深方向八角剖面半深 w1 = border/√2；平面八角顶点 (±u1, ±u1)/(±u2, ±w1)，
 * u2 = 2*u1 − w1（落在深度最外沿的平口）。dim = [外框宽, 2*w1, 外框高]。
 */
function addZibianFrame(root: Group, box: AcaBox, mat: MeshStandardMaterial | null): Mesh {
  const [W, D, H] = box.dim;
  const w1 = D / 2;
  const u1 = D / (2 * Math.SQRT2);
  const u2 = 2 * u1 - w1;
  // 剖面（in-plane, depth）逆时针 8 点
  const prof: Array<[number, number]> = [
    [-u1, -u1],
    [-u1, u1],
    [-u2, w1],
    [u2, w1],
    [u1, u1],
    [u1, -u1],
    [u2, -w1],
    [-u2, -w1],
  ];
  const pos: number[] = [];
  const tri = (a: number[], b: number[], c: number[]): void => {
    pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
  };
  // 沿 x 挤出的水平条（上 / 下）：in-plane → local y，depth → local z
  const barX = (yCenter: number, len: number): void => {
    const x0 = -len / 2;
    const x1 = len / 2;
    for (let i = 0; i < prof.length; i += 1) {
      const [pa, qa] = prof[i];
      const [pb, qb] = prof[(i + 1) % prof.length];
      const a = [x0, yCenter + pa, qa];
      const b = [x1, yCenter + pa, qa];
      const c = [x1, yCenter + pb, qb];
      const d = [x0, yCenter + pb, qb];
      // 侧面两三角
      tri(a, b, c);
      tri(a, c, d);
      // 端盖
      tri([x0, yCenter, 0], [x0, yCenter + pb, qb], [x0, yCenter + pa, qa]);
      tri([x1, yCenter, 0], [x1, yCenter + pa, qa], [x1, yCenter + pb, qb]);
    }
  };
  // 沿 y 挤出的竖条（左 / 右）：in-plane → local x，depth → local z
  const barY = (xCenter: number, len: number): void => {
    const y0 = -len / 2;
    const y1 = len / 2;
    for (let i = 0; i < prof.length; i += 1) {
      const [pa, qa] = prof[i];
      const [pb, qb] = prof[(i + 1) % prof.length];
      const a = [xCenter + pa, y0, qa];
      const b = [xCenter + pb, y0, qb];
      const c = [xCenter + pb, y1, qb];
      const d = [xCenter + pa, y1, qa];
      tri(a, b, c);
      tri(a, c, d);
      tri([xCenter, y0, 0], [xCenter + pa, y0, qa], [xCenter + pb, y0, qb]);
      tri([xCenter, y1, 0], [xCenter + pb, y1, qb], [xCenter + pa, y1, qa]);
    }
  };
  barX(H / 2 - u1, W);
  barX(-H / 2 + u1, W);
  barY(W / 2 - u1, H - 4 * u1);
  barY(-W / 2 + u1, H - 4 * u1);
  const geom = new BufferGeometry();
  geom.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  geom.computeVertexNormals();
  const mesh = new Mesh(
    geom,
    mat ?? new MeshStandardMaterial({ color: FALLBACK_COLORS.window ?? '#9c4030', side: DoubleSide }),
  );
  mesh.name = box.name;
  mesh.position.set(...up(box.loc[0], box.loc[1], box.loc[2]));
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  root.add(mesh);
  return mesh;
}

type V3 = [number, number, number];

/** 清理凸多边形截面：去重合点与共线中间点（半六棱平背面三点共线） */
function simplifyConvexPolygon(raw: readonly [number, number][]): Array<[number, number]> {
  const dedup: Array<[number, number]> = [];
  for (const p of raw) {
    const last = dedup[dedup.length - 1];
    if (last === undefined || Math.hypot(p[0] - last[0], p[1] - last[1]) > 1e-6) dedup.push([p[0], p[1]]);
  }
  while (dedup.length > 1) {
    const a = dedup[0];
    const z = dedup[dedup.length - 1];
    if (Math.hypot(a[0] - z[0], a[1] - z[1]) <= 1e-6) dedup.pop();
    else break;
  }
  let changed = true;
  while (changed && dedup.length > 3) {
    changed = false;
    for (let i = 0; i < dedup.length; i++) {
      const a = dedup[(i - 1 + dedup.length) % dedup.length];
      const b = dedup[i];
      const c = dedup[(i + 1) % dedup.length];
      const cross = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
      const dot = (b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1]);
      if (Math.abs(cross) < 1e-9 && dot > 0) {
        dedup.splice(i, 1);
        changed = true;
        break;
      }
    }
  }
  return dedup;
}

/**
 * 带斜切倒角的凸棱柱（ACA bevel modifier 1 段 OFFSET）：截面 pts（x, 进深）× 高 h，倒角宽 b。
 * 与 chamferBoxGeometry 同构：主面内缩 b、每条棱由斜面四边条连接、每个顶点由三角封角；
 * 逐面独立顶点 + 平面法线（非索引），凸体中心在原点，绕序按面心自动朝外。
 */
function chamferPrismGeometry(rawPts: readonly [number, number][], h: number, b0: number): BufferGeometry {
  let P = simplifyConvexPolygon(rawPts);
  let area2 = 0;
  for (let i = 0; i < P.length; i++) {
    const a = P[i];
    const c = P[(i + 1) % P.length];
    area2 += a[0] * c[1] - c[0] * a[1];
  }
  if (area2 < 0) P = [...P].reverse();
  const n = P.length;
  const hy = h / 2;
  // 倒角宽上限：不吞掉半高与最短棱
  let minEdge = Infinity;
  for (let i = 0; i < n; i++) {
    const a = P[i];
    const c = P[(i + 1) % n];
    minEdge = Math.min(minEdge, Math.hypot(c[0] - a[0], c[1] - a[1]));
  }
  const b = Math.min(b0, hy * 0.45, minEdge * 0.45);
  // 每条边方向 u 与左（内）法线 nIn；内缩偏移线 dot(q, nIn) = dot(A, nIn) + b
  const u: Array<[number, number]> = [];
  const nIn: Array<[number, number]> = [];
  const lineC: number[] = [];
  for (let i = 0; i < n; i++) {
    const A = P[i];
    const B = P[(i + 1) % n];
    const dx = B[0] - A[0];
    const dz = B[1] - A[1];
    const L = Math.hypot(dx, dz) || 1;
    const ui: [number, number] = [dx / L, dz / L];
    const ni: [number, number] = [-dz / L, dx / L];
    u.push(ui);
    nIn.push(ni);
    lineC.push(A[0] * ni[0] + A[1] * ni[1] + b);
  }
  // 主面（上下盖）内缩多边形顶点 Q_i = 相邻两条偏移线 (i-1) 与 i 的交点
  const Q: Array<[number, number]> = [];
  for (let i = 0; i < n; i++) {
    const i0 = (i - 1 + n) % n;
    const n1 = nIn[i0];
    const n2 = nIn[i];
    const invDet = n1[0] * n2[1] - n1[1] * n2[0];
    if (Math.abs(invDet) < 1e-9) {
      Q.push([P[i][0] - nIn[i][0] * b, P[i][1] - nIn[i][1] * b]);
    } else {
      Q.push([
        (lineC[i0] * n2[1] - lineC[i] * n1[1]) / invDet,
        (n1[0] * lineC[i] - n2[0] * lineC[i0]) / invDet,
      ]);
    }
  }
  const t = hy - b;
  const V = (p: [number, number], y: number): V3 => [p[0], y, p[1]];
  const out: number[] = [];
  const emit = (a: V3, b2: V3, c: V3): void => {
    const ux = b2[0] - a[0];
    const uy = b2[1] - a[1];
    const uz = b2[2] - a[2];
    const wx = c[0] - a[0];
    const wy = c[1] - a[1];
    const wz = c[2] - a[2];
    const nx = uy * wz - uz * wy;
    const ny = uz * wx - ux * wz;
    const nz = ux * wy - uy * wx;
    const cx = (a[0] + b2[0] + c[0]) / 3;
    const cy = (a[1] + b2[1] + c[1]) / 3;
    const cz = (a[2] + b2[2] + c[2]) / 3;
    if (nx * cx + ny * cy + nz * cz >= 0) out.push(...a, ...b2, ...c);
    else out.push(...a, ...c, ...b2);
  };
  const poly = (pts: V3[]): void => {
    for (let k = 1; k + 1 < pts.length; k++) emit(pts[0], pts[k], pts[k + 1]);
  };
  // 1) 上下盖（内缩多边形）
  poly(Q.map((p) => V(p, hy)));
  poly(Q.map((p) => V(p, -hy)));
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const aIn = P[i];
    const bIn = P[j];
    const ua: [number, number] = [aIn[0] + u[i][0] * b, aIn[1] + u[i][1] * b];
    const ub: [number, number] = [bIn[0] - u[i][0] * b, bIn[1] - u[i][1] * b];
    // 2) 侧面：高 [-t, t]，沿棱两端各内缩 b
    poly([V(ua, t), V(ub, t), V(ub, -t), V(ua, -t)]);
    // 3) 上下棱斜面：盖内缩边 ↔ 侧面顶底内缩边
    poly([V(Q[i], hy), V(Q[j], hy), V(ub, t), V(ua, t)]);
    poly([V(Q[i], -hy), V(Q[j], -hy), V(ub, -t), V(ua, -t)]);
    // 4) 竖直棱斜面：顶点 P_i 处，前一条棱末端内缩点 ↔ 本条棱起端内缩点
    const iPrev = (i - 1 + n) % n;
    const pPrev: [number, number] = [P[i][0] - u[iPrev][0] * b, P[i][1] - u[iPrev][1] * b];
    const pNext: [number, number] = [P[i][0] + u[i][0] * b, P[i][1] + u[i][1] * b];
    poly([V(pPrev, t), V(pNext, t), V(pNext, -t), V(pPrev, -t)]);
    // 5) 顶点封角三角（上下各一）
    emit(V(Q[i], hy), V(pPrev, t), V(pNext, t));
    emit(V(Q[i], -hy), V(pPrev, -t), V(pNext, -t));
  }
  const geom = new BufferGeometry();
  geom.setAttribute('position', new BufferAttribute(new Float32Array(out), 3));
  geom.computeVertexNormals();
  return geom;
}

/**
 * 六棱台（墙体签尖：顶面收分）：底面 = 墙身顶面截面 pts，顶面 = pts 的进深 y × taperY（x 不变），高 h。
 * 顶点写法同 addHexPrism（x=沿开间, y=高, z=进深）；逐面独立顶点计算平面法线，各斜面无渐变。
 */
function taperedHexGeometry(
  rawPts: readonly [number, number][],
  h: number,
  taperY: number,
): BufferGeometry {
  const out: number[] = [];
  type V3 = [number, number, number];
  const emit = (a: V3, b: V3, c: V3): void => {
    const ux = b[0] - a[0];
    const uy = b[1] - a[1];
    const uz = b[2] - a[2];
    const wx = c[0] - a[0];
    const wy = c[1] - a[1];
    const wz = c[2] - a[2];
    const nx = uy * wz - uz * wy;
    const ny = uz * wx - ux * wz;
    const nz = ux * wy - uy * wx;
    // 凸体（几何中心在原点、含原点）：面法线 · 面重心 > 0 即朝外，否则翻转绕序
    const gx = a[0] + b[0] + c[0];
    const gy = a[1] + b[1] + c[1];
    const gz = a[2] + b[2] + c[2];
    if (nx * gx + ny * gy + nz * gz >= 0) out.push(...a, ...b, ...c);
    else out.push(...a, ...c, ...b);
  };
  const bottom: V3[] = rawPts.map(([px, py]) => [px, -h / 2, py]);
  const top: V3[] = rawPts.map(([px, py]) => [px, h / 2, py * taperY]);
  for (let i = 1; i + 1 < bottom.length; i++) emit(bottom[0], bottom[i], bottom[i + 1]);
  for (let i = 1; i + 1 < top.length; i++) emit(top[0], top[i], top[i + 1]);
  for (let i = 0; i < bottom.length; i++) {
    const j = (i + 1) % bottom.length;
    emit(bottom[i], bottom[j], top[j]);
    emit(bottom[i], top[j], top[i]);
  }
  const geom = new BufferGeometry();
  geom.setAttribute('position', new BufferAttribute(new Float32Array(out), 3));
  geom.computeVertexNormals();
  return geom;
}

/** 六棱柱：截面为 ACA `drawHexagon` 的六边形（左右尖角、上下可折角） */
function addHexPrism(root: Group, box: AcaBox, mat: MeshStandardMaterial | null): Mesh {
  const [w, d, h] = box.dim;
  const offset = d / Math.tan(Math.PI / 3);
  const bevel = box.bevelSide ?? 0;
  const half = box.hex === 'half';
  // 半六棱（连楹 / 门楹）：直径（最宽平边）在 y = 0（贴槛的里侧皮），
  // 弧顶朝 −Y（屋里）收窄到 y = −d/2 —— 实测 ACA 槛框：门楹 y=−0.0576 处最宽 0.418、
  // y=−0.1651 处收窄到 0.166。
  const dy = half ? -d / 2 : d / 2;
  // 截面 6 点（x, y），Blender 系
  const pts: Array<[number, number]> = [
    [-w / 2, 0],
    [-w / 2 + (bevel === 0 || bevel === 1 ? offset : 0), dy],
    [w / 2 - (bevel === 0 || bevel === 2 ? offset : 0), dy],
    [w / 2, 0],
    [w / 2 - (bevel === 0 || bevel === 2 ? offset : 0), half ? 0 : -d / 2],
    [-w / 2 + (bevel === 0 || bevel === 1 ? offset : 0), half ? 0 : -d / 2],
  ];
  const edgeBevel = box.bevel ?? 0;
  const taperY = box.taperY;
  let geom: BufferGeometry;
  if (taperY !== undefined && taperY !== 1) {
    geom = taperedHexGeometry(pts, h, taperY);
  } else if (edgeBevel > 0) {
    geom = chamferPrismGeometry(pts, h, edgeBevel);
  } else {
    const positions: number[] = [];
    const indices: number[] = [];
    // 上下面 + 六个侧面（顶点以 three 系 x=沿开间, y=高, z=进深 写入）
    for (const zSign of [-1, 1]) {
      for (const [px, py] of pts) positions.push(px, (zSign * h) / 2, py);
    }
    for (let i = 1; i < 5; i++) {
      // 底面（−h/2）朝外 −Y、顶面（+h/2）朝外 +Y（平面法线下绕序必须朝外，否则受光反向）
      indices.push(0, i + 1, i);
      indices.push(6, 6 + i, 6 + i + 1);
    }
    for (let i = 0; i < 6; i++) {
      const j = (i + 1) % 6;
      indices.push(i, j, 6 + j, i, 6 + j, 6 + i);
    }
    // 逐面独立顶点（非索引）+ computeVertexNormals = 平面法线：六棱面之间不共用顶点，
    // 避免平均法线把大平面染成明暗渐变（榻板/槛墙/下碱/墙体/门楹应棱角分明）
    const flatPositions = new Float32Array(indices.length * 3);
    for (let k = 0; k < indices.length; k++) {
      const vi = indices[k] * 3;
      flatPositions[k * 3] = positions[vi];
      flatPositions[k * 3 + 1] = positions[vi + 1];
      flatPositions[k * 3 + 2] = positions[vi + 2];
    }
    geom = new BufferGeometry();
    geom.setAttribute('position', new BufferAttribute(flatPositions, 3));
    geom.computeVertexNormals();
  }
  const mesh = new Mesh(
    geom,
    mat ??
      new MeshStandardMaterial({ color: FALLBACK_COLORS[box.mat] ?? '#9c4030', side: DoubleSide }),
  );
  mesh.name = box.name;
  mesh.position.set(...up(box.loc[0], box.loc[1], box.loc[2]));
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  root.add(mesh);
  return mesh;
}

/** 门轴圆柱（shaft round）/ 直棂三棱柱（shaft tri） */
function addShaft(root: Group, box: AcaBox, mat: MeshStandardMaterial | null, tri: boolean): Mesh {
  const [w, , h] = box.dim;
  const geom = new CylinderGeometry(
    Math.max(0.001, w / 2),
    Math.max(0.001, w / 2),
    Math.max(0.001, h),
    tri ? 3 : 12,
  );
  const mesh = new Mesh(
    geom,
    mat ?? new MeshStandardMaterial({ color: FALLBACK_COLORS[box.mat] ?? '#9c4030' }),
  );
  mesh.name = box.name;
  mesh.position.set(...up(box.loc[0], box.loc[1], box.loc[2]));
  if (tri) {
    mesh.scale.z = 0.5; // ACA: lintiaoObj.scale.y = 0.5（进深方向压扁）
    mesh.rotation.y = Math.PI;
  }
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  root.add(mesh);
  return mesh;
}

/** 把克隆体上所有网格的材质统一换成 mat（不改进模板场景） */
function setAssetMaterial(obj: Object3D, mat: MeshStandardMaterial | null): void {
  if (mat === null) return;
  obj.traverse((o) => {
    if ((o as Mesh).isMesh !== true) return;
    (o as Mesh).material = mat;
  });
}

/** 把克隆体上材质名 = fromName 的网格换材质（如板门门板 GLB 模板材质 Paint.Brown） */
function replaceAssetMaterial(
  obj: Object3D,
  fromName: string,
  mat: MeshStandardMaterial | null,
): void {
  if (mat === null) return;
  obj.traverse((o) => {
    const mesh = o as Mesh;
    if (mesh.isMesh !== true) return;
    const cur = mesh.material;
    const list = Array.isArray(cur) ? cur : [cur];
    if (list.some((m) => (m as { name?: string } | null | undefined)?.name === fromName)) {
      mesh.material = mat;
    }
  });
}

/**
 * ACA 彩画样式对 GLB 附件的材质规则（texture.py paint()）：
 *   · 门簪 M_MENZAN / 净瓶（栏杆 M_RAILING）：样式 0 保留附带原材质（红漆 + 金/绿）；
 *     样式 1 整件改棕漆、样式 3 整件改红漆（mat_oilpaint → 所有面）
 *   · 望柱（栏杆 M_RAILING）：样式 0/3 原红漆，样式 1 改棕漆
 *   · 门钉 / 铺首 / 门环 M_GOLD：三种样式都是金漆，不换
 */
function restyleAsset(
  obj: Object3D,
  kind: NonNullable<AcaBox['asset']>,
  b: BData,
  assets: DecorAssets,
): void {
  const style = b.paint_style;
  if ((kind === 'pin' || kind === 'railingVase') && (style === 1 || style === 3)) {
    // GLB 附件（glTF UV 约定）→ 用 flipY=false 的材质
    setAssetMaterial(obj, materialFor(assets, 'window', b, 'gltf'));
    return;
  }
  if (kind === 'railingPillar' && style === 1) {
    setAssetMaterial(obj, materialFor(assets, 'window', b, 'gltf'));
  }
}

/** GLB 预制附件实例化，按 ACA 资产原始尺寸缩放到目标 dim */
function addAsset(
  root: Group,
  box: AcaBox,
  scene: Object3D | null | undefined,
  b: BData,
  assets: DecorAssets,
): void {
  if (!scene || !box.asset) return;
  markAssetResources(scene);
  const obj = scene.clone(true);
  prepareStageAsset(obj);
  restyleAsset(obj, box.asset, b, assets);
  obj.name = box.name;
  const [w, d, h] = box.dim;
  // ACA copyObject 后按 dimensions 等比缩放：这里用目标 dim / GLB 基准 dim
  const base = ASSET_BASE_DIM[box.asset];
  obj.scale.set(w / base[0], h / base[1], d / base[2]);
  obj.position.set(...up(box.loc[0], box.loc[1], box.loc[2]));
  root.add(obj);
}

/** 从 GLB 读出的基准包围盒（glTF 轴序 x, y(高), z(厚)） */
const ASSET_BASE_DIM: Record<NonNullable<AcaBox['asset']>, [number, number, number]> = {
  knocker: [0.1999, 0.3, 0.0769],
  nail: [0.0951, 0.0951, 0.0734],
  pin: [0.2391, 0.2071, 0.5991],
  railingPillar: [0.144, 1.3, 0.144],
  railingVase: [0.3639, 0.3744, 0.08],
};

function assetFor(
  asset: NonNullable<AcaBox['asset']>,
  assets: DecorAssets,
): Object3D | null | undefined {
  switch (asset) {
    case 'knocker':
      return assets.doorKnocker;
    case 'nail':
      return assets.doorNail;
    case 'pin':
      return assets.doorPin;
    case 'railingPillar':
      return assets.railingPillar;
    case 'railingVase':
      return assets.railingVase;
  }
}

/** 隔扇门扇 / 隔扇窗扇 GLB 的材质名 → 本项目材质角色（按彩画样式换贴图） */
const GESHAN_LEAF_ROLES: Record<string, AcaMat> = {
  'Paint.Red': 'window', // 边梃 / 抹头 / 门轴 / 仔边
  'Paint.BandPanel': 'doorRing', // 绦环板
  'Paint.SkirtPanel': 'doorBottom', // 裙板（隔扇窗无此件）
  'Paint.Lattice.Red': 'lattice', // 棂心三交六椀
};

/**
 * 隔扇门扇 / 隔扇窗扇按 GLB 子网格的原材质名换成当前彩画样式对应材质：
 * 样式 0 和玺（红框 + 彩画裙板/绦环 + 红棂心）、样式 1 酱油（全棕）、样式 3 红漆无彩画。
 */
function restyleGeshanLeaf(obj: Object3D, b: BData, assets: DecorAssets): void {
  obj.traverse((o) => {
    const mesh = o as Mesh;
    if (mesh.isMesh !== true) return;
    const cur = mesh.material;
    const list = Array.isArray(cur) ? cur : [cur];
    let changed = false;
    const next = list.map((m) => {
      const role = GESHAN_LEAF_ROLES[(m as { name?: string } | null)?.name ?? ''];
      if (role === undefined) return m;
      changed = true;
      // GLB 是 glTF UV 约定（v=0 顶部）且按尺寸平铺，用 flipY=false + Repeat 的材质
      return materialFor(assets, role, b, 'gltf') ?? m;
    });
    if (changed) mesh.material = Array.isArray(cur) ? next : next[0];
  });
}

/**
 * 门扇真实 GLB（板门扇 / 隔扇门扇）：原点是 ACA 门轴（铰链）中心；挂进铰链 pivot 组
 * （`spec.offset` 的 y = 门轴中心离台明面高度）。
 */
function addLeafAsset(
  pivot: Group,
  spec: DecorPlanLeafAsset,
  scene: Object3D,
  b: BData,
  assets: DecorAssets,
): void {
  markAssetResources(scene);
  const obj = scene.clone(true);
  prepareStageAsset(obj);
  if (
    spec.key === 'geshanLeaf' ||
    spec.key === 'geshanLeafMirror' ||
    spec.key === 'geshanWindowLeaf' ||
    spec.key === 'geshanWindowLeafMirror'
  ) {
    restyleGeshanLeaf(obj, b, assets);
  } else if (b.paint_style !== 1) {
    // 导出 GLB 的模板是「歇山仿宋四铺作」（paint_style=1 酱油色），门板材质为 Paint.Brown：
    //   · 样式 1 酱油色 → 保留 GLB 自带棕漆材质；
    //   · 样式 0 和玺 / 样式 3 红漆无彩画 → ACA 板门门扇都用红漆（板门本身不画彩画），换红漆材质。
    // 门钉/铺首/门环是 Paint.Gold 金漆，三种样式不变。
    replaceAssetMaterial(obj, 'Paint.Brown', materialFor(assets, 'window', b, 'gltf'));
  }
  obj.name = LEAF_ASSET_NAME;
  obj.position.set(...spec.offset);
  obj.scale.set(...spec.scale);
  pivot.add(obj);
}

/** 资产扇在 pivot 组内的对象名（测试与诊断用） */
export const LEAF_ASSET_NAME = '门扇模型';

/** 读资产扇（缺一不可：没有真实 GLB 时退回程序化盒体） */
function leafSceneFor(key: DecorPlanLeafAsset['key'], assets: DecorAssets): Object3D | null {
  switch (key) {
    case 'doorMainLeaf':
      return assets.doorMainLeaf ?? null;
    case 'doorMainLeafMirror':
      return assets.doorMainLeafMirror ?? null;
    case 'geshanLeaf':
      return assets.geshanLeaf ?? null;
    case 'geshanLeafMirror':
      return assets.geshanLeafMirror ?? null;
    case 'geshanWindowLeaf':
      return assets.geshanWindowLeaf ?? null;
    case 'geshanWindowLeafMirror':
      return assets.geshanWindowLeafMirror ?? null;
  }
}

/**
 * 静态子组合批：把 `sub` 直属的普通 Mesh 按材质引用分桶，同桶 ≥2 个时把各自的
 * 局部变换烘焙进几何后用 `mergeGeometries` 合成一个 Mesh（保持世界位置 / UV / 法线不变）。
 *
 * 只处理「无 opening、无资产」的静态子组；GLB 资产子树（门簪 / 望柱 / 门扇模型）与
 * 带 doorId / windowId 的 pivot 不传进来，因此合批不会破坏开合与资产换材质。
 * 拾取靠开间 group 上的 `decorId` 沿父链解析，合并 Mesh 仍在 group 内，拾取不变。
 *
 * @returns 合并掉的 Mesh 数（用于测试 / 诊断）。
 */
export function batchStaticDecorGroup(sub: Group): number {
  /** mergeGeometries 要求同批属性集合与 index 状态一致，签名不同必须分开 */
  const geomSig = (g: BufferGeometry): string =>
    `${Object.keys(g.attributes).sort().join(',')}|${g.index === null ? 'n' : 'i'}`;
  type Bucket = { material: Material; meshes: Mesh[] };
  const buckets = new Map<string, Bucket>();
  const direct: Array<{ mesh: Mesh; material: Material }> = [];
  for (const child of sub.children) {
    const mesh = child as Mesh;
    if ((mesh as { isMesh?: boolean }).isMesh !== true) continue;
    const mat = mesh.material;
    if (Array.isArray(mat) || mat === undefined) continue;
    // 资产克隆子树的几何是共享的（markAssetResources），不能合批 / 释放
    if (isSharedResource(mesh.geometry)) continue;
    direct.push({ mesh, material: mat });
  }
  for (const { mesh, material } of direct) {
    // 桶键 = 材质引用 uuid + 几何签名（属性集合 + index 状态）
    const bucketKey = `${material.uuid}|${geomSig(mesh.geometry)}`;
    let b = buckets.get(bucketKey);
    if (b === undefined) {
      b = { material, meshes: [] };
      buckets.set(bucketKey, b);
    }
    b.meshes.push(mesh);
  }

  let mergedAway = 0;
  for (const bucket of buckets.values()) {
    if (bucket.meshes.length < 2) continue;
    // 先把每个 mesh 的局部变换烘焙到克隆几何（不动原几何，失败可原样回退）
    sub.updateMatrix();
    const parts = bucket.meshes.map((m) => {
      m.updateMatrix();
      const g = m.geometry.clone();
      g.applyMatrix4(m.matrix);
      return g;
    });
    const combined = mergeGeometries(parts, false);
    // 烘焙用临时几何释放；合并用的是新 BufferGeometry，原几何下面单独释放
    for (const g of parts) g.dispose();
    if (combined === null) continue; // 属性不一致时保留原样，绝不丢几何

    const mesh = new Mesh(combined, bucket.material);
    mesh.name = `${sub.name}.batch`;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    for (const m of bucket.meshes) {
      sub.remove(m);
      // 原始自建几何释放；材质是 materialCache 里 markShared 的共享材质，不释放
      m.geometry.dispose();
    }
    sub.add(mesh);
    mergedAway += bucket.meshes.length - 1;
  }
  return mergedAway;
}

/** 把一个 ACA 部件表转成 group 内几何 */
function buildBoxes(out: Group, boxes: readonly AcaBox[], b: BData, assets: DecorAssets): void {
  for (const box of boxes) {
    if (box.asset !== undefined) {
      addAsset(out, box, assetFor(box.asset, assets), b, assets);
      continue;
    }
    const mat = materialFor(assets, box.mat, b);
    if (box.profile === 'zibian') addZibianFrame(out, box, mat);
    else if (box.hex !== undefined) addHexPrism(out, box, mat);
    else if (box.shaft === 'round') addShaft(out, box, mat, false);
    else if (box.shaft === 'tri') addShaft(out, box, mat, true);
    else addBox(out, box, mat);
  }
}

/* ---------------------------------------------------------------------------
 * 隔扇的"仔边 + 棂心"扇心（`buildDoor.py:20 __buildShanxin`）
 * ACA 用 5mm cube 贴棂心图 + 45°倒角仔边框，这里用四边框 + 薄片表达
 * ------------------------------------------------------------------------- */

/** 棂心三交六椀贴图每个重复单元的物理尺寸 [宽, 高]（m，实测 ACA 导出 GLB 的 UV 密度：3.5378 次 / 0.6136m、16.7089 次 / 1.6709m） */
const LATTICE_UV_PERIOD = [0.17344, 0.1] as const;
function shanxinBoxes(
  cx: number,
  w: number,
  h: number,
  z: number,
  border: number,
  b: BData,
  mat: AcaMat = 'lattice',
): AcaBox[] {
  void b;
  const innerW = Math.max(0.01, w - border * 2);
  const innerH = Math.max(0.01, h - border * 2);
  return [
    {
      // 实测 ACA GLB：仔边为 45° 倾斜方形（八角）剖面的矩形框环，外框 = 净空 w×h，
      // 进深 2w1 = border*√2（居中于扇厚），不再铺满边梃全厚。
      name: '仔边',
      loc: [cx, 0, z],
      dim: [w, border * Math.SQRT2, h],
      mat: 'window',
      profile: 'zibian',
    },
    {
      name: '棂心',
      loc: [cx, 0, z],
      dim: [innerW, 0.005, innerH],
      mat,
      // 三交六椀按物理尺寸平铺（实测 ACA GLB 棂心 UV：0.6136m 宽 3.5378 次、1.6709m 高 16.7089 次
      // → 每重复 0.17344m × 0.1m）
      uvRepeat: [innerW / LATTICE_UV_PERIOD[0], innerH / LATTICE_UV_PERIOD[1]],
    },
  ];
}

/* ---------------------------------------------------------------------------
 * 总装
 * ------------------------------------------------------------------------- */

/** 整扇可开合（门扇 / 窗扇）的铰链信息 */
export interface DecorPlanOpening {
  kind: BuildingOpeningKind;
  /** 铰链位置：Blender 系 [x=沿开间, y=进深]（取门轴中心） */
  pivot: [number, number];
  /** 绕铰链轴的旋转符号：Y 轴时使扇面朝局部 −Z（屋里）打开；X 轴时为负 → 下缘朝 +Z（屋外） */
  sign: number;
  /** 开合轴：缺省 'y'（门轴竖轴）；'x' = 支摘窗上扇绕顶边水平轴向外支起 */
  axis?: 'x';
  /** 铰链高度（Blender z，台明面起算）；缺省 0（门轴 / 窗轴通高） */
  height?: number;
  /** 最大开启角（rad）；缺省 BUILDING_OPENING_MAX_ANGLE（90°） */
  maxAngle?: number;
}

/**
 * 板门扇真实 GLB 的放置信息（`door-main-leaf.glb` / 镜像件，原点 = 门轴中心）。
 * 坐标与 ACA 真实输出一致：门扇挂在槛框里侧半厚（开间局部 +Y 为外面，门轴在 −Y 半侧）。
 */
export interface DecorPlanLeafAsset {
  /** GLB 资产键：原扇 / 镜像扇（二者均以铰链为原点正向摆放） */
  key:
    | 'doorMainLeaf'
    | 'doorMainLeafMirror'
    | 'geshanLeaf'
    | 'geshanLeafMirror'
    | 'geshanWindowLeaf'
    | 'geshanWindowLeafMirror';
  /** 铰链在开间局部坐标 [x=沿开间, y=进深]（Blender 系） */
  pivot: [number, number];
  /** GLB 在 pivot 组内的 three 局部偏移：x=沿开间 / y=离台明面高度 / z=进深 */
  offset: [number, number, number];
  /** GLB 相对基准的缩放 [宽, 高, 厚]（当前参数与导出模板一致时为 [1,1,1]） */
  scale: [number, number, number];
}

export interface DecorPlanGroup {
  name: string;
  boxes: AcaBox[];
  /** 有值时构建成铰链 pivot 组（挂在门轴处），供 E 键开合动画驱动 */
  opening?: DecorPlanOpening;
  /** 有值时优先用真实 GLB 板门扇；资产缺失时退回 boxes + opening 的程序化几何 */
  leafAsset?: DecorPlanLeafAsset;
}

/** 计算一条装修的全部部件组（供构建与测试复用） */
export interface DecorPlan {
  frame: AcaFrame;
  groups: DecorPlanGroup[];
}

/**
 * 扇的铰链 = 该扇「门轴」部件的中心。
 * 古建门窗一律向内开（绕铰链朝局部 −Z = 屋里）：绕 Y 正向转会把 +X 端转向 −Z，
 * 所以自由端在轴右侧（centerX − pivot > 0）→ sign=+1，在轴左侧 → sign=−1。
 */
function hingeOfLeaf(
  boxes: readonly AcaBox[],
  kind: BuildingOpeningKind,
  centerX: number,
): DecorPlanOpening | undefined {
  const hinge = boxes.find(
    (box) => box.name.startsWith('门轴.') || box.name.startsWith('隔扇.门轴.'),
  );
  if (hinge === undefined) return undefined;
  const pivot: [number, number] = [hinge.loc[0], hinge.loc[1]];
  const sign = centerX - pivot[0] < 0 ? -1 : 1;
  return { kind, pivot, sign };
}

export function planDecor(b: BData, axisLength: number, item: DecorItem): DecorPlan {
  const p = item.params;
  const frame = acaFrame(b, axisLength, item.type, p);
  const groups: DecorPlanGroup[] = [];

  switch (item.type) {
    case 'wall':
      groups.push({ name: '墙体', boxes: acaWall(b, frame, p) });
      break;
    case 'maindoor': {
      groups.push({ name: '槛框', boxes: acaKankuang({ frame, b, type: item.type, p }) });
      const leaf = acaMainDoorLeaf(frame, p);
      const metrics = acaMainDoorLeafMetrics(frame, p);
      const n = p.door_num === 4 ? 4 : 2;
      // 真实板门扇 GLB 只适用于 2 扇 + 5 路门钉（导出的 ACA 模板即此规格）；
      // 4 扇（ACA 实为无门钉的窄扇）或其它门钉路数仍走程序化盒体。
      const useLeafAsset = n === 2 && p.door_ding_num === 5;
      // ACA buildDoor.py:585-598：第二扇是第一扇关于开间中心 x=0 的整扇镜像
      // （loc.x 取反，scale.x=-1）；四扇再把外侧一对按 fourOffset 往两边扩。
      // 单扇几何本身偏在 +X 一侧，镜像自然落到 −X 对称位置，无需额外 step 平移。
      const pairStep = frame.doorWidth / n;
      for (let i = 0; i < n; i++) {
        const mirrored = i % 2 === 1;
        const pair = Math.floor(i / 2);
        const x = pair * pairStep * (mirrored ? -1 : 1);
        const boxes: AcaBox[] = leaf.map((box) => ({
          ...box,
          name: `${box.name}.${i}`,
          loc: [box.loc[0] * (mirrored ? -1 : 1) + x, box.loc[1], box.loc[2]] as [
            number,
            number,
            number,
          ],
        }));
        const panel = boxes.find((box) => box.name.startsWith('门扇.'));
        const opening = panel === undefined ? undefined : hingeOfLeaf(boxes, 'door', panel.loc[0]);
        groups.push({
          name: `板门门扇.${i}`,
          boxes,
          opening,
          leafAsset:
            useLeafAsset && opening !== undefined
              ? {
                  key: mirrored ? 'doorMainLeafMirror' : 'doorMainLeaf',
                  // 真实 ACA 门扇在里侧半厚：开间局部 +Y 为外面时门轴 y = −doorY（metrics 已带符号）；
                  // 左右扇 x 对称（局部 +X 扇 = ACA 右扇经本程序外面翻转后的世界左扇）
                  pivot: [mirrored ? -metrics.hingeX : metrics.hingeX, metrics.doorY],
                  // GLB 原点 = 门轴中心，离台明面 doorZ（three 局部 y 向上）
                  offset: [0, metrics.doorZ, 0],
                  scale: [
                    metrics.leafW / MAINDOOR_LEAF_ASSET_BASE.width,
                    metrics.shaftH / MAINDOOR_LEAF_ASSET_BASE.height,
                    frame.pd / MAINDOOR_LEAF_ASSET_BASE.pd,
                  ],
                }
              : undefined,
        });
      }
      break;
    }
    case 'geshan':
    case 'window': {
      const isWindow = item.type === 'window';
      groups.push({ name: '槛框', boxes: acaKankuang({ frame, b, type: item.type, p }) });
      // 隔扇窗（槛窗）走 4 抹无裙板布局，隔扇门按满做（5 抹含裙板）
      const leaves = acaGeshanLeaves(frame, p, isWindow);
      const border = ACA.ZIBIAN_WIDTH * frame.pd;
      // 真实隔扇扇 GLB（均按 DEFAULT_BDATA 导出）：
      //   · 隔扇门 5 抹 → geshan-leaf（硬山模板）；· 隔扇窗 5 抹且 4 扇 → geshan-window-leaf（三间悬山模板）
      //   柱高 / 开间 / 模数不同时按三轴比例缩放（与板门扇同法）；非 5 抹 / 隔扇窗 6 扇走对齐后的程序化几何
      const num = p.door_num === 6 ? 6 : p.door_num === 4 ? 4 : 2;
      const geshanW = frame.doorWidth / num - ACA.GESHAN_GAP;
      const useLeafAsset = isWindow
        ? p.gap_num === GESHAN_WINDOW_LEAF_ASSET_BASE.gapNum && num !== 6
        : p.gap_num === GESHAN_LEAF_ASSET_BASE.gapNum;
      const assetBase = isWindow ? GESHAN_WINDOW_LEAF_ASSET_BASE : GESHAN_LEAF_ASSET_BASE;
      for (let i = 0; i < leaves.length; i++) {
        const leaf = leaves[i];
        // 隔扇部件表已在 acaGeshanLeaves 抬高到扇心，这里转为 boxes
        const boxes = leaf.parts.map((part) => ({
          ...part,
          name: `${part.name}.${i}`,
          loc: [part.loc[0] * (leaf.flipped ? -1 : 1) + leaf.x, part.loc[1], part.loc[2]] as [
            number,
            number,
            number,
          ],
        }));
        // 抹头 / 绦环 / 裙板 / 边梃 / 门轴按 ACA 部件表原样构建
        const plain = boxes.filter((box) => box.part !== '扇心');
        // 扇心按 ACA __buildShanxin：仔边环绕 + 5mm 棂心薄片
        const shanxin: AcaBox[] = [];
        for (const heart of boxes.filter((box) => box.part === '扇心')) {
          shanxin.push(
            ...shanxinBoxes(heart.loc[0], heart.dim[0], heart.dim[2], heart.loc[2], border, b),
          );
        }
        const opening = hingeOfLeaf(boxes, isWindow ? 'window' : 'door', leaf.x);
        const hinge = boxes.find((box) => box.name.startsWith('隔扇.门轴.'));
        groups.push({
          name: `隔扇.${i}`,
          boxes: [...plain, ...shanxin],
          opening,
          leafAsset:
            useLeafAsset && opening !== undefined && hinge !== undefined
              ? {
                  key: isWindow
                    ? leaf.flipped
                      ? 'geshanWindowLeafMirror'
                      : 'geshanWindowLeaf'
                    : leaf.flipped
                      ? 'geshanLeafMirror'
                      : 'geshanLeaf',
                  pivot: opening.pivot,
                  // GLB 原点 = 门轴中心；竖直方向离台明面的高度取门轴部件中心
                  offset: [0, hinge.loc[2], 0],
                  // 与导出基准（扇宽 0.844、扇高见各 BASE、pd 0.384）一致时恰为 [1,1,1]
                  scale: [
                    geshanW / assetBase.width,
                    leaf.leafHeight / assetBase.height,
                    frame.pd / assetBase.pd,
                  ],
                }
              : undefined,
        });
      }
      break;
    }
    case 'barwindow':
      groups.push({ name: '槛框', boxes: acaKankuang({ frame, b, type: item.type, p }) });
      groups.push({ name: '直棂窗', boxes: acaBarWindow(frame, p) });
      break;
    case 'flipwindow': {
      groups.push({ name: '槛框', boxes: acaKankuang({ frame, b, type: item.type, p }) });
      // 支摘窗四幅：下两幅（摘窗）固定；上两幅（支窗）各以顶边为铰链轴，向外支起 30°
      for (const sash of acaFlipWindowSashes(frame, p)) {
        groups.push({
          name: `支摘窗.${sash.upper ? '上扇' : '下扇'}.${sash.key}`,
          boxes: sash.boxes,
          opening: sash.upper
            ? {
                kind: 'window',
                pivot: [sash.x, 0],
                sign: -1, // rotation.x = −angle：下缘朝局部 +Z（屋外）抬出
                axis: 'x',
                height: sash.top,
                maxAngle: FLIPWINDOW_SASH_OPEN_ANGLE,
              }
            : undefined,
        });
      }
      break;
    }
    case 'railing':
      groups.push({ name: '栏杆', boxes: acaRailing(frame, p) });
      break;
    case 'bench':
      groups.push({ name: '坐凳', boxes: acaBench(frame, p, b) });
      break;
  }
  return { frame, groups };
}

/**
 * 装修层：按 items 逐条在柱网上定位并建模；非法开间（柱网变化后残留）跳过。
 * 返回的 group 直接挂到建筑的 head 层（台明面之上、柱网同坐标系）。
 */
export function buildDecorations({
  b,
  netX,
  netY,
  items = [],
  assets = {},
  batchStatics = false,
}: DecorBuildInput): Group {
  const root = new Group();
  root.name = 'decorations';
  if (items.length === 0 || b.is_showWalls === false) return root;
  const grid = getFloorGrid(b);
  const xs = netX !== undefined ? [...netX] : grid.netX;
  const ys = netY !== undefined ? [...netY] : grid.netY;
  const valid = validDecorBayIds(xs, ys);

  for (const item of items) {
    if (!valid.has(item.bayId)) continue;
    const geom = decorBayGeom(b, xs, ys, item.bayId);
    if (geom === null) continue;
    const group = new Group();
    group.name = `decor.${item.type}.${item.bayId}`;
    group.position.set(...up(geom.center[0], geom.center[1], geom.center[2]));
    // 外面背离柱网中心：默认局部 +Y 面朝中心时，绕竖轴翻 180°
    group.rotation.y = -geom.rotZ + (geom.outwardFlip ? Math.PI : 0);
    group.userData.acaPick = true;
    group.userData.decorId = item.id;
    group.userData.bayId = item.bayId;

    const plan = planDecor(b, geom.axisLength, item);
    for (const part of plan.groups) {
      if (part.opening !== undefined) {
        // 门扇 / 窗扇：pivot 落在门轴处，扇内几何相对 pivot 平移；闭合时与原位置逐点重合
        const leafScene =
          part.leafAsset === undefined ? null : leafSceneFor(part.leafAsset.key, assets);
        const [pivotX, pivotY] =
          part.leafAsset !== undefined && leafScene !== null
            ? part.leafAsset.pivot
            : part.opening.pivot;
        const pivotZ = part.opening.height ?? 0;
        const pivot = new Group();
        pivot.name = part.name;
        pivot.position.set(...up(pivotX, pivotY, pivotZ));
        if (part.leafAsset !== undefined && leafScene !== null) {
          // 板门扇真实 GLB：以铰链为原点挂进 pivot，位置/缩放由 planDecor 按 ACA 尺寸给出
          addLeafAsset(pivot, part.leafAsset, leafScene, b, assets);
        } else {
          const shifted: AcaBox[] = part.boxes.map((box) => ({
            ...box,
            loc: [box.loc[0] - pivotX, box.loc[1] - pivotY, box.loc[2] - pivotZ] as [
              number,
              number,
              number,
            ],
          }));
          buildBoxes(pivot, shifted, b, assets);
        }
        const meta: BuildingOpeningMeta = {
          id: item.id,
          kind: part.opening.kind,
          sign: part.opening.sign,
          axis: part.opening.axis ?? 'y',
          maxAngle: part.opening.maxAngle ?? BUILDING_OPENING_MAX_ANGLE,
        };
        pivot.userData.opening = meta;
        if (part.opening.kind === 'door') pivot.userData.doorId = item.id;
        else pivot.userData.windowId = item.id;
        group.add(pivot);
        continue;
      }
      const sub = new Group();
      sub.name = part.name;
      buildBoxes(sub, part.boxes, b, assets);
      if (batchStatics) batchStaticDecorGroup(sub);
      group.add(sub);
    }
    root.add(group);
  }
  return root;
}
