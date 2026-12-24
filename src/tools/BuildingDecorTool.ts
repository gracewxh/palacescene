/**
 * 古建装修工具：点一根额枋，或依次点两根相邻柱子，确定开间后写入装修。
 * ---------------------------------------------------------------------------
 * 与 ACA `operators.py` 的「选两柱 → 添加装修」交互等价，但不需要 Blender
 * 的对象选择：拾取直接从主场景里的柱身 `pillar.<id>` / 额枋 `fang.*.<fangID>`
 * 解析柱对 ID（`i/j#i'/j'`），与 `step_list` / `fangID` 同一套口径。
 *
 * · 点已有装修（`decor.<type>.<bayId>`）→ 在 Inspector 选中该条改参数 / 删除；
 * · 点额枋 / 两柱 → 按 `useEditorStore.decorType` 添加一条装修（同键覆盖）；
 * · 装修工具激活时 BuildingOverlay 才给柱身打 acaPick，平时不干扰静态合批。
 */
import { BaseTool } from './BaseTool';
import type { ToolPointerEvent } from './types';
import { pickBuildingNodeAt, type BuildingPick } from './raycast';
import { useEditorStore } from '../store/useEditorStore';
import { useSceneStore } from '../scene/sceneStore';
import { pushHistory } from '../history/historyStore';
import {
  DECOR_LABELS,
  DECOR_MAIN_INSTANCE,
  makeDecorItem,
  normalizeDecorBay,
  upsertDecorItem,
} from '../building/decor';
import { getFloorGrid, isValidDecorBay } from '../building/core/spec';
import type { BuildingInstance, BuildingRec } from '../building/types';

/** 取某子实例的柱网（单体走 getFloorGrid，组合读实测 netX/netY） */
function gridOf(rec: BuildingRec, instanceId: string): { netX: number[]; netY: number[] } {
  const inst: BuildingInstance | undefined = rec.instances?.find((it) => it.id === instanceId);
  if (inst) return { netX: inst.netX, netY: inst.netY };
  const grid = getFloorGrid(rec.b);
  return { netX: grid.netX, netY: grid.netY };
}

export class BuildingDecorTool extends BaseTool {
  readonly id = 'building_decor' as const;
  protected readonly cursor = 'crosshair';
  protected readonly hintText =
    '古建装修：点一根额枋，或依次点两根相邻柱子确定开间；点已有装修可在右侧改参数';

  /** 第一根柱子（等第二根组成柱对） */
  private first: BuildingPick | null = null;

  protected override onDeactivate(): void {
    this.first = null;
  }

  private hint(message: string): void {
    this.ctx?.setHint?.(message);
  }

  private currentHint(): string {
    const type = useEditorStore.getState().decorType;
    return `${DECOR_LABELS[type]}：${this.hintText}`;
  }

  override onActivate(): void {
    this.first = null;
    this.hint(this.currentHint());
  }

  onPointerDown(event: ToolPointerEvent): void {
    if (event.button !== undefined && event.button !== 0) return;
    this.beginPointer(event);
  }

  onPointerMove(): void {
    // 无幽灵预览：柱身 / 额枋本身就是定位反馈
  }

  override onKeyDown(event: { key: string }): boolean | void {
    if (event.key === 'Escape' && this.first !== null) {
      this.first = null;
      this.hint(this.currentHint());
      return true;
    }
    return false;
  }

  onPointerUp(event: ToolPointerEvent): void {
    const click = this.isClick(event);
    this.endPointer();
    if (!click || !this.ctx) return;
    const hit = pickBuildingNodeAt(this.ctx, event);
    if (hit === null) return;

    const ed = useEditorStore.getState();
    const store = useSceneStore.getState();
    const rec = store.buildings.find((item) => item.id === hit.buildingId);
    if (!rec) return;
    ed.setSelection({ kind: 'building', id: rec.id });

    // 点已有装修 → 选中它，参数面板展开该条
    if (hit.kind === 'decor') {
      ed.setSelectedDecor(hit.id);
      this.hint(`已选中装修：${hit.id}`);
      return;
    }

    const instanceId = hit.instanceId ?? DECOR_MAIN_INSTANCE;
    let bayId: string;
    if (hit.kind === 'fang') {
      bayId = hit.bayId ?? hit.id;
      this.first = null;
    } else {
      if (this.first === null || this.first.buildingId !== hit.buildingId) {
        this.first = hit;
        this.hint('已选第一根柱：再点同一栋古建的相邻柱子');
        return;
      }
      if (this.first.id === hit.id) return;
      bayId = normalizeDecorBay(this.first.id, hit.id);
      this.first = null;
    }

    const { netX, netY } = gridOf(rec, instanceId);
    if (!isValidDecorBay(bayId, netX.length, netY.length)) {
      this.hint('无效开间：两根柱必须相邻且在柱网内');
      return;
    }

    const type = ed.decorType;
    const item = makeDecorItem(type, bayId, instanceId);
    store.setBuildingDecorations(rec.id, upsertDecorItem(rec.decorations, item));
    ed.setSelectedDecor(item.id);
    pushHistory('添加古建装修');
    this.hint(`已添加${DECOR_LABELS[type]}：${bayId}`);
  }
}
