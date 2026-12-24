/**
 * 右键实体菜单动作（entityActions）测试：
 * - buildEntityContextMenu：全部实体有「删除」，窗 / 门追加「复制」；
 * - deleteEntityWithHistory：删除选中实体、清空匹配选择并提交撤销历史；
 * - copyOpeningWithHistory：复制成功自动选中新洞口并提交历史，空间不足提示「空间不足」。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  buildEntityContextMenu,
  copyOpeningWithHistory,
  deleteEntityWithHistory,
} from './entityActions';
import {
  bindHistoryScene,
  pushHistory,
  resetHistory,
  undo,
  useHistoryStore,
} from '../history/useHistory';
import { createSceneHistoryAdapter, useSceneStore } from '../scene/sceneStore';
import { useEditorStore } from '../store/useEditorStore';
import { useUiStore } from './uiStore';
import { createEmptyScene } from '../serializer/serializer';

function addWall(len: number, z = 0): number {
  const [wall] = useSceneStore.getState().addWallChain(
    [
      { x: 0, z },
      { x: len, z },
    ],
    false,
  );
  return wall.id;
}

describe('entityActions 右键菜单与撤销历史', () => {
  beforeEach(() => {
    useSceneStore.getState().attach(new THREE.Scene());
    useSceneStore.getState().restoreFromData(createEmptyScene('右键测试'));
    bindHistoryScene(createSceneHistoryAdapter());
    resetHistory();
    useUiStore.setState({ toast: null, contextMenu: null });
    useEditorStore.setState({ selection: null, mode: 'edit', tool: 'select' });
  });

  afterEach(() => {
    bindHistoryScene(null);
    useSceneStore.getState().detach();
    useUiStore.setState({ toast: null, contextMenu: null });
  });

  it('菜单项：普通实体只有「删除」；窗 / 门追加「复制」', () => {
    const wallMenu = buildEntityContextMenu({ kind: 'wall', id: 1 });
    expect(wallMenu.map((item) => item.label)).toEqual(['删除']);
    expect(wallMenu[0].danger).toBe(true);

    for (const kind of [
      'roof',
      'truss',
      'stair',
      'railing',
      'pillar',
      'slab',
      'tree',
      'item',
    ] as const) {
      expect(buildEntityContextMenu({ kind, id: 1 }).map((item) => item.label)).toEqual(['删除']);
    }
    expect(buildEntityContextMenu({ kind: 'window', id: 1 }).map((item) => item.label)).toEqual([
      '删除',
      '复制',
    ]);
    expect(buildEntityContextMenu({ kind: 'door', id: 1 }).map((item) => item.label)).toEqual([
      '删除',
      '复制',
    ]);
  });

  it('删除实体：清空匹配选择并提交「删除墙」历史，可撤销恢复', () => {
    const wallId = addWall(6);
    pushHistory('建墙');
    useEditorStore.getState().setSelection({ kind: 'wall', id: wallId });
    expect(deleteEntityWithHistory({ kind: 'wall', id: wallId })).toBe(true);
    expect(useSceneStore.getState().walls).toHaveLength(0);
    expect(useEditorStore.getState().selection).toBeNull();
    expect(useHistoryStore.getState().undoLabel).toBe('删除墙');
    expect(useHistoryStore.getState().canUndo).toBe(true);

    // 撤销恢复墙
    expect(undo()).toBe(true);
    expect(useSceneStore.getState().walls).toHaveLength(1);

    // 删除不存在的实体：不提交历史、返回 false
    resetHistory();
    expect(deleteEntityWithHistory({ kind: 'wall', id: 99999 })).toBe(false);
    expect(useHistoryStore.getState().canUndo).toBe(false);
  });

  it('删除非当前选中的实体不清空现有选择', () => {
    const wallA = addWall(6, 0);
    const wallB = addWall(6, 4);
    useEditorStore.getState().setSelection({ kind: 'wall', id: wallB });
    expect(deleteEntityWithHistory({ kind: 'wall', id: wallA })).toBe(true);
    expect(useEditorStore.getState().selection).toEqual({ kind: 'wall', id: wallB });
  });

  it('右键「删除」菜单动作走同一删除 + 历史逻辑', () => {
    const wallId = addWall(6);
    pushHistory('建墙');
    const menu = buildEntityContextMenu({ kind: 'wall', id: wallId });
    menu[0].onSelect();
    expect(useSceneStore.getState().walls).toHaveLength(0);
    expect(useHistoryStore.getState().undoLabel).toBe('删除墙');
  });

  it('复制窗体：成功选中新窗并提交「复制窗户」历史；右键「复制」菜单动作同效', () => {
    const wallId = addWall(8);
    const src = useSceneStore.getState().placeWindowOnWall(wallId, 2, { width: 1.5 });
    if (!src) throw new Error('窗户放置失败');

    const newId = copyOpeningWithHistory('window', src.id);
    expect(newId).not.toBeNull();
    expect(newId).not.toBe(src.id);
    expect(useEditorStore.getState().selection).toEqual({ kind: 'window', id: newId });
    expect(useHistoryStore.getState().undoLabel).toBe('复制窗户');
    expect(useSceneStore.getState().walls[0].windows).toHaveLength(2);

    // 通过右键菜单「复制」再复制一次新窗
    const menu = buildEntityContextMenu({ kind: 'window', id: newId as number });
    const copyItem = menu.find((item) => item.label === '复制');
    if (!copyItem) throw new Error('缺少复制菜单项');
    copyItem.onSelect();
    expect(useSceneStore.getState().walls[0].windows).toHaveLength(3);
    const selection = useEditorStore.getState().selection;
    expect(selection?.kind).toBe('window');
    expect(selection?.id).not.toBe(newId);
  });

  it('复制门：成功提交「复制门」历史；空间不足时返回 null 并提示「空间不足」', () => {
    const wallId = addWall(8);
    const door = useSceneStore.getState().placeDoorOnWall(wallId, 1, { width: 0.9 });
    if (!door) throw new Error('门放置失败');
    const newDoorId = copyOpeningWithHistory('door', door.id);
    expect(newDoorId).not.toBeNull();
    expect(useEditorStore.getState().selection).toEqual({ kind: 'door', id: newDoorId });
    expect(useHistoryStore.getState().undoLabel).toBe('复制门');

    // 短墙放不下第二扇窗 → 提示空间不足、选择不变
    const shortWall = addWall(4, 5);
    const win = useSceneStore.getState().placeWindowOnWall(shortWall, 3, { width: 1.5 });
    if (!win) throw new Error('短墙窗户放置失败');
    useEditorStore.getState().setSelection({ kind: 'window', id: win.id });
    useUiStore.setState({ toast: null });
    expect(copyOpeningWithHistory('window', win.id)).toBeNull();
    expect(useUiStore.getState().toast?.message).toBe('空间不足');
    expect(useEditorStore.getState().selection).toEqual({ kind: 'window', id: win.id });
  });
});
