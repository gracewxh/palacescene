/**
 * 选择工具（SelectTool）：点击拾取场景里的可选中实体，Delete / Backspace 删除当前选中对象。
 */
import type { Selection } from '../types';
import { BaseTool } from './BaseTool';
import type { ToolKeyEvent } from './types';
import { pickEntityAt, raycasterFromEvent } from './raycast';
import { useEditorStore } from '../store/useEditorStore';
import { useSceneStore } from '../scene/sceneStore';
import { pushHistory } from '../history/historyStore';
import { useWaterStore } from '../pascalWater/waterStore';
import type * as THREE from 'three';

const DELETE_LABELS: Record<Selection['kind'], string> = {
  window: '窗户',
  door: '门',
  wall: '墙',
  slab: '楼板',
  stair: '楼梯',
  railing: '栏杆',
  pillar: '支柱',
  roof: '屋顶',
  truss: '屋架',
  tree: '树木',
  item: '家具',
  building: '古建',
};

export class SelectTool extends BaseTool {
  readonly id = 'select' as const;
  protected readonly cursor = 'default';
  protected readonly hintText =
    '点击选择墙 / 门窗 / 天然湖 / 人工湖 / 河流等对象 · Delete 删除选中对象 · ESC 清空选择 · Ctrl+Z 撤销';

  onPointerDown(event: Parameters<BaseTool['onPointerDown']>[0]): void {
    if (event.button !== undefined && event.button !== 0) return;
    this.beginPointer(event);
  }

  onPointerMove(): void {
    // 选择工具没有悬停预览
  }

  onPointerUp(event: Parameters<BaseTool['onPointerUp']>[0]): void {
    if (!this.ctx) return;
    const click = this.isClick(event);
    this.endPointer();
    if (!click) return; // 拖拽旋转视角不算点击

    const ed = useEditorStore.getState();
    const water = this.pickPascalWater(event);
    if (water) {
      // 先清旧实体选中（clearSelection 会连带清空水体选中），再选中水体
      ed.clearSelection();
      useWaterStore.getState().selectWater(water);
      return;
    }
    useWaterStore.getState().selectWater(null);
    const hit = pickEntityAt(this.ctx, event);
    if (hit) ed.setSelection(hit);
    else ed.clearSelection();
  }

  private pickPascalWater(
    event: Parameters<BaseTool['onPointerUp']>[0],
  ): { kind: 'pond' | 'pool' | 'river'; id: string } | null {
    if (!this.ctx) return null;
    // 河流属于独立的 glacial-river-root，需与 pascal-water 一起按射线距离拾取
    const roots: THREE.Object3D[] = [];
    for (const name of ['pascal-water', 'glacial-river-root']) {
      const root = this.ctx.scene.getObjectByName(name);
      if (root) roots.push(root);
    }
    if (roots.length === 0) return null;
    const raycaster = raycasterFromEvent(this.ctx, event);
    if (!raycaster) return null;
    this.ctx.scene.updateMatrixWorld(true);
    const hits = raycaster.intersectObjects(roots, true);
    for (const hit of hits) {
      let cur: THREE.Object3D | null = hit.object;
      let id: string | null = null;
      let kind: 'pond' | 'pool' | 'river' | null = null;
      while (cur) {
        if (typeof cur.userData['waterId'] === 'string') id = cur.userData['waterId'] as string;
        const wk = cur.userData['waterKind'];
        if (wk === 'river' || wk === 'pool' || wk === 'pond') kind = wk;
        else if (cur.userData['isPascalRiver'] === true) kind = 'river';
        else if (cur.userData['isPascalPool'] === true && kind !== 'pond') kind = 'pool';
        else if (cur.userData['isPascalPond'] === true) kind = 'pond';
        cur = cur.parent;
      }
      if (id !== null) return { kind: kind ?? 'pond', id };
    }
    return null;
  }

  override onKeyDown(event: ToolKeyEvent): boolean {
    if (event.key !== 'Delete' && event.key !== 'Backspace') return false;
    const waterStore = useWaterStore.getState();
    if (waterStore.selected) {
      const label = waterStore.selected.kind === 'pond'
        ? 'Pascal 天然湖'
        : waterStore.selected.kind === 'river' ? '冰川河谷河流' : 'Pascal 人工湖';
      waterStore.removeWater(waterStore.selected.id);
      pushHistory(`删除${label}`);
      return true;
    }
    const ed = useEditorStore.getState();
    const sel = ed.selection;
    if (!sel) return false;
    const removed = useSceneStore.getState().deleteEntity(sel);
    if (removed) {
      ed.clearSelection();
      pushHistory(`删除${DELETE_LABELS[sel.kind]}`);
      return true;
    }
    return false;
  }
}
