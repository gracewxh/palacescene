/**
 * Pascal `@pascal-app/plugin-pool` 水预设、瓷砖衬里与贴图资源映射。
 * 数值逐项对齐 `core/water-presets.ts`、`design/pool-finishes.ts`、
 * `shader/water-presentation.ts`；贴图为 Pascal MIT 原始 webp 资源。
 */
import * as THREE from 'three';
import type { PoolFinish, PoolFinishSettings, WaterPreset } from './types';

export type WaterPresetSettings = {
  waterPreset: WaterPreset;
  shallowWaterColor: string;
  deepWaterColor: string;
  surfaceDetail: number;
  viscosity: number;
  rippleSize: number;
  clarity: number;
  rain: number;
  breeze: number;
  normalScale: number;
  normalStrength: number;
  normalSpeed: number;
  reflectionStrength: number;
  reflectionFresnel: number;
  reflectionDistortion: number;
  refractionStrength: number;
  causticsStrength: number;
  causticsScale: number;
  causticsSpeed: number;
  intersectionStrength: number;
  intersectionColor: string;
  intersectionWidth: number;
  shorelineStrength: number;
  shorelineWidth: number;
  shorelineSpeed: number;
  specularStrength: number;
  specularSize: number;
  specularHardness: number;
};

export const WATER_PRESET_SETTINGS: Record<WaterPreset, WaterPresetSettings> = {
  'crystal-clear': {
    waterPreset: 'crystal-clear',
    shallowWaterColor: '#83eab3',
    deepWaterColor: '#008ab3',
    surfaceDetail: 1.6,
    viscosity: 0.4,
    rippleSize: 30,
    clarity: 1.65,
    rain: 0,
    breeze: 0.18,
    normalScale: 5,
    normalStrength: 0.49,
    normalSpeed: 1.5,
    reflectionStrength: 1,
    reflectionFresnel: 5,
    reflectionDistortion: 1,
    refractionStrength: 0.2,
    causticsStrength: 3,
    causticsScale: 2.76,
    causticsSpeed: 1.3,
    intersectionStrength: 0.18,
    intersectionColor: '#f6e975',
    intersectionWidth: 1.17,
    shorelineStrength: 0.22,
    shorelineWidth: 0.35,
    shorelineSpeed: 0,
    specularStrength: 1.35,
    specularSize: 0.52,
    specularHardness: 0.82,
  },
  'vivid-aqua': {
    waterPreset: 'vivid-aqua',
    shallowWaterColor: '#00d9a3',
    deepWaterColor: '#00c0d3',
    surfaceDetail: 1.9,
    viscosity: 0.32,
    rippleSize: 26,
    clarity: 1.25,
    rain: 0,
    breeze: 0.3,
    normalScale: 3,
    normalStrength: 0.7,
    normalSpeed: 1.3,
    reflectionStrength: 0.813,
    reflectionFresnel: 6,
    reflectionDistortion: 2.57,
    refractionStrength: 0.5,
    causticsStrength: 0.5,
    causticsScale: 3,
    causticsSpeed: 2,
    intersectionStrength: 0,
    intersectionColor: '#f6e975',
    intersectionWidth: 1.17,
    shorelineStrength: 1,
    shorelineWidth: 0.333,
    shorelineSpeed: -0.5,
    specularStrength: 1.8,
    specularSize: 0.479,
    specularHardness: 1,
  },
  'tropical-lagoon': {
    waterPreset: 'tropical-lagoon',
    shallowWaterColor: '#2aeafe',
    deepWaterColor: '#0088c2',
    surfaceDetail: 2.15,
    viscosity: 0.28,
    rippleSize: 24,
    clarity: 1.4,
    rain: 0,
    breeze: 0.38,
    normalScale: 15,
    normalStrength: 1.4,
    normalSpeed: 1.5,
    reflectionStrength: 0.875,
    reflectionFresnel: 6,
    reflectionDistortion: 1.25,
    refractionStrength: 0.5,
    causticsStrength: 1.33,
    causticsScale: 2,
    causticsSpeed: 1.5,
    intersectionStrength: 1,
    intersectionColor: '#f6e975',
    intersectionWidth: 1.17,
    shorelineStrength: 1,
    shorelineWidth: 0.868,
    shorelineSpeed: 0.79,
    specularStrength: 2.2,
    specularSize: 0.496,
    specularHardness: 0.976,
  },
};

