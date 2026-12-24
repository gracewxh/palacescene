/**
 * 霸王拳（命令式构建）—— 对应 Stage.tsx 的 `Bawangquans`（阶段 2 批 3 替换）
 * ---------------------------------------------------------------------------
 * 资产 `bawangquan.glb`（原点在顶面中心、几何向下 0.384、长轴局部 X）。
 * 数据尺寸 = [长 1D, 厚 0.5D, 高 0.8D]（D = 檐柱径 6DK）。
 *
 * 与 R3F 对照件对齐：
 *   · 模板 = scene.clone(true) + prepareAsset（FrontSide / 阴影）；
 *   · 实例矩阵 = compose(up(location), rotY(−rotation[2]),
 *       scale(dim[0]/0.5, dim[2]/0.384, dim[1]/0.28))；
 *   · `AssetInstanceBatch` → `buildAssetBatch`（name `bwq.batch.<i>p/m`）。
 */
import { Group, Matrix4, Quaternion, Vector3, type Object3D } from 'three';
import { assetUrl } from '../../assetUrl';
import { getBawangquanData, getFloorGrid, type BData } from '../../core/spec';
import { prepareStageAsset } from '../assets';
import { up } from '../geom';
import { buildAssetBatch } from './batch';

export const BAWANGQUAN_URL = assetUrl('/models/bawangquan.glb');
/** 资产在 glTF 空间的原始尺寸（导出后实测） */
export const BAWANGQUAN_ASSET_DIM: [number, number, number] = [0.5, 0.384, 0.28];

export interface BawangquanBuildInput {
  b: BData;
  /** 实测柱网（缺省由 getFloorGrid 计算） */
  netX?: readonly number[];
  netY?: readonly number[];
  /** bawangquan.glb 资产场景；未就绪传 null */
  scene?: Object3D | null;
  /** 组合接缝隐藏的额枋柱对 ID：父额枋隐藏时其霸王拳一并收掉 */
  hiddenFangIds?: ReadonlySet<string>;
}

/** 构建霸王拳：根 group 下一个合批子 group */
export function buildBawangquan({
  b,
  netX,
  netY,
  scene,
  hiddenFangIds,
}: BawangquanBuildInput): Group {
  const root = new Group();
  root.name = 'bawangquan';
  if (!scene) return root;

  const grid = getFloorGrid(b);
  const xs = netX !== undefined ? [...netX] : grid.netX;
  const ys = netY !== undefined ? [...netY] : grid.netY;
  const items = getBawangquanData(b, xs, ys).filter(
    (it) => !hiddenFangIds?.has(it.fangID),
  );
  if (items.length === 0) return root;

  const tpl = scene.clone(true);
  prepareStageAsset(tpl);
  const matrices = items.map((it) =>
    new Matrix4().compose(
      new Vector3(...up(it.location[0], it.location[1], it.location[2])),
      new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), -it.rotation[2]),
      new Vector3(
        it.dimensions[0] / BAWANGQUAN_ASSET_DIM[0],
        it.dimensions[2] / BAWANGQUAN_ASSET_DIM[1],
        it.dimensions[1] / BAWANGQUAN_ASSET_DIM[2],
      ),
    ),
  );
  root.add(buildAssetBatch({ root: tpl, matrices, name: 'bwq.batch' }));
  return root;
}
