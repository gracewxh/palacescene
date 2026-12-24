/**
 * 海洋场景全屏视图（mode === 'ocean'）：
 * 独占一块全屏画布，由 OceanScene 控制器驱动 WaterThreeJS 的整套海景渲染；
 * 右侧调参面板、底部操作栏、顶部返回条都是普通 React 控件，直接调用控制器 API。
 * 退出（按钮 / ESC）只切回 edit 模式，编辑器原有场景与相机状态保持不变。
 */
import { useEffect, useRef, useState } from 'react';
import styles from './OceanSceneView.module.css';
import { useEditorStore } from '../store/useEditorStore';
import { OCEAN_PRESET_NAMES, OceanScene, type OceanUiState } from '../ocean/OceanScene';
import {
  CUSTOM_OCEAN_PRESET,
  customParamsFromState,
  isCustomParamsEqual,
  useCustomOceanParams,
} from '../ocean/customOceanParams';
import { DEFAULT_OCEAN_PRESET } from '../ocean/presets';

interface SliderProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  disabled?: boolean;
  onChange: (value: number) => void;
}

function formatValue(value: number, step: number): string {
  if (step >= 1) return String(Math.round(value));
  return value.toFixed(step >= 0.1 ? 1 : 2);
}

function Slider({ label, value, min, max, step, disabled, onChange }: SliderProps): JSX.Element {
  return (
    <label className={styles.row}>
      <span className={styles.rowLabel}>{label}</span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(Number(event.target.value))}
      />
      <span className={styles.rowValue}>{formatValue(value, step)}</span>
    </label>
  );
}

