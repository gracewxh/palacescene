/**
 * 工具管理器（ToolManager）：统一工具注册 / 激活 / 指针事件转发 / 光标与提示管理 / ESC 回选择工具。
 *
 * 事件链路（唯一入口，工具本身不注册任何监听）：
 *   SceneManager（画布监听）→ CanvasEventSink.handleCanvasPointer → ToolManager → 当前激活工具
 *   window keydown → ToolManager.handleKeyDown → ESC / Shift 吸附循环 / 工具 onKeyDown
 *
 * 运行时状态（当前工具、光标、提示、工具参数）写入 editor store；
 * 未激活任何工具时事件静默丢弃。重复 setActiveTool 同一工具是幂等的。
 */
import type * as THREE from 'three';
import type { ToolName } from '../types';
import { useEditorStore } from '../store/useEditorStore';
import type { PointerCameraViewport, PointerViewport } from '../scene/viewCamera';
import { dotRadiusForWindow } from '../scene/previewOverlay';
import { createGroundHeightSampler, raycastGroundPoint } from './raycast';
import type {
  CanvasEventSink,
  CanvasPointerEventType,
  Tool,
  ToolContext,
  ToolKeyEvent,
} from './types';

export interface ToolManagerOptions {
  /** 提供场景服务（App 里由 SceneManager 组装；未挂载时返回 null） */
  contextProvider?: () => ToolContext | null;
  /** 全局键盘监听目标（浏览器传 window；测试可传伪事件源或省略后直接调 handleKeyDown） */
  keyTarget?: Window | null;
  /**
   * 画布右键菜单回调（编辑模式下当前工具未消费 contextmenu 时调用）：
   * 由宿主用 pickEntityAt 拾取实体并弹出「删除 / 复制」菜单。
   */
  onEntityContextMenu?: (ctx: ToolContext, event: PointerEvent) => void;
}

/** Shift 循环切换吸附的工具（与原版一致：建墙 / 楼梯 / 栏杆） */
const SNAP_CYCLE_TOOLS: ReadonlySet<ToolName> = new Set<ToolName>(['wall', 'stair', 'railing']);

/**
 * 不显示网格十字点阵的工具（与原版 updateGridDotsFromPointer 一致）：
 * 开窗 / 门贴墙操作、栏杆 / 支柱自带 3D 幽灵预览、家具自带幽灵预览、涂刷不需要地面格点；
 * 漫游 / 预览模式本就不会走到这里。
 */
const GRID_DOTS_HIDDEN_TOOLS: ReadonlySet<ToolName> = new Set<ToolName>([
  'window',
  'door',
  'walk',
  'railing',
  'pillar',
  'item',
  'paint',
]);

export class ToolManager implements CanvasEventSink {
  private readonly tools = new Map<ToolName, Tool>();
  private active: Tool | null = null;
  private activeId: ToolName | null = null;
  private pendingId: ToolName | null = null;
  private readonly contextProvider: () => ToolContext | null;
  private readonly onEntityContextMenu:
    ((ctx: ToolContext, event: PointerEvent) => void) | undefined;
  private keyTarget: Window | null = null;
  private keyListener: ((event: KeyboardEvent) => void) | null = null;
  /** 右键按下位置：区分「右键单击（结束折线 / 弹菜单）」与「右键拖动（旋转视角）」 */
  private rightDownAt: { x: number; y: number } | null = null;
  /** 最近一次指针所在视口 / 相机（分屏左 3D、右 2D）；工具上下文通过 getter 读取 */
  private readonly pointerState: {
    camera: THREE.Camera | null;
    viewport: PointerViewport | null;
  } = { camera: null, viewport: null };
  /** 当前工具持有的上下文（相机 / 视口为 getter，随事件更新） */
  private wrappedContext: ToolContext | null = null;

  constructor(tools: readonly Tool[], options: ToolManagerOptions = {}) {
    for (const tool of tools) this.tools.set(tool.id, tool);
    this.contextProvider = options.contextProvider ?? (() => null);
    this.onEntityContextMenu = options.onEntityContextMenu;
    this.keyTarget = options.keyTarget ?? null;
  }

  /** 安装全局键盘监听并激活挂起的工具（可重复调用，只装一次监听） */
  attach(keyTarget?: Window | null): void {
    if (keyTarget !== undefined) this.keyTarget = keyTarget;
    this.installKeyListener();
    if (this.pendingId !== null && this.active === null) {
      const id = this.pendingId;
      this.pendingId = null;
      this.activateTool(id);
    }
  }

  /** 注册 / 替换一个工具；若替换的是当前激活工具，会先停用旧的 */
  register(tool: Tool): void {
    if (this.activeId === tool.id && this.active !== null) {
      this.deactivateCurrent();
      this.tools.set(tool.id, tool);
      this.activeId = tool.id;
      this.activateTool(tool.id);
      return;
    }
    this.tools.set(tool.id, tool);
  }

  hasTool(id: ToolName): boolean {
    return this.tools.has(id);
  }

