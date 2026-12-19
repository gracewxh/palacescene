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
  type Object3D,
  type Texture,
} from 'three';
import { assetUrl } from '../../assetUrl';
import type { DecorItem } from '../../decor';
import { getFloorGrid, type BData } from '../../core/spec';
import {
  ACA,
  acaBarWindow,
  acaBench,
  acaFlipWindow,
  acaFrame,
  acaGeshanLeaves,
  acaKankuang,
  acaMainDoorLeaf,
  acaRailing,
  acaWall,
  type AcaBox,
  type AcaFrame,
  type AcaMat,
} from '../../core/spec/decorAca';
import { decorBayGeom, validDecorBayIds } from '../../core/spec/decorLayout';
import { up } from '../geom';
import { markShared } from './dispose';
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
] as const;

export const DOOR_KNOCKER_URL = assetUrl(DECOR_ASSET_PATHS[0]);
export const DOOR_NAIL_URL = assetUrl(DECOR_ASSET_PATHS[1]);
export const DOOR_PIN_URL = assetUrl(DECOR_ASSET_PATHS[2]);
export const RAILING_PILLAR_URL = assetUrl(DECOR_ASSET_PATHS[3]);
export const RAILING_VASE_URL = assetUrl(DECOR_ASSET_PATHS[4]);
export const WALL_EAVE_URL = assetUrl(DECOR_ASSET_PATHS[5]);
export const PENDENT_FISH_URL = assetUrl(DECOR_ASSET_PATHS[6]);
export const DECOR_ASSET_URLS: readonly string[] = DECOR_ASSET_PATHS.map(assetUrl);

/** ACA 材质角色 → 贴图（texture.py 的 aData.mat_* 载体对象导出名） */
const TEX_PATHS: Record<AcaMat, string> = {
  window: 'models/decor/tex/matcube-paint-Paint.Red.png',
  wallHead: 'models/decor/tex/matcube-paint-Paint.Red.png',
  wall: 'models/decor/tex/matcube-plaster-Plaster.Red.png',
  wallBottom: 'models/decor/tex/matcube-rock.png',
  doorRing: 'models/decor/tex/paint-bandpanel.jpg',
  doorBottom: 'models/decor/tex/paint-skirtpanel.jpg',
  lattice: 'models/decor/tex/paint-latticepanel-Paint.Lattice.Red.png',
  latticeWan: 'models/decor/tex/paint-lattice-wan-Paint.Lattice.Wan.Red.png',
  green: 'models/decor/tex/matcube-green.png',
  gold: 'models/decor/tex/matcube-gold.png',
  rock: 'models/decor/tex/matcube-rock.png',
  wood: 'models/decor/tex/matcube-wood.png',
  asset: '', // GLB 自带材质
};

/** 棕漆（paint_style != 0）替换 red → brown 的贴图键 */
const BROWN_SWAP: Partial<Record<AcaMat, string>> = {
  window: 'models/decor/tex/matcube-paint-Paint.Brown.png',
  wallHead: 'models/decor/tex/matcube-paint-Paint.Brown.png',
  wall: 'models/decor/tex/matcube-plaster-Plaster.White.png',
  lattice: 'models/decor/tex/paint-latticepanel-Paint.Lattice.Brown.png',
  latticeWan: 'models/decor/tex/paint-lattice-wan-Paint.Lattice.Wan.Brown.png',
};

/** 全部贴图 URL（含棕漆变体），供 BuildingOverlay 预取 */
export const DECOR_TEXTURE_URLS: readonly string[] = [
  ...new Set(
    [...Object.values(TEX_PATHS), ...Object.values(BROWN_SWAP)].filter((u) => u.length > 0),
  ),
];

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
  /** URL → 已加载贴图（BuildingOverlay 从 useStageTextures 汇总） */
  textures?: ReadonlyMap<string, Texture | null> | null;
}

export interface DecorBuildInput {
  b: BData;
  netX?: readonly number[];
  netY?: readonly number[];
  items?: readonly DecorItem[];
  assets?: DecorAssets;
}

/** 材质缓存：贴图来自全局缓存，材质本身标共享，重建时不释放 */
const materialCache = new Map<string, MeshStandardMaterial>();

