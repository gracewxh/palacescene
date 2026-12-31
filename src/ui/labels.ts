/**
 * 界面文案与色板常量（沿用原版下拉选项 / 色块取值）。
 * 纯常量模块，不包含组件，避免影响 react-refresh 的组件导出检查。
 */
import type {
  BuildStyle,
  DoorStyle,
  DoorType,
  EditorCategory,
  PillarType,
  RailingStyle,
  RoofMaterialId,
  RoofType,
  StairStyle,
  ToolName,
  WindowStyle,
  WindowType,
} from '../types';

export const WINDOW_TYPE_LABELS: Record<WindowType, string> = {
  fixed: '固定窗',
  casement: '平开窗',
  awning: '上悬窗',
  sliding: '推拉窗',
  hung: '单悬窗',
  'double-hung': '双悬窗',
  louvered: '百叶窗',
  opening: '无框洞口',
};

export const WINDOW_STYLE_LABELS: Record<WindowStyle, string> = {
  single: '单格',
  grid: '田字格',
  transom: '横楣',
  bands: '横条带',
  'tall-grid': '高格',
};

export const DOOR_TYPE_LABELS: Record<DoorType, string> = {
  hinged: '单扇平开',
  double: '双扇平开',
  french: '法式双开（玻璃）',
  sliding: '推拉门',
  pocket: '口袋门（滑入墙内）',
  barn: '谷仓门（外挂滑轨）',
  folding: '折叠门',
};

export const DOOR_STYLE_LABELS: Record<DoorStyle, string> = {
  panel: '嵌板',
  glass: '玻璃',
  'six-panel': '六嵌板',
  shaker: 'Shaker',
  'half-louvered': '半百叶',
  modern: '现代简约',
};

export const STAIR_STYLE_LABELS: Record<StairStyle, string> = {
  straight: '直跑',
  L: 'L 型（直跑 + 平台 + 转折）',
};

export const RAILING_STYLE_LABELS: Record<RailingStyle, string> = {
  rail: '横杆',
  glass: '玻璃',
  slat: '竖条',
};

export const PILLAR_TYPE_LABELS: Record<PillarType, string> = {
  square: '方柱',
  round: '圆柱',
};

/** 墙面 / 楼板预设（与 PaintTool 预设 id 对应） */
export const MATERIAL_PRESET_OPTIONS: ReadonlyArray<{ id: string; label: string }> = [
  { id: 'plaster', label: '灰泥' },
  { id: 'brick', label: '红砖' },
  { id: 'wood', label: '木板' },
  { id: 'stone', label: '石材' },
  { id: 'grass', label: '草地' },
];

export const ROOF_MATERIAL_OPTIONS: ReadonlyArray<{
  id: RoofMaterialId;
  label: string;
  css: string;
}> = [
  { id: 'tile', label: '青瓦', css: 'linear-gradient(180deg,#596166,#3f464b)' },
  { id: 'tile_red', label: '红瓦', css: 'linear-gradient(180deg,#b4675a,#8a4538)' },
  { id: 'thatch', label: '草顶', css: 'linear-gradient(180deg,#c2a468,#8f7442)' },
  { id: 'slate', label: '石板', css: 'linear-gradient(180deg,#5e6a74,#3c454d)' },
];

export const ROOF_TYPE_EN: Record<RoofType, string> = {
  gable: 'Gable',
  shed: 'Shed',
  hip: 'Hip',
  gable_hip: 'Xieshan',
  pyramid: 'Pyramid',
};

/** 色块（值统一为 #rrggbb 字符串，写入场景时转成 0xRRGGBB 数字） */
export const WINDOW_COLORS = ['#4b4b4b', '#8a7f6a', '#c9c0b0', '#2a2a2a'] as const;
export const DOOR_COLORS = ['#4b4b4b', '#8a7f6a', '#c9c0b0', '#2a2a2a'] as const;
export const STAIR_TREAD_COLORS = ['#c0b8b0', '#e8e2d8', '#8a7f6a', '#6a5a4a', '#3a3a3a'] as const;
export const STAIR_BODY_COLORS = ['#a8a09a', '#c9c6be', '#8a8f98', '#5a4a3a', '#2a2a2a'] as const;
export const STAIR_RAILING_COLORS = [
  '#3a3a3a',
  '#4b4b4b',
  '#8a7f6a',
  '#c9c6be',
  '#e8e2d8',
] as const;
export const RAILING_COLORS = ['#4b4b4b', '#2a2a2a', '#c9c6be', '#8a7f6a'] as const;
export const PILLAR_COLORS = ['#dedbd3', '#c9c0b0', '#4b4b4b', '#2a2a2a'] as const;
export const SURFACE_COLORS = [
  '#dedbd3',
  '#c9c0b0',
  '#8a8f98',
  '#6a5a4a',
  '#3a3a3a',
  '#e8e2d8',
] as const;
export const PAINT_COLOR_SWATCHES = [
  '#dedbd3',
  '#c9c0b0',
  '#8a8f98',
  '#6a5a4a',
  '#3a3a3a',
  '#e8e2d8',
] as const;

/** '#rrggbb' → 0xRRGGBB */
export function hexToNumber(hex: string): number {
  const m = /^#?([0-9a-fA-F]{6})$/.exec(hex.trim());
  return m ? parseInt(m[1], 16) : 0xdedbd3;
}

