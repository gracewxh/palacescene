/**
 * 栏杆工具（RailingTool）：连续点击落点画折线；点回起点（≥3 点）或右键 / ESC 结束，
 * 一次生成整条栏杆（相邻段共角柱：后续段跳过首柱，闭合段跳过末柱）。
 * Shift 切换吸附（ToolManager 处理）。
 *
 * 预览（与原版一致）：
 * - 已确定的段：真材质半透明 3D 栏杆幽灵（已建好的段不随鼠标反复重建）；
 * - 当前活动段：跟随光标的 3D 幽灵，闭合时活动段跳过末柱；
 * - 地面橙色引导折线 + 落点球 + 段长 / 「闭合」标签。
 */
import * as THREE from 'three';
import type { Point2D } from '../types';
import { BaseTool } from './BaseTool';
import type { ToolKeyEvent, ToolPointerEvent } from './types';
import { createGroundHeightSampler, projectToScreen, raycastGroundPoint } from './raycast';
import { snapPoint } from './snap';
import { useEditorStore } from '../store/useEditorStore';
import { useSceneStore } from '../scene/sceneStore';
import { useUiStore } from '../ui/uiStore';
import { pushHistory } from '../history/historyStore';
import { buildRailing } from '../builders/railingBuilder';
import { resolveWallHeight } from '../builders/shared';

/** 幽灵预览透明度（与原版一致） */
const GHOST_OPACITY = 0.42;

function dist2(a: Point2D, b: Point2D): number {
  return Math.hypot(a.x - b.x, a.z - b.z);
}

export class RailingTool extends BaseTool {
  readonly id = 'railing' as const;
  protected readonly cursor = 'crosshair';
  protected readonly hintText =
    '栏杆：连续点击放置立柱落点 · 点回起点闭合 · 右键结束折线 · Shift 切换吸附 · ESC 回到选择工具';

  private pts: Point2D[] = [];

  /** 半透明 3D 栏杆预览（fixed = 已确定段，active = 跟随光标的当前段） */
  private ghostRoot: THREE.Group | null = null;
  private ghostFixed: THREE.Group | null = null;
  private ghostActive: THREE.Group | null = null;

  protected override onDeactivate(): void {
    this.pts = [];
    this.disposeGhost();
    this.ctx?.overlay?.resetPreviews();
    this.endPointer();
  }

  onPointerDown(event: ToolPointerEvent): void {
    if (event.button !== undefined && event.button !== 0) return;
    this.beginPointer(event);
  }

  onPointerMove(event: ToolPointerEvent): void {
    // 悬停预览（对应原版栏杆 pointermove）：落点球 + 已落点折线 + 3D 幽灵 + 长度 / 闭合提示
    if (!this.ctx) return;
    const overlay = this.ctx.overlay;
    if (!overlay) return;
    const p = raycastGroundPoint(this.ctx, event);
    if (!p) {
      overlay.resetPreviews();
      this.clearGroup(this.ghostActive);
      if (this.ghostRoot) this.ghostRoot.visible = this.pts.length > 0;
      return;
    }
    const raw: Point2D = { x: p.x, z: p.z };
    const pts = this.pts;
    const last = pts.length ? pts[pts.length - 1] : null;
    let sp = snapPoint(raw, last);
    const groundY = createGroundHeightSampler();
    if (!pts.length) {
      overlay.setPreviewDot(sp, groundY);
      overlay.setPreviewPoints([], groundY);
      overlay.hideMeasure();
      this.clearGroup(this.ghostActive);
      if (this.ghostRoot) this.ghostRoot.visible = false;
      return;
    }
    const first = pts[0];
    const closing = pts.length >= 3 && dist2(first, sp) < 0.5;
    if (closing) sp = first;
    overlay.setPreviewDot(sp, groundY);
    overlay.setPreviewPoints([...pts, sp], groundY);
    if (last) {
      this.updateGhostActive(last, sp, closing);
      const midX = (last.x + sp.x) / 2;
      const midZ = (last.z + sp.z) / 2;
      const screen = projectToScreen(this.ctx, midX, groundY(midX, midZ) + 1.2, midZ);
      if (screen) {
        overlay.showMeasure(
          closing ? '闭合' : `${dist2(last, sp).toFixed(2)} m`,
          screen.x,
          screen.y,
        );
      } else {
        overlay.hideMeasure();
      }
    }
  }

  override onPointerLeave(): void {
    this.ctx?.overlay?.resetPreviews();
    // 离开画布只收起跟随光标的活动段，已确定段的幽灵保留
    this.clearGroup(this.ghostActive);
  }

  onPointerUp(event: ToolPointerEvent): void {
    const click = this.isClick(event);
    this.endPointer();
    if (!click || !this.ctx) return;
    const p = raycastGroundPoint(this.ctx, event);
    if (!p) return;

    const raw: Point2D = { x: p.x, z: p.z };
    const last = this.pts.length > 0 ? this.pts[this.pts.length - 1] : null;
    const sp = snapPoint(raw, last);

    if (this.pts.length === 0) {
      this.pts.push(sp);
      this.refreshGhostFixed();
      this.clearGroup(this.ghostActive);
      useUiStore.getState().showToast('继续点击下一点 · 点回起点闭合 · 右键 / ESC 结束');
      return;
    }

    const first = this.pts[0];
    const nearFirst = dist2(first, sp) < 0.5;

    // 点回起点：≥3 点闭合；只有 2 点时直接收尾（闭合会生成两段完全重叠的栏杆）
    if (nearFirst && this.pts.length >= 3) {
      this.finish(true);
      return;
    }
    if (nearFirst && this.pts.length === 2) {
      this.finish(false);
      return;
    }
    if (last && dist2(last, sp) < 0.1) return;
    this.pts.push(sp);
    this.refreshGhostFixed();
    this.clearGroup(this.ghostActive);
  }

