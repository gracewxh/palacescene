/**
 * 工具基类：封装 ToolContext 生命周期、默认光标 / 提示设置。
 *
 * 子类只关心「拿到 ctx 后做什么」；事件回调里用 `this.ctx` 取场景服务
 * （未激活时 ctx 为 null，所有回调直接 return）。
 */
import type { ToolName } from '../types';
import type { Tool, ToolContext, ToolKeyEvent, ToolPointerEvent } from './types';

export abstract class BaseTool implements Tool {
  abstract readonly id: ToolName;
  readonly grabsOrbit: boolean = false;

  protected ctx: ToolContext | null = null;
  /** 最近一次 pointerdown 的屏幕坐标：点击型工具在 pointerup 时判断是否发生了拖拽 */
  private pointerDownAt: { x: number; y: number } | null = null;

  /** 激活时设置到画布上的 CSS 光标 */
  protected abstract readonly cursor: string;
  /** 激活时写入提示条（store.hint）的文案 */
  protected abstract readonly hintText: string;

  activate(ctx: ToolContext): void {
    this.ctx = ctx;
    ctx.setCursor?.(this.cursor);
    ctx.setHint?.(this.hintText);
    this.onActivate();
  }

  deactivate(): void {
    this.onDeactivate();
    this.pointerDownAt = null;
    this.ctx = null;
  }

  /** pointerdown 时记录按下位置（点击型工具在 onPointerDown 里调用） */
  protected beginPointer(event: ToolPointerEvent): void {
    this.pointerDownAt = { x: event.clientX, y: event.clientY };
  }

  /** 与按下位置位移 ≤ 4px 视为点击；按钮抬起也会经过这里（不依赖按钮字段） */
  protected isClick(event: ToolPointerEvent): boolean {
    const down = this.pointerDownAt;
    if (!down) return false;
    return Math.hypot(event.clientX - down.x, event.clientY - down.y) <= 4;
  }

  protected endPointer(): void {
    this.pointerDownAt = null;
  }

  abstract onPointerDown(event: ToolPointerEvent): void;
  abstract onPointerMove(event: ToolPointerEvent): void;
  abstract onPointerUp(event: ToolPointerEvent): void;

  onPointerLeave(_event: ToolPointerEvent): void {
    // 默认无悬停预览
  }

  onContextMenu(_event: ToolPointerEvent, _movedPx = 0): boolean | void {
    return false;
  }

  onKeyDown(_event: ToolKeyEvent): boolean | void {
    return false;
  }

  dispose(): void {
    this.onDeactivate();
    this.pointerDownAt = null;
    this.ctx = null;
  }

  /** 成为当前工具后的额外准备（可覆写） */
  protected onActivate(): void {
    // 默认无
  }

  /** 失去当前工具身份时清理半成品 / 临时预览（可覆写） */
  protected onDeactivate(): void {
    // 默认无
  }
}
