import { describe, expect, it } from 'vitest';
import {
  planBuildingRebuild,
  sameBuildingBuildInputs,
} from './buildingRebuildDiff';
import { DEFAULT_BDATA } from './core/spec';
import { makeDecorItem } from './decor';
import type { BuildingRec } from './types';

const rec = (id: number, patch: Partial<BuildingRec> = {}): BuildingRec => ({
  id,
  name: `古建 ${id}`,
  b: { ...DEFAULT_BDATA },
  presetId: 'single',
  instances: null,
  location: [0, 0, 0],
  rotationY: 0,
  level: 1,
  decorations: [],
  ...patch,
});

const mountedOf = (items: readonly BuildingRec[]): Map<number, BuildingRec> =>
  new Map(items.map((r) => [r.id, r]));

describe('古建增量重建计划', () => {
  it('首建：全部记录都要建根', () => {
    const a = rec(1);
    const b = rec(2);
    const plan = planBuildingRebuild(new Map(), [a, b], false);
    expect(plan.removeIds).toEqual([]);
    expect(plan.build).toEqual([a, b]);
    expect(plan.keep).toEqual([]);
  });

  it('只改一栋参数：仅重建该栋，其余根原样保留', () => {
    const a = rec(1);
    const b = rec(2);
    const nextA = { ...a, b: { ...DEFAULT_BDATA, pillar_height: 4.2 } };
    const plan = planBuildingRebuild(mountedOf([a, b]), [nextA, b], false);
    expect(plan.removeIds).toEqual([1]);
    expect(plan.build).toEqual([nextA]);
    expect(plan.keep).toEqual([b]);
  });

  it('位置 / 朝向 / 装修变化触发该栋重建', () => {
    const a = rec(1);
    const moved = { ...a, location: [3, 0, 2] as [number, number, number] };
    expect(planBuildingRebuild(mountedOf([a]), [moved], false).build).toEqual([moved]);
    const turned = { ...a, rotationY: 0.5 };
    expect(planBuildingRebuild(mountedOf([a]), [turned], false).build).toEqual([turned]);
    const decorated = { ...a, decorations: [makeDecorItem('maindoor', '1/0#2/0')] };
    expect(planBuildingRebuild(mountedOf([a]), [decorated], false).build).toEqual([decorated]);
  });

  it('楼层 / 名称 / 预设名变化不改几何：留在原根，只更新缓存引用', () => {
    const a = rec(1);
    const next = { ...a, level: 2, name: '改名', presetId: 'other' };
    expect(sameBuildingBuildInputs(a, next)).toBe(true);
    const plan = planBuildingRebuild(mountedOf([a]), [next], false);
    expect(plan.removeIds).toEqual([]);
    expect(plan.build).toEqual([]);
    expect(plan.keep).toEqual([next]);
  });

  it('数组重排 / 无关场景更新不重建任何根', () => {
    const a = rec(1);
    const b = rec(2);
    const plan = planBuildingRebuild(mountedOf([a, b]), [b, a], false);
    expect(plan.removeIds).toEqual([]);
    expect(plan.build).toEqual([]);
    expect(plan.keep).toEqual([b, a]);
  });

  it('新增与删除：分别只建新根、卸旧根', () => {
    const a = rec(1);
    const b = rec(2);
    const c = rec(3);
    const plan = planBuildingRebuild(mountedOf([a, b]), [a, c], false);
    expect(plan.removeIds).toEqual([2]);
    expect(plan.build).toEqual([c]);
    expect(plan.keep).toEqual([a]);
  });

  it('全局输入变化（资产 / 贴图 / 分辨率 / 拾取）退化为全量重建', () => {
    const a = rec(1);
    const b = rec(2);
    const plan = planBuildingRebuild(mountedOf([a, b]), [a, b], true);
    expect(plan.removeIds).toEqual([1, 2]);
    expect(plan.build).toEqual([a, b]);
    expect(plan.keep).toEqual([]);
  });
});
