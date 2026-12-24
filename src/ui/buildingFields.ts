/**
 * 古建参数面板的字段表（Inspector · 古建 分支的声明式数据源）
 * ---------------------------------------------------------------------------
 * 覆盖 BData 的全部字段（与 DEFAULT_BDATA 的 key 集合一一对应，单测断言无遗漏 / 无重复）：
 *   number → 滑块行（RangeRow 外观：slider + 右侧数值）
 *   select → 下拉行
 *   bool   → 勾选行
 *   text   → 文本输入行
 *   triple → 三个并排数值输入（dg_scale / roof_qiao_point）
 *   color  → 色板（tile_color / tile_alt_color，索引对应 TILE_COLORS）
 *
 * 单位、量程、步进沿用 building-main 的字段语义（ParamPanel / docs/00 规格表）；
 * 外观由 BuildingEditor.tsx 按 pascal-editor Inspector 的控件语言渲染。
 * 定位类字段（名称 / 位置 / 朝向 / 楼层）与预设选择不属于 BData，由面板单独渲染。
 */
import type { BData } from '../building/core/spec';
import { TILE_COLORS } from '../building/scene/tile-geo';

export type NumberFieldKey = {
  [K in keyof BData]: BData[K] extends number ? K : never;
}[keyof BData];
export type BoolFieldKey = {
  [K in keyof BData]: BData[K] extends boolean ? K : never;
}[keyof BData];
export type TextFieldKey = {
  [K in keyof BData]: BData[K] extends string ? K : never;
}[keyof BData];
export type TripleFieldKey = 'dg_scale' | 'roof_qiao_point';

export interface NumberField {
  kind: 'number';
  key: NumberFieldKey;
  label: string;
  min: number;
  max: number;
  step: number;
  /** 显示单位 / 换算（如 DK 按 mm 显示：unit 'mm', scale 1000） */
  unit?: string;
  scale?: number;
  /** 覆盖显示小数位（默认按 step 推导） */
  decimals?: number;
  note?: string;
  /** 动态上限：收山受 shoushanLimit 约束，滑块与提交值都夹在该上限内 */
  dynamicMax?: 'shoushan';
  /** 组合预设下禁止编辑（柱网是拼接实测值） */
  comboLocks?: boolean;
}

export interface SelectField {
  kind: 'select';
  key: keyof BData;
  label: string;
  options: readonly { value: string | number; label: string }[];
  note?: string;
  /** 值按数字存储（roof_style / dg_style 等），否则按字符串 */
  numeric?: boolean;
  comboLocks?: boolean;
}

export interface BoolField {
  kind: 'bool';
  key: BoolFieldKey;
  label: string;
  note?: string;
}

export interface TextField {
  kind: 'text';
  key: TextFieldKey;
  label: string;
  placeholder?: string;
  note?: string;
  comboLocks?: boolean;
}

export interface TripleField {
  kind: 'triple';
  key: TripleFieldKey;
  label: string;
  min: number;
  max: number;
  step: number;
  unit?: string;
  nullable?: boolean;
  note?: string;
}

export interface ColorField {
  kind: 'color';
  key: 'tile_color' | 'tile_alt_color';
  label: string;
  palette: readonly string[];
  note?: string;
}

/**
 * 只读展示字段（仍登记在字段表里，保证 71 个 BData 字段全覆盖）：
 *  · source 'derived'：DK / 缩放预乘派生量，随源字段联动刷新，不可直接拖；
 *  · source 'preset'：组合类型 / 模板名，由预设下拉整体控制。
 */
export interface ReadonlyField {
  kind: 'readonly';
  key: keyof BData;
  label: string;
  unit?: string;
  decimals?: number;
  source: 'derived' | 'preset';
  note?: string;
}

export type BuildingField =
  NumberField | SelectField | BoolField | TextField | TripleField | ColorField | ReadonlyField;

export interface BuildingGroup {
  id: string;
  title: string;
  fields: readonly BuildingField[];
}

/** 瓦色 / 剪边色色板（索引即 tile_color / tile_alt_color 的取值，与 tile-geo 一致） */
export const TILE_COLOR_NAMES: readonly string[] = ['黄琉璃', '绿琉璃', '青灰', '蓝琉璃', '紫琉璃'];

const ROOF_STYLE_OPTIONS = [
  { value: 1, label: '庑殿' },
  { value: 2, label: '歇山' },
  { value: 3, label: '悬山' },
  { value: 4, label: '硬山' },
  { value: 5, label: '盝顶' },
  { value: 6, label: '悬山卷棚' },
  { value: 7, label: '硬山卷棚' },
  { value: 8, label: '歇山卷棚顶' },
  { value: 9, label: '平坐' },
];

