/**
 * 古建参数纯函数层单测（不依赖 DOM / Three.js）
 * - patchBuildingParams 的派生回写、夹取、踏跺 / 廊 / 柱网联动与「非源字段不动派生量」；
 * - propagateComboPatch 的白名单联动（各子实例按自身 dg_scale / 柱网重算）；
 * - resolvePresetState / presetLabel / isComboBuilding / clone* 的深拷贝与预设解析。
 */
import { describe, expect, it } from 'vitest';
import {
  COMBO_PRESETS,
  DEFAULT_BDATA,
  ROOF_STYLE,
  buildStepList,
  clampShoushan,
  derivedDougongSize,
  getFloorGrid,
  getTileDim,
  normalizeBData,
  pruneStepList,
  shoushanLimit,
  type BData,
} from './core/spec';
import {
  COMBO_LOCKED_KEYS,
  COMBO_SAFE_KEYS,
  cloneBData,
  cloneBuildingInstances,
  cloneBuildingRec,
  defaultBuildingB,
  isComboBuilding,
  patchBuildingParams,
  presetLabel,
  propagateComboPatch,
  resolvePresetState,
} from './params';
import type { BuildingInstance, BuildingRec } from './types';

function makeInstance(id: string, b: BData, netX: number[], netY: number[]): BuildingInstance {
  return {
    id,
    name: id,
    b,
    netX,
    netY,
    location: [0, 0, 0],
    rotation: [0, 0, 0],
    comboType: 'main',
  };
}

function makeRec(): BuildingRec {
  return {
    id: 7,
    name: '测试古建',
    b: cloneBData(DEFAULT_BDATA),
    presetId: 'single',
    instances: null,
    location: [1, 0, 2],
    rotationY: 0.5,
    level: 1,
    decorations: [],
  };
}

describe('克隆与默认值', () => {
  it('defaultBuildingB / cloneBData 深拷贝数组字段，互不串改', () => {
    const a = defaultBuildingB();
    const b = cloneBData(a);
    expect(a).toEqual(DEFAULT_BDATA);
    expect(a).not.toBe(b);
    b.dg_scale[0] = 9;
    b.roof_qiao_point = [1, 2, 3];
    expect(a.dg_scale[0]).toBe(DEFAULT_BDATA.dg_scale[0]);
    expect(a.roof_qiao_point).toBeNull();
    expect(defaultBuildingB().dg_scale[0]).toBe(DEFAULT_BDATA.dg_scale[0]);
  });

  it('cloneBuildingInstances / cloneBuildingRec 不共享引用', () => {
    const rec = makeRec();
    rec.instances = [
      makeInstance('a', cloneBData(DEFAULT_BDATA), [0, 1, 2], [0, 1, 2]),
      makeInstance('b', cloneBData(DEFAULT_BDATA), [0, 1, 2], [0, 1, 2]),
    ];
    const copy = cloneBuildingRec(rec);
    expect(copy).toEqual(rec);
    expect(copy).not.toBe(rec);
    expect(copy.b).not.toBe(rec.b);
    copy.location[0] = 99;
    copy.b.dg_scale[1] = 0.1;
    copy.instances![0].netX.push(3);
    copy.instances![0].b.tile_color = 4;
    expect(rec.location[0]).toBe(1);
    expect(rec.b.dg_scale[1]).toBe(DEFAULT_BDATA.dg_scale[1]);
    expect(rec.instances![0].netX).toEqual([0, 1, 2]);
    expect(rec.instances![0].b.tile_color).toBe(DEFAULT_BDATA.tile_color);

    const instances = cloneBuildingInstances(rec.instances!);
    expect(instances).toEqual(rec.instances);
    expect(instances[1]).not.toBe(rec.instances![1]);
  });

  it('isComboBuilding 只在多子实例时为 true', () => {
    const one = makeInstance('a', defaultBuildingB(), [0, 1], [0, 1]);
    expect(isComboBuilding({ instances: null })).toBe(false);
    expect(isComboBuilding({ instances: [] })).toBe(false);
    expect(isComboBuilding({ instances: [one] })).toBe(false);
    expect(isComboBuilding({ instances: [one, { ...one, id: 'b' }] })).toBe(true);
  });

  it('安全联动 / 锁定键互不重叠且都在 BData 内', () => {
    const dataKeys = new Set(Object.keys(DEFAULT_BDATA));
    for (const key of COMBO_SAFE_KEYS) expect(dataKeys.has(key)).toBe(true);
    for (const key of COMBO_LOCKED_KEYS) expect(dataKeys.has(key)).toBe(true);
    for (const key of COMBO_LOCKED_KEYS) expect(COMBO_SAFE_KEYS).not.toContain(key);
  });
});

