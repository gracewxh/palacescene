/**
 * 视图栏：3D / 2D / 分屏、楼层显示模式（幽灵 / 剖面 / 当前层）、材质开关、
 * 以及单一「环境」入口（环境层开关 + 环境属性面板显隐，二者已解耦）：
 * 未开环境时点击启用环境层并展开面板；已开时点击仅切换面板显隐，不关闭环境效果。
 * 真正退出环境恢复默认编辑器由面板头「退出」按钮承担。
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
  const environmentEnabled = useEditorStore((state) => state.environmentEnabled);
  const setEnvironmentEnabled = useEditorStore((state) => state.setEnvironmentEnabled);
  const envCollapsed = useUiStore((state) => state.collapsed.env);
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

  /**
   * 环境入口：未开环境层时启用并展开属性面板；已开时仅切换面板显隐，保留环境效果。
   * 想彻底退出环境请点面板标题栏「退出」（避免收面板时误关天气 / 海洋）。
   */
  const handleToggleEnvironment = (): void => {
    const ui = useUiStore.getState();
    if (!environmentEnabled) {
      setEnvironmentEnabled(true);
      ui.setCollapsed('env', false);
      showToast('环境已开启：可拖动标题栏移动面板，「✕」仅收起面板并保留环境效果');
      return;
    }
    const nextCollapsed = !ui.collapsed.env;
    ui.setCollapsed('env', nextCollapsed);
    showToast(nextCollapsed ? '已收起环境面板，环境效果保留（点此唤回）' : '环境属性面板已展开');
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
      <button
        type="button"
        className={`${styles.vb} ${environmentEnabled ? styles.vbActive : ''}`}
        data-action="toggle-environment"
        aria-pressed={environmentEnabled}
        title={
          environmentEnabled
            ? envCollapsed
              ? '当前：环境效果生效中，面板已收起 · 点击展开环境属性面板（不关闭环境）'
              : '当前：环境效果生效中，面板已展开 · 点击收起面板（不关闭环境；面板「退出」才恢复默认编辑器）'
            : '环境：开启后接管天空 / 体积云 / 太阳 / 电影后处理，并展开可拖动的环境属性面板'
        }
        onClick={handleToggleEnvironment}
      >
        环境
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
