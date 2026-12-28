/**
 * Pascal 池塘 / 泳池完整移植的共享数据类型。
 * 口径全部对齐 @pascal-app/plugin-environment 与 @pascal-app/plugin-pool：
 * +Z 北、-Z 南、-X 东、+X 西；单位米。
 */

export type Point2 = readonly [number, number];

/** 对齐 Pascal core TerrainField（行优先量化高度场） */
export interface PascalTerrainField {
  readonly origin: Point2;
  readonly spacing: number;
  readonly cols: number;
  readonly rows: number;
  readonly step: number;
  readonly heights: Int16Array;
}

export type WaterQuality = 'pure' | 'clear' | 'deep' | 'swampy';
export type PondShoreline = 'soft' | 'rocky';
export type PondPropKind = 'water-lily' | 'koi';

export interface PondProp {
  id: string;
  kind: PondPropKind;
  position: Point2;
  yaw: number;
  scale: number;
}

/** 存档 / 编辑器中的池塘节点（对应 Pascal pond/schema.ts PondNode） */
export interface PascalPond {
  id: string;
  /** 盆地搜索种子（世界 XZ） */
  seed: Point2;
  /** 水位（米）；null = 空池 */
  waterLevel: number | null;
  quality: WaterQuality;
  shoreline: PondShoreline;
  props: PondProp[];
  name?: string;
}

export type WaterPreset = 'crystal-clear' | 'vivid-aqua' | 'tropical-lagoon';

export type PoolShape =
  | 'rectangle'
  | 'circle'
  | 'lap-rectangle'
  | 'kidney'
  | 'lagoon'
  | 'roman'
  | 'l-shape';

export type PoolFinish =
  | 'clean-white-plaster'
  | 'clean-pale-blue-plaster'
  | 'white-plaster'
  | 'quartz-white'
  | 'quartz-blue-gray'
  | 'natural-pebble-aqua'
  | 'natural-pebble-gray'
  | 'sand-plaster'
  | 'sand-quartz'
  | 'sandy-pebble'
  | 'golden-pebble'
  | 'polished-aggregate-blue'
  | 'glass-bead-aqua'
  | 'light-mosaic'
  | 'blue-mosaic'
  | 'dark-mosaic';

/** 存档 / 编辑器中的泳池节点 */
export interface PascalPool {
  id: string;
  x: number;
  z: number;
  /** 半宽 / 半长（米） */
  rx: number;
  rz: number;
  /** 池深（米，自地面标高向下） */
  depth: number;
  /** 水面相对地面标高（负值，一般 -0.08 ~ -0.15） */
  waterLevel: number;
  shape: PoolShape;
  interiorFinish: PoolFinish;
  waterPreset: WaterPreset;
  /** Pascal waterMode：base / calm / storm */
  waterMode: 'base' | 'calm' | 'storm';
  /** 覆盖 Pascal 预设的单项参数（检查器实时调参） */
  waterOverrides?: Partial<Record<string, number | string>>;
  name?: string;
}

export interface PondBasin {
  terrain: PascalTerrainField;
  boundary: ReadonlyArray<Point2>;
  seed: Point2;
  bottomLevel: number;
  spillLevel: number;
  levelStep: number;
  levels: readonly number[];
}

export interface PondSurface {
  level: number | null;
  /** 三角形顶点 xyz：x, level, z */
  positions: Float32Array;
  /** 每顶点水深（level - terrainHeight） */
  depths: Float32Array;
  area: number;
}

/** 墙面 / 池衬材质参数（对齐 Pascal pool-finishes.ts） */
export interface PoolFinishSettings {
  kind: 'solid' | 'speckle' | 'pebble' | 'polished' | 'glass' | 'mosaic';
  base: string;
  accent: string;
  highlight: string;
  grout: string;
  scale: number;
  contrast: number;
  sparkle: number;
}