/** 0xRRGGBB → '#rrggbb'（用于判断当前色块是否选中 / 回填取色器） */
export function numberToHex(value: number | string | null | undefined): string | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return `#${Math.max(0, Math.min(0xffffff, Math.round(value)))
      .toString(16)
      .padStart(6, '0')}`;
  }
  if (typeof value === 'string') {
    const m = /^#?([0-9a-fA-F]{6})$/.exec(value.trim());
    if (m) return `#${m[1].toLowerCase()}`;
  }
  return null;
}

/** 分类面板中的工具项 */
export interface CategoryToolItem {
  tool: ToolName;
  label: string;
  en: string;
  title: string;
}

export const BUILD_TOOL_ITEMS: readonly CategoryToolItem[] = [
  { tool: 'terrain', label: '地形', en: 'Terrain', title: '地形雕刻：抬高 / 下压 / 平整 / 平滑' },
  { tool: 'path_paint', label: '绘制地形', en: 'Paint', title: '地面绘制：铺路 / 挖河 / 擦除' },
  { tool: 'wall', label: '建墙', en: 'Wall', title: '建墙：矩形 / 多边形 / 直墙 / 圆弧' },
  { tool: 'window', label: '开窗', en: 'Window', title: '在墙上点击开窗' },
  { tool: 'door', label: '门', en: 'Door', title: '在墙上点击放门' },
  { tool: 'stair', label: '楼梯', en: 'Stair', title: '放置楼梯（直跑 / L 型）' },
  { tool: 'railing', label: '栏杆', en: 'Railing', title: '沿两点放置栏杆' },
  { tool: 'pillar', label: '支柱', en: 'Pillar', title: '放置方柱 / 圆柱' },
  { tool: 'truss', label: '屋架', en: 'Rafters', title: '放置露明屋架（抬梁式）' },
  { tool: 'roof', label: '屋顶', en: 'Roof', title: '放置屋顶（5 种形式）' },
  {
    tool: 'building',
    label: '古建',
    en: 'Building',
    title: '放置古建（点击地面，右侧 Inspector 调参数）',
  },
  {
    tool: 'building_decor',
    label: '古建装修',
    en: 'Decor',
    title: '古建装修：点一根额枋或依次点两根相邻柱子，添加门 / 窗 / 墙 / 栏杆',
  },
  {
    tool: 'building_step',
    label: '古建踏跺',
    en: 'Steps',
    title: '古建踏跺：点一根额枋或依次点两根相邻檐柱，在开间中间增删踏跺（再点删除）',
  },
  {
    tool: 'pool',
    label: '人工湖',
    en: 'Artificial Lake',
    title: '湿地湖泊：自动切到地形下压笔刷，雕出真实湖盆后点「完成湖泊」铺泥滩湿地、芦苇与 Pascal 湖水',
  },
];

export const NATURE_TOOL_ITEMS: readonly CategoryToolItem[] = [
  { tool: 'tree', label: '树', en: 'Tree', title: '种树（支持导入本地 .glb）' },
  { tool: 'flower', label: '花', en: 'Flower', title: '种花（支持导入本地 .glb）' },
  { tool: 'grass', label: '草', en: 'Grass', title: '种草（支持导入本地 .glb）' },
  {
    tool: 'pond',
    label: '天然湖',
    en: 'Natural Lake',
    title: 'Pascal 天然湖：点击洼地按盆地蓄水，右侧调水位 / 水质 / 水草 / 睡莲锦鲤',
  },
  {
    tool: 'river',
    label: '河流',
    en: 'River',
    title: '冰川河谷河流：自动切到地形雕刻工具，雕出河道后点「完成河流」铺卵石与河水；不含程序随机高度场与山体',
  },
];

/** 各分类归属的工具（用于 Dock 分类按钮的高亮 / 顶部分类判断） */
export const CATEGORY_TOOLS: Record<EditorCategory, readonly ToolName[]> = {
  build: BUILD_TOOL_ITEMS.map((item) => item.tool),
  items: ['item'],
  nature: ['tree', 'flower', 'grass', 'pond', 'river'],
  paint: ['paint'],
};

export const CATEGORY_LABELS: Record<EditorCategory, string> = {
  build: 'Build',
  items: 'Items',
  nature: 'Nature',
  paint: 'Paint',
};

/** Build 分类的分段控件选项（仿 Pascal 的 Regular / Isolated painting） */
export const BUILD_STYLE_OPTIONS: ReadonlyArray<{
  value: BuildStyle;
  label: string;
  title: string;
}> = [
  { value: 'modern', label: '现代建筑', title: '现代建筑：建墙 / 开窗 / 门 / 楼梯 / 屋顶等构件' },
  { value: 'ancient', label: '古代建筑', title: '古代建筑：古建 / 古建装修 / 古建踏跺' },
];

const BUILD_SITE_TOOLS: ReadonlySet<ToolName> = new Set(['terrain', 'path_paint', 'pool']);
const BUILD_ANCIENT_TOOLS: ReadonlySet<ToolName> = new Set([
  'building',
  'building_decor',
  'building_step',
]);

/** 按当前建筑体系筛选 Build 工具：场地工具（地形 / 绘制地形）两种体系都保留 */
export const BUILD_STYLE_TOOLS: Record<BuildStyle, readonly CategoryToolItem[]> = {
  modern: BUILD_TOOL_ITEMS.filter((item) => !BUILD_ANCIENT_TOOLS.has(item.tool)),
  ancient: BUILD_TOOL_ITEMS.filter(
    (item) => BUILD_SITE_TOOLS.has(item.tool) || BUILD_ANCIENT_TOOLS.has(item.tool),
  ),
};
