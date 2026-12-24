/**
 * 工具层（第 5 步）单元测试：
 * - ToolManager：注册 / 激活停用 / 指针事件分发 / 光标与提示 / ESC 回 SelectTool / Shift 吸附循环 / 无残留监听；
 * - 各工具：建墙四模式、门窗 CSG 开洞、楼梯 / 栏杆 / 支柱、屋顶 / 屋架、地形雕刻、地面绘制、涂刷、家具、自然物、测量、选择删除；
 * - 历史：操作结束 pushHistory，可撤销 / 重做。
 *
 * Node 环境无 WebGL / DOM：用真实 THREE.Scene + PerspectiveCamera + 纯对象画布替身，
 * 通过相机投影把世界坐标换算成屏幕坐标驱动指针事件。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { createDefaultTools, ToolManager } from './index';
import type { CanvasPointerEventType, Tool, ToolContext } from './types';
import { snapPoint } from './snap';
import { PreviewOverlay } from '../scene/previewOverlay';
import { computeArcPoints, ARC_SEGS } from './WallTool';
import { parsePaintSpec } from './paintSpecs';
import { pointerToNdc } from './raycast';
import { useUiStore } from '../ui/uiStore';
import { useEditorStore } from '../store/useEditorStore';
import { useSceneStore, createSceneHistoryAdapter } from '../scene/sceneStore';
import type { RoofRec, TrussRec } from '../scene/sceneStore';
import {
  bindHistoryScene,
  pushHistory,
  redo,
  resetHistory,
  undo,
  useHistoryStore,
  flushPending,
} from '../history/historyStore';
import {
  WALL_H_DEFAULT,
  clampEnvHour as _unusedClamp,
  createEmptyScene,
} from '../serializer/serializer';
import { heightAt, readTerrainHeights } from '../builders/terrainBuilder';
import { worldToMaskPixel, MASK_SIZE } from '../builders/groundPaintBuilder';
import { levelBaseY } from '../builders/shared';

void _unusedClamp;

const W = 800;
const H = 600;

interface FakeCanvas {
  style: Record<string, string>;
  addEventListenerCount: number;
  getBoundingClientRect: () => {
    left: number;
    top: number;
    width: number;
    height: number;
    right: number;
    bottom: number;
    x: number;
    y: number;
  };
  addEventListener: () => void;
  removeEventListener: () => void;
}

interface FakeWindow {
  listeners: Map<string, Set<(...args: unknown[]) => void>>;
  addEventListener: (type: string, fn: (...args: unknown[]) => void) => void;
  removeEventListener: (type: string, fn: (...args: unknown[]) => void) => void;
  count: (type: string) => number;
}

function makeFakeCanvas(): FakeCanvas {
  const c: FakeCanvas = {
    style: {},
    addEventListenerCount: 0,
    getBoundingClientRect: () => ({
      left: 0,
      top: 0,
      width: W,
      height: H,
      right: W,
      bottom: H,
      x: 0,
      y: 0,
    }),
    addEventListener: () => {
      c.addEventListenerCount += 1;
    },
    removeEventListener: () => {
      // noop
    },
  };
  return c;
}

function makeFakeWindow(): FakeWindow {
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  return {
    listeners,
    addEventListener: (type, fn) => {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener: (type, fn) => {
      listeners.get(type)?.delete(fn);
    },
    count: (type) => listeners.get(type)?.size ?? 0,
  };
}

let scene: THREE.Scene;
let camera: THREE.PerspectiveCamera;
let canvas: FakeCanvas;
let fakeWindow: FakeWindow;
let orbitEnabled: boolean;
let manager: ToolManager;
let restoreDocument: (() => void) | null = null;
let overlay: PreviewOverlay | null = null;

function makeContext(): ToolContext {
  return {
    scene,
    camera,
    canvas: canvas as unknown as HTMLCanvasElement,
    overlay,
    setOrbitEnabled: (enabled: boolean) => {
      orbitEnabled = enabled;
    },
  };
}

beforeEach(() => {
  useHistoryStore.getState().cancelPending();
  bindHistoryScene(null);
  useSceneStore.getState().detach();
  useEditorStore.getState().resetToolOptions();

  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(55, W / H, 0.1, 600);
  camera.position.set(0, 18, 16);
  camera.lookAt(0, 0, 0);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld(true);
  canvas = makeFakeCanvas();
  fakeWindow = makeFakeWindow();
  orbitEnabled = true;

  useSceneStore.getState().attach(scene);
  useSceneStore.getState().restoreFromData(createEmptyScene());
  useEditorStore.getState().resetToolOptions();
  useEditorStore.setState({
    level: 1,
    tool: 'select',
    selection: null,
    measure: null,
    hint: '',
    cursor: 'default',
    wallHeight: WALL_H_DEFAULT,
    envHour: 12,
  });
  bindHistoryScene(createSceneHistoryAdapter());

  manager = new ToolManager(createDefaultTools(), {
    contextProvider: makeContext,
    keyTarget: fakeWindow as unknown as Window,
  });
  manager.attach();
  manager.setActiveTool('select');
});

afterEach(() => {
  manager.dispose();
  overlay?.dispose();
  overlay = null;
  bindHistoryScene(null);
  useSceneStore.getState().detach();
  useEditorStore.getState().resetToolOptions();
  restoreDocument?.();
  restoreDocument = null;
});

/** 世界坐标 → 画布 client 坐标（与 pointerToNdc 互逆） */
function clientAt(x: number, y: number, z: number): { clientX: number; clientY: number } {
  const v = new THREE.Vector3(x, y, z).project(camera);
  return {
    clientX: (v.x * 0.5 + 0.5) * W,
    clientY: (-v.y * 0.5 + 0.5) * H,
  };
}

function pointerEvent(
  clientX: number,
  clientY: number,
  extra: Record<string, unknown> = {},
): PointerEvent {
  return {
    clientX,
    clientY,
    button: 0,
    buttons: 1,
    preventDefault: () => undefined,
    stopPropagation: () => undefined,
    ...extra,
  } as unknown as PointerEvent;
}

function send(
  type: CanvasPointerEventType,
  x: number,
  y: number,
  z: number,
  extra: Record<string, unknown> = {},
): void {
  const c = clientAt(x, y, z);
  manager.handleCanvasPointer(type, pointerEvent(c.clientX, c.clientY, extra));
}

/** 在世界坐标 (x, y, z) 处完成一次点击（pointerdown + pointerup 同点） */
function clickAt(x: number, y: number, z: number, extra: Record<string, unknown> = {}): void {
  send('pointerdown', x, y, z, extra);
  send('pointerup', x, y, z, extra);
}

function clickGround(x: number, z: number, extra: Record<string, unknown> = {}): void {
  clickAt(x, 0, z, extra);
}

function dragGround(
  from: [number, number],
  to: [number, number],
  extra: Record<string, unknown> = {},
): void {
  send('pointerdown', from[0], 0, from[1], extra);
  const mid: [number, number] = [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2];
  send('pointermove', mid[0], 0, mid[1], extra);
  send('pointermove', to[0], 0, to[1], extra);
  send('pointerup', to[0], 0, to[1], extra);
}

function noSnap(): void {
  useEditorStore.getState().setToolOptions({ snap: 'off' });
}

/**
 * Node 无 DOM：给 syncMaskAfterPaint 提供一个最小画布替身，
 * 每编码一次 PNG 返回不同的 dataURL（等价于浏览器里笔画内容变化），
 * 让地面绘制快照能进入历史栈。
 */
function installFakeMaskCanvas(): () => void {
  const g = globalThis as unknown as { document?: unknown };
  const prev = g.document;
  let serial = 0;
  g.document = {
    createElement: (tag: string): Record<string, unknown> => {
      if (tag !== 'canvas') return {};
      return {
        width: 0,
        height: 0,
        getContext: () => ({
          createImageData: (w: number, h: number) => ({
            data: new Uint8ClampedArray(w * h * 4),
          }),
          putImageData: (img: { data: Uint8ClampedArray }, x: number, y: number) => {
            void x;
            void y;
            // 像素内容参与编码结果，保证不同笔画得到不同 dataURL
            let checksum = 0;
            for (let i = 0; i < img.data.length; i += 4096)
              checksum = (checksum + img.data[i]) % 65521;
            serial = serial * 31 + checksum;
          },
        }),
        toDataURL: () => `data:image/png;base64,MASK${serial}`,
      };
    },
  };
  return () => {
    if (prev === undefined) delete g.document;
    else g.document = prev;
  };
}

function buildRoom(x0: number, z0: number, x1: number, z1: number): void {
  noSnap();
  useSceneStore.getState().addWallChain(
    [
      { x: x0, z: z0 },
      { x: x1, z: z0 },
      { x: x1, z: z1 },
      { x: x0, z: z1 },
    ],
    true,
  );
  resetHistory();
}

function historyState(): {
  undoLabel: string;
  redoLabel: string;
  canUndo: boolean;
  canRedo: boolean;
} {
  const s = useHistoryStore.getState();
  return { undoLabel: s.undoLabel, redoLabel: s.redoLabel, canUndo: s.canUndo, canRedo: s.canRedo };
}

/* =========================================================
   1. ToolManager：注册 / 激活 / 光标与提示 / 切换清理 / 监听不残留
   ========================================================= */

