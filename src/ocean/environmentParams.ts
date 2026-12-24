/**
 * 统一环境参数注册表：海岸环境层（天空 / 体积云 / 太阳 / 后期 / 海面）与雨雪叠加层
 * 共用同一份参数定义、面板、读写入口与持久化。
 *
 * 以 WaterThreeJS-main 的 52 项非预设参数（+ 预设下拉 = 53 项）为底座，
 * 并入 BasicProceduralBuilding-main 的降雪 / 积雪 / 降雨 / 湿滑 49 项与 2 个主开关，
 * 共 103 项可调参数 + 1 个预设下拉 = 104 项。
 *
 * 天气独立的电影后处理（8 项）与三时段光照预设不再单独设定：
 * 曝光 / 泛光 / 饱和度 / 对比度 / 颗粒 / 色差 / 暗角全部继承海岸 Post.js 与太阳参数。
 */
import {
  OCEAN_PARAMS,
  OCEAN_PARAM_GROUPS,
  readOceanParam,
  writeOceanParam,
  type OceanParamAccessors,
  type OceanParamGroupId,
  type OceanParamKind,
  type OceanParamSpec,
  type OceanParamValue,
  type OceanParamValues,
} from './oceanParams';
import {
  DEFAULT_WEATHER_STATE,
  WEATHER_PARAM_GROUPS,
  type WeatherParamKey,
  type WeatherState,
} from '../weather/params';

export type EnvGroupId = OceanParamGroupId | 'snowfall' | 'accumulation' | 'rainfall' | 'wetness';
export type EnvParamOrigin = 'ocean' | 'weather';

export interface EnvParamGroup {
  id: EnvGroupId;
  label: string;
  /** 仅完整海岸（含海面层）启用时生效 */
  seaOnly?: boolean;
}

export interface EnvParamSpec {
  id: string;
  group: EnvGroupId;
  label: string;
  kind: OceanParamKind;
  origin: EnvParamOrigin;
  /** ocean 侧为 uniform 名 / 特殊适配键；weather 侧为 WeatherState 字段名 */
  target: string;
  min?: number;
  max?: number;
  step?: number;
  defaultValue: OceanParamValue;
  /** 仅完整海岸（含海面层）启用时生效 */
  seaOnly?: boolean;
}

/** 仅依赖海面层的 6 个 GUI 分组（无海岸时保留数值但不生效） */
const SEA_ONLY_GROUPS: ReadonlySet<OceanParamGroupId> = new Set([
  'waves',
  'surface',
  'color',
  'foam',
  'objects',
  'underwater',
]);

export const ENV_PARAM_GROUPS: readonly EnvParamGroup[] = [
  ...OCEAN_PARAM_GROUPS.map((g) => ({
    id: g.id,
    label: g.label,
    seaOnly: SEA_ONLY_GROUPS.has(g.id),
  })),
  { id: 'snowfall', label: '降雪 Snowfall' },
  { id: 'accumulation', label: '积雪 Accumulation' },
  { id: 'rainfall', label: '降雨 Rainfall' },
  { id: 'wetness', label: '湿滑 Wetness' },
];

const OCEAN_ENV_SPECS: readonly EnvParamSpec[] = OCEAN_PARAMS.map((spec: OceanParamSpec) => ({
  id: spec.id,
  group: spec.group,
  label: spec.label,
  kind: spec.kind,
  origin: 'ocean',
  target: spec.target,
  min: spec.min,
  max: spec.max,
  step: spec.step,
  defaultValue: spec.defaultValue,
  seaOnly: SEA_ONLY_GROUPS.has(spec.group),
}));

const WEATHER_TOGGLES: Record<string, EnvParamSpec> = {
  snowfall: {
    id: 'snowEnabled',
    group: 'snowfall',
    label: '启用降雪',
    kind: 'boolean',
    origin: 'weather',
    target: 'snowEnabled',
    defaultValue: false,
  },
  rainfall: {
    id: 'rainEnabled',
    group: 'rainfall',
    label: '启用降雨',
    kind: 'boolean',
    origin: 'weather',
    target: 'rainEnabled',
    defaultValue: false,
  },
};

