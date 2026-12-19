/**
 * 古建参数编辑器（Inspector 原生风格）
 * ---------------------------------------------------------------------------
 * 选中古建（selection.kind === 'building'）时由 Inspector 的 Building 分支渲染。
 * 外观完全沿用 pascal-editor Inspector 的控件语言：
 *   · 复用 Inspector.module.css 的 row / val / seg / swatch / checkLabel / actions / tag；
 *   · 可折叠分组标题用本模块自己的 CSS（与 panels 的 panel-head 风格一致：小号大写灰字 + 箭头）；
 *   · 不引入 building-main ParamPanel 的样式与 JSX 结构。
 *
 * 数据流：
 *   rec = useSceneStore.buildings 中当前选中的 BuildingRec（数据源唯一：store）
 *   任意字段改动 → updateBuildingParams(id, patch)（store 内按 building-main 规则联动并产出新 b）
 *     → StageScene 的 useFieldMemo 按 SPEC_DEPS 增量重算，R3F 自动 dispose 被替换的几何
 *   · 滑块连续拖动走 scheduleCommit('修改古建参数', 200)：合并为 1 条历史；
 *   · 下拉 / 开关 / 颜色 / 预设 / 三元组提交走 pushHistory('修改古建参数')。
 *   撤销 / 重做只替换 store 里的 buildings 数组，面板受控回显，不重建 Canvas / 不重载贴图。
 */
import { memo, useState, type ReactNode } from 'react';
import { COMBO_PRESETS, shoushanLimit, type BData } from '../building/core/spec';
import { presetLabel } from '../building/params';
import type { BuildingMetaPatch, BuildingParamsPatch, BuildingRec } from '../building/types';
import { pushHistory, scheduleCommit } from '../history/historyStore';
import { useSceneStore } from '../scene/sceneStore';
import { useEditorStore } from '../store/useEditorStore';
import inspector from './Inspector.module.css';
import styles from './BuildingEditor.module.css';
import {
  BUILDING_GROUPS,
  COMBO_TYPE_OPTIONS,
  TILE_COLOR_NAMES,
  type BoolField,
  type BuildingField,
  type ColorField,
  type NumberField,
  type ReadonlyField,
  type SelectField,
  type TextField,
  type TripleField,
} from './buildingFields';

/** 历史标签（与验收口径一致：连续拖动合并为一条「修改古建参数」） */
const HISTORY_LABEL = '修改古建参数';

/** 组合滑块防抖：停手 200ms 后落一步历史 */
const SCHEDULE_DELAY = 200;

const AXIS_LABELS = ['x', 'y', 'z'] as const;

/** 浮点步进 → 小数位（0.05 → 2，0.001 → 3，1 → 0） */
function decimalsOfStep(step: number): number {
  const text = String(step);
  const dot = text.indexOf('.');
  return dot < 0 ? 0 : text.length - dot - 1;
}

/** 按 step 精度取整，避免 range 产生 0.30000000000000004 这类脏值 */
function quantize(value: number, step: number): number {
  const digits = decimalsOfStep(step);
  return digits === 0 ? Math.round(value) : Number(value.toFixed(digits));
}

function numberDecimals(field: NumberField): number {
  if (field.decimals !== undefined) return field.decimals;
  if (field.scale !== undefined) return 0;
  if (field.step >= 1) return 0;
  return field.step < 0.01 ? 3 : 2;
}

/** Inspector 风格标签头（与 Inspector.tsx 的 Row 同构，直接复用其 CSS） */
function Row({
  label,
  children,
  title,
  fieldKey,
}: {
  label: string;
  children: ReactNode;
  title?: string;
  fieldKey?: string;
}): JSX.Element {
  return (
    <div className={inspector.row} title={title} data-field={fieldKey}>
      <label>{label}</label>
      {children}
    </div>
  );
}