describe('ToolManager：统一分发与生命周期', () => {
  it('默认工具集包含全部工具名（除 walk 外）', () => {
    const ids = manager.getRegisteredIds();
    expect(ids).toEqual(
      expect.arrayContaining([
        'select',
        'terrain',
        'path_paint',
        'wall',
        'window',
        'door',
        'stair',
        'railing',
        'pillar',
        'roof',
        'truss',
        'tree',
        'grass',
        'flower',
        'item',
        'paint',
        'measure',
        'building',
        'building_decor',
        'building_step',
      ]),
    );
    expect(ids).toHaveLength(20);
    expect(manager.hasTool('walk')).toBe(false);
  });

  it('激活工具时设置 cursor / hint / orbit；切换工具清理干净且不增加任何画布监听', () => {
    expect(fakeWindow.count('keydown')).toBe(1);
    expect(canvas.addEventListenerCount).toBe(0);

    manager.setActiveTool('wall');
    expect(manager.getActiveId()).toBe('wall');
    expect(useEditorStore.getState().tool).toBe('wall');
    expect(useEditorStore.getState().cursor).toBe('default');
    expect(useEditorStore.getState().hint).toContain('建墙');
    expect(canvas.style.cursor).toBe('default');
    expect(orbitEnabled).toBe(true);

    manager.setActiveTool('terrain');
    expect(manager.getActiveId()).toBe('terrain');
    expect(useEditorStore.getState().tool).toBe('terrain');
    expect(useEditorStore.getState().hint).toContain('地形雕刻');
    expect(orbitEnabled).toBe(false); // 拖拽笔刷工具激活期间关闭轨道相机

    manager.setActiveTool('select');
    expect(manager.getActiveId()).toBe('select');
    expect(useEditorStore.getState().cursor).toBe('default');
    expect(useEditorStore.getState().hint).toContain('点击选择');
    expect(orbitEnabled).toBe(true);

    // 多次切换不叠加键盘监听，工具从未在画布上注册监听
    manager.setActiveTool('roof');
    manager.setActiveTool('door');
    manager.setActiveTool('paint');
    expect(fakeWindow.count('keydown')).toBe(1);
    expect(canvas.addEventListenerCount).toBe(0);

    // 幂等切换
    manager.setActiveTool('paint');
    expect(manager.getActiveId()).toBe('paint');

    manager.dispose();
    expect(fakeWindow.count('keydown')).toBe(0);
    expect(manager.getActiveTool()).toBeNull();
  });

  it('未注册工具（walk）回退到 select，并同步 store.tool', () => {
    manager.setActiveTool('walk');
    expect(manager.getActiveId()).toBe('select');
    expect(useEditorStore.getState().tool).toBe('select');
  });

  it('切换工具时旧工具的半成品状态被清理（建墙落点不残留）', () => {
    noSnap();
    useEditorStore.getState().setToolOptions({ wallMode: 'walls' });
    manager.setActiveTool('wall');
    clickGround(-2, 0); // 第一个落点（尚未成墙）
    expect(useSceneStore.getState().walls).toHaveLength(0);

    manager.setActiveTool('select');
    manager.setActiveTool('wall');
    clickGround(2, 0); // 若旧落点残留，这里会与 (-2,0) 连成一面墙
    expect(useSceneStore.getState().walls).toHaveLength(0);
    expect(historyState().canUndo).toBe(false);
  });

  it('指针事件只转发给当前激活工具，非主键点击被过滤，右键菜单可被工具消费', () => {
    const calls: string[] = [];
    const makeDummy = (id: 'select' | 'wall'): Tool => ({
      id,
      activate: () => calls.push(`${id}:activate`),
      deactivate: () => calls.push(`${id}:deactivate`),
      onPointerDown: (e) => calls.push(`${id}:down:${e.button}`),
      onPointerMove: () => calls.push(`${id}:move`),
      onPointerUp: () => calls.push(`${id}:up`),
      onPointerLeave: () => calls.push(`${id}:leave`),
      onContextMenu: () => {
        calls.push(`${id}:ctx`);
        return id === 'wall';
      },
      dispose: () => calls.push(`${id}:dispose`),
    });
    const dummy = new ToolManager([makeDummy('select'), makeDummy('wall')], {
      contextProvider: makeContext,
    });
    dummy.attach();
    dummy.setActiveTool('wall');
    calls.length = 0;

    const down = pointerEvent(10, 10, { button: 0 });
    const rightDown = pointerEvent(10, 10, { button: 2, buttons: 2 });
    let prevented = 0;
    const ctxMenu = pointerEvent(10, 10, {
      preventDefault: () => {
        prevented += 1;
      },
    });
    dummy.handleCanvasPointer('pointerdown', down);
    dummy.handleCanvasPointer('pointerdown', rightDown); // 右键不触发工具
    dummy.handleCanvasPointer('pointermove', down);
    dummy.handleCanvasPointer('pointerup', down);
    dummy.handleCanvasPointer('pointerleave', down);
    dummy.handleCanvasPointer('contextmenu', ctxMenu);

    expect(calls).toEqual(['wall:down:0', 'wall:move', 'wall:up', 'wall:leave', 'wall:ctx']);
    expect(prevented).toBe(1);

    // 切到 select 后事件只到 select，且旧工具先 deactivate
    calls.length = 0;
    dummy.setActiveTool('select');
    expect(calls).toEqual(['wall:deactivate', 'select:activate']);
    calls.length = 0;
    dummy.handleCanvasPointer('pointerdown', down);
    expect(calls).toEqual(['select:down:0']);

    // 未消费右键菜单 → 不 preventDefault
    prevented = 0;
    dummy.handleCanvasPointer('contextmenu', ctxMenu);
    expect(prevented).toBe(0);

    dummy.dispose();
    expect(calls).toContain('select:dispose');
    expect(calls).toContain('wall:dispose');
  });

  it('ESC：任意工具回到 SelectTool（并取消半成品）；选择工具下清空选择与测量', () => {
    noSnap();
    useEditorStore.getState().setToolOptions({ wallMode: 'walls' });
    manager.setActiveTool('wall');
    clickGround(-2, 0);
    let prevented = 0;
    manager.handleKeyDown({
      key: 'Escape',
      preventDefault: () => {
        prevented += 1;
      },
    });
    expect(prevented).toBe(1);
    expect(manager.getActiveId()).toBe('select');
    expect(useEditorStore.getState().tool).toBe('select');
    expect(historyState().canUndo).toBe(false);

    // 回到建墙：之前的落点已被清理
    manager.setActiveTool('wall');
    clickGround(1, 0);
    clickGround(4, 0);
    expect(useSceneStore.getState().walls).toHaveLength(1);
    // 撤销后再切回 select 层，验证 ESC 从其它工具也能回去
    manager.setActiveTool('window');
    manager.handleKeyDown({ key: 'Escape', repeat: true }); // 长按 repeat 忽略
    expect(manager.getActiveId()).toBe('window');
    manager.handleKeyDown({ key: 'Escape' });
    expect(manager.getActiveId()).toBe('select');

    // 选择工具下 ESC 清空选择与测量结果
    useEditorStore.getState().setSelection({ kind: 'wall', id: 1 });
    useEditorStore.getState().setMeasure({
      from: { x: 0, z: 0 },
      to: { x: 1, z: 0 },
      distance: 1,
    });
    manager.handleKeyDown({ key: 'Escape' });
    expect(useEditorStore.getState().selection).toBeNull();
    expect(useEditorStore.getState().measure).toBeNull();
  });

  it('Shift：建墙 / 楼梯 / 栏杆循环切换吸附模式，其它工具不受影响', () => {
    expect(useEditorStore.getState().toolOptions.snap).toBe('grid');
    manager.setActiveTool('wall');
    manager.handleKeyDown({ key: 'Shift' });
    expect(useEditorStore.getState().toolOptions.snap).toBe('lines');
    manager.handleKeyDown({ key: 'Shift' });
    expect(useEditorStore.getState().toolOptions.snap).toBe('angles');
    manager.handleKeyDown({ key: 'Shift' });
    expect(useEditorStore.getState().toolOptions.snap).toBe('off');
    manager.handleKeyDown({ key: 'Shift' });
    expect(useEditorStore.getState().toolOptions.snap).toBe('grid');

    // 按住不放的 repeat 不再切换
    manager.handleKeyDown({ key: 'Shift', repeat: true });
    expect(useEditorStore.getState().toolOptions.snap).toBe('grid');

    for (const id of ['stair', 'railing'] as const) {
      useEditorStore.getState().setToolOptions({ snap: 'grid' });
      manager.setActiveTool(id);
      manager.handleKeyDown({ key: 'Shift' });
      expect(useEditorStore.getState().toolOptions.snap).toBe('lines');
      manager.handleKeyDown({ key: 'Shift' });
      expect(useEditorStore.getState().toolOptions.snap).toBe('angles');
    }

    useEditorStore.getState().setToolOptions({ snap: 'grid' });
    manager.setActiveTool('pillar');
    manager.handleKeyDown({ key: 'Shift' });
    expect(useEditorStore.getState().toolOptions.snap).toBe('grid');
  });
});

/* =========================================================
   2. 吸附与圆弧几何
   ========================================================= */