  override onContextMenu(_event: ToolPointerEvent, movedPx = 0): boolean {
    // 右键拖动旋转视角：不结束折线；右键单击才收尾
    if (movedPx >= 5) return true;
    if (this.pts.length >= 2) {
      this.finish(false);
    } else {
      this.pts = [];
      this.disposeGhost();
      this.ctx?.overlay?.resetPreviews();
    }
    return true;
  }

  override onKeyDown(event: ToolKeyEvent): boolean {
    if (event.key !== 'Escape') return false;
    // 画栏杆时 ESC 结束折线并保留已画段，而不是整条丢弃
    if (this.pts.length === 0) return false;
    this.finish(false);
    return true;
  }

  /** 收尾：生成整条折线栏杆，只压一步历史，并选中最末一段 */
  private finish(closed: boolean): void {
    const pts = this.pts.slice();
    this.pts = [];
    this.disposeGhost();
    this.ctx?.overlay?.resetPreviews();
    if (pts.length < 2) return;
    const created = useSceneStore.getState().addRailingChain(pts, closed);
    if (created.length === 0) {
      useUiStore.getState().showToast('没有生成栏杆（每段都太短）');
      return;
    }
    const ed = useEditorStore.getState();
    ed.setSelection({ kind: 'railing', id: created[created.length - 1].id });
    pushHistory(closed ? '放栏杆（闭合）' : '放栏杆');
    useUiStore.getState().showToast(closed ? '已生成闭合栏杆' : '已生成栏杆');
  }

  /* ---------- 3D 半透明幽灵预览 ---------- */

  private ensureGhostRoot(): THREE.Group {
    if (this.ghostRoot) return this.ghostRoot;
    const root = new THREE.Group();
    root.name = 'railing-ghost';
    root.visible = false;
    const fixed = new THREE.Group();
    fixed.name = 'railing-ghost-fixed';
    const active = new THREE.Group();
    active.name = 'railing-ghost-active';
    root.add(fixed, active);
    this.ctx?.scene.add(root);
    this.ghostRoot = root;
    this.ghostFixed = fixed;
    this.ghostActive = active;
    return root;
  }

  /** 造一段半透明预览：参数与真正生成的栏杆一致（所见即所得） */
  private makeGhost(
    from: Point2D,
    to: Point2D,
    skipFirstPost: boolean,
    skipLastPost: boolean,
  ): THREE.Object3D | null {
    if (dist2(from, to) < 0.1) return null;
    const ed = useEditorStore.getState();
    const opts = ed.toolOptions.railing;
    const seg = buildRailing({
      id: -1,
      level: ed.level,
      from,
      to,
      height: opts.height,
      style: opts.style,
      spacing: opts.spacing,
      skipFirstPost,
      skipLastPost,
      wallHeight: resolveWallHeight(ed.wallHeight),
      groundAt: createGroundHeightSampler(),
    });
    seg.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const mat of mats) {
        // 隐形碰撞板材质 visible=false：别去改它的透明度
        if (!mat || mat.visible === false) continue;
        mat.transparent = true;
        mat.opacity = GHOST_OPACITY;
        mat.depthWrite = false;
      }
      o.castShadow = false;
      o.receiveShadow = false;
    });
    return seg;
  }

  /** 重建已确定段的幽灵（点击落点时调用，不随鼠标移动反复重建） */
  private refreshGhostFixed(): void {
    if (!this.ctx) return;
    const root = this.ensureGhostRoot();
    this.clearGroup(this.ghostFixed);
    const pts = this.pts;
    for (let i = 0; i < pts.length - 1; i += 1) {
      const seg = this.makeGhost(pts[i], pts[i + 1], i > 0, false);
      if (seg) this.ghostFixed?.add(seg);
    }
    root.visible = pts.length > 0;
  }

  /** 重建跟随光标的当前活动段幽灵 */
  private updateGhostActive(from: Point2D | null, to: Point2D | null, closing: boolean): void {
    if (!this.ctx) return;
    const root = this.ensureGhostRoot();
    this.clearGroup(this.ghostActive);
    if (from && to) {
      const seg = this.makeGhost(from, to, this.pts.length > 1, closing);
      if (seg) this.ghostActive?.add(seg);
    }
    root.visible = true;
  }

  /** 清空组内子对象并释放几何 / 材质 */
  private clearGroup(group: THREE.Group | null): void {
    if (!group) return;
    for (const child of [...group.children]) {
      child.traverse((o) => {
        if (!(o instanceof THREE.Mesh)) return;
        o.geometry.dispose();
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        for (const mat of mats) mat.dispose();
      });
      group.remove(child);
    }
  }

  private disposeGhost(): void {
    const root = this.ghostRoot;
    if (!root) return;
    this.clearGroup(this.ghostFixed);
    this.clearGroup(this.ghostActive);
    this.ctx?.scene.remove(root);
    this.ghostRoot = null;
    this.ghostFixed = null;
    this.ghostActive = null;
  }
}