const WEATHER_ENV_SPECS: readonly EnvParamSpec[] = WEATHER_PARAM_GROUPS.flatMap((group) => {
  const toggle = WEATHER_TOGGLES[group.id];
  const items: EnvParamSpec[] = toggle ? [toggle] : [];
  if (group.id === 'cinematic') return items; // 后处理继承海岸 Post.js
  for (const spec of group.params) {
    items.push({
      id: spec.key,
      group: group.id as EnvGroupId,
      label: spec.label,
      kind: spec.kind ?? 'number',
      origin: 'weather',
      target: spec.key,
      min: spec.min,
      max: spec.max,
      step: spec.step,
      defaultValue: DEFAULT_WEATHER_STATE[spec.key],
    });
  }
  return items;
});

/** 103 项可调参数（52 海洋 + 51 雨雪叠加） */
export const ENV_PARAMS: readonly EnvParamSpec[] = [...OCEAN_ENV_SPECS, ...WEATHER_ENV_SPECS];
export const ENV_PARAM_BY_ID: ReadonlyMap<string, EnvParamSpec> = new Map(
  ENV_PARAMS.map((spec) => [spec.id, spec]),
);
/** 加上电影预设下拉共 104 项 */
export const ENV_PARAM_COUNT = ENV_PARAMS.length + 1;
export const DEFAULT_ENV_PARAMS: OceanParamValues = {
  ...Object.fromEntries(ENV_PARAMS.map((spec) => [spec.id, spec.defaultValue])),
  /** 右侧环境面板的「海洋」模式开关（与 snowEnabled / rainEnabled 三项可组合） */
  oceanEnabled: false,
};

export interface EnvParamAccessors extends OceanParamAccessors {
  getWeatherState(): WeatherState;
  setWeatherParam(key: WeatherParamKey, value: WeatherState[WeatherParamKey]): void;
}

function asOceanSpec(spec: EnvParamSpec): OceanParamSpec {
  if (spec.origin !== 'ocean') throw new Error(`参数 ${spec.id} 不是海洋参数`);
  return OCEAN_PARAMS.find((s) => s.id === spec.id) as OceanParamSpec;
}

/** 读取统一参数表中的任意一项 */
export function readEnvParam(spec: EnvParamSpec, a: EnvParamAccessors): OceanParamValue {
  if (spec.origin === 'ocean') return readOceanParam(asOceanSpec(spec), a);
  return a.getWeatherState()[spec.target as WeatherParamKey];
}

/** 写入统一参数表中的任意一项（数值按范围夹紧，雪雨主开关互斥） */
export function writeEnvParam(
  spec: EnvParamSpec,
  rawValue: OceanParamValue,
  a: EnvParamAccessors,
): void {
  if (spec.origin === 'ocean') {
    writeOceanParam(asOceanSpec(spec), rawValue, a);
    return;
  }
  const key = spec.target as WeatherParamKey;
  let value: OceanParamValue = rawValue;
  if (spec.kind === 'boolean') {
    value = Boolean(rawValue);
  } else if (spec.kind === 'number') {
    const n = Number(rawValue);
    if (!Number.isFinite(n)) return;
    const lo = spec.min ?? -Infinity;
    const hi = spec.max ?? Infinity;
    value = Math.min(hi, Math.max(lo, n));
  }
  if (key === 'snowEnabled' && value === true) {
    a.setWeatherParam('snowEnabled', true);
    a.setWeatherParam('rainEnabled', false);
    return;
  }
  if (key === 'rainEnabled' && value === true) {
    a.setWeatherParam('rainEnabled', true);
    a.setWeatherParam('snowEnabled', false);
    return;
  }
  a.setWeatherParam(key, value as never);
  // 仅在未显式互斥时保证雪雨不同时开启
  const next = a.getWeatherState();
  if (next.snowEnabled && next.rainEnabled) {
    a.setWeatherParam(key === 'snowEnabled' ? 'rainEnabled' : 'snowEnabled', false);
  }
}

export function getAllEnvParams(a: EnvParamAccessors): OceanParamValues {
  const out: OceanParamValues = {};
  for (const spec of ENV_PARAMS) out[spec.id] = readEnvParam(spec, a);
  return out;
}

export function applyEnvParams(values: OceanParamValues, a: EnvParamAccessors): void {
  for (const spec of ENV_PARAMS) {
    const value = values[spec.id];
    if (value !== undefined) writeEnvParam(spec, value, a);
  }
}
