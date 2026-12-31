/**
 * Pascal 人工湖工具：点击已建湖泊选中；点击空白进入地形下压雕刻，
 * 由用户雕出真实湖盆后生成湿地岸带与湖水（与河流雕刻方式一致）。
 */
import type * as THREE from 'three';
import { BaseTool } from './BaseTool';
import type { ToolPointerEvent } from './types';
import { raycastGroundPoint, raycasterFromEvent } from './raycast';
import { useWaterStore } from '../pascalWater/waterStore';
import { useUiStore } from '../ui/uiStore';
import { useEditorStore } from '../store/useEditorStore';
import { useRiverSculptStore } from '../river/sculptSession';

export class PoolTool extends BaseTool {
  readonly id = 'pool' as const;
  protected readonly cursor = 'crosshair';
  protected readonly hintText =
    '湿地湖泊：点击已有湖泊可选中调参；点击空白自动切到地形下压笔刷雕出湖盆 · ESC 回到选择工具';

  onPointerDown(event: ToolPointerEvent): void {
    if (event.button !== undefined && event.button !== 0) return;
    this.beginPointer(event);
    if (!this.ctx) return;
    const p = raycastGroundPoint(this.ctx, event);
    if (!p) return;

    const store = useWaterStore.getState();
    const hit = this.pickPool(event);
    if (hit) {
      store.selectWater({ kind: 'pool', id: hit });
      return;
    }
    const ed = useEditorStore.getState();
    ed.setToolOptions({ terrainMode: 'lower', terrainRadius: 8, terrainStrength: 0.35 });
    ed.setTool('terrain');
    useRiverSculptStore.getState().start(undefined, 'pool');
    useUiStore.getState().showToast('已进入湖泊雕刻：按住左键下压挖出湖盆，完成后点右侧「完成湖泊」');
  }

  onPointerMove(_event: ToolPointerEvent): void {
    // 点击型工具无拖拽预览
  }

  onPointerUp(_event: ToolPointerEvent): void {
    this.endPointer();
  }

  private pickPool(event: ToolPointerEvent): string | null {
    const root = this.ctx?.scene.getObjectByName('pascal-water');
    const raycaster = this.ctx ? raycasterFromEvent(this.ctx, event) : null;
    if (!root || !raycaster) return null;
    const meshes: THREE.Object3D[] = [];
    for (const group of root.children) {
      if (group.userData['isPascalPool'] === true) meshes.push(group);
    }
    if (meshes.length === 0) return null;
    this.ctx?.scene.updateMatrixWorld(true);
    const hits = raycaster.intersectObjects(meshes, true);
    for (const hit of hits) {
      let cur: THREE.Object3D | null = hit.object;
      while (cur) {
        if (typeof cur.userData['waterId'] === 'string' && cur.userData['isPascalPool'] === true) {
          return cur.userData['waterId'] as string;
        }
        cur = cur.parent;
      }
    }
    return null;
  }
}
