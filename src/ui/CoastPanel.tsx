/**
 * 海岸环境面板（开启「海岸」后显示在视图栏下方）：
 * 海洋电影预设、海平面高度、一键站到岸边进入漫游（沿沙滩走下去即可入海）、水下状态徽标。
 */
import styles from './CoastPanel.module.css';
import { OCEAN_PRESET_NAMES } from '../ocean/presets';
import { CUSTOM_OCEAN_PRESET, useCustomOceanParams } from '../ocean/customOceanParams';
import { COAST_SEA_LEVEL_MAX, COAST_SEA_LEVEL_MIN } from '../scene/coastGround';
import { moveCameraToShore } from '../scene/shoreView';
import { useEditorStore } from '../store/useEditorStore';
import { useUiStore } from './uiStore';

export default function CoastPanel(): JSX.Element | null {
  const preset = useEditorStore((state) => state.coastPreset);
  const seaLevel = useEditorStore((state) => state.coastSeaLevel);
  const setCoastPreset = useEditorStore((state) => state.setCoastPreset);
  const setCoastSeaLevel = useEditorStore((state) => state.setCoastSeaLevel);
  const underwater = useUiStore((state) => state.coastUnderwater);
  const showToast = useUiStore((state) => state.showToast);
  const customParams = useCustomOceanParams((state) => state.custom);

  /** 选一个面向大海的岸边落脚点并切到漫游模式（之后点击画布锁定鼠标即可 WASD 走动） */
  const handleGoShore = (): void => {
    moveCameraToShore();
    const ed = useEditorStore.getState();
    ed.clearSelection();
    ed.setMeasure(null);
    ed.setMode('walk');
    showToast('已到海边：点击画布锁定鼠标，沿沙滩走下去即可入海');
  };

  return (
    <div className={styles.panel} data-panel="coast" aria-label="海岸环境面板">
      <div className={styles.head}>
        <span className={styles.title}>海岸</span>
        {underwater && (
          <span className={styles.underwater} data-coast-underwater>
            水下
          </span>
        )}
      </div>
      <label className={styles.field}>
        <span className={styles.label}>预设</span>
        <select
          className={styles.select}
          data-coast-preset
          aria-label="海洋预设"
          value={preset}
          onChange={(event) => setCoastPreset(event.target.value)}
        >
          {OCEAN_PRESET_NAMES.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
          <option
            value={CUSTOM_OCEAN_PRESET}
            disabled={customParams === null}
            title={
              customParams === null
                ? '先在导航栏「海洋」场景中调好参数，并点「保存为自定义参数」'
                : '调用「海洋」场景中保存的自定义参数'
            }
          >
            {CUSTOM_OCEAN_PRESET}
          </option>
        </select>
      </label>
      <label className={styles.field}>
        <span className={styles.label}>海平面</span>
        <input
          type="range"
          data-coast-sealevel
          aria-label="海平面高度"
          min={COAST_SEA_LEVEL_MIN}
          max={COAST_SEA_LEVEL_MAX}
          step={0.1}
          value={seaLevel}
          onChange={(event) => setCoastSeaLevel(Number(event.target.value))}
        />
        <b className={styles.value}>{seaLevel.toFixed(1)} m</b>
      </label>
      <button type="button" className={styles.walkBtn} data-coast-walk onClick={handleGoShore}>
        站在海边（进入漫游）
      </button>
    </div>
  );
}