function NumberRow({
  field,
  b,
  locked,
  onPatch,
}: {
  field: NumberField;
  b: BData;
  locked: boolean;
  onPatch: (patch: BuildingParamsPatch, immediate: boolean) => void;
}): JSX.Element {
  const raw = b[field.key] as number;
  // 收山：上限由源码 shoushanLimit 决定（随屋顶形式 / 架数 / 斗口变化）
  const limit = field.dynamicMax === 'shoushan' ? shoushanLimit(b) : Infinity;
  const maxUp = Number.isFinite(limit)
    ? Math.max(field.min, Math.min(field.max, Math.floor(limit / field.step + 1e-9) * field.step))
    : field.max;
  const sliderValue = Math.min(maxUp, Math.max(field.min, raw));
  const shownValue = Number.isFinite(limit) ? Math.min(raw, maxUp) : raw;
  const shown = (shownValue * (field.scale ?? 1)).toFixed(numberDecimals(field));
  return (
    <Row label={field.label} title={field.note} fieldKey={field.key}>
      <input
        type="range"
        aria-label={field.label}
        min={field.min}
        max={maxUp}
        step={field.step}
        value={sliderValue}
        disabled={locked}
        onChange={(event) =>
          onPatch(
            {
              [field.key]: quantize(Number(event.target.value), field.step),
            } as BuildingParamsPatch,
            false,
          )
        }
      />
      <span className={inspector.val}>
        {shown}
        {field.unit ? ` ${field.unit}` : ''}
      </span>
    </Row>
  );
}

function SelectRow({
  field,
  b,
  locked,
  onPatch,
}: {
  field: SelectField;
  b: BData;
  locked: boolean;
  onPatch: (patch: BuildingParamsPatch, immediate: boolean) => void;
}): JSX.Element {
  const current = b[field.key] as string | number;
  const currentText = String(current);
  const known = field.options.some((option) => String(option.value) === currentText);
  const id = `building-${field.key}`;
  return (
    <Row label={field.label} title={field.note} fieldKey={field.key}>
      <select
        id={id}
        className={inspector.full}
        aria-label={field.label}
        value={currentText}
        disabled={locked}
        onChange={(event) =>
          onPatch(
            {
              [field.key]: field.numeric ? Number(event.target.value) : event.target.value,
            } as BuildingParamsPatch,
            true,
          )
        }
      >
        {!known && <option value={currentText}>{currentText}</option>}
        {field.options.map((option) => (
          <option key={String(option.value)} value={String(option.value)}>
            {option.label}
          </option>
        ))}
      </select>
    </Row>
  );
}

function BoolRow({
  field,
  b,
  onPatch,
}: {
  field: BoolField;
  b: BData;
  onPatch: (patch: BuildingParamsPatch, immediate: boolean) => void;
}): JSX.Element {
  const checked = b[field.key] as boolean;
  return (
    <Row label={field.label} title={field.note} fieldKey={field.key}>
      <label className={`${inspector.checkLabel} ${styles.checkCell}`}>
        <input
          type="checkbox"
          className={inspector.checkInput}
          aria-label={field.label}
          checked={checked}
          onChange={(event) => {
            const next = event.target.checked;
            if (field.key === 'use_hallway') {
              // use_hallway 是派生布尔：同步写回 hallway_side（关 = none，开 = 周围廊）
              onPatch(
                {
                  use_hallway: next,
                  hallway_side: next
                    ? b.hallway_side === 'none'
                      ? 'all'
                      : b.hallway_side
                    : 'none',
                },
                true,
              );
              return;
            }
            onPatch({ [field.key]: next } as BuildingParamsPatch, true);
          }}
        />
        <span>{checked ? '开' : '关'}</span>
      </label>
    </Row>
  );
}

function TextRow({
  field,
  b,
  locked,
  onPatch,
}: {
  field: TextField;
  b: BData;
  locked: boolean;
  onPatch: (patch: BuildingParamsPatch, immediate: boolean) => void;
}): JSX.Element {
  const value = b[field.key] as string;
  return (
    <Row label={field.label} title={field.note} fieldKey={field.key}>
      <input
        type="text"
        className={styles.textInput}
        aria-label={field.label}
        value={value}
        placeholder={field.placeholder}
        disabled={locked}
        spellCheck={false}
        onChange={(event) =>
          onPatch({ [field.key]: event.target.value } as BuildingParamsPatch, false)
        }
      />
    </Row>
  );
}

