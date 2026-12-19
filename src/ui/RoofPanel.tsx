/**
 * 屋顶 / 屋架子面板（两个工具共用）：形式、坡度、出檐、椽距、硬山/悬山、屋脊/封山墙/柱梁、瓦面材质。
 * 面板参数直接写入 editorStore.toolOptions.roof / toolOptions.truss，工具落点时读取。
 */
import type { EndStyle, RoofMaterialId, RoofType } from '../types';
import { ROOF_TYPE_LABELS } from '../types';
import common from './panels.module.css';
import styles from './SubPanels.module.css';
import { ROOF_MATERIAL_OPTIONS, ROOF_TYPE_EN } from './labels';
import { useEditorStore } from '../store/useEditorStore';
import { useUiStore } from './uiStore';

const ROOF_TYPES: readonly RoofType[] = ['gable', 'shed', 'hip', 'gable_hip', 'pyramid'];

interface SharedPatch {
  type?: RoofType;
  pitch?: number;
  overhang?: number;
  endStyle?: EndStyle;
}

export default function RoofPanel(): JSX.Element | null {
  const tool = useEditorStore((state) => state.tool);
  const roof = useEditorStore((state) => state.toolOptions.roof);
  const truss = useEditorStore((state) => state.toolOptions.truss);
  const collapsed = useUiStore((state) => state.collapsed.roof);
  const toggleCollapsed = useUiStore((state) => state.toggleCollapsed);

  if (tool !== 'roof' && tool !== 'truss') return null;

  const isRoof = tool === 'roof';
  const shared = isRoof ? roof : truss;

  const patchShared = (patch: SharedPatch): void => {
    const ed = useEditorStore.getState();
    if (isRoof) ed.setToolOptions({ roof: patch });
    else ed.setToolOptions({ truss: patch });
  };

  const patchRoof = (patch: {
    ridge?: boolean;
    gableFill?: boolean;
    materialId?: RoofMaterialId;
  }): void => {
    useEditorStore.getState().setToolOptions({ roof: patch });
  };

  const patchTruss = (patch: { rafterGap?: number; beams?: boolean }): void => {
    useEditorStore.getState().setToolOptions({ truss: patch });
  };

  const materialLabel =
    ROOF_MATERIAL_OPTIONS.find((item) => item.id === roof.materialId)?.label ?? '青瓦';

  return (
    <div
      className={`${common.panel} ${styles.subPanel} ${styles.wide}`}
      data-panel="roof"
      aria-label="屋顶面板"
    >
      <button
        type="button"
        className={common.subHead}
        aria-expanded={!collapsed}
        onClick={() => toggleCollapsed('roof')}
      >
        <span>{isRoof ? '屋顶' : '屋架'}</span>
        <span className={`${common.chev} ${collapsed ? common.chevCollapsed : ''}`}>⌄</span>
      </button>
      {!collapsed && (
        <div>
          <div className={styles.modeList}>
            {ROOF_TYPES.map((type) => (
              <button
                key={type}
                type="button"
                className={`${styles.modeItem} ${shared.type === type ? styles.modeItemActive : ''}`}
                data-rooftype={type}
                aria-pressed={shared.type === type}
                onClick={() => patchShared({ type })}
              >
                {ROOF_TYPE_LABELS[type]} <small>{ROOF_TYPE_EN[type]}</small>
              </button>
            ))}
          </div>
          <div className={styles.snapLine}>
            <span>坡度</span>
            <b>{`${Math.round(shared.pitch)}°`}</b>
          </div>
          <input
            type="range"
            className={styles.range}
            aria-label="屋顶坡度"
            min="8"
            max="60"
            step="1"
            value={shared.pitch}
            onChange={(event) => patchShared({ pitch: Number(event.target.value) })}
          />
          <div
            className={`${styles.snapLine} ${styles.snapLinePlain}`}
            title="出檐＝檐椽从檐檩向外挑出的水平长度；只让檐口往外、往下走，不改柱高、梁底和脊高"
          >
            <span>出檐</span>
            <b>{`${shared.overhang.toFixed(2)} m`}</b>
          </div>
          <input
            type="range"
            className={styles.range}
            aria-label="屋顶出檐"
            min="0"
            max="1.6"
            step="0.05"
            value={shared.overhang}
            title="清式小式：上檐出约檐柱高的 3/10，其中檐椽 2/3、飞椽 1/3"
            onChange={(event) => patchShared({ overhang: Number(event.target.value) })}
          />
          {!isRoof && (
            <>
              <div className={`${styles.snapLine} ${styles.snapLinePlain}`}>
                <span>椽距</span>
                <b>{`${truss.rafterGap.toFixed(2)} m`}</b>
              </div>
              <input
                type="range"
                className={styles.range}
                aria-label="屋架椽距"
                min="0.2"
                max="0.6"
                step="0.02"
                value={truss.rafterGap}
                onChange={(event) => patchTruss({ rafterGap: Number(event.target.value) })}
              />
            </>
          )}
          <div className={`${styles.roofGrid} ${styles.roofGridSpaced}`}>
            <button
              type="button"
              className={`${styles.modeItem} ${shared.endStyle === 'flush' ? styles.modeItemActive : ''}`}
              data-roofend="flush"
              aria-pressed={shared.endStyle === 'flush'}
              title="屋面齐山墙面收口，两端不出檐"
              onClick={() => patchShared({ endStyle: 'flush' })}
            >
              硬山
            </button>
            <button
              type="button"
              className={`${styles.modeItem} ${shared.endStyle === 'span' ? styles.modeItemActive : ''}`}
              data-roofend="span"
              aria-pressed={shared.endStyle === 'span'}
              title="屋面挑出山墙，两端也出檐（北方农村常见）"
              onClick={() => patchShared({ endStyle: 'span' })}
            >
              悬山
            </button>
            {isRoof ? (
              <>
                <button
                  type="button"
                  className={`${styles.modeItem} ${roof.ridge ? styles.modeItemActive : ''}`}
                  data-rooftoggle="ridge"
                  aria-pressed={roof.ridge}
                  title="正脊 + 垂脊 / 戗脊压顶"
                  onClick={() => patchRoof({ ridge: !roof.ridge })}
                >
                  有屋脊
                </button>
                <button
                  type="button"
                  className={`${styles.modeItem} ${roof.gableFill ? styles.modeItemActive : ''}`}
                  data-rooftoggle="gableFill"
                  aria-pressed={roof.gableFill}
                  title="山墙尖做三角形封堵"
                  onClick={() => patchRoof({ gableFill: !roof.gableFill })}
                >
                  封山墙
                </button>
              </>
            ) : (
              <button
                type="button"
                className={`${styles.modeItem} ${styles.span2} ${truss.beams ? styles.modeItemActive : ''}`}
                data-rooftoggle="beams"
                aria-pressed={truss.beams}
                title="抬梁式柱梁：大梁 + 金柱 + 三架梁 + 脊瓜柱；四坡 / 歇山 / 攒尖另加角梁"
                onClick={() => patchTruss({ beams: !truss.beams })}
              >
                柱梁 · 立柱
              </button>
            )}
          </div>
          {isRoof && (
            <>
              <div className={`${styles.snapLine} ${styles.snapLinePlain}`}>
                <span>瓦面</span>
                <b>{materialLabel}</b>
              </div>
              <div className={styles.roofMats}>
                {ROOF_MATERIAL_OPTIONS.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className={`${styles.roofMat} ${roof.materialId === item.id ? styles.roofMatActive : ''}`}
                    style={{ background: item.css }}
                    data-roofmat={item.id}
                    aria-pressed={roof.materialId === item.id}
                    title={item.label}
                    onClick={() => patchRoof({ materialId: item.id })}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </>
          )}
          <div className={styles.roofTip}>
            在<b>房间内</b>点一下 → 按房间自动生成；在空地拖两点 → 自定义范围。
            <br />
            选「硬山 / 悬山」只影响双坡与歇山。
          </div>
        </div>
      )}
    </div>
  );
}
