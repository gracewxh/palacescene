/**
 * bData —— 与 Blender 端 `ACA_data_obj` 一一对应的参数快照（纯数据，无 three 依赖）
 * ---------------------------------------------------------------------------
 * 事实来源：`docs/data/golden/samples/*.json` 的 `bdata` 字段
 *           （由 `scripts/blender/aca_golden.py` 从真实对象的 ACA_data 导出，
 *            共 75 个字段；三间悬山为最简完整样本）
 *
 * 设计约定
 *  1. 字段名与 Blender 侧**完全一致**，不做 camelCase 化 —— 便于用黄金库逐字段 diff，
 *     也避免「同名字段含义漂移」。
 *  2. 单位：除 `*_rooms` / `*_style` 等计数与枚举外，**全部为米**。
 *     Blender 侧以斗口为单位存储然后乘 DK，这里已按 bData 实际值（米）落库。
 *  3. 派生量（如 `dg_height` / `dg_extend` / `tile_width`）在这里**保留原值**：
 *     它们由 `dg_scale` / `tile_scale` 缩放得来，Blender 不会自动重算，
 *     所以本层也不重算（见 `core/spec/dougong.ts` 的说明）。
 */

/** 举折系数档位（ui 枚举，data.py:867） */
export type JuZhe = 0 | 1 | 2 | 3;

/** 踏跺朝向（`custom` = 逐间点选，见 step.ts） */
export type StepSide = 'none' | 'front' | 'front_back' | 'east_west' | 'all' | 'custom';
/** 踏跺分布：明间单座 / 每间一座 */
export type StepSpan = 'center' | 'each';

export const STEP_SIDE_OPTIONS: StepSide[] = [
  'none',
  'front',
  'front_back',
  'east_west',
  'all',
  'custom',
];
export const STEP_SPAN_OPTIONS: StepSpan[] = ['center', 'each'];

/**
 * 廊的分布（本层扩展）。
 *
 * `'all'` = 源码语义（内圈金柱全升，与 golden 四个廊步样本一致）；
 * 其余档位只升对应面的金柱（前后档看 y=1 / y=y_rooms−1，两山档看 x=1 / x=x_rooms−1）。
 */
export type HallwaySide = 'none' | 'front' | 'back' | 'front_back' | 'east_west' | 'all';

export const HALLWAY_SIDE_OPTIONS: HallwaySide[] = [
  'none',
  'front',
  'back',
  'front_back',
  'east_west',
  'all',
];

/** 屋顶类型（ui 枚举 roof_style，取值与源码 const.py 一致） */
export const ROOF_STYLE = {
  WUDIAN: 1, // ROOF_WUDIAN 庑殿
  XIESHAN: 2, // ROOF_XIESHAN 歇山
  XUANSHAN: 3, // ROOF_XUANSHAN 悬山
  YINGSHAN: 4, // ROOF_YINGSHAN 硬山
  /**
   * 5 = 源码 `ROOF_LUDING` 盝顶：一圈四坡下檐 + 平顶围脊。
   * 重檐 / 楼阁的下檐用的是同一套几何（`luding_rafterspan` 就是盝顶檐步架宽），
   * 所以预设里的「下檐」实例也取 5。UI 曾按用途误标为「重檐腰檐」。
   */
  LUDING: 5,
  /** 6 = 源码 `ROOF_XUANSHAN_JUANPENG` 悬山卷棚（前后坡在 ±6DK 收头，无正脊） */
  XUANSHAN_JUANPENG: 6,
  YINGSHAN_JUANPENG: 7, // ROOF_YINGSHAN_JUANPENG 硬山卷棚
  XIESHAN_JUANPENG: 8, // ROOF_XIESHAN_JUANPENG 歇山卷棚
  /**
   * 9 = 源码 `ROOF_BALCONY` 平坐：楼阁腰部的平台层（柱网 + 平坐斗栱 + 楼板 + 栏杆），
   * 不是独立屋顶。源码 build.py 另走 buildBalcony.py，本工程已复刻楼板 / 挂檐板 /
   * 地栿 / 栏杆（`spec/balcony.ts`，栏杆 24/24 副与 golden 对账，见 docs/51）。
   */
  BALCONY: 9,
} as const;