function materialFor(assets: DecorAssets, role: AcaMat, b: BData): MeshStandardMaterial | null {
  if (role === 'asset') return null;
  const path = (b.paint_style !== 0 ? BROWN_SWAP[role] : undefined) ?? TEX_PATHS[role];
  const fallback = FALLBACK_COLORS[role] ?? '#9c4030';
  const cacheKey = `${path}|${fallback}`;
  const hit = materialCache.get(cacheKey);
  if (hit !== undefined) return hit;
  const tex = path.length > 0 ? (assets.textures?.get(assetUrl(path)) ?? null) : null;
  if (tex !== null) markShared(tex);
  const mat = new MeshStandardMaterial({
    color: tex === null ? fallback : '#ffffff',
    map: tex,
    roughness: 0.86,
    metalness: 0,
    side: DoubleSide,
  });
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

/** 立方体：dim 为 Blender 轴序 [沿开间, 厚, 高] */
function addBox(root: Group, box: AcaBox, mat: MeshStandardMaterial | null): Mesh {
  const [w, d, h] = box.dim;
  const mesh = new Mesh(
    new BoxGeometry(Math.max(0.001, w), Math.max(0.001, h), Math.max(0.001, d)),
    mat ?? new MeshStandardMaterial({ color: FALLBACK_COLORS[box.mat] ?? '#9c4030' }),
  );
  mesh.name = box.name;
  mesh.position.set(...up(box.loc[0], box.loc[1], box.loc[2]));
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  root.add(mesh);
  return mesh;
}

/** 六棱柱：截面为 ACA `drawHexagon` 的六边形（左右尖角、上下可折角） */
function addHexPrism(root: Group, box: AcaBox, mat: MeshStandardMaterial | null): Mesh {
  const [w, d, h] = box.dim;
  const offset = d / Math.tan(Math.PI / 3);
  const bevel = box.bevelSide ?? 0;
  const half = box.hex === 'half';
  // 截面 6 点（x, y），Blender 系
  const pts: Array<[number, number]> = [
    [-w / 2, 0],
    [-w / 2 + (bevel === 0 || bevel === 1 ? offset : 0), d / 2],
    [w / 2 - (bevel === 0 || bevel === 2 ? offset : 0), d / 2],
    [w / 2, 0],
    [w / 2 - (bevel === 0 || bevel === 2 ? offset : 0), half ? 0 : -d / 2],
    [-w / 2 + (bevel === 0 || bevel === 1 ? offset : 0), half ? 0 : -d / 2],
  ];
  const positions: number[] = [];
  const indices: number[] = [];
  // 上下面 + 六个侧面（顶点以 three 系 x=沿开间, y=高, z=进深 写入）
  for (const zSign of [-1, 1]) {
    for (const [px, py] of pts) positions.push(px, (zSign * h) / 2, py);
  }
  for (let i = 1; i < 5; i++) {
    indices.push(0, i, i + 1);
    indices.push(6, 6 + i + 1, 6 + i);
  }
  for (let i = 0; i < 6; i++) {
    const j = (i + 1) % 6;
    indices.push(i, j, 6 + j, i, 6 + j, 6 + i);
  }
  const geom = new BufferGeometry();
  geom.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
  geom.setIndex(indices);
  geom.computeVertexNormals();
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

/** GLB 预制附件实例化，按 ACA 资产原始尺寸缩放到目标 dim */
function addAsset(root: Group, box: AcaBox, scene: Object3D | null | undefined): void {
  if (!scene || !box.asset) return;
  markAssetResources(scene);
  const obj = scene.clone(true);
  prepareStageAsset(obj);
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

/** 把一个 ACA 部件表转成 group 内几何 */
function buildBoxes(out: Group, boxes: readonly AcaBox[], b: BData, assets: DecorAssets): void {
  for (const box of boxes) {
    if (box.asset !== undefined) {
      addAsset(out, box, assetFor(box.asset, assets));
      continue;
    }
    const mat = materialFor(assets, box.mat, b);
    if (box.hex !== undefined) addHexPrism(out, box, mat);
    else if (box.shaft === 'round') addShaft(out, box, mat, false);
    else if (box.shaft === 'tri') addShaft(out, box, mat, true);
    else addBox(out, box, mat);
  }
}

/* ---------------------------------------------------------------------------
 * 隔扇的"仔边 + 棂心"扇心（`buildDoor.py:20 __buildShanxin`）
 * ACA 用 5mm cube 贴棂心图 + 45°倒角仔边框，这里用四边框 + 薄片表达
 * ------------------------------------------------------------------------- */
function shanxinBoxes(
  cx: number,
  w: number,
  h: number,
  z: number,
  border: number,
  b: BData,
  mat: AcaMat = 'lattice',
): AcaBox[] {
  const frameDepth = ACA.BORDER_DEPTH * ACA.PILLAR_D_EAVE * b.DK;
  return [
    {
      name: '仔边上',
      loc: [cx, 0, z + h / 2 - border / 2],
      dim: [w, frameDepth, border],
      mat: 'window',
    },
    {
      name: '仔边下',
      loc: [cx, 0, z - h / 2 + border / 2],
      dim: [w, frameDepth, border],
      mat: 'window',
    },
    {
      name: '仔边左',
      loc: [cx - w / 2 + border / 2, 0, z],
      dim: [border, frameDepth, h],
      mat: 'window',
    },
    {
      name: '仔边右',
      loc: [cx + w / 2 - border / 2, 0, z],
      dim: [border, frameDepth, h],
      mat: 'window',
    },
    {
      name: '棂心',
      loc: [cx, 0, z],
      dim: [Math.max(0.01, w - border * 2), 0.005, Math.max(0.01, h - border * 2)],
      mat,
    },
  ];
}

/* ---------------------------------------------------------------------------
 * 总装
 * ------------------------------------------------------------------------- */

/** 计算一条装修的全部部件组（供构建与测试复用） */
export interface DecorPlan {
  frame: AcaFrame;
  groups: Array<{ name: string; boxes: AcaBox[] }>;
}

export function planDecor(b: BData, axisLength: number, item: DecorItem): DecorPlan {
  const p = item.params;
  const frame = acaFrame(b, axisLength, item.type, p);
  const groups: Array<{ name: string; boxes: AcaBox[] }> = [];

  switch (item.type) {
    case 'wall':
      groups.push({ name: '墙体', boxes: acaWall(b, frame, p) });
      break;
    case 'maindoor': {
      groups.push({ name: '槛框', boxes: acaKankuang({ frame, b, type: item.type, p }) });
      const leaf = acaMainDoorLeaf(frame, p);
      const n = p.door_num === 4 ? 4 : 2;
      const step = (frame.doorWidth / n) * 2;
      for (let i = 0; i < n; i++) {
        const mirrored = i % 2 === 1;
        const x = mirrored ? -step * Math.floor(i / 2 + 1) : step * Math.floor(i / 2);
        groups.push({
          name: `板门门扇.${i}`,
          boxes: leaf.map((box) => ({
            ...box,
            name: `${box.name}.${i}`,
            loc: [box.loc[0] * (mirrored ? -1 : 1) + x, box.loc[1], box.loc[2]] as [
              number,
              number,
              number,
            ],
          })),
        });
      }
      break;
    }
    case 'geshan':
    case 'window': {
      groups.push({ name: '槛框', boxes: acaKankuang({ frame, b, type: item.type, p }) });
      const leaves = acaGeshanLeaves(frame, p);
      const border = ACA.ZIBIAN_WIDTH * frame.pd;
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
            ...shanxinBoxes(
              heart.loc[0],
              heart.dim[0],
              heart.dim[2],
              heart.loc[2],
              border,
              b,
              item.type === 'window' ? 'lattice' : 'lattice',
            ),
          );
        }
        groups.push({ name: `隔扇.${i}`, boxes: [...plain, ...shanxin] });
      }
      break;
    }
    case 'barwindow':
      groups.push({ name: '槛框', boxes: acaKankuang({ frame, b, type: item.type, p }) });
      groups.push({ name: '直棂窗', boxes: acaBarWindow(frame, p) });
      break;
    case 'flipwindow':
      groups.push({ name: '槛框', boxes: acaKankuang({ frame, b, type: item.type, p }) });
      groups.push({ name: '支摘窗', boxes: acaFlipWindow(frame, p) });
      break;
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
    group.rotation.y = -geom.rotZ;
    group.userData.acaPick = true;
    group.userData.decorId = item.id;
    group.userData.bayId = item.bayId;

    const plan = planDecor(b, geom.axisLength, item);
    for (const part of plan.groups) {
      const sub = new Group();
      sub.name = part.name;
      buildBoxes(sub, part.boxes, b, assets);
      group.add(sub);
    }
    root.add(group);
  }
  return root;
}
