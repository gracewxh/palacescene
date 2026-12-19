/**
 * 项目库 store：当前项目 id、列表元数据、保存状态、自动保存（防抖 + 最长等待）、
 * 缩略图抓取、崩溃副本（localStorage）、打开 / 新建 / 导入 / 复制 / 重命名 / 删除 / 导出。
 *
 * 存储读写走 storage.ts（IndexedDB → localStorage 兜底）；场景内容始终来自 sceneStore 的
 * captureSceneData() / restoreFromData()，打开项目后会以该状态重设撤销基线。
 *
 * 自动保存策略（与原版一致）：
 * - 任意改动 markDirty() 后 1s 防抖写盘（AUTOSAVE_DELAY）；
 * - 连续不停手改动时最多憋 8s（AUTOSAVE_MAX_WAIT）强制落一次，之后每 200ms 再落；
 * - 保存期间又有新改动（dirtyRev 变化）→ 保持 dirty 并继续排下一次自动保存；
 * - 缩略图最多每 4s 抓一张（THUMB_MIN_GAP，要从 GPU 画布读回像素）。
 */
import { create } from 'zustand';
import type { SceneData } from '../types';
import {
  createEmptyScene,
  parseSceneJSON,
  serializeScene,
  serializeSceneJSON,
} from '../serializer/serializer';
import { useSceneStore } from '../scene/sceneStore';
import { useEditorStore } from '../store/useEditorStore';
import { resetHistory } from '../history/historyStore';
import { SceneManager } from '../scene/SceneManager';
import { useUiStore } from '../ui/uiStore';
import { computeProjectStats, uniqueProjectName, type ProjectStats } from './projectFormat';
import {
  deleteProjectRecord,
  getLastProjectId,
  getProject,
  listProjects,
  putProject,
  setLastProjectId,
  type StoredProject,
} from './storage';

export type SaveState = 'saved' | 'saving' | 'dirty' | 'error';

export interface ProjectMeta {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  thumbnail: string | null;
  stats?: ProjectStats;
  size?: number;
}

export interface ProjectStoreState {
  open: boolean;
  booted: boolean;
  hydrating: boolean;
  saveState: SaveState;
  /** 最近一次成功写盘的时间戳（导航栏显示「已保存 HH:MM」） */
  savedAt: number | null;
  currentId: string | null;
  projects: ProjectMeta[];
  search: string;
  renamingId: string | null;

  setOpen: (open: boolean) => void;
  setSearch: (search: string) => void;
  setRenaming: (id: string | null) => void;
  refreshList: () => Promise<void>;
  boot: () => Promise<void>;
  markDirty: () => void;
  saveCurrent: (silent?: boolean) => Promise<boolean>;
  /** 立刻落盘未保存改动（切后台 / 隐藏页面时调用）并取消待触发的自动保存 */
  flushAutosave: () => Promise<boolean>;
  /** 把未保存场景同步写一份到 localStorage（关页 / 切后台时 IndexedDB 异步写入来不及） */
  writeCrashCopy: () => void;
  openProject: (id: string) => Promise<boolean>;
  createNewProject: () => Promise<void>;
  importProjectFile: (file: File) => Promise<boolean>;
  duplicateProject: (id: string) => Promise<boolean>;
  renameProject: (id: string, name: string) => Promise<boolean>;
  deleteProject: (id: string) => Promise<void>;
  exportProject: (id?: string) => Promise<void>;
}

/** 停手 1s 写盘 */
export const AUTOSAVE_DELAY = 1000;
/** 连续改动最多憋 8s */
export const AUTOSAVE_MAX_WAIT = 8000;
/** 缩略图最小抓取间隔 4s */
export const THUMB_MIN_GAP = 4000;
/** 崩溃副本（同步 localStorage，IndexedDB 异步写来不及时的兜底） */
export const LIB_CRASH_KEY = 'pascal-editor:crash';
/** 项目卡片缩略图尺寸与压缩质量（与原版一致） */
export const THUMB_WIDTH = 480;
export const THUMB_HEIGHT = 270;
export const THUMB_QUALITY = 0.72;