/** 有翼角（需要出冲/起翘、山面走推山或收山）的屋顶 */
export const isHipRoof = (roofStyle: number) =>
  roofStyle === ROOF_STYLE.WUDIAN || roofStyle === ROOF_STYLE.XIESHAN;

/** 无翼角（悬山 / 硬山 / 卷棚）—— 山面没有 `roof_qiao_point` */
export const isGableRoof = (roofStyle: number) =>
  roofStyle === ROOF_STYLE.XUANSHAN ||
  roofStyle === ROOF_STYLE.YINGSHAN ||
  roofStyle === ROOF_STYLE.XUANSHAN_JUANPENG;

/**
 * 卷棚族（前后坡在 ±6DK 收头，脊部两根平行檩，无正脊）
 *
 * 实测：`roof_style ∈ {6,7,8}` 三个值都吃「步架 = (half_y − 6DK)/n」这条规则。
 *  · 6 = 悬山卷棚（源码 `ROOF_XUANSHAN_JUANPENG`；垂花门 / 回廊）
 *  · 7 = 硬山卷棚（硬山卷棚，实测步架 1.04 = (2.464−0.384)/2）
 *  · 8 = 歇山卷棚（源码 `ROOF_XIESHAN_JUANPENG`；三卷勾连搭的三个单体用的就是它）
 *
 * ⚠ 8 既不是「勾连搭」也不是悬山族：它的山面照样收山、翼角、角梁，
 *   檩条出挑取 `dg_extend`（同歇山），只是举架走卷棚规则。曾因误标「卷棚勾连搭」
 *   让它走了悬山通长 + 檐椽从正心桁起，导致挑檐桁短 6DK、檐椽多一件、翼角椽只剩 4 根。
 */
export const isJuanpeng = (roofStyle: number) =>
  roofStyle === 6 || roofStyle === 7 || roofStyle === 8;

export interface BData {
  // ---------- 模数 ----------
  DK: number;
  dk_scale: number;
  pillar_diameter: number;
  pillar_height: number;
  pillar_insert: number;
  platform_height: number;
  platform_extend: number;

  // ---------- 柱网（开间 / 进深） ----------
  x_rooms: number;
  y_rooms: number;
  x_1: number;
  x_2: number;
  x_3: number;
  x_4: number;
  y_1: number;
  y_2: number;
  y_3: number;
  /** 柱网占用位图，形如 `0/0,0/1,...`，空柱位用 `x` 标记 */
  pillar_net: string;

  // ---------- 踏跺（台基前台阶） ----------
  /**
   * 踏跺表：与 ACA `bData.step_list` 同语义 —— 每项是**一对相邻柱位 ID**
   * （`"1/0#2/0"` 表示 x=1..2、y=0 的那一间），逗号分隔。
   * ACA 里由「先选 2 根柱子 → 添加踏跺」写入（operators.py:296-325）。
   * 这里是踏跺几何的**唯一真相**。
   */
  step_list: string;
  /**
   * 批量生成器状态：`none / front / front_back / east_west / all` 对应
   * 面板下拉的整排生成；`custom` = 用户逐间点选（此时 step_list 为准，
   * 下拉不再覆盖）。尺寸链见 `core/spec/step.ts`（buildPlatform.py:276-700）。
   */
  step_side: StepSide;
  step_span: StepSpan;
  /** 宽度比例（ACA `stepData.width`，0.3~1；1 = 与开间同宽、可连做） */
  step_width: number;

  // ---------- 斗栱 ----------
  use_dg: boolean;
  use_pingbanfang: boolean;
  dg_style: number;
  dg_scale: [number, number, number];
  /** 斗栱层高（米，已乘 dg_scale） */
  dg_height: number;
  /** 斗栱出挑（米，已乘 dg_scale） */
  dg_extend: number;
  /** 斗栱攒当（米）；Blender 不会随 DK 重算，见 docs/08 */
  dg_gap: number;
  dg_withbeam: boolean;

