import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SceneData, Wall } from '../types';
import {
  createEmptyScene,
  loadScene,
  serializeScene,
  serializeSceneJSON,
} from '../serializer/serializer';
import {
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
  resolveHistoryShortcut,
  runHistoryShortcut,
  scheduleCommit,
  undo,
  useHistoryStore,
} from './useHistory';
import type { HistorySceneAdapter, HistoryShortcutEvent } from './useHistory';

/** 最小的场景文档替身：场景数据 + 适配器（restore 用序列化结果重建，等价于真实读档） */
interface TestDoc {
  scene: SceneData;
  adapter: HistorySceneAdapter;
}

function createDoc(scene: SceneData = createEmptyScene('历史测试')): TestDoc {
  const doc: TestDoc = {
    scene,
    adapter: {
      capture: () => doc.scene,
      restore: (next) => {
        doc.scene = serializeScene(next);
      },
    },
  };
  return doc;
}

function makeWall(x = 0, z = 0, length = 4): Wall {
  return {
    level: 1,
    a: { x, z },
    b: { x: x + length, z },
    color: 0xdedbd3,
    materialId: 'plaster',
    innerMaterialId: 'plaster',
    innerNrm: null,
    innerUserSet: false,
    windows: [],
    doors: [],
  };
}

/** 模拟「建一面墙并提交」 */
function buildWall(doc: TestDoc, x = 0, label = '建墙'): boolean {
  doc.scene.projectStarted = true;
  doc.scene.walls.push(makeWall(x));
  return pushHistory(label);
}

function ui(): {
  canUndo: boolean;
  canRedo: boolean;
  undoLabel: string;
  redoLabel: string;
} {
  const s = useHistoryStore.getState();
  return {
    canUndo: s.canUndo,
    canRedo: s.canRedo,
    undoLabel: s.undoLabel,
    redoLabel: s.redoLabel,
  };
}

function keyEvent(overrides: Partial<HistoryShortcutEvent> = {}): HistoryShortcutEvent {
  return {
    key: 'z',
    code: 'KeyZ',
    ctrlKey: true,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    target: null,
    ...overrides,
  };
}

beforeEach(() => {
  bindHistoryScene(null);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  bindHistoryScene(null);
});

