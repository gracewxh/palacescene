/**
 * 右侧统一环境属性面板（由视图栏「环境」入口控制显隐）：
 * 顶部「海洋 / 雨 / 雪」三项模式开关：雨与雪互斥，海洋可与雨 / 雪共存；
 * 24 小时太阳轨迹（东升 → 南中 → 西落 → 北夜，360°/24h，可拖动或自动播放）；
 * 下方海洋预设 / 海平面 / 站在海边，以及全部 104 项环境参数（海洋 53 + 雨雪 51）。
 *
 * 关闭「环境」即恢复默认编辑器；开启后天空 / 体积云 / 太阳 / 电影后处理统一继承环境层，
 * 不单独设定第二套天气光照与后处理。
 */
import { useCallback, useEffect, useState } from 'react';
import styles from './EnvironmentPanel.module.css';
import OceanParamsPanel from './OceanParamsPanel';
import {
  DEFAULT_ENV_PARAMS,
  ENV_PARAM_COUNT,
  ENV_PARAM_GROUPS,
  ENV_PARAMS,
} from '../ocean/environmentParams';
import { DEFAULT_OCEAN_PARAMS, type OceanParamValue, type OceanParamValues } from '../ocean/oceanParams';
import {
  compassDirectionLabel,
  formatSolarHour,
  hourFromAzimuth,
  solarAnglesAtHour,
} from '../ocean/solarPath';
import { OCEAN_PRESET_NAMES } from '../ocean/presets';
import { COAST_SEA_LEVEL_MAX, COAST_SEA_LEVEL_MIN } from '../scene/coastGround';
import { moveCameraToShore } from '../scene/shoreView';
import { useEditorStore } from '../store/useEditorStore';
import { useUiStore } from './uiStore';

