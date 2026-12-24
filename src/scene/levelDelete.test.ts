import { describe, expect, it } from 'vitest';
import { createEmptyScene } from '../serializer/serializer';
import type { SceneData } from '../types';
import { countLevelEntities, deleteLevelFromSceneData } from './levelDelete';

function makeSceneWithEntities(): SceneData {
  const data = createEmptyScene('楼层删除测试');
  data.levels = [
    { id: 1, name: '1 层' },
    { id: 2, name: '2 层' },
    { id: 3, name: '3 层' },
    { id: 4, name: '顶层' },
  ];
  data.state.level = 3;
  const at = (level: number) => ({
    level,
    a: { x: 0, z: 0 },
    b: { x: 1, z: 0 },
    color: 0xffffff,
    materialId: '',
    innerMaterialId: '',
    innerNrm: null,
    innerUserSet: false,
    windows: [],
    doors: [],
  });
  data.walls = [at(1), at(2), at(3), at(4)];
  data.slabs = [
    { level: 2, polygonPts: [], color: 0, materialId: '', ceilExists: false, ceilColor: 0, ceilMaterialId: '' },
    { level: 3, polygonPts: [], color: 0, materialId: '', ceilExists: false, ceilColor: 0, ceilMaterialId: '' },
  ];
  data.stairs = [{ level: 3, from: { x: 0, z: 0 }, to: { x: 1, z: 0 }, corner: null, style: 'straight', width: 1, steps: 10, treadColor: null, bodyColor: null, railing: false, railingColor: null }];
  data.buildings = [
    {
      id: 'b1',
      level: 2,
      name: '古建',
      b: {} as never,
      params: {} as never,
      presetId: null,
      x: 0,
      z: 0,
      rotationY: 0,
      decorations: [],
    } as unknown as SceneData['buildings'][number],
  ];
  return data;
}

describe('删除楼层（纯数据转换）', () => {
  it('仅剩一层或楼层不存在时返回 null，不改动原数据', () => {
    const single = createEmptyScene('单层');
    single.levels = [{ id: 1, name: '1 层' }];
    expect(deleteLevelFromSceneData(single, 1)).toBeNull();
    const multi = makeSceneWithEntities();
    expect(deleteLevelFromSceneData(multi, 99)).toBeNull();
    expect(multi.levels).toHaveLength(4);
    expect(multi.walls).toHaveLength(4);
  });

  it('删除中间层：移除该层全部实体，更高层及实体顺次下移一级，楼层号连续', () => {
    const data = makeSceneWithEntities();
    expect(countLevelEntities(data, 2)).toBe(3); // 1 墙 + 1 楼板 + 1 古建
    const next = deleteLevelFromSceneData(data, 2);
    expect(next).not.toBeNull();
    expect(next!.levels).toEqual([
      { id: 1, name: '1 层' },
      { id: 2, name: '2 层' },
      { id: 3, name: '顶层' }, // 自定义名称保留
    ]);
    expect(next!.walls.map((w) => w.level)).toEqual([1, 2, 3]);
    expect(next!.slabs.map((s) => s.level)).toEqual([2]); // 原 3 层楼板下移
    expect(next!.stairs.map((s) => s.level)).toEqual([2]);
    expect(next!.buildings).toHaveLength(0); // 原 2 层古建随层删除
    // 当前层 3 被顺移为 2
    expect(next!.state.level).toBe(2);
    // 输入不被修改
    expect(data.levels).toHaveLength(4);
    expect(data.walls.map((w) => w.level)).toEqual([1, 2, 3, 4]);
  });

  it('删除当前层时切到紧邻下层；删除 1 层时更高层整体下移到 1 层', () => {
    const data = makeSceneWithEntities();
    data.state.level = 2;
    const del2 = deleteLevelFromSceneData(data, 2)!;
    expect(del2.state.level).toBe(1);
    expect(del2.levels.map((l) => l.id)).toEqual([1, 2, 3]);

    data.state.level = 3; // 恢复当前层后再测删除 1 层
    const del1 = deleteLevelFromSceneData(data, 1)!;
    expect(del1.state.level).toBe(2); // 原当前层 3 → 2
    expect(del1.levels.map((l) => l.id)).toEqual([1, 2, 3]);
    expect(del1.walls.map((w) => w.level)).toEqual([1, 2, 3]);
    expect(del1.slabs.map((s) => s.level)).toEqual([1, 2]);
    expect(del1.stairs.map((s) => s.level)).toEqual([2]);
  });

  it('所有带 level 的实体集合都会随楼层删除 / 顺移', () => {
    const data = makeSceneWithEntities();
    // 为其余集合补一条 4 层实体，验证统一映射
    data.roofs = [{ level: 4 } as SceneData['roofs'][number]];
    data.trusses = [{ level: 4 } as SceneData['trusses'][number]];
    data.railings = [{ level: 4 } as SceneData['railings'][number]];
    data.pillars = [{ level: 4 } as SceneData['pillars'][number]];
    data.trees = [{ level: 4 } as SceneData['trees'][number]];
    data.items = [{ level: 4 } as SceneData['items'][number]];
    data.flora = [{ level: 4 } as SceneData['flora'][number]];
    data.state.level = 1; // 当前层不在被删层上

    const next = deleteLevelFromSceneData(data, 2)!;
    expect(next.state.level).toBe(1);
    for (const key of [
      'roofs',
      'trusses',
      'railings',
      'pillars',
      'trees',
      'items',
      'flora',
    ] as const) {
      expect(next[key][0].level, key).toBe(3);
    }
  });
});