  getTool(id: ToolName): Tool | undefined {
    return this.tools.get(id);
  }

  getActiveTool(): Tool | null {
    return this.active;
  }

  getActiveId(): ToolName | null {
    return this.activeId;
  }

  getRegisteredIds(): ToolName[] {
    return [...this.tools.keys()];
  }

  /**
   * 切换当前工具（与原版 setTool 对应）。
   * - 未注册的工具名回退到 'select'（例如暂未迁移的 walk）；
   * - 与当前激活工具相同则幂等返回；
   * - 先停用旧工具（清理临时预览，重置光标 / 提示 / 轨道相机），再激活新工具并同步 store.tool。
   */
  setActiveTool(requested: ToolName): void {
    const resolved: ToolName = this.tools.has(requested) ? requested : 'select';
    const ed = useEditorStore.getState();

    if (this.activeId === resolved && (this.active !== null || this.pendingId === resolved)) {
      if (ed.tool !== resolved) ed.setTool(resolved);
      return;
    }

    this.deactivateCurrent();
    this.activeId = resolved;
    if (useEditorStore.getState().tool !== resolved) {
      useEditorStore.getState().setTool(resolved);
    }
    if (!this.tools.has(resolved)) return;
    this.activateTool(resolved);
  }

  /**
   * 重新激活当前工具（不切换工具）：用于切层 / 退出预览后清理半成品并重新应用光标、吸附与轨道相机状态。
   */
  reapplyActiveTool(): void {
    if (this.activeId === null || this.active === null) return;
    const id = this.activeId;
    this.deactivateCurrent();
    this.activeId = id;
    this.activateTool(id);
  }

  /** SceneManager 转发的画布事件（pointerdown / pointermove / pointerup / pointerleave / contextmenu） */
  handleCanvasPointer(type: CanvasPointerEventType, event: PointerEvent): void {
    const tool = this.active;
    if (!tool) return;
    const base = this.contextProvider();
    // 分屏时按指针位置切换视口相机与投影范围，避免左右半屏落点偏移
    if (base) this.syncPointerViewport(base, event);
    const ctx = this.wrappedContext ?? base;
    // 预览 / 漫游模式：画布指针交给轨道相机，工具不拾取、不落点
    if (useEditorStore.getState().mode !== 'edit') {
      if (type === 'contextmenu') this.rightDownAt = null;
      return;
    }

    if (type === 'contextmenu') {
      const moved = this.rightDownAt
        ? Math.hypot(event.clientX - this.rightDownAt.x, event.clientY - this.rightDownAt.y)
        : 0;
      this.rightDownAt = null;
      const consumed = tool.onContextMenu?.(event, moved) === true;
      if (consumed) {
        event.preventDefault();
        return;
      }
      // 右键拖动（位移 ≥ 5px）是旋转视角，不弹实体菜单
      if (moved >= 5) return;
      // 当前工具没消费（如普通选择 / 建墙工具）：交给宿主做实体拾取并弹右键菜单
      if (ctx) this.onEntityContextMenu?.(ctx, event);
      return;
    }
    if (type === 'pointerleave') {
      ctx?.overlay?.hideGridDots();
      tool.onPointerLeave?.(event);
      return;
    }
    if (type === 'pointermove') {
      // 全局辅助：网格十字点阵跟随光标地面落点（工具自身的预览在 onPointerMove 中更新）
      if (ctx) this.updateGridDots(ctx, tool.id, event);
      tool.onPointerMove(event);
      return;
    }
    // 记录右键按下位置，供 contextmenu 判断是否拖动旋转视角
    if (type === 'pointerdown' && event.button === 2) {
      this.rightDownAt = { x: event.clientX, y: event.clientY };
      return;
    }
    // 只有主键（左键）参与工具点击 / 拖拽；中键、右键留给轨道相机 / 右键菜单
    if (event.button !== 0) return;
    if (type === 'pointerdown') tool.onPointerDown(event);
    else if (type === 'pointerup') tool.onPointerUp(event);
  }

  /**
   * 全局键盘：
   * - ESC：取消当前工具（deactivate 自动清理半成品）并回到 SelectTool；已是选择工具时清空选择；
   * - Shift（按下瞬间）：建墙 / 楼梯 / 栏杆工具循环切换吸附模式；
   * - 其余转发给当前工具的 onKeyDown（返回 true 时阻止默认行为）。
   */
  handleKeyDown(event: ToolKeyEvent): void {
    const mode = useEditorStore.getState().mode;
    if (mode !== 'edit') {
      // 预览 / 漫游：ESC 回到编辑模式（其余按键不响应工具快捷键）
      if (event.key === 'Escape' && event.repeat !== true) {
        event.preventDefault?.();
        useEditorStore.getState().setMode('edit');
      }
      return;
    }
    if (event.key === 'Escape') {
      if (event.repeat === true) return;
      // 工具可先消费 ESC（如画栏杆时结束折线并保留已画段），未消费再回选择工具
      if (this.active?.onKeyDown?.(event) === true) {
        event.preventDefault?.();
        return;
      }
      const ed = useEditorStore.getState();
      if (this.activeId !== null && this.activeId !== 'select') {
        event.preventDefault?.();
        this.setActiveTool('select');
        return;
      }
      ed.clearSelection();
      ed.setMeasure(null);
      return;
    }

    if (event.key === 'Shift' && event.repeat !== true) {
      if (this.activeId !== null && SNAP_CYCLE_TOOLS.has(this.activeId)) {
        event.preventDefault?.();
        useEditorStore.getState().cycleSnap();
        return;
      }
    }

    if (this.active?.onKeyDown?.(event) === true) {
      event.preventDefault?.();
    }
  }

