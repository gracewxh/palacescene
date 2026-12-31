/**
 * 雕刻湖泊的湖水参数：直接复用海洋（OCEAN_PARAMS / OCEAN_PRESETS）的参数定义与配色，
 * 并把海洋 uniform 映射到湖泊水面材质，保证参数名、范围、默认值与海洋面板一致。
 */
import { OCEAN_PARAM_BY_ID, OCEAN_PARAMS, type OceanParamSpec, type OceanParamValue } from '../ocean/oceanParams';
import { OCEAN_PRESETS, OCEAN_PRESET_NAMES } from '../ocean/presets';

/** 湖泊检查器暴露的海洋参数（按海洋面板分组顺序） */
export const LAKE_OCEAN_PARAM_IDS = [
  'uShallowColor',
  'uDeepColor',
  'uFoamColor',
  'uClarity',
  'uDepthFalloff',
  'uSSSStrength',
  'uRefractStrength',
  'uSSRStrength',
  'uSunGlitter',
  'uRoughness',
  'uDetailStrength',
  'uDetailScale',
  'uFoamCoverage',
  'uFoamOpacity',
  'uShoreFoamWidth',
] as const;

export const LAKE_OCEAN_PARAM_SPECS: readonly OceanParamSpec[] = LAKE_OCEAN_PARAM_IDS
  .map((id) => OCEAN_PARAM_BY_ID.get(id))
  .filter((s): s is OceanParamSpec => Boolean(s));

export const LAKE_OCEAN_PRESET_NAMES = OCEAN_PRESET_NAMES;

/** 海洋预设中属于湖泊的参数子集（不含太阳 / 云 / 后期，避免改动场景环境） */
export function lakeOceanPresetOverrides(name: string): Record<string, number | string> {
  const ocean = OCEAN_PRESETS[name]?.ocean;
  if (!ocean) return {};
  const out: Record<string, number | string> = {};
  for (const id of LAKE_OCEAN_PARAM_IDS) {
    const v = ocean[id];
    if (typeof v === 'number' || typeof v === 'string') out[id] = v;
  }
  return out;
}

function num(v: unknown, fallback: number, lo: number, hi: number): number {
  return typeof v === 'number' && Number.isFinite(v)
    ? Math.min(hi, Math.max(lo, v)) : fallback;
}

function hex(v: unknown, fallback: string): string {
  return typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v : fallback;
}

/** 合并海洋默认值与湖泊实例覆盖值 */
export function resolveLakeOceanParams(
  overrides?: Partial<Record<string, number | string>>,
): Record<string, OceanParamValue> {
  const out: Record<string, OceanParamValue> = {};
  for (const spec of LAKE_OCEAN_PARAM_SPECS) {
    out[spec.id] = spec.defaultValue;
    const v = overrides?.[spec.id];
    if (v === undefined) continue;
    if (spec.kind === 'color' && typeof v === 'string') out[spec.id] = hex(v, String(spec.defaultValue));
    else if (spec.kind === 'number' && typeof v === 'number') {
      out[spec.id] = num(v, Number(spec.defaultValue), spec.min ?? -Infinity, spec.max ?? Infinity);
    }
  }
  return out;
}

export interface LakeOceanMaterialMapping {
  /** 传给 createPoolWaterMaterial 的 Pascal 水面覆盖参数 */
  pascalOverrides: Partial<Record<string, number | string>>;
  /** 注入湖泊水面着色器的海洋专属 uniform */
  lakeUniforms: {
    uLakeDepthFalloff: number;
    uLakeFoamOpacity: number;
    uLakeDetailStrength: number;
    uLakeDetailScale: number;
  };
}

/**
 * 把海洋参数映射为湖泊 Pascal 水面材质可用的覆盖值。
 * 海洋默认值下保持与原湖水接近的折射 / 反射 / 水深吸收强度，颜色则完全采用海洋色板。
 */
export function mapLakeOceanToPool(overrides?: Partial<Record<string, number | string>>): LakeOceanMaterialMapping {
  const o = resolveLakeOceanParams(overrides);
  const clarity = Number(o['uClarity']);
  const depthFalloff = Number(o['uDepthFalloff']);
  const sss = Number(o['uSSSStrength']);
  const refract = Number(o['uRefractStrength']);
  const ssr = Number(o['uSSRStrength']);
  const glitter = Number(o['uSunGlitter']);
  const rough = Number(o['uRoughness']);
  const detailStrength = Number(o['uDetailStrength']);
  const detailScale = Number(o['uDetailScale']);
  const foamCoverage = Number(o['uFoamCoverage']);
  const foamOpacity = Number(o['uFoamOpacity']);
  const shoreFoamWidth = Number(o['uShoreFoamWidth']);

  const shallow = String(o['uShallowColor']);
  const deep = String(o['uDeepColor']);
  const foam = String(o['uFoamColor']);

  return {
    pascalOverrides: {
      shallowWaterColor: shallow,
      deepWaterColor: deep,
      intersectionColor: foam,
      clarity: clarity * 1.65,
      refractionStrength: num(refract / 0.12 * 0.85, 0.35, 0, 1),
      reflectionStrength: num(ssr * 1.15, 0.98, 0, 2),
      reflectionFresnel: 5,
      reflectionDistortion: 1,
      normalStrength: num(0.35 + rough * 3.0, 0.59, 0, 2),
      specularStrength: num(0.9 + glitter * 2.2, 0.9, 0, 4),
      specularHardness: num(1 - rough * 1.4, 0.89, 0.2, 1),
      causticsStrength: num(sss * 3.0, 1.05, 0, 4),
      intersectionStrength: num(foamCoverage * 0.25, 0.25, 0, 0.6),
      shorelineStrength: num(shoreFoamWidth / 8 * 0.5, 0.21, 0, 0.8),
      shorelineWidth: num(shoreFoamWidth / 8 * 0.85, 0.36, 0.05, 0.9),
      shorelineSpeed: -0.2,
      underwaterTransparency: num(overrides?.['underwaterTransparency'], 0.56, 0, 0.9),
    },
    lakeUniforms: {
      uLakeDepthFalloff: depthFalloff,
      uLakeFoamOpacity: foamOpacity,
      uLakeDetailStrength: detailStrength,
      uLakeDetailScale: detailScale,
    },
  };
}

/** 仅导出用于测试与诊断的引用，避免 tree-shaking 误判 */
export const LAKE_OCEAN_PARAM_COUNT = OCEAN_PARAMS.length;