function TripleRow({
  field,
  b,
  onPatch,
}: {
  field: TripleField;
  b: BData;
  onPatch: (patch: BuildingParamsPatch, immediate: boolean) => void;
}): JSX.Element {
  const value = b[field.key] as [number, number, number] | null;
  const setAxis = (axis: number, text: string): void => {
    if (text === '') return;
    const parsed = Number(text);
    if (!Number.isFinite(parsed)) return;
    const next: [number, number, number] =
      value === null ? [0, 0, 0] : [value[0], value[1], value[2]];
    next[axis] = parsed;
    onPatch({ [field.key]: next } as BuildingParamsPatch, false);
  };
  return (
    <div className={styles.tripleRow} title={field.note} data-field={field.key}>
      <label>{field.label}</label>
      <div className={styles.tripleInputs}>
        {AXIS_LABELS.map((axis, index) => (
          <input
            key={axis}
            type="number"
            className={styles.numInput}
            aria-label={`${field.label} ${axis}`}
            min={field.min}
            max={field.max}
            step={field.step}
            value={value === null ? '' : value[index]}
            placeholder={field.nullable && value === null ? '—' : undefined}
            onChange={(event) => setAxis(index, event.target.value)}
          />
        ))}
      </div>
      {field.nullable === true && value !== null && (
        <button
          type="button"
          className={styles.tripleClear}
          title="清空为 null（无翼角屋顶）"
          onClick={() => onPatch({ [field.key]: null } as BuildingParamsPatch, true)}
        >
          清空（空值）
        </button>
      )}
    </div>
  );
}

function ColorRow({
  field,
  b,
  onPatch,
}: {
  field: ColorField;
  b: BData;
  onPatch: (patch: BuildingParamsPatch, immediate: boolean) => void;
}): JSX.Element {
  const current = Math.round(b[field.key] as number);
  return (
    <Row label={field.label} title={field.note} fieldKey={field.key}>
      <div className={inspector.span}>
        <div className={inspector.swatchRow}>
          {field.palette.map((hex, index) => {
            const name = TILE_COLOR_NAMES[index] ?? `瓦色 ${index}`;
            return (
              <button
                key={hex}
                type="button"
                className={`${inspector.swatch} ${current === index ? inspector.swatchActive : ''}`}
                style={{ background: hex }}
                title={`${name}（${index}）`}
                aria-label={`${field.label}：${name}`}
                data-color-index={index}
                onClick={() => onPatch({ [field.key]: index } as BuildingParamsPatch, true)}
              />
            );
          })}
        </div>
      </div>
    </Row>
  );
}

/** 只读行：DK 预乘派生量 / 预设控制字段（值随 store 里的 b 同步刷新，不提供可拖控件） */
function ReadonlyRow({ field, b }: { field: ReadonlyField; b: BData }): JSX.Element {
  const raw = b[field.key] as unknown;
  let text: string;
  if (typeof raw === 'number') {
    const digits = field.decimals ?? 4;
    text = `${raw.toFixed(digits)}${field.unit ? ` ${field.unit}` : ''}`;
  } else if (typeof raw === 'string') {
    if (field.key === 'combo_type') {
      const option = COMBO_TYPE_OPTIONS.find((item) => item.value === raw);
      text = option ? option.label : raw || '—';
    } else {
      text = raw.length > 0 ? raw : '—';
    }
  } else {
    text = raw === null || raw === undefined ? '—' : String(raw);
  }
  return (
    <Row label={field.label} title={field.note} fieldKey={String(field.key)}>
      <span
        className={`${inspector.valRight} ${styles.readonlyVal}`}
        data-readonly={String(field.key)}
        data-readonly-source={field.source}
      >
        {text}
      </span>
    </Row>
  );
}

