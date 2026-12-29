/**
 * Pascal 天然湖 / 人工湖检查器属性面板：
 * 展示 Pascal 原版全部主要可调参数，实时重建地形水面 / 湖底卵石与天然湖水草。
 */
import styles from './Inspector.module.css';
import { useWaterStore } from '../pascalWater/waterStore';
import {
  POND_BED_STYLE_LABELS,
  POND_WATER_APPEARANCE,
  POOL_FINISH_LABELS,
  WATER_PRESET_LABELS,
  WATER_PRESET_SETTINGS,
  defaultRiverSeed,
  poolBankWidth,
  randomRiverSeed,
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
  const rivers = useWaterStore((s) => s.rivers);
  const basins = useWaterStore((s) => s.basins);
  const surfaces = useWaterStore((s) => s.surfaces);
  const pondOptions = useWaterStore((s) => s.pondOptions);
  if (!selected) return null;

  if (selected.kind === 'river') {
    const river = rivers.find((r) => r.id === selected.id);
    if (!river) return null;
    const store = useWaterStore.getState();
    const commit = (label: string) => pushHistory(label);
    const patch = (value: Partial<typeof river>, label: string, immediate = false) => {
      store.updateRiver(river.id, value);
      if (immediate) commit(label);
      else scheduleCommit(label, 200);
    };
    return (
      <div data-editor="pascal-river" data-water-id={river.id}>
        <div className={styles.row}>
          <span className={styles.tag}>Pascal 河流</span>
          <span className={styles.valText}>{river.name ?? river.id}</span>
        </div>
        <div className={styles.row}>
          <label>水质</label>
          <div className={styles.seg}>
            {(Object.keys(QUALITY_LABELS) as WaterQuality[]).map((q) => (
              <button
                key={q}
                type="button"
                className={river.quality === q ? styles.segActive : undefined}
                onClick={() => patch({ quality: q }, `河流水质 ${QUALITY_LABELS[q]}`, true)}
              >
                {QUALITY_LABELS[q]}
              </button>
            ))}
          </div>
        </div>
        <label className={styles.checkLabel}>
          <input
            type="checkbox"
            className={styles.checkInput}
            data-testid="river-use-existing-bed"
            checked={Boolean(river.useExistingBed)}
            onChange={(e) => patch({ useExistingBed: e.target.checked }, '切换河流河床来源', true)}
          />
          <span>使用事先挖好的河床（不自动雕刻地形，只放流动水）</span>
        </label>
        {river.useExistingBed && (
          <Range label="水位抬高" value={river.waterLevelOffset ?? 0.35} min={-0.3} max={2.5} step={0.05} onChange={(v) => patch({ waterLevelOffset: v }, '河流水位抬高')} onCommit={() => commit('河流水位抬高')} />
        )}
        <Range label="河宽" value={river.width} min={1.5} max={20} step={0.1} onChange={(v) => patch({ width: v }, '河流宽度')} onCommit={() => commit('河流宽度')} />
        {!river.useExistingBed && (
          <>
            <Range label="河深" value={river.depth} min={0.4} max={6} step={0.1} onChange={(v) => patch({ depth: v }, '河流深度')} onCommit={() => commit('河流深度')} />
            <Range label="总落差" value={river.drop} min={0} max={12} step={0.1} onChange={(v) => patch({ drop: v }, '河流落差')} onCommit={() => commit('河流落差')} />
            <Range label="跌水级数" value={river.steps} min={1} max={5} step={1} onChange={(v) => patch({ steps: Math.round(v) }, '跌水级数')} onCommit={() => commit('跌水级数')} />
          </>
        )}
        <Range label="击石密度" value={river.rockDensity} min={0} max={1} step={0.05} onChange={(v) => patch({ rockDensity: v }, '击石密度')} onCommit={() => commit('击石密度')} />
        <Range label="水花强度" value={river.splashStrength} min={0} max={1.5} step={0.05} onChange={(v) => patch({ splashStrength: v }, '击石水花')} onCommit={() => commit('击石水花')} />
        <Range label="水色浓度" value={river.waterCover ?? 0.42} min={0.1} max={0.9} step={0.02} onChange={(v) => patch({ waterCover: v }, '河水水色浓度')} onCommit={() => commit('河水水色浓度')} />
        {!river.useExistingBed && (
          <>
            <Range label="河岸曲率" value={river.curvature ?? 0.55} min={0} max={1} step={0.05} onChange={(v) => patch({ curvature: v }, '河岸曲率')} onCommit={() => commit('河岸曲率')} />
            <Range label="河宽起伏" value={river.widthVariation ?? 0.4} min={0} max={1} step={0.05} onChange={(v) => patch({ widthVariation: v }, '河宽起伏')} onCommit={() => commit('河宽起伏')} />
          </>
        )}
        <Range label="水流速度" value={river.flowSpeed ?? 1} min={0.2} max={2.5} step={0.05} onChange={(v) => patch({ flowSpeed: v }, '水流速度')} onCommit={() => commit('水流速度')} />
        <Range label="岸边渐隐" value={river.bankFadeWidth ?? 0.62} min={0} max={1.4} step={0.05} onChange={(v) => patch({ bankFadeWidth: v }, '岸边渐隐宽度')} onCommit={() => commit('岸边渐隐宽度')} />
        <Range label="湿岸带" value={river.wetBankWidth ?? 1.35} min={0.2} max={2.8} step={0.05} onChange={(v) => patch({ wetBankWidth: v }, '湿岸带宽度')} onCommit={() => commit('湿岸带宽度')} />
        <div className={styles.row}>
          <label>随机种子</label>
          <span className={styles.valText} data-testid="river-random-seed">{river.randomSeed ?? defaultRiverSeed(river.centerline)}</span>
          <button
            type="button"
            aria-label="重新生成河岸随机数"
            onClick={() => patch({ randomSeed: randomRiverSeed() }, '重新随机河岸与河宽', true)}
          >换一个</button>
        </div>
        <div className={styles.row}>
          <label>跌水</label>
          <span className={styles.valText}>
            {river.useExistingBed
              ? '由已挖河床坡降自动判定'
              : river.steps > 1 && river.drop > 0.05
                ? `${river.steps - 1} 处 · 单级落差 ${(river.drop / (river.steps - 1)).toFixed(2)}m`
                : '平缓河道'}
          </span>
        </div>
        <div className={styles.actions}>
          <button type="button" className={styles.danger} aria-label="删除河流" onClick={() => {
            store.removeWater(river.id);
            commit('删除 Pascal 河流');
          }}>删除河流</button>
        </div>
      </div>
    );
  }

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
          <span className={styles.tag}>Pascal 天然湖</span>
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
                  commit(`天然湖水质 ${QUALITY_LABELS[q]}`);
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
                commit('天然湖柔岸');
              }}
            >
              柔岸
            </button>
            <button
              type="button"
              className={pond.shoreline === 'rocky' ? styles.segActive : undefined}
              onClick={() => {
                store.updatePond(pond.id, { shoreline: 'rocky' });
                commit('天然湖石岸');
              }}
            >
              石岸
            </button>
          </div>
        </div>
        <div className={styles.row}>
          <label>水底贴图</label>
          <div className={styles.seg}>
            {(Object.keys(POND_BED_STYLE_LABELS) as Array<keyof typeof POND_BED_STYLE_LABELS>).map((style) => (
              <button
                key={style}
                type="button"
                className={(pondOptions.bedStyle ?? 'weed') === style ? styles.segActive : undefined}
                onClick={() => {
                  store.setPondOptions({ bedStyle: style });
                  commit(`天然湖水底贴图 ${POND_BED_STYLE_LABELS[style]}`);
                }}
              >
                {POND_BED_STYLE_LABELS[style]}
              </button>
            ))}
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
            {pond.waterLevel === null ? '空湖' : `${pond.waterLevel.toFixed(2)} m`}
          </span>
        </div>
        <div className={styles.actions}>
          <button type="button" onClick={() => { store.pondLevelAction(pond.id, 'lower'); commit('降低天然湖水位'); }}>降低</button>
          <button type="button" onClick={() => { store.pondLevelAction(pond.id, 'raise'); commit('抬高天然湖水位'); }}>抬高</button>
          <button type="button" onClick={() => { store.pondLevelAction(pond.id, 'fill'); commit('注满天然湖'); }}>注满</button>
          <button type="button" onClick={() => { store.pondLevelAction(pond.id, 'empty'); commit('排空天然湖'); }}>排空</button>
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
              commit('切换天然湖岸边羽化');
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
          onCommit={() => commit('调节天然湖泡沫')}
        />
        <Range
          label="波纹强度"
          value={pondOptions.rippleStrengthScale ?? 10}
          min={0.2}
          max={20}
          step={0.1}
          onChange={(v) => store.setPondOptions({ rippleStrengthScale: v })}
          onCommit={() => commit('调节天然湖波纹')}
        />
        <Range
          label="水色浓度"
          value={pondOptions.waterCover ?? 0.42}
          min={0.1}
          max={0.9}
          step={0.02}
          onChange={(v) => store.setPondOptions({ waterCover: v })}
          onCommit={() => commit('调节天然湖水色浓度')}
        />
        <Range
          label="水下窗外透明度"
          value={pondOptions.underwaterTransparency ?? 0.56}
          min={0}
          max={0.9}
          step={0.02}
          onChange={(v) => store.setPondOptions({ underwaterTransparency: v })}
          onCommit={() => commit('调节水下窗外透明度')}
        />
        <div className={styles.row}>水面装饰（{pond.props.length}）</div>
        <div className={styles.actions}>
          <button type="button" onClick={() => addProp('water-lily')}>＋ 睡莲</button>
          <button type="button" onClick={() => addProp('koi')}>＋ 锦鲤</button>
          <button type="button" onClick={() => { store.updatePond(pond.id, { props: [] }); commit('清空天然湖装饰'); }}>清空</button>
        </div>
        <div className={styles.actions}>
          <button type="button" className={styles.danger} aria-label="删除天然湖" onClick={() => {
            store.removeWater(pond.id);
            commit('删除 Pascal 天然湖');
          }}>删除天然湖</button>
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
        <span className={styles.tag}>Pascal 人工湖</span>
        <span className={styles.valText}>{pool.name ?? pool.id}</span>
      </div>
      <div className={styles.row}>
        <label>湖岸材质</label>
        <span className={styles.valText}>岸边青草 · 湖底鹅卵石</span>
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
                patchPool({ waterPreset: preset, waterOverrides: undefined }, `人工湖预设 ${WATER_PRESET_LABELS[preset]}`, true);
              }}
            >
              {WATER_PRESET_LABELS[preset]}
            </button>
          ))}
        </div>
      </div>
      <div className={styles.row}>
        <label>湖底卵石</label>
        <select
          aria-label="湖底卵石"
          value={pool.interiorFinish}
          onChange={(e) => patchPool({ interiorFinish: e.target.value as PoolFinish }, '更换湖底卵石配色', true)}
        >
          {(Object.keys(POOL_FINISH_LABELS) as PoolFinish[]).map((f) => (
            <option key={f} value={f}>{POOL_FINISH_LABELS[f]}</option>
          ))}
        </select>
      </div>
      <div className={styles.row}>
        <label>湖形</label>
        <select
          aria-label="湖形"
          value={pool.shape}
          onChange={(e) => patchPool({ shape: e.target.value as PoolShape }, '更换人工湖形状', true)}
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
      <Range label="半宽" value={pool.rx} min={1} max={15} step={0.1} onChange={(v) => patchPool({ rx: v }, '人工湖宽度')} onCommit={() => commit('人工湖宽度')} />
      <Range label="半长" value={pool.rz} min={1} max={15} step={0.1} onChange={(v) => patchPool({ rz: v }, '人工湖长度')} onCommit={() => commit('人工湖长度')} />
      <Range label="湖深" value={pool.depth} min={0.6} max={3.5} step={0.1} onChange={(v) => patchPool({ depth: v }, '人工湖深度')} onCommit={() => commit('人工湖深度')} />
      <Range label="岸坡宽度" value={pool.bankWidth ?? poolBankWidth(pool)} min={0.8} max={6} step={0.1} onChange={(v) => patchPool({ bankWidth: v }, '岸坡宽度')} onCommit={() => commit('岸坡宽度')} />
      <Range label="水面标高" value={pool.waterLevel} min={-0.6} max={0} step={0.02} onChange={(v) => patchPool({ waterLevel: v }, '人工湖水位')} onCommit={() => commit('人工湖水位')} />
      <Range label="折射强度" value={Number(settings.refractionStrength)} min={0} max={1} step={0.02} onChange={(v) => patchWater('refractionStrength', v, '人工湖折射')} onCommit={() => commit('人工湖折射')} />
      <Range label="反射强度" value={Number(settings.reflectionStrength)} min={0} max={2} step={0.05} onChange={(v) => patchWater('reflectionStrength', v, '人工湖反射')} onCommit={() => commit('人工湖反射')} />
      <Range label="法线强度" value={Number(settings.normalStrength)} min={0} max={2} step={0.05} onChange={(v) => patchWater('normalStrength', v, '人工湖波浪')} onCommit={() => commit('人工湖波浪')} />
      <Range label="焦散强度" value={Number(settings.causticsStrength)} min={0} max={4} step={0.1} onChange={(v) => patchWater('causticsStrength', v, '湖底焦散')} onCommit={() => commit('湖底焦散')} />
      <Range label="清澈度" value={Number(settings.clarity)} min={0.3} max={3} step={0.05} onChange={(v) => patchWater('clarity', v, '人工湖清澈度')} onCommit={() => commit('人工湖清澈度')} />
      <Range label="水下窗外透明度" value={Number(pool.waterOverrides?.['underwaterTransparency'] ?? 0.56)} min={0} max={0.9} step={0.02} onChange={(v) => patchWater('underwaterTransparency', v, '水下窗外透明度')} onCommit={() => commit('水下窗外透明度')} />
      <Range label="微风" value={Number(settings.breeze)} min={0} max={1} step={0.02} onChange={(v) => patchWater('breeze', v, '人工湖微风')} onCommit={() => commit('人工湖微风')} />
      <Range label="雨滴" value={Number(settings.rain)} min={0} max={1} step={0.02} onChange={(v) => patchWater('rain', v, '人工湖雨滴')} onCommit={() => commit('人工湖雨滴')} />
      <div className={styles.row}>
        <label>当前卵石</label>
        <span className={styles.valText}>{POOL_FINISH_LABELS[pool.interiorFinish]}</span>
      </div>
      <div className={styles.actions}>
        <button type="button" className={styles.danger} aria-label="删除人工湖" onClick={() => {
          store.removeWater(pool.id);
          commit('删除 Pascal 人工湖');
        }}>删除人工湖</button>
      </div>
    </div>
  );
}
