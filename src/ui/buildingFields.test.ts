/**
 * 古建字段表与 SPEC_DEPS 的覆盖 / 边界单测
 * - 71 个真实 BData 字段在 BUILDING_GROUPS 中一一登记、无遗漏无重复；
 * - 64 个可编辑 + 7 个只读（2 个预设控制 + 5 个派生量）；
 * - SPEC_DEPS 并集覆盖全部 71 字段，且探测表保持细粒度（不把无关字段绑进构件依赖）。
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_BDATA, SPEC_DEPS, type BData } from '../building/core/spec';
import { COMBO_LOCKED_KEYS } from '../building/params';
import {
  BUILDING_GROUPS,
  buildingEditableKeys,
  buildingReadonlyKeys,
  buildingSchemaKeys,
  type BuildingField,
} from './buildingFields';

describe('古建字段表覆盖', () => {
  const dataKeys = Object.keys(DEFAULT_BDATA).sort();
  const schema = buildingSchemaKeys();
  const editable = buildingEditableKeys();
  const readonly = buildingReadonlyKeys();

  it('BData 实际 71 字段，字段表一一对应（无遗漏 / 无重复 / 无表外）', () => {
    expect(dataKeys).toHaveLength(71);
    expect(schema).toHaveLength(71);
    expect(new Set(schema).size).toBe(schema.length);
    expect([...schema].sort()).toEqual(dataKeys);
    expect(editable).toHaveLength(64);
    expect(readonly).toHaveLength(7);
    expect(editable.length + readonly.length).toBe(schema.length);
    expect(new Set(editable).size).toBe(editable.length);
    expect(new Set(readonly).size).toBe(readonly.length);
    expect(editable.filter((key) => readonly.includes(key))).toEqual([]);
  });

  it('只读口径：预设控制 2 个 + 派生量 5 个', () => {
    expect([...readonly].sort()).toEqual(
      [
        'combo_type',
        'template_name',
        'dg_height',
        'dg_extend',
        'tile_width',
        'tile_width_real',
        'tile_length',
      ].sort(),
    );
    const fields: BuildingField[] = BUILDING_GROUPS.flatMap((group) => [...group.fields]);
    const preset = fields.filter((field) => field.kind === 'readonly' && field.source === 'preset');
    const derived = fields.filter(
      (field) => field.kind === 'readonly' && field.source === 'derived',
    );
    expect(preset.map((field) => field.key).sort()).toEqual(['combo_type', 'template_name']);
    expect(derived.map((field) => field.key).sort()).toEqual(
      ['dg_extend', 'dg_height', 'tile_length', 'tile_width', 'tile_width_real'].sort(),
    );
  });

  it('语义分组齐全且分组不重复', () => {
    const ids = BUILDING_GROUPS.map((group) => group.id);
    expect(ids).toEqual([
      'placement',
      'preset',
      'modulus',
      'platform',
      'grid',
      'dougong',
      'roof',
      'tile',
      'visibility',
    ]);
    expect(new Set(ids).size).toBe(ids.length);
    for (const group of BUILDING_GROUPS) expect(group.title.length).toBeGreaterThan(0);
  });

  it('组合模式下锁定的字段与 COMBO_LOCKED_KEYS 一致', () => {
    const locked = BUILDING_GROUPS.flatMap((group) => [...group.fields])
      .filter((field) => 'comboLocks' in field && field.comboLocks === true)
      .map((field) => field.key)
      .sort();
    expect(locked).toEqual([...COMBO_LOCKED_KEYS].sort());
  });

  it('每个字段的控件类型与 BData 值类型匹配', () => {
    for (const group of BUILDING_GROUPS) {
      for (const field of group.fields) {
        const value = DEFAULT_BDATA[field.key as keyof BData];
        if (field.kind === 'readonly') continue;
        if (field.kind === 'number') {
          expect(typeof value).toBe('number');
          expect(Number.isFinite(field.min)).toBe(true);
          expect(field.max).toBeGreaterThanOrEqual(field.min);
          expect(field.step).toBeGreaterThan(0);
        } else if (field.kind === 'select') {
          expect(['number', 'string']).toContain(typeof value);
          expect(field.options.length).toBeGreaterThan(0);
          if (field.numeric === true) expect(typeof value).toBe('number');
          else if (field.key !== 'template_name') {
            // 非数值下拉：默认值必须命中某个选项
            expect(field.options.some((option) => String(option.value) === String(value))).toBe(
              true,
            );
          }
        } else if (field.kind === 'bool') {
          expect(typeof value).toBe('boolean');
        } else if (field.kind === 'text') {
          expect(typeof value).toBe('string');
        } else if (field.kind === 'triple') {
          expect(field.key === 'dg_scale' || field.key === 'roof_qiao_point').toBe(true);
          expect(field.step).toBeGreaterThan(0);
        } else if (field.kind === 'color') {
          expect(typeof value).toBe('number');
          expect(field.palette.length).toBeGreaterThan(0);
        }
      }
    }
  });
});

describe('SPEC_DEPS 覆盖与细粒度', () => {
  const dataKeys = Object.keys(DEFAULT_BDATA).sort();

  it('全部 BData 字段都登记进 SPEC_DEPS，且没有表外 key', () => {
    const union = new Set<string>();
    for (const list of Object.values(SPEC_DEPS)) {
      for (const key of list) union.add(key);
    }
    expect([...union].sort()).toEqual(dataKeys);
    expect(dataKeys.filter((key) => !union.has(key))).toEqual([]);
    expect([...union].filter((key) => !dataKeys.includes(key))).toEqual([]);
  });

  it('每个字段至少映射到一项派生计算（含渲染 / 可见性组）', () => {
    const map = new Map<string, string[]>();
    for (const [name, list] of Object.entries(SPEC_DEPS)) {
      for (const key of list) {
        const bucket = map.get(key) ?? [];
        bucket.push(name);
        map.set(key, bucket);
      }
    }
    for (const key of dataKeys) {
      expect(map.get(key)?.length ?? 0).toBeGreaterThan(0);
    }
    // 抽样：与几何无关的字段不得混进几何表的依赖里
    expect(map.get('pillar_height')).not.toContain('getFloorGrid');
    expect(map.get('is_showPlatform')).toContain('visibility');
    expect(map.get('tile_color')).toContain('tileAppearance');
    expect(map.get('combo_floor_height')).toContain('presetDriven');
  });

  it('代表性表保持细粒度：地板网格只依赖柱网 9 字段，步架数只依赖椽架数', () => {
    expect([...SPEC_DEPS.getFloorGrid].sort()).toEqual(
      ['x_1', 'x_2', 'x_3', 'x_4', 'x_rooms', 'y_1', 'y_2', 'y_3', 'y_rooms'].sort(),
    );
    expect(SPEC_DEPS.purlinStepCount).toEqual(['rafter_count']);
    expect(SPEC_DEPS.getTaimingData).not.toContain('roof_style');
    expect(SPEC_DEPS.getTaimingData).not.toContain('tile_width');
    expect(SPEC_DEPS.getPurlinPos).toContain('juzhe_var');
    expect(SPEC_DEPS.getPurlinPos).toContain('shengqi');
    expect(SPEC_DEPS.getStepData).toContain('step_side');
    expect(SPEC_DEPS.getStepData).toContain('step_span');
    expect(SPEC_DEPS.getRafterData).toContain('use_flyrafter');
    expect(SPEC_DEPS.getGridData).toContain('tile_width_real');
    expect(SPEC_DEPS.getRidgeData).toContain('tile_length');
  });
});
