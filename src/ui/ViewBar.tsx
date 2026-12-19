/**
 * 视图栏：3D / 2D / 分屏、楼层显示模式（幽灵 / 剖面 / 当前层）、材质开关。
 */
import type { LevelDisplayMode, ViewMode } from '../types';
import styles from './ViewBar.module.css';
import { applyLevelVisibility } from '../scene/levelVisibility';
import { SceneManager } from '../scene/SceneManager';
import { useEditorStore } from '../store/useEditorStore';
import { useUiStore } from './uiStore';

const VIEW_OPTIONS: ReadonlyArray<{ id: ViewMode; label: string; title: string }> = [
  { id: '3d', label: '3D', title: '3D 透视视图' },
  { id: '2d', label: '2D', title: '2D 俯视正交视图（滚轮缩放 · 中键拖动平移）' },
  { id: 'split', label: '分屏', title: '分屏视图（左 3D 透视 / 右 2D 俯视正交）' },
];

const LEVEL_MODE_OPTIONS: ReadonlyArray<{ id: LevelDisplayMode; label: string; title: string }> = [
  { id: 'ghost', label: '幽灵', title: '下层半透明参考（默认）' },
  { id: 'section', label: '剖面', title: '当前层及以下全部实体显示' },
  { id: 'only', label: '当前层', title: '只显示当前层（最清爽）' },
];

export default function ViewBar(): JSX.Element {
  const viewMode = useEditorStore((state) => state.viewMode);
  const setViewMode = useEditorStore((state) => state.setViewMode);
  const levelDisplayMode = useEditorStore((state) => state.levelDisplayMode);
  const setLevelDisplayMode = useEditorStore((state) => state.setLevelDisplayMode);
  const materialsEnabled = useUiStore((state) => state.materialsEnabled);
  const setMaterialsEnabled = useUiStore((state) => state.setMaterialsEnabled);
  const showToast = useUiStore((state) => state.showToast);

  const handleView = (id: ViewMode): void => {
    setViewMode(id);
    SceneManager.getInstance().setViewMode(id);
  };

  const handleLevelMode = (mode: LevelDisplayMode): void => {
    setLevelDisplayMode(mode);
    applyLevelVisibility();
  };

  const handleToggleMaterial = (): void => {
    const next = !materialsEnabled;
    setMaterialsEnabled(next);
    SceneManager.getInstance().applyMaterialMode(next);
    showToast(next ? '材质已开启（贴图与反射）' : '已切换为素模（关闭贴图与反射）');
  };

  return (
    <div className={styles.viewbar} role="toolbar" aria-label="视图栏">
      {VIEW_OPTIONS.map((option) => (
        <button
          key={option.id}
          type="button"
          className={`${styles.vb} ${viewMode === option.id ? styles.vbActive : ''}`}
          data-view={option.id}
          aria-pressed={viewMode === option.id}
          title={option.title}
          onClick={() => handleView(option.id)}
        >
          {option.label}
        </button>
      ))}
      <div className={styles.sep} />
      {LEVEL_MODE_OPTIONS.map((option) => (
        <button
          key={option.id}
          type="button"
          className={`${styles.vb} ${levelDisplayMode === option.id ? styles.vbActive : ''}`}
          data-level-mode={option.id}
          aria-pressed={levelDisplayMode === option.id}
          title={option.title}
          onClick={() => handleLevelMode(option.id)}
        >
          {option.label}
        </button>
      ))}
      <button
        type="button"
        className={`${styles.vb} ${!materialsEnabled ? styles.vbActive : ''}`}
        data-action="toggle-material"
        aria-pressed={!materialsEnabled}
        title={
          materialsEnabled
            ? '当前：材质（贴图与反射开启）· 点击切换为素模'
            : '当前：素模（贴图与反射关闭）· 点击恢复材质'
        }
        onClick={handleToggleMaterial}
      >
        {materialsEnabled ? '材质' : '素模'}
      </button>
      <div className={styles.sep} />
      <button
        type="button"
        className={styles.more}
        title="更多视图选项"
        aria-label="更多视图选项"
        onClick={() => showToast('更多视图选项不可用')}
      >
        ⋯
      </button>
    </div>
  );
}
