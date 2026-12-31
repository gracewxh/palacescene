/**
 * 程序化辫状河工具（RiverTool）：
 * 按住左键在地形上拖出走廊中心线，松开按单一高度函数雕刻浅槽、出露砾石坝与分汊水面；
 * 单击已有河流则选中，右侧检查器可调河宽 / 河深 / 落差 / 砾石坝幅度 / 蜿蜒 / 沙坝拉长比。
 */
import * as THREE from 'three';
import { BaseTool } from './BaseTool';
import type { ToolPointerEvent } from './types';
import { raycastGroundPoint, raycasterFromEvent } from './raycast';
import { useWaterStore } from '../pascalWater/waterStore';
import { useEditorStore } from '../store/useEditorStore';
import { useUiStore } from '../ui/uiStore';
import { pushHistory } from '../history/historyStore';

import type { Point2 } from '../pascalWater/types';
const randomRiverSeed = (): number => Math.floor(Math.random() * 999999);
const resampleCenterline = (pts: readonly (readonly [number, number])[], step: number): [number, number][] => {
  const out: [number, number][] = [];
  for (let i = 0; i < pts.length - 1; i += 1) {
    const [ax, az] = pts[i]!;
    const [bx, bz] = pts[i + 1]!;
    const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / step));
    for (let k = 0; k < n; k += 1) out.push([ax + (bx - ax) * k / n, az + (bz - az) * k / n]);
  }
  const last = pts[pts.length - 1]!;
  out.push([last[0], last[1]]);
  return out;
};

const PREVIEW_COLOR = 0xf59e0b;

export class RiverTool extends BaseTool {
  readonly id = 'river' as const;
  override readonly grabsOrbit = true;
  protected readonly cursor = 'crosshair';
  protected readonly hintText =
    '冰川河谷原版河流：按住左键在地形上拖动画出河道（起点为上游）· 单击已有河流可选中 · 仅生成河流不含山体 · 右侧菜单调河宽 / 河深 / 砾石坝';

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
      pushHistory('创建冰川河谷河流');
      useUiStore.getState().showToast('已按原版冰川河谷方法在你画的位置建河：右侧菜单可调河宽 / 河深 / 砾石坝；光照与昼夜跟随原场景环境');
    }
  }

  private pickRiver(event: ToolPointerEvent): string | null {
    if (!this.ctx) return null;
    // 冰川河谷河流挂在独立根组，需与旧水体根一起拾取
    const roots: THREE.Object3D[] = [];
    for (const name of ['pascal-water', 'glacial-river-root']) {
      const root = this.ctx.scene.getObjectByName(name);
      if (root) roots.push(root);
    }
    const raycaster = raycasterFromEvent(this.ctx, event);
    if (roots.length === 0 || !raycaster) return null;
    this.ctx.scene.updateMatrixWorld(true);
    const hits = raycaster.intersectObjects(roots, true);
    for (const hit of hits) {
      let cur: THREE.Object3D | null = hit.object;
      while (cur) {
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
    const curved = resampleCenterline(this.points, 0.8);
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
