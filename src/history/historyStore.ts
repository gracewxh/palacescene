/**
 * 撤销 / 重做（整场景 JSON 快照）。
 *
 * 策略与旧版一致：
 * - 每次提交把「当前场景」经 serializer 规范化后序列化成 JSON 文本存为一步；
 * - 撤销 / 重做就是把对应快照经 loadScene 重新校验、规范化，再交给场景适配器重建；
 * - 快照上限 HIST_LIMIT 步、总字符上限 HIST_MAX_CHARS，超出时从最旧一端丢弃
 *   （至少保留基线与当前状态）；
 * - 所有可变状态（栈、游标、restoring 标志、待提交合并、批处理深度、定时器句柄、
 *   场景适配器）全部放在 zustand store 内，模块作用域没有可变变量。
 *
 * 与场景层的边界：
 * - 历史模块不直接持有 Three.js 对象或实体数组，只通过 HistorySceneAdapter
 *   读取 / 写回 SceneData；后续的场景 store 在初始化时调用 bindHistoryScene() 绑定即可。
 * - 适配器的 restore() 执行期间 restoring 为 true，所有提交 / 重置请求都会被忽略，
 *   适配器内部即使触发了「变更 → pushHistory」也不会污染历史栈。
 */

import { create } from 'zustand';
import type { SceneData } from '../types';
import { loadScene, serializeSceneJSON } from '../serializer/serializer';

/** 最多保留的快照步数（含基线，与原版一致） */
export const HIST_LIMIT = 40;
/** 所有快照 JSON 文本的总字符上限（画过地形遮罩时单张会大很多） */
export const HIST_MAX_CHARS = 24 * 1024 * 1024;
/** 未命名动作的默认标签 */
export const DEFAULT_HISTORY_LABEL = '编辑';
/** 标签缺失时给 UI 的兜底动作名 */
const FALLBACK_ACTION_LABEL = '操作';

export type HistoryTimer = ReturnType<typeof setTimeout>;

/**
 * 历史模块与场景层之间的唯一接口。
 *
 * - capture：返回当前场景的纯数据视图（可含尚未提交的改动）；
 * - restore：用快照重建场景，必须同步完成且可重复调用；重建期间 restoring=true。
 */
export interface HistorySceneAdapter {
  capture(): SceneData;
  restore(scene: SceneData): void;
}

/** 供撤销 / 重做按钮等 UI 订阅的状态 */
export interface HistoryUiState {
  canUndo: boolean;
  canRedo: boolean;
  /** 下一次撤销会撤回的动作名；不可撤销时为空字符串 */
  undoLabel: string;
  /** 下一次重做会恢复的动作名；不可重做时为空字符串 */
  redoLabel: string;
}

export interface HistoryStoreState extends HistoryUiState {
  // ---- 快照栈（states[ptr] 即当前状态） ----
  states: string[];
  /** labels[i] 是产生 states[i] 的动作名；基线为 '' */
  labels: string[];
  ptr: number;
  /** states 中全部字符串的长度之和，用于内存上限控制 */
  chars: number;

  // ---- 重建保护 ----
  restoring: boolean;

  // ---- 合并提交 ----
  pendingLabel: string | null;
  pendingTimer: HistoryTimer | null;
  pendingAt: number;

  // ---- 复合操作批处理 ----
  batchDepth: number;
  batchLabel: string;

  // ---- 场景适配器 ----
  sceneAdapter: HistorySceneAdapter | null;

  // ---- 动作 ----
  setSceneAdapter: (adapter: HistorySceneAdapter | null) => void;
  pushHistory: (label?: string) => boolean;
  scheduleCommit: (label?: string, delay?: number) => void;
  flushPending: () => boolean;
  cancelPending: () => void;
  beginBatch: () => void;
  endBatch: (label?: string) => boolean;
  undo: () => boolean;
  redo: () => boolean;
  resetHistory: () => void;
}

