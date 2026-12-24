/**
 * 实体右键 / 删除 / 复制等跨组件复用动作（带撤销历史）。
 * 组件只负责把菜单项或按钮点击接到这里；真正的场景修改与历史提交集中在一处。
 */
import type { Selection } from '../types';
import { pushHistory } from '../history/historyStore';
import { useSceneStore } from '../scene/sceneStore';
import { useEditorStore } from '../store/useEditorStore';
import { useUiStore, type ContextMenuItem } from './uiStore';

/** 与 SelectTool 删除历史文案保持一致 */
export const ENTITY_LABELS: Record<Selection['kind'], string> = {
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

/** 删除选中实体并提交一步历史；若删的是当前选中对象则顺便清空选择 */
export function deleteEntityWithHistory(selection: Selection): boolean {
  const removed = useSceneStore.getState().deleteEntity(selection);
  if (!removed) return false;
  const ed = useEditorStore.getState();
  if (ed.selection && ed.selection.kind === selection.kind && ed.selection.id === selection.id) {
    ed.clearSelection();
  }
  pushHistory(`删除${ENTITY_LABELS[selection.kind]}`);
  return true;
}

/** 复制窗 / 门：成功则选中新洞口并提交历史；空间不足提示并返回 null */
export function copyOpeningWithHistory(kind: 'window' | 'door', id: number): number | null {
  const newId = useSceneStore.getState().copyOpening(kind, id);
  if (newId === null) {
    useUiStore.getState().showToast('空间不足');
    return null;
  }
  useEditorStore.getState().setSelection({ kind, id: newId });
  pushHistory(kind === 'window' ? '复制窗户' : '复制门');
  return newId;
}

/** 右键菜单项：删除（全部实体）；窗 / 门额外提供「复制」 */
export function buildEntityContextMenu(selection: Selection): ContextMenuItem[] {
  const items: ContextMenuItem[] = [
    {
      label: '删除',
      danger: true,
      onSelect: () => {
        deleteEntityWithHistory(selection);
      },
    },
  ];
  const kind = selection.kind;
  if (kind === 'window' || kind === 'door') {
    items.push({
      label: '复制',
      onSelect: () => {
        copyOpeningWithHistory(kind, selection.id);
      },
    });
  }
  return items;
}
