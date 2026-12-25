/**
 * WaterThreeJS-main/src/main.js 全量 GUI 参数表（53 项）与通用读写适配。
 *
 * 上游把参数散落在 lil-gui 的 10 个文件夹里，直接绑定各模块的 uniform / 属性。
 * 这里把 53 项（含预设下拉，不含投物 / 下潜 / 清场等动作按钮）集中登记，
 * 让编辑器内的海岸环境（CoastEnvironment）与全屏海洋场景（OceanScene）
 * 共用同一份参数定义、范围、步长和默认值，并驱动同一套参数面板。
 */
import type { Color } from 'three';

export type OceanParamGroupId =
  | 'cinematic'
  | 'time'
  | 'waves'
  | 'surface'
  | 'color'
  | 'foam'
  | 'objects'
  | 'clouds'
  | 'underwater'
  | 'post';

export type OceanParamKind = 'number' | 'color' | 'boolean';

export type OceanParamTarget =
  | 'ocean'
  | 'composite'
  | 'underwater'
  | 'clouds'
  | 'post'
  | 'bodies'
  | 'controls'
  | 'cloudsEnabled'
  | 'cloudShadow'
  | 'swellLength'
  | 'sunElevation'
  | 'sunAzimuth';

export type OceanParamValue = number | string | boolean;
export type OceanParamValues = Record<string, OceanParamValue>;

export interface OceanParamGroup {
  id: OceanParamGroupId;
  label: string;
}

export interface OceanParamSpec {
  id: string;
  group: OceanParamGroupId;
  label: string;
  kind: OceanParamKind;
  target: OceanParamTarget;
  min?: number;
  max?: number;
  step?: number;
  defaultValue: OceanParamValue;
}

/** 与上游 main.js 的 10 个 GUI 文件夹一一对应 */
export const OCEAN_PARAM_GROUPS: readonly OceanParamGroup[] = [
  { id: 'cinematic', label: '电影预设' },
  { id: 'time', label: '时间 / 太阳' },
  { id: 'waves', label: '波浪' },
  { id: 'surface', label: '水面' },
  { id: 'color', label: '水体与颜色' },
  { id: 'foam', label: '泡沫' },
  { id: 'objects', label: '漂浮物' },
  { id: 'clouds', label: '体积云' },
  { id: 'underwater', label: '水下' },
  { id: 'post', label: '画面后期' },
];

/**
 * 52 个非预设参数。加上预设下拉即上游全部 53 个可调参数。
 * min / max / step 与上游 main.js 的 gui.add(...) 完全一致；
 * defaultValue 与上游 OCEAN_CONFIG / Clouds / Post / FloatingBodies / setCloudsEnabled(true) 一致。
 */
