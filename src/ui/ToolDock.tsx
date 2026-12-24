/**
 * 左侧工具 Dock：选择、Build / Items / Nature / Paint 分类入口、测量。
 * 分类按钮点击展开 / 收起分类浮层（同一时间只开一个分类）。
 */
import type { EditorCategory, ToolName } from '../types';
import styles from './ToolDock.module.css';
import { useEditorStore } from '../store/useEditorStore';
import { useUiStore } from './uiStore';

interface CategoryButton {
  category: EditorCategory;
  label: string;
  title: string;
  icon: JSX.Element;
}

const CATEGORY_BUTTONS: readonly CategoryButton[] = [
  {
    category: 'build',
    label: 'Build',
    title: 'Build：地形 / 建墙 / 开窗 / 门 / 楼梯',
    icon: (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
        <path d="M14 4l6 6-3 3-6-6z" />
        <path d="M11 7L4 14v6h6l7-7" />
      </svg>
    ),
  },
  {
    category: 'items',
    label: 'Items',
    title: 'Items：家具（导入 .glb 后点地面放置）',
    icon: (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
        <path d="M4 12V8a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v4" />
        <path d="M3 12h18v5H3z" />
        <path d="M6 17v3M18 17v3" />
      </svg>
    ),
  },
  {
    category: 'nature',
    label: 'Nature',
    title: 'Nature：树木（支持导入本地 .glb）',
    icon: (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
        <path d="M12 2C8 2 5 5 5 9c0 2 1 4 3 5v6h8v-6c2-1 3-3 3-5 0-4-3-7-7-7z" />
        <path d="M12 22V12" />
      </svg>
    ),
  },
  {
    category: 'paint',
    label: 'Paint',
    title: 'Paint：颜色 / 贴图涂刷（按住左键涂墙、地板）',
    icon: (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
        <circle cx="12" cy="12" r="9" />
        <circle cx="9" cy="9" r="1" />
        <circle cx="15" cy="9" r="1" />
        <circle cx="9" cy="15" r="1" />
      </svg>
    ),
  },
];

export default function ToolDock(): JSX.Element {
  const tool = useEditorStore((state) => state.tool);
  const setTool = useEditorStore((state) => state.setTool);
  const activeCategory = useUiStore((state) => state.activeCategory);

  const handleSelect = (): void => {
    setTool('select');
  };

  const handleMeasure = (): void => {
    setTool('measure' as ToolName);
  };

  const handleCategory = (category: EditorCategory): void => {
    const ui = useUiStore.getState();
    if (ui.activeCategory === category) {
      ui.setActiveCategory(null);
      return;
    }
    ui.setActiveCategory(category);
    if (category === 'paint') useEditorStore.getState().setTool('paint');
  };

  return (
    <nav className={styles.dock} aria-label="工具">
      <div className={styles.dockLabel}>工具</div>
      <button
        type="button"
        className={`${styles.tool} ${tool === 'select' ? styles.toolActive : ''}`}
        data-tool="select"
        title="选择 / 退出（ESC）"
        aria-pressed={tool === 'select'}
        onClick={handleSelect}
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
          <path d="M4 3l7 17 2.5-6.5L20 11z" />
        </svg>
        <span>选择</span>
      </button>
      <div className={styles.sep} />
      {CATEGORY_BUTTONS.map((item) => (
        <button
          key={item.category}
          type="button"
          className={`${styles.tool} ${activeCategory === item.category ? styles.toolActive : ''}`}
          data-category={item.category}
          title={item.title}
          aria-pressed={activeCategory === item.category}
          onClick={() => handleCategory(item.category)}
        >
          {item.icon}
          <span>{item.label}</span>
        </button>
      ))}
      <div className={styles.sep} />
      <button
        type="button"
        className={`${styles.tool} ${tool === 'measure' ? styles.toolActive : ''}`}
        data-tool="measure"
        title="测量"
        aria-pressed={tool === 'measure'}
        onClick={handleMeasure}
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
          <path d="M3 15L15 3l6 6L9 21z" />
          <path d="M7 11l2 2M11 7l2 2M15 3l2 2" />
        </svg>
        <span>测量</span>
      </button>
    </nav>
  );
}
