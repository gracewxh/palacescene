import type { ReactElement } from 'react';
import styles from './panels.module.css';

export interface PanelHeadProps {
  title: string;
  collapsed: boolean;
  onToggle: () => void;
  /** 供测试 / 无障碍定位的面板标识 */
  panel: string;
}

/** 浮层标题栏：点击折叠 / 展开面板（所有面板共用） */
export default function PanelHead({
  title,
  collapsed,
  onToggle,
  panel,
}: PanelHeadProps): ReactElement {
  return (
    <button
      type="button"
      className={styles.head}
      onClick={onToggle}
      aria-expanded={!collapsed}
      aria-label={`${collapsed ? '展开' : '折叠'}${title}`}
      data-panel-head={panel}
    >
      <span>{title}</span>
      <span className={`${styles.chev} ${collapsed ? styles.chevCollapsed : ''}`}>⌄</span>
    </button>
  );
}