describe('吸附与基础几何', () => {
  it('snapPoint 四模式：grid / lines / angles / off', () => {
    useEditorStore.getState().setToolOptions({ snap: 'grid' });
    expect(snapPoint({ x: 0.3, z: 0.7 })).toEqual({ x: 0, z: 1 });
    expect(snapPoint({ x: -2.6, z: 4.2 })).toEqual({ x: -3, z: 4 });

    useEditorStore.getState().setToolOptions({ snap: 'off' });
    expect(snapPoint({ x: 0.3, z: 0.7 })).toEqual({ x: 0.3, z: 0.7 });

    useEditorStore.getState().setToolOptions({ snap: 'lines' });
    useSceneStore.getState().addWallChain(
      [
        { x: 2.6, z: 0.3 },
        { x: 6.1, z: 4.2 },
      ],
      false,
    );
    const snapped = snapPoint({ x: 2.7, z: 3.0 });
    expect(snapped.x).toBeCloseTo(2.6, 5);
    expect(snapped.z).toBeCloseTo(3.0, 5);
    // 远离参考线时保持原位
    expect(snapPoint({ x: 15, z: 15 })).toEqual({ x: 15, z: 15 });

    useEditorStore.getState().setToolOptions({ snap: 'angles' });
    const p = snapPoint({ x: 3, z: 0.4 }, { x: 0, z: 0 });
    const ang = Math.atan2(p.z, p.x);
    expect(Math.abs(Math.hypot(p.x, p.z) - Math.hypot(3, 0.4))).toBeLessThan(1e-6);
    expect(Math.abs(ang - Math.PI / 12)).toBeLessThan(1e-6); // 7.6° 吸到 15°
    expect(snapPoint({ x: 3, z: 0.4 }, null)).toEqual({ x: 3, z: 0.4 });
  });

  it('computeArcPoints：三点定弧取经过中间点的一侧；共线退化为两点', () => {
    const pts = computeArcPoints({ x: -2, z: 0 }, { x: 0, z: 2 }, { x: 2, z: 0 }, ARC_SEGS);
    expect(pts).toHaveLength(ARC_SEGS + 1);
    expect(pts[0].x).toBeCloseTo(-2, 5);
    expect(pts[0].z).toBeCloseTo(0, 5);
    expect(pts[pts.length - 1].x).toBeCloseTo(2, 5);
    expect(pts[pts.length - 1].z).toBeCloseTo(0, 5);
    // 中点应靠近 (0, 2) 一侧（圆弧顶点约在 (0, 2)）
    const mid = pts[ARC_SEGS / 2];
    expect(mid.x).toBeCloseTo(0, 4);
    expect(mid.z).toBeGreaterThan(1.8);

    // 中间点在另一侧 → 弧朝下
    const down = computeArcPoints({ x: -2, z: 0 }, { x: 0, z: -2 }, { x: 2, z: 0 }, ARC_SEGS);
    expect(down[ARC_SEGS / 2].z).toBeLessThan(-1.8);

    // 三点共线 → 直墙两点
    const line = computeArcPoints({ x: 0, z: 0 }, { x: 1, z: 0 }, { x: 2, z: 0 }, ARC_SEGS);
    expect(line).toEqual([
      { x: 0, z: 0 },
      { x: 2, z: 0 },
    ]);
  });
});

/* =========================================================
   3. 建墙工具四模式 + 历史
   ========================================================= */

describe('WallTool：rectangle / polygon / walls / arc', () => {
  it('rectangle：两对角点生成 4 段墙 + 楼板 + 天花板，可撤销 / 重做', () => {
    noSnap();
    useEditorStore.getState().setToolOptions({ wallMode: 'rectangle' });
    manager.setActiveTool('wall');

    clickGround(-3, -2);
    expect(useSceneStore.getState().walls).toHaveLength(0);
    clickGround(3, 2);

    const store = useSceneStore.getState();
    expect(store.walls).toHaveLength(4);
    expect(store.slabs).toHaveLength(1);
    expect(store.slabs[0].ceilExists).toBe(true);
    expect(store.slabs[0].polygonPts).toHaveLength(4);
    expect(store.groups?.walls.children).toHaveLength(4);
    expect(store.groups?.slabs.children).toHaveLength(2); // 地板 + 天花板
    expect(historyState().undoLabel).toBe('建墙（矩形）');

    // 闭环墙内法线指向房间内侧（矩形中心）
    for (const w of store.walls) {
      const mx = (w.a.x + w.b.x) / 2;
      const mz = (w.a.z + w.b.z) / 2;
      const towardCenterX = -mx;
      const towardCenterZ = -mz;
      expect(w.inward.x * towardCenterX + w.inward.y * towardCenterZ).toBeGreaterThan(0);
    }

    expect(undo()).toBe(true);
    expect(useSceneStore.getState().walls).toHaveLength(0);
    expect(useSceneStore.getState().slabs).toHaveLength(0);
    expect(useSceneStore.getState().groups?.walls.children).toHaveLength(0);

    expect(redo()).toBe(true);
    expect(useSceneStore.getState().walls).toHaveLength(4);
    expect(useSceneStore.getState().slabs).toHaveLength(1);
  });

  it('polygon：连续落点，点回起点闭合生成墙 + 楼板', () => {
    noSnap();
    useEditorStore.getState().setToolOptions({ wallMode: 'polygon' });
    manager.setActiveTool('wall');

    clickGround(-2, -2);
    clickGround(2, -2);
    clickGround(2, 1);
    clickGround(-2, 1);
    expect(useSceneStore.getState().walls).toHaveLength(0);
    clickGround(-1.8, -1.9); // 距起点 < 0.8 → 闭合
    const store = useSceneStore.getState();
    expect(store.walls).toHaveLength(4);
    expect(store.slabs).toHaveLength(1);
    expect(historyState().undoLabel).toBe('建墙（多边形）');
  });

  it('walls：两点直墙；端点与已有墙重合时自动串联斜接，撤销后恢复单墙', () => {
    noSnap();
    useEditorStore.getState().setToolOptions({ wallMode: 'walls' });
    manager.setActiveTool('wall');

    clickGround(6, 3);
    clickGround(9, 3); // 第一面墙 (6,3)-(9,3)
    expect(useSceneStore.getState().walls).toHaveLength(1);
    expect(historyState().undoLabel).toBe('建墙');

    clickGround(9, 3); // 从已有墙端点起笔
    clickGround(9, 6); // 第二段 → 串联重建为 2 面墙
    const store = useSceneStore.getState();
    expect(store.walls).toHaveLength(2);
    expect(store.groups?.walls.children).toHaveLength(2);
    // 两个墙段共享角点 (9,3)
    const ends = store.walls.flatMap((w) => [w.a, w.b]);
    expect(ends.filter((p) => Math.abs(p.x - 9) < 1e-6 && Math.abs(p.z - 3) < 1e-6)).toHaveLength(
      2,
    );
    expect(useHistoryStore.getState().undoLabel).toBe('建墙');

    expect(undo()).toBe(true);
    expect(useSceneStore.getState().walls).toHaveLength(1);
    expect(redo()).toBe(true);
    expect(useSceneStore.getState().walls).toHaveLength(2);

    // 太短的墙被拒绝
    clickGround(20, 0);
    clickGround(20.05, 0);
    expect(useSceneStore.getState().walls).toHaveLength(2);
  });

  it('arc：三次点击生成 12 段圆弧墙（不生成楼板）', () => {
    noSnap();
    useEditorStore.getState().setToolOptions({ wallMode: 'arc' });
    manager.setActiveTool('wall');

    clickGround(-2, -6); // 起点 A
    clickGround(2, -6); // 终点 C（定弦）
    expect(useSceneStore.getState().walls).toHaveLength(0);
    clickGround(0, -4); // 弦上侧一点 P（定弧）
    const store = useSceneStore.getState();
    expect(store.walls).toHaveLength(ARC_SEGS);
    expect(store.slabs).toHaveLength(0);
    expect(historyState().undoLabel).toBe('建墙（圆弧）');
  });
});

/* =========================================================
   3b. 建墙悬停预览（覆盖层）+ 全局网格点阵
   ========================================================= */

