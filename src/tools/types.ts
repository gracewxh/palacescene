import type * as THREE from 'three';
import type { ToolName } from '../types';
import type { PreviewOverlay } from '../scene/previewOverlay';
import type { PointerCameraViewport, PointerViewport } from '../scene/viewCamera';

/**
 * 工具激活时由宿主注入的只读场景服务 + 少量宿主回调。
 *
 * 所有 Three.js / 画布句柄由 SceneManager 与 ToolManager 组装后传入，
 * 工具自身不查询 DOM、不注册事件监听（指针事件统一由 SceneManager → ToolManager 转发）。
 */
export interface ToolContext {
  readonly scene: THREE.Scene;
  /**
   * 当前指针所在视口的相机：2D 全屏 / 分屏右半为正交俯视相机，其余为透视相机。
   * ToolManager 在每次画布事件前按指针位置更新（未挂载视口服务时回退到宿主默认相机）。
   */
  readonly camera: THREE.Camera;
  /** 当前指针所在视口（画布内左上原点的像素矩形）；无分屏时为整幅画布 */
  readonly viewport?: PointerViewport | null;
  /** 宿主提供的按指针坐标查询视口与相机的服务 */
  viewportForPointer?(clientX: number, clientY: number): PointerCameraViewport | null;
  readonly canvas: HTMLCanvasElement;
  /** 设置画布光标（由 ToolManager 写到 store.cursor 与 canvas.style.cursor） */
  setCursor?(cursor: string): void;
  /** 设置提示条文案（写到 store.hint） */
  setHint?(hint: string): void;
  /** 启停轨道相机（拖拽笔刷类工具激活期间关闭，避免与笔刷抢手势） */
  setOrbitEnabled?(enabled: boolean): void;
  /** 请求下一帧重绘 */
  requestRender?(): void;
  /** 编辑辅助覆盖层（网格点阵 / 预览线 / 长度标签）；未挂载时为 null */
  overlay?: PreviewOverlay | null;
}

/** 指针事件的结构子集：真实 PointerEvent 直接兼容，测试可构造普通对象 */
export interface ToolPointerEvent {
  readonly clientX: number;
  readonly clientY: number;
  readonly button?: number;
  readonly buttons?: number;
  readonly shiftKey?: boolean;
  readonly altKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly pointerId?: number;
  preventDefault?(): void;
  stopPropagation?(): void;
}

/** 键盘事件的结构子集（ToolManager 的全局 keydown 统一转发） */
export interface ToolKeyEvent {
  readonly key: string;
  readonly code?: string;
  readonly shiftKey?: boolean;
  readonly altKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly repeat?: boolean;
  preventDefault?(): void;
}

/** SceneManager 向工具层转发的画布事件种类 */
export type CanvasPointerEventType =
  'pointerdown' | 'pointermove' | 'pointerup' | 'pointerleave' | 'contextmenu';

/** SceneManager 持有的唯一事件出口：把画布事件交给 ToolManager（而不是任何具体工具） */
export interface CanvasEventSink {
  handleCanvasPointer(type: CanvasPointerEventType, event: PointerEvent): void;
}

/**
 * 工具生命周期与指针事件契约。
 *
 * 生命周期：activate → onPointerDown / onPointerMove / onPointerUp（多次）→ deactivate
 * 卸载时调用 dispose；同一时刻只允许一个工具处于激活态。
 *
 * 约束：
 * - 工具不得自行 addEventListener / 操作 DOM；需要的光标 / 提示通过 ctx 回调设置；
 * - 工具不直接持有 scene 引用（仅在回调期间使用 ctx），也不在模块顶层保存可变状态；
 * - 一次完整的创建 / 修改操作结束后调用 pushHistory / scheduleCommit（由工具自己或场景 store 完成）。
 */
export interface Tool {
  /** 工具标识，与工具栏 data-tool / store.tool 一一对应 */
  readonly id: ToolName;

  /** 激活期间是否关闭轨道相机旋转（拖拽笔刷类工具设为 true） */
  readonly grabsOrbit?: boolean;

  /** 成为当前工具：设置光标 / 提示，准备临时预览 */
  activate(ctx: ToolContext): void;

  /** 失去当前工具身份：清理临时预览与半成品状态（不提交历史） */
  deactivate(): void;

  /** 主键（或当前工具约定的按键）按下 */
  onPointerDown(event: ToolPointerEvent): void;

  /** 指针移动（悬停 / 拖拽都走这里） */
  onPointerMove(event: ToolPointerEvent): void;

  /** 指针抬起：结束一次点击或拖拽 */
  onPointerUp(event: ToolPointerEvent): void;

  /** 指针离开画布（可选）：清理悬停预览 */
  onPointerLeave?(event: ToolPointerEvent): void;

  /**
   * 右键菜单（可选）：返回 true 表示已消费。
   * movedPx 为本次右键从按下到触发菜单的位移（px）：<5 视为单击，≥5 是右键拖动旋转视角。
   */
  onContextMenu?(event: ToolPointerEvent, movedPx?: number): boolean | void;

  /** 键盘（可选）：返回 true 表示已消费，ToolManager 不再做默认处理（Shift / ESC） */
  onKeyDown?(event: ToolKeyEvent): boolean | void;

  /** 彻底释放资源（几何 / 材质），之后该实例不再使用 */
  dispose(): void;
}
