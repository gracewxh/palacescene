/**
 * Pascal 池塘 / 泳池检查器属性面板：
 * 展示 Pascal 原版全部主要可调参数，实时重建地形水面 / 瓷砖池衬。
 */
import styles from './Inspector.module.css';
import { useWaterStore } from '../pascalWater/waterStore';
import {
  POND_WATER_APPEARANCE,
  POOL_FINISH_LABELS,
  WATER_PRESET_LABELS,
  WATER_PRESET_SETTINGS,
} from '../pascalWater/index';
import type { PoolFinish, PoolShape, WaterPreset, WaterQuality } from '../pascalWater/types';
import { pushHistory, scheduleCommit } from '../history/historyStore';

const QUALITY_LABELS: Record<WaterQuality, string> = {
  pure: 'Pure',
  clear: 'Clear',
  deep: 'Deep',
  swampy: 'Swampy',
};

const SHAPE_LABELS: Record<PoolShape, string> = {
  rectangle: '矩形',
  'lap-rectangle': '长条泳道',
  circle: '圆形',
  kidney: '腰形',
  lagoon: '泻湖',
  roman: '罗马形',
  'l-shape': 'L 形',
};

function Range({
  label,
  value,
  min,
  max,
  step,
  onChange,
  onCommit,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (v: number) => void;
  onCommit: () => void;
}): JSX.Element {
  return (
    <div className={styles.row}>
      <label title={label}>{label}</label>
      <span className={styles.val}>{value.toFixed(step < 0.1 ? 2 : 1)}</span>
      <input
        type="range"
        className={styles.fullRange}
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        onPointerUp={onCommit}
        onKeyUp={onCommit}
      />
    </div>
  );
}

