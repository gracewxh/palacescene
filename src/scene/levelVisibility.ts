/**
 * 楼层显示模式（幽灵 / 剖面 / 当前层）在场景对象上的统一落地。
 *
 * 按 levelDisplay(level, mode, curLevel) 计算每个对象显示或隐藏；下层幽灵态把材质改成
 * 半透明灰色（材质工具见 building/ghost.ts），并关闭幽灵对象的阴影。
 *
 * 漫游模式（mode === 'walk'）下所有楼层实体显示、不幽灵化（与原版一致），
 * 便于顺着楼梯上下楼。预览模式仍按当前 levelDisplayMode 显示。
 *
 * 古建自批 8 起挂在本主场景中，可见性 / 幽灵态 / 素模统一交给
 * building/materialPolicy.ts（末尾一次调用）。
 */
import type * as THREE from 'three';
import { useEditorStore } from '../store/useEditorStore';
import { useSceneStore } from './sceneStore';
import type { LevelDisplayMode } from '../types';
import { setObjectGhost } from '../building/ghost';
import { applyBuildingMaterialPolicy } from '../building/materialPolicy';

export interface LevelDisplayResult {
  show: boolean;
  ghost: boolean;
}

/** 按楼层显示模式返回某层应如何显示 */
export function levelDisplay(
  level: number,
  mode: LevelDisplayMode,
  curLevel: number,
): LevelDisplayResult {
  if (mode === 'only') return { show: level === curLevel, ghost: false };
  if (mode === 'section') return { show: level <= curLevel, ghost: false };
  // ghost（默认）：当前层实体 + 下一层幽灵
  if (level === curLevel) return { show: true, ghost: false };
  if (level === curLevel - 1) return { show: true, ghost: true };
  return { show: false, ghost: false };
}

function applyObject(
  obj: THREE.Object3D | null,
  level: number,
  mode: LevelDisplayMode,
  lv: number,
  walking: boolean,
): void {
  if (!obj) return;
  const d = walking ? { show: true, ghost: false } : levelDisplay(level, mode, lv);
  obj.visible = d.show;
  if (d.show) setObjectGhost(obj, d.ghost);
}

/** 按当前楼层 / 显示模式 / 漫游状态统一刷新场景可见性与幽灵态（含古建叠加层） */
export function applyLevelVisibility(): void {
  const ed = useEditorStore.getState();
  const st = useSceneStore.getState();
  const mode = ed.levelDisplayMode;
  const lv = ed.level;
  const walking = ed.mode === 'walk';

  for (const w of st.walls) {
    applyObject(w.mesh, w.level, mode, lv, walking);
    for (const win of w.windows) applyObject(win.object, w.level, mode, lv, walking);
    for (const door of w.doors) applyObject(door.object, w.level, mode, lv, walking);
  }
  for (const s of st.slabs) {
    applyObject(s.floorMesh, s.level, mode, lv, walking);
    applyObject(s.ceilMesh, s.level, mode, lv, walking);
  }
  for (const r of st.roofs) applyObject(r.object, r.level, mode, lv, walking);
  for (const t of st.trusses) applyObject(t.object, t.level, mode, lv, walking);
  for (const s of st.stairs) applyObject(s.object, s.level, mode, lv, walking);
  for (const r of st.railings) applyObject(r.object, r.level, mode, lv, walking);
  for (const p of st.pillars) applyObject(p.object, p.level, mode, lv, walking);
  for (const t of st.trees) applyObject(t.object, t.level, mode, lv, walking);
  for (const it of st.items) applyObject(it.object, it.level, mode, lv, walking);
  for (const f of st.flora) applyObject(f.object, f.level, mode, lv, walking);
  // 古建：根在叠加层注册表里，由统一材质策略处理 可见 / 幽灵 / 素模
  applyBuildingMaterialPolicy();
}
