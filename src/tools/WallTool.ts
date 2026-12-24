/**
 * 建墙工具（WallTool）：rectangle / polygon / walls / arc 四模式 + Shift 吸附循环。
 *
 * 每次落点都由射线打到地面 → snapPoint 吸附（模式来自 editor store，由 ToolManager 在 Shift 时循环切换）。
 * 瓦成后统一调用 sceneStore.addWallChain（自动串联已有墙端点斜接、闭环生成楼板 + 天花板），
 * 一整次操作只落一步撤销历史。
 */
import * as THREE from 'three';
import type { Point2D } from '../types';
import { BaseTool } from './BaseTool';
import type { ToolPointerEvent } from './types';
import { createGroundHeightSampler, projectToScreen, raycastGroundPoint } from './raycast';
import { snapPoint } from './snap';
import { useEditorStore } from '../store/useEditorStore';
import { useSceneStore } from '../scene/sceneStore';
import { useUiStore } from '../ui/uiStore';
import { pushHistory } from '../history/historyStore';
import { resolveWallHeight } from '../builders/shared';
import { buildWall } from '../builders/wallBuilder';

/** 圆弧墙离散段数（13 个点） */
export const ARC_SEGS = 12;

/** 墙体 3D 幽灵预览透明度 */
const WALL_GHOST_OPACITY = 0.38;

function dist2(a: Point2D, b: Point2D): number {
  return Math.hypot(a.x - b.x, a.z - b.z);
}

/**
 * 三点定弧：A 起点、B 弧上一点、C 终点，返回沿 A→C 经过 B 一侧的采样点（segs 段）。
 * 三点共线 / 半径过小时退化为 [A, C]（直墙）。
 */
