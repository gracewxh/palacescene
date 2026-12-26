import type {
  DoorStyle,
  DoorType,
  EndStyle,
  FloraType,
  GroundTexKind,
  PillarType,
  RailingStyle,
  RoofMaterialId,
  RoofType,
  SnapMode,
  StairStyle,
  TerrainMode,
  WindowStyle,
  WindowType,
} from './enums';

/** 存档里的配色：材质色一律是 0xRRGGBB 数字；门窗的单件改色可能是色块字符串（如 '#4b4b4b'） */
export type ColorValue = number | string;

/** 平面点（XZ 平面，单位米）；存档里墙端点 a/b、楼梯 from/to、楼板 polygonPts 都是这个形状 */
export interface Point2D {
  x: number;
  z: number;
}

export interface Level {
  id: number;
  name: string;
}

// ---- 墙与洞口 ----

export interface Window {
  /** 洞口中心沿墙方向的偏移（米，从墙 a 端算起） */
  u: number;
  width: number;
  height: number;
  /** 窗台高（米，从楼板顶面起算） */
  sill: number;
  type: WindowType;
  style: WindowStyle;
  /** 开向（平开窗换铰链边 / 上悬窗换推拉面） */
  flip: boolean;
  /** 当前开合进度 0..1（动画中间值） */
  open: number;
  /** 目标开合 0..1（1 = 全开） */
  openTarget: number;
  userFrameColor: ColorValue | null;
  userSashColor: ColorValue | null;
}

export interface Door {
  /** 洞口中心沿墙方向的偏移（米，从墙 a 端算起） */
  u: number;
  width: number;
  height: number;
  type: DoorType;
  style: DoorStyle;
  flip: boolean;
  open: number;
  openTarget: number;
  userPanelColor: ColorValue | null;
}

/** 一段直墙（圆弧墙拆成多段直墙后逐段保存） */
export interface Wall {
  level: number;
  a: Point2D;
  b: Point2D;
  /** 外墙真实颜色（0xRRGGBB） */
  color: number;
  /** 外墙材质 spec：预设 id / 'color:#rrggbb' / 'custom:<id>' */
  materialId: string;
  /** 内墙材质 spec */
  innerMaterialId: string;
  /** 内墙朝向（世界坐标下的单位方向向量）；null 表示尚未指定、由自动判定决定 */
  innerNrm: Point2D | null;
  /** 内墙朝向是否由用户手动指定（true 时不再被自动判定覆盖） */
  innerUserSet: boolean;
  windows: Window[];
  doors: Door[];
}

// ---- 楼板 / 屋顶 / 屋架 ----

/** 一块房间楼板（存档只存地板；天花板由读档时 addSlabs 按 ceil* 字段还原或删除） */
export interface Slab {
  level: number;
  /** 房间多边形轮廓（≥3 个点，有序） */
  polygonPts: Point2D[];
  /** 地板真实颜色 */
  color: number;
  /** 地板材质 spec（预设 id / 'color:#rrggbb' / 'custom:<id>'） */
  materialId: string;
  /** 天花板是否存在（false = 曾经被单独删掉，读档时不能复活） */
  ceilExists: boolean;
  ceilColor: number | null;
  ceilMaterialId: string | null;
}

/** 屋顶：只存参数，读档时按同一套公式重建瓦面几何 */
export interface Roof {
  level: number;
  cx: number;
  cz: number;
  w: number;
  d: number;
  rot: number;
  type: RoofType;
  /** 坡度（度） */
  pitch: number;
  /** 出檐（水平投影，米） */
  overhang: number;
  /** 屋面板厚（米） */
  thick: number;
  endStyle: EndStyle;
  /** 是否生成正脊 / 垂脊 / 戗脊 */
  ridge: boolean;
  /** 山墙尖是否封三角 */
  gableFill: boolean;
  materialId: RoofMaterialId;
  color: number | null;
  /** 檐口标高（米，世界坐标） */
  eaveY: number;
}

/** 屋架（露明椽 / 檩 / 梁）：同样只存参数 */
export interface Truss {
  level: number;
  cx: number;
  cz: number;
  w: number;
  d: number;
  rot: number;
  type: RoofType;
  /** 坡度（度） */
  pitch: number;
  overhang: number;
  endStyle: EndStyle;
  /** 椽当（椽条中距，米） */
  rafterGap: number;
  /** 抬梁式柱梁开关 */
  beams: boolean;
  color: number | null;
  eaveY: number;
}

