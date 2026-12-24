/**
 * 古建工具（BuildingTool）：点击地面放置一栋古建（默认「三间悬山」参数）。
 * 落点吸附沿用当前吸附模式；放置后立即选中，位置 / 朝向 / 全部参数在右侧 Inspector 调整。
 * 渲染由 R3F 透明叠加层按 useSceneStore.buildings 声明式挂载，本工具只写数据与历史。
 */
import type { Point2D } from '../types';
import { BaseTool } from './BaseTool';
import type { ToolPointerEvent } from './types';
import { createGroundHeightSampler, raycastGroundPoint } from './raycast';
import { snapPoint } from './snap';
import { useEditorStore } from '../store/useEditorStore';
import { useSceneStore } from '../scene/sceneStore';
import { pushHistory } from '../history/historyStore';

export class BuildingTool extends BaseTool {
  readonly id = 'building' as const;
  protected readonly cursor = 'crosshair';
  protected readonly hintText =
    '古建：点击地面放置（默认三间悬山，朝向 0°）· 右侧 Inspector 调整全部参数 / 位置 / 朝向';

  onPointerDown(event: ToolPointerEvent): void {
    if (event.button !== undefined && event.button !== 0) return;
    this.beginPointer(event);
  }

  onPointerMove(): void {
    // 最小交互：不画 3D 幽灵预览（参数化古建体量大，由选中包围框反馈落点）
  }

  onPointerUp(event: ToolPointerEvent): void {
    const click = this.isClick(event);
    this.endPointer();
    if (!click || !this.ctx) return;
    const p = raycastGroundPoint(this.ctx, event);
    if (!p) return;

    const raw: Point2D = { x: p.x, z: p.z };
    const sp = snapPoint(raw, null);
    const groundAt = createGroundHeightSampler();
    const ed = useEditorStore.getState();
    const store = useSceneStore.getState();
    const rec = store.addBuilding({
      location: [sp.x, groundAt(sp.x, sp.z), sp.z],
      rotationY: 0,
      level: ed.level,
    });
    ed.setSelection({ kind: 'building', id: rec.id });
    pushHistory('放古建');
  }
}
