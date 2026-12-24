/**
 * 海洋全量参数面板（编辑器海岸环境与全屏海洋场景共用）：
 * 按上游 WaterThreeJS-main/src/main.js 的 10 个 GUI 分组完整暴露 53 个可调参数。
 */
import { useState } from 'react';
import {
  OCEAN_PARAM_GROUPS,
  OCEAN_PARAMS,
  type OceanParamSpec,
  type OceanParamValue,
  type OceanParamValues,
} from '../ocean/oceanParams';
import type { EnvParamSpec } from '../ocean/environmentParams';
import { OCEAN_PRESET_NAMES } from '../ocean/presets';
import styles from './OceanParamsPanel.module.css';

interface OceanParamsPanelProps {
  preset: string;
  values: OceanParamValues;
  onPresetChange: (name: string) => void;
  onParamChange: (id: string, value: OceanParamValue) => void;
  /** 全屏海洋用按钮组（保留原有 data-ocean-preset 选择器）；海岸面板用下拉或隐藏 */
  presetMode?: 'buttons' | 'select' | 'hidden';
  actions?: ReadonlyArray<{ label: string; onClick: () => void }>;
  /** 覆盖分组与参数表（统一环境面板传入 ENV_PARAM_GROUPS / ENV_PARAMS） */
  groups?: readonly { id: string; label: string; seaOnly?: boolean }[];
  params?: readonly (OceanParamSpec | EnvParamSpec)[];
  title?: string;
  /** 当前是否启用海面层：无海岸时海面专属分组标注「仅海岸」 */
  seaActive?: boolean;
}

function formatValue(spec: OceanParamSpec | EnvParamSpec, value: number): string {
  const step = spec.step ?? 0.01;
  if (step >= 1) return String(Math.round(value));
  if (step >= 0.1) return value.toFixed(1);
  if (step >= 0.01) return value.toFixed(2);
  if (step >= 0.001) return value.toFixed(3);
  return value.toFixed(4);
}

function ParamRow({
  spec,
  value,
  onChange,
}: {
  spec: OceanParamSpec | EnvParamSpec;
  value: OceanParamValue;
  onChange: (value: OceanParamValue) => void;
}): JSX.Element {
  if (spec.kind === 'boolean') {
    return (
      <label className={styles.row} data-ocean-param={spec.id}>
        <span className={styles.rowLabel}>{spec.label}</span>
        <input
          type="checkbox"
          checked={Boolean(value)}
          onChange={(event) => onChange(event.target.checked)}
        />
      </label>
    );
  }
  if (spec.kind === 'color') {
    const hex = typeof value === 'string' ? value : spec.defaultValue;
    return (
      <label className={styles.row} data-ocean-param={spec.id}>
        <span className={styles.rowLabel}>{spec.label}</span>
        <input
          type="color"
          value={typeof hex === 'string' ? hex : '#ffffff'}
          onChange={(event) => onChange(event.target.value)}
        />
        <span className={styles.rowValue}>{hex}</span>
      </label>
    );
  }
  return (
    <label className={styles.row} data-ocean-param={spec.id}>
      <span className={styles.rowLabel}>{spec.label}</span>
      <input
        type="range"
        min={spec.min}
        max={spec.max}
        step={spec.step}
        value={Number(value)}
        onChange={(event) => onChange(Number(event.target.value))}
      />
      <span className={styles.rowValue}>{formatValue(spec, Number(value))}</span>
    </label>
  );
}

export default function OceanParamsPanel({
  preset,
  values,
  onPresetChange,
  onParamChange,
  presetMode = 'buttons',
  actions,
  groups = OCEAN_PARAM_GROUPS,
  params = OCEAN_PARAMS,
  title = '海洋参数 · 53 项',
  seaActive = true,
}: OceanParamsPanelProps): JSX.Element {
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const allCollapsed = collapsed.size === groups.length;

  const toggleGroup = (id: string): void => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <div className={styles.panel} data-ocean-params-panel>
      <div className={styles.toolbar}>
        <span className={styles.toolbarTitle}>{title}</span>
        <button
          type="button"
          className={styles.toolBtn}
          onClick={() =>
            setCollapsed(allCollapsed ? new Set() : new Set(groups.map((g) => g.id)))
          }
        >
          {allCollapsed ? '全部展开' : '全部收起'}
        </button>
      </div>

      {presetMode === 'buttons' && (
        <div className={styles.presets}>
          {OCEAN_PRESET_NAMES.map((name) => (
            <button
              key={name}
              type="button"
              className={`${styles.presetBtn} ${preset === name ? styles.presetActive : ''}`}
              data-ocean-preset={name}
              aria-pressed={preset === name}
              onClick={() => onPresetChange(name)}
            >
              {name}
            </button>
          ))}
        </div>
      )}
      {presetMode === 'select' && (
        <label className={styles.row}>
          <span className={styles.rowLabel}>电影预设</span>
          <select
            className={styles.select}
            value={preset}
            data-ocean-preset-select
            onChange={(event) => onPresetChange(event.target.value)}
          >
            {OCEAN_PRESET_NAMES.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </label>
      )}

      {groups.map((group) => {
        const isCollapsed = collapsed.has(group.id);
        const specs = params.filter((s) => s.group === group.id);
        const seaOnlyInactive = group.seaOnly === true && !seaActive;
        return (
          <div key={group.id} className={styles.section}>
            <button
              type="button"
              className={styles.sectionTitle}
              aria-expanded={!isCollapsed}
              onClick={() => toggleGroup(group.id)}
            >
              <span className={styles.caret}>{isCollapsed ? '▸' : '▾'}</span>
              {group.label}
              {seaOnlyInactive && <span className={styles.seaOnly}>仅海岸</span>}
            </button>
            {!isCollapsed && (
              <div className={styles.rows}>
                {specs.map((spec) => (
                  <ParamRow
                    key={spec.id}
                    spec={spec}
                    value={values[spec.id] ?? spec.defaultValue}
                    onChange={(value) => onParamChange(spec.id, value)}
                  />
                ))}
              </div>
            )}
          </div>
        );
      })}

      {actions && actions.length > 0 && (
        <div className={styles.actions}>
          {actions.map((action) => (
            <button key={action.label} type="button" className={styles.actionBtn} onClick={action.onClick}>
              {action.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