describe('patchBuildingParams', () => {
  it('不修改入参，按字段返回新对象', () => {
    const prev = cloneBData(DEFAULT_BDATA);
    const snapshot = cloneBData(prev);
    const next = patchBuildingParams(prev, { pillar_height: 4.2 });
    expect(next).not.toBe(prev);
    expect(prev).toEqual(snapshot);
    expect(next.pillar_height).toBe(4.2);
    expect(next.pillar_diameter).toBe(prev.pillar_diameter);
  });

  it('dg_style / dg_scale / DK 变化回写斗栱派生量', () => {
    const b0 = defaultBuildingB();
    const byStyle = patchBuildingParams(b0, { dg_style: 4 });
    const expStyle = derivedDougongSize({ ...b0, dg_style: 4 });
    expect(byStyle.dg_height).toBeCloseTo(expStyle.dg_height, 10);
    expect(byStyle.dg_extend).toBeCloseTo(expStyle.dg_extend, 10);
    expect(byStyle.dg_height).not.toBe(b0.dg_height);

    const byScale = patchBuildingParams(b0, { dg_scale: [1, 1, 1] });
    expect(byScale.dg_height).toBeCloseTo(derivedDougongSize(byScale).dg_height, 10);
    expect(byScale.dg_extend).toBeCloseTo(derivedDougongSize(byScale).dg_extend, 10);
    expect(byScale.dg_scale).toEqual([1, 1, 1]);

    const byDk = patchBuildingParams(b0, { DK: 0.08 });
    expect(byDk.dg_height).toBeCloseTo(derivedDougongSize(byDk).dg_height, 10);
    expect(byDk.dg_extend).toBeCloseTo(derivedDougongSize(byDk).dg_extend, 10);

    const badScale = patchBuildingParams(b0, { dg_scale: [1, Number.NaN, 2] });
    expect(badScale.dg_scale).toEqual(b0.dg_scale);
  });

  it('DK / tile_scale 变化回写瓦作派生量，其余字段不动派生量', () => {
    const b0 = defaultBuildingB();
    const ratio0 = b0.tile_width_real / b0.tile_width;
    const byDk = patchBuildingParams(b0, { DK: 0.08 });
    const dimDk = getTileDim(byDk);
    expect(byDk.tile_width).toBeCloseTo(dimDk.dripTileWidth, 6);
    expect(byDk.tile_length).toBeCloseTo(dimDk.tileLength, 6);
    expect(byDk.tile_width_real / byDk.tile_width).toBeCloseTo(ratio0, 5);

    const byScale = patchBuildingParams(b0, { tile_scale: 1.25 });
    const dimScale = getTileDim(byScale);
    expect(byScale.tile_width).toBeCloseTo(dimScale.dripTileWidth, 6);
    expect(byScale.tile_length).toBeCloseTo(dimScale.tileLength, 6);
    expect(byScale.tile_width).not.toBeCloseTo(b0.tile_width, 3);

    const unrelated = patchBuildingParams(b0, { pillar_height: 4.2 });
    expect(unrelated.tile_width).toBe(b0.tile_width);
    expect(unrelated.tile_width_real).toBe(b0.tile_width_real);
    expect(unrelated.tile_length).toBe(b0.tile_length);
    expect(unrelated.dg_height).toBe(b0.dg_height);
    expect(unrelated.dg_extend).toBe(b0.dg_extend);
  });

  it('normalizeBData 读档保留存档里的派生值（不按当前 DK 重算）', () => {
    const raw: Record<string, unknown> = {
      ...DEFAULT_BDATA,
      DK: 0.08,
      dg_height: 0.777,
      dg_extend: 0.333,
      tile_width: 0.123456,
      tile_width_real: 0.234567,
      tile_length: 0.345678,
    };
    const n = normalizeBData(raw);
    expect(n.dg_height).toBe(0.777);
    expect(n.dg_extend).toBe(0.333);
    expect(n.tile_width).toBe(0.123456);
    expect(n.tile_width_real).toBe(0.234567);
    expect(n.tile_length).toBe(0.345678);
  });

  it('改开间数重置柱位表为 auto，pillar_hide 保持', () => {
    const b0 = defaultBuildingB();
    const withNet = patchBuildingParams({ ...b0, pillar_net: '0/0,1/0,' }, { x_rooms: 5 });
    expect(withNet.pillar_net).toBe('auto');
    const withY = patchBuildingParams({ ...b0, pillar_net: '0/0,1/0,' }, { y_rooms: 5 });
    expect(withY.pillar_net).toBe('auto');
    const hidden = patchBuildingParams({ ...b0, pillar_net: 'pillar_hide' }, { x_rooms: 5 });
    expect(hidden.pillar_net).toBe('pillar_hide');
    const untouched = patchBuildingParams({ ...b0, pillar_net: '0/0,1/0,' }, { DK: 0.07 });
    expect(untouched.pillar_net).toBe('0/0,1/0,');
  });

  it('hallway_side 与 use_hallway 双向同步', () => {
    const b0 = defaultBuildingB();
    expect(b0.hallway_side).toBe('none');
    expect(b0.use_hallway).toBe(false);

    const front = patchBuildingParams(b0, { hallway_side: 'front' });
    expect(front.use_hallway).toBe(true);
    expect(front.hallway_side).toBe('front');

    const none = patchBuildingParams(front, { hallway_side: 'none' });
    expect(none.use_hallway).toBe(false);

    const turnOn = patchBuildingParams(b0, { use_hallway: true });
    expect(turnOn.hallway_side).toBe('all');
    expect(turnOn.use_hallway).toBe(true);

    const keepSide = patchBuildingParams(
      { ...b0, hallway_side: 'east_west', use_hallway: true },
      { use_hallway: true },
    );
    expect(keepSide.hallway_side).toBe('east_west');

    const turnOff = patchBuildingParams(front, { use_hallway: false });
    expect(turnOff.hallway_side).toBe('none');
    expect(turnOff.use_hallway).toBe(false);
  });

  it('踏跺位置 / 分布 / 柱网变化重写 step_list，custom 只裁剪越界项', () => {
    const b0 = defaultBuildingB();
    const all = patchBuildingParams(b0, { step_side: 'all', step_span: 'each' });
    const gAll = getFloorGrid(all);
    expect(all.step_list).toBe(buildStepList(all, gAll.netX, gAll.netY));
    expect(all.step_list).not.toBe(b0.step_list);
    expect(all.step_list.length).toBeGreaterThan(0);

    const custom: BData = {
      ...b0,
      step_side: 'custom',
      step_list: '0/0#1/0,2/0#3/0,9/9#9/10,',
    };
    const shrunk = patchBuildingParams(custom, { x_rooms: 1 });
    const gShrunk = getFloorGrid(shrunk);
    expect(shrunk.step_list).toBe(pruneStepList(shrunk, gShrunk.netX, gShrunk.netY));
    expect(shrunk.step_list).toBe('0/0#1/0,');
    expect(shrunk.step_side).toBe('custom');
  });

  it('收山按 shoushanLimit 夹取，非歇山不夹取', () => {
    const xieshan: BData = { ...defaultBuildingB(), roof_style: ROOF_STYLE.XIESHAN, shoushan: 999 };
    const limit = shoushanLimit(xieshan);
    expect(Number.isFinite(limit)).toBe(true);
    expect(limit).toBeLessThan(999);
    const clamped = patchBuildingParams(xieshan, { shoushan: 999 });
    expect(clamped.shoushan).toBeCloseTo(limit, 10);
    expect(clamped.shoushan).toBe(clampShoushan(clamped));

    const normal: BData = { ...defaultBuildingB(), roof_style: ROOF_STYLE.XUANSHAN, shoushan: 999 };
    const kept = patchBuildingParams(normal, { shoushan: 999 });
    expect(kept.shoushan).toBe(999);

    const reduced = patchBuildingParams(xieshan, { shoushan: 0.2 });
    expect(reduced.shoushan).toBe(0.2);
  });

  it('三元组 roof_qiao_point 支持 null / 有限数清洗', () => {
    const b0 = defaultBuildingB();
    const set = patchBuildingParams(b0, { roof_qiao_point: [1, 2, 3] });
    expect(set.roof_qiao_point).toEqual([1, 2, 3]);
    const cleared = patchBuildingParams(set, { roof_qiao_point: null });
    expect(cleared.roof_qiao_point).toBeNull();
    const cleaned = patchBuildingParams(b0, { roof_qiao_point: [1, Number.NaN, 3] });
    expect(cleaned.roof_qiao_point).toEqual([0, 0, 0]);
  });

  it('无关键字段不影响任何派生量', () => {
    const b0 = defaultBuildingB();
    const next = patchBuildingParams(b0, { is_showWalls: false });
    expect(next.tile_width).toBe(b0.tile_width);
    expect(next.dg_height).toBe(b0.dg_height);
    expect(next.step_list).toBe(b0.step_list);
    expect(next.use_hallway).toBe(b0.use_hallway);
    expect(next.shoushan).toBe(b0.shoushan);
  });
});

