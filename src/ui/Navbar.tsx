/**
 * 顶部导航栏：项目库入口、项目名内联编辑、保存状态、撤销/重做、编辑/预览/漫游切换、设置菜单。
 * 所有交互都走 store 动作与组件事件，不查询 DOM。
 */
import { useEffect, useRef, useState, type ChangeEvent, type KeyboardEvent } from 'react';
import styles from './Navbar.module.css';
import { DEFAULT_PROJECT_TITLE } from '../serializer/defaults';
import { useHistory } from '../history/useHistory';
import { useSceneStore } from '../scene/sceneStore';
import { useEditorStore } from '../store/useEditorStore';
import { useProjectStore, type SaveState } from '../projects/projectStore';
import { loadGlbObject } from '../scene/glbIO';
import { exportSceneGlb } from '../building/exportBuilding';
import { formatSavedAt } from '../projects/projectFormat';
import { useUiStore } from './uiStore';

const SAVE_STATE_TEXT: Record<SaveState, string> = {
  saved: '已保存',
  saving: '保存中…',
  dirty: '未保存',
  error: '保存失败',
};

const SAVE_STATE_CLASS: Record<SaveState, string> = {
  saved: '',
  saving: styles.saveSaving,
  dirty: styles.saveDirty,
  error: styles.saveError,
};