  // ---------- 屋顶 ----------
  roof_style: number;
  rafter_count: number;
  juzhe: JuZhe;
  juzhe_var: number;
  roof_height: number;
  /** 推山系数，1.0 = 不推 */
  tuishan: number;
  /** 收山（米） */
  shoushan: number;
  /**
   * 廊步架分布（本层扩展）。
   *
   * 源码只有 `use_hallway` 一个布尔（data.py:680「做廊步架」），柱高上**不区分哪一面**：
   * golden 实测「五间歇山前后廊」与「七间歇山周围廊」的内圈柱高完全相同
   * （只有 x,y 都内圈的柱升到金桁，外圈不动）。所以「前后廊 / 周围廊」在 ACA 里
   * 是靠柱网与廊间构件（穿插枋/抱头梁/装修）体现的，不是参数。
   *
   * 这里按用户要求做成逐面枚举；`'all'` 走源码原逻辑（与 golden 一致），
   * 其余档位是本层扩展，只升该面的金柱，见 docs/34。
   */
  hallway_side: HallwaySide;
  /** 派生量：`hallway_side !== 'none'`（檩位/步架只关心「有没有廊」） */
  use_hallway: boolean;
  use_flyrafter: boolean;
  use_wangban: boolean;
  use_smallfang: boolean;
  use_pie: boolean;
  chong: number;
  qiqiao: number;
  shengqi: number;
  liangtou: number;
  luding_rafterspan: number;
  /** 翼角起翘参考点（局部坐标，米）。由插件回写；无翼角屋顶为空 */
  roof_qiao_point: [number, number, number] | null;

  // ---------- 瓦作 ----------
  tile_scale: number;
  tile_width: number;
  tile_width_real: number;
  tile_length: number;
  tile_color: number;
  tile_alt_color: number;
  paoshou_count: number;

  // ---------- 其他 ----------
  use_double_eave: boolean;
  use_terrace: boolean;
  use_balcony_railing: boolean;
  is_showBalcony: boolean;
  is_showBeam: boolean;
  is_showDougong: boolean;
  is_showPillars: boolean;
  is_showPlatform: boolean;
  is_showRafter: boolean;
  is_showTiles: boolean;
  is_showWalls: boolean;
  is_4_sides: boolean;
  combo_floor_height: number;
  combo_type: string;
  paint_style: number;
  template_name: string;
}

/**
 * 默认参数（取自 `template.xml` 的「三间悬山」，是黄金库里字段最完整、层级最简的样本）
 * 逐字段核对：`docs/data/golden/samples/三间悬山.json → bdata`
 */
export const DEFAULT_BDATA: BData = {
  DK: 0.064,
  dk_scale: 1,
  pillar_diameter: 0.384,
  pillar_height: 3.944,
  pillar_insert: 0,
  platform_height: 0.8,
  platform_extend: 0.864,

  x_rooms: 3,
  y_rooms: 3,
  x_1: 4.928,
  x_2: 4.224,
  x_3: 5.28,
  x_4: 1.76,
  y_1: 3.52,
  y_2: 2.816,
  y_3: 1.76,
  /**
   * 柱位表：`'auto'` = 按柱网自动生成（每个柱位都立真柱）；
   * 也可写 `'0/0,0/1,...'` 显式减柱，或 `'pillar_hide'` 全部预留。
   * 语义与 pyd 一致——`buildFloor.py:490-497` 会在算完柱网后回写该字段。
   */
  pillar_net: 'auto',

  /**
   * 踏跺：黄金样本「三间悬山」的 step_list 长度为 1，即正面明间一座
   * （y=0 的檐线上，x=1↔2）。
   */
  step_list: '1/0#2/0,',
  step_side: 'front',
  step_span: 'center',
  step_width: 1,

  use_dg: true,
  use_pingbanfang: true,
  dg_style: 2,
  dg_scale: [0.8, 0.8, 0.8],
  dg_height: 0.5888,
  dg_extend: 0.384,
  dg_gap: 0.704,
  dg_withbeam: true,

  roof_style: ROOF_STYLE.XUANSHAN,
  rafter_count: 6,
  juzhe: 0,
  juzhe_var: 0.1,
  roof_height: 3,
  tuishan: 0.9,
  shoushan: 1.336,
  use_hallway: false,
  hallway_side: 'none',
  use_flyrafter: true,
  use_wangban: true,
  use_smallfang: true,
  use_pie: true,
  chong: 3,
  qiqiao: 4,
  shengqi: 1,
  liangtou: 0.5,
  luding_rafterspan: 3,
  roof_qiao_point: null,

  tile_scale: 1,
  tile_width: 0.309902,
  tile_width_real: 0.32863,
  tile_length: 0.399995,
  tile_color: 0,
  tile_alt_color: 0,
  paoshou_count: 7,

  use_double_eave: false,
  use_terrace: false,
  use_balcony_railing: false,
  is_showBalcony: true,
  is_showBeam: true,
  is_showDougong: true,
  is_showPillars: true,
  is_showPlatform: true,
  is_showRafter: true,
  is_showTiles: true,
  is_showWalls: true,
  is_4_sides: true,
  combo_floor_height: 0,
  combo_type: 'combo_main',
  paint_style: 0,
  template_name: '三间悬山',
};

