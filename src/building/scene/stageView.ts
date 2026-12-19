/**
 * 古建取景（从 Stage.tsx 的 view useMemo 抽出，逻辑逐行一致）
 * ---------------------------------------------------------------------------
 * 叠加层（阶段 1 方案 C）里相机由编辑器 SceneManager 控制，不自动取景；
 * 这里保留原算法供：
 *   · 编辑器「聚焦古建」按钮（把编辑器相机摆到 view.camera / target）
 *   · 截图 diff / golden 脚本与 building-main 对齐同一机位
 * 输入是「建筑实例列表」（Stage 的 solo 或组合 instances），返回 three 世界坐标。
 */
import { Box3, Vector3 } from 'three';
import { getPurlinPos, roofOrigin, type BuildingInstance } from '../core/spec';
import { up } from './geom';
import { instanceQuaternion } from './instance';

export interface StageView {
  camera: [number, number, number];
  target: [number, number, number];
}

/** 组合建筑包围盒 → 相机位置 / 观察点，避免抱厦、楼阁跑到画面外 */
export function computeStageView(list: readonly BuildingInstance[]): StageView {
  const box = new Box3();
  for (const inst of list) {
    const pts = getPurlinPos(inst.b);
    const hx = Math.max(
      ...inst.netX.map(Math.abs),
      ...pts.map((p) => Math.abs(p.x)),
      inst.b.platform_extend,
    );
    const hy = Math.max(
      ...inst.netY.map(Math.abs),
      ...pts.map((p) => Math.abs(p.y)),
      inst.b.platform_extend,
    );
    const top = inst.location[2] + roofOrigin(inst.b) + Math.max(...pts.map((p) => p.z));
    const q = instanceQuaternion(inst.rotation);
    const pos = new Vector3(...up(...inst.location));
    for (const sx of [-1, 1]) {
      for (const sy of [-1, 1]) {
        for (const z of [-0.2, top + 0.5]) {
          const v = new Vector3(sx * hx, z, sy * hy).applyQuaternion(q).add(pos);
          box.expandByPoint(v);
        }
      }
    }
  }
  if (box.isEmpty()) {
    return {
      camera: [13, 11, 16] as [number, number, number],
      target: [0, 4.6, 0] as [number, number, number],
    };
  }
  const c = box.getCenter(new Vector3());
  const s = box.getSize(new Vector3());
  const d = Math.max(s.x, s.y, s.z, 8) * 1.15;
  return {
    camera: [c.x + d * 0.85, c.y + d * 0.55, c.z + d] as [number, number, number],
    target: [c.x, c.y, c.z] as [number, number, number],
  };
}
