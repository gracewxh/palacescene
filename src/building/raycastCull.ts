/**
 * 古建射线空间粗筛（多栋场景性能优化）
 * ---------------------------------------------------------------------------
 * 拾取 / 漫游射线原先对当前层全部古建根递归求交，候选随栋数线性增长。
 * 本模块用「每栋世界轴对齐包围盒（AABB）」先做廉价粗筛，只让射线真正穿过的栋
 * 进入精确求交。
 *
 * 正确性：three 的 Box3.setFromObject 由各几何的 boundingBox + 世界矩阵合成，
 * 是**宽松**包围盒，必然包含全部真实几何。因此「射线不与 AABB 相交」可安全剪枝，
 * 不会漏掉任何真实命中；AABB 只用于粗筛，最终命中仍交给 intersectObjects 精确求交。
 *
 * 降级：个别对象（如自定义几何）算包围盒抛错时，调用方应保留该对象宁可多算，
 * 绝不因粗筛漏命中。
 */
import * as THREE from 'three';

/**
 * 计算对象世界 AABB（会刷新祖先链世界矩阵）。
 * 含 Line2 等几何时 Box3 计算不涉及 raycast，不会触发「需要 camera」的异常。
 */
export function worldAabb(object: THREE.Object3D): THREE.Box3 {
  object.updateWorldMatrix(true, true);
  return new THREE.Box3().setFromObject(object);
}

/**
 * 按栋 AABB 粗筛：只保留射线穿过的古建根。
 * 空盒（无几何）也保留——它没有命中，多算一次无害；关键是别把可能命中的栋剪掉。
 */
export function cullRootsByRay(
  roots: readonly THREE.Object3D[],
  ray: THREE.Ray,
): THREE.Object3D[] {
  const out: THREE.Object3D[] = [];
  for (const root of roots) {
    let box: THREE.Box3;
    try {
      box = worldAabb(root);
    } catch {
      out.push(root);
      continue;
    }
    if (box.isEmpty() || ray.intersectsBox(box)) out.push(root);
  }
  return out;
}
