/** 城市场景面板：仅导入城市模型后显示；缩放 / 高度 / 水平 X/Z 滑块 + 重置变换 + 移除城市 */
import common from './panels.module.css';
import styles from './SidePanels.module.css';
import PanelHead from './PanelHead';
import { defaultCityTransform } from '../serializer/defaults';
import { useSceneStore } from '../scene/sceneStore';
import { useEditorStore } from '../store/useEditorStore';
import { useUiStore } from './uiStore';

export default function CityPanel(): JSX.Element | null {
  const city = useSceneStore((state) => state.meta.city);
  const cityObject = useSceneStore((state) => state.cityObject);
  const mode = useEditorStore((state) => state.mode);
  const collapsed = useUiStore((state) => state.collapsed.city);
  const toggleCollapsed = useUiStore((state) => state.toggleCollapsed);
  const showToast = useUiStore((state) => state.showToast);

  // 漫游 / 预览时隐藏城市场景面板（与原版 syncCityPanelVisibility 一致）
  if (city === null || mode === 'walk' || mode === 'preview') return null;

  const { transform } = city;
  const patch = (next: Partial<typeof transform>): void => {
    useSceneStore.getState().updateCityTransform(next);
  };

  return (
    <aside
      className={`${common.panel} ${styles.cityPanel}`}
      data-panel="city"
      aria-label="城市场景"
    >
      <PanelHead
        panel="city"
        title="城市场景"
        collapsed={collapsed}
        onToggle={() => toggleCollapsed('city')}
      />
      {!collapsed && (
        <div className={styles.cityBody}>
          <div className={styles.cityName} title="当前城市场景文件名">
            {city.fileName}
            {cityObject === null ? '（缺失）' : ''}
          </div>
          <div className={styles.row}>
            <label htmlFor="city-scale">缩放</label>
            <input
              id="city-scale"
              type="range"
              min="0.1"
              max="5"
              step="0.01"
              value={transform.scale}
              onChange={(event) => patch({ scale: Number(event.target.value) })}
            />
            <span className={styles.val}>{transform.scale.toFixed(2)}×</span>
          </div>
          <div className={styles.row}>
            <label htmlFor="city-y">高度</label>
            <input
              id="city-y"
              type="range"
              min="-20"
              max="20"
              step="0.05"
              value={transform.y}
              onChange={(event) => patch({ y: Number(event.target.value) })}
            />
            <span className={styles.val}>{transform.y.toFixed(2)} m</span>
          </div>
          <div className={styles.row}>
            <label htmlFor="city-x">水平 X</label>
            <input
              id="city-x"
              type="range"
              min="-100"
              max="100"
              step="0.5"
              value={transform.x}
              onChange={(event) => patch({ x: Number(event.target.value) })}
            />
            <span className={styles.val}>{transform.x.toFixed(1)} m</span>
          </div>
          <div className={styles.row}>
            <label htmlFor="city-z">水平 Z</label>
            <input
              id="city-z"
              type="range"
              min="-100"
              max="100"
              step="0.5"
              value={transform.z}
              onChange={(event) => patch({ z: Number(event.target.value) })}
            />
            <span className={styles.val}>{transform.z.toFixed(1)} m</span>
          </div>
          <div className={styles.actions}>
            <button
              type="button"
              title="缩放 / 位置恢复到默认值"
              onClick={() => {
                const base = defaultCityTransform();
                useSceneStore.getState().updateCityTransform({ ...base });
                showToast('城市场景已回到导入时的状态');
              }}
            >
              重置变换
            </button>
            <button
              type="button"
              className={styles.danger}
              title="从场景中移除城市场景模型"
              onClick={() => useSceneStore.getState().removeCity()}
            >
              移除城市
            </button>
          </div>
        </div>
      )}
    </aside>
  );
}
