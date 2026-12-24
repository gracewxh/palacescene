/**
 * 古建装修属性（ACA 建筑古韵 `ACA_PT_wall` / `data.py`）
 * ---------------------------------------------------------------------------
 * ACA 的「装修属性」不是一个布尔开关，而是**按开间摆放的装修条目列表**：
 * 面板 `panel.py:855` 提供 8 类按钮（板门 / 直棂窗 / 隔扇门 / 隔扇窗 /
 * 墙体 / 支摘窗 / 栏杆 / 坐凳），选中两根相邻柱位后写入一条记录。
 * 本模块把这套数据落成纯函数层，不依赖 React / Three.js：
 *
 *   · `DecorItem` 挂在 `BuildingRec.decorations`，自动进撤销历史与项目存档；
 *   · `bayId` 用柱对 ID `"x/y#x'/y'"`，与 `step_list` / `fangID` 同一口径，
 *     所以柱身 / 额枋的拾取结果可以直接定位装修开间；
 *   · 每个（实例, 开间, 类型）最多一条；不同类型可同间共存（如槛墙 + 隔扇窗）；
 *   · 雀替互斥规则：栏杆 / 坐凳可与雀替并存，其余类型与雀替互斥。
 *
 * 参数默认值 / 上下限全部照抄 `data.py:196-297`，不引入估算值。
 */
import { normalizeStepId } from './core/spec/step';

/** ACA 面板上的 8 类装修（顺序与 `panel.py:935-981` 一致） */
export const DECOR_TYPES = [
  'maindoor',
  'barwindow',
  'geshan',
  'window',
  'wall',
  'flipwindow',
  'railing',
  'bench',
] as const;
export type DecorType = (typeof DECOR_TYPES)[number];

export const DECOR_LABELS: Readonly<Record<DecorType, string>> = {
  maindoor: '板门',
  barwindow: '直棂窗',
  geshan: '隔扇门',
  window: '隔扇窗',
  wall: '墙体',
  flipwindow: '支摘窗',
  railing: '栏杆',
  bench: '坐凳',
};

/** 门 / 隔扇共用参数（`ACA_data_door_common` + 子类） */
export interface DecorParams {
  /** 走马板高度（m）：0 = 不做（`ACA_data_wall_common.wall_span`） */
  wall_span: number;
  /** 墙体折角：0 两侧 / 1 左侧 / 2 右侧 / 3 不做（`wall_bevel`） */
  wall_bevel: 0 | 1 | 2 | 3;
  /** 门口 / 窗口占开间宽度比 0.1~1（`doorFrame_width_per`） */
  doorFrame_width_per: number;
  /** 门口高度（m，`doorFrame_height`） */
  doorFrame_height: number;
  /** 横披窗（棂心）高度（m）：0 = 不做（`topwin_height`） */
  topwin_height: number;
  /** 门 / 隔扇扇数：板门 2 或 4，隔扇 2/4/6（`door_num`） */
  door_num: number;
  /** 门钉路数 0~9，0 = 不做（`door_ding_num`，仅板门） */
  door_ding_num: number;
  /** 隔扇抹头数 2~6（`gap_num`，仅隔扇族） */
  gap_num: number;
  /** 栏杆开口比例 0~0.9，0 = 不开口（`ACA_data_railing.gap`） */
  gap: number;
}

export const DECOR_PARAM_LIMITS: Readonly<Record<keyof DecorParams, { min: number; max: number }>> =
  {
    wall_span: { min: 0, max: 10 },
    wall_bevel: { min: 0, max: 3 },
    doorFrame_width_per: { min: 0.1, max: 1 },
    doorFrame_height: { min: 0.1, max: 10 },
    topwin_height: { min: 0, max: 10 },
    door_num: { min: 2, max: 6 },
    door_ding_num: { min: 0, max: 9 },
    gap_num: { min: 2, max: 6 },
    gap: { min: 0, max: 0.9 },
  };

/** 一条按开间摆放的装修 */
export interface DecorItem {
  /** 稳定 id = `decor.<instanceId>.<type>.<bayId>`（同一开间同一类型唯一） */
  id: string;
  type: DecorType;
  /** 柱对 ID，如 `1/0#2/0` */
  bayId: string;
  /** 所属子实例：单体建筑为 'main'，组合预设为 BuildingInstance.id */
  instanceId: string;
  params: DecorParams;
}

/** 默认实例 id（与 `buildBuildingRoot` 里单体子实例的 id 一致） */
export const DECOR_MAIN_INSTANCE = 'main';

/** 生成稳定 id：同一（实例, 开间, 类型）永远落到同一条记录 */
export function decorIdOf(
  type: DecorType,
  bayId: string,
  instanceId = DECOR_MAIN_INSTANCE,
): string {
  return `decor.${instanceId}.${type}.${bayId}`;
}

/** 柱对 ID 规范化（小端在前），与 `step_list` 去重口径一致 */
export function normalizeDecorBay(a: string, c: string): string {
  return normalizeStepId(a, c);
}