describe('propagateComboPatch', () => {
  it('只下发白名单字段，各子实例按自身 dg_scale / 柱网重算', () => {
    const a = makeInstance(
      'a',
      {
        ...defaultBuildingB(),
        dg_scale: [1, 1, 1],
        template_name: 'A',
        x_rooms: 3,
        hallway_side: 'none',
        use_hallway: false,
      },
      [0, 1, 2],
      [0, 1, 2],
    );
    const b = makeInstance(
      'b',
      {
        ...defaultBuildingB(),
        dg_scale: [0.5, 0.5, 0.5],
        template_name: 'B',
        x_rooms: 5,
        roof_style: ROOF_STYLE.XIESHAN,
        shoushan: 99,
        hallway_side: 'front',
        use_hallway: true,
      },
      [0, 1, 2, 3],
      [0, 1, 2],
    );
    const instances = [a, b];
    const snapshot = cloneBuildingInstances(instances);

    const out = propagateComboPatch(instances, {
      dg_style: 4,
      template_name: '不应下发',
      x_rooms: 9,
      use_hallway: false,
      step_side: 'all',
      step_span: 'each',
    });

    expect(out).not.toBe(instances);
    expect(instances).toEqual(snapshot);
    expect(out[0]).not.toBe(a);
    expect(out[0].b).not.toBe(a.b);

    for (const [index, inst] of out.entries()) {
      // 白名单字段下发 + 派生回写
      expect(inst.b.dg_style).toBe(4);
      expect(inst.b.dg_height).toBeCloseTo(derivedDougongSize(inst.b).dg_height, 10);
      expect(inst.b.dg_extend).toBeCloseTo(derivedDougongSize(inst.b).dg_extend, 10);
      // 非白名单字段保持各实例原值
      expect(inst.b.template_name).toBe(index === 0 ? 'A' : 'B');
      expect(inst.b.x_rooms).toBe(index === 0 ? 3 : 5);
      // use_hallway 特例：按 hallway_side 同步
      expect(inst.b.hallway_side).toBe('none');
      expect(inst.b.use_hallway).toBe(false);
      // 踏跺按各自柱网重写
      expect(inst.b.step_list).toBe(buildStepList(inst.b, inst.netX, inst.netY));
      // 收山按各自参数夹取
      expect(inst.b.shoushan).toBe(clampShoushan(inst.b));
      expect(inst.b.shoushan).toBeLessThanOrEqual(shoushanLimit(inst.b));
      // 实例自身变换 / 柱网不变
      expect(inst.netX).toEqual(instances[index].netX);
      expect(inst.netY).toEqual(instances[index].netY);
      expect(inst.location).toEqual(instances[index].location);
    }
    // 不同 dg_scale 的实例派生结果不同（不能互相借值）
    expect(out[0].b.dg_height).toBeCloseTo(out[1].b.dg_height * 2, 10);
  });

  it('DK 联动按各实例自身 tile_scale 回写瓦作派生量；tile_scale 不在白名单不下发', () => {
    const a = makeInstance('a', { ...defaultBuildingB(), tile_scale: 1 }, [0, 1, 2], [0, 1, 2]);
    const b = makeInstance('b', { ...defaultBuildingB(), tile_scale: 1.5 }, [0, 1, 2], [0, 1, 2]);
    // tile_scale 不是 COMBO_SAFE_KEYS：组合补丁不下发，各实例保持自身值且派生量不动
    expect(COMBO_SAFE_KEYS).not.toContain('tile_scale');
    const scaleOut = propagateComboPatch([a, b], { tile_scale: 1.25 });
    expect(scaleOut[0].b.tile_scale).toBe(1);
    expect(scaleOut[1].b.tile_scale).toBe(1.5);
    expect(scaleOut[0].b.tile_width).toBe(a.b.tile_width);
    expect(scaleOut[1].b.tile_width).toBe(b.b.tile_width);
    expect(scaleOut[0].b.tile_length).toBe(a.b.tile_length);
    expect(scaleOut[1].b.tile_length).toBe(b.b.tile_length);
    expect(scaleOut[0].b.tile_width_real).toBe(a.b.tile_width_real);
    expect(scaleOut[1].b.tile_width_real).toBe(b.b.tile_width_real);

    // DK 在白名单：下发后各实例按自身 tile_scale 分别重算（不互相借值）
    const out = propagateComboPatch([a, b], { DK: 0.08 });
    for (const [index, inst] of out.entries()) {
      const src = [a, b][index];
      expect(inst.b.DK).toBe(0.08);
      expect(inst.b.tile_scale).toBe(src.b.tile_scale);
      const dim = getTileDim(inst.b);
      expect(inst.b.tile_width).toBeCloseTo(dim.dripTileWidth, 6);
      expect(inst.b.tile_length).toBeCloseTo(dim.tileLength, 6);
      const ratio0 = instancesRatio(src.b);
      expect(inst.b.tile_width_real / inst.b.tile_width).toBeCloseTo(ratio0, 5);
    }
    expect(out[1].b.tile_width).toBeCloseTo(out[0].b.tile_width * 1.5, 5);
  });
});

