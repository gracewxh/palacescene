/**
 * 古建参数编辑的纯函数层（不依赖 React / Three.js）
 * ---------------------------------------------------------------------------
 * 与 building-main `App.tsx` 的 `patchParams` / `comboInstances` / `selectPreset` 对齐：
 *   · 改斗栱档位 / 斗口 / 缩放 → 回写派生量 dg_height / dg_extend；
 *   · 改开间数 → pillar_net 回写 'auto'（pillar_hide 保持）；
 *   · hallway_side 是真相，use_hallway 是派生布尔（反向编辑时补回 hallway_side）；
 *   · 改踏跺位置 / 分布 / 柱网 → 按整排重写 step_list（custom 只裁剪越界项）；
 *   · 收山按 shoushanLimit 夹取（clampShoushan）；
 *   · 改 DK / tile_scale → 回写瓦作 DK 预乘派生量（tile_width / tile_length / tile_width_real）；
 *   · 组合预设模式下，用户补丁按 COMBO_SAFE_KEYS 联动到各子实例（其余字段保留各实例实测值）。
 *
 * 渲染层的增量重建不在这里做：store 只产出新的 b 对象，StageScene 内 useFieldMemo 按
 * SPEC_DEPS 决定哪些派生数据重算，未变的构件组件由 memo(bEqual) 跳过，Three 几何由 R3F
 * 在替换 / 卸载时自动 dispose。
 */
import {
  COMBO_PRESETS,
  DEFAULT_BDATA,
  buildStepList,
  clampShoushan,
  derivedDougongSize,
  getFloorGrid,
  getTileDim,
  pruneStepList,
  type BData,
  type BuildingInstance,
  type ComboPreset,
} from './core/spec';
import type { BuildingParamsPatch, BuildingRec } from './types';

/**
 * 组合模式允许联动到各子实例的标量字段（白名单，同 building-main App.tsx）。
 * 不是「动一次就全量下发」：组合预设里各子实例本来就可能不同
 * （七间重檐歇山：下檐 rs=5 盝顶、上檐 rs=2 歇山），全量下发会把上檐改成下檐的屋顶形式。
 */
export const COMBO_SAFE_KEYS: readonly (keyof BData)[] = [
  'DK',
  'pillar_height',
  'pillar_diameter',
  'platform_height',
  'platform_extend',
  'roof_height',
  'juzhe',
  'juzhe_var',
  'chong',
  'qiqiao',
  'tuishan',
  'shoushan',
  'roof_style',
  'use_flyrafter',
  'use_double_eave',
  'use_dg',
  'dg_style',
  'dg_gap',
  'rafter_count',
  'luding_rafterspan',
  'liangtou',
  'hallway_side',
  'use_pie',
  'use_pingbanfang',
  'dg_withbeam',
  'step_side',
  'step_span',
  'step_width',
];

/** 组合预设下列为「拼接实测值」的字段：Inspector 锁定，不参与联动（同 building-main 面板） */
export const COMBO_LOCKED_KEYS: ReadonlySet<keyof BData> = new Set<keyof BData>([
  'x_rooms',
  'x_1',
  'x_2',
  'x_3',
  'x_4',
  'y_rooms',
  'y_1',
  'y_2',
  'y_3',
  'pillar_insert',
]);

/** 深拷贝一份 BData（数组字段独立，避免补丁 / 历史快照共享引用） */
export function cloneBData(b: BData): BData {
  return {
    ...b,
    dg_scale: [b.dg_scale[0], b.dg_scale[1], b.dg_scale[2]],
    roof_qiao_point:
      b.roof_qiao_point === null
        ? null
        : [b.roof_qiao_point[0], b.roof_qiao_point[1], b.roof_qiao_point[2]],
  };
}

/** 深拷贝建筑实例列表（组合预设的 instances 进存档 / 撤销快照前用） */
export function cloneBuildingInstances(instances: readonly BuildingInstance[]): BuildingInstance[] {
  return instances.map((inst) => ({
    ...inst,
    b: cloneBData(inst.b),
    netX: [...inst.netX],
    netY: [...inst.netY],
    location: [inst.location[0], inst.location[1], inst.location[2]],
    rotation: [inst.rotation[0], inst.rotation[1], inst.rotation[2]],
  }));
}