describe('建一面墙 → 撤销 → 重做', () => {
  it('往返后场景与 UI 状态完全一致', () => {
    const doc = createDoc();
    bindHistoryScene(doc.adapter);

    const emptyJSON = serializeSceneJSON(doc.scene);
    expect(useHistoryStore.getState().states).toHaveLength(1); // 基线
    expect(ui()).toEqual({ canUndo: false, canRedo: false, undoLabel: '', redoLabel: '' });

    // 建墙
    doc.scene.projectStarted = true;
    doc.scene.walls.push(makeWall(0, 0, 4));
    const builtJSON = serializeSceneJSON(doc.scene);
    expect(pushHistory('建墙')).toBe(true);

    expect(doc.scene.walls).toHaveLength(1);
    expect(useHistoryStore.getState().states).toHaveLength(2);
    expect(ui()).toEqual({ canUndo: true, canRedo: false, undoLabel: '建墙', redoLabel: '' });

    // 撤销：墙消失，回到空场景
    expect(undo()).toBe(true);
    expect(doc.scene.walls).toHaveLength(0);
    expect(doc.scene.projectStarted).toBe(false);
    expect(serializeSceneJSON(doc.scene)).toBe(emptyJSON);
    expect(ui()).toEqual({ canUndo: false, canRedo: true, undoLabel: '', redoLabel: '建墙' });
    expect(undo()).toBe(false); // 已在基线，再撤无效

    // 重做：墙回来，与建墙后的场景逐字段一致
    expect(redo()).toBe(true);
    const parsed: unknown = JSON.parse(builtJSON);
    expect(doc.scene.walls).toHaveLength(1);
    expect(doc.scene.walls[0]).toEqual(makeWall(0, 0, 4));
    expect(doc.scene.projectStarted).toBe(true);
    expect(serializeScene(doc.scene)).toEqual(loadScene(parsed));
    expect(serializeSceneJSON(doc.scene)).toBe(builtJSON);
    expect(ui()).toEqual({ canUndo: true, canRedo: false, undoLabel: '建墙', redoLabel: '' });
    expect(redo()).toBe(false); // 已在栈顶，再重做无效

    // 再撤 / 再重做一轮仍一致（栈顶快照没有被规范化改脏）
    expect(undo()).toBe(true);
    expect(redo()).toBe(true);
    expect(serializeSceneJSON(doc.scene)).toBe(builtJSON);
  });

  it('状态没有变化时不占撤销位', () => {
    const doc = createDoc();
    bindHistoryScene(doc.adapter);

    expect(pushHistory('空操作')).toBe(false);
    expect(useHistoryStore.getState().states).toHaveLength(1);

    expect(buildWall(doc)).toBe(true);
    expect(pushHistory('没有改动')).toBe(false);

    const s = useHistoryStore.getState();
    expect(s.states).toHaveLength(2);
    expect(s.labels).toEqual(['', '建墙']);
    expect(s.ptr).toBe(1);
    expect(s.undoLabel).toBe('建墙');
  });

  it('撤销后产生新提交会丢弃原来的重做分支', () => {
    const doc = createDoc();
    bindHistoryScene(doc.adapter);

    buildWall(doc, 0, '第一面');
    buildWall(doc, 6, '第二面');
    expect(doc.scene.walls).toHaveLength(2);

    expect(undo()).toBe(true);
    expect(doc.scene.walls).toHaveLength(1);
    expect(ui()).toMatchObject({ canRedo: true, redoLabel: '第二面' });

    // 在撤销后的状态上继续建墙：现有 1 面 + 新增 1 面
    expect(buildWall(doc, 12, '第三面')).toBe(true);
    const s = useHistoryStore.getState();
    expect(s.states).toHaveLength(3);
    expect(s.labels).toEqual(['', '第一面', '第三面']);
    expect(s.ptr).toBe(2);
    expect(doc.scene.walls).toHaveLength(2);
    expect(doc.scene.walls[1].a.x).toBe(12);
    expect(ui()).toEqual({ canUndo: true, canRedo: false, undoLabel: '第三面', redoLabel: '' });
    expect(redo()).toBe(false);

    expect(undo()).toBe(true);
    expect(doc.scene.walls).toHaveLength(1);
    expect(undo()).toBe(true);
    expect(doc.scene.walls).toHaveLength(0);
    expect(redo()).toBe(true);
    expect(redo()).toBe(true);
    expect(doc.scene.walls[1].a.x).toBe(12);
  });
});

