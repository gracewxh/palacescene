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
  name?: string;
}

/** 存档 / 编辑器中的河流节点（沿用天然湖分级水面 + 台阶跌水 + 击石） */
export interface PascalRiver {
  id: string;
  /** 中心线世界 XZ 控制点（起点为上游，终点为下游；至少 2 点） */
  centerline: readonly Point2[];
  /** 河道水面宽度（米） */
  width: number;
  /** 河床深度（米，自岸顶向下） */
  depth: number;
  /** 沿上游到下游的总落差（米） */
  drop: number;
  /** 跌水级数（1..5，每级一段水平水面 + 一处跌坎） */
  steps: number;
  /** 跌坎岩石密度（0..1） */
  rockDensity: number;
  /** 落水击石水花强度（0..1.5） */
  splashStrength: number;
  /** 与天然湖共用的四档水质 */
  quality: WaterQuality;
  /** 水色浓度（越小越通透，缺省 0.42） */
  waterCover?: number;
  /** 河岸曲率强度（0..1；0 = 严格沿拖拽线，越大越蜿蜒，缺省 0.45） */
  curvature?: number;
  /** 河宽随机起伏幅度（0..1；由 randomSeed 确定性生成，缺省 0.3） */
  widthVariation?: number;
  /** 河岸曲率与河宽共用的随机种子（整数，缺省由中心线推导） */
  randomSeed?: number;
  /** 水流速度倍率（0.2..2.5，缺省 1） */
  flowSpeed?: number;
  /** 水面靠岸透明渐隐宽度（米，0..1.4，0 为硬边，缺省 0.62） */
  bankFadeWidth?: number;
  /** 水陆交界湿润过渡带宽度（米，0.2..2.8，缺省 1.35） */
  wetBankWidth?: number;
  /** 使用事先挖好的河床：不自动雕刻地形，只把流动水注入已有河槽 */
  useExistingBed?: boolean;
  /** 注入模式下水面相对已挖槽底拟合线的抬高（米，-0.3..2.5，缺省 0.35） */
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