/** 深拷贝一条古建记录（store 捕获 / 读档 / 撤销恢复用） */
export function cloneBuildingRec(rec: BuildingRec): BuildingRec {
  return {
    ...rec,
    b: cloneBData(rec.b),
    instances: rec.instances === null ? null : cloneBuildingInstances(rec.instances),
    decorations: (rec.decorations ?? []).map((it) => ({ ...it, params: { ...it.params } })),
    location: [rec.location[0], rec.location[1], rec.location[2]],
  };
}

/** 新建古建的默认参数（与 building-main 初始状态一致：三间悬山） */
export function defaultBuildingB(): BData {
  return cloneBData(DEFAULT_BDATA);
}

/** 是否组合建筑（有多个子实例；单体形式预设为 false） */
export function isComboBuilding(rec: Pick<BuildingRec, 'instances'>): boolean {
  return rec.instances !== null && rec.instances.length > 1;
}

/** 保留 6 位小数（瓦作派生量与存档有效位一致；-0 归一为 0） */
function round6(value: number): number {
  const rounded = Math.round(value * 1e6) / 1e6;
  return rounded === 0 ? 0 : rounded;
}

/**
 * 瓦作 DK 预乘派生量回写（tile_width / tile_length / tile_width_real）。
 *
 * `tile_width` / `tile_length` 由资产基准尺寸 × (DK / 0.08) × tile_scale 得到（同 getTileDim）；
 * `tile_width_real` 是瓦垄网格实测宽，无法在无网格时逐项重算，按本次 `tile_width` 的变化比例
 * 等比刷新（保持存档里与 golden 一致的「实测宽 / 名义宽」比值）。
 * 只有源字段（DK / tile_scale）变化才触发；其余字段补丁与读档（normalizeBData）都保留存档值。
 */
function applyDerivedTileSize(prev: BData, next: BData): void {
  const dim = getTileDim(next);
  const ratio = prev.tile_width > 1e-9 ? dim.dripTileWidth / prev.tile_width : Number.NaN;
  next.tile_width = round6(dim.dripTileWidth);
  next.tile_length = round6(dim.tileLength);
  next.tile_width_real =
    Number.isFinite(ratio) && prev.tile_width_real > 1e-9
      ? round6(prev.tile_width_real * ratio)
      : round6(dim.dripTileWidth);
}

/** 把任意值归一成带三位有限数的三元组（失败回退 fallback） */
function finiteTriple(
  value: unknown,
  fallback: [number, number, number],
): [number, number, number] {
  if (
    Array.isArray(value) &&
    value.length === 3 &&
    value.every((v) => typeof v === 'number' && Number.isFinite(v))
  ) {
    return [value[0] as number, value[1] as number, value[2] as number];
  }
  return [fallback[0], fallback[1], fallback[2]];
}

/**
 * 单个参数补丁 → 新 BData（不修改入参）。
 * 联动顺序与 building-main App.tsx `patchParams` 一致，并额外处理 dg_scale 的派生回写。
 */
export function patchBuildingParams(prev: BData, patch: BuildingParamsPatch): BData {
  const next: BData = { ...prev, ...patch };
  if (patch.dg_scale !== undefined) {
    next.dg_scale = finiteTriple(patch.dg_scale, prev.dg_scale);
  }
  if (patch.roof_qiao_point === null) {
    next.roof_qiao_point = null;
  } else if (patch.roof_qiao_point !== undefined) {
    next.roof_qiao_point = finiteTriple(patch.roof_qiao_point, [0, 0, 0]);
  }

  // 换斗栱档 / 斗口 / 缩放 → 回写派生量（否则桁按旧档、枋按新档）
  if (patch.dg_style !== undefined || patch.DK !== undefined || patch.dg_scale !== undefined) {
    Object.assign(next, derivedDougongSize(next));
  }

  // 斗口 / 瓦作缩放 → 瓦作 DK 预乘派生量联动刷新（tile_width / tile_length / tile_width_real）
  if (patch.DK !== undefined || patch.tile_scale !== undefined) {
    applyDerivedTileSize(prev, next);
  }

  // 改开间数 → 柱位表回写（pillar_hide 保持）
  if (
    (patch.x_rooms !== undefined || patch.y_rooms !== undefined) &&
    next.pillar_net !== 'pillar_hide'
  ) {
    next.pillar_net = 'auto';
  }

  // 廊：hallway_side 是真相，use_hallway 是派生布尔
  if (patch.hallway_side !== undefined) {
    next.use_hallway = patch.hallway_side !== 'none';
  } else if (patch.use_hallway !== undefined) {
    next.hallway_side = patch.use_hallway
      ? prev.hallway_side === 'none'
        ? 'all'
        : prev.hallway_side
      : 'none';
    next.use_hallway = next.hallway_side !== 'none';
  }

  // 踏跺表同步：改位置 / 分布 / 柱网 → 整排重写；custom 只裁越界项
  if (
    patch.step_side !== undefined ||
    patch.step_span !== undefined ||
    patch.x_rooms !== undefined ||
    patch.y_rooms !== undefined
  ) {
    const g = getFloorGrid(next);
    next.step_list =
      next.step_side === 'custom'
        ? pruneStepList(next, g.netX, g.netY)
        : buildStepList(next, g.netX, g.netY);
  }

  // 收山夹取（仅歇山 / 歇山卷棚有上限，其余 Infinity）
  next.shoushan = clampShoushan(next);
  return next;
}

