// @vitest-environment jsdom
/**
 * 古建 Inspector 面板（BuildingEditor）交互测试
 * - 71 个 BData 字段全部渲染且控件类型匹配，7 个只读字段无输入控件；
 * - 64 个可编辑字段逐个操作均写入 store（无遗漏）；
 * - 连续拖动 2 秒（20 次 input，间隔 100ms）只落 1 条「修改古建参数」历史；
 * - 离散开关 5 次 → 撤销 5 次 / 重做 5 次，store 与面板控件回显同步；
 * - 派生量随源字段刷新（只读行）、组合预设整组替换且锁定柱网，切回 single 恢复默认。
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Inspector from './Inspector';
import {
  BUILDING_GROUPS,
  COMBO_TYPE_OPTIONS,
  TILE_COLOR_NAMES,
  buildingSchemaKeys,
  type BuildingField,
  type ReadonlyField,
} from './buildingFields';
import {
  COMBO_PRESETS,
  DEFAULT_BDATA,
  getTileDim,
  shoushanLimit,
  type BData,
} from '../building/core/spec';
import { makeDecorItem } from '../building/decor';
import { createSceneHistoryAdapter, useSceneStore } from '../scene/sceneStore';
import { createEmptyScene } from '../serializer/serializer';
import { useEditorStore } from '../store/useEditorStore';
import { useUiStore } from './uiStore';
import {
  bindHistoryScene,
  cancelPending,
  redo,
  undo,
  useHistoryStore,
} from '../history/historyStore';

type EditableField = Exclude<BuildingField, ReadonlyField>;

const mounted: Array<{ container: HTMLDivElement; root: Root }> = [];

function resetStores(): void {
  bindHistoryScene(null);
  useSceneStore.getState().detach();
  useSceneStore.setState({ buildings: [] });
  useEditorStore.getState().resetProjectState(createEmptyScene('古建测试'));
  useEditorStore.setState({ mode: 'edit', level: 1, levelDisplayMode: 'ghost', selection: null });
  useUiStore.getState().setCollapsed('inspector', false);
}

function mountInspector(): HTMLDivElement {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(<Inspector />);
  });
  mounted.push({ container, root });
  return container;
}

function unmountAll(): void {
  while (mounted.length > 0) {
    const entry = mounted.pop();
    if (!entry) continue;
    act(() => {
      entry.root.unmount();
    });
    entry.container.remove();
  }
}

function query<T extends Element>(root: ParentNode, selector: string): T {
  const hit = root.querySelector(selector);
  if (hit === null) throw new Error(`找不到元素：${selector}`);
  return hit as T;
}

function rowOf(container: ParentNode, key: string): HTMLElement {
  const rows = container.querySelectorAll<HTMLElement>(`[data-field="${key}"]`);
  if (rows.length !== 1) throw new Error(`字段 ${key} 的 data-field 行数为 ${rows.length}`);
  return rows[0];
}

function setInputValue(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  if (!setter) throw new Error('jsdom 缺少 HTMLInputElement.value setter');
  act(() => {
    setter.call(input, value);
    // React 文本 / 范围 / 数字输入的 onChange 由 input 事件驱动
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

function setSelectValue(select: HTMLSelectElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set;
  if (!setter) throw new Error('jsdom 缺少 HTMLSelectElement.value setter');
  act(() => {
    setter.call(select, value);
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

function clickElement(el: Element): void {
  if (!(el instanceof HTMLElement)) throw new Error('目标不是 HTMLElement');
  act(() => {
    el.click();
  });
}

function currentRec(id: number) {
  const rec = useSceneStore.getState().buildings.find((item) => item.id === id);
  if (!rec) throw new Error(`古建 ${id} 不存在`);
  return rec;
}

function editableFields(): EditableField[] {
  return BUILDING_GROUPS.flatMap((group) => [...group.fields]).filter(
    (field): field is EditableField => field.kind !== 'readonly',
  );
}

let buildingId = 0;

beforeEach(() => {
  resetStores();
  const rec = useSceneStore.getState().addBuilding({
    name: '测试古建',
    location: [2, 0, -1],
    rotationY: 0,
    level: 1,
  });
  buildingId = rec.id;
  useEditorStore.getState().setSelection({ kind: 'building', id: rec.id });
  // 基线 = 已有一栋默认古建；后续面板改动 / 撤销重做都基于这个场景
  bindHistoryScene(createSceneHistoryAdapter());
});

afterEach(() => {
  unmountAll();
  cancelPending();
  bindHistoryScene(null);
  resetStores();
  vi.useRealTimers();
});

describe('装修属性面板（ACA）', () => {
  it('选类型 / 进入拾取工具 / 改参数 / 删除并撤销恢复', () => {
    const item = makeDecorItem('geshan', '1/0#2/0');
    act(() => {
      useSceneStore.getState().setBuildingDecorations(buildingId, [item]);
      useEditorStore.getState().setSelectedDecor(item.id);
    });
    const container = mountInspector();

    // 类型下拉写入工具选项；按钮切换到拾取工具
    setSelectValue(query<HTMLSelectElement>(container, '[aria-label="装修类型"]'), 'railing');
    expect(useEditorStore.getState().decorType).toBe('railing');
    const pickButton = Array.from(container.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('拾取开间添加'),
    );
    expect(pickButton).toBeTruthy();
    clickElement(pickButton!);
    expect(useEditorStore.getState().tool).toBe('building_decor');

    // 选中条的参数控件回显并写回 store
    expect(rowOf(container, 'decor.gap_num').querySelector('input')).toBeTruthy();
    setInputValue(rowOf(container, 'decor.gap_num').querySelector('input')!, '6');
    expect(currentRec(buildingId).decorations[0].params.gap_num).toBe(6);

    // 删除 → 撤销恢复
    clickElement(query(container, `[aria-label="删除装修 ${item.id}"]`));
    expect(currentRec(buildingId).decorations).toHaveLength(0);
    undo();
    expect(currentRec(buildingId).decorations).toHaveLength(1);
  });
});

describe('古建 Inspector 面板渲染覆盖', () => {
  it('71 个字段全部出现，控件类型匹配，7 个只读字段只有展示值', () => {
    const container = mountInspector();
    expect(query<HTMLElement>(container, '[data-editor="building"]')).toBeTruthy();
    expect(query<HTMLElement>(container, '[data-building-tag]').textContent).toContain('古建 ·');

    const schemaKeys = buildingSchemaKeys();
    expect(schemaKeys).toHaveLength(71);
    for (const key of schemaKeys) {
      const row = rowOf(container, key);
      expect(row.isConnected).toBe(true);
    }

    for (const group of BUILDING_GROUPS) {
      const section = query<HTMLElement>(container, `[data-building-group="${group.id}"]`);
      expect(section.textContent).toContain(group.title);
    }
    // 额外一组是按开间摆放的「装修属性（ACA）」
    expect(container.querySelectorAll('[data-building-group]')).toHaveLength(
      BUILDING_GROUPS.length + 1,
    );
    expect(query<HTMLElement>(container, '[data-building-group="decor"]').textContent).toContain(
      '装修属性',
    );

    for (const group of BUILDING_GROUPS) {
      for (const field of group.fields) {
        const row = rowOf(container, String(field.key));
        if (field.kind === 'readonly') {
          const value = query<HTMLElement>(row, `[data-readonly="${String(field.key)}"]`);
          expect(value.getAttribute('data-readonly-source')).toBe(field.source);
          expect(value.textContent?.length ?? 0).toBeGreaterThan(0);
          // 只读行不提供任何可操作控件
          expect(row.querySelectorAll('input, select, textarea, button')).toHaveLength(0);
          continue;
        }
        switch (field.kind) {
          case 'number':
            expect(row.querySelectorAll('input[type="range"]')).toHaveLength(1);
            break;
          case 'select':
            expect(row.querySelectorAll('select')).toHaveLength(1);
            break;
          case 'bool':
            expect(row.querySelectorAll('input[type="checkbox"]')).toHaveLength(1);
            break;
          case 'text':
            expect(row.querySelectorAll('input[type="text"]')).toHaveLength(1);
            break;
          case 'triple':
            expect(row.querySelectorAll('input[type="number"]')).toHaveLength(3);
            break;
          case 'color':
            expect(row.querySelectorAll('button[data-color-index]')).toHaveLength(
              field.palette.length,
            );
            break;
        }
      }
    }

    // 定位字段（非 BData）+ 预设下拉单独渲染
    expect(rowOf(container, 'name')).toBeTruthy();
    expect(rowOf(container, 'location.x')).toBeTruthy();
    expect(rowOf(container, 'location.y')).toBeTruthy();
    expect(rowOf(container, 'location.z')).toBeTruthy();
    expect(rowOf(container, 'rotationY')).toBeTruthy();
    expect(query<HTMLSelectElement>(container, '[aria-label="古建预设"]').value).toBe('single');
    // 单栋不显示组合提示
    expect(container.querySelector('[data-building-combo-note]')).toBeNull();
  });
});

describe('64 个可编辑字段逐个操作', () => {
  it('每个字段都能通过对应控件写入 store（无遗漏 / 不被误设为只读）', () => {
    const container = mountInspector();
    const fields = editableFields();
    expect(fields).toHaveLength(64);

    for (const field of fields) {
      const key = field.key;
      const rec = currentRec(buildingId);
      const prev = rec.b[key] as unknown;
      const row = rowOf(container, String(key));

      switch (field.kind) {
        case 'number': {
          const input = query<HTMLInputElement>(row, 'input[type="range"]');
          const b = rec.b;
          const limit =
            field.dynamicMax === 'shoushan'
              ? Math.max(field.min, Math.floor(shoushanLimit(b) / field.step + 1e-9) * field.step)
              : field.max;
          const maxUp = Math.min(field.max, limit);
          const cur = Number(prev);
          let next = cur === field.min ? Math.min(maxUp, field.min + field.step) : field.min;
          if (next === cur) next = Math.min(maxUp, cur + field.step);
          setInputValue(input, String(next));
          expect(Number(currentRec(buildingId).b[key])).not.toBe(cur);
          break;
        }
        case 'select': {
          const select = query<HTMLSelectElement>(row, 'select');
          const option = field.options.find((item) => String(item.value) !== String(prev));
          if (!option) throw new Error(`字段 ${String(key)} 没有可切换的选项`);
          setSelectValue(select, String(option.value));
          expect(currentRec(buildingId).b[key]).not.toBe(prev);
          break;
        }
        case 'bool': {
          const checkbox = query<HTMLInputElement>(row, 'input[type="checkbox"]');
          clickElement(checkbox);
          expect(currentRec(buildingId).b[key]).not.toBe(prev);
          break;
        }
        case 'text': {
          const input = query<HTMLInputElement>(row, 'input[type="text"]');
          const prevText = String(prev);
          let nextText: string;
          if (key === 'pillar_net') nextText = prevText === 'pillar_hide' ? 'auto' : 'pillar_hide';
          else if (key === 'step_list') {
            nextText = prevText === '1/0#2/0,' ? '0/0#1/0,' : '1/0#2/0,';
          } else nextText = `${prevText}_测试`;
          setInputValue(input, nextText);
          expect(currentRec(buildingId).b[key]).toBe(nextText);
          break;
        }
        case 'triple': {
          const inputs = row.querySelectorAll<HTMLInputElement>('input[type="number"]');
          expect(inputs).toHaveLength(3);
          const cur = Array.isArray(prev) ? Number(prev[0]) : 0;
          let next = cur === field.min ? field.min + field.step : field.min;
          if (next === cur) next = cur + field.step;
          setInputValue(inputs[0], String(next));
          const after = currentRec(buildingId).b[key] as unknown;
          expect(Array.isArray(after)).toBe(true);
          expect((after as number[])[0]).toBeCloseTo(next, 8);
          expect(after).not.toEqual(prev);
          break;
        }
        case 'color': {
          const cur = Number(prev);
          const target = cur === 0 ? 1 : 0;
          expect(target).toBeLessThan(field.palette.length);
          const btn = query<HTMLButtonElement>(row, `button[data-color-index="${target}"]`);
          expect(btn.getAttribute('aria-label')).toContain(TILE_COLOR_NAMES[target]);
          clickElement(btn);
          expect(currentRec(buildingId).b[key]).toBe(target);
          break;
        }
      }
    }

    // 操作完所有字段后取消挂起的合并提交，避免定时器污染其它用例
    act(() => {
      cancelPending();
    });
    expect(currentRec(buildingId).b).not.toEqual(DEFAULT_BDATA);
  });
});

describe('派生只读量联动与组合预设', () => {
  it('改 DK / dg_style 后只读行同步刷新；套用组合预设整组替换并锁定柱网，切回 single 恢复默认', () => {
    const container = mountInspector();
    const rec = currentRec(buildingId);

    // 只读行初始显示
    expect(query<HTMLElement>(container, '[data-readonly="tile_width"]').textContent).toBe(
      `${rec.b.tile_width.toFixed(6)} m`,
    );
    expect(query<HTMLElement>(container, '[data-readonly="tile_width_real"]').textContent).toBe(
      `${rec.b.tile_width_real.toFixed(6)} m`,
    );

    // 改 DK：只读瓦宽 / 瓦长联动
    const dkRow = rowOf(container, 'DK');
    const dkInput = query<HTMLInputElement>(dkRow, 'input[type="range"]');
    setInputValue(dkInput, '0.08');
    let updated = currentRec(buildingId);
    expect(updated.b.DK).toBe(0.08);
    const dim = getTileDim(updated.b);
    expect(query<HTMLElement>(container, '[data-readonly="tile_width"]').textContent).toBe(
      `${dim.dripTileWidth.toFixed(6)} m`,
    );
    expect(query<HTMLElement>(container, '[data-readonly="tile_length"]').textContent).toBe(
      `${dim.tileLength.toFixed(6)} m`,
    );
    expect(updated.b.tile_width).toBeCloseTo(dim.dripTileWidth, 6);

    // 改斗栱档：只读层高 / 出跳联动
    const dgStyleRow = rowOf(container, 'dg_style');
    setSelectValue(query<HTMLSelectElement>(dgStyleRow, 'select'), '4');
    updated = currentRec(buildingId);
    expect(query<HTMLElement>(container, '[data-readonly="dg_height"]').textContent).toBe(
      `${updated.b.dg_height.toFixed(4)} m`,
    );
    expect(query<HTMLElement>(container, '[data-readonly="dg_extend"]').textContent).toBe(
      `${updated.b.dg_extend.toFixed(4)} m`,
    );
    // 预设字段只读：combo_type 中文标签、template_name 文本
    expect(query<HTMLElement>(container, '[data-readonly="template_name"]').textContent).toBe(
      updated.b.template_name,
    );

    // 套用组合预设：整组替换 b + instances，柱网字段锁定并出现组合提示
    const combo = COMBO_PRESETS.find((p) => p.single !== true && p.instances.length > 1);
    expect(combo).toBeDefined();
    const presetSelect = query<HTMLSelectElement>(container, '[aria-label="古建预设"]');
    setSelectValue(presetSelect, combo!.id);
    updated = currentRec(buildingId);
    expect(updated.presetId).toBe(combo!.id);
    expect(updated.instances).not.toBeNull();
    expect(updated.instances).toHaveLength(combo!.instances.length);
    expect(updated.b).toEqual(combo!.instances[0].b);
    expect(updated.b).not.toBe(combo!.instances[0].b);

    const note = query<HTMLElement>(container, '[data-building-combo-note]');
    expect(note.textContent).toContain(`组合建筑（${combo!.instances.length} 个子实例）`);
    expect(
      query<HTMLInputElement>(rowOf(container, 'x_rooms'), 'input[type="range"]').disabled,
    ).toBe(true);
    // pillar_net 不在组合锁定集合内：仍可编辑（只读提示见组合说明）
    expect(
      query<HTMLInputElement>(rowOf(container, 'pillar_net'), 'input[type="text"]').disabled,
    ).toBe(false);
    const comboTypeLabel =
      COMBO_TYPE_OPTIONS.find((item) => item.value === updated.b.combo_type)?.label ??
      updated.b.combo_type;
    expect(query<HTMLElement>(container, '[data-readonly="combo_type"]').textContent).toBe(
      comboTypeLabel,
    );

    // 切回 single：默认三间悬山、instances 清空、锁定解除
    setSelectValue(presetSelect, 'single');
    updated = currentRec(buildingId);
    expect(updated.presetId).toBe('single');
    expect(updated.instances).toBeNull();
    expect(updated.b).toEqual(DEFAULT_BDATA);
    expect(container.querySelector('[data-building-combo-note]')).toBeNull();
    expect(
      query<HTMLInputElement>(rowOf(container, 'x_rooms'), 'input[type="range"]').disabled,
    ).toBe(false);
    expect(query<HTMLElement>(container, '[data-readonly="template_name"]').textContent).toBe(
      DEFAULT_BDATA.template_name,
    );
    act(() => {
      cancelPending();
    });
  });
});

describe('历史合并与撤销回显', () => {
  it('连续拖动 2 秒（20 次 input，间隔 100ms）只产生 1 条「修改古建参数」', () => {
    vi.useFakeTimers();
    const container = mountInspector();
    const baseline = useHistoryStore.getState().states.length;
    expect(baseline).toBeGreaterThanOrEqual(1);

    const input = query<HTMLInputElement>(rowOf(container, 'pillar_height'), 'input[type="range"]');
    const start = DEFAULT_BDATA.pillar_height;
    let lastValue = start;
    for (let tick = 1; tick <= 20; tick += 1) {
      lastValue = 4 + tick * 0.05;
      setInputValue(input, lastValue.toFixed(2));
      act(() => {
        vi.advanceTimersByTime(100);
      });
      // 拖动过程中尚未落步（始终在 200ms 合并窗口内）
      expect(useHistoryStore.getState().states.length).toBe(baseline);
    }
    expect(currentRec(buildingId).b.pillar_height).toBeCloseTo(lastValue, 5);
    expect(useHistoryStore.getState().pendingLabel).toBe('修改古建参数');

    act(() => {
      vi.advanceTimersByTime(250);
    });
    const state = useHistoryStore.getState();
    expect(state.states.length).toBe(baseline + 1);
    expect(state.labels[state.ptr]).toBe('修改古建参数');
    expect(state.pendingTimer).toBeNull();

    // 撤销 1 步回到拖动前，面板滑块同步回显；重做恢复最后值
    let ok = false;
    act(() => {
      ok = undo();
    });
    expect(ok).toBe(true);
    expect(currentRec(buildingId).b.pillar_height).toBe(start);
    expect(Number(query<HTMLInputElement>(rowOf(container, 'pillar_height'), 'input').value)).toBe(
      start,
    );

    act(() => {
      ok = redo();
    });
    expect(ok).toBe(true);
    expect(currentRec(buildingId).b.pillar_height).toBeCloseTo(lastValue, 5);
    expect(Number(query<HTMLInputElement>(rowOf(container, 'pillar_height'), 'input').value)).toBe(
      Number(lastValue.toFixed(2)),
    );
  });

  it('离散开关改 5 次 → 撤销 5 次 / 重做 5 次，store 与面板回显始终同步', () => {
    vi.useFakeTimers();
    const container = mountInspector();
    const keys: Array<keyof BData> = [
      'is_showPlatform',
      'is_showPillars',
      'is_showDougong',
      'is_showBeam',
      'is_showRafter',
    ];
    const baseline = useHistoryStore.getState().states.length;
    for (const key of keys) {
      expect(currentRec(buildingId).b[key]).toBe(true);
      const checkbox = query<HTMLInputElement>(
        rowOf(container, String(key)),
        'input[type="checkbox"]',
      );
      expect(checkbox.checked).toBe(true);
      clickElement(checkbox);
      expect(currentRec(buildingId).b[key]).toBe(false);
      expect(useHistoryStore.getState().undoLabel).toBe('修改古建参数');
    }
    expect(useHistoryStore.getState().states.length).toBe(baseline + keys.length);

    // 撤销 5 次：每一步 store 与 DOM 勾选状态同步恢复
    for (let step = keys.length - 1; step >= 0; step -= 1) {
      expect(useHistoryStore.getState().undoLabel).toBe('修改古建参数');
      let ok = false;
      act(() => {
        ok = undo();
      });
      expect(ok).toBe(true);
      // 撤到基线后无更多可撤销动作
      expect(useHistoryStore.getState().undoLabel).toBe(step > 0 ? '修改古建参数' : '');
      keys.forEach((key, index) => {
        // 撤销到第 step 步：第 step 个开关之后的尚未被点击，仍为 true
        const expected = index >= step;
        expect(currentRec(buildingId).b[key]).toBe(expected);
        const checkbox = query<HTMLInputElement>(
          rowOf(container, String(key)),
          'input[type="checkbox"]',
        );
        expect(checkbox.checked).toBe(expected);
      });
      expect(useHistoryStore.getState().states.length).toBe(baseline + keys.length);
    }

    // 已在基线：再撤销无效
    let extraUndo = true;
    act(() => {
      extraUndo = undo();
    });
    expect(extraUndo).toBe(false);

    // 重做 5 次：逐步再次关闭，回显同步
    for (let step = 0; step < keys.length; step += 1) {
      let ok = false;
      act(() => {
        ok = redo();
      });
      expect(ok).toBe(true);
      keys.forEach((key, index) => {
        const expected = !(index <= step);
        expect(currentRec(buildingId).b[key]).toBe(expected);
        const checkbox = query<HTMLInputElement>(
          rowOf(container, String(key)),
          'input[type="checkbox"]',
        );
        expect(checkbox.checked).toBe(expected);
      });
    }
    expect(useHistoryStore.getState().canRedo).toBe(false);
    // 历史步数仍受单步提交控制：动作名一致、无重复快照
    const labels = useHistoryStore.getState().labels;
    expect(labels.filter((label) => label === '修改古建参数')).toHaveLength(keys.length);
  });

  it('面板删除按钮走 Inspector 删除分支：删除古建并清空选中', () => {
    const container = mountInspector();
    expect(useSceneStore.getState().buildings).toHaveLength(1);
    const deleteBtn = Array.from(container.querySelectorAll('button')).find(
      (btn) => btn.textContent === '删除古建',
    );
    expect(deleteBtn).toBeDefined();
    clickElement(deleteBtn!);
    expect(useSceneStore.getState().buildings).toHaveLength(0);
    expect(useEditorStore.getState().selection).toBeNull();
    expect(container.querySelector('[data-editor="building"]')).toBeNull();
    expect(useHistoryStore.getState().undoLabel).toBe('删除古建');
  });
});
