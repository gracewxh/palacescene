/** 建墙子面板：矩形 / 多边形 / 两点直墙 / 圆弧 + 当前吸附模式提示（Shift 切换） */
import type { WallBuildMode } from '../store/useEditorStore';
import { SNAP_MODE_LABELS } from '../types';
import common from './panels.module.css';
import styles from './SubPanels.module.css';
import { useEditorStore } from '../store/useEditorStore';
import { useUiStore } from './uiStore';

const WALL_MODES: ReadonlyArray<{ id: WallBuildMode; label: string; en: string }> = [
  { id: 'rectangle', label: '矩形房间', en: 'Rect' },
  { id: 'polygon', label: '多边形', en: 'Poly' },
  { id: 'walls', label: '两点直墙', en: 'Wall' },
  { id: 'arc', label: '圆弧', en: 'Arc' },
];

export default function WallPanel(): JSX.Element | null {
  const tool = useEditorStore((state) => state.tool);
  const wallMode = useEditorStore((state) => state.toolOptions.wallMode);
  const snap = useEditorStore((state) => state.toolOptions.snap);
  const collapsed = useUiStore((state) => state.collapsed.wall);
  const toggleCollapsed = useUiStore((state) => state.toggleCollapsed);

  if (tool !== 'wall') return null;

  return (
    <div className={`${common.panel} ${styles.subPanel}`} data-panel="wall" aria-label="建墙面板">
      <button
        type="button"
        className={common.subHead}
        aria-expanded={!collapsed}
        onClick={() => toggleCollapsed('wall')}
      >
        <span>建墙模式</span>
        <span className={`${common.chev} ${collapsed ? common.chevCollapsed : ''}`}>⌄</span>
      </button>
      {!collapsed && (
        <div>
          <div className={styles.modeList}>
            {WALL_MODES.map((mode) => (
              <button
                key={mode.id}
                type="button"
                className={`${styles.modeItem} ${wallMode === mode.id ? styles.modeItemActive : ''}`}
                data-mode={mode.id}
                aria-pressed={wallMode === mode.id}
                onClick={() => useEditorStore.getState().setToolOptions({ wallMode: mode.id })}
              >
                {mode.label} <small>{mode.en}</small>
              </button>
            ))}
          </div>
          <div className={styles.snapLine}>
            <span>吸附 Shift</span>
            <b data-snap-name>{SNAP_MODE_LABELS[snap]}</b>
          </div>
        </div>
      )}
    </div>
  );
}
