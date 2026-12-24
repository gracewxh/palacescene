/**
 * 缺失本地模型恢复浮层：读档后场景里有找不到的树 / 草 / 花 / 家具 / 城市 .glb 时显示。
 * 用户可一次多选 .glb 补选（文件名对上的逐个恢复，保留原变换），或点「暂不恢复」先用占位模型。
 */
import { useRef, type ChangeEvent } from 'react';
import type * as THREE from 'three';
import styles from './MissingFilesPrompt.module.css';
import { loadGlbObject } from '../scene/glbIO';
import { useSceneStore } from '../scene/sceneStore';
import { useUiStore } from './uiStore';

function promptText(files: readonly string[]): string {
  return (
    `当前场景包含 ${files.length} 个缺失的本地模型（树 / 草 / 花 / 家具 / 城市）：\n` +
    `${files.join('\n')}\n\n` +
    '浏览器无法自动读取它们，请手动选择或暂用占位符。'
  );
}

export default function MissingFilesPrompt(): JSX.Element | null {
  const missingFiles = useSceneStore((state) => state.missingFiles);
  const visible = useSceneStore((state) => state.missingPromptVisible);
  const inputRef = useRef<HTMLInputElement>(null);

  if (!visible || missingFiles.length === 0) return null;

  const handleRecover = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = '';
    if (files.length === 0) return;
    const entries: Array<{ fileName: string; object: THREE.Object3D }> = [];
    for (const file of files) {
      try {
        const object = await loadGlbObject(file);
        entries.push({ fileName: file.name, object });
      } catch (error) {
        console.warn('[missing] 模型解析失败：', file.name, error);
      }
    }
    const updated = useSceneStore.getState().applyRecoveredModels(entries);
    if (updated > 0) {
      useUiStore.getState().showToast(`成功恢复了 ${updated} 个本地模型`);
    } else {
      useUiStore.getState().showToast('选中的文件名和场景里缺失的模型对不上');
    }
  };

  return (
    <div className={styles.prompt} data-missing-prompt role="dialog" aria-label="缺少本地模型">
      <div className={styles.title}>缺少本地模型</div>
      <div className={styles.text} data-missing-text>
        {promptText(missingFiles)}
      </div>
      <div className={styles.actions}>
        <button
          type="button"
          className={styles.primary}
          data-missing-resolve
          onClick={() => inputRef.current?.click()}
        >
          选择文件恢复
        </button>
        <button
          type="button"
          className={styles.secondary}
          data-missing-ignore
          onClick={() => useSceneStore.getState().dismissMissingPrompt()}
        >
          暂不恢复
        </button>
      </div>
      <input
        ref={inputRef}
        type="file"
        accept=".glb,model/gltf-binary"
        multiple
        className={styles.hiddenInput}
        aria-label="选择缺失的本地模型文件"
        onChange={(event) => void handleRecover(event)}
      />
    </div>
  );
}