describe('合并提交（scheduleCommit / flushPending / cancelPending）', () => {
  it('连续手势合并为一步，标签取首次传入，延迟取最晚截止', () => {
    vi.useFakeTimers();
    const doc = createDoc();
    bindHistoryScene(doc.adapter);

    doc.scene.projectStarted = true;
    doc.scene.walls.push(makeWall(0));
    scheduleCommit('拖尺寸', 120);

    vi.advanceTimersByTime(80);
    doc.scene.walls.push(makeWall(6));
    scheduleCommit('拖尺寸（重复）', 120); // 截止时间顺延到 80 + 120

    vi.advanceTimersByTime(119);
    expect(useHistoryStore.getState().states).toHaveLength(1); // 还没到点
    expect(useHistoryStore.getState().pendingLabel).toBe('拖尺寸');

    vi.advanceTimersByTime(1);
    const s = useHistoryStore.getState();
    expect(s.states).toHaveLength(2);
    expect(s.labels).toEqual(['', '拖尺寸']);
    expect(s.ptr).toBe(1);
    expect(s.pendingLabel).toBeNull();
    expect(s.pendingTimer).toBeNull();
    expect(s.undoLabel).toBe('拖尺寸');

    // 两次改动合并为一步：一次撤销把两面墙一起撤掉
    expect(undo()).toBe(true);
    expect(doc.scene.walls).toHaveLength(0);
    expect(redo()).toBe(true);
    expect(doc.scene.walls).toHaveLength(2);
  });

  it('flushPending 立即落步并清理定时器，重复调用不重复提交', () => {
    vi.useFakeTimers();
    const doc = createDoc();
    bindHistoryScene(doc.adapter);

    doc.scene.projectStarted = true;
    doc.scene.walls.push(makeWall(0));
    scheduleCommit('延迟提交', 500);
    expect(flushPending()).toBe(true);

    const s = useHistoryStore.getState();
    expect(s.states).toHaveLength(2);
    expect(s.pendingLabel).toBeNull();
    expect(s.pendingTimer).toBeNull();

    vi.advanceTimersByTime(1000);
    expect(useHistoryStore.getState().states).toHaveLength(2); // 旧定时器不会二次提交
    expect(flushPending()).toBe(false);
  });

  it('cancelPending 丢弃挂起提交，不影响之后的新动作', () => {
    vi.useFakeTimers();
    const doc = createDoc();
    bindHistoryScene(doc.adapter);

    doc.scene.projectStarted = true;
    doc.scene.walls.push(makeWall(0));
    scheduleCommit('会被取消', 500);
    cancelPending();

    vi.advanceTimersByTime(1000);
    expect(useHistoryStore.getState().states).toHaveLength(1);
    expect(useHistoryStore.getState().ptr).toBe(0);
    expect(useHistoryStore.getState().pendingLabel).toBeNull();
    expect(useHistoryStore.getState().pendingTimer).toBeNull();

    doc.scene.walls.push(makeWall(6));
    expect(pushHistory('新动作')).toBe(true);
    expect(useHistoryStore.getState().states).toHaveLength(2);
    expect(useHistoryStore.getState().labels[1]).toBe('新动作');
  });

  it('undo 会先把挂起的延迟提交落步，再撤销它', () => {
    vi.useFakeTimers();
    const doc = createDoc();
    bindHistoryScene(doc.adapter);

    doc.scene.projectStarted = true;
    doc.scene.walls.push(makeWall(0));
    scheduleCommit('改材质', 300);

    expect(undo()).toBe(true);
    expect(doc.scene.walls).toHaveLength(0);
    expect(ui()).toEqual({ canUndo: false, canRedo: true, undoLabel: '', redoLabel: '改材质' });
    expect(useHistoryStore.getState().pendingTimer).toBeNull();
    expect(useHistoryStore.getState().states).toHaveLength(2);
  });
});

describe('复合操作（beginBatch / endBatch）', () => {
  it('建多面墙 + 批内多次提交合并为一步，标签以批内最后一次 pushHistory 为准', () => {
    const doc = createDoc();
    bindHistoryScene(doc.adapter);

    beginBatch();
    for (let i = 0; i < 4; i += 1) {
      doc.scene.projectStarted = true;
      doc.scene.walls.push(makeWall(i * 5));
      expect(pushHistory('建墙')).toBe(false); // 批内只记标签，不落步
      scheduleCommit('批内延迟提交应被忽略', 10);
    }
    pushHistory('建房间');

    let s = useHistoryStore.getState();
    expect(s.states).toHaveLength(1);
    expect(s.pendingLabel).toBeNull(); // beginBatch 已取消挂起，之后的 scheduleCommit 被忽略
    expect(s.batchDepth).toBe(1);

    expect(endBatch('整间房')).toBe(true);
    s = useHistoryStore.getState();
    expect(s.states).toHaveLength(2);
    expect(s.labels).toEqual(['', '建房间']); // 批内最后记下的标签覆盖
    expect(s.batchDepth).toBe(0);
    expect(s.undoLabel).toBe('建房间');

    // 整组操作一次撤销 / 重做
    expect(undo()).toBe(true);
    expect(doc.scene.walls).toHaveLength(0);
    expect(ui()).toEqual({ canUndo: false, canRedo: true, undoLabel: '', redoLabel: '建房间' });
    expect(redo()).toBe(true);
    expect(doc.scene.walls).toHaveLength(4);
  });

  it('beginBatch 取消之前挂起的延迟提交，批内 scheduleCommit 被忽略', () => {
    vi.useFakeTimers();
    const doc = createDoc();
    bindHistoryScene(doc.adapter);

    doc.scene.projectStarted = true;
    doc.scene.walls.push(makeWall(0));
    scheduleCommit('批前挂起', 200);
    expect(useHistoryStore.getState().pendingLabel).toBe('批前挂起');

    beginBatch();
    expect(useHistoryStore.getState().pendingLabel).toBeNull();
    expect(useHistoryStore.getState().pendingTimer).toBeNull();

    doc.scene.walls.push(makeWall(6));
    scheduleCommit('批内忽略', 100);
    vi.advanceTimersByTime(1000);
    expect(useHistoryStore.getState().states).toHaveLength(1);
    expect(useHistoryStore.getState().pendingLabel).toBeNull();

    expect(endBatch('一次手势')).toBe(true);
    const s = useHistoryStore.getState();
    expect(s.states).toHaveLength(2);
    expect(s.labels[1]).toBe('一次手势');
    expect(doc.scene.walls).toHaveLength(2);
  });

  it('嵌套批处理在最外层结束时才落步；批内没有 pushHistory 时使用 endBatch 标签', () => {
    const doc = createDoc();
    bindHistoryScene(doc.adapter);

    beginBatch();
    beginBatch();
    doc.scene.projectStarted = true;
    doc.scene.walls.push(makeWall(0));

    expect(endBatch('内层')).toBe(false);
    expect(useHistoryStore.getState().states).toHaveLength(1);
    expect(useHistoryStore.getState().batchDepth).toBe(1);

    expect(endBatch('外层动作')).toBe(true);
    const s = useHistoryStore.getState();
    expect(s.states).toHaveLength(2);
    expect(s.labels).toEqual(['', '外层动作']);
    expect(s.batchDepth).toBe(0);

    // 没有进行中的批处理时 endBatch 是安全的空操作
    expect(endBatch('多余结束')).toBe(false);
    expect(useHistoryStore.getState().states).toHaveLength(2);
  });
});

