/**
 * 楼梯工具（StairTool）：两次点击（起点 → 终点）放置直跑 / L 型楼梯。
 * 默认样式 / 宽度 / 踏步数 / 是否带栏杆来自 editor store 的 toolOptions.stair。
 *
 * 预览：起点到悬停点的引导线 + 长度标签，以及按当前参数生成的半透明 3D 楼梯幽灵。
 */
import * as THREE from 'three';
import type { Point2D } from '../types';
import { BaseTool } from './BaseTool';
import type { ToolPointerEvent } from './types';
import { createGroundHeightSampler, projectToScreen, raycastGroundPoint } from './raycast';
import { snapPoint } from './snap';
import { useEditorStore } from '../store/useEditorStore';
import { useSceneStore } from '../scene/sceneStore';
import { pushHistory } from '../history/historyStore';
import { resolveWallHeight } from '../builders/shared';
import { buildStair } from '../builders/stairBuilder';

/** 楼梯 3D 幽灵预览透明度 */
const STAIR_GHOST_OPACITY = 0.42;

export class StairTool extends BaseTool {
  readonly id = 'stair' as const;
  protected readonly cursor = 'crosshair';
  protected readonly hintText =
    '楼梯：点击起点，再点击终点（当前层 → 上一层）· Shift 切换吸附 · ESC 回到选择工具';

  private start: Point2D | null = null;
  /** 悬停的 3D 半透明楼梯幽灵 */
  private stairGhost: THREE.Object3D | null = null;

  protected override onDeactivate(): void {
    this.start = null;
    this.disposeStairGhost();
    this.ctx?.overlay?.resetPreviews();
    this.endPointer();
  }

  onPointerDown(event: ToolPointerEvent): void {
    if (event.button !== undefined && event.button !== 0) return;
    this.beginPointer(event);
  }

  onPointerMove(event: ToolPointerEvent): void {
    // 悬停预览（对应原版楼梯 pointermove）：未落起点只显示落点球；
    // 已落起点 → 起点到悬停点的引导线 + 长度标签 + 3D 楼梯幽灵
    if (!this.ctx) return;
    const overlay = this.ctx.overlay;
    if (!overlay) return;
    const p = raycastGroundPoint(this.ctx, event);
    if (!p) {
      overlay.resetPreviews();
      this.disposeStairGhost();
      return;
    }
    const raw: Point2D = { x: p.x, z: p.z };
    const sp = snapPoint(raw, this.start);
    const groundY = createGroundHeightSampler();
    if (!this.start) {
      overlay.setPreviewDot(sp, groundY);
      overlay.setPreviewPoints([], groundY);
      overlay.hideMeasure();
      this.disposeStairGhost();
      return;
    }
    overlay.setPreviewDot(null);
    overlay.setPreviewPoints([this.start, sp], groundY);
    this.updateStairGhost(this.start, sp);
    const midX = (this.start.x + sp.x) / 2;
    const midZ = (this.start.z + sp.z) / 2;
    const wallH = resolveWallHeight(useEditorStore.getState().wallHeight);
    const screen = projectToScreen(this.ctx, midX, groundY(midX, midZ) + wallH * 0.55, midZ);
    if (screen) {
      overlay.showMeasure(
        `${Math.hypot(sp.x - this.start.x, sp.z - this.start.z).toFixed(2)} m`,
        screen.x,
        screen.y,
      );
    } else {
      overlay.hideMeasure();
    }
  }

  override onPointerLeave(): void {
    this.disposeStairGhost();
    this.ctx?.overlay?.resetPreviews();
  }

  onPointerUp(event: ToolPointerEvent): void {
    const click = this.isClick(event);
    this.endPointer();
    if (!click || !this.ctx) return;
    const p = raycastGroundPoint(this.ctx, event);
    if (!p) return;

    const raw: Point2D = { x: p.x, z: p.z };
    const sp = snapPoint(raw, this.start);
    if (!this.start) {
      this.start = sp;
      return;
    }
    if (Math.hypot(sp.x - this.start.x, sp.z - this.start.z) < 0.5) return;

    const ed = useEditorStore.getState();
    const opts = ed.toolOptions.stair;
    const rec = useSceneStore.getState().addStair({
      from: this.start,
      to: sp,
      style: opts.style,
      width: opts.width,
      steps: opts.steps,
      railing: opts.railing,
      level: ed.level,
    });
    this.start = null;
    this.disposeStairGhost();
    this.ctx.overlay?.resetPreviews();
    ed.setSelection({ kind: 'stair', id: rec.id });
    pushHistory('放楼梯');
  }

  /* ---------- 3D 半透明楼梯幽灵预览 ---------- */

  private updateStairGhost(from: Point2D, to: Point2D): void {
    this.disposeStairGhost();
    const ctx = this.ctx;
    if (!ctx) return;
    if (Math.hypot(to.x - from.x, to.z - from.z) < 0.5) return;
    const ed = useEditorStore.getState();
    const opts = ed.toolOptions.stair;
    const ghost = buildStair({
      id: -1,
      level: ed.level,
      from,
      to,
      style: opts.style,
      width: opts.width,
      steps: opts.steps,
      railing: opts.railing,
      wallHeight: resolveWallHeight(ed.wallHeight),
    });
    ghost.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const mat of mats) {
        if (!mat || mat.visible === false) continue;
        mat.transparent = true;
        mat.opacity = STAIR_GHOST_OPACITY;
        mat.depthWrite = false;
      }
      o.castShadow = false;
      o.receiveShadow = false;
      o.renderOrder = 2;
    });
    ghost.name = 'stair-ghost';
    ctx.scene.add(ghost);
    this.stairGhost = ghost;
  }

  private disposeStairGhost(): void {
    const ghost = this.stairGhost;
    if (!ghost) return;
    ghost.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      o.geometry.dispose();
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const mat of mats) mat.dispose();
    });
    this.ctx?.scene.remove(ghost);
    this.stairGhost = null;
  }
}
