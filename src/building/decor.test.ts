/**
 * 装修属性纯函数层单测（ACA 默认值 / 去重 / 夹取 / 幂等 / 雀替互斥）
 */
import { describe, expect, it } from 'vitest';
import {
  DECOR_TYPES,
  decorBlocksQueti,
  decorIdOf,
  decorOfBay,
  defaultDecorParams,
  makeDecorItem,
  normalizeDecorBay,
  normalizeDecorList,
  patchDecorItem,
  pruneDecorList,
  removeDecorItem,
  upsertDecorItem,
} from './decor';

describe('ACA 装修参数默认值', () => {
  it('板门 2 扇 + 5 路门钉，隔扇 4 扇 + 5 抹头（data.py:268-297）', () => {
    expect(defaultDecorParams('maindoor')).toMatchObject({
      door_num: 2,
      door_ding_num: 5,
      wall_span: 0,
      doorFrame_width_per: 1,
      doorFrame_height: 3,
      topwin_height: 0,
    });
    for (const type of ['geshan', 'window', 'flipwindow'] as const) {
      expect(defaultDecorParams(type)).toMatchObject({ door_num: 4, gap_num: 5 });
    }
    expect(DECOR_TYPES).toHaveLength(8);
  });

  it('柱对 ID 与 step_list 同口径：小端在前', () => {
    expect(normalizeDecorBay('2/0', '1/0')).toBe('1/0#2/0');
    expect(normalizeDecorBay('1/0', '2/0')).toBe('1/0#2/0');
  });
});

describe('装修列表增删改', () => {
  const bay = '1/0#2/0';

  it('同（实例, 开间, 类型）id 稳定，覆盖而非追加', () => {
    const a = makeDecorItem('geshan', bay);
    expect(a.id).toBe(decorIdOf('geshan', bay, 'main'));
    const list = upsertDecorItem([], a);
    const b = makeDecorItem('geshan', bay, 'main', { door_num: 6 });
    expect(upsertDecorItem(list, b)).toEqual([b]);
  });

  it('不同类型可同间共存（槛墙 + 隔扇窗）', () => {
    const list = upsertDecorItem(
      upsertDecorItem([], makeDecorItem('wall', bay)),
      makeDecorItem('window', bay),
    );
    expect(list).toHaveLength(2);
    expect(decorOfBay(list, bay)).toHaveLength(2);
    expect(decorOfBay(list, '2/0#3/0')).toHaveLength(0);
  });

  it('参数补丁按 ACA 上下限夹取', () => {
    const list = upsertDecorItem([], makeDecorItem('maindoor', bay));
    const id = list[0].id;
    const next = patchDecorItem(list, id, {
      doorFrame_width_per: 3,
      door_ding_num: -5,
      gap: 5,
      wall_bevel: 9 as unknown as 0 | 1 | 2 | 3,
      door_num: 99,
    });
    expect(next[0].params).toMatchObject({
      doorFrame_width_per: 1,
      door_ding_num: 0,
      gap: 0.9,
      wall_bevel: 3,
      door_num: 6,
    });
    expect(list[0].params.doorFrame_width_per).toBe(1);
  });

  it('删除与柱网裁剪', () => {
    const list = [makeDecorItem('wall', bay), makeDecorItem('railing', '2/0#3/0')];
    expect(removeDecorItem(list, list[0].id)).toHaveLength(1);
    expect(pruneDecorList(list, new Set([bay]))).toEqual([list[0]]);
  });
});

describe('读档归一化与雀替互斥', () => {
  it('非法类型 / 缺开间丢弃，重复 id 去重，结果幂等', () => {
    const good = makeDecorItem('bench', '0/0#1/0');
    const raw = [
      good,
      { ...good },
      { type: 'unknown', bayId: '0/0#1/0', params: {} },
      { type: 'wall', bayId: '', params: {} },
    ];
    const once = normalizeDecorList(raw);
    expect(once).toHaveLength(1);
    expect(normalizeDecorList(once)).toEqual(once);
  });

  it('旧档缺 id / 实例时补齐并保持稳定', () => {
    const [item] = normalizeDecorList([
      { type: 'maindoor', bayId: '1/0#2/0', params: { door_num: 4 } },
    ]);
    expect(item.id).toBe(decorIdOf('maindoor', '1/0#2/0', 'main'));
    expect(item.params.door_num).toBe(4);
  });

  it('栏杆 / 坐凳可与雀替并存，其余装修互斥', () => {
    expect(decorBlocksQueti('railing')).toBe(false);
    expect(decorBlocksQueti('bench')).toBe(false);
    for (const type of DECOR_TYPES.filter((t) => t !== 'railing' && t !== 'bench')) {
      expect(decorBlocksQueti(type)).toBe(true);
    }
  });
});