describe('重置与上限', () => {
  it('resetHistory 以当前场景为新基线，并清理挂起提交', () => {
    vi.useFakeTimers();
    const doc = createDoc();
    bindHistoryScene(doc.adapter);

    buildWall(doc, 0, '建墙');
    buildWall(doc, 6, '再建一面');
    doc.scene.walls.push(makeWall(12));
    scheduleCommit('挂起中', 200);
    expect(useHistoryStore.getState().pendingTimer).not.toBeNull();

    resetHistory();
    const s = useHistoryStore.getState();
    expect(s.states).toHaveLength(1);
    expect(s.labels).toEqual(['']);
    expect(s.ptr).toBe(0);
    expect(s.chars).toBe(serializeSceneJSON(doc.scene).length);
    expect(s.pendingLabel).toBeNull();
    expect(s.pendingTimer).toBeNull();
    expect(s.batchDepth).toBe(0);
    expect(ui()).toEqual({ canUndo: false, canRedo: false, undoLabel: '', redoLabel: '' });

    vi.advanceTimersByTime(1000);
    expect(useHistoryStore.getState().states).toHaveLength(1);
    expect(undo()).toBe(false);
    expect(redo()).toBe(false);

    // 新基线之后继续提交 / 撤销仍正常
    buildWall(doc, 18, '新一步');
    expect(undo()).toBe(true);
    expect(doc.scene.walls).toHaveLength(3);
  });

  it(`最多保留 ${HIST_LIMIT} 步（含基线），超出时从最旧一端丢弃`, () => {
    const doc = createDoc();
    bindHistoryScene(doc.adapter);

    const total = HIST_LIMIT + 10;
    for (let i = 1; i <= total; i += 1) {
      doc.scene.projectStarted = true;
      doc.scene.walls.push(makeWall(i * 2));
      expect(pushHistory(`建墙 ${i}`)).toBe(true);
    }

    let s = useHistoryStore.getState();
    expect(s.states).toHaveLength(HIST_LIMIT);
    expect(s.ptr).toBe(HIST_LIMIT - 1);
    expect(s.labels[0]).toBe('建墙 11'); // 初始基线与前 10 步已被丢弃，最旧保留的是第 11 步
    expect(s.labels[HIST_LIMIT - 1]).toBe(`建墙 ${total}`);
    expect(doc.scene.walls).toHaveLength(total);

    let steps = 0;
    while (undo()) steps += 1;
    expect(steps).toBe(HIST_LIMIT - 1);
    // 初始基线与最早的 10 次提交被丢弃：能回到的最旧状态是第 11 面墙
    expect(doc.scene.walls).toHaveLength(total - (HIST_LIMIT - 1));
    s = useHistoryStore.getState();
    expect(s.canUndo).toBe(false);
    expect(s.canRedo).toBe(true);
    expect(redo()).toBe(true);
    expect(doc.scene.walls).toHaveLength(total - (HIST_LIMIT - 1) + 1);
  });

  it('总字符数超过 HIST_MAX_CHARS 时从最旧一端丢弃并同步 chars', () => {
    const doc = createDoc();
    bindHistoryScene(doc.adapter);

    const bigMask = `data:image/png;base64,${'A'.repeat(1024 * 1024)}`;
    doc.scene.terrainMask = bigMask;

    for (let i = 0; i < 27; i += 1) {
      // 每次快照约 1MB 且内容不同，累计约 29MB > 24MB 上限
      doc.scene.terrainMask = `${bigMask}${String.fromCharCode(65 + (i % 26))}${'x'.repeat(i)}`;
      expect(pushHistory(`大快照 ${i}`)).toBe(true);
    }

    const s = useHistoryStore.getState();
    expect(s.chars).toBeLessThanOrEqual(HIST_MAX_CHARS);
    expect(s.chars).toBe(s.states.reduce((sum, item) => sum + item.length, 0));
    expect(s.states.length).toBeLessThan(28);
    expect(s.states.length).toBeGreaterThanOrEqual(2);
    expect(s.ptr).toBe(s.states.length - 1);
    expect(s.canUndo).toBe(true);

    // 裁剪后撤销仍能恢复到上一份快照
    const undoLabel = s.undoLabel;
    expect(undo()).toBe(true);
    expect(useHistoryStore.getState().redoLabel).toBe(undoLabel);
    expect(doc.scene.terrainMask?.endsWith(`Z${'x'.repeat(25)}`)).toBe(true);
  });
});