export function computeArcPoints(A: Point2D, B: Point2D, C: Point2D, segs = ARC_SEGS): Point2D[] {
  const d = 2 * (A.x * (B.z - C.z) + B.x * (C.z - A.z) + C.x * (A.z - B.z));
  if (Math.abs(d) < 1e-6)
    return [
      { x: A.x, z: A.z },
      { x: C.x, z: C.z },
    ];

  const ux =
    ((A.x * A.x + A.z * A.z) * (B.z - C.z) +
      (B.x * B.x + B.z * B.z) * (C.z - A.z) +
      (C.x * C.x + C.z * C.z) * (A.z - B.z)) /
    d;
  const uz =
    ((A.x * A.x + A.z * A.z) * (C.x - B.x) +
      (B.x * B.x + B.z * B.z) * (A.x - C.x) +
      (C.x * C.x + C.z * C.z) * (B.x - A.x)) /
    d;
  if (!Number.isFinite(ux) || !Number.isFinite(uz)) {
    return [
      { x: A.x, z: A.z },
      { x: C.x, z: C.z },
    ];
  }

  const rad = Math.hypot(A.x - ux, A.z - uz);
  if (!Number.isFinite(rad) || rad < 0.05)
    return [
      { x: A.x, z: A.z },
      { x: C.x, z: C.z },
    ];

  const norm = (a: number): number => ((a % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
  const aStart = Math.atan2(A.z - uz, A.x - ux);
  const aEnd = Math.atan2(C.z - uz, C.x - ux);
  const aMid = Math.atan2(B.z - uz, B.x - ux);
  const start = norm(aStart);
  let end = norm(aEnd);
  const mid = norm(aMid);

  let isCW = false;
  if (end > start) {
    if (mid > start && mid < end) isCW = false;
    else isCW = true;
  } else if (mid > end && mid < start) {
    isCW = true;
  }
  if (isCW) {
    if (end > start) end -= Math.PI * 2;
  } else if (start > end) {
    end += Math.PI * 2;
  }

  const pts: Point2D[] = [];
  for (let i = 0; i <= segs; i += 1) {
    const t = i / segs;
    const angle = start + (end - start) * t;
    pts.push({ x: ux + Math.cos(angle) * rad, z: uz + Math.sin(angle) * rad });
  }
  return pts;
}

export class WallTool extends BaseTool {
  readonly id = 'wall' as const;
  /** 建墙时使用系统默认箭头光标（不用十字光标） */
  protected readonly cursor = 'default';

  /** 当前建墙子模式对应的提示语（子面板切换后 App 会 reapplyActiveTool 刷新提示） */
  protected get hintText(): string {
    const mode = useEditorStore.getState().toolOptions.wallMode;
    if (mode === 'arc') {
      return '圆弧墙：点击 起点 A → 终点 C（两点定弦）→ 弦任一侧的点 P 定弧（两侧都可以）· 端点碰到已有墙会自动串联斜接 · Shift 吸附 · ESC 取消';
    }
    if (mode === 'walls') {
      return '点击起点与终点建直墙 · 端点与已有墙重合时自动串联斜接 · Shift 循环切换吸附 · ESC 取消';
    }
    return '建墙：点击放置端点 · 左侧面板切换 矩形 / 多边形 / 直墙 / 圆弧 · Shift 循环切换吸附 · ESC 取消当前绘制';
  }

  /** 当前折线 / 多边形已落点（rectangle 模式只保留 rectStart） */
  private pts: Point2D[] = [];
  private rectStart: Point2D | null = null;
  /** 最近一次悬停吸附落点（预览线 / 落点球 / 长度标签用） */
  private hover: Point2D | null = null;
  /** 悬停的 3D 半透明墙体幽灵（跟随预览线一起重建） */
  private wallGhost: THREE.Object3D | null = null;

  protected override onDeactivate(): void {
    this.reset();
  }

  private reset(): void {
    this.pts = [];
    this.rectStart = null;
    this.hover = null;
    this.disposeWallGhost();
    this.ctx?.overlay?.resetPreviews();
    this.endPointer();
  }

  onPointerDown(event: ToolPointerEvent): void {
    if (event.button !== undefined && event.button !== 0) return;
    this.beginPointer(event);
  }

  onPointerMove(event: ToolPointerEvent): void {
    if (!this.ctx) return;
    const p = raycastGroundPoint(this.ctx, event);
    if (!p) {
      this.hover = null;
      this.renderPreview();
      return;
    }
    const raw: Point2D = { x: p.x, z: p.z };
    const from = this.pts.length > 0 ? this.pts[this.pts.length - 1] : this.rectStart;
    this.hover = snapPoint(raw, from);
    this.renderPreview();
  }

  override onPointerLeave(): void {
    // 光标离开画布：收起悬停预览，但保留已落点（回来还能继续画）
    this.hover = null;
    this.disposeWallGhost();
    this.ctx?.overlay?.resetPreviews();
  }

  onPointerUp(event: ToolPointerEvent): void {
    const click = this.isClick(event);
    this.endPointer();
    if (!click || !this.ctx) return;

    const ed = useEditorStore.getState();
    const rawPoint = raycastGroundPoint(this.ctx, event);
    if (!rawPoint) return;
    const raw: Point2D = { x: rawPoint.x, z: rawPoint.z };
    const mode = ed.toolOptions.wallMode;

    if (mode === 'rectangle') {
      this.clickRectangle(raw);
      return;
    }
    if (mode === 'arc') {
      this.clickArc(raw);
      return;
    }
    if (mode === 'polygon') {
      this.clickPolygon(raw);
      return;
    }
    this.clickWalls(raw);
  }

  /**
   * 重建悬停预览（对应原版 buildPreview）：
   * - 矩形：从起点到悬停点画出闭合 4 边线；
   * - 圆弧：1 点 → 起点到悬停；2 点 → 三点定弧的采样折线；并显示弦虚线与弦长；
   * - 多边形 / 直墙：已落点 + 悬停点；
   * - 预览落点球始终跟随吸附点；折线最后一段中点显示长度标签。
   */
  private renderPreview(): void {
    const ctx = this.ctx;
    const overlay = ctx?.overlay;
    if (!ctx || !overlay) return;
    const ed = useEditorStore.getState();
    const mode = ed.toolOptions.wallMode;
    const hover = this.hover;
    const groundY = createGroundHeightSampler();
    const wallH = resolveWallHeight(ed.wallHeight);

    overlay.setPreviewDot(hover, groundY);

    const pts: Point2D[] = [];
    /** 3D 墙体幽灵的轮廓（与地面引导折线同源） */
    let ghostPts: Point2D[] = [];
    let ghostClosed = false;
    if (mode === 'rectangle') {
      if (this.rectStart && hover) {
        const a = this.rectStart;
        const b = hover;
        const corners: Point2D[] = [
          { x: a.x, z: a.z },
          { x: b.x, z: a.z },
          { x: b.x, z: b.z },
          { x: a.x, z: b.z },
        ];
        pts.push(a, corners[1], b, corners[3], a);
        ghostPts = corners;
        ghostClosed = true;
      }
    } else if (mode === 'arc') {
      if (this.pts.length === 1) {
        pts.push(this.pts[0]);
        if (hover) {
          pts.push(hover);
          ghostPts = [this.pts[0], hover];
        }
      } else if (this.pts.length === 2) {
        const A = this.pts[0];
        const C = this.pts[1];
        const P = hover;
        if (P && dist2(P, A) > 0.1 && dist2(P, C) > 0.1) {
          const arc = computeArcPoints(A, P, C, ARC_SEGS);
          pts.push(...arc);
          ghostPts = arc;
        } else {
          pts.push(A, C);
          ghostPts = [A, C];
        }
      }
    } else if (this.pts.length > 0) {
      pts.push(...this.pts);
      if (hover) {
        pts.push(hover);
        if (mode === 'polygon' && this.pts.length >= 3 && dist2(this.pts[0], hover) < 0.8) {
          // 靠近起点：幽灵预览直接闭合成环
          ghostPts = this.pts.slice();
          ghostClosed = true;
        } else if (mode === 'polygon') {
          ghostPts = [...this.pts, hover];
        } else {
          ghostPts = [this.pts[0], hover];
        }
      }
    }
    overlay.setPreviewPoints(pts, groundY);
    this.updateWallGhost(ghostPts, ghostClosed);

    // 圆弧：显示「弦」虚线与弦长（已定弦 C 后量 A→C；只落 A 时量 A→悬停）
    if (mode === 'arc') {
      const A = this.pts[0] ?? null;
      const C = this.pts.length >= 2 ? this.pts[1] : null;
      overlay.setChordPoints(A, C, groundY);
      const B = C ?? hover;
      const chordLen = A && B ? dist2(A, B) : 0;
      if (A && B && chordLen > 0.01) {
        const midX = (A.x + B.x) / 2;
        const midZ = (A.z + B.z) / 2;
        const screen = projectToScreen(ctx, midX, groundY(midX, midZ) + wallH * 0.55, midZ);
        if (screen) {
          overlay.showMeasure(`${C ? '弦 ' : ''}${chordLen.toFixed(2)} m`, screen.x, screen.y);
        } else {
          overlay.hideMeasure();
        }
      } else {
        overlay.hideMeasure();
      }
      return;
    }

    // 普通折线：最后一段中点标注长度（首点刚落下、尚无第二点时长度为 0，不显示 0.00 m）
    if (pts.length >= 2 && hover) {
      const last = pts[pts.length - 2];
      const cur = pts[pts.length - 1];
      const len = dist2(last, cur);
      if (len > 0.01) {
        const midX = (last.x + cur.x) / 2;
        const midZ = (last.z + cur.z) / 2;
        const screen = projectToScreen(ctx, midX, groundY(midX, midZ) + wallH * 0.55, midZ);
        if (screen) {
          overlay.showMeasure(`${len.toFixed(2)} m`, screen.x, screen.y);
        } else {
          overlay.hideMeasure();
        }
      } else {
        overlay.hideMeasure();
      }
    } else {
      overlay.hideMeasure();
    }
  }

  /** 重建 3D 半透明墙体幽灵；轮廓退化时只清理不生成 */
  private updateWallGhost(points: readonly Point2D[], closed: boolean): void {
    this.disposeWallGhost();
    const ctx = this.ctx;
    if (!ctx) return;
    // 过滤零长度边与闭合重复末点，避免生成无意义面片
    const valid: Point2D[] = [];
    for (const p of points) {
      const prev = valid[valid.length - 1];
      if (prev && dist2(prev, p) < 0.05) continue;
      valid.push({ x: p.x, z: p.z });
    }
    if (closed && valid.length > 2 && dist2(valid[0], valid[valid.length - 1]) < 0.05) valid.pop();
    if (valid.length < 2) return;

    const ed = useEditorStore.getState();
    const ghost = buildWall({
      points: valid,
      closed,
      level: ed.level,
      wallH: resolveWallHeight(ed.wallHeight),
      withOutline: false,
    });
    let meshCount = 0;
    ghost.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      meshCount += 1;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const mat of mats) {
        if (!(mat instanceof THREE.MeshStandardMaterial)) continue;
        mat.transparent = true;
        mat.opacity = WALL_GHOST_OPACITY;
        mat.depthWrite = false;
      }
      o.castShadow = false;
      o.receiveShadow = false;
      o.renderOrder = 2;
    });
    if (meshCount === 0) {
      ghost.traverse((o) => {
        if (!(o instanceof THREE.Mesh)) return;
        o.geometry.dispose();
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        for (const mat of mats) mat.dispose();
      });
      return;
    }
    ghost.name = 'wall-ghost';
    ctx.scene.add(ghost);
    this.wallGhost = ghost;
  }

  private disposeWallGhost(): void {
    const ghost = this.wallGhost;
    if (!ghost) return;
    ghost.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      o.geometry.dispose();
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const mat of mats) mat.dispose();
    });
    this.ctx?.scene.remove(ghost);
    this.wallGhost = null;
  }

  /* ---- 矩形：两对角点 → 闭环 4 段墙 + 楼板 / 天花板 ---- */
  private clickRectangle(raw: Point2D): void {
    const sp = snapPoint(raw, this.rectStart);
    if (!this.rectStart) {
      this.rectStart = sp;
      this.pts = [sp];
      this.hover = sp;
      this.renderPreview();
      return;
    }
    const a = this.rectStart;
    const b = sp;
    if (Math.abs(b.x - a.x) < 0.2 || Math.abs(b.z - a.z) < 0.2) {
      useUiStore.getState().showToast('矩形太小，请点击更远的对角点');
      return;
    }
    const corners: Point2D[] = [
      { x: a.x, z: a.z },
      { x: b.x, z: a.z },
      { x: b.x, z: b.z },
      { x: a.x, z: b.z },
    ];
    const created = useSceneStore.getState().addWallChain(corners, true);
    this.reset();
    if (created.length > 0) {
      pushHistory('建墙（矩形）');
      useUiStore.getState().showToast('已生成房间（4 段墙 + 地板 + 天花板）');
    }
  }

  /* ---- 多边形：连续点击；≥3 点后点回起点 0.8m 内闭合 ---- */
  private clickPolygon(raw: Point2D): void {
    const last = this.pts.length > 0 ? this.pts[this.pts.length - 1] : null;
    const sp = snapPoint(raw, last);
    if (this.pts.length >= 3 && dist2(this.pts[0], sp) < 0.8) {
      const created = useSceneStore.getState().addWallChain(this.pts.slice(), true);
      this.reset();
      if (created.length > 0) {
        pushHistory('建墙（多边形）');
        useUiStore.getState().showToast('多边形已闭合（墙 + 地板 + 天花板）');
      }
      return;
    }
    if (last && dist2(last, sp) < 0.05) return;
    this.pts.push(sp);
    this.hover = sp;
    this.renderPreview();
  }

  /* ---- 直墙：两点一段；端点与已有墙相接时由 store 自动串联斜接 ---- */
  private clickWalls(raw: Point2D): void {
    const from = this.pts.length > 0 ? this.pts[0] : null;
    const sp = snapPoint(raw, from);
    if (!this.pts.length) {
      this.pts.push(sp);
      this.hover = sp;
      this.renderPreview();
      return;
    }
    const a = this.pts[0];
    if (dist2(a, sp) < 0.2) {
      useUiStore.getState().showToast('墙长太短');
      return;
    }
    const created = useSceneStore.getState().addWallChain([a, sp], false);
    this.reset();
    if (created.length > 0) pushHistory('建墙');
  }

  /* ---- 圆弧：起点 A → 终点 C（定弦）→ 弦任一侧点 P（定弧） ---- */
  private clickArc(raw: Point2D): void {
    const mode = useEditorStore.getState().toolOptions.wallMode;
    if (mode !== 'arc') return;
    if (this.pts.length === 0) {
      this.pts.push(snapPoint(raw, null));
      this.hover = this.pts[0];
      this.renderPreview();
      return;
    }
    if (this.pts.length === 1) {
      const sp = snapPoint(raw, this.pts[0]);
      if (dist2(this.pts[0], sp) < 0.2) {
        useUiStore.getState().showToast('弦太短，请点击更远的终点');
        return;
      }
      this.pts.push(sp);
      this.hover = sp;
      this.renderPreview();
      useUiStore.getState().showToast('弦已确定，现在在弦的任一侧点一下决定弧的凸向');
      return;
    }
    const A = this.pts[0];
    const C = this.pts[1];
    const P = snapPoint(raw, C);
    if (dist2(P, A) < 0.1 || dist2(P, C) < 0.1) {
      useUiStore.getState().showToast('第三点离弦端点太近，请点在弦的一侧');
      return;
    }
    const arcPts = computeArcPoints(A, P, C, ARC_SEGS);
    const isStraight = arcPts.length <= 2;
    const created = useSceneStore.getState().addWallChain(arcPts, false);
    this.reset();
    if (created.length > 0) {
      pushHistory(isStraight ? '建墙（直墙）' : '建墙（圆弧）');
      useUiStore
        .getState()
        .showToast(isStraight ? '三点共线，已生成直墙' : `已生成圆弧墙（${ARC_SEGS} 段）`);
    }
  }
}
