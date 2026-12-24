/**
 * 屋顶 / 屋架放置基类（FrameTool）：
 * - 光标在某个房间（楼板多边形）内 → 一次点击按房间包围盒自动生成（+墙厚余量）；
 * - 空地 → 点击两次框出范围（至少 0.6 × 0.6 m）。
 *
 * 屋顶与屋架共用同一副骨架：同一房间 / 同一范围已经有「对家」时，自动拷贝形式 / 坡度 /
 * 出檐 / 收头等几何参数，保证瓦面与椽檩不错位。同一房间重复放置会选中已有对象。
 */
import * as THREE from 'three';
import type { Point2D } from '../types';
import { BaseTool } from './BaseTool';
import type { ToolPointerEvent } from './types';
import { createGroundHeightSampler, projectToScreen, raycastGroundPoint } from './raycast';
import { snapPoint } from './snap';
import { useEditorStore } from '../store/useEditorStore';
import { useSceneStore, type RoofRec, type TrussRec } from '../scene/sceneStore';
import { WALL_T } from '../builders/wallBuilder';
import { levelBaseY, resolveWallHeight } from '../builders/shared';
import { pushHistory } from '../history/historyStore';

/** 屋顶 / 屋架 3D 幽灵预览透明度 */
const FRAME_GHOST_OPACITY = 0.42;

interface RoomFrame {
  cx: number;
  cz: number;
  w: number;
  d: number;
}

interface FrameGeomPatch {
  type?: RoofRec['type'];
  pitch?: number;
  overhang?: number;
  endStyle?: RoofRec['endStyle'];
  thick?: number;
  rafterGap?: number;
}

function roomAt(x: number, z: number, level: number): RoomFrame | null {
  const slabs = useSceneStore.getState().slabs;
  for (const slab of slabs) {
    if (slab.level !== level) continue;
    const pts = slab.polygonPts;
    if (pts.length < 3) continue;
    if (!pointInPolygon(x, z, pts)) continue;
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const p of pts) {
      minX = Math.min(minX, p.x);
      maxX = Math.max(maxX, p.x);
      minZ = Math.min(minZ, p.z);
      maxZ = Math.max(maxZ, p.z);
    }
    return {
      cx: (minX + maxX) / 2,
      cz: (minZ + maxZ) / 2,
      w: maxX - minX + WALL_T,
      d: maxZ - minZ + WALL_T,
    };
  }
  return null;
}

