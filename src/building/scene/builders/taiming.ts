/**
 * 台明（命令式构建）—— 对应 Stage.tsx 的 `TaimingPlatform`（阶段 2 批 1 替换）
 * ---------------------------------------------------------------------------
 * spec：`getTaimingData(b, netX, netY)` 输出 5 类盒体（夯土 / 方砖 / 埋墙角柱 /
 * 阶条石 / 陡板，带 mirror_axis 镜像展开）。渲染侧把展开后的盒体按
 * 「颜色 + 透明度」合批成 InstancedMesh（单位盒 + 每实例缩放矩阵）。
 *
 * 与 R3F 对照件逐项对齐：
 *   · 颜色 / roughness 0.96 / 合批键 / 实例矩阵（up 换轴 + dim 轴序）；
 *   · `order`（组合第几栋）：polygonOffset 逐栋递增 + 根节点竖向微抬 1.2 mm，
 *     避免相邻台明共面 z-fighting；
 *   · castShadow / receiveShadow / frustumCulled=false / computeBoundingSphere。
 */
import {
  BoxGeometry,
  Group,
  InstancedMesh,
  Matrix4,
  MeshStandardMaterial,
  Quaternion,
  Vector3,
} from 'three';
import { getFloorGrid, getTaimingData, type BData, type TaimingItem } from '../../core/spec';
import { up } from '../geom';
import { markShared } from './dispose';

/** 单位盒（所有台明批次共享，不随对象树释放） */
const UNIT_BOX = markShared(new BoxGeometry(1, 1, 1));

/** 台明 5 类盒体的配色（与 Stage.tsx 对照版一致） */
export const TAIMING_COLORS: Record<TaimingItem['type'], string> = {
  earth: '#9b8d73',
  floor: '#d7cfc0',
  corner: '#91836b',
  around: '#b4a98f',
  side_brick: '#c8bfae',
};

export interface TaimingBox {
  key: string;
  /** three 世界（本栋局部）坐标，已做 up 换轴 */
  loc: [number, number, number];
  /** three 轴序尺寸（x, y, z） */
  dim: [number, number, number];
  color: string;
  opacity: number;
}

/** spec 盒体 → 实际摆放盒体（镜像展开）。纯函数，供构建与测试复用 */
export function taimingBoxesFromItems(items: readonly TaimingItem[]): TaimingBox[] {
  const out: TaimingBox[] = [];
  const push = (
    it: TaimingItem,
    sx: number,
    sy: number,
    suffix: string,
    color: string,
    opacity = 1,
  ) => {
    const L = it.location;
    const D = it.dimensions;
    out.push({
      key: `${it.type}-${out.length}-${suffix}`,
      loc: [L[0] * sx, L[1] * sy, L[2]],
      dim: [D[0], D[2], D[1]], // Blender (x,y,z) → three (x,z,y)
      color,
      opacity,
    });
  };
  for (const it of items) {
    switch (it.type) {
      case 'earth':
        push(it, 1, 1, 'earth', TAIMING_COLORS.earth);
        break;
      case 'floor':
        push(it, 1, 1, 'floor', TAIMING_COLORS.floor);
        break;
      case 'corner':
        // 埋头角柱 X/Y 四面镜像（buildPlatform.py:189-193）
        for (const sx of [1, -1])
          for (const sy of [1, -1]) push(it, sx, sy, 'corner', TAIMING_COLORS.corner);
        break;
      case 'around':
        push(it, 1, 1, 'around', TAIMING_COLORS.around);
        if (it.mirror_axis?.[0]) push(it, -1, 1, 'around-x', TAIMING_COLORS.around);
        if (it.mirror_axis?.[1]) push(it, 1, -1, 'around-y', TAIMING_COLORS.around);
        break;
      case 'side_brick':
        push(it, 1, 1, 'side', TAIMING_COLORS.side_brick);
        if (it.mirror_axis?.[0]) push(it, -1, 1, 'side-x', TAIMING_COLORS.side_brick);
        if (it.mirror_axis?.[1]) push(it, 1, -1, 'side-y', TAIMING_COLORS.side_brick);
        break;
    }
  }
  return out;
}

export interface TaimingBuildInput {
  b: BData;
  /** 实测柱网（缺省由 getFloorGrid 计算） */
  netX?: readonly number[];
  netY?: readonly number[];
  /** 实例序号（组合里的第几栋）：polygonOffset 递增值 + 竖向微抬 1.2 mm */
  order?: number;
}

/**
 * 构建一栋台明：根 group（y = order × 1.2 mm）下按「颜色|透明度」挂若干
 * InstancedMesh（name = `taiming.batch.<key>`，与对照版同名）。
 */
export function buildTaiming({ b, netX, netY, order = 0 }: TaimingBuildInput): Group {
  const grid = getFloorGrid(b);
  const nx = netX !== undefined ? [...netX] : grid.netX;
  const ny = netY !== undefined ? [...netY] : grid.netY;
  const boxes = taimingBoxesFromItems(getTaimingData(b, nx, ny));

  const batches = new Map<
    string,
    { key: string; matrices: Matrix4[]; material: MeshStandardMaterial }
  >();
  for (const box of boxes) {
    const k = `${box.color}|${box.opacity}`;
    let batch = batches.get(k);
    if (batch === undefined) {
      batch = {
        key: k,
        matrices: [],
        material: new MeshStandardMaterial({
          color: box.color,
          roughness: 0.96,
          transparent: box.opacity < 1,
          opacity: box.opacity,
          polygonOffset: order > 0,
          polygonOffsetFactor: -(order + 1),
          polygonOffsetUnits: -(order + 1) * 2,
        }),
      };
      batches.set(k, batch);
    }
    batch.matrices.push(
      new Matrix4().compose(
        new Vector3(...up(box.loc[0], box.loc[1], box.loc[2])),
        new Quaternion(),
        new Vector3(box.dim[0], box.dim[1], box.dim[2]),
      ),
    );
  }

  const root = new Group();
  root.name = 'taiming';
  root.position.set(0, order * 0.0012, 0);
  for (const batch of batches.values()) {
    const mesh = new InstancedMesh(UNIT_BOX, batch.material, batch.matrices.length);
    mesh.name = `taiming.batch.${batch.key}`;
    for (let i = 0; i < batch.matrices.length; i += 1) mesh.setMatrixAt(i, batch.matrices[i]);
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    // 实例跨度覆盖整栋台明，包围球由矩阵算（含镜像），不做视锥裁剪
    mesh.frustumCulled = false;
    root.add(mesh);
  }
  return root;
}
