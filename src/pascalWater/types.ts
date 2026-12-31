/**
 * Pascal 天然湖 / 人工湖完整移植的共享数据类型。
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

/** 存档 / 编辑器中的天然湖节点（对应 Pascal pond/schema.ts PondNode） */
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

/** 存档 / 编辑器中的人工湖节点 */
export interface PascalPool {
  id: string;
  x: number;
  z: number;
  /** 半宽 / 半长（米） */
  rx: number;
  rz: number;
  /** 池深（米，自地面标高向下） */
  depth: number;
  /** 岸坡水平宽度（米；缺省按池子尺寸自动取值） */
  bankWidth?: number;
  /** 水面相对地面标高（负值，一般 -0.08 ~ -0.15） */
  waterLevel: number;
  shape: PoolShape;
  interiorFinish: PoolFinish;
  waterPreset: WaterPreset;
  /** Pascal waterMode：base / calm / storm */
  waterMode: 'base' | 'calm' | 'storm';
  /** 覆盖 Pascal 预设的单项参数（检查器实时调参） */
  waterOverrides?: Partial<Record<string, number | string>>;
  /** 产生方式：sculpt = 用户雕刻真实湖盆 + 湿地岸带；parameterized = 旧版池形开挖（缺省） */
  origin?: 'sculpt' | 'parameterized';
  /** 雕刻掩码（base64 编码的 Uint8Array，长度 TERRAIN_COLS²，0..255） */
  sculptMaskB64?: string;
  /** 完成雕刻时按周边地形计算的自动水位（米） */
  autoWaterLevel?: number;
  /** 水位相对自动水位的微调（米） */
  waterLevelOffset?: number;
  name?: string;
}

/**
 * 存档 / 编辑器中的程序化辫状河节点。
 *
 * 单一高度函数驱动地形雕刻、精细河床网格、水面深度着色、砾石坝与植被摆放：
 * 浅槽 + 顺流拉长的侵蚀加权 fBm 噪声越过水位，自然形成分汊与心滩。
 */
export interface PascalRiver {
  id: string;
  /** 中心线世界 XZ 控制点（起点为上游，终点为下游；至少 2 点） */
  centerline: readonly Point2[];
  /** 河道基准宽度（米） */
  width: number;
  /** 河槽基准深度（米，自水面向下） */
  depth: number;
  /** 沿上游到下游的总落差（米） */
  drop: number;
  /** 砾石坝噪声幅度倍率（0..2；约 1 时噪声峰顶越过水位形成分汊） */
  bedAmplitude: number;
  /** 河道蜿蜒强度（0..1） */
  meander: number;
  /** 沙坝顺流拉长比（各向异性频率比，2..10） */
  barStretch: number;
  /** 河床漂石 / 卵石密度（0..1） */
  rockDensity: number;
  /** 岸边泡沫与急流白浪强度（0..1.5） */
  splashStrength: number;
  /** 与天然湖共用的四档水质 */
  quality: WaterQuality;
  /** 水色浓度（越小越通透，缺省 0.42） */
  waterCover?: number;
  /** 河岸曲率与沙坝噪声共用的随机种子（整数，缺省由中心线推导） */
  randomSeed?: number;
  /** 水流速度倍率（0.2..2.5，缺省 1） */
  flowSpeed?: number;
  /** 水流方向（角度 0..360，0° 为原版顺 -X 流向，缺省 0） */
  flowDirection?: number;
  /** 产生方式：route = 画线 + 原版高度场；sculpt = 用户雕刻地形 + 卵石与河水（缺省 route） */
  origin?: 'route' | 'sculpt';
  /** 雕刻掩码（base64 编码的 Uint8Array，长度 TERRAIN_COLS²，0..255） */
  sculptMaskB64?: string;
  /** 完成雕刻时按周边地形计算的自动水位（米） */
  autoWaterLevel?: number;
  /** 水位相对自动水位的微调（米） */
  waterLevelOffset?: number;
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
