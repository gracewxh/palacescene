/**
 * 浮动面板标题栏拖拽：仅左键按住标题栏空白区可移动面板，
 * 自动忽略按钮 / 输入框等交互控件，位置钳制在视口内（避开顶部 52px 导航栏），
 * 拖动不触发 3D 画布旋转；双击标题栏空白区复位到默认位置。
 */
import { useCallback, useEffect, useRef, useState, type MouseEvent, type PointerEvent, type RefObject } from 'react';
import type { PanelPosition } from './uiStore';

const EDGE = 8;
const TOP_SAFE = 56; // 顶部导航栏 52px + 4px 间隙
const MIN_VISIBLE_HEIGHT = 48; // 至少保留标题栏可见
const MOVE_THRESHOLD = 3;

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function isInteractiveTarget(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && target.closest('button, input, select, textarea, label, a') !== null;
}

export interface UsePanelDragOptions {
  /** 面板根元素（用于读取实际宽高并做窗口缩放钳制） */
  panelRef: RefObject<HTMLElement | null>;
  /** 当前生效位置（null 表示使用 CSS 默认位置） */
  position: PanelPosition | null;
  /** 拖拽结束后提交最终位置 */
  onCommit: (pos: PanelPosition) => void;
  /** 双击标题栏复位 */
  onReset?: () => void;
}

export interface UsePanelDragResult {
  /** 拖拽中的临时位置；非拖拽状态为 null */
  dragPos: PanelPosition | null;
  dragging: boolean;
  handlePointerDown: (event: PointerEvent<HTMLElement>) => void;
  handleDoubleClick: (event: MouseEvent<HTMLElement>) => void;
}

export default function usePanelDrag({
  panelRef,
  position,
  onCommit,
  onReset,
}: UsePanelDragOptions): UsePanelDragResult {
  const [dragPos, setDragPos] = useState<PanelPosition | null>(null);
  const [dragging, setDragging] = useState(false);
  const positionRef = useRef(position);
  positionRef.current = position;
  const cleanupRef = useRef<(() => void) | null>(null);

  const handlePointerDown = useCallback(
    (event: PointerEvent<HTMLElement>): void => {
      if (event.button !== 0 || isInteractiveTarget(event.target)) return;
      const panel = panelRef.current ?? event.currentTarget.closest<HTMLElement>('[data-panel]');
      if (!panel || typeof window === 'undefined') return;

      const rect = panel.getBoundingClientRect();
      const base = positionRef.current ?? { x: rect.left, y: rect.top };
      const width = rect.width || 300;
      const height = rect.height || 200;
      const startX = event.clientX;
      const startY = event.clientY;
      const pointerId = event.pointerId;
      let moved = false;
      let last: PanelPosition = base;
      event.preventDefault();
      setDragging(true);

      const onMove = (e: globalThis.PointerEvent): void => {
        if (e.pointerId !== pointerId) return;
        const dx = e.clientX - startX;
        const dy = e.clientY - startY;
        if (!moved && Math.abs(dx) + Math.abs(dy) < MOVE_THRESHOLD) return;
        moved = true;
        const maxX = Math.max(EDGE, window.innerWidth - width - EDGE);
        const maxY = Math.max(
          TOP_SAFE,
          window.innerHeight - Math.min(height, MIN_VISIBLE_HEIGHT) - EDGE,
        );
        last = {
          x: clamp(base.x + dx, EDGE, maxX),
          y: clamp(base.y + dy, TOP_SAFE, maxY),
        };
        setDragPos(last);
      };

      const cleanup = (): void => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        cleanupRef.current = null;
        setDragging(false);
        setDragPos(null);
        if (moved) onCommit(last);
      };

      const onUp = (e: globalThis.PointerEvent): void => {
        if (e.pointerId !== pointerId) return;
        cleanup();
      };

      cleanupRef.current?.();
      cleanupRef.current = cleanup;
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    },
    [onCommit, panelRef],
  );

  const handleDoubleClick = useCallback(
    (event: MouseEvent<HTMLElement>): void => {
      if (isInteractiveTarget(event.target) || !onReset) return;
      onReset();
    },
    [onReset],
  );

  // 窗口缩小时把已保存位置拉回可视区，避免面板跑出屏幕
  useEffect(() => {
    if (typeof window === 'undefined' || position === null) return undefined;
    const onResize = (): void => {
      const current = positionRef.current;
      if (current === null || !panelRef.current) return;
      const rect = panelRef.current.getBoundingClientRect();
      const maxX = Math.max(EDGE, window.innerWidth - (rect.width || 300) - EDGE);
      const maxY = Math.max(
        TOP_SAFE,
        window.innerHeight - Math.min(rect.height || 200, MIN_VISIBLE_HEIGHT) - EDGE,
      );
      const next = {
        x: clamp(current.x, EDGE, maxX),
        y: clamp(current.y, TOP_SAFE, maxY),
      };
      if (next.x !== current.x || next.y !== current.y) onCommit(next);
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [onCommit, panelRef, position]);

  useEffect(() => () => cleanupRef.current?.(), []);

  return { dragPos, dragging, handlePointerDown, handleDoubleClick };
}