  /** 停用并释放全部工具、移除键盘监听（切换工具不会走到这里，只有卸载 / 测试清理会） */
  dispose(): void {
    this.deactivateCurrent();
    if (this.keyTarget !== null && this.keyListener !== null) {
      this.keyTarget.removeEventListener('keydown', this.keyListener);
    }
    this.keyListener = null;
    for (const tool of this.tools.values()) tool.dispose();
    this.tools.clear();
    this.activeId = null;
    this.pendingId = null;
    const ed = useEditorStore.getState();
    ed.setHint('');
    ed.setCursor('default');
  }

  /* ---------- 内部 ---------- */

  /** 按事件位置更新工具上下文的相机 / 视口（分屏左右视口投影不同） */
  private syncPointerViewport(base: ToolContext, event: PointerEvent): void {
    const info: PointerCameraViewport | null =
      base.viewportForPointer?.(event.clientX, event.clientY) ?? null;
    this.pointerState.camera = info?.camera ?? null;
    this.pointerState.viewport =
      info === null
        ? null
        : {
            x: info.x,
            y: info.y,
            width: info.width,
            height: info.height,
            ortho: info.ortho,
          };
  }

  /** 光标地面落点 → 刷新网格十字点阵；隐藏类工具 / 无落点直接收起 */
  private updateGridDots(ctx: ToolContext, toolId: ToolName, event: PointerEvent): void {
    const overlay = ctx.overlay ?? null;
    if (!overlay) return;
    if (GRID_DOTS_HIDDEN_TOOLS.has(toolId)) {
      overlay.hideGridDots();
      return;
    }
    const hit = raycastGroundPoint(ctx, event);
    if (!hit) {
      overlay.hideGridDots();
      return;
    }
    overlay.updateGridDots(hit.x, hit.z, dotRadiusForWindow(), createGroundHeightSampler());
  }

  private installKeyListener(): void {
    const target = this.keyTarget;
    if (target === null || this.keyListener !== null) return;
    const listener = (event: KeyboardEvent): void => {
      this.handleKeyDown(event);
    };
    this.keyListener = listener;
    target.addEventListener('keydown', listener);
  }

  private activateTool(id: ToolName): void {
    const tool = this.tools.get(id);
    if (!tool) return;
    const base = this.contextProvider();
    if (!base) {
      // 场景尚未挂载：等 attach 时再激活
      this.pendingId = id;
      return;
    }
    const wrapped = this.wrapContext(base);
    this.wrappedContext = wrapped;
    this.active = tool;
    base.setOrbitEnabled?.(tool.grabsOrbit !== true);
    tool.activate(wrapped);
  }

  private deactivateCurrent(): void {
    if (this.active !== null) {
      this.active.deactivate();
      this.active = null;
    }
    this.pendingId = null;
    this.rightDownAt = null;
    this.wrappedContext = null;
    this.pointerState.camera = null;
    this.pointerState.viewport = null;

    // 恢复默认光标 / 清空提示 / 打开轨道相机
    const base = this.contextProvider();
    // 切工具 / 重激活时收起旧工具的预览线与网格点阵（对应原版 resetDraw + gridDots.visible=false）
    base?.overlay?.resetAll();
    const ed = useEditorStore.getState();
    ed.setHint('');
    ed.setCursor('default');
    if (base) {
      base.setOrbitEnabled?.(true);
      if (base.canvas.style) base.canvas.style.cursor = 'default';
    }
  }

  /** 把宿主提供的只读场景服务包装成带 store 副作用的工具上下文 */
  private wrapContext(base: ToolContext): ToolContext {
    const state = this.pointerState;
    return {
      scene: base.scene,
      get camera() {
        return state.camera ?? base.camera;
      },
      get viewport() {
        return state.viewport ?? null;
      },
      viewportForPointer: base.viewportForPointer,
      canvas: base.canvas,
      setCursor: (cursor: string) => {
        useEditorStore.getState().setCursor(cursor);
        if (base.canvas.style) base.canvas.style.cursor = cursor;
        base.setCursor?.(cursor);
      },
      setHint: (hint: string) => {
        useEditorStore.getState().setHint(hint);
        base.setHint?.(hint);
      },
      setOrbitEnabled: (enabled: boolean) => base.setOrbitEnabled?.(enabled),
      requestRender: () => base.requestRender?.(),
      overlay: base.overlay ?? null,
    };
  }
}