const DG_STYLE_OPTIONS = [
  { value: 0, label: '一斗三升' },
  { value: 1, label: '斗口单昂' },
  { value: 2, label: '单翘单昂' },
  { value: 3, label: '斗口重昂' },
  { value: 4, label: '单翘重昂' },
  { value: 5, label: '宋·四铺作' },
];

const STEP_SIDE_OPTIONS = [
  { value: 'none', label: '无' },
  { value: 'front', label: '南（前檐）' },
  { value: 'front_back', label: '南北' },
  { value: 'east_west', label: '东西' },
  { value: 'all', label: '四周' },
  { value: 'custom', label: '自定义（点选）' },
];

const STEP_SPAN_OPTIONS = [
  { value: 'center', label: '明间一座' },
  { value: 'each', label: '每间一座' },
];

const HALLWAY_SIDE_OPTIONS = [
  { value: 'none', label: '无' },
  { value: 'front', label: '前廊（南）' },
  { value: 'back', label: '后廊（北）' },
  { value: 'front_back', label: '前后廊' },
  { value: 'east_west', label: '两山廊（左右）' },
  { value: 'all', label: '周围廊' },
];

const JUZHE_OPTIONS = [
  { value: 0, label: '默认（梁思成系数）' },
  { value: 1, label: '陡峭（亭子）' },
  { value: 2, label: '平缓（则例推荐）' },
  { value: 3, label: '按屋架高反解' },
];

const PAINT_STYLE_OPTIONS = [
  { value: 0, label: '清式' },
  { value: 1, label: '仿宋' },
  { value: 2, label: '宋式' },
  { value: 3, label: '仿宋（简）' },
];

export const COMBO_TYPE_OPTIONS = [
  { value: 'combo_main', label: '主体（combo_main）' },
  { value: 'combo_double_eave', label: '重檐层（combo_double_eave）' },
  { value: 'combo_multi_floor', label: '楼阁层（combo_multi_floor）' },
  { value: 'combo_pingzuo', label: '平坐（combo_pingzuo）' },
  { value: 'combo_terrace', label: '月台（combo_terrace）' },
  { value: 'combo_octagon', label: '八角（combo_octagon）' },
  { value: 'combo_loggia', label: '廊（combo_loggia）' },
];

/**
 * 参数分组（按编辑语义排列；每组可在 Inspector 内折叠）。
 * 注意：`preset` / `placement` 组在面板里还会额外渲染预设下拉与位姿行（非 BData 字段）。
 */
