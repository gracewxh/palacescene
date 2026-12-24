/**
 * 资产实例合批 —— 对应 Stage.tsx 的 `AssetInstanceBatch` + `TileBatch`
 * ---------------------------------------------------------------------------
 * 把一个 GLB 模板按「部件（几何 + 材质 + 模板内局部矩阵）」拆开，每个部件
 * 建一个 InstancedMesh，把所有摆件矩阵合进去；负行列式（镜像）的实例矩阵
 * 单独拆出，配 `mirrorGeometryX` 的镜像几何（正行列式实例矩阵）。
 *
 * 与 R3F 对照件逐项对齐：
 *   · parts 计算：`root.updateMatrixWorld(true)` → `inv = root.matrixWorld⁻¹`
 *     → 每个 mesh 的 `local = inv · matrixWorld`，多材质逐个产出；
 *   · 手性拆分：`splitByHandedness(matrices)`（mirrored 已右乘 flip）；
 *   · 每批 `InstancedMesh(geometry, material, count)`：name `${name}.${i}p` /
 *     `${name}.${i}m`、castShadow / receiveShadow、frustumCulled=false、
 *     `computeBoundingSphere()`（实例跨度覆盖整片，关闭视锥剔除）；
 *   · 模板几何 / 材质标共享（从资产缓存来），镜像几何每次构建新建（随对象树释放）。
 */
import { Group, InstancedMesh, Matrix4, type BufferGeometry, type Material } from 'three';
import type { Object3D } from 'three';
import { mirrorGeometryX, splitByHandedness } from '../tile-geo';
import { markAssetResources } from './solid';

interface Part {
  geometry: BufferGeometry;
  material: Material;
  local: Matrix4;
}

interface MeshLike {
  isMesh?: boolean;
  geometry?: BufferGeometry;
  material?: Material | Material[];
}

function makeBatch(
  name: string,
  geometry: BufferGeometry,
  material: Material,
  matrices: readonly Matrix4[],
): InstancedMesh {
  const mesh = new InstancedMesh(geometry, material, matrices.length);
  mesh.name = name;
  for (let i = 0; i < matrices.length; i += 1) mesh.setMatrixAt(i, matrices[i]);
  mesh.instanceMatrix.needsUpdate = true;
  mesh.computeBoundingSphere();
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  // 包围球覆盖本批实例（= 一栋楼的该部件），恢复视锥剔除让屏幕外的整栋不提交。
  mesh.frustumCulled = true;
  return mesh;
}

export interface AssetBatchInput {
  /** 资产模板 / 节点（几何与材质会被标共享） */
  root: Object3D;
  matrices: readonly Matrix4[];
  /** 批次名前缀：实际 mesh 名为 `${name}.${i}p` / `${name}.${i}m` */
  name: string;
}

/** 按模板部件合批实例；空矩阵列表返回空 group */
export function buildAssetBatch({ root, matrices, name }: AssetBatchInput): Group {
  const out = new Group();
  out.name = name;
  if (matrices.length === 0) return out;

  markAssetResources(root);
  root.updateMatrixWorld(true);
  const inv = root.matrixWorld.clone().invert();
  const parts: Part[] = [];
  root.traverse((o) => {
    const mesh = o as unknown as MeshLike;
    if (mesh.isMesh !== true || !mesh.geometry || !mesh.material) return;
    const local = new Matrix4().multiplyMatrices(inv, o.matrixWorld);
    const raw = mesh.material;
    const mats = Array.isArray(raw) ? raw : [raw];
    for (const material of mats) {
      if (material) parts.push({ geometry: mesh.geometry, material, local });
    }
  });

  const split = splitByHandedness(matrices);
  for (let i = 0; i < parts.length; i += 1) {
    const p = parts[i];
    if (split.proper.length > 0) {
      const proper = split.proper.map((m) => new Matrix4().multiplyMatrices(m, p.local));
      out.add(makeBatch(`${name}.${i}p`, p.geometry, p.material, proper));
    }
    if (split.mirrored.length > 0) {
      const mirrored = split.mirrored.map((m) => new Matrix4().multiplyMatrices(m, p.local));
      out.add(makeBatch(`${name}.${i}m`, mirrorGeometryX(p.geometry), p.material, mirrored));
    }
  }
  return out;
}
