/**
 * 右侧统一环境属性面板（由视图栏「环境」入口控制显隐）：
 * 顶部「海洋 / 雨 / 雪」三项模式开关：雨与雪互斥，海洋可与雨 / 雪共存；
 * 北纬 45° · 12 月太阳轨迹（真天文计算，12/21 冬至日出 07:43 东南、正午 21.6° 正南、
 * 日落 16:17 西南；可拖动时间、选 12 月日期或自动播放）与地面实景指南针开关；
 * 下方海洋预设 / 海平面 / 站在海边，以及全部 104 项环境参数（海洋 53 + 雨雪 51）。
 *
 * 关闭「环境」即恢复默认编辑器；开启后天空 / 体积云 / 太阳 / 电影后处理统一继承环境层，
 * 不单独设定第二套天气光照与后处理。
 *
 * 面板与解耦后的环境层独立控制：标题栏左键拖动可移动位置（双击复位，位置记忆到 localStorage）；
 * 标题栏「✕」仅收起面板、保留环境效果；「退出」才关闭环境层恢复默认编辑器。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import styles from './EnvironmentPanel.module.css';
import usePanelDrag from './usePanelDrag';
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
  DEFAULT_SOLAR_DAY,
  formatSolarHour,
  normalizeSolarHour,
  solarAnglesAtHour,
  solarDayInfo,
  solarHourFromAngles,
  SOLAR_DAY_MAX,
  SOLAR_DAY_MIN,
  SOLAR_LATITUDE_DEG,
  SOLAR_MONTH,
} from '../ocean/solarPath';
import { OCEAN_PRESET_NAMES } from '../ocean/presets';
import { SceneManager } from '../scene/SceneManager';
import { COAST_SEA_LEVEL_MAX, COAST_SEA_LEVEL_MIN } from '../scene/coastGround';
import { moveCameraToShore } from '../scene/shoreView';
import { useEditorStore } from '../store/useEditorStore';
import { useUiStore, type PanelPosition } from './uiStore';

const DECEMBER_DAYS = Array.from({ length: SOLAR_DAY_MAX - SOLAR_DAY_MIN + 1 }, (_, i) => i + 1);

export default function EnvironmentPanel(): JSX.Element | null {
  const preset = useEditorStore((state) => state.coastPreset);
  const seaLevel = useEditorStore((state) => state.coastSeaLevel);
  const coastParams = useEditorStore((state) => state.coastParams);
  const setCoastPreset = useEditorStore((state) => state.setCoastPreset);
  const setCoastSeaLevel = useEditorStore((state) => state.setCoastSeaLevel);
  const setCoastParam = useEditorStore((state) => state.setCoastParam);
  const underwater = useUiStore((state) => state.coastUnderwater);
  const showToast = useUiStore((state) => state.showToast);
  const setCollapsed = useUiStore((state) => state.setCollapsed);
  const exitEnvironment = useUiStore((state) => state.exitEnvironment);
  const envPanelPos = useUiStore((state) => state.envPanelPos);
  const setEnvPanelPos = useUiStore((state) => state.setEnvPanelPos);
  const panelRef = useRef<HTMLDivElement>(null);
  const handleCommitPos = useCallback((pos: PanelPosition) => setEnvPanelPos(pos), [setEnvPanelPos]);
  const handleResetPos = useCallback(() => setEnvPanelPos(null), [setEnvPanelPos]);
  const { dragPos, dragging, handlePointerDown, handleDoubleClick } = usePanelDrag({
    panelRef,
    position: envPanelPos,
    onCommit: handleCommitPos,
    onReset: handleResetPos,
  });
  const [solarPlaying, setSolarPlaying] = useState(false);
  const [solarSpeed, setSolarSpeed] = useState(1);
  const [solarDay, setSolarDay] = useState(DEFAULT_SOLAR_DAY);
  const [compassEnabled, setCompassEnabled] = useState(true);

  const enabled = useEditorStore((state) => state.environmentEnabled);

  // 指南针与轨迹弧线随环境层挂载 / 卸载，直接交给场景宿主，不占用 103 项环境参数
  useEffect(() => {
    if (enabled) {
      SceneManager.getInstance().setCompassOptions({ compassEnabled, solarDay });
    }
  }, [enabled, compassEnabled, solarDay]);

  const applySolarHour = useCallback(
    (hour: number, day = solarDay): void => {
      const { elevation, azimuth } = solarAnglesAtHour(hour, day);
      setCoastParam('sunAzimuth', azimuth);
      setCoastParam('sunElevation', elevation);
    },
    [setCoastParam, solarDay],
  );

  // 自动播放：按真太阳时推进 24 小时（1~4 模拟小时/秒）
  useEffect(() => {
    if (!enabled || !solarPlaying) return;
    let last = performance.now();
    const timer = window.setInterval(() => {
      const now = performance.now();
      const dt = (now - last) / 1000;
      last = now;
      const current = useEditorStore.getState().coastParams;
      const el = Number(current.sunElevation ?? DEFAULT_OCEAN_PARAMS.sunElevation);
      const az = Number(current.sunAzimuth ?? DEFAULT_OCEAN_PARAMS.sunAzimuth);
      applySolarHour(normalizeSolarHour(solarHourFromAngles(el, az, solarDay)) + dt * solarSpeed);
    }, 100);
    return () => window.clearInterval(timer);
  }, [enabled, solarPlaying, solarSpeed, solarDay, applySolarHour]);

  if (!enabled) return null;

  const values: OceanParamValues = { ...DEFAULT_ENV_PARAMS, ...coastParams };
  const oceanEnabled = values.oceanEnabled === true;
  const snowEnabled = values.snowEnabled === true;
  const rainEnabled = values.rainEnabled === true;
  const solarAzimuth = Number(values.sunAzimuth ?? DEFAULT_OCEAN_PARAMS.sunAzimuth);
  const solarElevation = Number(values.sunElevation ?? DEFAULT_OCEAN_PARAMS.sunElevation);
  const solarHour = solarHourFromAngles(solarElevation, solarAzimuth, solarDay);
  const dayInfo = solarDayInfo(solarDay);

  const handleDayChange = (day: number): void => {
    setSolarDay(day);
    applySolarHour(solarHour, day);
  };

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

  /** 仅收起面板，环境效果与全部参数保留；视图栏「环境」可原地唤回 */
  const handleClosePanel = (): void => {
    setCollapsed('env', true);
    showToast('已收起环境面板，环境效果保留（点视图栏「环境」唤回）');
  };

  /** 真正退出环境层，恢复默认编辑器 */
  const handleExitEnvironment = (): void => {
    exitEnvironment();
    showToast('环境已关闭：已恢复默认编辑器天空与材质');
  };

  const resetWeatherParams = (): void => {
    for (const spec of ENV_PARAMS) {
      if (spec.origin === 'weather') setCoastParam(spec.id, spec.defaultValue);
    }
  };

  const activePos = dragPos ?? envPanelPos;

  return (
    <div
      ref={panelRef}
      className={`${styles.panel} ${dragging ? styles.dragging : ''}`}
      data-panel="environment"
      aria-label="环境属性面板"
      style={activePos ? { left: activePos.x, top: activePos.y, right: 'auto' } : undefined}
    >
      <div
        className={`${styles.head} ${dragging ? styles.headDragging : ''}`}
        data-env-drag-handle
        title="按住左键拖动面板位置 · 双击复位到右上角"
        onPointerDown={handlePointerDown}
        onDoubleClick={handleDoubleClick}
      >
        <span className={styles.title}>环境属性</span>
        {underwater && oceanEnabled && (
          <span className={styles.underwater} data-env-underwater>
            水下
          </span>
        )}
        <button type="button" className={styles.mini} title="恢复雨雪默认参数" onClick={resetWeatherParams}>
          重置雨雪
        </button>
        <button
          type="button"
          className={styles.mini}
          data-env-exit
          title="退出环境：关闭环境效果并恢复默认编辑器"
          onClick={handleExitEnvironment}
        >
          退出
        </button>
        <button
          type="button"
          className={styles.close}
          data-env-close
          aria-label="收起环境面板"
          title="仅收起面板，环境效果保留；点视图栏「环境」可唤回"
          onClick={handleClosePanel}
        >
          ✕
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
          <span className={styles.solarTitle}>
            太阳轨迹 · 北纬 {SOLAR_LATITUDE_DEG}° · {SOLAR_MONTH} 月
          </span>
          <select
            className={styles.solarDate}
            data-solar-day
            aria-label="12 月日期"
            value={solarDay}
            onChange={(event) => handleDayChange(Number(event.target.value))}
          >
            {DECEMBER_DAYS.map((day) => (
              <option key={day} value={day}>
                12/{String(day).padStart(2, '0')}
                {day === DEFAULT_SOLAR_DAY ? ' 冬至' : ''}
              </option>
            ))}
          </select>
        </div>
        <div className={styles.solarMeta}>
          <b className={styles.solarTime} data-solar-time>
            {formatSolarHour(solarHour)} · {compassDirectionLabel(solarAzimuth)} · {solarElevation.toFixed(1)}°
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
          step={0.01}
          value={solarHour}
          onChange={(event) => applySolarHour(Number(event.target.value))}
        />
        <div className={styles.solarScale}>
          <span style={{ left: '0%' }}>00 北夜</span>
          <span style={{ left: `${(dayInfo.sunrise / 24) * 100}%` }}>升</span>
          <span style={{ left: '50%' }}>12 南中</span>
          <span style={{ left: `${(dayInfo.sunset / 24) * 100}%` }}>落</span>
          <span style={{ right: '0%' }}>24 北夜</span>
        </div>
        <div className={styles.solarSummary} data-solar-summary>
          日出 {formatSolarHour(dayInfo.sunrise)}（{Math.round(dayInfo.sunriseAzimuth)}° 东南）·
          日落 {formatSolarHour(dayInfo.sunset)}（{Math.round(dayInfo.sunsetAzimuth)}° 西南）·
          正午 {dayInfo.noonElevation}° · 昼长 {dayInfo.daylightHours.toFixed(1)}h
        </div>
        <label className={styles.compassRow}>
          <input
            type="checkbox"
            data-compass-toggle
            checked={compassEnabled}
            onChange={() => setCompassEnabled((v) => !v)}
          />
          <span>地面指南针 + 当日轨迹弧线（表针投真实日影）</span>
        </label>
        <button
          type="button"
          className={styles.solarFaceSouth}
          data-solar-face-south
          title="把相机移到北侧面向南，完整看到左东升、右西落的冬季太阳轨迹"
          onClick={() => SceneManager.getInstance().faceSouthForSolarView()}
        >
          面向南看轨迹（左东升 · 右西落）
        </button>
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
        标注「仅海岸」的分组不生效。时间滑块按北纬 45° · 12 月真实太阳轨迹驱动太阳，也可直接微调下方高度 / 方位。
        拖动标题栏可移动面板（双击复位）；「✕」仅收起面板并保留环境效果，「退出」恢复默认编辑器。
      </div>
    </div>
  );
}