export default function WaterEditor(): JSX.Element | null {
  const selected = useWaterStore((s) => s.selected);
  const ponds = useWaterStore((s) => s.ponds);
  const pools = useWaterStore((s) => s.pools);
  const basins = useWaterStore((s) => s.basins);
  const surfaces = useWaterStore((s) => s.surfaces);
  const pondOptions = useWaterStore((s) => s.pondOptions);
  if (!selected) return null;

  if (selected.kind === 'pond') {
    const pond = ponds.find((p) => p.id === selected.id);
    if (!pond) return null;
    const basin = basins[pond.id];
    const surface = surfaces[pond.id];
    const store = useWaterStore.getState();
    const ap = POND_WATER_APPEARANCE[pond.quality];
    const commit = (label: string) => pushHistory(label);
    const addProp = (kind: 'water-lily' | 'koi') => {
      const seedX = pond.seed[0];
      const seedZ = pond.seed[1];
      const count = pond.props.length;
      const angle = count * 2.39996;
      const radius = 0.35 + (count % 5) * 0.28;
      store.updatePond(pond.id, {
        props: [...pond.props, {
          id: `${pond.id}-prop-${Date.now()}-${count}`,
          kind,
          position: [
            Number((seedX + Math.cos(angle) * radius).toFixed(2)),
            Number((seedZ + Math.sin(angle) * radius).toFixed(2)),
          ],
          yaw: angle,
          scale: 1,
        }],
      });
      commit(kind === 'koi' ? '放置锦鲤' : '放置睡莲');
    };
    return (
      <div data-editor="pascal-pond" data-water-id={pond.id}>
        <div className={styles.row}>
          <span className={styles.tag}>Pascal 池塘</span>
          <span className={styles.valText}>{pond.name ?? pond.id}</span>
        </div>
        <div className={styles.row}>
          <label>水质</label>
          <div className={styles.seg}>
            {(Object.keys(QUALITY_LABELS) as WaterQuality[]).map((q) => (
              <button
                key={q}
                type="button"
                className={pond.quality === q ? styles.segActive : undefined}
                onClick={() => {
                  store.updatePond(pond.id, { quality: q });
                  commit(`池塘水质 ${QUALITY_LABELS[q]}`);
                }}
              >
                {QUALITY_LABELS[q]}
              </button>
            ))}
          </div>
        </div>
        <div className={styles.row}>
          <label>岸线</label>
          <div className={styles.seg}>
            <button
              type="button"
              className={pond.shoreline === 'soft' ? styles.segActive : undefined}
              onClick={() => {
                store.updatePond(pond.id, { shoreline: 'soft' });
                commit('池塘柔岸');
              }}
            >
              柔岸
            </button>
            <button
              type="button"
              className={pond.shoreline === 'rocky' ? styles.segActive : undefined}
              onClick={() => {
                store.updatePond(pond.id, { shoreline: 'rocky' });
                commit('池塘石岸');
              }}
            >
              石岸
            </button>
          </div>
        </div>
        {basin && (
          <div className={styles.row}>
            <label>盆地</label>
            <span className={styles.valText}>
              底 {basin.bottomLevel.toFixed(2)}m · 溢 {basin.spillLevel.toFixed(2)}m
              {surface?.level !== null && surface && ` · 面积 ${surface.area.toFixed(1)}㎡`}
            </span>
          </div>
        )}
        <div className={styles.row}>
          <label>水位</label>
          <span className={styles.valText}>
            {pond.waterLevel === null ? '空池' : `${pond.waterLevel.toFixed(2)} m`}
          </span>
        </div>
        <div className={styles.actions}>
          <button type="button" onClick={() => { store.pondLevelAction(pond.id, 'lower'); commit('降低池塘水位'); }}>降低</button>
          <button type="button" onClick={() => { store.pondLevelAction(pond.id, 'raise'); commit('抬高池塘水位'); }}>抬高</button>
          <button type="button" onClick={() => { store.pondLevelAction(pond.id, 'fill'); commit('注满池塘'); }}>注满</button>
          <button type="button" onClick={() => { store.pondLevelAction(pond.id, 'empty'); commit('排空池塘'); }}>排空</button>
        </div>
        <div className={styles.row}>
          <label>岸边羽化</label>
          <input
            type="checkbox"
            className={styles.checkInput}
            aria-label="岸边羽化"
            checked={pondOptions.shoreFadeEnabled !== false}
            onChange={(e) => {
              store.setPondOptions({
                shoreFadeEnabled: e.target.checked,
                shoreWashEnabled: e.target.checked,
              });
              commit('切换池塘岸边羽化');
            }}
          />
        </div>
        <Range
          label="泡沫强度"
          value={pondOptions.foamStrength ?? ap.foamStrength}
          min={0}
          max={0.8}
          step={0.02}
          onChange={(v) => store.setPondOptions({ foamStrength: v })}
          onCommit={() => commit('调节池塘泡沫')}
        />
        <Range
          label="波纹强度"
          value={pondOptions.rippleStrengthScale ?? 10}
          min={0.2}
          max={20}
          step={0.1}
          onChange={(v) => store.setPondOptions({ rippleStrengthScale: v })}
          onCommit={() => commit('调节池塘波纹')}
        />
        <Range
          label="水色浓度"
          value={pondOptions.waterCover ?? 0.42}
          min={0.1}
          max={0.9}
          step={0.02}
          onChange={(v) => store.setPondOptions({ waterCover: v })}
          onCommit={() => commit('调节池塘水色浓度')}
        />
        <div className={styles.row}>水面装饰（{pond.props.length}）</div>
        <div className={styles.actions}>
          <button type="button" onClick={() => addProp('water-lily')}>＋ 睡莲</button>
          <button type="button" onClick={() => addProp('koi')}>＋ 锦鲤</button>
          <button type="button" onClick={() => { store.updatePond(pond.id, { props: [] }); commit('清空池塘装饰'); }}>清空</button>
        </div>
        <div className={styles.actions}>
          <button type="button" className={styles.danger} aria-label="删除池塘" onClick={() => {
            store.removeWater(pond.id);
            commit('删除 Pascal 池塘');
          }}>删除池塘</button>
        </div>
      </div>
    );
  }

  const pool = pools.find((p) => p.id === selected.id);
  if (!pool) return null;
  const store = useWaterStore.getState();
  const settings = { ...WATER_PRESET_SETTINGS[pool.waterPreset], ...(pool.waterOverrides ?? {}) };
  const commit = (label: string) => pushHistory(label);
  const patchPool = (patch: Partial<typeof pool>, label: string, immediate = false) => {
    store.updatePool(pool.id, patch);
    if (immediate) commit(label);
    else scheduleCommit(label, 200);
  };
  const patchWater = (key: string, val: number | string, label: string) => {
    patchPool({ waterOverrides: { ...(pool.waterOverrides ?? {}), [key]: val } }, label);
  };

  return (
    <div data-editor="pascal-pool" data-water-id={pool.id}>
      <div className={styles.row}>
        <span className={styles.tag}>Pascal 泳池</span>
        <span className={styles.valText}>{pool.name ?? pool.id}</span>
      </div>
      <div className={styles.row}>
        <label>水预设</label>
        <div className={styles.seg}>
          {(Object.keys(WATER_PRESET_LABELS) as WaterPreset[]).map((preset) => (
            <button
              key={preset}
              type="button"
              className={pool.waterPreset === preset ? styles.segActive : undefined}
              onClick={() => {
                patchPool({ waterPreset: preset, waterOverrides: undefined }, `泳池预设 ${WATER_PRESET_LABELS[preset]}`, true);
              }}
            >
              {WATER_PRESET_LABELS[preset]}
            </button>
          ))}
        </div>
      </div>
      <div className={styles.row}>
        <label>池衬瓷砖</label>
        <select
          aria-label="池衬瓷砖"
          value={pool.interiorFinish}
          onChange={(e) => patchPool({ interiorFinish: e.target.value as PoolFinish }, '更换池衬瓷砖', true)}
        >
          {(Object.keys(POOL_FINISH_LABELS) as PoolFinish[]).map((f) => (
            <option key={f} value={f}>{POOL_FINISH_LABELS[f]}</option>
          ))}
        </select>
      </div>
      <div className={styles.row}>
        <label>池形</label>
        <select
          aria-label="池形"
          value={pool.shape}
          onChange={(e) => patchPool({ shape: e.target.value as PoolShape }, '更换泳池形状', true)}
        >
          {(Object.keys(SHAPE_LABELS) as PoolShape[]).map((s) => (
            <option key={s} value={s}>{SHAPE_LABELS[s]}</option>
          ))}
        </select>
      </div>
      <div className={styles.row}>
        <label>水面模式</label>
        <div className={styles.seg}>
          {(['base', 'calm', 'storm'] as const).map((mode) => (
            <button
              key={mode}
              type="button"
              className={pool.waterMode === mode ? styles.segActive : undefined}
              onClick={() => patchPool({ waterMode: mode }, `水面模式 ${mode}`, true)}
            >
              {mode === 'base' ? '常规' : mode === 'calm' ? '平静' : '暴雨'}
            </button>
          ))}
        </div>
      </div>
      <Range label="半宽" value={pool.rx} min={1} max={15} step={0.1} onChange={(v) => patchPool({ rx: v }, '泳池宽度')} onCommit={() => commit('泳池宽度')} />
      <Range label="半长" value={pool.rz} min={1} max={15} step={0.1} onChange={(v) => patchPool({ rz: v }, '泳池长度')} onCommit={() => commit('泳池长度')} />
      <Range label="池深" value={pool.depth} min={0.6} max={3.5} step={0.1} onChange={(v) => patchPool({ depth: v }, '泳池深度')} onCommit={() => commit('泳池深度')} />
      <Range label="水面标高" value={pool.waterLevel} min={-0.6} max={0} step={0.02} onChange={(v) => patchPool({ waterLevel: v }, '泳池水位')} onCommit={() => commit('泳池水位')} />
      <Range label="折射强度" value={Number(settings.refractionStrength)} min={0} max={1} step={0.02} onChange={(v) => patchWater('refractionStrength', v, '泳池折射')} onCommit={() => commit('泳池折射')} />
      <Range label="反射强度" value={Number(settings.reflectionStrength)} min={0} max={2} step={0.05} onChange={(v) => patchWater('reflectionStrength', v, '泳池反射')} onCommit={() => commit('泳池反射')} />
      <Range label="法线强度" value={Number(settings.normalStrength)} min={0} max={2} step={0.05} onChange={(v) => patchWater('normalStrength', v, '泳池波浪')} onCommit={() => commit('泳池波浪')} />
      <Range label="焦散强度" value={Number(settings.causticsStrength)} min={0} max={4} step={0.1} onChange={(v) => patchWater('causticsStrength', v, '池底焦散')} onCommit={() => commit('池底焦散')} />
      <Range label="清澈度" value={Number(settings.clarity)} min={0.3} max={3} step={0.05} onChange={(v) => patchWater('clarity', v, '泳池清澈度')} onCommit={() => commit('泳池清澈度')} />
      <Range label="微风" value={Number(settings.breeze)} min={0} max={1} step={0.02} onChange={(v) => patchWater('breeze', v, '泳池微风')} onCommit={() => commit('泳池微风')} />
      <Range label="雨滴" value={Number(settings.rain)} min={0} max={1} step={0.02} onChange={(v) => patchWater('rain', v, '泳池雨滴')} onCommit={() => commit('泳池雨滴')} />
      <div className={styles.row}>
        <label>当前衬里</label>
        <span className={styles.valText}>{POOL_FINISH_LABELS[pool.interiorFinish]}</span>
      </div>
      <div className={styles.actions}>
        <button type="button" className={styles.danger} aria-label="删除泳池" onClick={() => {
          store.removeWater(pool.id);
          commit('删除 Pascal 泳池');
        }}>删除泳池</button>
      </div>
    </div>
  );
}