function instancesRatio(b: BData): number {
  return b.tile_width_real / b.tile_width;
}

describe('resolvePresetState / presetLabel', () => {
  it('single 回退默认三间悬山（instances 为 null）', () => {
    const state = resolvePresetState('single');
    expect(state).not.toBeNull();
    expect(state!.presetId).toBe('single');
    expect(state!.b).toEqual(DEFAULT_BDATA);
    expect(state!.instances).toBeNull();
    expect(presetLabel('single')).toBe('单体建筑');
  });

  it('组合预设整组带 instances，且返回深拷贝', () => {
    const combo = COMBO_PRESETS.find((p) => p.single !== true && p.instances.length > 1);
    expect(combo).toBeDefined();
    const source = combo!;
    const state = resolvePresetState(source.id);
    expect(state).not.toBeNull();
    expect(state!.presetId).toBe(source.id);
    expect(state!.b).toEqual(source.instances[0].b);
    expect(state!.instances).toEqual(cloneBuildingInstances(source.instances));
    expect(state!.instances!.length).toBe(source.instances.length);
    expect(presetLabel(source.id)).toBe(source.label);

    state!.b.tile_color = 4;
    state!.instances![0].b.tile_color = 4;
    state!.instances![0].netX.push(99);
    expect(source.instances[0].b.tile_color).toBe(DEFAULT_BDATA.tile_color);
    expect(source.instances[0].netX).not.toContain(99);
  });

  it('单体形式预设只取首实例参数，instances 为 null', () => {
    const single = COMBO_PRESETS.find((p) => p.single === true);
    expect(single).toBeDefined();
    const state = resolvePresetState(single!.id);
    expect(state).not.toBeNull();
    expect(state!.presetId).toBe(single!.id);
    expect(state!.b).toEqual(single!.instances[0].b);
    expect(state!.instances).toBeNull();
  });

  it('未知预设返回 null，presetLabel 原样返回', () => {
    expect(resolvePresetState('不存在的预设')).toBeNull();
    expect(presetLabel('不存在的预设')).toBe('不存在的预设');
  });
});
