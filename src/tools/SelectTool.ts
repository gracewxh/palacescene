/**
 * 选择工具（SelectTool）：点击拾取场景里的可选中实体，Delete / Backspace 删除当前选中对象。
 */
import type { Selection } from '../types';
import { BaseTool } from './BaseTool';
import type { ToolKeyEvent } from './types';
import { pickEntityAt } from './raycast';
import { useEditorStore } from '../store/useEditorStore';
import { useSceneStore } from '../scene/sceneStore';
import { pushHistory } from '../history/historyStore';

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
    '点击选择墙 / 门窗 / 楼梯 / 屋顶等构件 · Delete 删除选中对象 · ESC 清空选择 · Ctrl+Z 撤销';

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
    const hit = pickEntityAt(this.ctx, event);
    if (hit) ed.setSelection(hit);
    else ed.clearSelection();
  }

  override onKeyDown(event: ToolKeyEvent): boolean {
    if (event.key !== 'Delete' && event.key !== 'Backspace') return false;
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
