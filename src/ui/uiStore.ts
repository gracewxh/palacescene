/**
 * 界面瞬态 store：面板折叠、分类浮层、Toast、右键菜单、确认弹窗、模型导入记录、材质开关。
 * 全部可变状态集中在 zustand，组件不持有模块级变量。
 */
import { create } from 'zustand';
import type { BuildStyle, EditorCategory } from '../types';
import { useEditorStore } from '../store/useEditorStore';
import { BUILD_STYLE_TOOLS, CATEGORY_TOOLS } from './labels';

export type PanelId =
  'levels' | 'inspector' | 'env' | 'city' | 'wall' | 'terrain' | 'ground' | 'roof' | 'nature';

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

export interface PanelPosition {
  x: number;
  y: number;
}

/** 环境浮动面板拖拽位置的持久化键（仅存 UI 位置，不进项目存档） */
const ENV_PANEL_POS_KEY = 'palacescene.envPanelPos';

function readEnvPanelPos(): PanelPosition | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(ENV_PANEL_POS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      typeof (parsed as PanelPosition).x === 'number' &&
      typeof (parsed as PanelPosition).y === 'number' &&
      Number.isFinite((parsed as PanelPosition).x) &&
      Number.isFinite((parsed as PanelPosition).y)
    ) {
      return { x: (parsed as PanelPosition).x, y: (parsed as PanelPosition).y };
    }
  } catch {
    // 忽略损坏的本地数据，回退到默认右上角
  }
  return null;
}

function writeEnvPanelPos(pos: PanelPosition | null): void {
  if (typeof localStorage === 'undefined') return;
  try {
    if (pos === null) localStorage.removeItem(ENV_PANEL_POS_KEY);
    else localStorage.setItem(ENV_PANEL_POS_KEY, JSON.stringify(pos));
  } catch {
    // 隐私模式 / 存储禁用时仅保持内存状态
  }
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
  /** Build 分类下的建筑体系（现代 / 古代），切换时复位不属于新体系的工具 */
  buildStyle: BuildStyle;
  setBuildStyle: (style: BuildStyle) => void;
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
  /** 环境属性面板的自定义位置（null = 默认右上角），拖拽后持久化到 localStorage */
  envPanelPos: PanelPosition | null;
  setEnvPanelPos: (pos: PanelPosition | null) => void;
  /** 退出环境：关闭环境层并复位面板折叠态（回到默认编辑器） */
  exitEnvironment: () => void;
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
  nature: false,
};

export const useUiStore = create<UiState>()((set, get) => ({
  collapsed: { ...DEFAULT_COLLAPSED },
  toggleCollapsed: (id) =>
    set((state) => ({ collapsed: { ...state.collapsed, [id]: !state.collapsed[id] } })),
  setCollapsed: (id, value) => set((state) => ({ collapsed: { ...state.collapsed, [id]: value } })),

  activeCategory: null,
  // 切换分类时复位不属于新分类的工具，避免上一个工具的下一级浮动菜单残留
  setActiveCategory: (activeCategory) => {
    const prev = get().activeCategory;
    if (prev === activeCategory) return;
    set({ activeCategory });
    if (activeCategory === null) return;
    const editor = useEditorStore.getState();
    if (activeCategory === 'paint') {
      if (editor.tool !== 'paint') editor.setTool('paint');
    } else if (!CATEGORY_TOOLS[activeCategory].includes(editor.tool)) {
      editor.setTool('select');
    }
  },

  buildStyle: 'modern',
  setBuildStyle: (buildStyle) => {
    if (get().buildStyle === buildStyle) return;
    set({ buildStyle });
    const editor = useEditorStore.getState();
    const allowed = BUILD_STYLE_TOOLS[buildStyle].some((item) => item.tool === editor.tool);
    if (!allowed) editor.setTool('select');
  },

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

  envPanelPos: readEnvPanelPos(),
  setEnvPanelPos: (pos) => {
    writeEnvPanelPos(pos);
    set({ envPanelPos: pos });
  },
  exitEnvironment: () => {
    useEditorStore.getState().setEnvironmentEnabled(false);
    set((state) =>
      state.collapsed.env ? { collapsed: { ...state.collapsed, env: false } } : state,
    );
  },
}));