describe('建墙悬停预览与网格点阵', () => {
  it('pointermove 刷新网格点阵；矩形落首点后显示预览折线 / 落点球 / 长度标签；离开画布与切工具清理', () => {
    noSnap();
    overlay = new PreviewOverlay(scene, null);
    useEditorStore.getState().setToolOptions({ wallMode: 'rectangle' });
    manager.setActiveTool('wall');

    // 悬停：网格点阵以落点为中心生成（3m 内 1m 间距的格点），预览落点球跟随吸附点
    send('pointermove', 0, 0, 0);
    expect(overlay.gridDots.visible).toBe(true);
    expect(overlay.gridDots.geometry.drawRange.count).toBeGreaterThan(0);
    expect(overlay.previewDot.visible).toBe(true);
    expect(overlay.previewLine.visible).toBe(false);
    expect(overlay.getMeasureText()).toBeNull();

    // 落矩形第一个角点后移动：出现橙色预览折线 + 长度标签（对角框 4m × 4m 的边）
    clickGround(-2, -2);
    send('pointermove', 2, 0, 2);
    expect(overlay.previewLine.visible).toBe(true);
    expect(overlay.previewLine.geometry.attributes.position.count).toBe(5);
    expect(overlay.previewDot.visible).toBe(true);
    expect(overlay.getMeasureText()).toBe('4.00 m');

    // 第二个角点成墙：预览清空、墙与楼板生成
    clickGround(2, 2);
    expect(overlay.previewLine.visible).toBe(false);
    expect(overlay.previewDot.visible).toBe(false);
    expect(overlay.getMeasureText()).toBeNull();
    expect(useSceneStore.getState().walls).toHaveLength(4);
    expect(useSceneStore.getState().slabs).toHaveLength(1);

    // 光标离开画布：点阵与预览全部收起
    send('pointermove', 0, 0, 0);
    expect(overlay.gridDots.visible).toBe(true);
    send('pointerleave', 0, 0, 0);
    expect(overlay.gridDots.visible).toBe(false);
    expect(overlay.previewDot.visible).toBe(false);

    // 切到不显示点阵的工具（开窗）：即便 pointermove 也不显示网格点阵
    manager.setActiveTool('window');
    send('pointermove', 0, 0, 0);
    expect(overlay.gridDots.visible).toBe(false);
  });

  it('圆弧模式：两点定弦后显示弦虚线与「弦 X m」标签，悬停第三点预览定弧折线', () => {
    noSnap();
    overlay = new PreviewOverlay(scene, null);
    useEditorStore.getState().setToolOptions({ wallMode: 'arc' });
    manager.reapplyActiveTool();
    manager.setActiveTool('wall');

    clickGround(-2, -6);
    // 只落起点 A：弦还未确定，悬停 B 时量 A→B（不带「弦」前缀）
    send('pointermove', 2, 0, -6);
    expect(overlay.getMeasureText()).toBe('4.00 m');
    expect(overlay.chordLine.visible).toBe(false);

    clickGround(2, -6);
    // A→C 定弦后：显示弦虚线，标签为「弦 4.00 m」
    expect(overlay.chordLine.visible).toBe(true);
    expect(overlay.getMeasureText()).toBe('弦 4.00 m');

    // 悬停弦任一侧一点 P：预览折线为采样后的圆弧（13 个点）
    send('pointermove', 0, 0, -4);
    expect(overlay.previewLine.geometry.attributes.position.count).toBe(ARC_SEGS + 1);

    // 第三次点击成弧：弧墙生成、预览清理
    clickGround(0, -4);
    expect(useSceneStore.getState().walls).toHaveLength(ARC_SEGS);
    expect(overlay.previewLine.visible).toBe(false);
    expect(overlay.chordLine.visible).toBe(false);
    expect(overlay.getMeasureText()).toBeNull();
  });

  it('门窗幽灵框 / 支柱柱身 / 屋顶房间范围预览（原版悬停反馈）', () => {
    noSnap();
    overlay = new PreviewOverlay(scene, null);
    buildRoom(-4, 0, 4, 2);

    // 窗：悬停墙面显示橙色半透明框，宽度贴近当前窗宽
    manager.setActiveTool('window');
    send('pointermove', 0, 1.2, 0);
    let ghost = scene.getObjectByName('opening-preview') as THREE.Mesh | null;
    expect(ghost).not.toBeNull();
    expect(ghost?.visible).toBe(true);
    expect(ghost?.scale.x).toBeCloseTo(1.5, 5);
    // 离开画布 / 切工具即隐藏或移除
    send('pointerleave', 0, 0, 0);
    expect(ghost?.visible).toBe(false);

    // 门：切工具后旧幽灵移除，新幽灵按门宽缩放
    manager.setActiveTool('door');
    send('pointermove', 0, 1.2, 0);
    ghost = scene.getObjectByName('opening-preview') as THREE.Mesh | null;
    expect(ghost?.visible).toBe(true);
    expect(ghost?.scale.x).toBeCloseTo(0.9, 5);

    // 支柱：悬停地面显示从地面到天花板下 3cm 的柱身预览
    manager.setActiveTool('pillar');
    send('pointermove', 10, 0, 10);
    const pillar = scene.getObjectByName('pillar-preview') as THREE.Mesh | null;
    expect(pillar).not.toBeNull();
    expect(pillar?.visible).toBe(true);
    expect(pillar?.scale.y ?? 0).toBeGreaterThan(1);
    expect(pillar?.scale.x).toBeCloseTo(0.2, 5);

    // 屋顶：悬停房间内用橙色轮廓框住房间并标「宽 × 深 m」
    manager.setActiveTool('roof');
    send('pointermove', 0, 0, 1);
    expect(overlay.previewLine.visible).toBe(true);
    expect(overlay.previewLine.geometry.attributes.position.count).toBe(5);
    expect(overlay.getMeasureText()).toMatch(/× .* m$/);
  });

  it('楼梯 / 栏杆工具也有悬停引导线预览（起点 → 悬停点 + 长度标签）', () => {
    noSnap();
    overlay = new PreviewOverlay(scene, null);

    manager.setActiveTool('stair');
    send('pointermove', 0, 0, 0);
    expect(overlay.previewDot.visible).toBe(true);
    expect(overlay.previewLine.visible).toBe(false);
    clickGround(0, 0);
    send('pointermove', 0, 0, 3);
    expect(overlay.previewLine.visible).toBe(true);
    expect(overlay.getMeasureText()).toBe('3.00 m');

    manager.setActiveTool('railing');
    clickGround(0, 0);
    send('pointermove', 2, 0, 0);
    expect(overlay.previewLine.visible).toBe(true);
    expect(overlay.getMeasureText()).toBe('2.00 m');
  });
});

/* =========================================================
   4. WindowTool / DoorTool：点墙开洞（CSG）
   ========================================================= */

describe('WindowTool / DoorTool：点墙开洞（CSG）与历史', () => {
  it('点击墙面放置窗户：CSG 切出洞口、生成窗对象、选中、仅一步撤销；重复位置拒绝', () => {
    noSnap();
    const wall = useSceneStore.getState().addWallChain(
      [
        { x: -4, z: 0 },
        { x: 4, z: 0 },
      ],
      false,
    )[0];
    resetHistory();
    const plainGeo = wall.mesh!.geometry;
    const plainGroups = plainGeo.groups.length;

    manager.setActiveTool('window');
    expect(useEditorStore.getState().cursor).toBe('crosshair');
    clickAt(0, 1.2, 0);

    const store = useSceneStore.getState();
    const wallNow = store.walls.find((w) => w.id === wall.id)!;
    expect(wallNow.windows).toHaveLength(1);
    const win = wallNow.windows[0];
    expect(win.u).toBeCloseTo(4, 1); // u 从墙起点 wall.a 量起（墙跨 x=-4..4）
    expect(win.width).toBeCloseTo(1.5, 5);
    expect(win.height).toBeCloseTo(1.5, 5);
    expect(win.sill).toBeCloseTo(0.9, 5);
    expect(win.type).toBe('casement');
    expect(win.style).toBe('single');
    expect(win.object).not.toBeNull();
    expect(store.groups?.windows.children).toContain(win.object);
    expect(store.walls).toHaveLength(1);

    // CSG 切洞后几何被替换（不再是原始挤出体），仍保持内外两材质组与 UV
    const cutGeo = wallNow.mesh!.geometry;
    expect(cutGeo).not.toBe(plainGeo);
    expect(cutGeo.attributes.uv).toBeTruthy();
    expect(cutGeo.groups.length).toBeGreaterThan(0);
    expect(cutGeo.groups.length).toBeLessThanOrEqual(plainGroups + 1);
    expect(cutGeo.attributes.position.count).toBeGreaterThan(8);

    // 选中新窗 + 历史
    expect(useEditorStore.getState().selection).toEqual({ kind: 'window', id: win.id });
    expect(historyState().undoLabel).toBe('放窗户');

    // 同位置再点：与已有洞口重叠 → 拒绝
    clickAt(0.3, 1.2, 0);
    expect(wallNow.windows).toHaveLength(1);

    // 撤销：洞口与窗对象一起消失，墙体几何恢复
    expect(undo()).toBe(true);
    const afterUndo = useSceneStore.getState().walls[0];
    expect(afterUndo.windows).toHaveLength(0);
    expect(useSceneStore.getState().groups?.windows.children).toHaveLength(0);

    // 重做：恢复洞口与窗对象
    expect(redo()).toBe(true);
    const afterRedo = useSceneStore.getState().walls[0];
    expect(afterRedo.windows).toHaveLength(1);
    expect(afterRedo.windows[0].object).not.toBeNull();
  });

  it('点击墙面放置门：默认 0.9×2.1 / hinged / panel；可撤销；同墙可再放窗', () => {
    noSnap();
    const wall = useSceneStore.getState().addWallChain(
      [
        { x: -4, z: 4 },
        { x: 4, z: 4 },
      ],
      false,
    )[0];
    resetHistory();

    manager.setActiveTool('door');
    clickAt(2.4, 1.0, 4);
    let store = useSceneStore.getState();
    const wallNow = store.walls.find((w) => w.id === wall.id)!;
    expect(wallNow.doors).toHaveLength(1);
    const door = wallNow.doors[0];
    expect(door.u).toBeCloseTo(6.4, 1); // 墙起点 x=-4，点 x=2.4 → u=6.4
    expect(door.width).toBeCloseTo(0.9, 5);
    expect(door.height).toBeCloseTo(2.1, 5);
    expect(door.type).toBe('hinged');
    expect(door.style).toBe('panel');
    expect(door.object).not.toBeNull();
    expect(store.groups?.doors.children).toContain(door.object);
    expect(useEditorStore.getState().selection).toEqual({ kind: 'door', id: door.id });
    expect(historyState().undoLabel).toBe('放门');

    // 同一面墙远端再放窗户
    manager.setActiveTool('window');
    clickAt(-2.4, 1.2, 4);
    store = useSceneStore.getState();
    expect(store.walls[0].doors).toHaveLength(1);
    expect(store.walls[0].windows).toHaveLength(1);
    expect(historyState().undoLabel).toBe('放窗户');

    expect(undo()).toBe(true);
    expect(useSceneStore.getState().walls[0].windows).toHaveLength(0);
    expect(useSceneStore.getState().walls[0].doors).toHaveLength(1);
    expect(undo()).toBe(true);
    expect(useSceneStore.getState().walls[0].doors).toHaveLength(0);
  });

  it('点击空地或旧墙（非当前层）不会放置门窗', () => {
    manager.setActiveTool('window');
    clickGround(0, 0);
    expect(useSceneStore.getState().walls).toHaveLength(0);
    expect(historyState().canUndo).toBe(false);
  });
});