function metaOf(rec: StoredProject): ProjectMeta {
  return {
    id: rec.id,
    name: rec.name,
    createdAt: rec.createdAt,
    updatedAt: rec.updatedAt,
    thumbnail: rec.thumbnail,
    stats: rec.stats ?? computeProjectStats(rec.data),
    size: typeof rec.size === 'number' ? rec.size : JSON.stringify(rec.data).length,
  };
}

function sortMeta(list: ProjectMeta[]): ProjectMeta[] {
  return [...list].sort((a, b) => b.updatedAt - a.updatedAt);
}

function upsertMeta(list: ProjectMeta[], meta: ProjectMeta): ProjectMeta[] {
  return sortMeta([meta, ...list.filter((item) => item.id !== meta.id)]);
}

function newProjectId(): string {
  const cryptoObj = globalThis.crypto;
  if (cryptoObj && typeof cryptoObj.randomUUID === 'function') return cryptoObj.randomUUID();
  return `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 抓取当前画布作为项目缩略图：480×270、#171717 底、封面裁切（cover）、JPEG 0.72。
 * 非浏览器 / 渲染器未就绪时返回 null（保存时沿用旧缩略图）。
 */
function captureThumbnail(): string | null {
  if (typeof document === 'undefined') return null;
  try {
    const manager = SceneManager.getInstance();
    const renderer = manager.getRenderer();
    const scene = manager.getScene();
    const camera = manager.getCamera();
    if (!renderer || !scene || !camera) return null;
    renderer.render(scene, camera);
    const source = renderer.domElement;
    const sw = source.width;
    const sh = source.height;
    if (sw === 0 || sh === 0) return null;
    const canvas = document.createElement('canvas');
    canvas.width = THUMB_WIDTH;
    canvas.height = THUMB_HEIGHT;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.fillStyle = '#171717';
    ctx.fillRect(0, 0, THUMB_WIDTH, THUMB_HEIGHT);
    const scale = Math.max(THUMB_WIDTH / sw, THUMB_HEIGHT / sh);
    const dw = sw * scale;
    const dh = sh * scale;
    ctx.drawImage(source, (THUMB_WIDTH - dw) / 2, (THUMB_HEIGHT - dh) / 2, dw, dh);
    return canvas.toDataURL('image/jpeg', THUMB_QUALITY);
  } catch {
    return null;
  }
}

function downloadFile(content: string, fileName: string, mime: string): void {
  if (typeof document === 'undefined') return;
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function safeFileName(name: string): string {
  const trimmed = name.replace(/[\\/:*?"<>|]+/g, '_').trim();
  return trimmed.length > 0 ? trimmed : 'project';
}

const toast = (message: string): void => {
  useUiStore.getState().showToast(message);
};

export const useProjectStore = create<ProjectStoreState>()((set, get) => {
  /* ---- 自动保存 / 缩略图的会话内状态（store 闭包内，不是模块级变量） ---- */
  let dirtyRev = 0;
  let dirtySince: number | null = null;
  let autosaveTimer: ReturnType<typeof setTimeout> | null = null;
  let lastThumbAt = 0;

  const clearAutosave = (): void => {
    if (autosaveTimer !== null) {
      clearTimeout(autosaveTimer);
      autosaveTimer = null;
    }
  };

  const scheduleAutosave = (): void => {
    clearAutosave();
    const now = Date.now();
    const elapsed = dirtySince !== null ? now - dirtySince : 0;
    const wait =
      elapsed >= AUTOSAVE_MAX_WAIT ? 200 : Math.min(AUTOSAVE_DELAY, AUTOSAVE_MAX_WAIT - elapsed);
    autosaveTimer = setTimeout(() => {
      autosaveTimer = null;
      void get().saveCurrent(true);
    }, wait);
  };

  const clearCrashCopy = (): void => {
    try {
      if (typeof localStorage !== 'undefined') localStorage.removeItem(LIB_CRASH_KEY);
    } catch {
      // 忽略隐私模式 / 配额异常
    }
  };

  /** 启动时恢复上次异常退出留下的同步副本：比库里新才覆盖，然后清掉 */
  const recoverCrashCopy = async (): Promise<void> => {
    try {
      if (typeof localStorage === 'undefined') return;
      const raw = localStorage.getItem(LIB_CRASH_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Partial<StoredProject>;
      if (
        typeof parsed.id !== 'string' ||
        parsed.id.length === 0 ||
        parsed.data === undefined ||
        typeof parsed.data !== 'object'
      ) {
        localStorage.removeItem(LIB_CRASH_KEY);
        return;
      }
      const rec = parsed as StoredProject;
      const stored = await getProject(rec.id);
      if (!stored || (stored.updatedAt || 0) < (rec.updatedAt || 0)) {
        await putProject(rec);
      }
      localStorage.removeItem(LIB_CRASH_KEY);
    } catch {
      // 副本损坏或写入失败：留着下次启动再试
    }
  };

  /** 用场景数据重建编辑器与历史基线（打开 / 新建 / 导入 / 删除当前项目共用） */
  const hydrateFromData = (data: SceneData, currentId: string | null): void => {
    clearAutosave();
    dirtySince = null;
    set({ hydrating: true });
    try {
      useSceneStore.getState().restoreFromData(data);
      resetHistory();
      const ed = useEditorStore.getState();
      ed.setTool('select');
      ed.setMode('edit');
      ed.setSelection(null);
      ed.setMeasure(null);
      useUiStore.getState().setActiveCategory(null);
      useUiStore.getState().closeContextMenu();
    } finally {
      set({ hydrating: false, currentId });
    }
  };

  return {
    open: false,
    booted: false,
    hydrating: false,
    saveState: 'saved',
    savedAt: null,
    currentId: null,
    projects: [],
    search: '',
    renamingId: null,

    setOpen: (open) => {
      set({ open });
      if (open) {
        set({ renamingId: null });
        void get().refreshList();
      }
    },
    setSearch: (search) => set({ search }),
    setRenaming: (renamingId) => set({ renamingId }),

    refreshList: async () => {
      try {
        const records = await listProjects();
        set({ projects: sortMeta(records.map(metaOf)) });
      } catch (error) {
        toast(`读取项目库失败：${errorText(error)}`);
      }
    },

    boot: async () => {
      if (get().booted) return;
      set({ booted: true });
      try {
        await recoverCrashCopy();
        const records = await listProjects();
        set({ projects: sortMeta(records.map(metaOf)) });
        const lastId = getLastProjectId();
        const last = lastId ? records.find((rec) => rec.id === lastId) : undefined;
        if (last) {
          hydrateFromData(last.data, last.id);
          set({ saveState: 'saved', savedAt: last.updatedAt });
          return;
        }
        // 首次启动：把当前空场景落成一个项目，项目库不再是空的
        set({ saveState: 'dirty', savedAt: null });
        dirtySince = Date.now();
        await get().saveCurrent(true);
      } catch (error) {
        set({ saveState: 'error' });
        toast(`初始化项目失败：${errorText(error)}`);
      }
    },

    markDirty: () => {
      const state = get();
      if (state.hydrating) return;
      if (state.currentId === null) return;
      dirtyRev += 1;
      if (state.saveState !== 'dirty') {
        dirtySince = Date.now();
        set({ saveState: 'dirty' });
      }
      scheduleAutosave();
    },

    saveCurrent: async (silent = false) => {
      const state = get();
      if (state.hydrating) return false;
      const revAtStart = dirtyRev;
      set({ saveState: 'saving' });
      try {
        const data = serializeScene(useSceneStore.getState().captureSceneData());
        const title = data.title;
        const now = Date.now();
        const existing = state.currentId ? await getProject(state.currentId) : null;
        const id = existing?.id ?? state.currentId ?? newProjectId();

        // 缩略图：新项目 / 距上次抓图超过 4s 才重抓（读回 GPU 像素较贵），否则沿用旧图
        let thumbnail = existing?.thumbnail ?? null;
        if (thumbnail === null || now - lastThumbAt > THUMB_MIN_GAP) {
          const captured = captureThumbnail();
          if (captured !== null) {
            thumbnail = captured;
            lastThumbAt = now;
          }
        }

        const record: StoredProject = {
          id,
          name: title,
          createdAt: existing?.createdAt ?? now,
          updatedAt: now,
          thumbnail,
          stats: computeProjectStats(data),
          size: JSON.stringify(data).length,
          data,
        };
        await putProject(record);
        setLastProjectId(id);
        clearCrashCopy();

        // 保存期间又有新改动：保持 dirty 并排下一次自动保存
        const stillDirty = dirtyRev !== revAtStart;
        if (stillDirty) {
          if (dirtySince === null) dirtySince = Date.now();
        } else {
          dirtySince = null;
        }
        set({
          currentId: id,
          saveState: stillDirty ? 'dirty' : 'saved',
          savedAt: stillDirty ? get().savedAt : now,
          projects: upsertMeta(get().projects, metaOf(record)),
        });
        if (stillDirty) scheduleAutosave();
        if (!silent) toast('已保存');
        return true;
      } catch (error) {
        set({ saveState: 'error' });
        toast(`保存失败：${errorText(error)}`);
        return false;
      }
    },

    flushAutosave: async () => {
      clearAutosave();
      const state = get();
      if (state.currentId === null || state.saveState !== 'dirty') return false;
      return get().saveCurrent(true);
    },

    writeCrashCopy: () => {
      const state = get();
      if (state.currentId === null || state.saveState !== 'dirty') return;
      const existing = state.projects.find((item) => item.id === state.currentId);
      try {
        if (typeof localStorage === 'undefined') return;
        const data = serializeScene(useSceneStore.getState().captureSceneData());
        const rec: StoredProject = {
          id: state.currentId,
          name: data.title,
          createdAt: existing?.createdAt ?? Date.now(),
          updatedAt: Date.now(),
          thumbnail: existing?.thumbnail ?? null,
          stats: computeProjectStats(data),
          size: JSON.stringify(data).length,
          data,
        };
        localStorage.setItem(LIB_CRASH_KEY, JSON.stringify(rec));
      } catch {
        // 配额不够就算了（下次改动仍会尝试正常保存）
      }
    },

    openProject: async (id) => {
      try {
        clearAutosave();
        const record = await getProject(id);
        if (!record) {
          toast('项目不存在或已删除');
          await get().refreshList();
          return false;
        }
        hydrateFromData(record.data, record.id);
        setLastProjectId(record.id);
        set({
          open: false,
          saveState: 'saved',
          savedAt: record.updatedAt,
          search: '',
          renamingId: null,
        });
        toast(`已打开「${record.name}」`);
        return true;
      } catch (error) {
        toast(`打开项目失败：${errorText(error)}`);
        return false;
      }
    },

    createNewProject: async () => {
      try {
        // 先把当前改动落盘，避免切换时丢失
        if (get().currentId !== null) {
          await get().saveCurrent(true);
          await get().refreshList();
        }
        const names = get().projects.map((item) => item.name);
        const name = uniqueProjectName('未命名项目', names);
        const data = createEmptyScene(name);
        hydrateFromData(data, null);
        dirtyRev += 1; // 新项目需要一次强制落盘（即使之前 saved）
        dirtySince = Date.now();
        set({ open: false, saveState: 'dirty' });
        await get().saveCurrent(true);
        toast('已新建项目');
      } catch (error) {
        toast(`新建项目失败：${errorText(error)}`);
      }
    },

    importProjectFile: async (file) => {
      try {
        const text = await file.text();
        const parsed = parseSceneJSON(text);
        if (get().currentId !== null) await get().saveCurrent(true);
        const now = Date.now();
        const baseName =
          (typeof parsed.title === 'string' && parsed.title.trim()) ||
          file.name.replace(/\.json$/i, '') ||
          '导入的项目';
        const names = get().projects.map((item) => item.name);
        const name = uniqueProjectName(baseName, names);
        const data: SceneData = { ...parsed, title: name };
        const record: StoredProject = {
          id: newProjectId(),
          name,
          createdAt: now,
          updatedAt: now,
          thumbnail: null,
          stats: computeProjectStats(data),
          size: JSON.stringify(data).length,
          data,
        };
        await putProject(record);
        setLastProjectId(record.id);
        hydrateFromData(record.data, record.id);
        set({
          open: false,
          saveState: 'saved',
          savedAt: now,
          search: '',
          renamingId: null,
          projects: upsertMeta(get().projects, metaOf(record)),
        });
        // 重新落一次：抓取缩略图并补全统计
        await get().saveCurrent(true);
        toast(`已导入项目「${name}」`);
        return true;
      } catch (error) {
        toast(`导入失败：${errorText(error)}`);
        return false;
      }
    },

    duplicateProject: async (id) => {
      try {
        const rec = await getProject(id);
        if (!rec) {
          toast('项目数据读取失败');
          return false;
        }
        const now = Date.now();
        const copy: StoredProject = {
          ...rec,
          id: newProjectId(),
          name: `${rec.name || '未命名项目'} 副本`,
          createdAt: now,
          updatedAt: now,
        };
        await putProject(copy);
        set({ projects: upsertMeta(get().projects, metaOf(copy)), renamingId: null });
        toast('已复制项目');
        return true;
      } catch (error) {
        toast(`复制项目失败：${errorText(error)}`);
        return false;
      }
    },

    renameProject: async (id, name) => {
      const trimmed = name.trim();
      if (trimmed.length === 0) {
        toast('项目名不能为空');
        return false;
      }
      try {
        const record = await getProject(id);
        if (!record) {
          toast('项目不存在或已删除');
          return false;
        }
        const next: StoredProject = {
          ...record,
          name: trimmed,
          updatedAt: Date.now(),
          data: { ...record.data, title: trimmed },
        };
        await putProject(next);
        if (get().currentId === id) {
          useSceneStore.getState().setTitle(trimmed);
        }
        set({
          projects: upsertMeta(get().projects, metaOf(next)),
          renamingId: null,
        });
        toast('已重命名');
        return true;
      } catch (error) {
        toast(`重命名失败：${errorText(error)}`);
        return false;
      }
    },

    deleteProject: async (id) => {
      try {
        const deletingCurrent = get().currentId === id;
        await deleteProjectRecord(id);
        const remaining = get().projects.filter((item) => item.id !== id);
        set({ projects: remaining, renamingId: null });
        if (deletingCurrent) {
          clearAutosave();
          setLastProjectId(null);
          if (remaining.length > 0) {
            // 删除当前项目后留在项目库里，顺手打开剩余列表的第一个（与原版一致）
            const next = await getProject(remaining[0].id);
            if (next) {
              hydrateFromData(next.data, next.id);
              setLastProjectId(next.id);
              set({ currentId: next.id, saveState: 'saved', savedAt: next.updatedAt });
            }
          } else {
            // 一个都不剩：新建空白项目并落盘，避免编辑器停在「无当前项目」状态
            await get().createNewProject();
          }
        }
        toast('已删除项目');
      } catch (error) {
        toast(`删除失败：${errorText(error)}`);
      }
    },

    exportProject: async (id) => {
      try {
        const currentId = get().currentId;
        let data: SceneData;
        let name: string;
        if (id !== undefined && id !== currentId) {
          // 项目库里导出「其它项目」：读已落盘的记录
          const record = await getProject(id);
          if (!record) {
            toast('项目不存在或已删除');
            return;
          }
          data = record.data;
          name = record.name;
        } else {
          // 导出当前项目（未传 id 或 id === currentId）：取编辑器实时场景，
          // 尚未自动保存的改动也要包含在导出文件里（与原版 saveProject 行为一致）
          data = useSceneStore.getState().captureSceneData();
          name = data.title;
        }
        downloadFile(
          serializeSceneJSON(data, true),
          `${safeFileName(name)}.json`,
          'application/json',
        );
        toast('已导出 JSON');
      } catch (error) {
        toast(`导出失败：${errorText(error)}`);
      }
    },
  };
});
