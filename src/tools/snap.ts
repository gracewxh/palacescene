/**
 * 平面吸附（原版 snapPoint）：网格 / 对齐线 / 角度 / 关闭 四模式。
 *
 * - grid：取整到 1m 网格；
 * - lines：与当前层已有墙端点对齐（x 或 z 单向吸附，阈值 1.2m）；
 * - angles：相对上一落点按 15° 步进旋转（保持长度）；
 * - off：原样返回。
 * 吸附模式从 editor store 的 toolOptions.snap 读取（Shift 由 ToolManager 循环切换）。
 */
import type { Point2D } from '../types';
import { useEditorStore } from '../store/useEditorStore';
import { useSceneStore } from '../scene/sceneStore';

export const SNAP_SIZE = 1;
export const SNAP_REF_DIST = 1.2;
export const SNAP_ANGLE_STEP = Math.PI / 12; // 15°

/** 当前层所有墙端点（对齐线吸附参考点） */
export function collectSnapRefs(level: number): Point2D[] {
  const refs: Point2D[] = [];
  for (const w of useSceneStore.getState().walls) {
    if (w.level !== level) continue;
    refs.push({ x: w.a.x, z: w.a.z }, { x: w.b.x, z: w.b.z });
  }
  return refs;
}

/** 按当前吸附模式把落点对齐；from 是上一落点（角度吸附用） */
export function snapPoint(p: Point2D, from?: Point2D | null): Point2D {
  const ed = useEditorStore.getState();
  const mode = ed.toolOptions.snap;
  if (mode === 'off') return { x: p.x, z: p.z };

  if (mode === 'grid') {
    return {
      x: Math.round(p.x / SNAP_SIZE) * SNAP_SIZE,
      z: Math.round(p.z / SNAP_SIZE) * SNAP_SIZE,
    };
  }

  if (mode === 'lines') {
    let best: Point2D = { x: p.x, z: p.z };
    let bestD = SNAP_REF_DIST;
    for (const r of collectSnapRefs(ed.level)) {
      const dx = Math.abs(r.x - p.x);
      if (dx < bestD) {
        bestD = dx;
        best = { x: r.x, z: p.z };
      }
      const dz = Math.abs(r.z - p.z);
      if (dz < bestD) {
        bestD = dz;
        best = { x: p.x, z: r.z };
      }
    }
    return best;
  }

  // angles：没有参照点就原样
  if (!from) return { x: p.x, z: p.z };
  const dx = p.x - from.x;
  const dz = p.z - from.z;
  const len = Math.hypot(dx, dz);
  if (len < 0.05) return { x: p.x, z: p.z };
  const ang = Math.round(Math.atan2(dz, dx) / SNAP_ANGLE_STEP) * SNAP_ANGLE_STEP;
  return { x: from.x + Math.cos(ang) * len, z: from.z + Math.sin(ang) * len };
}
