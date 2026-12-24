/**
 * 测量工具（MeasureTool）：点击两个地面点测量水平距离（世界 XZ 距离，取点处贴地 +0.05m）。
 *
 * - 两次点击之间显示虚线预览；
 * - 第二次点击落地为橙色实线，并把结果写入 editor store 的 measure（{ from, to, distance }）；
 * - 离开工具 / 重新开始测量时清理上一次的线与结果。
 */
import * as THREE from 'three';
import { BaseTool } from './BaseTool';
import type { ToolPointerEvent } from './types';
import { raycastGroundPoint } from './raycast';
import { useEditorStore } from '../store/useEditorStore';

const MEASURE_COLOR = 0xf59e0b;

function disposeLine(line: THREE.Line): void {
  line.geometry.dispose();
  if (Array.isArray(line.material)) {
    for (const m of line.material) m.dispose();
  } else {
    line.material.dispose();
  }
}

export class MeasureTool extends BaseTool {
  readonly id = 'measure' as const;
  protected readonly cursor = 'crosshair';
  protected readonly hintText = '测量：依次点击两个地面点 · ESC 回到选择工具';

  private start: THREE.Vector3 | null = null;
  private preview: THREE.Line | null = null;
  private resultLine: THREE.Line | null = null;

  protected override onDeactivate(): void {
    this.clearAll();
    this.endPointer();
  }

  dispose(): void {
    this.clearAll();
    super.dispose();
  }

  onPointerDown(event: ToolPointerEvent): void {
    if (event.button !== undefined && event.button !== 0) return;
    this.beginPointer(event);
  }

  onPointerMove(event: ToolPointerEvent): void {
    if (!this.ctx || !this.start) return;
    const p = raycastGroundPoint(this.ctx, event);
    if (!p) return;
    const point = new THREE.Vector3(p.x, p.y + 0.05, p.z);
    this.updatePreview(point);
  }

  onPointerUp(event: ToolPointerEvent): void {
    const click = this.isClick(event);
    this.endPointer();
    if (!click || !this.ctx) return;
    const p = raycastGroundPoint(this.ctx, event);
    if (!p) return;
    const point = new THREE.Vector3(p.x, p.y + 0.05, p.z);
    const ed = useEditorStore.getState();

    if (!this.start) {
      // 新测量：先清掉上一次的实线与结果
      this.removeResultLine();
      ed.setMeasure(null);
      this.start = point;
      return;
    }

    this.removePreview();
    this.removeResultLine();
    const geo = new THREE.BufferGeometry().setFromPoints([this.start, point]);
    const line = new THREE.Line(geo, new THREE.LineBasicMaterial({ color: MEASURE_COLOR }));
    line.name = 'measure-line';
    this.ctx.scene.add(line);
    this.resultLine = line;

    const distance = this.start.distanceTo(point);
    ed.setMeasure({
      from: { x: this.start.x, z: this.start.z },
      to: { x: point.x, z: point.z },
      distance,
    });
    this.start = null;
  }

  private updatePreview(point: THREE.Vector3): void {
    if (!this.ctx || !this.start) return;
    if (!this.preview) {
      const mat = new THREE.LineDashedMaterial({
        color: MEASURE_COLOR,
        dashSize: 0.18,
        gapSize: 0.1,
        transparent: true,
        opacity: 0.9,
      });
      const line = new THREE.Line(new THREE.BufferGeometry(), mat);
      line.name = 'measure-preview';
      this.preview = line;
      this.ctx.scene.add(line);
    }
    this.preview.geometry.dispose();
    this.preview.geometry = new THREE.BufferGeometry().setFromPoints([this.start, point]);
    this.preview.computeLineDistances();
    this.preview.visible = true;
  }

  private removePreview(): void {
    if (!this.preview) return;
    this.ctx?.scene.remove(this.preview);
    disposeLine(this.preview);
    this.preview = null;
  }

  private removeResultLine(): void {
    if (!this.resultLine) return;
    this.ctx?.scene.remove(this.resultLine);
    disposeLine(this.resultLine);
    this.resultLine = null;
  }

  private clearAll(): void {
    this.removePreview();
    this.removeResultLine();
    this.start = null;
    useEditorStore.getState().setMeasure(null);
  }
}