/** ACA 默认值：板门 2 扇 + 5 路门钉；隔扇族 4 扇 + 5 抹头；其余按公共默认 */
export function defaultDecorParams(type: DecorType): DecorParams {
  const isDoor = type === 'maindoor';
  const isGeshan = type === 'geshan' || type === 'window' || type === 'flipwindow';
  return {
    wall_span: 0,
    wall_bevel: 0,
    doorFrame_width_per: 1,
    doorFrame_height: 3,
    topwin_height: 0,
    door_num: isDoor ? 2 : isGeshan ? 4 : 2,
    door_ding_num: 5,
    gap_num: 5,
    gap: 0,
  };
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

function clampFloat(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

/** 读档 / 历史恢复：逐字段夹取，非法值回退 ACA 默认值 */
export function normalizeDecorParams(value: unknown, type: DecorType): DecorParams {
  const raw = (value !== null && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const d = defaultDecorParams(type);
  return {
    wall_span: clampFloat(raw.wall_span, d.wall_span, 0, DECOR_PARAM_LIMITS.wall_span.max),
    wall_bevel: clampInt(raw.wall_bevel, d.wall_bevel, 0, 3) as DecorParams['wall_bevel'],
    doorFrame_width_per: clampFloat(raw.doorFrame_width_per, d.doorFrame_width_per, 0.1, 1),
    doorFrame_height: clampFloat(raw.doorFrame_height, d.doorFrame_height, 0.1, 10),
    topwin_height: clampFloat(raw.topwin_height, d.topwin_height, 0, 10),
    door_num: clampInt(raw.door_num, d.door_num, 2, 6),
    door_ding_num: clampInt(raw.door_ding_num, d.door_ding_num, 0, 9),
    gap_num: clampInt(raw.gap_num, d.gap_num, 2, 6),
    gap: clampFloat(raw.gap, d.gap, 0, 0.9),
  };
}

/** 归一化整条装修（旧存档缺 id / 类型非法时丢弃） */
export function normalizeDecorItem(value: unknown): DecorItem | null {
  if (value === null || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  const type = DECOR_TYPES.find((t) => t === raw.type);
  const bayId = typeof raw.bayId === 'string' ? raw.bayId.trim() : '';
  if (type === undefined || bayId.length === 0 || !bayId.includes('#')) return null;
  const instanceId =
    typeof raw.instanceId === 'string' && raw.instanceId.trim().length > 0
      ? raw.instanceId.trim()
      : DECOR_MAIN_INSTANCE;
  const id =
    typeof raw.id === 'string' && raw.id.length > 0 ? raw.id : decorIdOf(type, bayId, instanceId);
  return { id, type, bayId, instanceId, params: normalizeDecorParams(raw.params, type) };
}

/** 归一化装修列表：去重（保留先出现的）并过滤非法项，幂等 */
export function normalizeDecorList(value: unknown): DecorItem[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: DecorItem[] = [];
  for (const raw of value) {
    const item = normalizeDecorItem(raw);
    if (item === null || seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
  }
  return out;
}

/** 新建一条装修（同键已存在时返回原列表，由调用方决定是否改参数） */
export function makeDecorItem(
  type: DecorType,
  bayId: string,
  instanceId = DECOR_MAIN_INSTANCE,
  patch: Partial<DecorParams> = {},
): DecorItem {
  const base = defaultDecorParams(type);
  return {
    id: decorIdOf(type, bayId, instanceId),
    type,
    bayId,
    instanceId,
    params: normalizeDecorParams({ ...base, ...patch }, type),
  };
}

/** 新增 / 覆盖一条装修（同 id 覆盖参数，保持列表顺序） */
export function upsertDecorItem(list: readonly DecorItem[], item: DecorItem): DecorItem[] {
  const at = list.findIndex((it) => it.id === item.id);
  if (at < 0) return [...list, item];
  const next = [...list];
  next[at] = item;
  return next;
}

/** 改一条装修的若干参数（非法字段由 normalizeDecorParams 夹取） */
export function patchDecorItem(
  list: readonly DecorItem[],
  id: string,
  patch: Partial<DecorParams>,
): DecorItem[] {
  return list.map((it) =>
    it.id === id
      ? { ...it, params: normalizeDecorParams({ ...it.params, ...patch }, it.type) }
      : it,
  );
}

/** 按 id 删除一条装修 */
export function removeDecorItem(list: readonly DecorItem[], id: string): DecorItem[] {
  return list.filter((it) => it.id !== id);
}

/** 柱网变化后裁剪掉已不存在的开间；返回新数组（无变化也返回新数组，调用方按内容比较） */
export function pruneDecorList(
  list: readonly DecorItem[],
  validBayIds: ReadonlySet<string>,
): DecorItem[] {
  return list.filter((it) => validBayIds.has(it.bayId));
}

/** 该类型是否与自动生成的雀替冲突（ACA：栏杆 / 坐凳可与雀替并存） */
export function decorBlocksQueti(type: DecorType): boolean {
  return type !== 'railing' && type !== 'bench';
}

/** 取某开间的全部装修（用于雀替过滤与 Inspector 回显） */
export function decorOfBay(
  list: readonly DecorItem[],
  bayId: string,
  instanceId = DECOR_MAIN_INSTANCE,
): DecorItem[] {
  return list.filter((it) => it.bayId === bayId && it.instanceId === instanceId);
}
