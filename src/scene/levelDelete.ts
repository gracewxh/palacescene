/**
 * 删除楼层：整场景数据层的纯函数转换。
 *
 * 楼层 id 直接决定标高（levelBaseY = (id - 1) * WALL_H），删除中间层时把更高楼层
 * 及其全部实体顺次下移一级，楼层号保持连续；被删层上的实体一并移除。
 * 通过 captureSceneData → deleteLevelFromSceneData → restoreFromData 落地，
 * 因此可作为一步历史提交并撤销。
 */
import type { SceneData } from '../types';

/** 场景里所有带 level 字段的实体集合 */
const LEVEL_ENTITY_KEYS = [
  'walls',
  'slabs',
  'roofs',
  'trusses',
  'stairs',
  'railings',
  'pillars',
  'trees',
  'items',
  'flora',
  'buildings',
] as const;

interface Leveled {
  level: number;
}

function remapList<T extends Leveled>(
  list: readonly T[],
  remap: (level: number) => number | null,
): T[] {
  const out: T[] = [];
  for (const item of list) {
    const level = remap(item.level);
    if (level === null) continue;
    out.push({ ...item, level });
  }
  return out;
}

/** 目标楼层上的实体数（墙 / 楼板 / 屋顶 / 楼梯 / 古建等，用于删除前提示） */
export function countLevelEntities(data: SceneData, levelId: number): number {
  let count = 0;
  for (const key of LEVEL_ENTITY_KEYS) {
    for (const item of data[key]) {
      if (item.level === levelId) count += 1;
    }
  }
  return count;
}

/** 默认楼层名形如「3 层」；顺移楼层号时同步更新名字，保留用户自定义名称 */
const DEFAULT_LEVEL_NAME = /^\d+\s*层$/;

/**
 * 删除指定楼层，返回新的 SceneData；楼层不存在或仅剩一层时返回 null。
 * - 删除层上的实体全部移除；
 * - 更高楼层的 id 与实体 level 减 1，标高随之下移一层；
 * - 当前层被删时切到紧邻的下层（若无则切到最底层）。
 */
export function deleteLevelFromSceneData(data: SceneData, levelId: number): SceneData | null {
  if (data.levels.length <= 1 || !data.levels.some((level) => level.id === levelId)) return null;

  const remap = (level: number): number | null => {
    if (level === levelId) return null;
    return level > levelId ? level - 1 : level;
  };

  const levels = data.levels
    .filter((level) => level.id !== levelId)
    .map((level) => {
      const id = level.id > levelId ? level.id - 1 : level.id;
      const name = DEFAULT_LEVEL_NAME.test(level.name) ? `${id} 层` : level.name;
      return { id, name };
    })
    .sort((a, b) => a.id - b.id);

  const currentMapped = remap(data.state.level);
  const nearestBelow = levels
    .filter((level) => level.id < levelId)
    .reduce((max, level) => Math.max(max, level.id), 0);
  const nextLevel = currentMapped ?? (nearestBelow > 0 ? nearestBelow : levels[0].id);

  return {
    ...data,
    levels,
    state: { ...data.state, level: nextLevel },
    walls: remapList(data.walls, remap),
    slabs: remapList(data.slabs, remap),
    roofs: remapList(data.roofs, remap),
    trusses: remapList(data.trusses, remap),
    stairs: remapList(data.stairs, remap),
    railings: remapList(data.railings, remap),
    pillars: remapList(data.pillars, remap),
    trees: remapList(data.trees, remap),
    items: remapList(data.items, remap),
    flora: remapList(data.flora, remap),
    buildings: remapList(data.buildings, remap),
  };
}
