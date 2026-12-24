/** 全局轻提示：订阅 uiStore.toast，到时自动清除（卸载 / 更换提示时清理定时器） */
import { useEffect } from 'react';
import styles from './Toast.module.css';
import { useUiStore } from './uiStore';

export default function Toast(): JSX.Element | null {
  const toast = useUiStore((state) => state.toast);
  const clearToast = useUiStore((state) => state.clearToast);

  useEffect(() => {
    if (toast === null) return () => {};
    const timer = window.setTimeout(() => clearToast(toast.id), toast.duration);
    return () => window.clearTimeout(timer);
  }, [toast, clearToast]);

  if (toast === null) return null;
  return (
    <div key={toast.id} className={styles.toast} role="status" aria-live="polite">
      {toast.message}
    </div>
  );
}
