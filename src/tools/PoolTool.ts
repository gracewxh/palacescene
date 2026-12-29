/**
 * Pascal 人工湖工具：点击地面放置人工湖（鹅卵石湖底 + 青草岸坡），自动选中供右侧检查器调参；
 * 点击已建湖底 / 岸坡则选中。
 */
import type * as THREE from 'three';
import { BaseTool } from './BaseTool';
import type { ToolPointerEvent } from './types';
import { raycastGroundPoint, raycasterFromEvent } from './raycast';
import { useWaterStore } from '../pascalWater/waterStore';
import { useUiStore } from '../ui/uiStore';
import { pushHistory } from '../history/historyStore';

export class PoolTool extends BaseTool {
  readonly id = 'pool' as const;
  protected readonly cursor = 'crosshair';
  protected readonly hintText =
    'Pascal 人工湖：点击地面放置人工湖（鹅卵石湖底 + 青草岸坡）· 点击湖底可选中并在右侧检查器调参 · ESC 回到选择工具';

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
    store.addPool(p.x, p.z);
    pushHistory('创建 Pascal 人工湖');
    useUiStore.getState().showToast('已创建人工湖，可在右侧检查器切换水预设与湖底卵石');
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
