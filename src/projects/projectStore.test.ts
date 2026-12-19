// @vitest-environment jsdom
/**
 * 项目库 store（第 7 步 · 5）测试（jsdom + localStorage 兜底存储，无 IndexedDB）：
 * - boot 首次落盘 / 恢复上次项目；
 * - markDirty 防抖自动保存（1s）、连续改动最长等待（8s）；
 * - 同名新建递增、复制项目、重命名、导入 / 导出 .json、删除当前项目；
 * - 缩略图参数、统计与体积写入记录；
 * - 崩溃副本 writeCrashCopy → 下次 boot 恢复。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import {
  AUTOSAVE_DELAY,
  AUTOSAVE_MAX_WAIT,
  LIB_CRASH_KEY,
  THUMB_HEIGHT,
  THUMB_QUALITY,
  THUMB_WIDTH,
  useProjectStore,
} from './projectStore';
import { listProjects } from './storage';
import { createEmptyScene, serializeSceneJSON } from '../serializer/serializer';
import { useSceneStore } from '../scene/sceneStore';
import { useUiStore } from '../ui/uiStore';

/** 让挂起的微任务（IndexedDB 兜底路径全是 localStorage 同步 + async 包装）跑完 */
async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
}

function resetProjectStore(): void {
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
}

describe('projectStore 项目库与自动保存', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-03-15T10:00:00'));
    localStorage.clear();
    useSceneStore.getState().attach(new THREE.Scene());
    useSceneStore.getState().restoreFromData(createEmptyScene('未命名项目'));
    resetProjectStore();
    useUiStore.setState({
      toast: null,
      contextMenu: null,
      confirmState: null,
      activeCategory: null,
    });
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    useSceneStore.getState().detach();
    localStorage.clear();
  });

  it('缩略图参数与原版一致：480×270 / JPEG 0.72', () => {
    expect(THUMB_WIDTH).toBe(480);
    expect(THUMB_HEIGHT).toBe(270);
    expect(THUMB_QUALITY).toBe(0.72);
    expect(AUTOSAVE_DELAY).toBe(1000);
    expect(AUTOSAVE_MAX_WAIT).toBe(8000);
  });

  it('boot：首次启动把空场景落成第一个项目并记为已保存', async () => {
    await useProjectStore.getState().boot();
    const state = useProjectStore.getState();
    expect(state.booted).toBe(true);
    expect(state.saveState).toBe('saved');
    expect(state.currentId).not.toBeNull();
    expect(state.projects).toHaveLength(1);
    expect(state.projects[0].name).toBe('未命名项目');
    expect(state.projects[0].stats).toEqual({ walls: 0, rooms: 0, floors: 2, placed: 0 });
    expect(state.projects[0].size).toBeGreaterThan(0);
    expect(state.savedAt).toBe(Date.now());
    const stored = await listProjects();
    expect(stored).toHaveLength(1);
    expect(stored[0].name).toBe('未命名项目');
  });

  it('markDirty 防抖：停手 1s 后才写盘；期间再次改动重新计时', async () => {
    await useProjectStore.getState().boot();
    const store = useProjectStore.getState();
    const firstId = store.currentId;

    useSceneStore.getState().setTitle('小木屋');
    store.markDirty();
    expect(useProjectStore.getState().saveState).toBe('dirty');

    // 900ms 时又改了一次 → 从这次起重新等 1s
    await vi.advanceTimersByTimeAsync(900);
    useSceneStore.getState().setTitle('小木屋 2');
    useProjectStore.getState().markDirty();
    await vi.advanceTimersByTimeAsync(900);
    expect(useProjectStore.getState().saveState).toBe('dirty');

    // 再等 100ms（距最后一次改动满 1s）→ 自动保存
    await vi.advanceTimersByTimeAsync(100);
    await flushMicrotasks();
    const state = useProjectStore.getState();
    expect(state.saveState).toBe('saved');
    expect(state.currentId).toBe(firstId);
    expect(state.projects[0].name).toBe('小木屋 2');
    expect(state.projects[0].updatedAt).toBe(Date.now());
    const stored = await listProjects();
    expect(stored[0].data.title).toBe('小木屋 2');
    expect(stored[0].stats).toEqual({ walls: 0, rooms: 0, floors: 2, placed: 0 });
    expect(stored[0].size).toBeGreaterThan(0);
  });

  it('连续不停手改动也会在最多 8s 时强制落盘', async () => {
    await useProjectStore.getState().boot();
    // 每 500ms 改一次标题并标脏，持续 7.5s：由于 8s 上限，应在 8s 左右落盘
    for (let t = 0; t <= 7500; t += 500) {
      if (t > 0) {
        await vi.advanceTimersByTimeAsync(500);
        await flushMicrotasks();
      }
      useSceneStore.getState().setTitle(`连续改动 ${t}`);
      useProjectStore.getState().markDirty();
    }
    // 此时 t=7500：仍在 dirty（若没有 8s 上限，最后一次改动会拖到 8500 之后）
    expect(useProjectStore.getState().saveState).toBe('dirty');
    await vi.advanceTimersByTimeAsync(500);
    await flushMicrotasks();
    expect(useProjectStore.getState().saveState).toBe('saved');
    const stored = await listProjects();
    expect(stored[0].data.title).toContain('连续改动');
  });

  it('flushAutosave：立刻落盘未保存改动并取消待触发定时器', async () => {
    await useProjectStore.getState().boot();
    useSceneStore.getState().setTitle('切后台前');
    useProjectStore.getState().markDirty();
    // 刚标脏后立刻 flush（模拟 visibilitychange hidden）
    await useProjectStore.getState().flushAutosave();
    await flushMicrotasks();
    expect(useProjectStore.getState().saveState).toBe('saved');
    expect(useProjectStore.getState().projects[0].name).toBe('切后台前');
    // 已保存时再 flush 不会重复写盘
    await expect(useProjectStore.getState().flushAutosave()).resolves.toBe(false);
    // 推进时间确认没有残留定时器把状态改回 saving
    await vi.advanceTimersByTimeAsync(2000);
    expect(useProjectStore.getState().saveState).toBe('saved');
  });

  it('新建项目：同名自动加序号（未命名项目 2 / 3），并各存一份', async () => {
    await useProjectStore.getState().boot();
    await useProjectStore.getState().createNewProject();
    expect(
      useProjectStore
        .getState()
        .projects.map((p) => p.name)
        .sort(),
    ).toEqual(['未命名项目', '未命名项目 2']);
    await useProjectStore.getState().createNewProject();
    const names = useProjectStore
      .getState()
      .projects.map((p) => p.name)
      .sort();
    expect(names).toEqual(['未命名项目', '未命名项目 2', '未命名项目 3']);
    expect(useSceneStore.getState().meta.title).toBe('未命名项目 3');
    expect(useProjectStore.getState().saveState).toBe('saved');
    expect(useProjectStore.getState().currentId).not.toBeNull();
    expect(await listProjects()).toHaveLength(3);
  });

  it('复制项目：生成「名字 副本」，原项目不受影响；重命名同步项目名与场景标题', async () => {
    await useProjectStore.getState().boot();
    const id = useProjectStore.getState().currentId as string;
    await useProjectStore.getState().duplicateProject(id);
    const afterCopy = useProjectStore.getState().projects;
    expect(afterCopy.map((p) => p.name).sort()).toEqual(['未命名项目', '未命名项目 副本']);
    expect(afterCopy.find((p) => p.name === '未命名项目 副本')?.id).not.toBe(id);
    expect(useProjectStore.getState().currentId).toBe(id);

    await useProjectStore.getState().renameProject(id, '湖边别墅');
    expect(useProjectStore.getState().projects.find((p) => p.id === id)?.name).toBe('湖边别墅');
    expect(useSceneStore.getState().meta.title).toBe('湖边别墅');
    // 重命名空名被拒绝
    await expect(useProjectStore.getState().renameProject(id, '   ')).resolves.toBe(false);
    expect(useProjectStore.getState().projects.find((p) => p.id === id)?.name).toBe('湖边别墅');
  });

  it('导入 .json：保存为新项目并设为当前；同名自动加序号；坏文件报错', async () => {
    await useProjectStore.getState().boot();
    const oldId = useProjectStore.getState().currentId;
    const data = createEmptyScene('导入的别墅');
    const json = serializeSceneJSON(data, true);
    const file = { name: 'villa.json', text: async () => json } as unknown as File;

    await expect(useProjectStore.getState().importProjectFile(file)).resolves.toBe(true);
    let state = useProjectStore.getState();
    expect(state.currentId).not.toBe(oldId);
    expect(useSceneStore.getState().meta.title).toBe('导入的别墅');
    expect(state.open).toBe(false);
    expect(state.projects.map((p) => p.name).sort()).toEqual(['导入的别墅', '未命名项目']);
    expect(state.saveState).toBe('saved');

    // 再导入同名 JSON → 自动加序号
    await useProjectStore.getState().importProjectFile(file);
    state = useProjectStore.getState();
    expect(state.projects.map((p) => p.name).sort()).toEqual([
      '导入的别墅',
      '导入的别墅 2',
      '未命名项目',
    ]);
    expect(useSceneStore.getState().meta.title).toBe('导入的别墅 2');

    // 非法 JSON → 失败提示，不改当前项目
    const before = useProjectStore.getState().currentId;
    const bad = { name: 'bad.json', text: async () => '{not json' } as unknown as File;
    await expect(useProjectStore.getState().importProjectFile(bad)).resolves.toBe(false);
    expect(useProjectStore.getState().currentId).toBe(before);
    expect(useUiStore.getState().toast?.message).toContain('导入失败');
  });

  it('导出项目：生成 .json 下载并提示「已导出 JSON」', async () => {
    await useProjectStore.getState().boot();
    useSceneStore.getState().setTitle('导出测试');
    await useProjectStore.getState().saveCurrent(true);

    const blobs: Blob[] = [];
    const createObjectURL = vi.fn((blob: Blob) => {
      blobs.push(blob);
      return 'blob:mock';
    });
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', {
      value: createObjectURL,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      value: revokeObjectURL,
      configurable: true,
      writable: true,
    });
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);

    await useProjectStore.getState().exportProject();
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(blobs[0].type).toBe('application/json');
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(useUiStore.getState().toast?.message).toBe('已导出 JSON');

    // 推进 1500ms 释放 Blob URL
    await vi.advanceTimersByTimeAsync(1600);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:mock');
    clickSpy.mockRestore();
  });

  it('导出当前项目：取编辑器实时场景，未自动保存的改动也包含在导出文件里', async () => {
    await useProjectStore.getState().boot();
    // 不落盘：直接改标题并标记未保存（模拟自动保存 1s 防抖尚未触发就点了导出）
    useSceneStore.getState().setTitle('未落盘的标题');
    useProjectStore.getState().markDirty();
    expect(useProjectStore.getState().saveState).toBe('dirty');

    const blobs: Blob[] = [];
    const createObjectURL = vi.fn((blob: Blob) => {
      blobs.push(blob);
      return 'blob:mock';
    });
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', {
      value: createObjectURL,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      value: revokeObjectURL,
      configurable: true,
      writable: true,
    });
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);

    await useProjectStore.getState().exportProject();
    expect(blobs).toHaveLength(1);
    const text = await blobs[0].text();
    expect((JSON.parse(text) as { title: string }).title).toBe('未落盘的标题');
    expect(useUiStore.getState().toast?.message).toBe('已导出 JSON');
    clickSpy.mockRestore();
  });

  it('writeCrashCopy 留同步副本；下次 boot 恢复为项目并清掉副本', async () => {
    await useProjectStore.getState().boot();
    const id = useProjectStore.getState().currentId as string;
    // 时间前进 5s：崩溃副本的 updatedAt 比库里已落盘的记录新
    vi.setSystemTime(new Date('2026-03-15T10:00:05'));
    useSceneStore.getState().setTitle('来不及写盘');
    useProjectStore.getState().markDirty();
    useProjectStore.getState().writeCrashCopy();
    const raw = localStorage.getItem(LIB_CRASH_KEY);
    expect(raw).not.toBeNull();
    const crash = JSON.parse(raw ?? '{}') as { id: string; name: string; data: { title: string } };
    expect(crash.id).toBe(id);
    expect(crash.name).toBe('来不及写盘');
    expect(crash.data.title).toBe('来不及写盘');

    // 模拟异常退出后重启：内存状态清空，但 localStorage 保留副本与 last id
    vi.clearAllTimers();
    resetProjectStore();
    localStorage.setItem(LIB_CRASH_KEY, raw ?? '');
    await useProjectStore.getState().boot();
    const state = useProjectStore.getState();
    expect(localStorage.getItem(LIB_CRASH_KEY)).toBeNull();
    expect(state.projects.find((p) => p.id === id)?.name).toBe('来不及写盘');
    // 副本比库里新 → 被恢复为当前项目内容
    expect(useProjectStore.getState().currentId).toBe(id);
    expect(useSceneStore.getState().meta.title).toBe('来不及写盘');
  });

  it('flushAutosave：当 currentId 为空时不保存', async () => {
    await expect(useProjectStore.getState().flushAutosave()).resolves.toBe(false);
  });
});