export const OCEAN_PARAMS: readonly OceanParamSpec[] = [
  // Cinematic (2 项：preset + cinematic camera)
  {
    id: 'cinematicCamera', group: 'cinematic', label: '电影环绕镜头',
    kind: 'boolean', target: 'controls', defaultValue: false,
  },

  // Time of day (2)
  {
    id: 'sunElevation', group: 'time', label: '太阳高度（负值为夜间）',
    kind: 'number', target: 'sunElevation', min: -90, max: 89, step: 0.1, defaultValue: 22,
  },
  {
    id: 'sunAzimuth', group: 'time', label: '太阳方位（0北 90东 180南 270西）',
    kind: 'number', target: 'sunAzimuth', min: 0, max: 360, step: 0.1, defaultValue: 108,
  },

  // Waves (6)
  {
    id: 'uAmplitude', group: 'waves', label: '振幅',
    kind: 'number', target: 'ocean', min: 0.1, max: 3.5, step: 0.05, defaultValue: 0.72,
  },
  {
    id: 'uChoppy', group: 'waves', label: '碎浪',
    kind: 'number', target: 'ocean', min: 0, max: 1.4, step: 0.02, defaultValue: 0.5,
  },
  {
    id: 'uWaveCount', group: 'waves', label: '波数',
    kind: 'number', target: 'ocean', min: 4, max: 40, step: 1, defaultValue: 26,
  },
  {
    id: 'uSpeed', group: 'waves', label: '速度',
    kind: 'number', target: 'ocean', min: 0, max: 3, step: 0.05, defaultValue: 1.0,
  },
  {
    id: 'uDirSpread', group: 'waves', label: '方向扩展',
    kind: 'number', target: 'ocean', min: 0, max: 1.6, step: 0.02, defaultValue: 0.95,
  },
  {
    id: 'swellLength', group: 'waves', label: '涌浪波长',
    kind: 'number', target: 'swellLength', min: 40, max: 320, step: 5, defaultValue: 150,
  },

  // Surface (6)
  {
    id: 'uDetailStrength', group: 'surface', label: '涟漪细节',
    kind: 'number', target: 'ocean', min: 0, max: 1.2, step: 0.02, defaultValue: 0.14,
  },
  {
    id: 'uDetailScale', group: 'surface', label: '涟漪尺度',
    kind: 'number', target: 'ocean', min: 0.05, max: 1.2, step: 0.01, defaultValue: 0.3,
  },
  {
    id: 'uRefractStrength', group: 'surface', label: '折射',
    kind: 'number', target: 'ocean', min: 0, max: 0.12, step: 0.005, defaultValue: 0.05,
  },
  {
    id: 'uSSRStrength', group: 'surface', label: '反射 (SSR)',
    kind: 'number', target: 'ocean', min: 0, max: 1, step: 0.02, defaultValue: 0.85,
  },
  {
    id: 'uSunGlitter', group: 'surface', label: '太阳闪光',
    kind: 'number', target: 'ocean', min: 0, max: 1, step: 0.02, defaultValue: 0,
  },
  {
    id: 'uRoughness', group: 'surface', label: '微粗糙度',
    kind: 'number', target: 'ocean', min: 0.02, max: 0.5, step: 0.01, defaultValue: 0.08,
  },

  // Water & colour (6)
  {
    id: 'uClarity', group: 'color', label: '清澈度',
    kind: 'number', target: 'ocean', min: 0.3, max: 3, step: 0.05, defaultValue: 1.0,
  },
  {
    id: 'uDepthFalloff', group: 'color', label: '水深衰减',
    kind: 'number', target: 'ocean', min: 0.03, max: 0.5, step: 0.01, defaultValue: 0.16,
  },
  {
    id: 'uSSSStrength', group: 'color', label: '透光',
    kind: 'number', target: 'ocean', min: 0, max: 1.5, step: 0.02, defaultValue: 0.35,
  },
  {
    id: 'uShallowColor', group: 'color', label: '浅水色',
    kind: 'color', target: 'ocean', defaultValue: '#65c5c4',
  },
  {
    id: 'uDeepColor', group: 'color', label: '深水色',
    kind: 'color', target: 'ocean', defaultValue: '#053248',
  },
  {
    id: 'uFoamColor', group: 'color', label: '泡沫色',
    kind: 'color', target: 'ocean', defaultValue: '#f9fdff',
  },

  // Foam (7)
  {
    id: 'uFoamCoverage', group: 'foam', label: '泡沫覆盖',
    kind: 'number', target: 'ocean', min: 0, max: 2, step: 0.05, defaultValue: 1.0,
  },
  {
    id: 'uFoamEdge', group: 'foam', label: '柔和层次',
    kind: 'number', target: 'ocean', min: 0.02, max: 0.45, step: 0.01, defaultValue: 0.2,
  },
  {
    id: 'uFoamOpacity', group: 'foam', label: '不透明度',
    kind: 'number', target: 'ocean', min: 0.3, max: 1, step: 0.02, defaultValue: 0.95,
  },
  {
    id: 'uCrestFoamStart', group: 'foam', label: '白冠起始',
    kind: 'number', target: 'ocean', min: 0.3, max: 3, step: 0.05, defaultValue: 1.4,
  },
  {
    id: 'uFoamThreshold', group: 'foam', label: '破碎泡沫',
    kind: 'number', target: 'ocean', min: 0, max: 1, step: 0.02, defaultValue: 0.2,
  },
  {
    id: 'uShoreFoamWidth', group: 'foam', label: '岸边泡沫宽度',
    kind: 'number', target: 'ocean', min: 0, max: 8, step: 0.1, defaultValue: 3.4,
  },
  {
    id: 'uContactFoam', group: 'foam', label: '物体尾迹泡沫',
    kind: 'number', target: 'ocean', min: 0, max: 2, step: 0.05, defaultValue: 1.0,
  },

  // Objects (1 参数 + 3 个动作按钮)
  {
    id: 'gravity', group: 'objects', label: '漂浮物重力',
    kind: 'number', target: 'bodies', min: 0, max: 45, step: 0.5, defaultValue: 20,
  },

  // Volumetric clouds (13)
  {
    id: 'cloudsEnabled', group: 'clouds', label: '启用体积云',
    kind: 'boolean', target: 'cloudsEnabled', defaultValue: true,
  },
  {
    id: 'uSteps', group: 'clouds', label: '步进质量',
    kind: 'number', target: 'clouds', min: 16, max: 80, step: 2, defaultValue: 44,
  },
  {
    id: 'uCoverage', group: 'clouds', label: '云量',
    kind: 'number', target: 'clouds', min: 0.1, max: 0.95, step: 0.01, defaultValue: 0.42,
  },
  {
    id: 'uDensity', group: 'clouds', label: '云密度',
    kind: 'number', target: 'clouds', min: 0.2, max: 3, step: 0.05, defaultValue: 0.8,
  },
  {
    id: 'uNoiseScale', group: 'clouds', label: '云块尺寸 (倒数)',
    kind: 'number', target: 'clouds', min: 0.002, max: 0.02, step: 0.0005, defaultValue: 0.002,
  },
  {
    id: 'uHeightFalloff', group: 'clouds', label: '云底圆度',
    kind: 'number', target: 'clouds', min: 0, max: 1, step: 0.02, defaultValue: 0.38,
  },
  {
    id: 'uDetail', group: 'clouds', label: '边缘毛边',
    kind: 'number', target: 'clouds', min: 0, max: 1, step: 0.02, defaultValue: 0.3,
  },
  {
    id: 'uBase', group: 'clouds', label: '云层高度',
    kind: 'number', target: 'clouds', min: 120, max: 900, step: 10, defaultValue: 380,
  },
  {
    id: 'uHeight', group: 'clouds', label: '云层厚度',
    kind: 'number', target: 'clouds', min: 100, max: 700, step: 10, defaultValue: 150,
  },
  {
    id: 'uWindSpeed', group: 'clouds', label: '风速',
    kind: 'number', target: 'clouds', min: 0, max: 0.15, step: 0.005, defaultValue: 0.03,
  },
  {
    id: 'uSunStrength', group: 'clouds', label: '云受光强度',
    kind: 'number', target: 'clouds', min: 0.5, max: 6, step: 0.1, defaultValue: 3.0,
  },
  {
    id: 'uAmbient', group: 'clouds', label: '云环境光',
    kind: 'number', target: 'clouds', min: 0, max: 1.2, step: 0.02, defaultValue: 0.85,
  },
  {
    id: 'cloudShadowStrength', group: 'clouds', label: '海面云影',
    kind: 'number', target: 'cloudShadow', min: 0, max: 1, step: 0.02, defaultValue: 0.5,
  },

  // Underwater (2)
  {
    id: 'uShaftDensity', group: 'underwater', label: '体积光柱密度',
    kind: 'number', target: 'underwater', min: 0, max: 0.2, step: 0.005, defaultValue: 0.05,
  },
  {
    id: 'uFogStrength', group: 'underwater', label: '水下雾强度',
    kind: 'number', target: 'underwater', min: 0, max: 2, step: 0.05, defaultValue: 1.0,
  },

  // Post (8)
  {
    id: 'uExposure', group: 'post', label: '曝光',
    kind: 'number', target: 'composite', min: 0.3, max: 2, step: 0.02, defaultValue: 1.05,
  },
  {
    id: 'uBloom', group: 'post', label: '泛光',
    kind: 'number', target: 'composite', min: 0, max: 2, step: 0.02, defaultValue: 0.65,
  },
  {
    id: 'bloomStreak', group: 'post', label: '变形宽银幕条纹',
    kind: 'number', target: 'post', min: 0, max: 1, step: 0.02, defaultValue: 0.3,
  },
  {
    id: 'uSaturation', group: 'post', label: '饱和度',
    kind: 'number', target: 'composite', min: 0.5, max: 1.6, step: 0.02, defaultValue: 1.06,
  },
  {
    id: 'uContrast', group: 'post', label: '对比度',
    kind: 'number', target: 'composite', min: 0.8, max: 1.3, step: 0.01, defaultValue: 1.02,
  },
  {
    id: 'uGrain', group: 'post', label: '胶片颗粒',
    kind: 'number', target: 'composite', min: 0, max: 0.2, step: 0.005, defaultValue: 0.05,
  },
  {
    id: 'uCA', group: 'post', label: '镜头色差',
    kind: 'number', target: 'composite', min: 0, max: 2, step: 0.05, defaultValue: 0.5,
  },
  {
    id: 'uVignetteAir', group: 'post', label: '暗角',
    kind: 'number', target: 'composite', min: 0, max: 0.6, step: 0.02, defaultValue: 0.16,
  },
];

