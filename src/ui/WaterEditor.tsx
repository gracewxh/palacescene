/**
 * Pascal 天然湖 / 人工湖检查器属性面板：
 * 展示 Pascal 原版全部主要可调参数，实时重建地形水面 / 湖底卵石与天然湖水草。
 */
import { useEffect } from 'react';
import styles from './Inspector.module.css';
import { useWaterStore } from '../pascalWater/waterStore';
import {
  POND_BED_STYLE_LABELS,
  POND_WATER_APPEARANCE,
  POOL_FINISH_LABELS,
  WATER_PRESET_LABELS,
  WATER_PRESET_SETTINGS,
  poolBankWidth,
} from '../pascalWater/index';
import type { PoolFinish, PoolShape, WaterPreset, WaterQuality } from '../pascalWater/types';
import { pushHistory, scheduleCommit } from '../history/historyStore';
import { useRiverSculptStore } from '../river/sculptSession';
import { useEditorStore } from '../store/useEditorStore';
import { OCEAN_PARAM_GROUPS } from '../ocean/oceanParams';
import {
  LAKE_OCEAN_PARAM_SPECS,
  LAKE_OCEAN_PRESET_NAMES,
  lakeOceanPresetOverrides,
  resolveLakeOceanParams,
} from '../pascalWater/oceanLakeParams';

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