export const WATER_PRESET_LABELS: Record<WaterPreset, string> = {
  'crystal-clear': 'Crystal Clear',
  'vivid-aqua': 'Vivid Aqua',
  'tropical-lagoon': 'Tropical Lagoon',
};

export const POOL_FINISH_SETTINGS: Record<PoolFinish, PoolFinishSettings> = {
  'clean-white-plaster': solid('#edf1eb'),
  'clean-pale-blue-plaster': solid('#c8e2e4'),
  'white-plaster': solid('#e8eeeb'),
  'quartz-white': {
    kind: 'speckle', base: '#dfe9e4', accent: '#9db5af', highlight: '#f8fbf5', grout: '#cbdad5',
    scale: 8, contrast: 0.28, sparkle: 0,
  },
  'quartz-blue-gray': {
    kind: 'speckle', base: '#8eb8bb', accent: '#527f88', highlight: '#c8e1dc', grout: '#789fa3',
    scale: 8, contrast: 0.3, sparkle: 0,
  },
  'natural-pebble-aqua': {
    kind: 'pebble', base: '#5d9ca1', accent: '#2f6872', highlight: '#9cc1b7', grout: '#4d858b',
    scale: 12, contrast: 0.62, sparkle: 0,
  },
  'natural-pebble-gray': {
    kind: 'pebble', base: '#8b9995', accent: '#4f625f', highlight: '#b7bfaf', grout: '#74827f',
    scale: 12, contrast: 0.58, sparkle: 0,
  },
  'sand-plaster': solid('#d7c7a3'),
  'sand-quartz': {
    kind: 'speckle', base: '#d9cba9', accent: '#a99770', highlight: '#f1e5c8', grout: '#c7b68f',
    scale: 9, contrast: 0.24, sparkle: 0,
  },
  'sandy-pebble': {
    kind: 'pebble', base: '#b6a986', accent: '#857652', highlight: '#dcd0a9', grout: '#a49675',
    scale: 12, contrast: 0.54, sparkle: 0,
  },
  'golden-pebble': {
    kind: 'pebble', base: '#b89a62', accent: '#81683e', highlight: '#e2c993', grout: '#a58754',
    scale: 12, contrast: 0.58, sparkle: 0,
  },
  'polished-aggregate-blue': {
    kind: 'polished', base: '#5f9fa8', accent: '#2e6879', highlight: '#b6e2dc', grout: '#4e8790',
    scale: 10, contrast: 0.35, sparkle: 0.18,
  },
  'glass-bead-aqua': {
    kind: 'glass', base: '#4eabb7', accent: '#167487', highlight: '#d9ffff', grout: '#3c8d98',
    scale: 14, contrast: 0.38, sparkle: 0.72,
  },
  'light-mosaic': {
    kind: 'mosaic', base: '#c5d3d1', accent: '#1496b5', highlight: '#5dd4d8', grout: '#b8ccca',
    scale: 4, contrast: 1, sparkle: 0,
  },
  'blue-mosaic': {
    kind: 'mosaic', base: '#91c9cc', accent: '#087c9d', highlight: '#43c3ce', grout: '#82b9be',
    scale: 4.5, contrast: 1, sparkle: 0,
  },
  'dark-mosaic': {
    kind: 'mosaic', base: '#718f91', accent: '#07556f', highlight: '#2298a9', grout: '#648285',
    scale: 4, contrast: 1, sparkle: 0,
  },
};

export const POOL_FINISH_LABELS: Record<PoolFinish, string> = {
  'clean-white-plaster': 'Clean White Plaster',
  'clean-pale-blue-plaster': 'Clean Pale Blue Plaster',
  'white-plaster': 'White Plaster',
  'quartz-white': 'Quartz White',
  'quartz-blue-gray': 'Quartz Blue Gray',
  'natural-pebble-aqua': 'Natural Pebble Aqua',
  'natural-pebble-gray': 'Natural Pebble Gray',
  'sand-plaster': 'Sand Plaster',
  'sand-quartz': 'Sand Quartz',
  'sandy-pebble': 'Sandy Pebble',
  'golden-pebble': 'Golden Pebble',
  'polished-aggregate-blue': 'Polished Aggregate Blue',
  'glass-bead-aqua': 'Glass Bead Aqua',
  'light-mosaic': 'Light Mosaic',
  'blue-mosaic': 'Blue Mosaic',
  'dark-mosaic': 'Dark Mosaic',
};

