/**
 * 界面瞬态 store：面板折叠、分类浮层、Toast、右键菜单、确认弹窗、模型导入记录、材质开关。
 * 全部可变状态集中在 zustand，组件不持有模块级变量。
 */
import { create } from 'zustand';
import type { EditorCategory } from '../types';

export type PanelId =
  'levels' | 'inspector' | 'env' | 'city' | 'wall' | 'terrain' | 'ground' | 'roof';

export type ModelLibKind = 'tree' | 'grass' | 'flower' | 'item';

export interface ContextMenuItem {
  label: string;
  danger?: boolean;
  disabled?: boolean;
  onSelect: () => void;
}

export interface ContextMenuState {
  x: number;
  y: number;
  items: ContextMenuItem[];
}

export interface ConfirmOptions {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
}

export interface ConfirmState extends ConfirmOptions {
  resolve: (ok: boolean) => void;
}

export interface ToastState {
  id: number;
  message: string;
  duration: number;
}

export interface UiState {
  collapsed: Record<PanelId, boolean>;
  toggleCollapsed: (id: PanelId) => void;
  setCollapsed: (id: PanelId, value: boolean) => void;
  activeCategory: EditorCategory | null;
  setActiveCategory: (category: EditorCategory | null) => void;
  toast: ToastState | null;
  toastSeq: number;
  showToast: (message: string, duration?: number) => void;
  clearToast: (id: number) => void;
  contextMenu: ContextMenuState | null;
  openContextMenu: (x: number, y: number, items: ContextMenuItem[]) => void;
  closeContextMenu: () => void;
  confirmState: ConfirmState | null;
  requestConfirm: (options: ConfirmOptions) => Promise<boolean>;
  resolveConfirm: (ok: boolean) => void;
  materialsEnabled: boolean;
  setMaterialsEnabled: (enabled: boolean) => void;
  importedModels: Record<ModelLibKind, string[]>;
  addImportedModel: (kind: ModelLibKind, fileName: string) => void;
  /** 漫游模式：鼠标是否已锁定（显示准星交互提示 / 隐藏「点击锁定」提示） */
  walkLocked: boolean;
  setWalkLocked: (locked: boolean) => void;
  /** 漫游准星指向门窗时的提示（「按 E 开/关窗」）；无目标为 null */
  interactPrompt: string | null;
  setInteractPrompt: (prompt: string | null) => void;
  /** 海岸环境：相机当前是否位于水面以下（HUD / 海岸面板徽标用） */
  coastUnderwater: boolean;
  setCoastUnderwater: (underwater: boolean) => void;
}

const DEFAULT_COLLAPSED: Record<PanelId, boolean> = {
  levels: false,
  inspector: false,
  env: false,
  city: false,
  wall: false,
  terrain: false,
  ground: false,
  roof: false,
};

export const useUiStore = create<UiState>()((set, get) => ({
  collapsed: { ...DEFAULT_COLLAPSED },
  toggleCollapsed: (id) =>
    set((state) => ({ collapsed: { ...state.collapsed, [id]: !state.collapsed[id] } })),
  setCollapsed: (id, value) => set((state) => ({ collapsed: { ...state.collapsed, [id]: value } })),

  activeCategory: null,
  setActiveCategory: (activeCategory) => set({ activeCategory }),

  toast: null,
  toastSeq: 0,
  showToast: (message, duration = 2200) => {
    const id = get().toastSeq + 1;
    set({ toast: { id, message, duration }, toastSeq: id });
  },
  clearToast: (id) => {
    if (get().toast?.id === id) set({ toast: null });
  },

  contextMenu: null,
  openContextMenu: (x, y, items) => set({ contextMenu: { x, y, items } }),
  closeContextMenu: () => {
    if (get().contextMenu !== null) set({ contextMenu: null });
  },

  confirmState: null,
  requestConfirm: (options) =>
    new Promise<boolean>((resolve) => {
      set({ confirmState: { ...options, resolve } });
    }),
  resolveConfirm: (ok) => {
    const pending = get().confirmState;
    if (!pending) return;
    set({ confirmState: null });
    pending.resolve(ok);
  },

  materialsEnabled: true,
  setMaterialsEnabled: (materialsEnabled) => set({ materialsEnabled }),

  importedModels: { tree: [], grass: [], flower: [], item: [] },
  addImportedModel: (kind, fileName) =>
    set((state) => {
      const list = state.importedModels[kind];
      if (list.includes(fileName)) return state;
      return {
        importedModels: { ...state.importedModels, [kind]: [...list, fileName] },
      };
    }),

  walkLocked: false,
  setWalkLocked: (walkLocked) => {
    if (get().walkLocked !== walkLocked) set({ walkLocked });
  },
  interactPrompt: null,
  setInteractPrompt: (interactPrompt) => {
    if (get().interactPrompt !== interactPrompt) set({ interactPrompt });
  },
  coastUnderwater: false,
  setCoastUnderwater: (coastUnderwater) => {
    if (get().coastUnderwater !== coastUnderwater) set({ coastUnderwater });
  },
}));