function normalizeLabel(label: string | undefined, fallback = DEFAULT_HISTORY_LABEL): string {
  if (typeof label !== 'string') return fallback;
  const trimmed = label.trim();
  return trimmed.length > 0 ? trimmed : fallback;
}

function emptyUi(): HistoryUiState {
  return { canUndo: false, canRedo: false, undoLabel: '', redoLabel: '' };
}

/** 由栈内容推导 UI 状态；每次栈变化都同步写回 store，保证不悬空 */
function uiOf(states: readonly string[], labels: readonly string[], ptr: number): HistoryUiState {
  const canUndo = ptr > 0;
  const canRedo = ptr >= 0 && ptr < states.length - 1;
  return {
    canUndo,
    canRedo,
    undoLabel: canUndo ? labels[ptr] || FALLBACK_ACTION_LABEL : '',
    redoLabel: canRedo ? labels[ptr + 1] || FALLBACK_ACTION_LABEL : '',
  };
}

/** 序列化当前场景为快照文本；无适配器或序列化失败时返回 null（不抛出） */
function captureSnapshot(adapter: HistorySceneAdapter | null): string | null {
  if (adapter === null) return null;
  try {
    return serializeSceneJSON(adapter.capture());
  } catch (error) {
    console.error('[history] 生成场景快照失败：', error);
    return null;
  }
}