/* =========================================================
   5. StairTool / RailingTool / PillarTool
   ========================================================= */

describe('StairTool / RailingTool / PillarTool', () => {
  it('楼梯：两次点击放置直跑楼梯并落历史；L 型样式生效', () => {
    noSnap();
    manager.setActiveTool('stair');
    clickGround(0, 4);
    clickGround(0, 7);
    let store = useSceneStore.getState();
    expect(store.stairs).toHaveLength(1);
    expect(store.stairs[0].style).toBe('straight');
    expect(store.stairs[0].from).toEqual({ x: 0, z: 4 });
    expect(store.stairs[0].to).toEqual({ x: 0, z: 7 });
    expect(store.stairs[0].object?.children.length).toBeGreaterThan(0);
    expect(store.groups?.stairs.children).toContain(store.stairs[0].object);
    expect(useEditorStore.getState().selection).toEqual({ kind: 'stair', id: store.stairs[0].id });
    expect(historyState().undoLabel).toBe('放楼梯');

    // L 型
    useEditorStore.getState().setToolOptions({
      stair: { style: 'L', width: 1.0, steps: 13, railing: true },
    });
    clickGround(-4, 4);
    clickGround(-6, 7);
    store = useSceneStore.getState();
    expect(store.stairs).toHaveLength(2);
    expect(store.stairs[1].style).toBe('L');
    expect(store.stairs[1].object?.children.length).toBeGreaterThan(0);
    expect(historyState().undoLabel).toBe('放楼梯');

    // 太短的楼梯被拒绝（起点仍保留，下一次点击会从该起点继续配对）
    clickGround(6, 4);
    clickGround(6.2, 4);
    expect(useSceneStore.getState().stairs).toHaveLength(2);

    expect(undo()).toBe(true);
    expect(useSceneStore.getState().stairs).toHaveLength(1);
  });

  it('栏杆：连续点击 + 右键收尾生成多段（共角柱），一次撤销全部撤回', () => {
    noSnap();
    manager.setActiveTool('railing');
    clickGround(0, 5);
    clickGround(3, 5);
    clickGround(3, 8);
    expect(useSceneStore.getState().railings).toHaveLength(0); // 尚未收尾
    send('contextmenu', 3, 0, 8);

    let store = useSceneStore.getState();
    expect(store.railings).toHaveLength(2);
    expect(store.railings[0].from.x).toBeCloseTo(0, 5);
    expect(store.railings[0].from.z).toBeCloseTo(5, 5);
    expect(store.railings[0].to.x).toBeCloseTo(3, 5);
    expect(store.railings[0].to.z).toBeCloseTo(5, 5);
    expect(store.railings[0].skipFirstPost).toBe(false);
    expect(store.railings[0].baseY).toBeCloseTo(0, 5); // 1 层平地取地形中点高
    expect(store.railings[1].from.x).toBeCloseTo(3, 5);
    expect(store.railings[1].from.z).toBeCloseTo(5, 5);
    expect(store.railings[1].to.x).toBeCloseTo(3, 5);
    expect(store.railings[1].to.z).toBeCloseTo(8, 5);
    expect(store.railings[1].skipFirstPost).toBe(true);
    expect(store.groups?.railings.children).toHaveLength(2);
    expect(useEditorStore.getState().selection).toEqual({
      kind: 'railing',
      id: store.railings[1].id,
    });
    expect(historyState().undoLabel).toBe('放栏杆');

    expect(undo()).toBe(true);
    expect(useSceneStore.getState().railings).toHaveLength(0);
    expect(redo()).toBe(true);
    expect(useSceneStore.getState().railings).toHaveLength(2);

    // 点回起点闭合：≥3 点，闭合段跳过末柱
    clickGround(-4, -5);
    clickGround(-1, -5);
    clickGround(-1, -2);
    clickGround(-3.8, -5); // 靠近起点 → 闭合
    store = useSceneStore.getState();
    expect(store.railings).toHaveLength(5); // 2 + 3 段（闭合三角）
    expect(store.railings[4].skipLastPost).toBe(true);
    expect(historyState().undoLabel).toBe('放栏杆（闭合）');
  });

  it('栏杆：3D 幽灵预览跟随落点，ESC 保留已画段，右键拖动不结束折线', () => {
    noSnap();
    overlay = new PreviewOverlay(scene, null);
    manager.setActiveTool('railing');
    useUiStore.setState({ toast: null });

    // 第一点：提示继续点击，已确定段幽灵为空；移动时活动段出现 3D 幽灵
    clickGround(0, 5);
    expect(useUiStore.getState().toast?.message).toContain('继续点击下一点');
    const root = scene.getObjectByName('railing-ghost');
    expect(root?.visible).toBe(true);
    expect(scene.getObjectByName('railing-ghost-fixed')?.children).toHaveLength(0);
    send('pointermove', 3, 0, 5);
    const active = scene.getObjectByName('railing-ghost-active');
    expect(active?.children).toHaveLength(1);
    // 栏杆工具隐藏网格点阵（与原版一致）
    expect(overlay.gridDots.visible).toBe(false);

    // 第二点：第一段进入已确定幽灵，活动段清空
    clickGround(3, 5);
    expect(scene.getObjectByName('railing-ghost-fixed')?.children).toHaveLength(1);
    expect(scene.getObjectByName('railing-ghost-active')?.children).toHaveLength(0);
    clickGround(3, 8);
    expect(scene.getObjectByName('railing-ghost-fixed')?.children).toHaveLength(2);

    // ESC：结束折线并保留已画段（仍停留在栏杆工具），幽灵清理、提示生成
    manager.handleKeyDown({ key: 'Escape' });
    expect(useSceneStore.getState().railings).toHaveLength(2);
    expect(manager.getActiveId()).toBe('railing');
    expect(scene.getObjectByName('railing-ghost')).toBeUndefined();
    expect(useUiStore.getState().toast?.message).toBe('已生成栏杆');

    // 右键拖动（位移 ≥ 5px）是旋转视角：不结束折线
    clickGround(-4, 5);
    clickGround(-1, 5);
    const a = clientAt(0, 0, 0);
    const b = clientAt(2, 0, 2);
    manager.handleCanvasPointer('pointerdown', pointerEvent(a.clientX, a.clientY, { button: 2 }));
    manager.handleCanvasPointer('contextmenu', pointerEvent(b.clientX, b.clientY, { button: 2 }));
    expect(useSceneStore.getState().railings).toHaveLength(2);

    // 原地右键单击：收尾生成新的一段
    manager.handleCanvasPointer('pointerdown', pointerEvent(b.clientX, b.clientY, { button: 2 }));
    manager.handleCanvasPointer('contextmenu', pointerEvent(b.clientX, b.clientY, { button: 2 }));
    expect(useSceneStore.getState().railings).toHaveLength(3);
    expect(useUiStore.getState().toast?.message).toBe('已生成栏杆');
  });

  it('支柱：点击放置（当前层高），原地重复点击选中已有支柱而非叠加', () => {
    noSnap();
    manager.setActiveTool('pillar');
    clickGround(2, 2);
    const store = useSceneStore.getState();
    expect(store.pillars).toHaveLength(1);
    const p = store.pillars[0];
    expect(p.x).toBeCloseTo(2, 5);
    expect(p.z).toBeCloseTo(2, 5);
    expect(p.level).toBe(1);
    expect(p.type).toBe('square');
    expect(p.size).toBeCloseTo(0.2, 5);
    expect(p.object).not.toBeNull();
    expect(store.groups?.pillars.children).toContain(p.object);
    expect(useEditorStore.getState().selection).toEqual({ kind: 'pillar', id: p.id });
    expect(historyState().undoLabel).toBe('放支柱');

    clickGround(2.05, 2.05);
    expect(useSceneStore.getState().pillars).toHaveLength(1);
    expect(useEditorStore.getState().selection?.id).toBe(p.id);
    expect(useHistoryStore.getState().undoLabel).toBe('放支柱'); // 未产生新历史
  });

  it('建墙 / 楼梯悬停时出现 3D 半透明幽灵预览，完成 / 离开后清除', () => {
    noSnap();
    overlay = new PreviewOverlay(scene, null);
    // 建墙（矩形）：第一点后移动 → 4 段墙幽灵，高度等于层高
    manager.setActiveTool('wall');
    useEditorStore.getState().setToolOptions({ wallMode: 'rectangle' });
    clickGround(-3, 3);
    send('pointermove', 3, 0, -1);
    const wallGhost = scene.getObjectByName('wall-ghost');
    expect(wallGhost).toBeTruthy();
    let wallMeshes = 0;
    let wallMaxH = 0;
    wallGhost?.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      wallMeshes += 1;
      o.geometry.computeBoundingBox();
      const bb = o.geometry.boundingBox;
      if (bb) wallMaxH = Math.max(wallMaxH, bb.max.y - bb.min.y);
    });
    expect(wallMeshes).toBeGreaterThanOrEqual(4);
    // 1 层墙脚 -0.25 填坑 + 层高 = 完整墙高
    expect(wallMaxH).toBeCloseTo(WALL_H_DEFAULT + 0.25, 5);
    // 幽灵半透明、不写深度
    const wallFirst = wallGhost?.children[0] as THREE.Mesh | undefined;
    const wallMats = Array.isArray(wallFirst?.material)
      ? wallFirst.material
      : [wallFirst?.material];
    for (const mat of wallMats) {
      expect(mat?.transparent).toBe(true);
      expect(mat?.opacity).toBeLessThan(1);
    }

    // 第二个角点成墙：幽灵清除
    clickGround(3, -1);
    expect(scene.getObjectByName('wall-ghost')).toBeUndefined();

    // 楼梯：落起点后移动 → 3D 楼梯幽灵；离开画布 / 放好都清除
    manager.setActiveTool('stair');
    clickGround(0, 8);
    send('pointermove', 0, 0, 11);
    const stairGhost = scene.getObjectByName('stair-ghost');
    expect(stairGhost).toBeTruthy();
    expect(stairGhost?.visible).toBe(true);
    let stairMeshes = 0;
    stairGhost?.traverse((o) => {
      if (o instanceof THREE.Mesh) stairMeshes += 1;
    });
    expect(stairMeshes).toBeGreaterThan(0);
    send('pointerleave', 0, 0, 0);
    expect(scene.getObjectByName('stair-ghost')).toBeUndefined();
    send('pointermove', 0, 0, 11);
    expect(scene.getObjectByName('stair-ghost')).toBeTruthy();
    clickGround(0, 11);
    expect(scene.getObjectByName('stair-ghost')).toBeUndefined();
    expect(useSceneStore.getState().stairs).toHaveLength(1);
  });

  it('屋顶 / 屋架悬停时按房间生成 3D 幽灵预览，离开画布清除', () => {
    noSnap();
    overlay = new PreviewOverlay(scene, null);
    buildRoom(-4, 0, 4, 2);

    manager.setActiveTool('roof');
    send('pointermove', 0, 0, 1);
    const roofGhost = scene.getObjectByName('roof-ghost');
    expect(roofGhost).toBeTruthy();
    expect(roofGhost?.children.length).toBeGreaterThan(0);
    send('pointerleave', 0, 0, 0);
    expect(scene.getObjectByName('roof-ghost')).toBeUndefined();

    manager.setActiveTool('truss');
    send('pointermove', 0, 0, 1);
    const trussGhost = scene.getObjectByName('truss-ghost');
    expect(trussGhost).toBeTruthy();
    let trussMeshes = 0;
    trussGhost?.traverse((o) => {
      if (o instanceof THREE.Mesh) trussMeshes += 1;
    });
    expect(trussMeshes).toBeGreaterThan(0);
    clickAt(0, 0, 1);
    expect(scene.getObjectByName('truss-ghost')).toBeUndefined();
    expect(useSceneStore.getState().trusses).toHaveLength(1);
  });
});

