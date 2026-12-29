/**
 * Pascal 天然湖工具：点击地形洼地，按盆地优先洪泛分析创建 Pascal 天然湖；
 * 点击已建天然湖水面则选中（右侧检查器调水位 / 水质 / 岸线 / 睡莲锦鲤）。
 */
import type * as THREE from 'three';
import { BaseTool } from './BaseTool';
import type { ToolPointerEvent } from './types';
import { raycastGroundPoint, raycasterFromEvent } from './raycast';
import { useWaterStore } from '../pascalWater/waterStore';
import { useUiStore } from '../ui/uiStore';
import { pushHistory } from '../history/historyStore';

export class PondTool extends BaseTool {
  readonly id = 'pond' as const;
  protected readonly cursor = 'crosshair';
  protected readonly hintText =
    'Pascal 天然湖：点击地形洼地自动识别盆地蓄水 · 再次点击水面可选中并在右侧检查器调参 · ESC 回到选择工具';

  onPointerDown(event: ToolPointerEvent): void {
    if (event.button !== undefined && event.button !== 0) return;
    this.beginPointer(event);
    if (!this.ctx) return;
    const p = raycastGroundPoint(this.ctx, event);
    if (!p) return;

    const store = useWaterStore.getState();
    const hit = this.pickPondSurface(event);
    if (hit) {
      store.selectWater({ kind: 'pond', id: hit });
      return;
    }
    const id = store.addPond([p.x, p.z]);
    if (!id) {
      useUiStore.getState().showToast('此处不是闭合洼地：请先用「地形 → 下压」挖出凹陷，再放置天然湖');
      return;
    }
    pushHistory('创建 Pascal 天然湖');
    useUiStore.getState().showToast('已创建天然湖，可在右侧检查器调节水位、水质与岸线');
  }

  onPointerMove(_event: ToolPointerEvent): void {
    // 点击型工具无拖拽预览
  }

  onPointerUp(_event: ToolPointerEvent): void {
    this.endPointer();
  }

  private pickPondSurface(event: ToolPointerEvent): string | null {
    const root = this.ctx?.scene.getObjectByName('pascal-water');
    const raycaster = this.ctx ? raycasterFromEvent(this.ctx, event) : null;
    if (!root || !raycaster) return null;
    const meshes: THREE.Object3D[] = [];
    for (const group of root.children) {
      if (group.userData['isPascalPond'] === true) meshes.push(group);
    }
    if (meshes.length === 0) return null;
    this.ctx?.scene.updateMatrixWorld(true);
    const hits = raycaster.intersectObjects(meshes, true);
    for (const hit of hits) {
      let cur: THREE.Object3D | null = hit.object;
      while (cur) {
        if (typeof cur.userData['waterId'] === 'string' && cur.userData['isPascalPond'] === true) {
          return cur.userData['waterId'] as string;
        }
        cur = cur.parent;
      }
    }
    return null;
  }
}