export const useHistoryStore = create<HistoryStoreState>()((set, get) => {
  /**
   * 真正落一步：状态与栈顶相同就不占撤销位；落新步会丢弃原重做分支；
   * 超出步数 / 内存上限时从最旧一端丢，至少保留基线 + 当前状态。
   */
  const commitNow = (label: string | undefined): boolean => {
    const current = get();
    if (current.restoring || current.batchDepth > 0) return false;

    const snap = captureSnapshot(current.sceneAdapter);
    if (snap === null) return false;

    // 极端情况：还没有基线（例如适配器刚绑定但基线采集失败），先把当前状态立为基线
    if (current.ptr < 0) {
      const states = [snap];
      const labels = [''];
      set({
        states,
        labels,
        ptr: 0,
        chars: snap.length,
        ...uiOf(states, labels, 0),
      });
      return true;
    }

    if (current.states[current.ptr] === snap) return false;

    // 保留 [0..ptr] 的已走分支，丢弃 ptr 之后的重做分支，再压入新状态
    const states = current.states.slice(0, current.ptr + 1);
    const labels = current.labels.slice(0, current.ptr + 1);
    states.push(snap);
    labels.push(normalizeLabel(label));

    let ptr = states.length - 1;
    while (states.length > HIST_LIMIT && ptr > 1) {
      states.shift();
      labels.shift();
      ptr -= 1;
    }

    let chars = 0;
    for (const item of states) chars += item.length;
    while (chars > HIST_MAX_CHARS && ptr > 1) {
      chars -= states[0].length;
      states.shift();
      labels.shift();
      ptr -= 1;
    }

    set({ states, labels, ptr, chars, ...uiOf(states, labels, ptr) });
    return true;
  };

  /** 把 states[targetPtr] 解析并重建到场景上；成功后才移动游标 */
  const applySnapshotAt = (targetPtr: number): boolean => {
    const current = get();
    const adapter = current.sceneAdapter;
    const raw = current.states[targetPtr];
    if (current.restoring || adapter === null || raw === undefined) return false;

    let scene: SceneData;
    try {
      const parsed: unknown = JSON.parse(raw);
      scene = loadScene(parsed);
    } catch (error) {
      console.error('[history] 解析历史快照失败：', error);
      return false;
    }

    set({ restoring: true });
    try {
      adapter.restore(scene);
    } catch (error) {
      console.error('[history] 应用历史快照失败：', error);
      return false;
    } finally {
      set({ restoring: false });
    }

    // 重建出来的场景再序列化后可能与快照有细微差异；用实际结果覆盖栈顶，
    // 下一步比较时才不会把「刚恢复的状态」误判成一次新改动。
    const latest = get();
    const states = latest.states.slice();
    const labels = latest.labels.slice();
    let chars = latest.chars;
    const normalized = captureSnapshot(adapter);
    if (normalized !== null) {
      chars += normalized.length - states[targetPtr].length;
      states[targetPtr] = normalized;
    }

    set({
      states,
      labels,
      ptr: targetPtr,
      chars,
      ...uiOf(states, labels, targetPtr),
    });
    return true;
  };

  return {
    states: [],
    labels: [],
    ptr: -1,
    chars: 0,
    restoring: false,
    pendingLabel: null,
    pendingTimer: null,
    pendingAt: 0,
    batchDepth: 0,
    batchLabel: '',
    sceneAdapter: null,
    ...emptyUi(),

    setSceneAdapter: (adapter) => {
      if (get().restoring) return;
      get().cancelPending();
      set({ sceneAdapter: adapter, batchDepth: 0, batchLabel: '' });
      if (adapter === null) {
        set({ states: [], labels: [], ptr: -1, chars: 0, ...emptyUi() });
        return;
      }
      // 绑定新场景 = 以当前场景为基线重新开栈
      get().resetHistory();
    },

    pushHistory: (label) => {
      const current = get();
      if (current.restoring) return false;

      // 复合操作进行中：只记下标签（后记的覆盖先记的），等 endBatch 一起落步
      if (current.batchDepth > 0) {
        set({ batchLabel: normalizeLabel(label) });
        return false;
      }

      // 同一次动作里先挂起的延迟提交（如中间态），会被这一步的最终状态取代
      get().cancelPending();
      return commitNow(label);
    },

    /**
     * 合并提交：同一次手势里的连续改动（拖滑条、连续点 +/-）只留一步。
     * delay 是「停手多久算结束」；多次调用取最晚的截止时间，避免频繁重置拖尾。
     * 标签取第一次挂起时的动作名。
     */
    scheduleCommit: (label, delay = 0) => {
      const current = get();
      if (current.restoring || current.batchDepth > 0 || current.sceneAdapter === null) return;

      const wait = typeof delay === 'number' && Number.isFinite(delay) ? Math.max(0, delay) : 0;
      const at = Date.now() + wait;
      const nextLabel = current.pendingLabel ?? normalizeLabel(label);
      let nextAt = current.pendingAt;
      let nextTimer = current.pendingTimer;

      if (nextTimer === null || at > nextAt) {
        if (nextTimer !== null) clearTimeout(nextTimer);
        nextAt = at;
        nextTimer = setTimeout(() => {
          // 定时器可能已被 flushPending / cancelPending 清理；只认当前登记的那一个
          if (get().pendingTimer !== nextTimer) return;
          get().flushPending();
        }, wait);
      }

      set({ pendingLabel: nextLabel, pendingAt: nextAt, pendingTimer: nextTimer });
    },

    flushPending: () => {
      const current = get();
      if (current.restoring) return false;

      const timer = current.pendingTimer;
      const label = current.pendingLabel;
      if (timer !== null) clearTimeout(timer);
      if (timer !== null || current.pendingAt !== 0 || label !== null) {
        set({ pendingTimer: null, pendingAt: 0, pendingLabel: null });
      }
      if (label === null) return false;
      return commitNow(label);
    },

    cancelPending: () => {
      const current = get();
      if (current.pendingTimer !== null) clearTimeout(current.pendingTimer);
      if (
        current.pendingTimer !== null ||
        current.pendingLabel !== null ||
        current.pendingAt !== 0
      ) {
        set({ pendingTimer: null, pendingLabel: null, pendingAt: 0 });
      }
    },

    beginBatch: () => {
      const current = get();
      if (current.restoring) return;
      if (current.batchDepth === 0) {
        get().cancelPending();
        set({ batchDepth: 1, batchLabel: '' });
      } else {
        set({ batchDepth: current.batchDepth + 1 });
      }
    },

    endBatch: (label) => {
      const current = get();
      if (current.restoring || current.batchDepth === 0) return false;

      const nextDepth = current.batchDepth - 1;
      if (nextDepth > 0) {
        set({ batchDepth: nextDepth });
        return false;
      }

      // 批内有 pushHistory 时以最后记下的标签为准，否则用 endBatch 传入的标签
      const finalLabel = current.batchLabel || normalizeLabel(label);
      set({ batchDepth: 0, batchLabel: '' });
      return commitNow(finalLabel);
    },

    undo: () => {
      if (get().restoring) return false;
      // 刚改完还没落步的延迟提交先落一步，撤销才撤得到它
      get().flushPending();
      const current = get();
      if (current.restoring || current.ptr <= 0) return false;
      return applySnapshotAt(current.ptr - 1);
    },

    redo: () => {
      if (get().restoring) return false;
      get().flushPending();
      const current = get();
      if (current.restoring || current.ptr < 0 || current.ptr >= current.states.length - 1) {
        return false;
      }
      return applySnapshotAt(current.ptr + 1);
    },

    resetHistory: () => {
      if (get().restoring) return;
      get().cancelPending();
      const snap = captureSnapshot(get().sceneAdapter);
      const base = { batchDepth: 0, batchLabel: '' };
      if (snap === null) {
        set({ ...base, states: [], labels: [], ptr: -1, chars: 0, ...emptyUi() });
        return;
      }
      const states = [snap];
      const labels = [''];
      set({ ...base, states, labels, ptr: 0, chars: snap.length, ...uiOf(states, labels, 0) });
    },
  };
});