// ---- 楼梯 / 栏杆 / 支柱 ----

export interface Stair {
  level: number;
  from: Point2D;
  to: Point2D;
  /** L 型拐点；straight 时为 null */
  corner: Point2D | null;
  style: StairStyle;
  width: number;
  steps: number;
  treadColor: number | null;
  bodyColor: number | null;
  railing: boolean;
  railingColor: number | null;
}

export interface Railing {
  level: number;
  from: Point2D;
  to: Point2D;
  height: number;
  style: RailingStyle;
  /** 立柱间距（米） */
  spacing: number;
  color: number | null;
  /** 竖向基准标高（米，世界坐标） */
  baseY: number;
  skipFirstPost: boolean;
  skipLastPost: boolean;
}

export interface Pillar {
  level: number;
  x: number;
  z: number;
  /** 截面边长 / 直径（米） */
  size: number;
  type: PillarType;
  color: number | null;
}

// ---- 自然物 / 家具 ----

/** 树：只存文件名（.glb 本体不在存档里，模型 URL 是会话产物） */
export interface Tree {
  level: number;
  x: number;
  z: number;
  fileName: string;
  /** 绕 Y 轴朝向（弧度，可选；森林散布时用于打散重复感） */
  ry?: number;
  /** 缩放倍率（可选；森林散布时用于高矮错落） */
  s?: number;
}

/** 家具：位姿 + 朝向 + 高低 + 缩放 + 模型文件名 */
export interface Item {
  level: number;
  x: number;
  z: number;
  /** 绕 Y 轴朝向（弧度） */
  ry: number;
  /** 相对地面的垂直偏移（米） */
  y: number;
  scale: number;
  fileName: string;
}

/** 花草（草 / 花共用一条数组，按 type 区分） */
export interface Flora {
  type: FloraType;
  x: number;
  y: number;
  z: number;
  ry: number;
  /** 缩放（等比） */
  s: number;
  level: number;
  fileName: string;
}

// ---- 地形 / 贴图 ----

/** 单张贴图记录：名称 + 图片 dataURL（PNG / JPEG） */
export interface TextureRecord {
  name: string;
  data: string;
}

/** 自定义地面贴图组：null 表示使用程序化默认贴图 */
export type TerrainTex = Record<GroundTexKind, TextureRecord | null>;

/**
 * 地形持久化字段：旧存档里平铺在 SceneData 顶层，字段名保持一致。
 */
export interface TerrainData {
  /** 高度场（按地形网格顶点顺序，单位米，保留 4 位小数）；空数组表示整块平坦地形 */
  terrainHeights: number[];
  /** 地面绘制遮罩 PNG dataURL（R = 路面 / B = 河道）；从未绘制过为 null */
  terrainMask: string | null;
  /** 自定义基础地面 / 路面 / 水面贴图 */
  terrainTex: TerrainTex;
}

/** 导入的本地贴图：整张只存一份 dataURL，墙 / 楼板 / 屋顶通过 'custom:<id>' 引用 */
export interface CustomTexture {
  id: string;
  name: string;
  data: string;
}

/**
 * Paint（材质涂刷）持久化字段：旧存档里 customTextures 平铺在 SceneData 顶层。
 * 当前笔刷（paintSpec）属于会话态，由编辑器 store 保存，不写入存档。
 */
export interface PaintData {
  customTextures: CustomTexture[];
}

// ---- 城市场景 ----

/** 城市场景的用户变换（模型自带的位置 / 缩放不算用户数据） */
export interface CityTransform {
  /** 缩放倍数（0.1 ~ 5） */
  scale: number;
  x: number;
  y: number;
  z: number;
}

/** 城市场景：只存文件名 + 用户调过的变换 */
export interface CityScene {
  fileName: string;
  transform: CityTransform;
}

// ---- 选择 ----

/** 可被选中的场景实体类型（选中引用只记 kind + id，不持有 Three 对象） */
export type SelectableKind =
  | 'window'
  | 'door'
  | 'wall'
  | 'slab'
  | 'stair'
  | 'railing'
  | 'pillar'
  | 'roof'
  | 'truss'
  | 'tree'
  | 'item'
  | 'building';

export interface Selection {
  kind: SelectableKind;
  id: number;
}

/** 旧存档里随项目保存的界面恢复字段 */
export interface SceneUiState {
  /** 读档后回到的楼层 id */
  level: number;
  snap: SnapMode;
  terrainMode: TerrainMode;
}
