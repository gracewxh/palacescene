/**
 * 地面绘制工具（GroundPaintTool）：按住左键在地面拖拽铺路 / 挖河 / 擦除。
 *
 * - 模式来自 editor store 的 toolOptions.groundMode（'path' | 'river' | 'erase'）；
 * - 按住 Alt 临时切到擦除（松开 Alt 恢复当前模式）；
 * - 遮罩数据直接写在 sceneStore.maskData 上（纯像素循环由 groundPaintBuilder 提供），
 *   收笔时 syncMaskAfterPaint 刷新修订号并编码 PNG，一笔只落一步历史。
 */
import type * as THREE from 'three';
import { BaseTool } from './BaseTool';
import type { ToolPointerEvent } from './types';
import { raycastGroundPoint } from './raycast';
import { useEditorStore } from '../store/useEditorStore';
import { useSceneStore } from '../scene/sceneStore';
import {
  GROUND_BRUSH_COLORS,
  GROUND_BRUSH_R,
  createGroundPaintState,
  groundBrushColor,
  groundBrushRing,
  paintGroundAt,
  resetGroundPaintStroke,
  updateGroundBrushRing,
  type GroundPaintMode,
  type GroundPaintState,
} from '../builders/groundPaintBuilder';
import { pushHistory } from '../history/historyStore';

export class GroundPaintTool extends BaseTool {
  readonly id = 'path_paint' as const;
  override readonly grabsOrbit = true;
  protected readonly cursor = 'crosshair';
  protected readonly hintText =
    '地面绘制：按住左键拖拽 · 左侧切换 铺路 / 挖河 / 擦除 · 按住 Alt 临时擦除 · ESC 回到选择工具';

  private readonly stroke: GroundPaintState = createGroundPaintState();
  private ring: THREE.Mesh | null = null;
  private painting = false;
  private dabs = 0;

  protected override onActivate(): void {
    if (!this.ctx) return;
    const ring = groundBrushRing(GROUND_BRUSH_COLORS.path);
    ring.visible = false;
    this.ring = ring;
    this.ctx.scene.add(ring);
  }

  protected override onDeactivate(): void {
    this.endStroke(true);
    this.removeRing();
    this.endPointer();
  }

  private removeRing(): void {
    const ring = this.ring;
    this.ring = null;
    if (!ring) return;
    this.ctx?.scene.remove(ring);
    ring.geometry.dispose();
    if (Array.isArray(ring.material)) {
      for (const m of ring.material) m.dispose();
    } else {
      ring.material.dispose();
    }
  }

  /** 当前生效模式：Alt 优先擦除 */
  private activeMode(event: ToolPointerEvent): GroundPaintMode {
    if (event.altKey === true) return 'erase';
    const mode = useEditorStore.getState().toolOptions.groundMode;
    if (mode === 'river') return 'river';
    if (mode === 'erase') return 'erase';
    return 'road';
  }

  private brushRadius(): number {
    const r = useEditorStore.getState().toolOptions.groundBrushRadius;
    return Number.isFinite(r) && r > 0 ? r : GROUND_BRUSH_R;
  }

  private updateRing(x: number, y: number, z: number, mode: GroundPaintMode, radius: number): void {
    const ring = this.ring;
    if (!ring) return;
    const color = groundBrushColor(mode === 'river' ? 'river' : 'path', mode === 'erase');
    updateGroundBrushRing(ring, { x, y, z }, color, radius);
    ring.visible = true;
  }

  private applyAt(x: number, y: number, z: number, mode: GroundPaintMode): void {
    const store = useSceneStore.getState();
    const radius = this.brushRadius();
    const result = paintGroundAt(store.maskData, this.stroke, x, z, mode, { brushR: radius });
    this.dabs += result.dabs;
    this.updateRing(x, y, z, mode, radius);
  }

  onPointerDown(event: ToolPointerEvent): void {
    if (event.button !== undefined && event.button !== 0) return;
    this.beginPointer(event);
    if (!this.ctx) return;
    const p = raycastGroundPoint(this.ctx, event);
    if (!p) return;
    this.painting = true;
    this.dabs = 0;
    resetGroundPaintStroke(this.stroke);
    this.applyAt(p.x, p.y, p.z, this.activeMode(event));
  }

  onPointerMove(event: ToolPointerEvent): void {
    if (!this.ctx) return;
    const p = raycastGroundPoint(this.ctx, event);
    if (!p) return;
    const mode = this.activeMode(event);
    if (this.painting) {
      this.applyAt(p.x, p.y, p.z, mode);
    } else {
      this.updateRing(p.x, p.y, p.z, mode, this.brushRadius());
    }
  }

  onPointerUp(event: ToolPointerEvent): void {
    if (event.button !== undefined && event.button !== 0) return;
    this.endStroke(true);
    this.endPointer();
  }

  override onPointerLeave(): void {
    if (this.ring) this.ring.visible = false;
    this.endStroke(true);
  }

  private endStroke(commit: boolean): void {
    if (!this.painting) return;
    this.painting = false;
    const dabs = this.dabs;
    this.dabs = 0;
    resetGroundPaintStroke(this.stroke);
    if (dabs <= 0) return;
    useSceneStore.getState().syncMaskAfterPaint(this.stroke.rev);
    if (commit) pushHistory('地面绘制');
  }
}
