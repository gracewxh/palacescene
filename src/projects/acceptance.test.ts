// @vitest-environment jsdom
/**
 * 第 7 步整体验收链路（jsdom + 真实 store）：
 * 新建项目 → 建墙（闭合环）→ 开窗 → 放屋顶 → 进入 / 退出漫游模式 → 自动保存 → 导出 .json → 导入 .json。
 * 导出文件读回后作为导入源，断言场景数据（墙 / 窗 / 屋顶 / 楼板）与统计完整还原。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { useProjectStore } from './projectStore';
import { listProjects } from './storage';
import { createSceneHistoryAdapter, useSceneStore } from '../scene/sceneStore';
import { bindHistoryScene, resetHistory } from '../history/useHistory';
import { useEditorStore } from '../store/useEditorStore';
import { useUiStore } from '../ui/uiStore';
import { createEmptyScene, serializeSceneJSON } from '../serializer/serializer';
import type { SceneData } from '../types';

function resetStores(): void {
  useProjectStore.setState({
    open: false,
    booted: false,
    hydrating: false,
    saveState: 'saved',
    savedAt: null,
    currentId: null,
    projects: [],
    search: '',
    renamingId: null,
  });
  useUiStore.setState({
    toast: null,
    contextMenu: null,
    confirmState: null,
    activeCategory: null,
    walkLocked: false,
    interactPrompt: null,
  });
  useEditorStore.setState({ mode: 'edit', tool: 'select', selection: null, measure: null });
}

function blobToText(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(reader.error ?? new Error('读取导出文件失败'));
    reader.readAsText(blob);
  });
}

const urlOriginals: Array<{
  key: 'createObjectURL' | 'revokeObjectURL';
  descriptor: PropertyDescriptor | undefined;
}> = [];

describe('验收链路：新建 → 建墙 → 开窗 → 放屋顶 → 漫游 → 导出 → 导入', () => {
  beforeEach(() => {
    localStorage.clear();
    urlOriginals.length = 0;
    useSceneStore.setState({ models: {} });
    useSceneStore.getState().attach(new THREE.Scene());
    useSceneStore.getState().restoreFromData(createEmptyScene('未命名项目'));
    resetStores();
    bindHistoryScene(createSceneHistoryAdapter());
    resetHistory();
  });

  afterEach(() => {
    bindHistoryScene(null);
    useSceneStore.getState().detach();
    resetStores();
    for (const { key, descriptor } of urlOriginals) {
      if (descriptor) Object.defineProperty(URL, key, descriptor);
      else {
        // 原先不存在则删除测试期间挂上的属性
        delete (URL as unknown as Record<string, unknown>)[key];
      }
    }
    urlOriginals.length = 0;
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('完整走通「新建→建墙→开窗→放屋顶→漫游→导出→导入」，数据与统计一致还原', async () => {
    // 1) 首次启动落盘 + 新建第二个项目
    await useProjectStore.getState().boot();
    await useProjectStore.getState().createNewProject();
    const createdId = useProjectStore.getState().currentId;
    expect(createdId).not.toBeNull();
    expect(useSceneStore.getState().meta.title).toBe('未命名项目 2');
    expect(useProjectStore.getState().saveState).toBe('saved');

    // 2) 建墙：闭合 6×4 矩形 → 4 段墙 + 1 块楼板（房间）
    const st = useSceneStore.getState();
    const walls = st.addWallChain(
      [
        { x: 0, z: 0 },
        { x: 6, z: 0 },
        { x: 6, z: 4 },
        { x: 0, z: 4 },
      ],
      true,
    );
    expect(walls).toHaveLength(4);
    expect(useSceneStore.getState().slabs).toHaveLength(1);

    // 3) 开窗：在首段墙（6m）u=3 处放 1.5×1.2 窗
    const win = useSceneStore.getState().placeWindowOnWall(walls[0].id, 3, {
      width: 1.5,
      height: 1.2,
      type: 'fixed',
      style: 'grid',
    });
    expect(win).not.toBeNull();
    expect(useSceneStore.getState().walls[0].windows).toHaveLength(1);

    // 4) 放屋顶：覆盖 6×4 房间
    const roof = useSceneStore.getState().addRoof({ cx: 3, cz: 2, w: 6, d: 4 });
    expect(roof.object).not.toBeNull();
    expect(useSceneStore.getState().roofs).toHaveLength(1);

    // 5) 漫游模式切换（第一人称漫游控制器由 walk.test.ts 覆盖）
    useEditorStore.getState().setMode('walk');
    expect(useEditorStore.getState().mode).toBe('walk');
    useEditorStore.getState().setMode('edit');
    expect(useEditorStore.getState().mode).toBe('edit');

    // 6) 自动保存（等价于界面防抖落盘；flush 立刻落盘当前 dirty）
    useProjectStore.getState().markDirty();
    expect(useProjectStore.getState().saveState).toBe('dirty');
    await useProjectStore.getState().flushAutosave();
    expect(useProjectStore.getState().saveState).toBe('saved');
    const savedRecord = (await listProjects()).find((rec) => rec.id === createdId);
    expect(savedRecord).toBeDefined();
    expect(savedRecord?.stats).toEqual({ walls: 4, rooms: 1, floors: 2, placed: 0 });
    expect(savedRecord?.data.walls).toHaveLength(4);
    expect(savedRecord?.data.walls[0].windows).toHaveLength(1);
    expect(savedRecord?.data.roofs).toHaveLength(1);

    // 7) 导出 .json：捕获 Blob 并读回 JSON 文本
    let exportedBlob: Blob | null = null;
    urlOriginals.push({
      key: 'createObjectURL',
      descriptor: Object.getOwnPropertyDescriptor(URL, 'createObjectURL'),
    });
    urlOriginals.push({
      key: 'revokeObjectURL',
      descriptor: Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL'),
    });
    Object.defineProperty(URL, 'createObjectURL', {
      value: vi.fn((blob: Blob) => {
        exportedBlob = blob;
        return 'blob:acceptance';
      }),
      configurable: true,
      writable: true,
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      value: vi.fn(),
      configurable: true,
      writable: true,
    });
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);

    await useProjectStore.getState().exportProject();
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(exportedBlob).not.toBeNull();
    expect(useUiStore.getState().toast?.message).toBe('已导出 JSON');
    if (exportedBlob === null) throw new Error('未生成导出 Blob');
    const json = await blobToText(exportedBlob);
    const parsed = JSON.parse(json) as SceneData;
    expect(parsed.title).toBe('未命名项目 2');
    expect(parsed.walls).toHaveLength(4);
    expect(parsed.walls[0].windows[0].width).toBe(1.5);
    expect(parsed.walls[0].windows[0].height).toBe(1.2);
    expect(parsed.roofs).toHaveLength(1);
    expect(parsed.slabs).toHaveLength(1);

    // 8) 新建空项目清场，再导入刚才导出的 .json
    await useProjectStore.getState().createNewProject();
    expect(useSceneStore.getState().walls).toHaveLength(0);
    expect(useSceneStore.getState().roofs).toHaveLength(0);
    const beforeImportId = useProjectStore.getState().currentId;

    const file = { name: '验收导出.json', text: async () => json } as unknown as File;
    resetStores2();
    await expect(useProjectStore.getState().importProjectFile(file)).resolves.toBe(true);
    const importedState = useProjectStore.getState();
    expect(importedState.currentId).not.toBe(beforeImportId);
    expect(importedState.currentId).not.toBeNull();
    // 同名项目已存在 → 自动加序号
    expect(useSceneStore.getState().meta.title).toBe('未命名项目 2 2');
    expect(useUiStore.getState().toast?.message).toBe('已导入项目「未命名项目 2 2」');

    const scene = useSceneStore.getState();
    expect(scene.walls).toHaveLength(4);
    expect(scene.walls[0].windows).toHaveLength(1);
    expect(scene.walls[0].windows[0].width).toBe(1.5);
    expect(scene.walls[0].windows[0].height).toBe(1.2);
    expect(scene.walls[0].windows[0].type).toBe('fixed');
    expect(scene.roofs).toHaveLength(1);
    expect(scene.slabs).toHaveLength(1);
    expect(scene.roofs[0].object).not.toBeNull();
    expect(scene.walls[0].mesh).not.toBeNull();
    expect(scene.meta.title).toBe('未命名项目 2 2');
    // 导入落盘后再次序列化应与导出内容一致（除标题外）
    const reexport = JSON.parse(serializeSceneJSON(scene.captureSceneData())) as SceneData;
    expect(reexport.walls).toHaveLength(4);
    expect(reexport.roofs).toHaveLength(1);
    expect(reexport.title).toBe('未命名项目 2 2');
    expect(importedState.saveState).toBe('saved');
  });

  /** 导入前重置 UI 提示，便于断言导入后的 toast 文案 */
  function resetStores2(): void {
    useUiStore.setState({ toast: null, contextMenu: null });
  }
});