export default function EnvironmentPanel(): JSX.Element | null {
  const preset = useEditorStore((state) => state.coastPreset);
  const seaLevel = useEditorStore((state) => state.coastSeaLevel);
  const coastParams = useEditorStore((state) => state.coastParams);
  const setCoastPreset = useEditorStore((state) => state.setCoastPreset);
  const setCoastSeaLevel = useEditorStore((state) => state.setCoastSeaLevel);
  const setCoastParam = useEditorStore((state) => state.setCoastParam);
  const underwater = useUiStore((state) => state.coastUnderwater);
  const showToast = useUiStore((state) => state.showToast);
  const [solarPlaying, setSolarPlaying] = useState(false);
  const [solarSpeed, setSolarSpeed] = useState(1);

  const enabled = useEditorStore((state) => state.environmentEnabled);
  const applySolarHour = useCallback(
    (hour: number): void => {
      const { elevation, azimuth } = solarAnglesAtHour(hour);
      setCoastParam('sunAzimuth', azimuth);
      setCoastParam('sunElevation', elevation);
    },
    [setCoastParam],
  );

  // 自动播放：按真实时间推进 24 小时太阳轨迹（1~4 模拟小时/秒）
  useEffect(() => {
    if (!enabled || !solarPlaying) return;
    let last = performance.now();
    const timer = window.setInterval(() => {
      const now = performance.now();
      const dt = (now - last) / 1000;
      last = now;
      const current = useEditorStore.getState().coastParams;
      const az = Number(current.sunAzimuth ?? DEFAULT_OCEAN_PARAMS.sunAzimuth);
      applySolarHour(hourFromAzimuth(az) + dt * solarSpeed);
    }, 100);
    return () => window.clearInterval(timer);
  }, [enabled, solarPlaying, solarSpeed, applySolarHour]);

  if (!enabled) return null;

  const values: OceanParamValues = { ...DEFAULT_ENV_PARAMS, ...coastParams };
  const oceanEnabled = values.oceanEnabled === true;
  const snowEnabled = values.snowEnabled === true;
  const rainEnabled = values.rainEnabled === true;
  const solarAzimuth = Number(values.sunAzimuth ?? DEFAULT_OCEAN_PARAMS.sunAzimuth);
  const solarHour = hourFromAzimuth(solarAzimuth);

  const handleGoShore = (): void => {
    moveCameraToShore();
    const ed = useEditorStore.getState();
    ed.clearSelection();
    ed.setMeasure(null);
    ed.setMode('walk');
    showToast('已到海边：点击画布锁定鼠标，沿沙滩走下去即可入海');
  };

  const handleParam = (id: string, value: OceanParamValue): void => {
    setCoastParam(id, value);
  };

  const resetWeatherParams = (): void => {
    for (const spec of ENV_PARAMS) {
      if (spec.origin === 'weather') setCoastParam(spec.id, spec.defaultValue);
    }
  };

  return (
    <div className={styles.panel} data-panel="environment" aria-label="环境属性面板">
      <div className={styles.head}>
        <span className={styles.title}>环境属性</span>
        {underwater && oceanEnabled && (
          <span className={styles.underwater} data-env-underwater>
            水下
          </span>
        )}
        <button type="button" className={styles.mini} title="恢复雨雪默认参数" onClick={resetWeatherParams}>
          重置雨雪
        </button>
      </div>

      <div className={styles.modes} role="group" aria-label="环境模式">
        <button
          type="button"
          className={`${styles.mode} ${oceanEnabled ? styles.modeActive : ''}`}
          data-env="ocean"
          aria-pressed={oceanEnabled}
          title="海洋：生成实时海面与沙滩，可与雨 / 雪同时开启"
          onClick={() => setCoastParam('oceanEnabled', !oceanEnabled)}
        >
          海洋
        </button>
        <button
          type="button"
          className={`${styles.mode} ${rainEnabled ? styles.modeActive : ''}`}
          data-env="rain"
          aria-pressed={rainEnabled}
          title="降雨：与降雪互斥，可与海洋共存"
          onClick={() => setCoastParam('rainEnabled', !rainEnabled)}
        >
          雨
        </button>
        <button
          type="button"
          className={`${styles.mode} ${snowEnabled ? styles.modeActive : ''}`}
          data-env="snow"
          aria-pressed={snowEnabled}
          title="降雪与积雪：与降雨互斥，可与海洋共存"
          onClick={() => setCoastParam('snowEnabled', !snowEnabled)}
        >
          雪
        </button>
      </div>

      <div className={styles.solarBar}>
        <div className={styles.solarHead}>
          <span className={styles.solarTitle}>24 小时太阳轨迹</span>
          <b className={styles.solarTime} data-solar-time>
            {formatSolarHour(solarHour)} · {compassDirectionLabel(solarAzimuth)}
          </b>
          <button
            type="button"
            className={`${styles.solarPlay} ${solarPlaying ? styles.solarPlayActive : ''}`}
            data-solar-play
            aria-pressed={solarPlaying}
            title={solarPlaying ? '暂停昼夜播放' : '自动播放 24 小时昼夜循环'}
            onClick={() => setSolarPlaying((v) => !v)}
          >
            {solarPlaying ? '暂停' : '播放'}
          </button>
          <select
            className={styles.solarSpeed}
            data-solar-speed
            aria-label="昼夜播放速度"
            value={solarSpeed}
            onChange={(e) => setSolarSpeed(Number(e.target.value))}
          >
            <option value={0.5}>0.5×</option>
            <option value={1}>1×</option>
            <option value={2}>2×</option>
            <option value={4}>4×</option>
          </select>
        </div>
        <input
          type="range"
          className={styles.solarRange}
          data-solar-hour
          aria-label="24 小时太阳轨迹"
          min={0}
          max={24}
          step={0.05}
          value={solarHour}
          onChange={(event) => applySolarHour(Number(event.target.value))}
        />
        <div className={styles.solarScale}>
          <span>00 北</span>
          <span>06 东升</span>
          <span>12 南中</span>
          <span>18 西落</span>
          <span>24 北</span>
        </div>
      </div>

      {oceanEnabled && (
        <div className={styles.oceanBar}>
          <label className={styles.field}>
            <span className={styles.label}>预设</span>
            <select
              className={styles.select}
              data-env-preset
              aria-label="海洋预设"
              value={preset}
              onChange={(event) => setCoastPreset(event.target.value)}
            >
              {OCEAN_PRESET_NAMES.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <label className={styles.seaLevel}>
            <span className={styles.label}>海平面</span>
            <input
              type="range"
              data-env-sealevel
              aria-label="海平面高度"
              min={COAST_SEA_LEVEL_MIN}
              max={COAST_SEA_LEVEL_MAX}
              step={0.1}
              value={seaLevel}
              onChange={(event) => setCoastSeaLevel(Number(event.target.value))}
            />
            <b className={styles.value}>{seaLevel.toFixed(1)} m</b>
          </label>
          <button type="button" className={styles.walkBtn} data-env-walk onClick={handleGoShore}>
            站在海边（进入漫游）
          </button>
        </div>
      )}

      <div className={styles.groups}>
        <OceanParamsPanel
          preset={preset}
          values={values}
          presetMode="hidden"
          groups={ENV_PARAM_GROUPS}
          params={ENV_PARAMS}
          title={`全部环境参数 · ${ENV_PARAM_COUNT} 项`}
          seaActive={oceanEnabled}
          onPresetChange={setCoastPreset}
          onParamChange={handleParam}
        />
      </div>
      <div className={styles.note}>
        雨与雪互斥，海洋可与雨 / 雪共存；未开启海洋时仅启用环境层（天空 / 体积云 / 太阳 / 后期），
        标注「仅海岸」的分组不生效。时间滑块按东升南中西落驱动太阳，也可直接微调下方高度 / 方位。
      </div>
    </div>
  );
}
