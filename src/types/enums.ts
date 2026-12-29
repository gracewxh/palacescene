/**
 * 场景数据层的枚举集合。
 *
 * 一律采用「as const 元组 + 联合类型」表达：
 * - 元组既给出联合类型的取值范围，也充当读档时的白名单（非法值回退默认）；
 * - 不使用 TS `enum`，保持可擦除语法，序列化后就是普通字符串。
 */

// ---- 门窗 ----
/** 窗户类型（8 种），字段名 type，沿用旧存档取值 */
export const WINDOW_TYPES = [
  'fixed',
  'casement',
  'awning',
  'sliding',
  'hung',
  'double-hung',
  'louvered',
  'opening',
] as const;
export type WindowType = (typeof WINDOW_TYPES)[number];

/** 窗户分格样式（仅 fixed / opening 生效） */
export const WINDOW_STYLES = ['single', 'grid', 'transom', 'bands', 'tall-grid'] as const;
export type WindowStyle = (typeof WINDOW_STYLES)[number];

/** 门类型（7 种），字段名 type */
export const DOOR_TYPES = [
  'hinged',
  'double',
  'french',
  'sliding',
  'pocket',
  'barn',
  'folding',
] as const;
export type DoorType = (typeof DOOR_TYPES)[number];

/** 门板样式（6 种） */
export const DOOR_STYLES = [
  'panel',
  'glass',
  'six-panel',
  'shaker',
  'half-louvered',
  'modern',
] as const;
export type DoorStyle = (typeof DOOR_STYLES)[number];

// ---- 屋顶 / 屋架 ----
/** 屋顶形式（5 种）：双坡 / 单坡 / 四坡 / 歇山 / 攒尖 */
export const ROOF_TYPES = ['gable', 'shed', 'hip', 'gable_hip', 'pyramid'] as const;
export type RoofType = (typeof ROOF_TYPES)[number];

export const ROOF_TYPE_LABELS: Record<RoofType, string> = {
  gable: '双坡',
  shed: '单坡',
  hip: '四坡',
  gable_hip: '歇山',
  pyramid: '攒尖',
};

/** 屋顶专用瓦面材质 id */
export const ROOF_MATERIAL_IDS = ['tile', 'tile_red', 'thatch', 'slate'] as const;
export type RoofMaterialId = (typeof ROOF_MATERIAL_IDS)[number];

/** 山面收口：flush 硬山（山墙收口）/ span 悬山（两端出檐） */
export const END_STYLES = ['flush', 'span'] as const;
export type EndStyle = (typeof END_STYLES)[number];

// ---- 楼梯 / 栏杆 / 支柱 ----
export const STAIR_STYLES = ['straight', 'L'] as const;
export type StairStyle = (typeof STAIR_STYLES)[number];

export const RAILING_STYLES = ['rail', 'glass', 'slat'] as const;
export type RailingStyle = (typeof RAILING_STYLES)[number];

export const PILLAR_TYPES = ['square', 'round'] as const;
export type PillarType = (typeof PILLAR_TYPES)[number];

// ---- 编辑器模式 ----
export const SNAP_MODES = ['grid', 'lines', 'angles', 'off'] as const;
export type SnapMode = (typeof SNAP_MODES)[number];

export const SNAP_MODE_LABELS: Record<SnapMode, string> = {
  grid: '网格',
  lines: '对齐线',
  angles: '角度',
  off: '关闭',
};

/** 视图布局：3D / 2D / 分屏 */
export const VIEW_MODES = ['3d', '2d', 'split'] as const;
export type ViewMode = (typeof VIEW_MODES)[number];

/** 楼层显示策略：下层幽灵 / 下层剖面 / 仅当前层 */
export const LEVEL_DISPLAY_MODES = ['ghost', 'section', 'only'] as const;
export type LevelDisplayMode = (typeof LEVEL_DISPLAY_MODES)[number];

/** 编辑器模式：编辑 / 预览 / 漫游 */
export const EDITOR_MODES = ['edit', 'preview', 'walk'] as const;
export type EditorMode = (typeof EDITOR_MODES)[number];

/** 工具标识（与 Tool.id、工具栏 data-tool 一一对应） */
export const TOOL_NAMES = [
  'select',
  'terrain',
  'path_paint',
  'wall',
  'window',
  'door',
  'stair',
  'railing',
  'pillar',
  'roof',
  'truss',
  'tree',
  'grass',
  'flower',
  'item',
  'paint',
  'walk',
  'measure',
  'building',
  'building_decor',
  'building_step',
  'pond',
  'pool',
  'river',
] as const;
export type ToolName = (typeof TOOL_NAMES)[number];

/** 地形雕刻模式 */
export const TERRAIN_MODES = ['raise', 'lower', 'flatten', 'smooth'] as const;
export type TerrainMode = (typeof TERRAIN_MODES)[number];

/** 分类浮层：Build / Items / Nature / Paint */
export const EDITOR_CATEGORIES = ['build', 'items', 'nature', 'paint'] as const;
export type EditorCategory = (typeof EDITOR_CATEGORIES)[number];

/** Build 分类下的建筑体系切换（分段控件：现代建筑 / 古代建筑） */
export const BUILD_STYLES = ['modern', 'ancient'] as const;
export type BuildStyle = (typeof BUILD_STYLES)[number];

/** 花草种类 */
export const FLORA_TYPES = ['grass', 'flower'] as const;
export type FloraType = (typeof FLORA_TYPES)[number];

/** 可自定义贴图的地面种类：基础地面 / 路面 / 水面 */
export const GROUND_TEX_KINDS = ['ground', 'road', 'water'] as const;
export type GroundTexKind = (typeof GROUND_TEX_KINDS)[number];

export const GROUND_TEX_LABELS: Record<GroundTexKind, string> = {
  ground: '基础地面',
  road: '路面',
  water: '水面',
};
