/**
 * 雀替（命令式构建）—— 对应 Stage.tsx 的 `Queti`（阶段 2 批 3 替换）
 * ---------------------------------------------------------------------------
 * 资产 `queti.glb` 里有三个节点：queti-short / queti-mid / queti-long，原点在
 * 柱中心、局部 −X 向开间内伸出、竖向 0 → −6DK（内侧雀替插斗已烘在一起）。
 * 每个开间两件（两端柱各一件），朝向由 spec 的 Blender Rz 给出；三档各自合批。
 *
 * 与 R3F 对照件对齐：
 *   · 模板节点从原 scene 直接取（`getObjectByName`）+ prepareAsset（FrontSide / 阴影），
 *     与对照分支一样就地改资产材质，几何 / 材质后续标共享；
 *   · 实例矩阵 = compose(up(location), rotY(−rotation[2]), scale(it.scale))；
 *   · `AssetInstanceBatch` → `buildAssetBatch`（name `queti.<variant>.batch.<i>p/m`）。
 */
import { Group, Matrix4, Quaternion, Vector3, type Object3D } from 'three';
import { assetUrl } from '../../assetUrl';
import {
  getFloorGrid,
  getQuetiData,
  quetiNodeName,
  type BData,
  type QuetiItem,
} from '../../core/spec';
import { prepareStageAsset } from '../assets';
import { up } from '../geom';
import { buildAssetBatch } from './batch';

export const QUETI_URL = assetUrl('/models/queti.glb');

export interface QuetiBuildInput {
  b: BData;
  /** 实测柱网（缺省由 getFloorGrid 计算） */
  netX?: readonly number[];
  netY?: readonly number[];
  /** queti.glb 资产场景；未就绪传 null */
  scene?: Object3D | null;
  /**
   * 与装修互斥的开间（ACA：除栏杆 / 坐凳外，做装修的开间不再做雀替）。
   * 缺省为空集，保持既有几何不变。
   */
  excludeBayIds?: ReadonlySet<string>;
}

/** 雀替三档节点（不存在 / 未就绪返回空对象） */
export function quetiTemplates(scene: Object3D): Partial<Record<QuetiItem['variant'], Object3D>> {
  const out: Partial<Record<QuetiItem['variant'], Object3D>> = {};
  for (const v of ['short', 'mid', 'long'] as const) {
    const n = scene.getObjectByName(quetiNodeName(v));
    if (n) {
      prepareStageAsset(n);
      out[v] = n;
    }
  }
  return out;
}

/** 构建雀替：根 group 下每个变体一个合批子 group */
export function buildQueti({ b, netX, netY, scene, excludeBayIds }: QuetiBuildInput): Group {
  const root = new Group();
  root.name = 'queti';
  if (!scene) return root;

  const grid = getFloorGrid(b);
  const xs = netX !== undefined ? [...netX] : grid.netX;
  const ys = netY !== undefined ? [...netY] : grid.netY;
  const all = getQuetiData(b, xs, ys);
  const items =
    excludeBayIds === undefined || excludeBayIds.size === 0
      ? all
      : all.filter((it) => !excludeBayIds.has(it.fangID));
  if (items.length === 0) return root;

  const tpl = quetiTemplates(scene);
  // 三个变体各自合批（不同几何），每个变体一组实例矩阵
  const groups: Record<string, Matrix4[]> = {};
  for (const it of items) {
    (groups[it.variant] ??= []).push(
      new Matrix4().compose(
        new Vector3(...up(it.location[0], it.location[1], it.location[2])),
        new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), -it.rotation[2]),
        new Vector3(...it.scale),
      ),
    );
  }

  for (const [variant, matrices] of Object.entries(groups)) {
    const node = tpl[variant as QuetiItem['variant']];
    if (!node) continue;
    root.add(buildAssetBatch({ root: node, matrices, name: `queti.${variant}.batch` }));
  }
  return root;
}
