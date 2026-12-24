/** 底部上下文提示条：显示当前工具设置的提示文案（为空时给默认操作提示） */
import styles from './HintBar.module.css';
import { useEditorStore } from '../store/useEditorStore';

const DEFAULT_HINT = '右键拖动旋转视角，滚轮缩放';

export default function HintBar(): JSX.Element {
  const hint = useEditorStore((state) => state.hint);
  const text = hint.trim().length > 0 ? hint : DEFAULT_HINT;
  return (
    <div className={styles.hint} data-hint role="status">
      {text}
    </div>
  );
}
