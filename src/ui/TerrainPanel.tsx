/** 地形子面板：抬高 / 下压 / 平整 / 平滑 + 笔刷半径与强度 */
import type { TerrainMode } from '../types';
import common from './panels.module.css';
import styles from './SubPanels.module.css';
import { useEditorStore } from '../store/useEditorStore';
import { useUiStore } from './uiStore';

const TERRAIN_MODES: ReadonlyArray<{ id: TerrainMode; label: string; en: string }> = [
  { id: 'raise', label: '抬高', en: 'Raise' },
  { id: 'lower', label: '下压', en: 'Lower' },
  { id: 'flatten', label: '平整', en: 'Flatten' },
  { id: 'smooth', label: '平滑', en: 'Smooth' },
];

export default function TerrainPanel(): JSX.Element | null {
  const tool = useEditorStore((state) => state.tool);
  const mode = useEditorStore((state) => state.toolOptions.terrainMode);
  const radius = useEditorStore((state) => state.toolOptions.terrainRadius);
  const strength = useEditorStore((state) => state.toolOptions.terrainStrength);
  const collapsed = useUiStore((state) => state.collapsed.terrain);
  const toggleCollapsed = useUiStore((state) => state.toggleCollapsed);

  if (tool !== 'terrain') return null;

  return (
    <div
      className={`${common.panel} ${styles.subPanel}`}
      data-panel="terrain"
      aria-label="地形面板"
    >
      <button
        type="button"
        className={common.subHead}
        aria-expanded={!collapsed}
        onClick={() => toggleCollapsed('terrain')}
      >
        <span>地形模式</span>
        <span className={`${common.chev} ${collapsed ? common.chevCollapsed : ''}`}>⌄</span>
      </button>
      {!collapsed && (
        <div>
          <div className={styles.modeList}>
            {TERRAIN_MODES.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`${styles.modeItem} ${mode === item.id ? styles.modeItemActive : ''}`}
                data-tmode={item.id}
                aria-pressed={mode === item.id}
                onClick={() => useEditorStore.getState().setToolOptions({ terrainMode: item.id })}
              >
                {item.label} <small>{item.en}</small>
              </button>
            ))}
          </div>
          <div className={styles.snapLine}>
            <span>半径</span>
            <b>{radius.toFixed(1)} m</b>
          </div>
          <input
            type="range"
            className={styles.range}
            aria-label="地形笔刷半径"
            min="1"
            max="8"
            step="0.2"
            value={radius}
            onChange={(event) =>
              useEditorStore
                .getState()
                .setToolOptions({ terrainRadius: Number(event.target.value) })
            }
          />
          <div className={styles.snapLine}>
            <span>强度</span>
            <b>{strength.toFixed(2)}</b>
          </div>
          <input
            type="range"
            className={styles.range}
            aria-label="地形笔刷强度"
            min="0.02"
            max="0.5"
            step="0.01"
            value={strength}
            onChange={(event) =>
              useEditorStore
                .getState()
                .setToolOptions({ terrainStrength: Number(event.target.value) })
            }
          />
        </div>
      )}
    </div>
  );
}
