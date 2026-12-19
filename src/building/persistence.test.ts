/**
 * 古建持久化往返单测
 * - 71 个 BData 字段 + 组合 instances 经 serializeSceneJSON → parseSceneJSON 往返值一致、幂等；
 * - 读档对缺省 / 非法 / 重复 id 做归一：b 走 normalizeBData，空 instances → null，id 补正。
 */
import { describe, expect, it } from 'vitest';
import { COMBO_PRESETS, DEFAULT_BDATA, normalizeBData, type BData } from './core/spec';
import { cloneBData, cloneBuildingInstances, resolvePresetState } from './params';
import type { BuildingRec } from './types';
import { createEmptyScene, parseSceneJSON, serializeSceneJSON } from '../serializer/serializer';
import { DEFAULT_BUILDING_NAME, DEFAULT_BUILDING_PRESET_ID } from '../serializer/defaults';

/** 把默认 BData 的每个字段都改成合法但不同的值（用于证明 71 字段无一被裁剪 / 回退默认） */
function makeCustomB(): BData {
  const b: Record<string, unknown> = { ...DEFAULT_BDATA };
  for (const key of Object.keys(DEFAULT_BDATA) as (keyof BData)[]) {
    const def = DEFAULT_BDATA[key];
    if (key === 'roof_qiao_point') {
      b[key] = [1.25, -2.5, 3.75];
    } else if (Array.isArray(def)) {
      b[key] = def.map((value, index) => Number((value + 0.05 * (index + 1)).toFixed(4)));
    } else if (typeof def === 'boolean') {
      b[key] = !def;
    } else if (typeof def === 'number') {
      b[key] = def + 0.25;
    } else if (typeof def === 'string') {
      b[key] = 'changed';
    }
  }
  // 特殊字段用真实枚举 / 结构，避免被归一化视为非法而回退默认
  b.step_side = 'all';
  b.step_span = 'each';
  b.hallway_side = 'front';
  b.use_hallway = true;
  b.pillar_net = 'pillar_hide';
  b.step_list = '0/0#1/0,';
  b.combo_type = 'combo_double_eave';
  b.template_name = '自定义模板';
  b.tile_color = 1;
  b.tile_alt_color = 2;
  b.dg_scale = [0.9, 0.85, 0.8];
  return b as unknown as BData;
}

