/**
 * 古建踏跺点选工具：点一根额枋，或依次点两根相邻檐柱，在开间中间增删踏跺。
 * ---------------------------------------------------------------------------
 * 与 ACA `operators.py` 的「选两柱 → 添加踏跺」交互等价（见 spec/step.ts）：
 * 拾取直接从主场景的柱身 `pillar.<id>` / 额枋 `fang.*.<fangID>` 解析柱对 ID
 * （`i/j#i'/j'`），与 `step_list` / `fangID` 同一套口径。
 *
 * · 点额枋 → 用其 fangID（柱对）；点两柱 → normalizeDecorBay 组成柱对；
 * · 只有外檐相邻柱对能落成踏跺（stepDirOf），内檐 / 不相邻拒绝；
 * · toggleStepId 切换：点空开间加一座，点已有踏跺的开间删一座；
 * · 写入 b.step_list 并把 step_side 置 custom，此后由点选表决定分布。
 *
 * 组合建筑不支持逐点踏跺（各子实例柱网不同，见 README §注意事项），提示并拒绝。
 * 本工具激活时 BuildingOverlay 给柱身打 acaPick（与装修工具共用 pickEnabled）。
 */
import { BaseTool } from './BaseTool';
import type { ToolPointerEvent } from './types';
import { pickBuildingNodeAt, type BuildingPick } from './raycast';
import { useEditorStore } from '../store/useEditorStore';
import { useSceneStore } from '../scene/sceneStore';
import { pushHistory } from '../history/historyStore';
import { normalizeDecorBay } from '../building/decor';
import { normalizeStepId, getFloorGrid, stepDirOf, toggleStepId } from '../building/core/spec';
import type { BData } from '../building/core/spec';

/**
 * 踏跺点选的纯决策：给定当前踏跺表与柱对，判断能否增删并给出新表。
 * 与渲染 / 拾取无关，便于单测。
 * @returns valid=false 表示柱对不合法（内檐 / 不相邻 / 越界），调用方给提示即可；
 *          valid=true 时 list 为切换后的表，added 表示这次是新增（false 为删除）。
 */
export function planStepPick(
  b: BData,
  netX: readonly number[],
  netY: readonly number[],
  a: string,
  c: string,
): { valid: boolean; list: string; added: boolean } {
  if (stepDirOf(a, c, netX.length - 1, netY.length - 1) === null) {
    return { valid: false, list: b.step_list, added: false };
  }
  const key = normalizeStepId(a, c);
  const added = !b.step_list
    .split(',')
    .some((it) => it.trim().replace(/\s/g, '') === key.replace(/\s/g, ''));
  return { valid: true, list: toggleStepId(b.step_list, a, c), added };
}

export class BuildingStepTool extends BaseTool {
  readonly id = 'building_step' as const;
  protected readonly cursor = 'crosshair';
  protected readonly hintText =
    '古建踏跺：点一根额枋，或依次点两根相邻檐柱，在开间中间增删踏跺；再点一次删除';

  /** 第一根柱子（等第二根组成柱对） */
  private first: BuildingPick | null = null;

  protected override onDeactivate(): void {
    this.first = null;
  }

  private hint(message: string): void {
    this.ctx?.setHint?.(message);
  }

  override onActivate(): void {
    this.first = null;
    this.hint(this.hintText);
  }

  override onKeyDown(event: { key: string }): boolean | void {
    if (event.key === 'Escape' && this.first !== null) {
      this.first = null;
      this.hint(this.hintText);
      return true;
    }
    return false;
  }

  onPointerDown(event: ToolPointerEvent): void {
    if (event.button !== undefined && event.button !== 0) return;
    this.beginPointer(event);
  }

  onPointerMove(): void {
    // 无幽灵预览：额枋 / 柱身本身就是定位反馈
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

    // 组合建筑各子实例柱网不同，不支持逐点踏跺（改用「踏跺位置」下拉批量设置）
    if (rec.instances !== null && rec.instances !== undefined && rec.instances.length > 0) {
      this.first = null;
      this.hint('组合建筑不支持逐点踏跺：请用右侧「踏跺位置 / 分布」下拉批量设置');
      return;
    }

    // 点额枋 → 柱对 ID；点两根柱 → 归一化柱对
    let bayId: string;
    if (hit.kind === 'fang') {
      bayId = hit.bayId ?? hit.id;
      this.first = null;
    } else {
      if (this.first === null || this.first.buildingId !== hit.buildingId) {
        this.first = hit;
        this.hint('已选第一根柱：再点同一栋古建的相邻檐柱');
        return;
      }
      if (this.first.id === hit.id) return;
      bayId = normalizeDecorBay(this.first.id, hit.id);
      this.first = null;
    }

    // 只有外檐相邻柱对能落成踏跺（与 getStepData / pruneStepList 同一判据）
    const hash = bayId.indexOf('#');
    if (hash < 0) {
      this.hint('无效开间：请点额枋或两根相邻檐柱');
      return;
    }
    const a = bayId.slice(0, hash);
    const c = bayId.slice(hash + 1);
    const grid = getFloorGrid(rec.b);
    const plan = planStepPick(rec.b, grid.netX, grid.netY, a, c);
    if (!plan.valid) {
      this.hint('踏跺只能设在外檐相邻开间（内檐 / 不相邻不行）');
      return;
    }

    store.updateBuildingParams(rec.id, { step_list: plan.list, step_side: 'custom' });
    pushHistory('编辑古建踏跺');
    this.hint(`已${plan.added ? '添加' : '删除'}踏跺：${bayId}`);
  }
}
