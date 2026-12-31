/**
 * 地形工具（TerrainTool）：按住左键拖动雕刻地形（仅 1 层可用）。
 * 模式（raise / lower / flatten / smooth）与笔刷半径 / 强度来自 editor store 的 toolOptions。
 * 一笔（按下 → 抬起）只在几何实际发生变化时落一步撤销历史。
 */
import type * as THREE from 'three';
import { BaseTool } from './BaseTool';
import type { ToolPointerEvent } from './types';
import { raycastGroundPoint } from './raycast';
import { useEditorStore } from '../store/useEditorStore';
import { useSceneStore } from '../scene/sceneStore';
import { heightsChanged, readTerrainHeights, sculptTerrain, snapshotHeights } from '../builders/terrainBuilder';
import { useWaterStore } from '../pascalWater/waterStore';
import { useRiverSculptStore } from '../river/sculptSession';
import { pushHistory } from '../history/historyStore';

export class TerrainTool extends BaseTool {
  readonly id = 'terrain' as const;
  override readonly grabsOrbit = true;
  protected readonly cursor = 'crosshair';
  protected readonly hintText =
    '地形雕刻：按住左键拖动 · 左侧切换 抬高 / 下压 / 平整 / 平滑 与笔刷半径 / 强度 · 仅 1 层可用';

  private geo: THREE.BufferGeometry | null = null;
  private snapshot: Float32Array | null = null;
  /** 起笔时未叠加河流 / 人工湖开挖的基础高度图 */
  private baseSnapshot: Float32Array | null = null;
  private sculpting = false;

  protected override onDeactivate(): void {
    this.endStroke(true);
    this.endPointer();
  }

  onPointerDown(event: ToolPointerEvent): void {
    if (event.button !== undefined && event.button !== 0) return;
    this.beginPointer(event);
    if (!this.ctx) return;
    if (useEditorStore.getState().level !== 1) return; // 地形雕刻仅 1 层可用
    const mesh = useSceneStore.getState().terrainMesh;
    if (!mesh) return;
    const p = raycastGroundPoint(this.ctx, event);
    if (!p) return;

    this.geo = mesh.geometry;
    this.snapshot = snapshotHeights(this.geo);
    this.baseSnapshot = useWaterStore.getState().baseTerrainHeights
      ? Float32Array.from(useWaterStore.getState().baseTerrainHeights!)
      : null;
    this.sculpting = true;
    this.applySculpt(p.x, p.z);
  }

  onPointerMove(event: ToolPointerEvent): void {
    if (!this.sculpting || !this.ctx) return;
    const p = raycastGroundPoint(this.ctx, event);
    if (p) this.applySculpt(p.x, p.z);
  }

  onPointerUp(event: ToolPointerEvent): void {
    if (event.button !== undefined && event.button !== 0) return;
    this.endStroke(true);
    this.endPointer();
  }

  private applySculpt(x: number, z: number): void {
    if (!this.geo) return;
    const opts = useEditorStore.getState().toolOptions;
    sculptTerrain(this.geo, { x, z }, opts.terrainMode, {
      radius: opts.terrainRadius,
      strength: opts.terrainStrength,
    });
  }

  private endStroke(commit: boolean): void {
    const geo = this.geo;
    const snap = this.snapshot;
    const baseSnap = this.baseSnapshot;
    const wasSculpting = this.sculpting;
    this.sculpting = false;
    this.geo = null;
    this.snapshot = null;
    this.baseSnapshot = null;
    if (!geo || !snap || !wasSculpting) return;
    if (heightsChanged(geo, snap)) {
      geo.computeBoundingSphere();
      geo.computeBoundingBox();
      // 把「显示高度增量」回写到基础高度，再由 waterStore 重算河流河谷与人工湖坑，
      // 保证雕刻不重复叠加开挖深度（undoPoolExcavation 的等价通用做法）
      const displayAfter = readTerrainHeights(geo);
      const nextBase =
        baseSnap && baseSnap.length === displayAfter.length
          ? Float32Array.from(baseSnap, (v, i) => v + (displayAfter[i]! - snap[i]!))
          : displayAfter;
      useWaterStore.getState().setTerrainHeights(nextBase);
      // 河流雕刻会话：按雕刻前后高度差刷新自动水位与卵石范围
      useRiverSculptStore.getState().refresh();
      if (commit) pushHistory('雕刻地形');
    }
  }
}