describe('古建存档往返', () => {
  it('单栋 71 字段 + 组合实例完整往返，且二次序列化字节一致', () => {
    const customB = makeCustomB();
    // 确认测试数据确实改动了全部 71 个字段
    const changed = (Object.keys(DEFAULT_BDATA) as (keyof BData)[]).filter(
      (key) => JSON.stringify(customB[key]) !== JSON.stringify(DEFAULT_BDATA[key]),
    );
    expect(changed).toHaveLength(71);

    const comboPreset = COMBO_PRESETS.find((p) => p.single !== true && p.instances.length > 1);
    expect(comboPreset).toBeDefined();
    const resolved = resolvePresetState(comboPreset!.id);
    expect(resolved?.instances).not.toBeNull();

    const buildings: BuildingRec[] = [
      {
        id: 4,
        name: '自定义单栋',
        b: cloneBData(customB),
        presetId: 'single',
        instances: null,
        location: [3.5, 0.25, -2.75],
        rotationY: 0.75,
        level: 2,
        decorations: [],
      },
      {
        id: 9,
        name: '组合楼阁',
        b: cloneBData(resolved!.b),
        presetId: resolved!.presetId,
        instances: cloneBuildingInstances(resolved!.instances!),
        location: [-6, 0.5, 4],
        rotationY: -1.25,
        level: 3,
        decorations: [],
      },
    ];
    const scene = createEmptyScene('古建往返');
    scene.buildings = buildings;

    const json = serializeSceneJSON(scene, true);
    const parsed = parseSceneJSON(json);
    expect(parsed.buildings).toHaveLength(2);
    expect(parsed.buildings[0]).toEqual(buildings[0]);
    expect(parsed.buildings[1]).toEqual(buildings[1]);
    expect(Object.keys(parsed.buildings[0].b)).toHaveLength(71);
    expect(parsed.buildings[0].b).toEqual(customB);
    // 派生量按存档值原样保留（不被读档重算覆盖）
    expect(parsed.buildings[0].b.tile_width).toBe(customB.tile_width);
    expect(parsed.buildings[0].b.tile_width_real).toBe(customB.tile_width_real);
    expect(parsed.buildings[0].b.tile_length).toBe(customB.tile_length);
    expect(parsed.buildings[0].b.dg_height).toBe(customB.dg_height);
    expect(parsed.buildings[0].b.dg_extend).toBe(customB.dg_extend);

    // 导入后再导出与第一次导出逐字节一致
    expect(serializeSceneJSON(parsed, true)).toBe(json);
  });

  it('旧档没有 buildings 字段时补空数组；createEmptyScene 默认带 buildings: []', () => {
    const scene = createEmptyScene('旧档');
    expect(scene.buildings).toEqual([]);
    const raw: Record<string, unknown> = JSON.parse(serializeSceneJSON(scene));
    delete raw.buildings;
    const parsed = parseSceneJSON(JSON.stringify(raw));
    expect(parsed.buildings).toEqual([]);
  });

  it('读档归一：缺失 / 重复 id 按顺序补正，非法字段回退默认，空 instances 归为 null', () => {
    const scene = createEmptyScene('归一');
    const raw: Record<string, unknown> = JSON.parse(serializeSceneJSON(scene));
    const badB: Record<string, unknown> = {
      ...DEFAULT_BDATA,
      DK: 'not-a-number',
      dg_scale: [1, 2],
      roof_qiao_point: null,
      tile_color: 123, // 数字合法，归一保留（不按枚举夹取）
    };
    raw.buildings = [
      {
        id: 0,
        name: '',
        b: badB,
        presetId: '未知预设',
        instances: [],
        location: [1, Number.NaN, 3],
        rotationY: Number.NaN,
        level: 0,
      },
      {
        id: 1, // 与第一条补正后的 id=1 冲突 → 顺延为 2
        name: '第二栋',
        b: { ...DEFAULT_BDATA, DK: 0.08 },
        presetId: 'single',
        instances: [
          {
            id: 'main',
            name: '主体',
            b: { ...DEFAULT_BDATA, DK: 0.08 },
            netX: [0, 1.2, 'bad', Number.NaN, 2.4],
            netY: [0, 1],
            location: [1, 2, 3],
            rotation: [0, 0.5, 0],
            comboType: 'main',
          },
        ],
        location: [1, 2, 3],
        rotationY: 0.5,
        level: 2,
      },
    ];
    const parsed = parseSceneJSON(JSON.stringify(raw));
    expect(parsed.buildings).toHaveLength(2);

    const first = parsed.buildings[0];
    expect(first.id).toBe(1);
    expect(first.name).toBe(DEFAULT_BUILDING_NAME);
    expect(first.presetId).toBe('未知预设');
    expect(first.instances).toBeNull(); // 空数组 → null
    expect(first.location).toEqual([0, 0, 0]);
    expect(first.rotationY).toBe(0);
    expect(first.level).toBe(1);
    expect(first.b.DK).toBe(DEFAULT_BDATA.DK);
    expect(first.b.dg_scale).toEqual(DEFAULT_BDATA.dg_scale);
    expect(first.b.roof_qiao_point).toBeNull();
    expect(first.b.tile_color).toBe(123);
    // 与直接归一结果一致
    const expectedB = normalizeBData(badB);
    expect(first.b).toEqual(expectedB);

    const second = parsed.buildings[1];
    expect(second.id).toBe(2);
    expect(second.name).toBe('第二栋');
    expect(second.instances).toHaveLength(1);
    expect(second.instances![0].netX).toEqual([0, 1.2, 2.4]); // 非数字项丢弃
    expect(second.instances![0].b.DK).toBe(0.08);

    // 再序列化 / 再解析保持稳定（id 补正幂等）
    const stable = parseSceneJSON(serializeSceneJSON(parsed));
    expect(stable.buildings.map((b) => b.id)).toEqual([1, 2]);
    expect(stable.buildings).toEqual(parsed.buildings);
    // 默认 presetId 兜底测试：缺 presetId 时取 single
    const rawDefault = createEmptyScene('缺字段');
    const raw2: Record<string, unknown> = JSON.parse(serializeSceneJSON(rawDefault));
    raw2.buildings = [{ b: {} }];
    const parsed2 = parseSceneJSON(JSON.stringify(raw2));
    expect(parsed2.buildings[0].presetId).toBe(DEFAULT_BUILDING_PRESET_ID);
    expect(parsed2.buildings[0].b).toEqual(DEFAULT_BDATA);
  });
});