/* =========================================================
   6. RoofTool / TrussTool
   ========================================================= */

describe('RoofTool / TrussTool', () => {
  it('房间内单击按房间包围盒生成屋顶；重复点击选中已有；历史可撤销', () => {
    buildRoom(-3, -2, 3, 2); // 6 × 4 房间
    manager.setActiveTool('roof');
    clickGround(0, 0);

    const store = useSceneStore.getState();
    expect(store.roofs).toHaveLength(1);
    const roof = store.roofs[0];
    expect(roof.cx).toBeCloseTo(0, 5);
    expect(roof.cz).toBeCloseTo(0, 5);
    expect(roof.w).toBeCloseTo(6.1, 5); // 6 + WALL_T
    expect(roof.d).toBeCloseTo(4.1, 5);
    expect(roof.eaveY).toBeCloseTo(levelBaseY(1, WALL_H_DEFAULT) + WALL_H_DEFAULT, 5);
    expect(roof.object).not.toBeNull();
    expect(store.groups?.roofs.children).toContain(roof.object);
    expect(useEditorStore.getState().selection).toEqual({ kind: 'roof', id: roof.id });
    expect(historyState().undoLabel).toBe('放屋顶');

    // 同房间再点：不叠加，仅选中
    clickGround(1, 0.5);
    expect(useSceneStore.getState().roofs).toHaveLength(1);
    expect(useEditorStore.getState().selection?.id).toBe(roof.id);
    expect(useHistoryStore.getState().undoLabel).toBe('放屋顶');

    expect(undo()).toBe(true);
    expect(useSceneStore.getState().roofs).toHaveLength(0);
    expect(redo()).toBe(true);
    expect(useSceneStore.getState().roofs).toHaveLength(1);
  });

  it('空地两点框选范围生成屋顶；范围太小被拒绝', () => {
    noSnap();
    manager.setActiveTool('roof');
    clickGround(10, 10);
    clickGround(10.3, 10.2); // 太小
    expect(useSceneStore.getState().roofs).toHaveLength(0);
    // 太小时已重置起点，重新两次点击
    clickGround(10, 10);
    clickGround(14, 14);
    const store = useSceneStore.getState();
    expect(store.roofs).toHaveLength(1);
    expect(store.roofs[0].cx).toBeCloseTo(12, 5);
    expect(store.roofs[0].cz).toBeCloseTo(12, 5);
    expect(store.roofs[0].w).toBeCloseTo(4, 5);
    expect(store.roofs[0].d).toBeCloseTo(4, 5);
  });

  it('屋架：与同房间屋顶自动对齐几何参数；自定义范围生效', () => {
    buildRoom(-3, -2, 3, 2);
    // 先把屋顶参数改成四坡 40°（放在 toolOptions 里）
    useEditorStore.getState().setToolOptions({
      roof: {
        ...useEditorStore.getState().toolOptions.roof,
        type: 'hip',
        pitch: 40,
        overhang: 0.8,
      },
    });
    manager.setActiveTool('roof');
    clickGround(0, 0);
    const roof = useSceneStore.getState().roofs[0];

    useEditorStore.getState().setToolOptions({
      truss: { ...useEditorStore.getState().toolOptions.truss, type: 'gable', pitch: 20 },
    });
    manager.setActiveTool('truss');
    clickGround(0, 0);
    const store = useSceneStore.getState();
    expect(store.trusses).toHaveLength(1);
    const truss: TrussRec = store.trusses[0];
    expect(truss.type).toBe('hip'); // 与屋顶对齐
    expect(truss.pitch).toBeCloseTo(40, 5);
    expect(truss.overhang).toBeCloseTo(0.8, 5);
    expect(truss.eaveY).toBeCloseTo(roof.eaveY, 5);
    expect(truss.object).not.toBeNull();
    expect(useEditorStore.getState().selection).toEqual({ kind: 'truss', id: truss.id });
    expect(historyState().undoLabel).toBe('放屋架');

    // 反向：已有屋顶后，屋顶工具同房间遇到屋架会拷贝屋架几何（此处已有屋顶 → 选中不重建）
    noSnap();
    manager.setActiveTool('truss');
    clickGround(20, 20);
    clickGround(23, 24);
    const store2 = useSceneStore.getState();
    expect(store2.trusses).toHaveLength(2);
    const t2: TrussRec = store2.trusses[1];
    expect(t2.cx).toBeCloseTo(21.5, 5);
    expect(t2.cz).toBeCloseTo(22, 5);
    expect(t2.w).toBeCloseTo(3, 5);
    expect(t2.d).toBeCloseTo(4, 5);
    expect(t2.type).toBe('gable');

    // 该范围再放屋顶：应拷贝屋架的 gable / 20°
    manager.setActiveTool('roof');
    clickGround(21.5, 22.1); // 空地范围里用两点框选 → 但点击位置在空地上（不在楼板内）
    clickGround(24.5, 26); // 新范围
    const roofs: RoofRec[] = useSceneStore.getState().roofs;
    expect(roofs).toHaveLength(2);
  });
});

/* =========================================================
   7. TerrainTool / GroundPaintTool
   ========================================================= */