export const OCEAN_PARAM_BY_ID: ReadonlyMap<string, OceanParamSpec> = new Map(
  OCEAN_PARAMS.map((spec) => [spec.id, spec]),
);

/** 含预设下拉共 53 项（与上游 main.js GUI 控件数一致） */
export const OCEAN_PARAM_COUNT = OCEAN_PARAMS.length + 1;

/** 全量默认参数快照（新建海岸环境时按此初始化） */
export const DEFAULT_OCEAN_PARAMS: OceanParamValues = Object.fromEntries(
  OCEAN_PARAMS.map((spec) => [spec.id, spec.defaultValue]),
);

/** 宿主需要提供的读写适配器；两处场景各自实现约 20 行即可支持全部 53 项 */
export interface OceanParamAccessors {
  uniforms(group: 'ocean' | 'composite' | 'underwater' | 'clouds'):
    Record<string, { value: unknown }> | null;
  getBloomStreak(): number;
  setBloomStreak(value: number): void;
  getGravity(): number;
  setGravity(value: number): void;
  getAutoRotate(): boolean;
  setAutoRotate(value: boolean): void;
  getCloudsEnabled(): boolean;
  setCloudsEnabled(value: boolean): void;
  getCloudShadowStrength(): number;
  setCloudShadowStrength(value: number): void;
  getSun(): { elevation: number; azimuth: number };
  setSun(elevation: number, azimuth: number): void;
  getSwellLength(): number;
  setSwellLength(value: number): void;
}