function ColorPick({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
}): JSX.Element {
  return (
    <div className={styles.colorRow}>
      <label title={label}>{label}</label>
      <input
        type="color"
        aria-label={label}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      <span className={styles.val}>{value}</span>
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
  const sculpt = useRiverSculptStore();

  // 续雕湖盆时暂时隐藏旧湿地与水面，避免遮挡地形；完成或取消后恢复
  useEffect(() => {
    const { active, kind, targetPoolId } = sculpt;
    if (!active || kind !== 'pool' || !targetPoolId) return;
    const objects = useWaterStore.getState().objects;
    const prev = objects[targetPoolId];
    if (prev) prev.visible = false;
    return () => {
      const current = useWaterStore.getState().objects[targetPoolId];
      if (current) current.visible = true;
    };
  }, [sculpt.active, sculpt.kind, sculpt.targetPoolId]);

  if (sculpt.active) {
    const isPool = sculpt.kind === 'pool';
    const targetId = isPool ? sculpt.targetPoolId : sculpt.targetRiverId;
    const doneLabel = isPool ? '完成湖泊' : '完成河流';
    return (
      <div data-editor={isPool ? 'pool-sculpt' : 'river-sculpt'}>
        <div className={styles.row}>
          <span className={styles.tag}>
            {isPool
              ? (targetId ? '湿地湖泊 · 继续雕刻湖盆' : '湿地湖泊 · 湖泊雕刻')
              : (targetId ? '冰川河谷 · 继续雕刻河床' : '冰川河谷 · 河流雕刻')}
          </span>
        </div>
        <div className={styles.row}>
          <span className={styles.valText}>
            {isPool
              ? (targetId
                  ? '已继承上一次雕刻的湖盆、湿地掩码与水位；继续下压或抬升修改湖岸，点「完成湖泊」更新原有湖泊'
                  : '已自动切到地形下压笔刷；按住左键雕出湖盆，点「完成湖泊」后在雕刻范围内铺湿地芦苇与湖水')
              : (targetId
                  ? '已继承上一次雕刻的河床、掩码与水位；继续下压或抬升修改河道，点「完成河流」更新原有河流'
                  : '已自动切到地形下压笔刷；按住左键雕出河道，点「完成河流」后在雕刻范围内铺卵石与河水')}
          </span>
        </div>
        <div className={styles.row}>
          <label>自动水位</label>
          <span className={styles.valText} data-testid={isPool ? 'pool-auto-level' : 'river-auto-level'}>
            {sculpt.autoWaterLevel === null ? '待雕刻' : `${sculpt.autoWaterLevel.toFixed(2)} m`}
          </span>
        </div>
        <Range
          label="水位微调"
          value={sculpt.waterLevelOffset}
          min={-3}
          max={3}
          step={0.1}
          onChange={(v) => sculpt.setWaterLevelOffset(v)}
          onCommit={() => undefined}
        />
        <div className={styles.actions}>
          <button
            type="button"
            aria-label={doneLabel}
            onClick={() => {
              const id = sculpt.finish();
              if (id) {
                pushHistory(isPool ? '完成雕刻湖泊' : '完成雕刻河流');
                useEditorStore.getState().setTool('select');
              }
            }}
          >{doneLabel}</button>
          <button type="button" aria-label={isPool ? '取消湖泊雕刻' : '取消河流雕刻'} onClick={() => sculpt.cancel()}>取消</button>
        </div>
      </div>
    );
  }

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
    if (river.origin === 'sculpt') {
      const auto = river.autoWaterLevel ?? 0;
      return (
        <div data-editor="pascal-river" data-water-id={river.id}>
          <div className={styles.row}>
            <span className={styles.tag}>冰川河谷 · 雕刻河流</span>
            <span className={styles.valText}>{river.name ?? river.id}</span>
          </div>
          <div className={styles.row}>
            <span className={styles.valText}>
              卵石与河水来自你雕刻的真实地形，不含程序生成高度场；光照与昼夜跟随原场景环境
            </span>
          </div>
          <div className={styles.row}>
            <label>自动水位</label>
            <span className={styles.valText} data-testid="river-auto-level">{auto.toFixed(2)} m</span>
          </div>
          <Range
            label="水位微调"
            value={river.waterLevelOffset ?? 0}
            min={-3}
            max={3}
            step={0.1}
            onChange={(v) => patch({ waterLevelOffset: v }, '河流水位微调')}
            onCommit={() => commit('河流水位微调')}
          />
          <Range
            label="水流速度"
            value={river.flowSpeed ?? 1}
            min={0.2}
            max={2.5}
            step={0.05}
            onChange={(v) => patch({ flowSpeed: v }, '水流速度')}
            onCommit={() => commit('水流速度')}
          />
          <Range
            label="水流方向(°)"
            value={river.flowDirection ?? 0}
            min={0}
            max={360}
            step={5}
            onChange={(v) => patch({ flowDirection: v }, '水流方向')}
            onCommit={() => commit('水流方向')}
          />
          <div className={styles.actions}>
            <button type="button" aria-label="继续雕刻河床" onClick={() => {
              const ed = useEditorStore.getState();
              ed.setToolOptions({ terrainMode: 'lower', terrainRadius: 6, terrainStrength: 0.35 });
              ed.setTool('terrain');
              useRiverSculptStore.getState().start(river.id);
            }}>继续雕刻河床</button>
            <button type="button" className={styles.danger} aria-label="删除河流" onClick={() => {
              store.removeWater(river.id);
              commit('删除冰川河谷河流');
            }}>删除河流</button>
          </div>
        </div>
      );
    }
    return (
      <div data-editor="pascal-river" data-water-id={river.id}>
        <div className={styles.row}>
          <span className={styles.tag}>冰川河谷 · 原版河流</span>
          <span className={styles.valText}>{river.name ?? river.id}</span>
        </div>
        <div className={styles.row}>
          <span className={styles.valText}>仅生成河流，不含山体；在 Nature → 河流 拖动画线指定位置；光照与昼夜跟随原场景环境</span>
        </div>
        <Range label="河宽" value={river.width} min={4} max={40} step={0.2} onChange={(v) => patch({ width: v }, '河流宽度')} onCommit={() => commit('河流宽度')} />
        <Range label="河深" value={river.depth} min={0.5} max={4} step={0.1} onChange={(v) => patch({ depth: v }, '河流深度')} onCommit={() => commit('河流深度')} />
        <Range label="砾石坝幅度" value={river.bedAmplitude} min={0} max={2} step={0.05} onChange={(v) => patch({ bedAmplitude: v }, '砾石坝幅度')} onCommit={() => commit('砾石坝幅度')} />
        <Range label="水流速度" value={river.flowSpeed ?? 1} min={0.2} max={2.5} step={0.05} onChange={(v) => patch({ flowSpeed: v }, '水流速度')} onCommit={() => commit('水流速度')} />
        <Range label="水流方向(°)" value={river.flowDirection ?? 0} min={0} max={360} step={5} onChange={(v) => patch({ flowDirection: v }, '水流方向')} onCommit={() => commit('水流方向')} />
        <div className={styles.row}>
          <label>随机种子</label>
          <span className={styles.valText} data-testid="river-random-seed">{river.randomSeed ?? 17}</span>
          <button
            type="button"
            aria-label="重新生成河岸随机数"
            onClick={() => patch({ randomSeed: Math.floor(Math.random() * 999999) }, '重新随机砾石坝与河岸', true)}
          >换一个</button>
        </div>
        <div className={styles.actions}>
          <button type="button" className={styles.danger} aria-label="删除河流" onClick={() => {
            store.removeWater(river.id);
            commit('删除冰川河谷河流');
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
  if (pool.origin === 'sculpt') {
    const auto = pool.autoWaterLevel ?? 0;
    const ocean = resolveLakeOceanParams(pool.waterOverrides);
    const activePreset = LAKE_OCEAN_PRESET_NAMES.find((name) => {
      const preset = lakeOceanPresetOverrides(name);
      return Object.entries(preset).every(([k, v]) => ocean[k] === v);
    });
    const lakeGroups = OCEAN_PARAM_GROUPS
      .filter((g) => LAKE_OCEAN_PARAM_SPECS.some((s) => s.group === g.id))
      .sort((a, b) => (a.id === 'color' ? -1 : b.id === 'color' ? 1 : 0));
    const patchOcean = (key: string, val: number | string, label: string) =>
      patchWater(key, val, `湖泊${label}`);

    return (
      <div data-editor="pascal-pool" data-water-id={pool.id}>
        <div className={styles.row}>
          <span className={styles.tag}>湿地湖泊 · 雕刻人工湖</span>
          <span className={styles.valText}>{pool.name ?? pool.id}</span>
        </div>
        <div className={styles.row}>
          <span className={styles.valText}>
            湖盆、泥滩湿地与芦苇均来自你雕刻的真实地形；湖水颜色与光学参数参照海洋面板
          </span>
        </div>
        <div className={styles.row}>
          <label>自动水位</label>
          <span className={styles.valText} data-testid="pool-auto-level">{auto.toFixed(2)} m</span>
        </div>
        <Range
          label="水位微调"
          value={pool.waterLevelOffset ?? 0}
          min={-3}
          max={3}
          step={0.1}
          onChange={(v) => patchPool({ waterLevelOffset: v }, '人工湖水位微调')}
          onCommit={() => commit('人工湖水位微调')}
        />
        <div className={styles.groupTitle}>海洋配色预设</div>
        <div className={styles.oceanPresetRow} data-lake-ocean-presets>
          {LAKE_OCEAN_PRESET_NAMES.map((name) => (
            <button
              key={name}
              type="button"
              className={activePreset === name ? styles.segActive : undefined}
              onClick={() => patchPool({
                waterOverrides: { ...(pool.waterOverrides ?? {}), ...lakeOceanPresetOverrides(name) },
              }, `湖泊海洋配色 ${name}`, true)}
            >{name}</button>
          ))}
        </div>
        {lakeGroups.map((group) => (
          <div key={group.id} data-lake-ocean-group={group.id}>
            <div className={styles.groupTitle}>{group.label}</div>
            {LAKE_OCEAN_PARAM_SPECS.filter((s) => s.group === group.id).map((spec) => (
              spec.kind === 'color'
                ? <ColorPick
                    key={spec.id}
                    label={spec.label}
                    value={String(ocean[spec.id])}
                    onChange={(v) => patchOcean(spec.id, v, spec.label)}
                  />
                : <Range
                    key={spec.id}
                    label={spec.label}
                    value={Number(ocean[spec.id])}
                    min={spec.min ?? 0}
                    max={spec.max ?? 1}
                    step={spec.step ?? 0.01}
                    onChange={(v) => patchOcean(spec.id, v, spec.label)}
                    onCommit={() => commit(`湖泊${spec.label}`)}
                  />
            ))}
          </div>
        ))}
        <Range
          label="水下窗外透明度"
          value={Number(pool.waterOverrides?.['underwaterTransparency'] ?? 0.56)}
          min={0}
          max={0.9}
          step={0.02}
          onChange={(v) => patchWater('underwaterTransparency', v, '水下窗外透明度')}
          onCommit={() => commit('水下窗外透明度')}
        />
        <div className={styles.actions}>
          <button type="button" aria-label="继续雕刻湖盆" onClick={() => {
            const ed = useEditorStore.getState();
            ed.setToolOptions({ terrainMode: 'lower', terrainRadius: 8, terrainStrength: 0.35 });
            ed.setTool('terrain');
            useRiverSculptStore.getState().start(pool.id, 'pool');
          }}>继续雕刻湖盆</button>
          <button type="button" className={styles.danger} aria-label="删除人工湖" onClick={() => {
            store.removeWater(pool.id);
            commit('删除湿地湖泊');
          }}>删除人工湖</button>
        </div>
      </div>
    );
  }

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
