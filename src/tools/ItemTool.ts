/**
 * 家具 / 物品工具（ItemTool）：点击地面放置家具（.glb 模型由文件名引用，缺省用占位低模）。
 * R 旋转 15°（Shift+R 反向），角度保存在 editor store 的 toolOptions.itemRotation 中并用于后续摆放。
 */
import type { Point2D } from '../types';
import { BaseTool } from './BaseTool';
import type { ToolKeyEvent, ToolPointerEvent } from './types';
import { raycastGroundPoint } from './raycast';
import { snapPoint } from './snap';
import { useEditorStore } from '../store/useEditorStore';
import { useSceneStore } from '../scene/sceneStore';
import { pushHistory } from '../history/historyStore';

const ROTATE_STEP = Math.PI / 12; // 15°

export class ItemTool extends BaseTool {
  readonly id = 'item' as const;
  protected readonly cursor = 'crosshair';
  protected readonly hintText =
    '家具：点击地面放置 · R 旋转 15°（Shift+R 反向）· Items 面板导入 / 切换 .glb 模型 · 选择工具下点击可选中';

  onPointerDown(event: ToolPointerEvent): void {
    if (event.button !== undefined && event.button !== 0) return;
    this.beginPointer(event);
  }

  onPointerMove(): void {
    // 橙色幽灵预览由 UI 图层按 itemRotation 渲染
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
    const rec = store.addItem(sp.x, sp.z, {
      ry: ed.toolOptions.itemRotation,
      fileName: ed.toolOptions.itemModel,
      level: ed.level,
    });
    ed.setSelection({ kind: 'item', id: rec.id });
    pushHistory('放家具');
  }

  override onKeyDown(event: ToolKeyEvent): boolean {
    const isR = event.code === 'KeyR' || event.key.toLowerCase() === 'r';
    if (!isR || event.ctrlKey === true || event.metaKey === true || event.altKey === true) {
      return false;
    }
    const ed = useEditorStore.getState();
    const step = event.shiftKey === true ? -ROTATE_STEP : ROTATE_STEP;
    const next = (ed.toolOptions.itemRotation + step + Math.PI * 2) % (Math.PI * 2);
    ed.setToolOptions({ itemRotation: next });
    return true;
  }
}