function uniformOf(spec: OceanParamSpec, a: OceanParamAccessors): { value: unknown } {
  const group =
    spec.target === 'ocean' || spec.target === 'composite' ||
    spec.target === 'underwater' || spec.target === 'clouds'
      ? spec.target
      : null;
  if (group === null) throw new Error(`参数 ${spec.id} 不是 uniform 类型`);
  const uniforms = a.uniforms(group);
  const uniform = uniforms?.[spec.id];
  if (!uniform) throw new Error(`找不到 uniform ${group}.${spec.id}`);
  return uniform;
}

/** 读取一个参数的当前值（颜色统一为 #rrggbb） */
export function readOceanParam(spec: OceanParamSpec, a: OceanParamAccessors): OceanParamValue {
  switch (spec.target) {
    case 'ocean':
    case 'composite':
    case 'underwater':
    case 'clouds': {
      const uniform = uniformOf(spec, a);
      if (spec.kind === 'color') {
        return '#' + (uniform.value as Color).getHexString();
      }
      return uniform.value as OceanParamValue;
    }
    case 'post': return a.getBloomStreak();
    case 'bodies': return a.getGravity();
    case 'controls': return a.getAutoRotate();
    case 'cloudsEnabled': return a.getCloudsEnabled();
    case 'cloudShadow': return a.getCloudShadowStrength();
    case 'sunElevation': return a.getSun().elevation;
    case 'sunAzimuth': return a.getSun().azimuth;
    case 'swellLength': return a.getSwellLength();
  }
}

/** 写入一个参数；数值会按 spec 的范围夹紧，与上游 GUI 行为对齐 */
export function writeOceanParam(
  spec: OceanParamSpec,
  rawValue: OceanParamValue,
  a: OceanParamAccessors,
): void {
  let value: OceanParamValue = rawValue;
  if (spec.kind === 'number') {
    const n = Number(rawValue);
    if (!Number.isFinite(n)) return;
    const lo = spec.min ?? -Infinity;
    const hi = spec.max ?? Infinity;
    value = Math.min(hi, Math.max(lo, n));
  }
  switch (spec.target) {
    case 'ocean':
    case 'composite':
    case 'underwater':
    case 'clouds': {
      const uniform = uniformOf(spec, a);
      if (spec.kind === 'color') (uniform.value as Color).set(String(value));
      else uniform.value = value;
      return;
    }
    case 'post': a.setBloomStreak(Number(value)); return;
    case 'bodies': a.setGravity(Number(value)); return;
    case 'controls': a.setAutoRotate(Boolean(value)); return;
    case 'cloudsEnabled': a.setCloudsEnabled(Boolean(value)); return;
    case 'cloudShadow': a.setCloudShadowStrength(Number(value)); return;
    case 'sunElevation': {
      const sun = a.getSun();
      a.setSun(Number(value), sun.azimuth);
      return;
    }
    case 'sunAzimuth': {
      const sun = a.getSun();
      a.setSun(sun.elevation, Number(value));
      return;
    }
    case 'swellLength': a.setSwellLength(Number(value)); return;
  }
}

/** 读取全部 52 项参数快照 */
export function getAllOceanParams(a: OceanParamAccessors): OceanParamValues {
  const out: OceanParamValues = {};
  for (const spec of OCEAN_PARAMS) out[spec.id] = readOceanParam(spec, a);
  return out;
}

/** 批量写入参数（用于恢复已保存的调节值） */
export function applyOceanParams(values: OceanParamValues, a: OceanParamAccessors): void {
  for (const spec of OCEAN_PARAMS) {
    const value = values[spec.id];
    if (value !== undefined) writeOceanParam(spec, value, a);
  }
}
