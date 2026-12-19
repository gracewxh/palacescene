/**
 * 自然物工具（NatureTool）：树 / 草 / 花共用一套实现，按构造参数区分。
 *
 * - tree：点击地面种一棵树（吸附后落点）；
 * - grass / flower：按住左键拖动成片种植（沿路径按 0.35m 间距 + 随机抖动撒点）；
 * - 模型文件名来自 editor store 的 toolOptions.natureModels（Nature 面板导入 .glb 后写入）。
 * 一次点击 / 一整笔拖动只落一步撤销历史。
 */
import type { Point2D } from '../types';
import type { ToolName } from '../types';
import { BaseTool } from './BaseTool';
import type { ToolPointerEvent } from './types';
import { raycastGroundPoint } from './raycast';
import { snapPoint } from './snap';
import { useEditorStore } from '../store/useEditorStore';
import { useSceneStore } from '../scene/sceneStore';
import { pushHistory } from '../history/historyStore';

export type NatureKind = 'tree' | 'grass' | 'flower';

/** 草丛 / 花丛撒点间距（米） */
export const FLORA_SPACING = 0.35;

export class NatureTool extends BaseTool {
  readonly id: ToolName;
  override readonly grabsOrbit: boolean;
  protected readonly cursor = 'crosshair';
  protected readonly hintText: string;

  private readonly kind: NatureKind;
  private planting = false;
  private planted = 0;
  private lastX = 0;
  private lastZ = 0;
  private hasLast = false;

  constructor(kind: NatureKind) {
    super();
    this.kind = kind;
    this.id = kind;
    this.grabsOrbit = kind !== 'tree';
    this.hintText =
      kind === 'tree'
        ? '种树：点击地面放置 · Nature 面板可导入 / 切换本地 .glb 模型 · ESC 回到选择工具'
        : `${
            kind === 'grass' ? '种草' : '种花'
          }：按住左键在地面拖动成片种植 · Nature 面板可导入本地 .glb 模型 · ESC 回到选择工具`;
  }

  protected override onDeactivate(): void {
    this.endStroke(true);
    this.endPointer();
  }

  onPointerDown(event: ToolPointerEvent): void {
    if (event.button !== undefined && event.button !== 0) return;
    this.beginPointer(event);
    if (!this.ctx || this.kind === 'tree') return;
    const p = raycastGroundPoint(this.ctx, event);
    if (!p) return;
    this.planting = true;
    this.planted = 0;
    this.hasLast = false;
    this.sow(p.x, p.z);
    this.lastX = p.x;
    this.lastZ = p.z;
    this.hasLast = true;
  }

  onPointerMove(event: ToolPointerEvent): void {
    if (!this.ctx) return;
    if (this.kind === 'tree' || !this.planting) return;
    const p = raycastGroundPoint(this.ctx, event);
    if (!p) return;
    if (this.hasLast && Math.hypot(p.x - this.lastX, p.z - this.lastZ) < FLORA_SPACING) {
      return;
    }
    this.sow(p.x, p.z);
    this.lastX = p.x;
    this.lastZ = p.z;
    this.hasLast = true;
  }

  onPointerUp(event: ToolPointerEvent): void {
    const click = this.isClick(event);
    this.endPointer();
    if (!this.ctx) return;

    if (this.kind === 'tree') {
      if (!click) return;
      const p = raycastGroundPoint(this.ctx, event);
      if (!p) return;
      const raw: Point2D = { x: p.x, z: p.z };
      const sp = snapPoint(raw, null);
      const ed = useEditorStore.getState();
      const rec = useSceneStore
        .getState()
        .addTree(sp.x, sp.z, ed.toolOptions.natureModels.tree, ed.level);
      ed.setSelection({ kind: 'tree', id: rec.id });
      pushHistory('种树');
      return;
    }
    if (event.button !== undefined && event.button !== 0) return;
    this.endStroke(true);
  }

  override onPointerLeave(): void {
    this.endStroke(true);
  }

  /** 在当前落点附近撒一簇草 / 花（带随机抖动与尺度变化） */
  private sow(x: number, z: number): void {
    if (!this.ctx) return;
    const ed = useEditorStore.getState();
    const store = useSceneStore.getState();
    const jx = x + (Math.random() - 0.5) * 0.4;
    const jz = z + (Math.random() - 0.5) * 0.4;
    const y = store.surfaceY(jx, jz, ed.level);
    store.addFlora(this.kind === 'flower' ? 'flower' : 'grass', jx, jz, {
      y,
      ry: Math.random() * Math.PI * 2,
      s: 0.8 + Math.random() * 0.5,
      fileName:
        this.kind === 'flower'
          ? ed.toolOptions.natureModels.flower
          : ed.toolOptions.natureModels.grass,
      level: ed.level,
    });
    this.planted += 1;
  }

  private endStroke(commit: boolean): void {
    if (!this.planting) return;
    this.planting = false;
    const count = this.planted;
    this.planted = 0;
    this.hasLast = false;
    if (commit && count > 0) pushHistory(this.kind === 'flower' ? '种花' : '种草');
  }
}
