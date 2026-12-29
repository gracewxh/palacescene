/**
 * Pascal 河流工具（RiverTool）：
 * 按住左键在地形上拖出中心线，松开按纵坡阶梯开挖河床、生成分级水面与落水击石；
 * 单击已有河流则选中，右侧检查器可调河宽 / 河深 / 落差 / 跌水级数 / 岩石 / 水花。
 */
import * as THREE from 'three';
import { BaseTool } from './BaseTool';
import type { ToolPointerEvent } from './types';
import { raycastGroundPoint, raycasterFromEvent } from './raycast';
import { useWaterStore } from '../pascalWater/waterStore';
import { meanderCenterline, randomRiverSeed } from '../pascalWater/riverRoute';
import { useEditorStore } from '../store/useEditorStore';
import { useUiStore } from '../ui/uiStore';
import { pushHistory } from '../history/historyStore';
import type { Point2 } from '../pascalWater/types';

const PREVIEW_COLOR = 0xf59e0b;

export class RiverTool extends BaseTool {
  readonly id = 'river' as const;
  override readonly grabsOrbit = true;
  protected readonly cursor = 'crosshair';
  protected readonly hintText =
    'Pascal 河流：按住左键拖动画河道（起点为上游）· 自动生成高度差跌坎与落水击石 · 单击河道选中调参 · ESC 回到选择工具';

  private drawing = false;
  private points: Point2[] = [];
  private seed = 0;
  private preview: THREE.Line | null = null;

  protected override onDeactivate(): void {
    this.clearPreview();
    this.drawing = false;
    this.points = [];
  }

  onPointerDown(event: ToolPointerEvent): void {
    if (event.button !== undefined && event.button !== 0) return;
    this.beginPointer(event);
    if (!this.ctx || useEditorStore.getState().level !== 1) return;
    const p = raycastGroundPoint(this.ctx, event);
    if (!p) return;
    this.drawing = true;
    this.seed = randomRiverSeed();
    this.points = [[p.x, p.z]];
    this.updatePreview();
  }

  onPointerMove(event: ToolPointerEvent): void {
    if (!this.drawing || !this.ctx) return;
    const p = raycastGroundPoint(this.ctx, event);
    if (!p) return;
    const last = this.points[this.points.length - 1];
    if (last && Math.hypot(p.x - last[0], p.z - last[1]) < 0.5) return;
    this.points.push([p.x, p.z]);
    this.updatePreview();
  }

  onPointerUp(event: ToolPointerEvent): void {
    if (event.button !== undefined && event.button !== 0) return;
    const click = this.isClick(event);
    this.endPointer();
    if (!this.drawing) return;
    this.drawing = false;
    this.clearPreview();
    const points = this.points;
    this.points = [];
    if (click && points.length <= 1) {
      const hit = this.pickRiver(event);
      if (hit) {
        useWaterStore.getState().selectWater({ kind: 'river', id: hit });
        return;
      }
    }
    let total = 0;
    for (let i = 1; i < points.length; i += 1) {
      const a = points[i - 1]!;
      const b = points[i]!;
      total += Math.hypot(b[0] - a[0], b[1] - a[1]);
    }
    if (points.length < 2 || total < 2.5) {
      useUiStore.getState().showToast('河流太短：请按住左键在地形上拖出一条河道（起点为上游）');
      return;
    }
    const id = useWaterStore.getState().addRiver(points, { randomSeed: this.seed });
    if (id) {
      pushHistory('创建 Pascal 河流');
      useUiStore.getState().showToast('已创建河流：右侧检查器可调河宽 / 落差 / 跌水级数 / 击石水花');
    }
  }

  private pickRiver(event: ToolPointerEvent): string | null {
    const root = this.ctx?.scene.getObjectByName('pascal-water');
    const raycaster = this.ctx ? raycasterFromEvent(this.ctx, event) : null;
    if (!root || !raycaster) return null;
    this.ctx?.scene.updateMatrixWorld(true);
    const hits = raycaster.intersectObjects([root], true);
    for (const hit of hits) {
      let cur: THREE.Object3D | null = hit.object;
      while (cur && cur !== root.parent) {
        if (cur.userData['waterKind'] === 'river' && typeof cur.userData['waterId'] === 'string') {
          return cur.userData['waterId'] as string;
        }
        cur = cur.parent;
      }
    }
    return null;
  }

  private updatePreview(): void {
    if (!this.ctx || this.points.length < 2) return;
    this.clearPreview();
    const curved = meanderCenterline(this.points, {
      curvature: 0.55,
      width: 4.2,
      seed: this.seed,
    });
    const geo = new THREE.BufferGeometry().setFromPoints(
      curved.map(([x, z]) => new THREE.Vector3(x, 0.18, z)),
    );
    const mat = new THREE.LineBasicMaterial({ color: PREVIEW_COLOR });
    const line = new THREE.Line(geo, mat);
    line.name = 'river-tool-preview';
    line.raycast = () => undefined;
    this.ctx.scene.add(line);
    this.preview = line;
  }

  private clearPreview(): void {
    if (!this.preview) return;
    this.preview.parent?.remove(this.preview);
    this.preview.geometry.dispose();
    (this.preview.material as THREE.Material).dispose();
    this.preview = null;
  }
}
