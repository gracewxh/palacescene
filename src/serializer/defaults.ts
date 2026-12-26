import type { CityTransform, FloraType, GroundTexKind } from '../types';

/** 默认全局层高（米） */
export const WALL_H_DEFAULT = 2.5;
export const DEFAULT_PROJECT_TITLE = '未命名项目';
export const DEFAULT_ENV_HOUR = 12;
export const MIN_ENV_HOUR = 0;
export const MAX_ENV_HOUR = 24;

/** 城市场景缩放范围（与旧版 normalizeCityTransform 一致） */
export const CITY_SCALE_MIN = 0.1;
export const CITY_SCALE_MAX = 5;

/** 古建默认展示名（缺省 / 非法名称回退） */
export const DEFAULT_BUILDING_NAME = '古建';
/** 古建默认预设 id（单体建筑，非组合拼装） */
export const DEFAULT_BUILDING_PRESET_ID = 'single';

/** 默认模型文件名（模型 URL 不入档，只记文件名） */
export const TREE_DEFAULT_FILE = '默认小树';
/** 内置真实树 GLB（public/models/nature/，优化自用户提供的 Sketchfab 树模型） */
export const BUILTIN_TREE_MODELS = [
  'pine-classic.glb',
  'big-tree.glb',
  'bodhi.glb',
  'willow-1.glb',
  'willow-2.glb',
  'willow-3.glb',
  'willow-4.glb',
] as const;
export const DEFAULT_REAL_TREE = 'pine-classic.glb';
export const BUILTIN_TREE_LABELS: Record<string, string> = {
  'pine-classic.glb': '经典松树',
  'big-tree.glb': '参天大树',
  'bodhi.glb': '菩提树',
  'willow-1.glb': '垂柳·高大 12m（风摆）',
  'willow-2.glb': '垂柳·中株 6.2m（风摆）',
  'willow-3.glb': '垂柳·舒展 8.5m（风摆）',
  'willow-4.glb': '垂柳·小株 4.3m（风摆）',
};
export const ITEM_DEFAULT_FILE = '家具';
export const FLORA_DEFAULT_FILE: Record<FloraType, string> = {
  grass: '内置草丛',
  flower: '内置花朵',
};

/** 材质 / 颜色缺省值 */
export const DEFAULT_WALL_MATERIAL_ID = 'plaster';
export const DEFAULT_FLOOR_MATERIAL_ID = 'wood';
export const DEFAULT_WALL_COLOR = 0xdedbd3;
export const DEFAULT_SURFACE_COLOR = 0xffffff;

/** 各类几何字段缺省值（旧存档字段缺失时的兜底，与旧版 place* 默认参数一致） */
export const WINDOW_DEFAULTS = {
  width: 1.5,
  height: 1.5,
  sill: 0.9,
} as const;

export const DOOR_DEFAULTS = {
  width: 0.9,
  height: 2.1,
} as const;

export const ROOF_DEFAULTS = {
  type: 'gable',
  pitch: 30,
  overhang: 0.5,
  thick: 0.12,
  endStyle: 'flush',
  materialId: 'tile',
} as const;

export const TRUSS_DEFAULTS = {
  type: 'gable',
  pitch: 30,
  overhang: 0.5,
  endStyle: 'span',
  rafterGap: 0.32,
} as const;

export const STAIR_DEFAULTS = {
  style: 'straight',
  width: 1.0,
  steps: 13,
} as const;

export const RAILING_DEFAULTS = {
  height: 1.1,
  style: 'rail',
  spacing: 1.2,
} as const;

export const PILLAR_DEFAULT_SIZE = 0.2;

/** 地形贴图默认名称（旧版 GROUND_TEX_KINDS + '贴图'） */
export const GROUND_TEX_DEFAULT_NAME: Record<GroundTexKind, string> = {
  ground: '基础地面贴图',
  road: '路面贴图',
  water: '水面贴图',
};

export function defaultCityTransform(): CityTransform {
  return { scale: 1, y: 0, x: 0, z: 0 };
}