function sanitizeFileName(name: string): string {
  const trimmed = name.replace(/[\\/:*?"<>|]+/g, '_').trim();
  return trimmed.length > 0 ? trimmed : 'model';
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export default function Navbar(): JSX.Element {
  const title = useSceneStore((state) => state.meta.title);
  const mode = useEditorStore((state) => state.mode);
  const setMode = useEditorStore((state) => state.setMode);
  const saveState = useProjectStore((state) => state.saveState);
  const savedAt = useProjectStore((state) => state.savedAt);
  const setLibraryOpen = useProjectStore((state) => state.setOpen);
  const showToast = useUiStore((state) => state.showToast);
  const { canUndo, canRedo, undoLabel, redoLabel, undo, redo } = useHistory();

  const [menuOpen, setMenuOpen] = useState(false);
  const titleRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const settingsRef = useRef<HTMLButtonElement>(null);
  const projectInputRef = useRef<HTMLInputElement>(null);
  const cityInputRef = useRef<HTMLInputElement>(null);

  // 标题与 store 同步（编辑中不打断输入）
  useEffect(() => {
    const el = titleRef.current;
    if (el && document.activeElement !== el) el.textContent = title;
    return () => {};
  }, [title]);

  // 同步标签页标题
  useEffect(() => {
    if (typeof document !== 'undefined') document.title = `${title} · Pascal Editor`;
    return () => {};
  }, [title]);

  // 设置菜单：点击外部 / ESC 关闭
  useEffect(() => {
    if (!menuOpen) return () => {};
    const handlePointerDown = (event: PointerEvent): void => {
      const target = event.target as Node | null;
      if (!target) return;
      if (menuRef.current?.contains(target)) return;
      if (settingsRef.current?.contains(target)) return;
      setMenuOpen(false);
    };
    const handleKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [menuOpen]);

  const commitTitle = (): void => {
    const el = titleRef.current;
    if (!el) return;
    const next = el.textContent?.trim() ?? '';
    const value = next.length > 0 ? next : DEFAULT_PROJECT_TITLE;
    el.textContent = value;
    if (value !== title) {
      useSceneStore.getState().setTitle(value);
      useProjectStore.getState().markDirty();
    }
  };

  const handleTitleFocus = (): void => {
    const el = titleRef.current;
    if (!el) return;
    if ((el.textContent ?? '').trim() !== DEFAULT_PROJECT_TITLE) return;
    const selection = window.getSelection();
    if (!selection) return;
    const range = document.createRange();
    range.selectNodeContents(el);
    selection.removeAllRanges();
    selection.addRange(range);
  };

  const handleTitleKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'Enter') {
      event.preventDefault();
      titleRef.current?.blur();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      if (titleRef.current) titleRef.current.textContent = title;
      titleRef.current?.blur();
    }
  };

  const openLibrary = (): void => {
    setMenuOpen(false);
    setLibraryOpen(true);
  };

  const handleImportProjectFile = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setMenuOpen(false);
    await useProjectStore.getState().importProjectFile(file);
  };

  const handleImportCityFile = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setMenuOpen(false);
    try {
      const object = await loadGlbObject(file);
      useSceneStore.getState().importCityModel(file.name, object);
      showToast(`已导入城市场景「${file.name}」`);
    } catch (error) {
      showToast(`导入城市场景失败：${errorMessage(error)}`);
    }
  };

  const handleExportGlb = async (): Promise<void> => {
    setMenuOpen(false);
    try {
      // 主场景 + 全部古建根合并导出（古建隐藏楼层 / 幽灵 / 素模状态在导出时归一）
      const result = await exportSceneGlb(`${sanitizeFileName(title)}.glb`);
      showToast(
        result.buildings > 0
          ? `已导出模型（.glb，含 ${result.buildings} 栋古建）`
          : '已导出模型（.glb）',
      );
    } catch (error) {
      showToast(`导出模型失败：${errorMessage(error)}`);
    }
  };

  const handleWalk = (): void => {
    setMode(mode === 'walk' ? 'edit' : 'walk');
  };

  const saveText = saveState === 'saved' ? formatSavedAt(savedAt) : SAVE_STATE_TEXT[saveState];

  const modeClass = (value: typeof mode, extra: string): string =>
    mode === value ? `${extra} ${styles.segActive}` : extra;

  return (
    <header className={styles.navbar}>
      <div className={styles.left}>
        <button
          type="button"
          className={styles.logo}
          title="项目库（打开 / 新建 / 切换项目）"
          aria-label="项目库"
          onClick={openLibrary}
        >
          <svg
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
          >
            <path d="M4 20V7.5L12 3l8 4.5V20" />
            <path d="M4 20h16" />
            <path d="M9 20v-6h6v6" />
          </svg>
        </button>
        <div
          ref={titleRef}
          className={styles.title}
          contentEditable
          suppressContentEditableWarning
          spellCheck={false}
          role="textbox"
          aria-label="项目名"
          title="点击重命名"
          onFocus={handleTitleFocus}
          onBlur={commitTitle}
          onKeyDown={handleTitleKeyDown}
        >
          {title}
        </div>
        <span
          className={`${styles.saveState} ${SAVE_STATE_CLASS[saveState]}`}
          data-save-state={saveState}
          title="项目会自动保存到本机浏览器"
        >
          {saveText}
        </span>
        <div className={styles.histBtns}>
          <button
            type="button"
            className={styles.histBtn}
            title={canUndo && undoLabel ? `撤销：${undoLabel}（Ctrl+Z）` : '撤销（Ctrl+Z）'}
            aria-label="撤销"
            disabled={!canUndo}
            onClick={() => undo()}
          >
            <svg
              width="15"
              height="15"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.9"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M9 14 4 9l5-5" />
              <path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />
            </svg>
          </button>
          <button
            type="button"
            className={styles.histBtn}
            title={
              canRedo && redoLabel ? `重做：${redoLabel}（Ctrl+Shift+Z）` : '重做（Ctrl+Shift+Z）'
            }
            aria-label="重做"
            disabled={!canRedo}
            onClick={() => redo()}
          >
            <svg
              width="15"
              height="15"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.9"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="m15 14 5-5-5-5" />
              <path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13" />
            </svg>
          </button>
        </div>
        <div className={styles.segmented} role="group" aria-label="编辑模式">
          <button
            type="button"
            className={modeClass('edit', styles.seg)}
            data-mode="edit"
            aria-pressed={mode === 'edit'}
            onClick={() => setMode('edit')}
          >
            编辑
          </button>
          <button
            type="button"
            className={modeClass('preview', styles.seg)}
            data-mode="preview"
            aria-pressed={mode === 'preview'}
            onClick={() => setMode(mode === 'preview' ? 'edit' : 'preview')}
          >
            预览
          </button>
          <button
            type="button"
            className={modeClass('walk', styles.seg)}
            data-mode="walk"
            aria-pressed={mode === 'walk'}
            title="漫游模式：点击画布锁定鼠标，WASD 移动，Shift 加速，ESC 退出"
            onClick={handleWalk}
          >
            漫游
          </button>
          <button
            type="button"
            className={modeClass('ocean', styles.seg)}
            data-mode="ocean"
            aria-pressed={mode === 'ocean'}
            title="海洋场景：全屏实时海景（Gerstner 波浪 / 体积云 / 水下），ESC 返回编辑器"
            onClick={() => setMode(mode === 'ocean' ? 'edit' : 'ocean')}
          >
            海洋
          </button>
        </div>
      </div>
      <div className={styles.right}>
        <button
          ref={settingsRef}
          type="button"
          className={styles.iconBtn}
          title="设置"
          aria-label="设置"
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen((open) => !open)}
        >
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
          >
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-2.9 1.2 2 2 0 1 1-4 0 1.7 1.7 0 0 0-2.9-1.2l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1A1.7 1.7 0 0 0 3 15a2 2 0 1 1 0-4 1.7 1.7 0 0 0 1.2-2.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1A1.7 1.7 0 0 0 10 4.6a2 2 0 1 1 4 0 1.7 1.7 0 0 0 2.9 1.2l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1A1.7 1.7 0 0 0 21 11a2 2 0 1 1 0 4z" />
          </svg>
        </button>
        {menuOpen && (
          <div ref={menuRef} className={styles.settingsMenu} role="menu" aria-label="设置菜单">
            <button
              type="button"
              className={styles.settingsItem}
              role="menuitem"
              onClick={openLibrary}
            >
              项目库…
            </button>
            <div className={styles.settingsSep} />
            <button
              type="button"
              className={styles.settingsItem}
              role="menuitem"
              onClick={() => {
                setMenuOpen(false);
                void useProjectStore.getState().exportProject();
              }}
            >
              导出项目文件（.json）
            </button>
            <button
              type="button"
              className={styles.settingsItem}
              role="menuitem"
              onClick={() => {
                setMenuOpen(false);
                projectInputRef.current?.click();
              }}
            >
              从文件导入项目（.json）
            </button>
            <div className={styles.settingsSep} />
            <button
              type="button"
              className={styles.settingsItem}
              role="menuitem"
              onClick={() => void handleExportGlb()}
            >
              导出模型（.glb）
            </button>
            <div className={styles.settingsSep} />
            <button
              type="button"
              className={styles.settingsItem}
              role="menuitem"
              onClick={() => {
                setMenuOpen(false);
                cityInputRef.current?.click();
              }}
            >
              导入城市场景（.glb）
            </button>
          </div>
        )}
        <input
          ref={projectInputRef}
          type="file"
          accept=".json,application/json"
          className={styles.hiddenInput}
          aria-label="导入项目文件"
          onChange={(event) => void handleImportProjectFile(event)}
        />
        <input
          ref={cityInputRef}
          type="file"
          accept=".glb,model/gltf-binary"
          className={styles.hiddenInput}
          aria-label="导入城市场景文件"
          onChange={(event) => void handleImportCityFile(event)}
        />
      </div>
    </header>
  );
}