function FieldRow({
  field,
  b,
  combo,
  onPatch,
}: {
  field: BuildingField;
  b: BData;
  combo: boolean;
  onPatch: (patch: BuildingParamsPatch, immediate: boolean) => void;
}): JSX.Element {
  const locked = combo && 'comboLocks' in field && field.comboLocks === true;
  switch (field.kind) {
    case 'number':
      return <NumberRow field={field} b={b} locked={locked} onPatch={onPatch} />;
    case 'select':
      return <SelectRow field={field} b={b} locked={locked} onPatch={onPatch} />;
    case 'bool':
      return <BoolRow field={field} b={b} onPatch={onPatch} />;
    case 'text':
      return <TextRow field={field} b={b} locked={locked} onPatch={onPatch} />;
    case 'triple':
      return <TripleRow field={field} b={b} onPatch={onPatch} />;
    case 'color':
      return <ColorRow field={field} b={b} onPatch={onPatch} />;
    case 'readonly':
      return <ReadonlyRow field={field} b={b} />;
    default:
      return <></>;
  }
}

export interface BuildingEditorProps {
  rec: BuildingRec;
  onDelete: () => void;
}

export const BuildingEditor = memo(function BuildingEditor({
  rec,
  onDelete,
}: BuildingEditorProps): JSX.Element {
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const levels = useEditorStore((state) => state.levels);
  const combo = rec.instances !== null && rec.instances.length > 1;
  const b = rec.b;

  const toggleGroup = (id: string): void => {
    setCollapsed((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const applyParams = (patch: BuildingParamsPatch, immediate: boolean): void => {
    if (!useSceneStore.getState().updateBuildingParams(rec.id, patch)) return;
    if (immediate) pushHistory(HISTORY_LABEL);
    else scheduleCommit(HISTORY_LABEL, SCHEDULE_DELAY);
  };

  const applyMeta = (patch: BuildingMetaPatch, immediate: boolean): void => {
    if (!useSceneStore.getState().updateBuilding(rec.id, patch)) return;
    if (immediate) pushHistory(HISTORY_LABEL);
    else scheduleCommit(HISTORY_LABEL, SCHEDULE_DELAY);
  };

  const applyPreset = (presetId: string): void => {
    if (presetId === rec.presetId) return;
    if (!useSceneStore.getState().setBuildingPreset(rec.id, presetId)) return;
    pushHistory(HISTORY_LABEL);
  };

  const setLocationAxis = (axis: 0 | 1 | 2, value: number): void => {
    const next: [number, number, number] = [rec.location[0], rec.location[1], rec.location[2]];
    next[axis] = value;
    applyMeta({ location: next }, false);
  };

  const presetOptions: { value: string; label: string }[] = [
    { value: 'single', label: '单体建筑（默认参数）' },
    ...COMBO_PRESETS.map((preset) => ({ value: preset.id, label: preset.label })),
  ];
  const presetKnown = presetOptions.some((option) => option.value === rec.presetId);
  const rotationDeg = (rec.rotationY * 180) / Math.PI;
  const levelKnown = levels.some((level) => level.id === rec.level);

  const renderPlacement = (): ReactNode => (
    <>
      <Row label="名称" fieldKey="name">
        <input
          type="text"
          className={styles.textInput}
          aria-label="古建名称"
          value={rec.name}
          spellCheck={false}
          onChange={(event) => applyMeta({ name: event.target.value }, false)}
        />
      </Row>
      <Row label="楼层" fieldKey="level">
        <select
          className={inspector.full}
          aria-label="所属楼层"
          value={String(rec.level)}
          onChange={(event) => applyMeta({ level: Number(event.target.value) }, true)}
        >
          {!levelKnown && <option value={String(rec.level)}>{`${rec.level} 层`}</option>}
          {levels.map((level) => (
            <option key={level.id} value={String(level.id)}>
              {level.name}
            </option>
          ))}
        </select>
      </Row>
      <Row label="X 坐标" title="古建根节点世界 X（米）" fieldKey="location.x">
        <input
          type="range"
          aria-label="X 坐标"
          min={-40}
          max={40}
          step={0.1}
          value={Math.min(40, Math.max(-40, rec.location[0]))}
          onChange={(event) => setLocationAxis(0, quantize(Number(event.target.value), 0.1))}
        />
        <span className={inspector.val}>{rec.location[0].toFixed(2)} m</span>
      </Row>
      <Row label="Y 标高" title="古建根节点世界 Y / 地面标高（米）" fieldKey="location.y">
        <input
          type="range"
          aria-label="Y 标高"
          min={-5}
          max={30}
          step={0.05}
          value={Math.min(30, Math.max(-5, rec.location[1]))}
          onChange={(event) => setLocationAxis(1, quantize(Number(event.target.value), 0.05))}
        />
        <span className={inspector.val}>{rec.location[1].toFixed(2)} m</span>
      </Row>
      <Row label="Z 坐标" title="古建根节点世界 Z（米）" fieldKey="location.z">
        <input
          type="range"
          aria-label="Z 坐标"
          min={-40}
          max={40}
          step={0.1}
          value={Math.min(40, Math.max(-40, rec.location[2]))}
          onChange={(event) => setLocationAxis(2, quantize(Number(event.target.value), 0.1))}
        />
        <span className={inspector.val}>{rec.location[2].toFixed(2)} m</span>
      </Row>
      <Row label="朝向" title="绕 Y 轴旋转（度）" fieldKey="rotationY">
        <input
          type="range"
          aria-label="朝向"
          min={-180}
          max={180}
          step={1}
          value={Math.min(180, Math.max(-180, Math.round(rotationDeg)))}
          onChange={(event) =>
            applyMeta({ rotationY: (Number(event.target.value) * Math.PI) / 180 }, false)
          }
        />
        <span className={inspector.val}>{Math.round(rotationDeg)}°</span>
      </Row>
    </>
  );

  const renderPreset = (): ReactNode => (
    <Row
      label="预设"
      title="套用 building-main 组合预设：整组替换参数、组合类型与模板名（含子实例）"
      fieldKey="presetId"
    >
      <select
        className={inspector.full}
        aria-label="古建预设"
        value={rec.presetId}
        onChange={(event) => applyPreset(event.target.value)}
      >
        {!presetKnown && <option value={rec.presetId}>{rec.presetId}</option>}
        {presetOptions.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </Row>
  );

  return (
    <div data-editor="building">
      <span className={inspector.tag} data-building-tag>
        古建 · {presetLabel(rec.presetId)}
      </span>
      {combo && (
        <div className={styles.comboNote} data-building-combo-note>
          组合建筑（{rec.instances?.length ?? 0} 个子实例）：参数同步到各子实例，柱网 /
          插柱为实测值已锁定。
        </div>
      )}
      {BUILDING_GROUPS.map((group) => {
        const isCollapsed = collapsed[group.id] === true;
        return (
          <section key={group.id} className={styles.group} data-building-group={group.id}>
            <button
              type="button"
              className={styles.groupHead}
              aria-expanded={!isCollapsed}
              aria-label={`${isCollapsed ? '展开' : '折叠'}${group.title}`}
              onClick={() => toggleGroup(group.id)}
            >
              <span>{group.title}</span>
              <span className={`${styles.chev} ${isCollapsed ? styles.chevCollapsed : ''}`}>⌄</span>
            </button>
            {!isCollapsed && (
              <div className={styles.groupBody}>
                {group.id === 'placement' && renderPlacement()}
                {group.id === 'preset' && renderPreset()}
                {group.fields.map((field) => (
                  <FieldRow
                    key={String(field.key)}
                    field={field}
                    b={b}
                    combo={combo}
                    onPatch={applyParams}
                  />
                ))}
              </div>
            )}
          </section>
        );
      })}
      <div className={inspector.actions}>
        <button type="button" className={inspector.danger} onClick={onDelete}>
          删除古建
        </button>
      </div>
    </div>
  );
});