/** 射线法判断点是否在多边形内（XZ 平面） */
export function pointInPolygon(x: number, z: number, pts: readonly Point2D[]): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i, i += 1) {
    const xi = pts[i].x;
    const zi = pts[i].z;
    const xj = pts[j].x;
    const zj = pts[j].z;
    const intersect = zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function sameFrame(
  o: { level: number; cx: number; cz: number; w: number; d: number },
  level: number,
  cx: number,
  cz: number,
  w: number,
  d: number,
): boolean {
  return (
    o.level === level &&
    Math.abs(o.cx - cx) < 0.05 &&
    Math.abs(o.cz - cz) < 0.05 &&
    Math.abs(o.w - w) < 0.05 &&
    Math.abs(o.d - d) < 0.05
  );
}

/** 从对家（屋架 / 屋顶）提取可共享的几何参数（只取对方确实拥有的字段） */
function geomPatchFrom(mate: RoofRec | TrussRec | null): FrameGeomPatch {
  if (!mate) return {};
  const patch: FrameGeomPatch = {
    type: mate.type,
    pitch: mate.pitch,
    overhang: mate.overhang,
    endStyle: mate.endStyle,
  };
  if ('thick' in mate && typeof mate.thick === 'number') patch.thick = mate.thick;
  if ('rafterGap' in mate && typeof mate.rafterGap === 'number') patch.rafterGap = mate.rafterGap;
  return patch;
}

export abstract class FrameTool extends BaseTool {
  protected abstract readonly kind: 'roof' | 'truss';
  protected abstract readonly frameName: string;
  protected readonly cursor = 'crosshair';

  private rectStart: Point2D | null = null;
  /** 悬停的 3D 半透明屋顶 / 屋架幽灵 */
  private frameGhost: THREE.Object3D | null = null;

  protected override onDeactivate(): void {
    this.rectStart = null;
    this.disposeFrameGhost();
    this.ctx?.overlay?.resetPreviews();
    this.endPointer();
  }

  onPointerDown(event: ToolPointerEvent): void {
    if (event.button !== undefined && event.button !== 0) return;
    this.beginPointer(event);
  }

  onPointerMove(event: ToolPointerEvent): void {
    // 悬停预览（对应原版屋顶 / 屋架 pointermove）：
    // - 光标在房间内 → 橙色轮廓框住整个房间并标尺寸；
    // - 空地上未落点 → 只显示落点球；已落首点 → 矩形范围预览 + 「宽 × 深 m」标签
    if (!this.ctx) return;
    const overlay = this.ctx.overlay;
    if (!overlay) return;
    const p = raycastGroundPoint(this.ctx, event);
    if (!p) {
      this.disposeFrameGhost();
      overlay.resetPreviews();
      return;
    }
    const ed = useEditorStore.getState();
    const level = ed.level;
    const wallH = resolveWallHeight(ed.wallHeight);
    const eaveY = levelBaseY(level, wallH) + wallH;
    const groundY = createGroundHeightSampler();
    const room = roomAt(p.x, p.z, level);
    if (room) {
      const x0 = room.cx - room.w / 2;
      const x1 = room.cx + room.w / 2;
      const z0 = room.cz - room.d / 2;
      const z1 = room.cz + room.d / 2;
      overlay.setPreviewDot(null);
      overlay.setPreviewPoints(
        [
          { x: x0, z: z0 },
          { x: x1, z: z0 },
          { x: x1, z: z1 },
          { x: x0, z: z1 },
          { x: x0, z: z0 },
        ],
        groundY,
      );
      // 3D 幽灵：按房间 + 对家（如有）参数生成，和点击后的成品一致
      const mateList =
        this.kind === 'roof' ? useSceneStore.getState().trusses : useSceneStore.getState().roofs;
      const roomMate =
        mateList.find((r) => sameFrame(r, level, room.cx, room.cz, room.w, room.d)) ?? null;
      this.setFrameGhost(room.cx, room.cz, room.w, room.d, level, eaveY, roomMate);
      const screen = projectToScreen(this.ctx, room.cx, eaveY + 0.6, room.cz);
      if (screen) {
        overlay.showMeasure(`${room.w.toFixed(2)} × ${room.d.toFixed(2)} m`, screen.x, screen.y);
      } else {
        overlay.hideMeasure();
      }
      return;
    }
    const sp = snapPoint({ x: p.x, z: p.z }, this.rectStart);
    overlay.setPreviewDot(sp, groundY);
    if (!this.rectStart) {
      overlay.setPreviewPoints([], groundY);
      overlay.hideMeasure();
      this.disposeFrameGhost();
      return;
    }
    const a = this.rectStart;
    const w = Math.abs(sp.x - a.x);
    const d = Math.abs(sp.z - a.z);
    overlay.setPreviewPoints([a, { x: sp.x, z: a.z }, sp, { x: a.x, z: sp.z }, a], groundY);
    if (w >= 0.4 && d >= 0.4) {
      const cx = (a.x + sp.x) / 2;
      const cz = (a.z + sp.z) / 2;
      const mateList =
        this.kind === 'roof' ? useSceneStore.getState().trusses : useSceneStore.getState().roofs;
      const rectMate = mateList.find((r) => sameFrame(r, level, cx, cz, w, d)) ?? null;
      this.setFrameGhost(cx, cz, w, d, level, eaveY, rectMate);
      const screen = projectToScreen(this.ctx, cx, eaveY + 0.6, cz);
      if (screen) {
        overlay.showMeasure(`${w.toFixed(2)} × ${d.toFixed(2)} m`, screen.x, screen.y);
      } else {
        overlay.hideMeasure();
      }
    } else {
      this.disposeFrameGhost();
      overlay.hideMeasure();
    }
  }

  override onPointerLeave(): void {
    this.disposeFrameGhost();
    this.ctx?.overlay?.resetPreviews();
  }

  onPointerUp(event: ToolPointerEvent): void {
    const click = this.isClick(event);
    this.endPointer();
    if (!click || !this.ctx) return;
    const p = raycastGroundPoint(this.ctx, event);
    if (!p) return;

    const ed = useEditorStore.getState();
    const store = useSceneStore.getState();
    const level = ed.level;
    const wallH = resolveWallHeight(ed.wallHeight);
    const eaveY = levelBaseY(level, wallH) + wallH;

    const room = roomAt(p.x, p.z, level);
    if (room) {
      this.rectStart = null;
      // 同一房间已有同类构件：选中已有的，不叠一层
      const dupList = this.kind === 'roof' ? store.roofs : store.trusses;
      const dup = dupList.find((r) => sameFrame(r, level, room.cx, room.cz, room.w, room.d));
      if (dup) {
        this.disposeFrameGhost();
        this.ctx.overlay?.resetPreviews();
        ed.setSelection({ kind: this.kind, id: dup.id });
        return;
      }
      const mateList = this.kind === 'roof' ? store.trusses : store.roofs;
      const mate =
        mateList.find((r) => sameFrame(r, level, room.cx, room.cz, room.w, room.d)) ?? null;
      const rec = this.place(room.cx, room.cz, room.w, room.d, level, eaveY, mate);
      this.disposeFrameGhost();
      this.ctx.overlay?.resetPreviews();
      ed.setSelection({ kind: this.kind, id: rec.id });
      pushHistory(this.kind === 'roof' ? '放屋顶' : '放屋架');
      return;
    }

    const sp = snapPoint({ x: p.x, z: p.z }, this.rectStart);
    if (!this.rectStart) {
      this.rectStart = sp;
      return;
    }
    const a = this.rectStart;
    const w = Math.abs(sp.x - a.x);
    const d = Math.abs(sp.z - a.z);
    if (w < 0.6 || d < 0.6) {
      this.rectStart = null;
      this.disposeFrameGhost();
      this.ctx.overlay?.resetPreviews();
      return;
    }
    const cx = (a.x + sp.x) / 2;
    const cz = (a.z + sp.z) / 2;
    this.rectStart = null;
    const mateList = this.kind === 'roof' ? store.trusses : store.roofs;
    const mate = mateList.find((r) => sameFrame(r, level, cx, cz, w, d)) ?? null;
    const rec = this.place(cx, cz, w, d, level, eaveY, mate);
    this.disposeFrameGhost();
    this.ctx.overlay?.resetPreviews();
    ed.setSelection({ kind: this.kind, id: rec.id });
    pushHistory(this.kind === 'roof' ? '放屋顶' : '放屋架');
  }

  protected abstract place(
    cx: number,
    cz: number,
    w: number,
    d: number,
    level: number,
    eaveY: number,
    mate: RoofRec | TrussRec | null,
  ): RoofRec | TrussRec;

  /** 按与 place 相同的参数规则生成 3D 预览对象（不写入 store） */
  protected abstract makePreview(
    cx: number,
    cz: number,
    w: number,
    d: number,
    level: number,
    eaveY: number,
    mate: RoofRec | TrussRec | null,
  ): THREE.Object3D;

  /** 重建半透明 3D 幽灵预览（材质替换为透明、不投影、不写深度） */
  private setFrameGhost(
    cx: number,
    cz: number,
    w: number,
    d: number,
    level: number,
    eaveY: number,
    mate: RoofRec | TrussRec | null,
  ): void {
    this.disposeFrameGhost();
    const ctx = this.ctx;
    if (!ctx) return;
    const ghost = this.makePreview(cx, cz, w, d, level, eaveY, mate);
    ghost.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const mat of mats) {
        if (!mat) continue;
        mat.transparent = true;
        mat.opacity = FRAME_GHOST_OPACITY;
        mat.depthWrite = false;
      }
      o.castShadow = false;
      o.receiveShadow = false;
      o.renderOrder = 2;
    });
    ghost.name = `${this.kind}-ghost`;
    ctx.scene.add(ghost);
    this.frameGhost = ghost;
  }

  private disposeFrameGhost(): void {
    const ghost = this.frameGhost;
    if (!ghost) return;
    ghost.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      o.geometry.dispose();
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const mat of mats) mat.dispose();
    });
    this.ctx?.scene.remove(ghost);
    this.frameGhost = null;
  }
}

export { geomPatchFrom };
