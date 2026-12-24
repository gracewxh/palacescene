/**
 * 古建重建计划：把「整栋全量重建」拆成按 id 的增量差异。
 *
 * `BuildingOverlay` 每帧比较输入签名。以前只要 `buildings` 数组换引用（改一栋的参数 /
 * 位置 / 装修，甚至只是重排），就把全部旧根卸载再重建；多栋场景里这就是主要卡顿来源。
 * 现在用本模块算出 remove / build / keep 三组，只重建真正变化的根。
 *
 * 判定口径：几何与资产装配只依赖 `b` / `instances` / `decorations` / `location` /
 * `rotationY`。`level` / `name` / `presetId` 变化不需要重建几何——楼层显隐 / 幽灵态由
 * `materialPolicy` 处理，选中标题直接读 store。`presetId` 的参数结果已经体现在
 * `b` / `instances` 里。
 *
 * 注意：装修扇的开合姿态不在记录里（`buildingOpenings` 的运行时 Map 按 decor id 存），
 * 重建某栋后新 pivot 会按当前 open 套用姿态，因此保留未变化的根不会改变开门状态。
 */
import type { BuildingRec } from './types';

/** 两栋记录是否需要重建整棵根（按影响几何的字段比较，引用优先） */
export function sameBuildingBuildInputs(a: BuildingRec, b: BuildingRec): boolean {
  if (a === b) return true;
  if (a.id !== b.id) return false;
  if (a.b !== b.b || a.instances !== b.instances || a.decorations !== b.decorations) return false;
  if (a.rotationY !== b.rotationY) return false;
  return (
    a.location[0] === b.location[0] &&
    a.location[1] === b.location[1] &&
    a.location[2] === b.location[2]
  );
}

export interface BuildingRebuildPlan {
  /** 需要从场景移除并释放的旧根 id */
  removeIds: number[];
  /** 需要新建根的记录 */
  build: BuildingRec[];
  /** 几何不变、只更新缓存引用的记录 */
  keep: BuildingRec[];
}

/**
 * 计算重建计划。`globalChanged` 为真（资产 / 贴图 / 分辨率 / 拾取开关变化）时退化为
 * 全量重建：这些输入是整棵树的装配参数，无法逐栋复用。
 */
export function planBuildingRebuild(
  mounted: ReadonlyMap<number, BuildingRec>,
  next: readonly BuildingRec[],
  globalChanged: boolean,
): BuildingRebuildPlan {
  if (globalChanged) {
    return { removeIds: [...mounted.keys()], build: [...next], keep: [] };
  }

  const nextById = new Map(next.map((rec) => [rec.id, rec]));
  const removeIds: number[] = [];
  const build: BuildingRec[] = [];
  const keep: BuildingRec[] = [];

  for (const [id, rec] of mounted) {
    const incoming = nextById.get(id);
    if (incoming === undefined || !sameBuildingBuildInputs(rec, incoming)) removeIds.push(id);
  }
  for (const rec of next) {
    const current = mounted.get(rec.id);
    if (current === undefined || !sameBuildingBuildInputs(current, rec)) build.push(rec);
    else keep.push(rec);
  }
  return { removeIds, build, keep };
}
