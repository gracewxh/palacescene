/**
 * 地面绘制子面板：铺路 / 挖河 / 擦除 + 笔刷半径 + 基础地面 / 路面 / 水面贴图导入与恢复默认。
 */
import { useRef, type ChangeEvent } from 'react';
import type { GroundTexKind } from '../types';
import { GROUND_TEX_LABELS } from '../types';
import common from './panels.module.css';
import styles from './SubPanels.module.css';
import { readImageDataUrl } from './files';
import { useEditorStore } from '../store/useEditorStore';
import { useSceneStore } from '../scene/sceneStore';
import { useUiStore } from './uiStore';

const GROUND_MODES: ReadonlyArray<{ id: 'path' | 'river' | 'erase'; label: string; en: string }> = [
  { id: 'path', label: '铺路', en: 'Road' },
  { id: 'river', label: '挖河', en: 'River' },
  { id: 'erase', label: '擦除', en: 'Erase' },
];

const TEX_KINDS: readonly GroundTexKind[] = ['ground', 'road', 'water'];

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export default function GroundPaintPanel(): JSX.Element | null {
  const tool = useEditorStore((state) => state.tool);
  const groundMode = useEditorStore((state) => state.toolOptions.groundMode);
  const radius = useEditorStore((state) => state.toolOptions.groundBrushRadius);
  const terrainTex = useSceneStore((state) => state.meta.terrainTex);
  const collapsed = useUiStore((state) => state.collapsed.ground);
  const toggleCollapsed = useUiStore((state) => state.toggleCollapsed);
  const showToast = useUiStore((state) => state.showToast);

  const texInputRef = useRef<HTMLInputElement>(null);
  const pendingKindRef = useRef<GroundTexKind>('ground');

  if (tool !== 'path_paint') return null;

  const pickMode = (id: 'path' | 'river' | 'erase'): void => {
    const ed = useEditorStore.getState();
    if (id === 'erase') {
      if (ed.toolOptions.groundMode === 'erase') {
        ed.setToolOptions({ groundMode: 'path' });
        showToast('已恢复绘制');
      } else {
        ed.setToolOptions({ groundMode: 'erase' });
        showToast('擦除模式：再点一次恢复绘制');
      }
      return;
    }
    ed.setToolOptions({ groundMode: id });
  };

  const pickTextureFor = (kind: GroundTexKind): void => {
    pendingKindRef.current = kind;
    texInputRef.current?.click();
  };

  const handleTextureFile = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    const kind = pendingKindRef.current;
    try {
      const data = await readImageDataUrl(file);
      useSceneStore.getState().setTerrainTex(kind, { name: file.name, data });
      showToast(`${GROUND_TEX_LABELS[kind]}贴图已更新`);
    } catch (error) {
      showToast(`贴图导入失败：${errorMessage(error)}`);
    }
  };

  const resetTexture = (kind: GroundTexKind): void => {
    useSceneStore.getState().setTerrainTex(kind, null);
    showToast(`${GROUND_TEX_LABELS[kind]}已恢复默认贴图`);
  };

  const customKinds = TEX_KINDS.filter((kind) => terrainTex[kind] !== null);
  const texState =
    customKinds.length === 0
      ? '基础地面 / 路面 / 水面：程序化默认贴图'
      : `已自定义：${customKinds
          .map((kind) => `${GROUND_TEX_LABELS[kind]}（${terrainTex[kind]?.name ?? ''}）`)
          .join(' / ')}`;

  return (
    <div
      className={`${common.panel} ${styles.subPanel}`}
      data-panel="ground"
      aria-label="地面绘制面板"
    >
      <button
        type="button"
        className={common.subHead}
        aria-expanded={!collapsed}
        onClick={() => toggleCollapsed('ground')}
      >
        <span>绘制地形</span>
        <span className={`${common.chev} ${collapsed ? common.chevCollapsed : ''}`}>⌄</span>
      </button>
      {!collapsed && (
        <div>
          <div className={styles.modeList}>
            {GROUND_MODES.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`${styles.modeItem} ${groundMode === item.id ? styles.modeItemActive : ''}`}
                data-gpaint={item.id}
                aria-pressed={groundMode === item.id}
                onClick={() => pickMode(item.id)}
              >
                {item.label} <small>{item.en}</small>
              </button>
            ))}
          </div>
          <div className={styles.snapLine}>
            <span>笔刷半径</span>
            <b>{radius.toFixed(1)} m</b>
          </div>
          <input
            type="range"
            className={styles.range}
            aria-label="地面绘制笔刷半径"
            min="0.8"
            max="14"
            step="0.2"
            value={radius}
            onChange={(event) =>
              useEditorStore
                .getState()
                .setToolOptions({ groundBrushRadius: Number(event.target.value) })
            }
          />
          <div className={styles.gpTexBlock}>
            {TEX_KINDS.map((kind) => (
              <div key={kind} className={styles.gpTexLine}>
                <button
                  type="button"
                  className={`${styles.gpUpload} ${terrainTex[kind] !== null ? styles.gpUploadOn : ''}`}
                  data-ground-tex={kind}
                  title={`导入本地图片作为${GROUND_TEX_LABELS[kind]}贴图`}
                  onClick={() => pickTextureFor(kind)}
                >
                  ⬆ {GROUND_TEX_LABELS[kind]}贴图
                </button>
                {terrainTex[kind] !== null && (
                  <button
                    type="button"
                    className={styles.gpReset}
                    title={`恢复默认${GROUND_TEX_LABELS[kind]}贴图`}
                    aria-label={`恢复默认${GROUND_TEX_LABELS[kind]}贴图`}
                    onClick={() => resetTexture(kind)}
                  >
                    ↺
                  </button>
                )}
              </div>
            ))}
            <div className={styles.gpTexState} data-tex-state>
              {texState}
            </div>
          </div>
          <div className={`${styles.snapLine} ${styles.snapLinePlain}`}>
            <span>临时擦除</span>
            <b>按住 Alt</b>
          </div>
          <div className={`${styles.snapLine} ${styles.snapLinePlain}`}>
            <span>撤销</span>
            <b>Ctrl + Z</b>
          </div>
          <input
            ref={texInputRef}
            type="file"
            accept="image/*"
            className={styles.hiddenInput}
            aria-label="导入地面贴图图片"
            onChange={(event) => void handleTextureFile(event)}
          />
        </div>
      )}
    </div>
  );
}
