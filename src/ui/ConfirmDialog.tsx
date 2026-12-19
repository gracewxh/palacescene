/** 通用确认弹窗：由 uiStore.requestConfirm(options) 驱动，返回 Promise<boolean> */
import { useEffect } from 'react';
import styles from './ConfirmDialog.module.css';
import { useUiStore } from './uiStore';

export default function ConfirmDialog(): JSX.Element | null {
  const state = useUiStore((ui) => ui.confirmState);
  const resolveConfirm = useUiStore((ui) => ui.resolveConfirm);

  useEffect(() => {
    if (state === null) return () => {};
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        resolveConfirm(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [state, resolveConfirm]);

  if (state === null) return null;

  return (
    <div
      className={styles.overlay}
      data-confirm-dialog
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) resolveConfirm(false);
      }}
    >
      <div className={styles.card} role="dialog" aria-modal="true" aria-label={state.title}>
        <h3 className={styles.title}>{state.title}</h3>
        <p className={styles.message}>{state.message}</p>
        <div className={styles.btns}>
          <button
            type="button"
            className={styles.btn}
            data-confirm="cancel"
            onClick={() => resolveConfirm(false)}
          >
            {state.cancelLabel ?? '取消'}
          </button>
          <button
            type="button"
            className={`${styles.btn} ${state.danger === true ? styles.dangerBtn : ''}`}
            data-confirm="ok"
            onClick={() => resolveConfirm(true)}
          >
            {state.confirmLabel ?? '确定'}
          </button>
        </div>
      </div>
    </div>
  );
}