// ---------------------------------------------------------------------------
// 独立函数式 API（组件外 / 事件处理里直接调用；与 useHistoryStore 方法一一对应）
// ---------------------------------------------------------------------------

/** 绑定 / 解绑当前场景的数据适配器；绑定（或换绑）会以绑定时的场景为基线重置历史 */
export function bindHistoryScene(adapter: HistorySceneAdapter | null): void {
  useHistoryStore.getState().setSceneAdapter(adapter);
}

/** 创建类操作：动作已结束，立刻落一步（批处理中只记标签） */
export function pushHistory(label: string = DEFAULT_HISTORY_LABEL): boolean {
  return useHistoryStore.getState().pushHistory(label);
}

/** 连续手势：delay 毫秒内的多次调用合并为一步，标签取首次传入 */
export function scheduleCommit(label: string = DEFAULT_HISTORY_LABEL, delay = 0): void {
  useHistoryStore.getState().scheduleCommit(label, delay);
}

/** 立刻落步已挂起的合并提交（没有挂起时返回 false） */
export function flushPending(): boolean {
  return useHistoryStore.getState().flushPending();
}

/** 丢弃已挂起但尚未落步的合并提交 */
export function cancelPending(): void {
  useHistoryStore.getState().cancelPending();
}

/** 开始一个复合操作；期间的提交合并到 endBatch 落为一步，可嵌套 */
export function beginBatch(): void {
  useHistoryStore.getState().beginBatch();
}

/** 结束一层复合操作；最外层结束时统一落步并返回是否产生了新快照 */
export function endBatch(label: string = DEFAULT_HISTORY_LABEL): boolean {
  return useHistoryStore.getState().endBatch(label);
}

/** 撤销一步；成功返回 true（没有可撤销步骤或重建失败返回 false） */
export function undo(): boolean {
  return useHistoryStore.getState().undo();
}

/** 重做一步；成功返回 true */
export function redo(): boolean {
  return useHistoryStore.getState().redo();
}

/** 以当前场景为基线清空历史（读档 / 新建项目后调用） */
export function resetHistory(): void {
  useHistoryStore.getState().resetHistory();
}