export const BUILDING_GROUPS: readonly BuildingGroup[] = [
  {
    id: 'placement',
    title: '定位',
    fields: [],
  },
  {
    id: 'preset',
    title: '组合与预设',
    fields: [
      {
        kind: 'readonly',
        key: 'combo_type',
        label: '组合类型',
        source: 'preset',
        note: '由预设控制：源码按组合类型裁掉不参与的构件（如月台只出台明、平坐层不出台明）',
      },
      {
        kind: 'number',
        key: 'combo_floor_height',
        label: '组合层高',
        min: 0,
        max: 8,
        step: 0.05,
        unit: 'm',
      },
      { kind: 'bool', key: 'use_terrace', label: '月台', note: '只有台基的「空台」' },
      { kind: 'bool', key: 'use_balcony_railing', label: '平坐栏杆', note: '平坐层是否做栏杆' },
      { kind: 'bool', key: 'is_4_sides', label: '四坡同构', note: '八坡 / 四坡对称标记' },
      {
        kind: 'select',
        key: 'paint_style',
        label: '彩画样式',
        options: PAINT_STYLE_OPTIONS,
        numeric: true,
        note: '1 / 3 = 仿宋：不做霸王拳、雪花钉、彩画山花',
      },
      {
        kind: 'readonly',
        key: 'template_name',
        label: '模板名',
        source: 'preset',
        note: '由预设控制：部分 spec 依模板名区分做法（如王家圆）',
      },
    ],
  },
  {
    id: 'modulus',
    title: '模数与尺度',
    fields: [
      {
        kind: 'number',
        key: 'DK',
        label: '斗口',
        min: 0.04,
        max: 0.12,
        step: 0.001,
        unit: 'mm',
        scale: 1000,
        note: '斗口模数（按毫米显示，存米）',
      },
      {
        kind: 'number',
        key: 'dk_scale',
        label: '斗口放大',
        min: 0.5,
        max: 2.5,
        step: 0.01,
        note: '平坐层等处按比例放大斗口',
      },
      {
        kind: 'number',
        key: 'pillar_diameter',
        label: '柱径',
        min: 0.2,
        max: 0.7,
        step: 0.01,
        unit: 'm',
      },
      {
        kind: 'number',
        key: 'pillar_height',
        label: '柱高',
        min: 2,
        max: 7,
        step: 0.05,
        unit: 'm',
      },
      {
        kind: 'number',
        key: 'pillar_insert',
        label: '柱插入',
        min: -2,
        max: 0,
        step: 0.05,
        unit: 'm',
        note: '楼阁插柱（负值）',
        comboLocks: true,
      },
    ],
  },
  {
    id: 'platform',
    title: '台基、踏跺与廊',
    fields: [
      {
        kind: 'number',
        key: 'platform_height',
        label: '台明高',
        min: 0,
        max: 1.5,
        step: 0.05,
        unit: 'm',
      },
      {
        kind: 'number',
        key: 'platform_extend',
        label: '台明出',
        min: 0.2,
        max: 2,
        step: 0.05,
        unit: 'm',
      },
      {
        kind: 'select',
        key: 'step_side',
        label: '踏跺位置',
        options: STEP_SIDE_OPTIONS,
        note: 'custom = 逐间点选，表由 step_list 决定',
      },
      {
        kind: 'select',
        key: 'step_span',
        label: '踏跺分布',
        options: STEP_SPAN_OPTIONS,
      },
      {
        kind: 'number',
        key: 'step_width',
        label: '踏跺宽',
        min: 0.3,
        max: 1,
        step: 0.05,
        note: '占开间比例',
      },
      {
        kind: 'text',
        key: 'step_list',
        label: '踏跺表',
        placeholder: '1/0#2/0,',
        note: '每项是一对相邻柱位 ID（如 1/0#2/0）；custom 时以表为准',
      },
      {
        kind: 'select',
        key: 'hallway_side',
        label: '廊',
        options: HALLWAY_SIDE_OPTIONS,
        note: '哪一面出廊；决定金柱升高与廊间构件位置',
      },
      {
        kind: 'bool',
        key: 'use_hallway',
        label: '做廊步架',
        note: '派生布尔：hallway_side !== none；打开会补成周围廊',
      },
    ],
  },
  {
    id: 'grid',
    title: '柱网（面阔 / 进深）',
    fields: [
      {
        kind: 'number',
        key: 'x_rooms',
        label: '面阔间数',
        min: 1,
        max: 9,
        step: 1,
        unit: '间',
        note: '常用奇数档 1 / 3 / 5 / 7 / 9',
        comboLocks: true,
      },
      {
        kind: 'number',
        key: 'x_1',
        label: '明间',
        min: 1.2,
        max: 6,
        step: 0.05,
        unit: 'm',
        comboLocks: true,
      },
      {
        kind: 'number',
        key: 'x_2',
        label: '次间',
        min: 1,
        max: 5,
        step: 0.05,
        unit: 'm',
        comboLocks: true,
      },
      {
        kind: 'number',
        key: 'x_3',
        label: '梢间',
        min: 1,
        max: 6,
        step: 0.05,
        unit: 'm',
        comboLocks: true,
      },
      {
        kind: 'number',
        key: 'x_4',
        label: '尽间',
        min: 1,
        max: 5,
        step: 0.05,
        unit: 'm',
        comboLocks: true,
      },
      {
        kind: 'number',
        key: 'y_rooms',
        label: '进深间数',
        min: 1,
        max: 9,
        step: 1,
        unit: '间',
        comboLocks: true,
      },
      {
        kind: 'number',
        key: 'y_1',
        label: '进深明间',
        min: 1,
        max: 5,
        step: 0.05,
        unit: 'm',
        comboLocks: true,
      },
      {
        kind: 'number',
        key: 'y_2',
        label: '进深次间',
        min: 0.8,
        max: 4,
        step: 0.05,
        unit: 'm',
        comboLocks: true,
      },
      {
        kind: 'number',
        key: 'y_3',
        label: '进深梢间',
        min: 0.8,
        max: 4,
        step: 0.05,
        unit: 'm',
        comboLocks: true,
      },
      {
        kind: 'text',
        key: 'pillar_net',
        label: '柱位表',
        placeholder: 'auto / pillar_hide / 0/0,0/1,…',
        note: 'auto = 按柱网满布；pillar_hide = 全部预留；也可显式列柱位',
      },
    ],
  },
  {
    id: 'dougong',
    title: '斗栱',
    fields: [
      { kind: 'bool', key: 'use_dg', label: '用斗栱' },
      { kind: 'bool', key: 'use_pingbanfang', label: '平板枋', note: '柱高 +2DK' },
      {
        kind: 'select',
        key: 'dg_style',
        label: '斗栱做法',
        options: DG_STYLE_OPTIONS,
        numeric: true,
        note: '改档会回写 dg_height / dg_extend',
      },
      {
        kind: 'triple',
        key: 'dg_scale',
        label: '斗栱缩放',
        min: 0.4,
        max: 1.6,
        step: 0.01,
        note: 'x 出跳 / y 面阔 / z 高度；改动会回写 dg_height / dg_extend',
      },
      {
        kind: 'readonly',
        key: 'dg_height',
        label: '斗栱层高',
        unit: 'm',
        decimals: 4,
        source: 'derived',
        note: '派生量：斗栱档位高 × dg_scale.z，随 dg_style / dg_scale 联动刷新',
      },
      {
        kind: 'readonly',
        key: 'dg_extend',
        label: '斗栱出跳',
        unit: 'm',
        decimals: 4,
        source: 'derived',
        note: '派生量：斗栱档位出挑 × dg_scale.x，随 dg_style / dg_scale 联动刷新',
      },
      {
        kind: 'number',
        key: 'dg_gap',
        label: '攒当',
        min: 0.2,
        max: 1.5,
        step: 0.02,
        unit: 'm',
        note: '斗栱间距（名义值）',
      },
      { kind: 'bool', key: 'dg_withbeam', label: '斗栱带梁', note: '金桁垫板' },
    ],
  },
  {
    id: 'roof',
    title: '屋顶与举架',
    fields: [
      {
        kind: 'select',
        key: 'roof_style',
        label: '屋顶形式',
        options: ROOF_STYLE_OPTIONS,
        numeric: true,
        note: '平坐是楼阁平台层，需开斗栱且出跳 > 0',
      },
      {
        kind: 'number',
        key: 'roof_height',
        label: '举高',
        min: 0.5,
        max: 8,
        step: 0.1,
        unit: 'm',
        note: '正心桁 → 脊桁的垂直高度（juzhe=3 时按它反解）',
      },
      {
        kind: 'select',
        key: 'juzhe',
        label: '举折系数',
        options: JUZHE_OPTIONS,
        numeric: true,
        note: '举折枚举：默认 / 陡峭 / 平缓 / 按屋架高反解',
      },
      {
        kind: 'number',
        key: 'juzhe_var',
        label: '举架递变',
        min: 0,
        max: 0.3,
        step: 0.01,
      },
      {
        kind: 'number',
        key: 'chong',
        label: '出冲',
        min: 0,
        max: 8,
        step: 0.1,
        note: '单位：椽径倍数',
      },
      {
        kind: 'number',
        key: 'qiqiao',
        label: '起翘',
        min: 0,
        max: 8,
        step: 0.1,
        note: '单位：椽径倍数',
      },
      {
        kind: 'number',
        key: 'shengqi',
        label: '生起',
        min: 0,
        max: 4,
        step: 1,
        note: '单位：椽径倍数',
      },
      {
        kind: 'number',
        key: 'tuishan',
        label: '推山系数',
        min: 0.5,
        max: 1.5,
        step: 0.05,
        note: '1.0 = 不推山；0.9 为常见做法',
      },
      {
        kind: 'number',
        key: 'shoushan',
        label: '收山',
        min: 0,
        max: 3,
        step: 0.05,
        unit: 'm',
        dynamicMax: 'shoushan',
        note: '歇山山花内收（米）；滑块上限按步架自动夹取（clampShoushan）',
      },
      {
        kind: 'number',
        key: 'rafter_count',
        label: '架数基数',
        min: 2,
        max: 14,
        step: 2,
        note: '实际架数 = 值 ÷ 2',
      },
      {
        kind: 'number',
        key: 'luding_rafterspan',
        label: '檐步架总长',
        min: 1,
        max: 12,
        step: 0.1,
        unit: 'm',
        note: '仅盝顶 / 重檐下檐',
      },
      {
        kind: 'number',
        key: 'liangtou',
        label: '梁头',
        min: 0,
        max: 1,
        step: 0.05,
        note: '仔角梁伸出比例',
      },
      { kind: 'bool', key: 'use_flyrafter', label: '飞椽', note: '关掉只剩檐椽' },
      { kind: 'bool', key: 'use_wangban', label: '望板', note: '椽望层基层板' },
      { kind: 'bool', key: 'use_smallfang', label: '小枋', note: '小额枋 / 垫板' },
      { kind: 'bool', key: 'use_pie', label: '撇椽', note: '翼角椽排布' },
      { kind: 'bool', key: 'use_double_eave', label: '重檐' },
      {
        kind: 'triple',
        key: 'roof_qiao_point',
        label: '起翘参考点',
        min: -10,
        max: 10,
        step: 0.01,
        nullable: true,
        note: '翼角起翘参考点（局部坐标，米）；无翼角屋顶为空',
      },
    ],
  },
  {
    id: 'tile',
    title: '瓦作',
    fields: [
      { kind: 'number', key: 'tile_scale', label: '瓦作缩放', min: 0.5, max: 2, step: 0.01 },
      {
        kind: 'readonly',
        key: 'tile_width',
        label: '瓦宽',
        unit: 'm',
        decimals: 6,
        source: 'derived',
        note: '派生量：滴水瓦资产宽 × (DK / 0.08) × tile_scale，随 DK / tile_scale 联动刷新',
      },
      {
        kind: 'readonly',
        key: 'tile_width_real',
        label: '瓦宽（实）',
        unit: 'm',
        decimals: 6,
        source: 'derived',
        note: '派生量：瓦垄网格实测宽，随 DK / tile_scale 等比刷新（0 时按檐步均分）',
      },
      {
        kind: 'readonly',
        key: 'tile_length',
        label: '瓦长',
        unit: 'm',
        decimals: 6,
        source: 'derived',
        note: '派生量：筒瓦资产长 × (DK / 0.08) × tile_scale，随 DK / tile_scale 联动刷新',
      },
      {
        kind: 'color',
        key: 'tile_color',
        label: '瓦色',
        palette: TILE_COLORS,
        note: '板瓦 / 筒瓦 / 瓦当 / 滴水色（0 号黄琉璃保留资产原色）',
      },
      {
        kind: 'color',
        key: 'tile_alt_color',
        label: '剪边色',
        palette: TILE_COLORS,
        note: '脊件 / 跑兽 / 螭吻 / 滴水勾头色',
      },
      {
        kind: 'number',
        key: 'paoshou_count',
        label: '跑兽数',
        min: 0,
        max: 20,
        step: 1,
        unit: '件',
      },
    ],
  },
  {
    id: 'visibility',
    title: '显示开关',
    fields: [
      { kind: 'bool', key: 'is_showPlatform', label: '台明', note: '关掉不出台基与踏跺' },
      { kind: 'bool', key: 'is_showPillars', label: '柱网', note: '同时决定额枋 / 雀替 / 霸王拳' },
      { kind: 'bool', key: 'is_showDougong', label: '斗栱' },
      { kind: 'bool', key: 'is_showBeam', label: '梁架', note: '梁 / 枋 / 上层梁架' },
      { kind: 'bool', key: 'is_showRafter', label: '椽', note: '椽 / 檩 / 望板' },
      { kind: 'bool', key: 'is_showTiles', label: '瓦面', note: '瓦 / 屋脊；开启时强制拉起椽望' },
      { kind: 'bool', key: 'is_showBalcony', label: '平坐栏杆' },
      { kind: 'bool', key: 'is_showWalls', label: '墙体' },
    ],
  },
];

/** 全部 BData 字段的 key（供测试断言覆盖完整性：含只读派生 / 预设控制字段） */
export function buildingSchemaKeys(): string[] {
  const keys: string[] = [];
  for (const group of BUILDING_GROUPS) {
    for (const field of group.fields) keys.push(field.key);
  }
  return keys;
}

/** 可直接编辑的字段 key（不含只读派生量 / 预设控制字段） */
export function buildingEditableKeys(): string[] {
  const keys: string[] = [];
  for (const group of BUILDING_GROUPS) {
    for (const field of group.fields) {
      if (field.kind !== 'readonly') keys.push(field.key);
    }
  }
  return keys;
}

/** 只读字段 key（派生量 + 预设控制字段） */
export function buildingReadonlyKeys(): string[] {
  const keys: string[] = [];
  for (const group of BUILDING_GROUPS) {
    for (const field of group.fields) {
      if (field.kind === 'readonly') keys.push(field.key);
    }
  }
  return keys;
}