function solid(base: string): PoolFinishSettings {
  return { kind: 'solid', base, accent: base, highlight: base, grout: base, scale: 1, contrast: 0, sparkle: 0 };
}

/** Pascal water-effect.ts WATER_MOTION_RATES，逐值一致 */
export const WATER_MOTION_RATES = {
  normalPrimary: -0.05,
  normalSecondary: 0.1,
  caustics: 0.045,
  causticsPrimaryY: 0.43,
  causticsSecondaryX: -0.61,
  causticsSecondaryY: 0.79,
} as const;

export const WATER_ASSET_URLS = {
  normal1: '/water/normal1.webp',
  normal2: '/water/normal2.webp',
  normal3: '/water/normal3.webp',
  caustic1: '/water/caustic1.webp',
  caustic2: '/water/caustic2.webp',
  noise1: '/water/noise1.webp',
  noise2: '/water/noise2.webp',
  noise4: '/water/noise4.webp',
  noise5: '/water/noise5.webp',
  white: '/water/white.webp',
} as const;
export type WaterAsset = keyof typeof WATER_ASSET_URLS;

export const WATER_PRESET_TEXTURES: Record<WaterPreset, {
  normal: WaterAsset;
  caustic: WaterAsset;
  distortion: WaterAsset;
  shoreline: WaterAsset;
}> = {
  'crystal-clear': { normal: 'normal1', caustic: 'caustic1', distortion: 'noise2', shoreline: 'white' },
  'vivid-aqua': { normal: 'normal3', caustic: 'caustic2', distortion: 'noise1', shoreline: 'noise1' },
  'tropical-lagoon': { normal: 'normal2', caustic: 'caustic1', distortion: 'noise4', shoreline: 'noise5' },
};

const textureCache = new Map<string, THREE.Texture>();

function fallbackTexture(): THREE.Texture {
  const data = new Uint8Array([128, 128, 255, 255, 255, 255, 255, 255, 128, 128, 255, 255, 255, 255, 255, 255]);
  const result = new THREE.DataTexture(data, 2, 2, THREE.RGBAFormat, THREE.UnsignedByteType);
  result.needsUpdate = true;
  result.minFilter = THREE.LinearFilter;
  return result;
}

/** 与 Pascal `loadWaterTexture` 等价的节点 / 浏览器安全加载 */
export function loadWaterTexture(asset: WaterAsset): THREE.Texture {
  const url = WATER_ASSET_URLS[asset];
  const cached = textureCache.get(url);
  if (cached) return cached;
  const result = typeof document === 'undefined'
    ? fallbackTexture()
    : new THREE.TextureLoader().load(url);
  result.wrapS = THREE.RepeatWrapping;
  result.wrapT = THREE.RepeatWrapping;
  result.colorSpace = THREE.NoColorSpace;
  result.minFilter = typeof document === 'undefined' ? THREE.LinearFilter : THREE.LinearMipmapLinearFilter;
  result.magFilter = THREE.LinearFilter;
  result.anisotropy = 8;
  textureCache.set(url, result);
  return result;
}

/** 合并预设与检查器覆盖参数 */
export function resolveWaterSettings(
  preset: WaterPreset,
  overrides?: Partial<Record<string, number | string>>,
): WaterPresetSettings {
  const base = WATER_PRESET_SETTINGS[preset] ?? WATER_PRESET_SETTINGS['crystal-clear'];
  const out: WaterPresetSettings = { ...base };
  if (!overrides) return out;
  for (const key of Object.keys(base) as Array<keyof WaterPresetSettings>) {
    const value = overrides[key];
    if (key === 'waterPreset') continue;
    if (typeof base[key] === 'number' && typeof value === 'number' && Number.isFinite(value)) {
      (out as unknown as Record<string, unknown>)[key] = value;
    } else if (typeof base[key] === 'string' && typeof value === 'string') {
      (out as unknown as Record<string, unknown>)[key] = value;
    }
  }
  return out;
}
