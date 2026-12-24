/**
 * 撤销 / 重做的 React 入口：
 * - useHistory()：订阅 canUndo / canRedo / undoLabel / redoLabel，并返回全部操作 API；
 * - useHistoryShortcuts()：在 window 上挂 Ctrl+Z（撤销）/ Ctrl+Shift+Z（重做），
 *   焦点在文本输入类控件里时自动让位给原生输入框撤销；
 * - 其余独立函数（pushHistory / scheduleCommit / ...）来自 historyStore，这里统一再导出，
 *   业务代码从本文件或 historyStore 引入均可。
 *
 * 快捷键监听是独立 hook 而不是内置在 useHistory 里：useHistory 可以被多个组件同时调用，
 * 而监听只应在应用根组件安装一次（见 App.tsx）。
 */

import { useEffect } from 'react';
import {
  bindHistoryScene,
  beginBatch,
  cancelPending,
  endBatch,
  flushPending,
  pushHistory,
  redo,
  resetHistory,
  scheduleCommit,
  undo,
  useHistoryStore,
} from './historyStore';
import type { HistoryUiState } from './historyStore';

export { useHistoryStore } from './historyStore';
export {
  DEFAULT_HISTORY_LABEL,
  HIST_LIMIT,
  HIST_MAX_CHARS,
  bindHistoryScene,
  beginBatch,
  cancelPending,
  endBatch,
  flushPending,
  pushHistory,
  redo,
  resetHistory,
  scheduleCommit,
  undo,
} from './historyStore';
export type {
  HistorySceneAdapter,
  HistoryStoreState,
  HistoryTimer,
  HistoryUiState,
} from './historyStore';

/** 快捷键提示文案（供后续 UI 按钮 title 使用） */
export const HISTORY_SHORTCUTS = {
  undo: 'Ctrl+Z',
  redo: 'Ctrl+Shift+Z',
} as const;

export type HistoryShortcutAction = 'undo' | 'redo';

/** 触发撤销 / 重做所需的键盘事件最小形状（真实 KeyboardEvent 结构兼容，测试可构造普通对象） */
export interface HistoryShortcutEvent {
  readonly key: string;
  readonly code?: string;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly shiftKey?: boolean;
  readonly altKey?: boolean;
  readonly target?: EventTarget | null;
}

export interface HistoryApi {
  pushHistory: (label?: string) => boolean;
  scheduleCommit: (label?: string, delay?: number) => void;
  flushPending: () => boolean;
  cancelPending: () => void;
  beginBatch: () => void;
  endBatch: (label?: string) => boolean;
  undo: () => boolean;
  redo: () => boolean;
  resetHistory: () => void;
  bindHistoryScene: typeof bindHistoryScene;
}

export interface UseHistoryResult extends HistoryUiState, HistoryApi {}

/** 只有真正会吃掉 Ctrl+Z 的文本输入才拦截快捷键（range / checkbox / color 等不拦） */
const TEXT_INPUT_TYPES: ReadonlySet<string> = new Set([
  'text',
  'search',
  'url',
  'email',
  'number',
  'password',
  'tel',
]);

interface TextEntryLike {
  tagName?: unknown;
  type?: unknown;
  isContentEditable?: unknown;
}

/** 事件目标是否是可编辑文本控件（input 文本类 / textarea / contentEditable） */
export function isTextEntryTarget(target: EventTarget | null | undefined): boolean {
  if (target === null || target === undefined || typeof target !== 'object') return false;
  const el = target as unknown as TextEntryLike;
  if (el.isContentEditable === true) return true;
  if (typeof el.tagName !== 'string') return false;
  const tag = el.tagName.toUpperCase();
  if (tag === 'TEXTAREA') return true;
  if (tag !== 'INPUT') return false;
  const type = typeof el.type === 'string' && el.type.length > 0 ? el.type.toLowerCase() : 'text';
  return TEXT_INPUT_TYPES.has(type);
}

/**
 * 把键盘事件解析成撤销 / 重做动作；不匹配或被文本输入拦截时返回 null。
 * 支持 Ctrl+Z / Ctrl+Shift+Z，macOS 上等价支持 Cmd+Z / Cmd+Shift+Z；Alt 组合不处理。
 */
export function resolveHistoryShortcut(event: HistoryShortcutEvent): HistoryShortcutAction | null {
  if (isTextEntryTarget(event.target ?? null)) return null;
  if (event.ctrlKey !== true && event.metaKey !== true) return null;
  if (event.altKey === true) return null;

  const key = event.key.toLowerCase();
  const isZ = key === 'z' || event.code === 'KeyZ';
  if (!isZ) return null;

  return event.shiftKey === true ? 'redo' : 'undo';
}

/** 解析并执行一次快捷键事件（供非 React 入口 / 测试复用）；未命中返回 null */
export function runHistoryShortcut(event: HistoryShortcutEvent): HistoryShortcutAction | null {
  const action = resolveHistoryShortcut(event);
  if (action === null) return null;
  if (action === 'undo') undo();
  else redo();
  return action;
}

/** 订阅撤销 / 重做 UI 状态，并拿到全部历史操作 API */
export function useHistory(): UseHistoryResult {
  const canUndo = useHistoryStore((state) => state.canUndo);
  const canRedo = useHistoryStore((state) => state.canRedo);
  const undoLabel = useHistoryStore((state) => state.undoLabel);
  const redoLabel = useHistoryStore((state) => state.redoLabel);

  return {
    canUndo,
    canRedo,
    undoLabel,
    redoLabel,
    pushHistory,
    scheduleCommit,
    flushPending,
    cancelPending,
    beginBatch,
    endBatch,
    undo,
    redo,
    resetHistory,
    bindHistoryScene,
  };
}

/**
 * 在应用根组件安装全局快捷键：Ctrl+Z 撤销、Ctrl+Shift+Z 重做。
 * 卸载时自动移除监听；多次挂载（如 StrictMode 开发态）由清理函数保证不会叠加。
 */
export function useHistoryShortcuts(enabled = true): void {
  useEffect(() => {
    if (!enabled || typeof window === 'undefined') return undefined;

    const handleKeyDown = (event: KeyboardEvent): void => {
      const action = resolveHistoryShortcut(event);
      if (action === null) return;
      event.preventDefault();
      if (action === 'undo') undo();
      else redo();
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [enabled]);
}