describe('TerrainTool / GroundPaintTool', () => {
  it('地形：拖动抬高地势，一笔一步历史，撤销恢复原高度', () => {
    manager.setActiveTool('terrain');
    expect(orbitEnabled).toBe(false);
    expect(useEditorStore.getState().cursor).toBe('crosshair');
    const terrain = useSceneStore.getState().terrainMesh!;
    const beforeY = readTerrainHeights(terrain.geometry)[0];

    dragGround([0, 0], [0.8, 0.2]);

    const heights = readTerrainHeights(terrain.geometry);
    expect(heights.length).toBe(129 * 129);
    expect(heightAt(0, 0, heights)).toBeGreaterThan(0.05);
    expect(historyState().undoLabel).toBe('雕刻地形');

    // 低处顶点被抬高，远处不变
    expect(heightAt(30, 30, heights)).toBeCloseTo(0, 5);

    expect(undo()).toBe(true);
    const restored = readTerrainHeights(useSceneStore.getState().terrainMesh!.geometry);
    expect(heightAt(0, 0, restored)).toBeCloseTo(0, 4);
    expect(restored[0]).toBeCloseTo(beforeY, 5);

    // 下压模式：新地形上拖一笔得到负高度
    useEditorStore
      .getState()
      .setToolOptions({ terrainMode: 'lower', terrainRadius: 3, terrainStrength: 0.3 });
    dragGround([6, 0], [6.4, 0]);
    const lowered = readTerrainHeights(useSceneStore.getState().terrainMesh!.geometry);
    expect(heightAt(6, 0, lowered)).toBeLessThan(-0.02);

    // 非 1 层不可雕刻
    useEditorStore.getState().setLevel(2);
    const snapshot2 = readTerrainHeights(useSceneStore.getState().terrainMesh!.geometry);
    dragGround([-8, 0], [-7.6, 0]);
    const after2 = readTerrainHeights(useSceneStore.getState().terrainMesh!.geometry);
    expect(after2[0]).toBe(snapshot2[0]);
  });

  it('地面绘制：铺路（R 通道）/ 挖河（B 通道）/ Alt 临时擦除，连续笔画自动补点', () => {
    restoreDocument = installFakeMaskCanvas();
    manager.setActiveTool('path_paint');
    expect(orbitEnabled).toBe(false);
    const store = useSceneStore.getState();
    const idx = (x: number, z: number): number => {
      const [mx, my] = worldToMaskPixel(x, z, MASK_SIZE);
      return (Math.floor(my) * MASK_SIZE + Math.floor(mx)) * 4;
    };

    // 铺路：从 (0,0) 拖到 (8,0)
    useEditorStore.getState().setToolOptions({ groundMode: 'path' });
    dragGround([0, 0], [8, 0]);
    expect(store.maskData[idx(0, 0)]).toBeGreaterThan(100);
    expect(store.maskData[idx(4, 0)]).toBeGreaterThan(50); // 补点覆盖中间
    expect(store.maskData[idx(8, 0)]).toBeGreaterThan(100);
    expect(store.maskData[idx(4, 0) + 2]).toBeLessThan(10); // 不写 B 通道
    expect(useSceneStore.getState().maskRev).toBeGreaterThan(0);
    expect(historyState().undoLabel).toBe('地面绘制');

    // 挖河：铺在另一处
    useEditorStore.getState().setToolOptions({ groundMode: 'river' });
    dragGround([0, 6], [6, 6]);
    expect(store.maskData[idx(2, 6) + 2]).toBeGreaterThan(50); // B 通道
    expect(store.maskData[idx(2, 6)]).toBeLessThan(10);

    // 擦除：按住 Alt 在铺好的路面拖一笔
    const beforeR = store.maskData[idx(2, 0)];
    send('pointerdown', 0, 0, 2, { altKey: true });
    send('pointermove', 4, 0, 2, { altKey: true });
    send('pointerup', 8, 0, 2, { altKey: false });
    expect(store.maskData[idx(2, 0)]).toBeLessThan(beforeR * 0.5);
  });
});

/* =========================================================
   8. PaintTool：预设 / 自定义贴图 / 取色器
   ========================================================= */

describe('PaintTool：材质涂刷与取色', () => {
  it('parsePaintSpec：预设 / 纯色 / 自定义 / 非法', () => {
    expect(parsePaintSpec('brick')).toMatchObject({
      spec: 'brick',
      kind: 'preset',
      color: 0xa65e4a,
    });
    expect(parsePaintSpec('color:#336699')).toMatchObject({
      spec: 'color:#336699',
      kind: 'color',
      color: 0x336699,
    });
    expect(parsePaintSpec('color:#zzz')).toBeNull();
    expect(parsePaintSpec('custom:t1', [{ id: 't1', name: 't', data: 'x' }])).toMatchObject({
      spec: 'custom:t1',
      kind: 'custom',
    });
    expect(parsePaintSpec('custom:missing', [])).toBeNull();
    expect(parsePaintSpec('plaster')).toMatchObject({ color: 0xdedbd3 });
    expect(parsePaintSpec('no-such-preset')).toBeNull();
  });

  it('涂刷墙面：预设改变颜色与 materialId，一步历史可撤销；取色器恢复笔刷', () => {
    buildRoom(-3, -2, 3, 2);
    const store = useSceneStore.getState();
    const frontWall = store.walls.find((w) => w.a.z === 2 && w.b.z === 2)!; // 朝相机的墙 (z=+2)
    expect(frontWall).toBeTruthy();

    manager.setActiveTool('paint');
    const tool = manager.getActiveTool() as unknown as {
      setSpec: (spec: string) => boolean;
      setColor: (v: number | string) => boolean;
      setPickMode: (enabled: boolean) => void;
      registerCustomTexture: (id: string, name: string, data: string) => boolean;
    };

    clickAt(0, 1.2, 2);
    expect(frontWall.materialId).toBe('brick');
    expect(frontWall.color).toBe(0xa65e4a);
    const mats = frontWall.mesh!.material as THREE.MeshStandardMaterial[];
    expect(mats[0].color.getHex()).toBe(0xa65e4a);
    expect(historyState().undoLabel).toBe('材质涂刷');

    expect(undo()).toBe(true);
    expect(useSceneStore.getState().walls.find((w) => w.id === frontWall.id)!.materialId).toBe(
      'plaster',
    );
    expect(redo()).toBe(true);
    expect(useSceneStore.getState().walls.find((w) => w.id === frontWall.id)!.materialId).toBe(
      'brick',
    );

    // 取色器：设置颜色 → 涂刷
    expect(tool.setColor('#336699')).toBe(true);
    expect(useEditorStore.getState().toolOptions.paintSpec).toBe('color:#336699');
    clickAt(1.2, 1.2, 2);
    const painted = useSceneStore.getState().walls.find((w) => w.id === frontWall.id)!;
    expect(painted.materialId).toBe('color:#336699');
    expect(painted.color).toBe(0x336699);

    // 自定义贴图：登记后自动切为笔刷
    expect(tool.registerCustomTexture('tex1', '木纹', 'data:image/png;base64,AAAA')).toBe(true);
    expect(useSceneStore.getState().meta.customTextures.map((t) => t.id)).toContain('tex1');
    expect(useEditorStore.getState().toolOptions.paintSpec).toBe('custom:tex1');
    clickAt(-1.2, 1.2, 2);
    const custom = useSceneStore.getState().walls.find((w) => w.id === frontWall.id)!;
    expect(custom.materialId).toBe('custom:tex1');

    // 非法 spec 被拒绝，笔刷保持不变
    expect(tool.setSpec('bogus')).toBe(false);
    expect(useEditorStore.getState().toolOptions.paintSpec).toBe('custom:tex1');

    // 取色模式：点击已有『红砖』的墙? 当前只有这一面墙被涂；把笔刷换成预设后开启取色，点击墙面采到 custom:tex1
    tool.setSpec('plaster');
    tool.setPickMode(true);
    expect(useEditorStore.getState().toolOptions.paintPickMode).toBe(true);
    clickAt(2.4, 1.2, 2);
    expect(useEditorStore.getState().toolOptions.paintPickMode).toBe(false);
    expect(useEditorStore.getState().toolOptions.paintSpec).toBe('custom:tex1');
  });
});

/* =========================================================
   9. ItemTool / NatureTool / MeasureTool / SelectTool
   ========================================================= */