/**
 * 组合预设：把用户补丁按 COMBO_SAFE_KEYS 联动到各子实例（不修改入参）。
 * 每个子实例按自己的 dg_scale / 柱网 / 收山限值重算，不能借第一个实例的值。
 */
export function propagateComboPatch(
  instances: readonly BuildingInstance[],
  patch: BuildingParamsPatch,
): BuildingInstance[] {
  const safePatch: Record<string, unknown> = {};
  for (const key of COMBO_SAFE_KEYS) {
    if (patch[key] !== undefined) safePatch[key] = patch[key];
  }
  // use_hallway 布尔开关等价于 hallway_side 的「周围廊 / 无」
  if (patch.use_hallway !== undefined && safePatch.hallway_side === undefined) {
    safePatch.hallway_side = patch.use_hallway ? 'all' : 'none';
  }
  const keys = Object.keys(safePatch);
  return instances.map((inst) => {
    const nb: BData = { ...inst.b };
    if (keys.length > 0) {
      Object.assign(nb, safePatch);
      if (safePatch.dg_style !== undefined || safePatch.DK !== undefined) {
        Object.assign(nb, derivedDougongSize(nb));
      }
      if (safePatch.DK !== undefined || safePatch.tile_scale !== undefined) {
        applyDerivedTileSize(inst.b, nb);
      }
      if (safePatch.hallway_side !== undefined) {
        nb.use_hallway = nb.hallway_side !== 'none';
      }
      if (safePatch.step_side !== undefined || safePatch.step_span !== undefined) {
        if (nb.step_side !== 'custom') {
          nb.step_list = buildStepList(nb, inst.netX, inst.netY);
        } else {
          nb.step_list = pruneStepList(nb, inst.netX, inst.netY);
        }
      }
    }
    nb.shoushan = clampShoushan(nb);
    return { ...inst, b: nb };
  });
}

/** 预设整体套用后的状态（b = 首实例参数；组合预设带整套 instances；单体形式为 null） */
export interface PresetState {
  presetId: string;
  b: BData;
  instances: BuildingInstance[] | null;
}

/** 按预设 id 解析出套用后的整组参数与实例；未知 id 返回 null（由调用方报错 / 忽略） */
export function resolvePresetState(presetId: string): PresetState | null {
  // 'single' 不是 COMBO_PRESETS 条目（那是组合 / 单体形式预设的集合）：切回默认三间悬山
  if (presetId === 'single') {
    return { presetId: 'single', b: defaultBuildingB(), instances: null };
  }
  const preset: ComboPreset | undefined = COMBO_PRESETS.find((p) => p.id === presetId);
  if (preset === undefined || preset.instances.length === 0) return null;
  const first = preset.instances[0];
  const combo = preset.single !== true && preset.instances.length > 1;
  return {
    presetId: preset.id,
    b: cloneBData(first.b),
    instances: combo ? cloneBuildingInstances(preset.instances) : null,
  };
}

/** 预设展示名（未知 id 原样返回） */
export function presetLabel(presetId: string): string {
  if (presetId === 'single') return '单体建筑';
  const preset = COMBO_PRESETS.find((p) => p.id === presetId);
  return preset ? preset.label : presetId;
}