describe('restoring 保护与异常处理', () => {
  it('重建期间 restoring=true，期间的提交 / 挂起 / 批处理 / 重置全部被忽略', () => {
    const doc = createDoc();
    bindHistoryScene(doc.adapter);
    buildWall(doc, 0, '建墙');

    const baseRestore = doc.adapter.restore;
    const observed: {
      restoring: boolean;
      push: boolean | null;
      endBatch: boolean | null;
      snapshotInside: {
        pendingLabel: string | null;
        batchDepth: number;
        restoring: boolean;
      } | null;
    } = { restoring: false, push: null, endBatch: null, snapshotInside: null };

    doc.adapter.restore = (scene) => {
      baseRestore(scene);
      observed.restoring = useHistoryStore.getState().restoring;
      observed.push = pushHistory('重建期间不应记录');
      scheduleCommit('重建期间不应挂起', 5);
      beginBatch();
      resetHistory();
      observed.endBatch = endBatch('重建期间不应落步');
      const inside = useHistoryStore.getState();
      observed.snapshotInside = {
        pendingLabel: inside.pendingLabel,
        batchDepth: inside.batchDepth,
        restoring: inside.restoring,
      };
    };

    expect(undo()).toBe(true);
    expect(doc.scene.walls).toHaveLength(0);
    expect(observed).toEqual({
      restoring: true,
      push: false,
      endBatch: false,
      snapshotInside: { pendingLabel: null, batchDepth: 0, restoring: true },
    });

    const s = useHistoryStore.getState();
    expect(s.restoring).toBe(false);
    expect(s.states).toHaveLength(2); // 基线 + 建墙，没有被重建期间的调用改动
    expect(s.ptr).toBe(0);
    expect(s.labels).toEqual(['', '建墙']);
    expect(s.batchDepth).toBe(0);
    expect(s.pendingLabel).toBeNull();
    expect(s.pendingTimer).toBeNull();

    // 恢复后仍可正常提交，且会丢弃原重做分支
    expect(buildWall(doc, 9, '新墙')).toBe(true);
    expect(useHistoryStore.getState().states).toHaveLength(2);
    expect(useHistoryStore.getState().labels).toEqual(['', '新墙']);
    expect(useHistoryStore.getState().canRedo).toBe(false);
  });

  it('restore 抛错时恢复 restoring、保持游标与场景不变', () => {
    const doc = createDoc();
    bindHistoryScene(doc.adapter);
    buildWall(doc, 0, '建墙');

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    doc.adapter.restore = () => {
      throw new Error('重建失败');
    };

    expect(undo()).toBe(false);
    const s = useHistoryStore.getState();
    expect(errorSpy).toHaveBeenCalled();
    expect(s.restoring).toBe(false);
    expect(s.ptr).toBe(1);
    expect(s.states).toHaveLength(2);
    expect(s.canUndo).toBe(true);
    expect(doc.scene.walls).toHaveLength(1);
  });

  it('未绑定场景适配器时各 API 安全空转', () => {
    expect(pushHistory('建墙')).toBe(false);
    scheduleCommit('改材质', 50);
    expect(useHistoryStore.getState().pendingLabel).toBeNull();
    expect(flushPending()).toBe(false);
    expect(undo()).toBe(false);
    expect(redo()).toBe(false);
    expect(useHistoryStore.getState().states).toHaveLength(0);
    expect(useHistoryStore.getState().ptr).toBe(-1);
    resetHistory();
    expect(useHistoryStore.getState().ptr).toBe(-1);
    expect(ui()).toEqual({ canUndo: false, canRedo: false, undoLabel: '', redoLabel: '' });
  });
});

