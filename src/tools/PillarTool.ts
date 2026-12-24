/**
 * 支柱工具（PillarTool）：点击地面放置一根当前层高的支柱；
 * 原地（0.2m 内）重复点击会选中已有支柱而不是叠一根新的。
 */
import * as THREE from 'three';
import type { Point2D } from '../types';
import { BaseTool } from './BaseTool';
import type { ToolPointerEvent } from './types';
import { createGroundHeightSampler, raycastGroundPoint } from './raycast';
import { snapPoint } from './snap';
import { useEditorStore } from '../store/useEditorStore';
import { useSceneStore } from '../scene/sceneStore';
import { pushHistory } from '../history/historyStore';
import { resolveWallHeight } from '../builders/shared';
import { PILLAR_SIZE_DEFAULT, pillarBaseY, pillarTopY } from '../builders/pillarBuilder';

const PREVIEW_COLOR = 0xf59e0b;

export class PillarTool extends BaseTool {
  readonly id = 'pillar' as const;
  protected readonly cursor = 'crosshair';
  protected readonly hintText =
    '支柱：点击地面放置（当前层高）· 原地重点选中已有支柱 · 右侧可调粗细和颜色';

  /** 悬停预览柱身（橙色半透明方块，原版 pillarPreview） */
  private preview: THREE.Mesh | null = null;
  private previewGeo: THREE.BoxGeometry | null = null;
  private previewMat: THREE.MeshBasicMaterial | null = null;

  protected override onDeactivate(): void {
    this.removePreview();
    this.endPointer();
  }

  dispose(): void {
    this.removePreview();
    super.dispose();
  }

  onPointerDown(event: ToolPointerEvent): void {
    if (event.button !== undefined && event.button !== 0) return;
    this.beginPointer(event);
  }

  onPointerMove(event: ToolPointerEvent): void {
    if (!this.ctx) return;
    const p = raycastGroundPoint(this.ctx, event);
    if (!p) {
      this.hidePreview();
      return;
    }
    const raw: Point2D = { x: p.x, z: p.z };
    const sp = snapPoint(raw, null);
    const ed = useEditorStore.getState();
    const wallH = resolveWallHeight(ed.wallHeight);
    const groundAt = createGroundHeightSampler();
    // 柱脚贴地（1 层跟地形，2 层+ 踩楼板面 +0.02），柱顶到天花板下 3cm
    const baseY = pillarBaseY(ed.level, sp.x, sp.z, wallH, groundAt);
    const topY = pillarTopY(ed.level, wallH);
    const h = Math.max(0.05, topY - baseY);
    const mesh = this.ensurePreview();
    mesh.scale.set(PILLAR_SIZE_DEFAULT, h, PILLAR_SIZE_DEFAULT);
    mesh.position.set(sp.x, baseY + h / 2, sp.z);
    mesh.visible = true;
  }

  override onPointerLeave(): void {
    this.hidePreview();
  }

  private ensurePreview(): THREE.Mesh {
    if (this.preview) return this.preview;
    const geo = new THREE.BoxGeometry(1, 1, 1);
    const mat = new THREE.MeshBasicMaterial({
      color: PREVIEW_COLOR,
      transparent: true,
      opacity: 0.35,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = 'pillar-preview';
    mesh.renderOrder = 3;
    mesh.visible = false;
    this.ctx?.scene.add(mesh);
    this.preview = mesh;
    this.previewGeo = geo;
    this.previewMat = mat;
    return mesh;
  }

  private hidePreview(): void {
    if (this.preview) this.preview.visible = false;
  }

  private removePreview(): void {
    if (this.preview) {
      this.ctx?.scene.remove(this.preview);
      this.preview = null;
    }
    this.previewGeo?.dispose();
    this.previewGeo = null;
    this.previewMat?.dispose();
    this.previewMat = null;
  }

  onPointerUp(event: ToolPointerEvent): void {
    const click = this.isClick(event);
    this.endPointer();
    if (!click || !this.ctx) return;
    const p = raycastGroundPoint(this.ctx, event);
    if (!p) return;

    const raw: Point2D = { x: p.x, z: p.z };
    const sp = snapPoint(raw, null);
    const ed = useEditorStore.getState();
    const store = useSceneStore.getState();

    const existing = store.pillars.find(
      (q) => q.level === ed.level && Math.hypot(q.x - sp.x, q.z - sp.z) < 0.2,
    );
    if (existing) {
      ed.setSelection({ kind: 'pillar', id: existing.id });
      return;
    }

    const rec = store.addPillar({ x: sp.x, z: sp.z, level: ed.level });
    ed.setSelection({ kind: 'pillar', id: rec.id });
    pushHistory('放支柱');
  }
}