export default function OceanSceneView(): JSX.Element {
  const hostRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<OceanScene | null>(null);
  const [ui, setUi] = useState<OceanUiState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [panelOpen, setPanelOpen] = useState(true);
  const setMode = useEditorStore((state) => state.setMode);
  const savedCustom = useCustomOceanParams((state) => state.custom);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return undefined;
    let scene: OceanScene | null = null;
    try {
      scene = new OceanScene(host, {
        onUnderwaterChange: () => {
          const current = sceneRef.current;
          if (current) setUi(current.getUiState());
        },
        onError: (message) => setError(message),
      });
      sceneRef.current = scene;
      setUi(scene.getUiState());
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
    return () => {
      sceneRef.current = null;
      scene?.dispose();
    };
  }, []);

  // ESC 返回编辑器（与工具层 ESC 退出非编辑模式的约定一致，这里显式兜底一层）
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.repeat) return;
      setMode('edit');
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [setMode]);

  const withScene = (fn: (scene: OceanScene) => void): void => {
    const scene = sceneRef.current;
    if (!scene) return;
    fn(scene);
    setUi(scene.getUiState());
  };

  /** 显式把当前海洋参数存成「自定义」快照，供返回编辑器后的海岸预设调用 */
  const handleSaveCustom = (): void => {
    const scene = sceneRef.current;
    if (!scene) return;
    useCustomOceanParams.getState().setCustom(scene.getCustomParams());
    setUi(scene.getUiState());
  };

  const handleClearCustom = (): void => {
    useCustomOceanParams.getState().clearCustom();
    // 海岸正选用「自定义」时回退到默认预设，避免停留在已失效的选项上
    const ed = useEditorStore.getState();
    if (ed.coastPreset === CUSTOM_OCEAN_PRESET) ed.setCoastPreset(DEFAULT_OCEAN_PRESET);
  };

  const handlePreset = (name: string): void => withScene((scene) => scene.setPreset(name));

  const currentCustom = ui !== null ? customParamsFromState(ui, ui.preset) : null;
  const isSaved =
    currentCustom !== null &&
    savedCustom !== null &&
    isCustomParamsEqual(currentCustom, savedCustom);
  const hasUnsaved = currentCustom !== null && !isSaved;

  const handleSun = (key: 'el' | 'az', value: number): void => {
    withScene((scene) => {
      const state = scene.getUiState();
      if (key === 'el') scene.setSun(value, state.sunAzimuth);
      else scene.setSun(state.sunElevation, value);
    });
  };

  const exit = (): void => setMode('edit');

  return (
    <div className={styles.overlay} data-ocean-scene>
      <div ref={hostRef} className={styles.host} />

      <div className={styles.topbar}>
        <div className={styles.badge}>
          <span className={styles.dot} />
          海洋场景
          {ui?.underwater === true && <span className={styles.underTag}>水下</span>}
        </div>
        <div className={styles.topActions}>
          <button
            type="button"
            className={styles.exitBtn}
            data-ocean-panel-toggle
            onClick={() => setPanelOpen((open) => !open)}
          >
            {panelOpen ? '收起参数' : '展开参数'}
          </button>
          <button type="button" className={styles.exitBtn} data-ocean-exit onClick={exit}>
            返回编辑器 <kbd>ESC</kbd>
          </button>
        </div>
      </div>

      {error !== null ? (
        <div className={styles.errorCard} role="alert">
          <h2>海洋场景无法启动</h2>
          <p>{error}</p>
          <p className={styles.errorHint}>请确认浏览器支持 WebGL2 且已开启硬件加速。</p>
          <button type="button" onClick={exit}>
            返回编辑器
          </button>
        </div>
      ) : (
        <>
          {ui !== null && panelOpen && (
            <aside className={styles.panel} data-ocean-panel>
              <div className={styles.section}>
                <div className={styles.sectionTitle}>电影预设</div>
                <div className={styles.presets}>
                  {OCEAN_PRESET_NAMES.map((name) => (
                    <button
                      key={name}
                      type="button"
                      className={`${styles.presetBtn} ${
                        ui.preset === name ? styles.presetActive : ''
                      }`}
                      data-ocean-preset={name}
                      aria-pressed={ui.preset === name}
                      onClick={() => handlePreset(name)}
                    >
                      {name}
                    </button>
                  ))}
                </div>
              </div>

              <div className={styles.section} data-ocean-custom>
                <div className={styles.sectionTitle}>自定义参数</div>
                <div className={styles.customActions}>
                  <button
                    type="button"
                    className={`${styles.saveBtn} ${hasUnsaved ? styles.saveBtnDirty : ''}`}
                    data-ocean-save-custom
                    onClick={handleSaveCustom}
                  >
                    保存为自定义参数
                  </button>
                  {savedCustom !== null && (
                    <button
                      type="button"
                      className={styles.clearBtn}
                      data-ocean-clear-custom
                      title="清除已保存的自定义参数，海岸「自定义」将重新禁用"
                      onClick={handleClearCustom}
                    >
                      清除
                    </button>
                  )}
                </div>
                <div className={styles.customStatus} data-ocean-custom-status>
                  {savedCustom === null
                    ? '尚未保存：调好参数后点上方按钮，即可在海岸预设中选「自定义」'
                    : isSaved
                      ? '已保存 · 返回编辑器后可在海岸预设中选「自定义」'
                      : '有未保存的改动 · 点「保存为自定义参数」更新海岸调用的参数'}
                </div>
              </div>

              <div className={styles.section}>
                <div className={styles.sectionTitle}>时间</div>
                <Slider
                  label="太阳高度"
                  value={ui.sunElevation}
                  min={-3}
                  max={89}
                  step={0.5}
                  onChange={(value) => handleSun('el', value)}
                />
                <Slider
                  label="太阳方位"
                  value={ui.sunAzimuth}
                  min={0}
                  max={360}
                  step={1}
                  onChange={(value) => handleSun('az', value)}
                />
              </div>

              <div className={styles.section}>
                <div className={styles.sectionTitle}>浪</div>
                <Slider
                  label="振幅"
                  value={ui.amplitude}
                  min={0.1}
                  max={3.5}
                  step={0.05}
                  onChange={(value) => withScene((scene) => scene.setWaveParam('amplitude', value))}
                />
                <Slider
                  label="碎浪"
                  value={ui.choppy}
                  min={0}
                  max={1.4}
                  step={0.02}
                  onChange={(value) => withScene((scene) => scene.setWaveParam('choppy', value))}
                />
                <Slider
                  label="速度"
                  value={ui.speed}
                  min={0}
                  max={3}
                  step={0.05}
                  onChange={(value) => withScene((scene) => scene.setWaveParam('speed', value))}
                />
                <Slider
                  label="波数"
                  value={ui.waveCount}
                  min={4}
                  max={40}
                  step={1}
                  onChange={(value) => withScene((scene) => scene.setWaveParam('waveCount', value))}
                />
              </div>

              <div className={styles.section}>
                <div className={styles.sectionTitle}>水体与云</div>
                <Slider
                  label="清澈度"
                  value={ui.clarity}
                  min={0.3}
                  max={3}
                  step={0.05}
                  onChange={(value) => withScene((scene) => scene.setClarity(value))}
                />
                <label className={styles.checkRow}>
                  <span className={styles.rowLabel}>体积云</span>
                  <input
                    type="checkbox"
                    checked={ui.cloudEnabled}
                    onChange={(event) =>
                      withScene((scene) => scene.setCloudEnabled(event.target.checked))
                    }
                  />
                </label>
                <Slider
                  label="云量"
                  value={ui.cloudCoverage}
                  min={0.1}
                  max={0.95}
                  step={0.01}
                  disabled={!ui.cloudEnabled}
                  onChange={(value) => withScene((scene) => scene.setCloudCoverage(value))}
                />
                <Slider
                  label="云密度"
                  value={ui.cloudDensity}
                  min={0.2}
                  max={3}
                  step={0.05}
                  disabled={!ui.cloudEnabled}
                  onChange={(value) => withScene((scene) => scene.setCloudDensity(value))}
                />
              </div>

              <div className={styles.section}>
                <div className={styles.sectionTitle}>画面</div>
                <Slider
                  label="曝光"
                  value={ui.exposure}
                  min={0.3}
                  max={2}
                  step={0.02}
                  onChange={(value) => withScene((scene) => scene.setPostParam('exposure', value))}
                />
                <Slider
                  label="泛光"
                  value={ui.bloom}
                  min={0}
                  max={2}
                  step={0.02}
                  onChange={(value) => withScene((scene) => scene.setPostParam('bloom', value))}
                />
                <Slider
                  label="饱和度"
                  value={ui.saturation}
                  min={0.5}
                  max={1.6}
                  step={0.02}
                  onChange={(value) =>
                    withScene((scene) => scene.setPostParam('saturation', value))
                  }
                />
              </div>
            </aside>
          )}

          <div className={styles.dock} data-ocean-dock>
            <button type="button" onClick={() => withScene((scene) => scene.diveTo(-12))}>
              ▼ 潜入水下
            </button>
            <button type="button" onClick={() => withScene((scene) => scene.diveTo(14))}>
              ▲ 回到水面
            </button>
            <span className={styles.sep} />
            <button
              type="button"
              onClick={() => withScene((scene) => scene.dropAtTarget('sphere'))}
            >
              投放球体
            </button>
            <button type="button" onClick={() => withScene((scene) => scene.dropAtTarget('cube'))}>
              投放方块
            </button>
            <button type="button" onClick={() => withScene((scene) => scene.clearBodies())}>
              清空漂浮物
            </button>
            <span className={styles.sep} />
            <button
              type="button"
              className={ui?.autoRotate === true ? styles.pressed : ''}
              aria-pressed={ui?.autoRotate === true}
              onClick={() =>
                withScene((scene) => scene.setAutoRotate(!scene.getUiState().autoRotate))
              }
            >
              自动环绕
            </button>
          </div>

          <div className={styles.hint}>
            拖拽旋转 · 滚轮缩放 · 右键平移可下潜 · 双击水面投放漂浮物（Shift 投方块）
          </div>
        </>
      )}
    </div>
  );
}