/**
 * 早期默认值里被写死的「3 间 × 3 间」柱位表（4×4 = 16 位）。
 * 它等价于「全部柱位都有柱」，迁移时归一成 `'auto'`，
 * 否则改大间数后新柱位不在表内 → 变成预留柱（见 pillar.ts 的 autoNet 注释）。
 */
const LEGACY_FULL_NET_3X3 = '0/0,0/1,0/2,0/3,1/0,1/1,1/2,1/3,2/0,2/1,2/2,2/3,3/0,3/1,3/2,3/3,';

/**
 * 把黄金库导出的原始 JSON 归一成 BData。
 *
 * 只做类型收窄，**不做任何取值修正**：
 * Blender 侧导出的 `geshan_list` / `step_list` / `wall_list` 是 IDPropertyGroup
 * 的 repr 字符串（无信息量），这里直接丢弃；`roof_qiao_point` 为 3 元数组或空。
 */
export function normalizeBData(raw: Record<string, unknown>): BData {
  const out = { ...DEFAULT_BDATA } as Record<string, unknown>;
  for (const k of Object.keys(DEFAULT_BDATA) as (keyof BData)[]) {
    if (!(k in raw)) continue;
    const v = raw[k];
    if (v === null || v === undefined) continue;
    const def = DEFAULT_BDATA[k];
    if (typeof def === 'number') {
      const n = Number(v);
      if (Number.isFinite(n)) out[k] = n;
    } else if (typeof def === 'boolean') {
      out[k] = Boolean(v);
    } else if (Array.isArray(def)) {
      if (Array.isArray(v) && v.length === def.length) out[k] = v.map(Number);
    } else {
      // 字符串字段（pillar_net / step_list / combo_type …）：只接受字符串，
      // 防止老预设里把 `step_list` 存成数组（ACA 导出的 IDPropertyGroup repr）
      if (typeof v === 'string') out[k] = v;
    }
  }
  if (raw.roof_qiao_point === null || raw.roof_qiao_point === undefined) {
    out.roof_qiao_point = null;
  } else if (Array.isArray(raw.roof_qiao_point) && raw.roof_qiao_point.length === 3) {
    out.roof_qiao_point = raw.roof_qiao_point.map(Number) as [number, number, number];
  }
  // 老预设/老导出里的 4×4 字面量 → 'auto'（对 3×3 行为完全一致，对更大柱网是修复）
  if (out.pillar_net === LEGACY_FULL_NET_3X3) out.pillar_net = 'auto';
  // 踏跺三字段是本层扩展：老预设没有它们 → 落在默认值；非法值回落到默认
  if (!STEP_SIDE_OPTIONS.includes(out.step_side as StepSide)) out.step_side = 'front';
  if (!STEP_SPAN_OPTIONS.includes(out.step_span as StepSpan)) out.step_span = 'center';
  if (typeof out.step_list !== 'string') {
    out.step_list = out.step_side === 'none' ? '' : (DEFAULT_BDATA.step_list as string);
  }
  /**
   * 廊步架：老预设/老导出只有 `use_hallway` 布尔 → 当作「周围廊」（源码不分面）；
   * 新预设以 `hallway_side` 为准，并回写派生布尔，保证檩位/步架那边口径一致。
   * 注意：不能只判「hallway_side 是否合法」——它默认就是合法的 'none'，
   * 会把老样本里的 use_hallway=true 悄悄吃掉。
   */
  if (!('hallway_side' in raw)) {
    out.hallway_side = out.use_hallway ? 'all' : 'none';
  } else if (!HALLWAY_SIDE_OPTIONS.includes(out.hallway_side as HallwaySide)) {
    out.hallway_side = 'none';
  }
  out.use_hallway = out.hallway_side !== 'none';
  return out as unknown as BData;
}