describe('快捷键解析（Ctrl+Z / Ctrl+Shift+Z）', () => {
  it('正确识别撤销 / 重做组合并驱动历史', () => {
    const doc = createDoc();
    bindHistoryScene(doc.adapter);
    buildWall(doc, 0, '建墙');

    expect(resolveHistoryShortcut(keyEvent())).toBe('undo');
    expect(resolveHistoryShortcut(keyEvent({ shiftKey: true, key: 'Z' }))).toBe('redo');

    expect(runHistoryShortcut(keyEvent({ target: null }))).toBe('undo');
    expect(doc.scene.walls).toHaveLength(0);
    expect(runHistoryShortcut(keyEvent({ shiftKey: true }))).toBe('redo');
    expect(doc.scene.walls).toHaveLength(1);

    // 不匹配的组合
    expect(resolveHistoryShortcut(keyEvent({ key: 'y', code: 'KeyY' }))).toBeNull();
    expect(resolveHistoryShortcut(keyEvent({ ctrlKey: false }))).toBeNull();
    expect(resolveHistoryShortcut(keyEvent({ altKey: true }))).toBeNull();
    expect(resolveHistoryShortcut(keyEvent({ code: 'KeyA', key: 'a' }))).toBeNull();
    // macOS 的 Cmd+Z / Cmd+Shift+Z 等价支持
    expect(resolveHistoryShortcut(keyEvent({ ctrlKey: false, metaKey: true }))).toBe('undo');
    expect(
      resolveHistoryShortcut(keyEvent({ ctrlKey: false, metaKey: true, shiftKey: true })),
    ).toBe('redo');
  });

  it('焦点在文本输入控件时不拦截，其他控件正常触发', () => {
    const textInput = { tagName: 'INPUT', type: 'text' } as unknown as EventTarget;
    const defaultInput = { tagName: 'INPUT' } as unknown as EventTarget;
    const textarea = { tagName: 'TEXTAREA' } as unknown as EventTarget;
    const editable = { tagName: 'DIV', isContentEditable: true } as unknown as EventTarget;
    const rangeInput = { tagName: 'INPUT', type: 'range' } as unknown as EventTarget;
    const checkbox = { tagName: 'INPUT', type: 'checkbox' } as unknown as EventTarget;

    expect(resolveHistoryShortcut(keyEvent({ target: textInput }))).toBeNull();
    expect(resolveHistoryShortcut(keyEvent({ target: defaultInput }))).toBeNull();
    expect(resolveHistoryShortcut(keyEvent({ target: textarea }))).toBeNull();
    expect(resolveHistoryShortcut(keyEvent({ target: editable }))).toBeNull();
    expect(resolveHistoryShortcut(keyEvent({ target: rangeInput }))).toBe('undo');
    expect(resolveHistoryShortcut(keyEvent({ target: checkbox }))).toBe('undo');

    // 被文本框拦截时不会改动历史
    const doc = createDoc();
    bindHistoryScene(doc.adapter);
    buildWall(doc, 0, '建墙');
    expect(runHistoryShortcut(keyEvent({ target: textInput, shiftKey: true }))).toBeNull();
    expect(doc.scene.walls).toHaveLength(1);
  });
});
