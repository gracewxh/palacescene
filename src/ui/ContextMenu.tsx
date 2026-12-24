/** 右键上下文菜单：位置取自 uiStore.contextMenu，点击外部 / ESC 关闭 */
import { useEffect, useRef } from 'react';
import styles from './ContextMenu.module.css';
import { useUiStore } from './uiStore';

function clampToViewport(x: number, y: number, itemCount: number): { left: number; top: number } {
  if (typeof window === 'undefined') return { left: x, top: y };
  const width = 140;
  const height = itemCount * 34 + 12;
  const left = Math.max(4, Math.min(x, window.innerWidth - width - 4));
  const top = Math.max(4, Math.min(y, window.innerHeight - height - 4));
  return { left, top };
}

export default function ContextMenu(): JSX.Element | null {
  const menu = useUiStore((state) => state.contextMenu);
  const closeContextMenu = useUiStore((state) => state.closeContextMenu);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (menu === null) return () => {};
    const handlePointerDown = (event: PointerEvent): void => {
      const target = event.target as Node | null;
      if (target !== null && menuRef.current?.contains(target) === true) return;
      closeContextMenu();
    };
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') closeContextMenu();
    };
    window.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [menu, closeContextMenu]);

  if (menu === null) return null;
  const position = clampToViewport(menu.x, menu.y, menu.items.length);

  return (
    <div
      ref={menuRef}
      className={styles.menu}
      style={{ left: `${position.left}px`, top: `${position.top}px` }}
      role="menu"
      aria-label="上下文菜单"
      data-context-menu
    >
      {menu.items.map((item, index) => (
        <button
          key={`${index}-${item.label}`}
          type="button"
          className={`${styles.item} ${item.danger === true ? styles.danger : ''} ${item.disabled === true ? styles.disabled : ''}`}
          role="menuitem"
          disabled={item.disabled === true}
          onClick={() => {
            if (item.disabled === true) return;
            closeContextMenu();
            item.onSelect();
          }}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}
