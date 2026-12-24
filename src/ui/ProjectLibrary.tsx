/**
 * 项目库全屏浮层：卡片网格、搜索、导入 .json、新建项目、返回编辑器、内联重命名、导出、删除（带确认）。
 * 仅在 projectStore.open 为 true 时显示；数据全部来自 projectStore。
 */
import { useEffect, useMemo, useRef, useState, type ChangeEvent, type KeyboardEvent } from 'react';
import styles from './ProjectLibrary.module.css';
import { useProjectStore, type ProjectMeta } from '../projects/projectStore';
import { formatProjectMeta } from '../projects/projectFormat';
import { useUiStore } from './uiStore';

export default function ProjectLibrary(): JSX.Element | null {
  const open = useProjectStore((state) => state.open);
  const projects = useProjectStore((state) => state.projects);
  const search = useProjectStore((state) => state.search);
  const renamingId = useProjectStore((state) => state.renamingId);
  const currentId = useProjectStore((state) => state.currentId);
  const setOpen = useProjectStore((state) => state.setOpen);
  const setSearch = useProjectStore((state) => state.setSearch);
  const setRenaming = useProjectStore((state) => state.setRenaming);
  const openProject = useProjectStore((state) => state.openProject);
  const createNewProject = useProjectStore((state) => state.createNewProject);
  const importProjectFile = useProjectStore((state) => state.importProjectFile);
  const renameProject = useProjectStore((state) => state.renameProject);
  const deleteProject = useProjectStore((state) => state.deleteProject);
  const duplicateProject = useProjectStore((state) => state.duplicateProject);
  const exportProject = useProjectStore((state) => state.exportProject);

  const [renameValue, setRenameValue] = useState('');
  const cancelRenameRef = useRef(false);
  const renameInputRef = useRef<HTMLInputElement>(null);
  const importInputRef = useRef<HTMLInputElement>(null);

  const filtered = useMemo(() => {
    const keyword = search.trim().toLowerCase();
    if (keyword.length === 0) return projects;
    return projects.filter((project) => project.name.toLowerCase().includes(keyword));
  }, [projects, search]);

  // 进入重命名：回填当前名字
  useEffect(() => {
    if (renamingId === null) return () => {};
    const target = projects.find((project) => project.id === renamingId);
    if (target) setRenameValue(target.name);
    cancelRenameRef.current = false;
    return () => {};
  }, [renamingId, projects]);

  // 重命名输入框自动聚焦并全选
  useEffect(() => {
    if (renamingId === null) return () => {};
    const input = renameInputRef.current;
    if (input) {
      input.focus();
      input.select();
    }
    return () => {};
  }, [renamingId]);

  // Esc：退出重命名（由输入框自己处理）→ 关闭项目库；确认弹窗打开时不抢 ESC
  useEffect(() => {
    if (!open) return () => {};
    const handleKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      if (useUiStore.getState().confirmState !== null) return;
      if (useProjectStore.getState().renamingId !== null) return;
      setOpen(false);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, setOpen]);

  if (!open) return null;

  const commitRename = async (project: ProjectMeta): Promise<void> => {
    const value = renameValue.trim();
    if (value.length === 0 || value === project.name) {
      setRenaming(null);
      return;
    }
    await renameProject(project.id, value);
  };

  const handleRenameKeyDown = (
    event: KeyboardEvent<HTMLInputElement>,
    project: ProjectMeta,
  ): void => {
    if (event.key === 'Enter') {
      event.preventDefault();
      void commitRename(project);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      cancelRenameRef.current = true;
      setRenaming(null);
    }
  };

  const handleDelete = async (project: ProjectMeta): Promise<void> => {
    const ok = await useUiStore.getState().requestConfirm({
      title: '删除项目',
      message: `确定删除「${project.name}」吗？删除后无法恢复。`,
      confirmLabel: '删除',
      danger: true,
    });
    if (ok) await deleteProject(project.id);
  };

  const handleImportFile = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    await importProjectFile(file);
  };

  return (
    <div className={styles.projects} data-project-library aria-label="项目库">
      <div className={styles.libHead}>
        <div className={styles.brand}>
          <svg
            width="19"
            height="19"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
          >
            <path d="M4 20V7.5L12 3l8 4.5V20" />
            <path d="M4 20h16" />
            <path d="M9 20v-6h6v6" />
          </svg>
          <span>项目库</span>
          <span className={styles.count} data-lib-count>
            共 {projects.length} 个项目
          </span>
        </div>
        <div className={styles.tools}>
          <input
            className={styles.search}
            type="text"
            placeholder="搜索项目"
            spellCheck={false}
            aria-label="搜索项目"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          <button
            type="button"
            className={styles.navBtn}
            title="从 .json 文件导入"
            onClick={() => importInputRef.current?.click()}
          >
            导入
          </button>
          <button
            type="button"
            className={`${styles.navBtn} ${styles.primary}`}
            title="新建空白项目"
            onClick={() => void createNewProject()}
          >
            新建项目
          </button>
          <button
            type="button"
            className={styles.navBtn}
            title="回到当前项目（Esc）"
            onClick={() => setOpen(false)}
          >
            返回编辑器
          </button>
        </div>
      </div>
      <div className={styles.libBody}>
        {filtered.length > 0 ? (
          <div className={styles.grid}>
            {filtered.map((project) => {
              const isCurrent = project.id === currentId;
              const isRenaming = project.id === renamingId;
              return (
                <div
                  key={project.id}
                  className={`${styles.card} ${isCurrent ? styles.cardCurrent : ''}`}
                  data-project-id={project.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => {
                    if (!isRenaming) void openProject(project.id);
                  }}
                  onKeyDown={(event) => {
                    if (event.target !== event.currentTarget) return;
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      if (!isRenaming) void openProject(project.id);
                    }
                  }}
                >
                  <div className={styles.thumb}>
                    {project.thumbnail !== null ? (
                      <img className={styles.thumbImg} src={project.thumbnail} alt="" />
                    ) : (
                      <div className={styles.thumbEmpty}>
                        <svg
                          width="34"
                          height="34"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.2"
                        >
                          <path d="M4 20V7.5L12 3l8 4.5V20" />
                          <path d="M4 20h16" />
                          <path d="M9 20v-6h6v6" />
                        </svg>
                      </div>
                    )}
                    {isCurrent && <span className={styles.badge}>当前项目</span>}
                    <div className={styles.cardActions}>
                      <button
                        type="button"
                        className={styles.act}
                        title="重命名"
                        aria-label={`重命名 ${project.name}`}
                        onClick={(event) => {
                          event.stopPropagation();
                          setRenaming(project.id);
                        }}
                      >
                        <svg
                          width="13"
                          height="13"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.8"
                        >
                          <path d="M4 20h4l10-10-4-4L4 16z" />
                          <path d="M13 6l4 4" />
                        </svg>
                      </button>
                      <button
                        type="button"
                        className={styles.act}
                        title="复制项目（副本）"
                        aria-label={`复制 ${project.name}`}
                        onClick={(event) => {
                          event.stopPropagation();
                          void duplicateProject(project.id);
                        }}
                      >
                        <svg
                          width="13"
                          height="13"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.8"
                        >
                          <rect x="9" y="9" width="11" height="11" rx="2" />
                          <path d="M15 5H6a1 1 0 0 0-1 1v9" />
                        </svg>
                      </button>
                      <button
                        type="button"
                        className={styles.act}
                        title="导出项目文件（.json）"
                        aria-label={`导出 ${project.name}`}
                        onClick={(event) => {
                          event.stopPropagation();
                          void exportProject(project.id);
                        }}
                      >
                        <svg
                          width="13"
                          height="13"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.8"
                        >
                          <path d="M12 4v11" />
                          <path d="M7 10l5-5 5 5" />
                          <path d="M5 20h14" />
                        </svg>
                      </button>
                      <button
                        type="button"
                        className={`${styles.act} ${styles.actDanger}`}
                        title="删除项目"
                        aria-label={`删除 ${project.name}`}
                        onClick={(event) => {
                          event.stopPropagation();
                          void handleDelete(project);
                        }}
                      >
                        <svg
                          width="13"
                          height="13"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.8"
                        >
                          <path d="M4 7h16" />
                          <path d="M9 7V4h6v3" />
                          <path d="M6 7l1 13h10l1-13" />
                        </svg>
                      </button>
                    </div>
                  </div>
                  <div className={styles.info}>
                    {isRenaming ? (
                      <input
                        ref={renameInputRef}
                        className={styles.rename}
                        type="text"
                        aria-label="新项目名"
                        value={renameValue}
                        onChange={(event) => setRenameValue(event.target.value)}
                        onClick={(event) => event.stopPropagation()}
                        onBlur={() => {
                          if (cancelRenameRef.current) {
                            cancelRenameRef.current = false;
                            return;
                          }
                          void commitRename(project);
                        }}
                        onKeyDown={(event) => handleRenameKeyDown(event, project)}
                      />
                    ) : (
                      <div className={styles.name}>{project.name}</div>
                    )}
                    <div className={styles.meta}>{formatProjectMeta(project)}</div>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className={styles.empty} data-lib-empty>
            <svg
              width="42"
              height="42"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.2"
            >
              <path d="M4 20V7.5L12 3l8 4.5V20" />
              <path d="M4 20h16" />
              <path d="M9 20v-6h6v6" />
            </svg>
            <p>
              {search.trim().length > 0
                ? `没有找到匹配「${search.trim()}」的项目`
                : '还没有项目，点右上角「新建项目」开始'}
            </p>
          </div>
        )}
        <div className={styles.foot}>
          项目自动保存在本机浏览器（同一个浏览器里换文件夹也能打开）·
          换设备或清缓存前，请先用卡片上的导出按钮导出一份 .json
        </div>
      </div>
      <input
        ref={importInputRef}
        type="file"
        accept=".json,application/json"
        className={styles.hiddenInput}
        aria-label="导入项目文件"
        onChange={(event) => void handleImportFile(event)}
      />
    </div>
  );
}