describe('ItemTool / NatureTool / MeasureTool / SelectTool', () => {
  it('家具：点击放置并记录朝向；R 旋转 15°（Shift+R 反向），后续摆放沿用新角度', () => {
    noSnap();
    manager.setActiveTool('item');
    clickGround(2, 2);
    let store = useSceneStore.getState();
    expect(store.items).toHaveLength(1);
    expect(store.items[0].x).toBeCloseTo(2, 5);
    expect(store.items[0].ry).toBe(0);
    expect(store.items[0].object).not.toBeNull();
    expect(useEditorStore.getState().selection).toEqual({ kind: 'item', id: store.items[0].id });
    expect(historyState().undoLabel).toBe('放家具');

    manager.handleKeyDown({ key: 'r', code: 'KeyR' });
    expect(useEditorStore.getState().toolOptions.itemRotation).toBeCloseTo(Math.PI / 12, 6);
    manager.handleKeyDown({ key: 'R', code: 'KeyR', shiftKey: true });
    expect(useEditorStore.getState().toolOptions.itemRotation).toBeCloseTo(0, 6);
    manager.handleKeyDown({ key: 'r', code: 'KeyR' });

    clickGround(4, 2);
    store = useSceneStore.getState();
    expect(store.items).toHaveLength(2);
    expect(store.items[1].ry).toBeCloseTo(Math.PI / 12, 6);
    expect(store.items[1].object!.rotation.y).toBeCloseTo(Math.PI / 12, 6);

    // 撤销只删最后一件（先切回 select 再撤销冲突？直接 undo）
    expect(undo()).toBe(true);
    expect(useSceneStore.getState().items).toHaveLength(1);
  });

  it('自然物：点击种树（可切换模型文件名）；拖动成片种草 / 种花', () => {
    noSnap();
    manager.setActiveTool('tree');
    expect(orbitEnabled).toBe(true);
    clickGround(0, 4);
    let store = useSceneStore.getState();
    expect(store.trees).toHaveLength(1);
    expect(store.trees[0].object).not.toBeNull();
    expect(store.trees[0].object!.children.length).toBeGreaterThan(0);
    expect(useEditorStore.getState().selection).toEqual({ kind: 'tree', id: store.trees[0].id });
    expect(historyState().undoLabel).toBe('种树');

    // 注册自定义模型 + 切换文件名
    const model = new THREE.Group();
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
    model.add(mesh);
    store.registerModel('my-tree.glb', model);
    useEditorStore.getState().setToolOptions({
      natureModels: {
        ...useEditorStore.getState().toolOptions.natureModels,
        tree: 'my-tree.glb',
      },
    });
    clickGround(3, 4);
    store = useSceneStore.getState();
    expect(store.trees).toHaveLength(2);
    expect(store.trees[1].fileName).toBe('my-tree.glb');
    expect(store.trees[1].object!.userData.fromModel).toBe(true);

    // 种草：拖动
    manager.setActiveTool('grass');
    expect(orbitEnabled).toBe(false);
    const floraBefore = store.flora.length;
    dragGround([-4, -4], [-2.5, -4]);
    store = useSceneStore.getState();
    expect(store.flora.length).toBeGreaterThanOrEqual(floraBefore + 3);
    expect(store.flora.every((f) => f.type === 'grass')).toBe(true);
    expect(historyState().undoLabel).toBe('种草');

    // 种花：单次按下即种一簇，松开收笔
    manager.setActiveTool('flower');
    const beforeFlower = store.flora.length;
    clickGround(4, -4);
    store = useSceneStore.getState();
    expect(store.flora.length).toBe(beforeFlower + 1);
    expect(store.flora[store.flora.length - 1].type).toBe('flower');
    expect(historyState().undoLabel).toBe('种花');

    // 撤销：只撤回花的那一步
    expect(undo()).toBe(true);
    expect(useSceneStore.getState().flora).toHaveLength(beforeFlower);

    // 切换吸附测试（保留默认 grid 下也能工作）
    manager.setActiveTool('tree');
    useEditorStore.getState().setToolOptions({ snap: 'grid' });
    clickGround(7.2, -3.2);
    const lastTree = useSceneStore.getState().trees[useSceneStore.getState().trees.length - 1];
    expect(lastTree.x).toBe(7);
    expect(lastTree.z).toBe(-3);
  });

  it('测量：两点距离、预览虚线 / 结果实线，离开工具清理状态', () => {
    noSnap();
    manager.setActiveTool('measure');
    clickGround(-2, 0);
    expect(useEditorStore.getState().measure).toBeNull();
    send('pointermove', 2, 0, 0);
    expect(scene.getObjectByName('measure-preview')).toBeTruthy();

    clickGround(2, 0);
    const m = useEditorStore.getState().measure;
    expect(m).not.toBeNull();
    expect(m!.distance).toBeCloseTo(4, 1);
    expect(m!.from.x).toBeCloseTo(-2, 1);
    expect(m!.to.x).toBeCloseTo(2, 1);
    expect(scene.getObjectByName('measure-preview')).toBeFalsy();
    expect(scene.getObjectByName('measure-line')).toBeTruthy();

    manager.setActiveTool('select');
    expect(useEditorStore.getState().measure).toBeNull();
    expect(scene.getObjectByName('measure-line')).toBeFalsy();
  });

  it('选择：点击窗 / 墙选中，点击空处清空；Delete 删除选中对象并落历史', () => {
    noSnap();
    const wall = useSceneStore.getState().addWallChain(
      [
        { x: -4, z: -1 },
        { x: 4, z: -1 },
      ],
      false,
    )[0];
    const win = useSceneStore.getState().placeWindowOnWall(wall.id, 4)!; // 墙中点
    resetHistory();
    manager.setActiveTool('select');

    // 点窗中心（墙 z=-1，窗中心 y = 0.02 + 0.9 + 0.75 = 1.67）
    clickAt(0, 1.67, -1);
    expect(useEditorStore.getState().selection).toEqual({ kind: 'window', id: win.id });

    // 点墙的远端 → 选中墙
    clickAt(3, 1.0, -1);
    expect(useEditorStore.getState().selection).toEqual({ kind: 'wall', id: wall.id });

    // 点天空（无命中）→ 清空选择
    clickAt(0, 40, -20);
    expect(useEditorStore.getState().selection).toBeNull();

    // 重新选中窗并 Delete 删除
    clickAt(0, 1.67, -1);
    expect(useEditorStore.getState().selection?.kind).toBe('window');
    manager.handleKeyDown({ key: 'Delete' });
    const after = useSceneStore.getState();
    expect(after.walls[0].windows).toHaveLength(0);
    expect(after.groups?.windows.children).toHaveLength(0);
    expect(useEditorStore.getState().selection).toBeNull();
    expect(historyState().undoLabel).toBe('删除窗户');

    // 撤销删除：窗重新出现
    expect(undo()).toBe(true);
    expect(useSceneStore.getState().walls[0].windows).toHaveLength(1);
    expect(useSceneStore.getState().groups?.windows.children).toHaveLength(1);
  });
});

/* =========================================================
   10. 历史联动：scheduleCommit / pushHistory 语义（工具均使用其中一种）
   ========================================================= */

describe('历史联动', () => {
  it('多步工具操作后连续撤销回到空场景，再连续重做恢复全部结果', () => {
    noSnap();
    // 建墙矩形
    useEditorStore.getState().setToolOptions({ wallMode: 'rectangle' });
    manager.setActiveTool('wall');
    clickGround(-3, -2);
    clickGround(3, 2);
    // 放屋顶（房间内）
    manager.setActiveTool('roof');
    clickGround(0, 0);
    // 放支柱
    manager.setActiveTool('pillar');
    clickGround(8, 8);
    // 种树
    manager.setActiveTool('tree');
    clickGround(10, 10);

    const store = useSceneStore.getState();
    expect(store.walls).toHaveLength(4);
    expect(store.roofs).toHaveLength(1);
    expect(store.pillars).toHaveLength(1);
    expect(store.trees).toHaveLength(1);

    expect(undo()).toBe(true); // 撤销种树
    expect(useSceneStore.getState().trees).toHaveLength(0);
    expect(undo()).toBe(true); // 撤销支柱
    expect(useSceneStore.getState().pillars).toHaveLength(0);
    expect(undo()).toBe(true); // 撤销屋顶
    expect(useSceneStore.getState().roofs).toHaveLength(0);
    expect(undo()).toBe(true); // 撤销建墙
    expect(useSceneStore.getState().walls).toHaveLength(0);
    expect(useSceneStore.getState().slabs).toHaveLength(0);
    expect(historyState().canUndo).toBe(false);

    expect(redo()).toBe(true);
    expect(redo()).toBe(true);
    expect(redo()).toBe(true);
    expect(redo()).toBe(true);
    expect(useSceneStore.getState().walls).toHaveLength(4);
    expect(useSceneStore.getState().roofs).toHaveLength(1);
    expect(useSceneStore.getState().pillars).toHaveLength(1);
    expect(useSceneStore.getState().trees).toHaveLength(1);

    // 模拟异步收尾的合并提交 API 也可正常落步
    useSceneStore.getState().addPillar({ x: -8, z: 8 });
    pushHistory('补一根柱');
    flushPending();
    expect(useEditorStore.getState().toolOptions.snap).toBe('off');
  });
});

describe('分屏视口下的指针换算', () => {
  it('pointerToNdc 按指针所在视口换算：右半屏中心为 NDC 原点而非整幅画布的 0.5', () => {
    const cv = canvas as unknown as HTMLCanvasElement;
    const leftView = { x: 0, y: 0, width: 400, height: H, ortho: false };
    const rightView = { x: 400, y: 0, width: 400, height: H, ortho: true };

    const left = pointerToNdc(cv, { clientX: 200, clientY: 300 }, leftView);
    expect(left?.x).toBeCloseTo(0, 6);
    expect(left?.y).toBeCloseTo(0, 6);

    const right = pointerToNdc(cv, { clientX: 600, clientY: 300 }, rightView);
    expect(right?.x).toBeCloseTo(0, 6);
    expect(right?.y).toBeCloseTo(0, 6);

    // 若按整幅画布换算（旧行为），右半屏中心会被算到 NDC x=0.5，导致落点偏移
    const whole = pointerToNdc(cv, { clientX: 600, clientY: 300 });
    expect(whole?.x).toBeCloseTo(0.5, 6);
  });
});
