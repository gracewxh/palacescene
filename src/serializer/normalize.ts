/**
 * 存档规范化（纯函数层，不依赖 Three.js / DOM）。
 *
 * 读档与序列化共用同一套规则，保证：
 * - 字段命名与旧格式一一对应，旧 .json（缺新字段、带 legacy rotY 等）可直接读入；
 * - 规范化是幂等的：normalize(normalize(x)) 深等于 normalize(x)，
 *   因此 serialize → load → serialize 结果稳定一致；
 * - 枚举 / 数值字段非法时回退默认值，结构性错误（根节点、format、version、数组类型、
 *   缺失必要坐标）抛出 SceneFormatError。
 */
import { normalizeBData } from '../building/core/spec';
import { normalizeDecorList } from '../building/decor';
import type { BuildingInstance, BuildingRec } from '../building/types';
import type { PascalPool, PascalPond, PascalRiver, PondProp, PoolFinish, PoolShape, WaterPreset, WaterQuality } from '../pascalWater/types';
import type {
  CityScene,
  CityTransform,
  ColorValue,
  CustomTexture,
  Door,
  Flora,
  GroundTexKind,
  Item,
  Level,
  Pillar,
  Point2D,
  Railing,
  Roof,
  SceneData,
  SceneUiState,
  Slab,
  Stair,
  TerrainTex,
  TextureRecord,
  Tree,
  Truss,
  Wall,
  Window,
} from '../types';
import {
  DOOR_STYLES,
  DOOR_TYPES,
  END_STYLES,
  PILLAR_TYPES,
  PROJECT_FORMAT,
  PROJECT_FORMAT_VERSION,
  RAILING_STYLES,
  ROOF_MATERIAL_IDS,
  ROOF_TYPES,
  SNAP_MODES,
  STAIR_STYLES,
  TERRAIN_MODES,
  WINDOW_STYLES,
  WINDOW_TYPES,
} from '../types';
import {
  CITY_SCALE_MAX,
  CITY_SCALE_MIN,
  DEFAULT_BUILDING_NAME,
  DEFAULT_BUILDING_PRESET_ID,
  DEFAULT_ENV_HOUR,
  DEFAULT_FLOOR_MATERIAL_ID,
  DEFAULT_PROJECT_TITLE,
  DEFAULT_SURFACE_COLOR,
  DEFAULT_WALL_COLOR,
  DEFAULT_WALL_MATERIAL_ID,
  DOOR_DEFAULTS,
  FLORA_DEFAULT_FILE,
  GROUND_TEX_DEFAULT_NAME,
  ITEM_DEFAULT_FILE,
  MAX_ENV_HOUR,
  MIN_ENV_HOUR,
  PILLAR_DEFAULT_SIZE,
  RAILING_DEFAULTS,
  ROOF_DEFAULTS,
  STAIR_DEFAULTS,
  TREE_DEFAULT_FILE,
  TRUSS_DEFAULTS,
  WALL_H_DEFAULT,
  WINDOW_DEFAULTS,
  defaultCityTransform,
} from './defaults';
import { SceneFormatError } from './errors';

// ---- 基础断言 / 取值助手 ----

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function expectRecord(value: unknown, field: string): Record<string, unknown> {
  if (!isRecord(value)) throw new SceneFormatError(`${field} 必须是对象`);
  return value;
}

/** 读取数组字段：缺失（undefined / null）视为空数组；存在但不是数组则报错 */
function listValue(value: unknown, field: string): unknown[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new SceneFormatError(`${field} 必须是数组`);
  const list: unknown[] = value;
  return list;
}

/** 有限数字，否则回退默认值 */
function finiteNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** 必须是有限数字（坐标等不可缺省的字段），否则报错 */
function requiredNumber(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new SceneFormatError(`${field} 必须是有限数字`);
  }
  return value;
}

/** 取整（四舍五入），非法值回退默认 */
function intNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : fallback;
}

/** 正整数（楼层 id、步数等），非法值回退默认 */
function positiveInt(value: unknown, fallback: number): number {
  const n = intNumber(value, fallback);
  return n >= 1 ? n : fallback;
}

/** 正数（层高），否则回退默认 */
function positiveNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback;
}

function boolValue(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

/** 非空文本（去掉首尾空白），否则回退默认 */
function textValue(value: unknown, fallback: string): string {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.length > 0) return trimmed;
  }
  return fallback;
}

/** 可为空的文本：空串 / 非字符串统一为 null */
function nullableText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function nullableNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** 门窗单件改色：旧存档两种形态都出现过（0xRRGGBB 数字 / 色块 CSS 字符串） */
function nullableColorValue(value: unknown): ColorValue | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim().length > 0) return value.trim();
  return null;
}

/** 枚举白名单：不在取值范围内的一律回退默认 */
function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  if (typeof value === 'string' && (allowed as readonly string[]).includes(value)) {
    return value as T;
  }
  return fallback;
}

/** 保留 4 位小数（地形高度的存档精度，与旧版一致；-0 归一为 0） */
function round4(value: number): number {
  const rounded = Math.round(value * 10000) / 10000;
  return rounded === 0 ? 0 : rounded;
}

/** 限幅到 [MIN_ENV_HOUR, MAX_ENV_HOUR]，保留 2 位小数 */
export function clampEnvHour(hour: number): number {
  if (!Number.isFinite(hour)) return DEFAULT_ENV_HOUR;
  const clamped = Math.min(MAX_ENV_HOUR, Math.max(MIN_ENV_HOUR, hour));
  const rounded = Math.round(clamped * 100) / 100;
  return rounded === 0 ? 0 : rounded;
}

export function normalizeTitle(title: unknown): string {
  if (typeof title !== 'string') return DEFAULT_PROJECT_TITLE;
  const trimmed = title.trim();
  return trimmed.length > 0 ? trimmed : DEFAULT_PROJECT_TITLE;
}

// ---- 坐标 / 基础数据 ----

function pointValue(value: unknown, field: string): Point2D {
  const r = expectRecord(value, field);
  return {
    x: requiredNumber(r.x, `${field}.x`),
    z: requiredNumber(r.z, `${field}.z`),
  };
}

function nullablePoint(value: unknown, field: string): Point2D | null {
  if (value === undefined || value === null) return null;
  return pointValue(value, field);
}

function levelsValue(value: unknown): Level[] {
  const list = listValue(value, 'levels');
  if (list.length === 0) throw new SceneFormatError('存档缺少有效的 levels 字段');
  const seen = new Set<number>();
  const levels: Level[] = [];
  list.forEach((item, index) => {
    if (!isRecord(item)) throw new SceneFormatError(`levels[${index}] 不是有效的楼层`);
    const id = item.id;
    if (typeof id !== 'number' || !Number.isInteger(id) || id < 1) {
      throw new SceneFormatError('levels 中的楼层 id 无效');
    }
    if (seen.has(id)) throw new SceneFormatError(`levels 中存在重复楼层 id：${id}`);
    if (typeof item.name !== 'string' || item.name.trim().length === 0) {
      throw new SceneFormatError('levels 中的楼层名称无效');
    }
    seen.add(id);
    levels.push({ id, name: item.name.trim() });
  });
  return levels;
}

export function normalizeCityTransform(value: unknown): CityTransform {
  const fallback = defaultCityTransform();
  if (!isRecord(value)) return fallback;
  const scale = finiteNumber(value.scale, fallback.scale);
  return {
    scale: Math.min(CITY_SCALE_MAX, Math.max(CITY_SCALE_MIN, scale)),
    y: finiteNumber(value.y, fallback.y),
    x: finiteNumber(value.x, fallback.x),
    z: finiteNumber(value.z, fallback.z),
  };
}

function cityValue(value: unknown): CityScene | null {
  if (!isRecord(value)) return null;
  const fileName = typeof value.fileName === 'string' ? value.fileName.trim() : '';
  if (fileName.length === 0) return null;
  return { fileName, transform: normalizeCityTransform(value.transform) };
}

// ---- 地形 / 贴图 ----

function terrainHeightsValue(value: unknown): number[] {
  const list = listValue(value, 'terrainHeights');
  return list.map((item, index) => {
    if (typeof item !== 'number' || !Number.isFinite(item)) {
      throw new SceneFormatError(`terrainHeights[${index}] 必须是有限数字`);
    }
    return round4(item);
  });
}

function terrainTexRecord(value: unknown, kind: GroundTexKind): TextureRecord | null {
  if (!isRecord(value)) return null;
  const data = value.data;
  if (typeof data !== 'string' || data.length === 0) return null;
  return { name: textValue(value.name, GROUND_TEX_DEFAULT_NAME[kind]), data };
}

function terrainTexValue(value: unknown): TerrainTex {
  const src = isRecord(value) ? value : {};
  return {
    ground: terrainTexRecord(src.ground, 'ground'),
    road: terrainTexRecord(src.road, 'road'),
    water: terrainTexRecord(src.water, 'water'),
  };
}

function customTexturesValue(value: unknown): CustomTexture[] {
  const list = listValue(value, 'customTextures');
  const out: CustomTexture[] = [];
  const seen = new Set<string>();
  list.forEach((item) => {
    // 与旧版 registerCustomTexture 一致：没有 data 的记录直接忽略；重复 id 只保留第一份
    if (!isRecord(item)) return;
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    const data = typeof item.data === 'string' ? item.data : '';
    if (id.length === 0 || data.length === 0 || seen.has(id)) return;
    seen.add(id);
    out.push({ id, name: textValue(item.name, '自定义贴图'), data });
  });
  return out;
}

// ---- 墙 / 窗 / 门 ----

function windowValue(value: unknown, field: string): Window {
  const r = expectRecord(value, field);
  return {
    u: finiteNumber(r.u, 0),
    width: finiteNumber(r.width, WINDOW_DEFAULTS.width),
    height: finiteNumber(r.height, WINDOW_DEFAULTS.height),
    sill: finiteNumber(r.sill, WINDOW_DEFAULTS.sill),
    type: oneOf(r.type, WINDOW_TYPES, 'casement'),
    style: oneOf(r.style, WINDOW_STYLES, 'single'),
    flip: boolValue(r.flip, false),
    open: finiteNumber(r.open, 0),
    openTarget: finiteNumber(r.openTarget, 0),
    userFrameColor: nullableColorValue(r.userFrameColor),
    userSashColor: nullableColorValue(r.userSashColor),
  };
}

function doorValue(value: unknown, field: string): Door {
  const r = expectRecord(value, field);
  return {
    u: finiteNumber(r.u, 0),
    width: finiteNumber(r.width, DOOR_DEFAULTS.width),
    height: finiteNumber(r.height, DOOR_DEFAULTS.height),
    type: oneOf(r.type, DOOR_TYPES, 'hinged'),
    style: oneOf(r.style, DOOR_STYLES, 'panel'),
    flip: boolValue(r.flip, false),
    open: finiteNumber(r.open, 0),
    openTarget: finiteNumber(r.openTarget, 0),
    userPanelColor: nullableColorValue(r.userPanelColor),
  };
}

function wallValue(value: unknown, field: string): Wall {
  const r = expectRecord(value, field);
  return {
    level: positiveInt(r.level, 1),
    a: pointValue(r.a, `${field}.a`),
    b: pointValue(r.b, `${field}.b`),
    color: finiteNumber(r.color, DEFAULT_WALL_COLOR),
    materialId: textValue(r.materialId, DEFAULT_WALL_MATERIAL_ID),
    innerMaterialId: textValue(r.innerMaterialId, DEFAULT_WALL_MATERIAL_ID),
    innerNrm: nullablePoint(r.innerNrm, `${field}.innerNrm`),
    innerUserSet: boolValue(r.innerUserSet, false),
    windows: listValue(r.windows, `${field}.windows`).map((w, i) =>
      windowValue(w, `${field}.windows[${i}]`),
    ),
    doors: listValue(r.doors, `${field}.doors`).map((d, i) => doorValue(d, `${field}.doors[${i}]`)),
  };
}

// ---- 楼板 / 屋顶 / 屋架 ----

function slabValue(value: unknown, field: string): Slab {
  const r = expectRecord(value, field);
  const polygonPts = listValue(r.polygonPts, `${field}.polygonPts`).map((p, i) =>
    pointValue(p, `${field}.polygonPts[${i}]`),
  );
  if (polygonPts.length < 3) {
    throw new SceneFormatError(`${field}.polygonPts 至少需要 3 个顶点`);
  }
  return {
    level: positiveInt(r.level, 1),
    polygonPts,
    color: finiteNumber(r.color, DEFAULT_SURFACE_COLOR),
    materialId: textValue(r.materialId, DEFAULT_FLOOR_MATERIAL_ID),
    ceilExists: boolValue(r.ceilExists, true),
    ceilColor: nullableNumber(r.ceilColor),
    ceilMaterialId: nullableText(r.ceilMaterialId),
  };
}

function roofValue(value: unknown, field: string, wallH: number): Roof {
  const r = expectRecord(value, field);
  const level = positiveInt(r.level, 1);
  return {
    level,
    cx: finiteNumber(r.cx, 0),
    cz: finiteNumber(r.cz, 0),
    w: finiteNumber(r.w, 4),
    d: finiteNumber(r.d, 4),
    rot: finiteNumber(r.rot, 0),
    type: oneOf(r.type, ROOF_TYPES, ROOF_DEFAULTS.type),
    pitch: finiteNumber(r.pitch, ROOF_DEFAULTS.pitch),
    overhang: finiteNumber(r.overhang, ROOF_DEFAULTS.overhang),
    thick: finiteNumber(r.thick, ROOF_DEFAULTS.thick),
    endStyle: oneOf(r.endStyle, END_STYLES, ROOF_DEFAULTS.endStyle),
    // 旧版按 `!== false` 取默认 true：只有显式 false 才关闭
    ridge: boolValue(r.ridge, true),
    gableFill: boolValue(r.gableFill, true),
    materialId: oneOf(r.materialId, ROOF_MATERIAL_IDS, ROOF_DEFAULTS.materialId),
    color: nullableNumber(r.color),
    eaveY: finiteNumber(r.eaveY, level * wallH),
  };
}

function trussValue(value: unknown, field: string, wallH: number): Truss {
  const r = expectRecord(value, field);
  const level = positiveInt(r.level, 1);
  return {
    level,
    cx: finiteNumber(r.cx, 0),
    cz: finiteNumber(r.cz, 0),
    w: finiteNumber(r.w, 4),
    d: finiteNumber(r.d, 4),
    rot: finiteNumber(r.rot, 0),
    type: oneOf(r.type, ROOF_TYPES, TRUSS_DEFAULTS.type),
    pitch: finiteNumber(r.pitch, TRUSS_DEFAULTS.pitch),
    overhang: finiteNumber(r.overhang, TRUSS_DEFAULTS.overhang),
    endStyle: oneOf(r.endStyle, END_STYLES, TRUSS_DEFAULTS.endStyle),
    rafterGap: finiteNumber(r.rafterGap, TRUSS_DEFAULTS.rafterGap),
    beams: boolValue(r.beams, true),
    color: nullableNumber(r.color),
    eaveY: finiteNumber(r.eaveY, level * wallH),
  };
}

// ---- 楼梯 / 栏杆 / 支柱 ----

function stairValue(value: unknown, field: string): Stair {
  const r = expectRecord(value, field);
  return {
    level: positiveInt(r.level, 1),
    from: pointValue(r.from, `${field}.from`),
    to: pointValue(r.to, `${field}.to`),
    corner: nullablePoint(r.corner, `${field}.corner`),
    style: oneOf(r.style, STAIR_STYLES, STAIR_DEFAULTS.style),
    width: finiteNumber(r.width, STAIR_DEFAULTS.width),
    steps: positiveInt(r.steps, STAIR_DEFAULTS.steps),
    treadColor: nullableNumber(r.treadColor),
    bodyColor: nullableNumber(r.bodyColor),
    railing: boolValue(r.railing, true),
    railingColor: nullableNumber(r.railingColor),
  };
}

function railingValue(value: unknown, field: string, wallH: number): Railing {
  const r = expectRecord(value, field);
  const level = positiveInt(r.level, 1);
  return {
    level,
    from: pointValue(r.from, `${field}.from`),
    to: pointValue(r.to, `${field}.to`),
    height: finiteNumber(r.height, RAILING_DEFAULTS.height),
    style: oneOf(r.style, RAILING_STYLES, RAILING_DEFAULTS.style),
    spacing: finiteNumber(r.spacing, RAILING_DEFAULTS.spacing),
    color: nullableNumber(r.color),
    baseY: finiteNumber(r.baseY, (level - 1) * wallH + 0.02),
    skipFirstPost: boolValue(r.skipFirstPost, false),
    skipLastPost: boolValue(r.skipLastPost, false),
  };
}

function pillarValue(value: unknown, field: string): Pillar {
  const r = expectRecord(value, field);
  return {
    level: positiveInt(r.level, 1),
    x: requiredNumber(r.x, `${field}.x`),
    z: requiredNumber(r.z, `${field}.z`),
    size: finiteNumber(r.size, PILLAR_DEFAULT_SIZE),
    type: oneOf(r.type, PILLAR_TYPES, 'square'),
    color: nullableNumber(r.color),
  };
}

// ---- 自然物 / 家具 ----

function treeValue(value: unknown, field: string): Tree {
  const r = expectRecord(value, field);
  const ry = finiteNumber(r.ry, NaN);
  const s = finiteNumber(r.s, NaN);
  return {
    level: positiveInt(r.level, 1),
    x: requiredNumber(r.x, `${field}.x`),
    z: requiredNumber(r.z, `${field}.z`),
    fileName: textValue(r.fileName, TREE_DEFAULT_FILE),
    ...(Number.isFinite(ry) ? { ry } : {}),
    ...(Number.isFinite(s) && s > 0 ? { s } : {}),
  };
}

function itemValue(value: unknown, field: string): Item {
  const r = expectRecord(value, field);
  const scale = finiteNumber(r.scale, 1);
  return {
    level: positiveInt(r.level, 1),
    x: requiredNumber(r.x, `${field}.x`),
    z: requiredNumber(r.z, `${field}.z`),
    // 老存档只有 ry；外部手改过的 rotY 也认（与旧版 loadScene 的兼容逻辑一致）
    ry: finiteNumber(r.ry, finiteNumber(r.rotY, 0)),
    y: finiteNumber(r.y, 0),
    scale: scale > 0 ? scale : 1,
    fileName: textValue(r.fileName, ITEM_DEFAULT_FILE),
  };
}

function floraValue(value: unknown, field: string): Flora | null {
  const r = expectRecord(value, field);
  // 旧版读档会忽略未知 type 的记录
  if (r.type !== 'grass' && r.type !== 'flower') return null;
  const s = finiteNumber(r.s, 1);
  return {
    type: r.type,
    x: requiredNumber(r.x, `${field}.x`),
    y: finiteNumber(r.y, 0),
    z: requiredNumber(r.z, `${field}.z`),
    ry: finiteNumber(r.ry, 0),
    s: s > 0 ? s : 1,
    level: positiveInt(r.level, 1),
    fileName: textValue(r.fileName, FLORA_DEFAULT_FILE[r.type]),
  };
}

// ---- 古建 ----

/** 有限数三元组（缺省 / 非法回退 fallback，返回新数组） */
function tripleNumber(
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

/** 有限数数组（非数组 / 非数字项直接丢弃；组合子实例的实测柱网 netX / netY） */
function finiteNumberList(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  const out: number[] = [];
  for (const item of value) {
    if (typeof item === 'number' && Number.isFinite(item)) out.push(item);
  }
  return out;
}

function buildingInstanceValue(value: unknown, field: string): BuildingInstance {
  const r = expectRecord(value, field);
  return {
    id: textValue(r.id, 'instance'),
    name: textValue(r.name, 'instance'),
    b: normalizeBData(isRecord(r.b) ? r.b : {}),
    netX: finiteNumberList(r.netX),
    netY: finiteNumberList(r.netY),
    location: tripleNumber(r.location, [0, 0, 0]),
    rotation: tripleNumber(r.rotation, [0, 0, 0]),
    comboType: typeof r.comboType === 'string' ? r.comboType : '',
    // 拼接元数据：组合建筑接缝的重复构件隐藏标记（见 core/spec/hiddenIds）
    hiddenIds: typeof r.hiddenIds === 'string' ? r.hiddenIds : undefined,
  };
}

/**
 * 古建记录规范化：b 走 `normalizeBData`（缺字段补默认、非法值回退、派生布尔回写），
 * 组合实例逐个归一；id 缺失 / 重复时按出现顺序补一个不冲突的正整数（幂等）。
 */
function buildingValue(
  value: unknown,
  field: string,
  index: number,
  seen: Set<number>,
): BuildingRec {
  const r = expectRecord(value, field);
  const rawId = r.id;
  let id = typeof rawId === 'number' && Number.isInteger(rawId) && rawId >= 1 ? rawId : 0;
  if (id === 0 || seen.has(id)) {
    id = index + 1;
    while (seen.has(id)) id += 1;
  }
  seen.add(id);
  const rawInstances = r.instances;
  const instances =
    Array.isArray(rawInstances) && rawInstances.length > 0
      ? rawInstances.map((it, i) => buildingInstanceValue(it, `${field}.instances[${i}]`))
      : null;
  return {
    id,
    name: textValue(r.name, DEFAULT_BUILDING_NAME),
    b: normalizeBData(isRecord(r.b) ? r.b : {}),
    presetId: textValue(r.presetId, DEFAULT_BUILDING_PRESET_ID),
    instances,
    location: tripleNumber(r.location, [0, 0, 0]),
    rotationY: finiteNumber(r.rotationY, 0),
    level: positiveInt(r.level, 1),
    decorations: normalizeDecorList(r.decorations),
  };
}

function buildingsValue(value: unknown): BuildingRec[] {
  const seen = new Set<number>();
  return listValue(value, 'buildings').map((item, index) =>
    buildingValue(item, `buildings[${index}]`, index, seen),
  );
}

// ---- 界面恢复字段 ----

function sceneStateValue(value: unknown): SceneUiState {
  const r = isRecord(value) ? value : {};
  return {
    level: positiveInt(r.level, 1),
    snap: oneOf(r.snap, SNAP_MODES, 'grid'),
    terrainMode: oneOf(r.terrainMode, TERRAIN_MODES, 'raise'),
  };
}

/**
 * 任意输入 → 规范化后的 SceneData（不修改入参）。
 * 读档与 serializeScene 共用此函数，是往返一致性的核心。
 */
export function normalizeScene(value: unknown): SceneData {
  if (!isRecord(value)) throw new SceneFormatError('存档根节点必须是对象');
  if (value.format !== PROJECT_FORMAT) {
    throw new SceneFormatError('不是 Pascal Editor 项目文件（format 不匹配）');
  }
  const rawVersion = value.version;
  if (typeof rawVersion !== 'number' || !Number.isInteger(rawVersion) || rawVersion < 1) {
    throw new SceneFormatError('存档缺少有效的 version 字段');
  }
  if (rawVersion > PROJECT_FORMAT_VERSION) {
    throw new SceneFormatError(
      `项目文件版本过新（v${rawVersion}），当前编辑器仅支持 v${PROJECT_FORMAT_VERSION}`,
    );
  }

  const wallH = positiveNumber(value.WALL_H, WALL_H_DEFAULT);
  const levels = levelsValue(value.levels);
  const flora: Flora[] = [];
  for (const [index, entry] of listValue(value.flora, 'flora').entries()) {
    const parsed = floraValue(entry, `flora[${index}]`);
    if (parsed) flora.push(parsed);
  }

  const result: SceneData = {
    format: PROJECT_FORMAT,
    version: PROJECT_FORMAT_VERSION,
    title: normalizeTitle(value.title),
    WALL_H: wallH,
    projectStarted: boolValue(value.projectStarted, false),
    envHour: typeof value.envHour === 'number' ? clampEnvHour(value.envHour) : DEFAULT_ENV_HOUR,
    levels,
    state: sceneStateValue(value.state),
    terrainHeights: terrainHeightsValue(value.terrainHeights),
    terrainMask:
      typeof value.terrainMask === 'string' && value.terrainMask.length > 0
        ? value.terrainMask
        : null,
    terrainTex: terrainTexValue(value.terrainTex),
    customTextures: customTexturesValue(value.customTextures),
    walls: listValue(value.walls, 'walls').map((w, i) => wallValue(w, `walls[${i}]`)),
    slabs: listValue(value.slabs, 'slabs').map((s, i) => slabValue(s, `slabs[${i}]`)),
    roofs: listValue(value.roofs, 'roofs').map((r, i) => roofValue(r, `roofs[${i}]`, wallH)),
    trusses: listValue(value.trusses, 'trusses').map((t, i) =>
      trussValue(t, `trusses[${i}]`, wallH),
    ),
    stairs: listValue(value.stairs, 'stairs').map((s, i) => stairValue(s, `stairs[${i}]`)),
    railings: listValue(value.railings, 'railings').map((r, i) =>
      railingValue(r, `railings[${i}]`, wallH),
    ),
    pillars: listValue(value.pillars, 'pillars').map((p, i) => pillarValue(p, `pillars[${i}]`)),
    trees: listValue(value.trees, 'trees').map((t, i) => treeValue(t, `trees[${i}]`)),
    items: listValue(value.items, 'items').map((it, i) => itemValue(it, `items[${i}]`)),
    city: cityValue(value.city),
    flora,
    buildings: buildingsValue(value.buildings),
  };
  // 可选 Pascal 水体字段：仅在存档中出现时才规范化输出，保持旧存档字段集合与往返一致
  if (value.pascalPonds !== undefined) result.pascalPonds = pascalPondsValue(value.pascalPonds);
  if (value.pascalPools !== undefined) result.pascalPools = pascalPoolsValue(value.pascalPools);
  if (value.pascalRivers !== undefined) result.pascalRivers = pascalRiversValue(value.pascalRivers);
  return result;
}

const WATER_QUALITIES: readonly WaterQuality[] = ['pure', 'clear', 'deep', 'swampy'];
const WATER_PRESETS: readonly WaterPreset[] = ['crystal-clear', 'vivid-aqua', 'tropical-lagoon'];
const POOL_SHAPES: readonly PoolShape[] = ['rectangle', 'circle', 'lap-rectangle', 'kidney', 'lagoon', 'roman', 'l-shape'];
const POOL_FINISHES: readonly PoolFinish[] = [
  'clean-white-plaster', 'clean-pale-blue-plaster', 'white-plaster', 'quartz-white',
  'quartz-blue-gray', 'natural-pebble-aqua', 'natural-pebble-gray', 'sand-plaster',
  'sand-quartz', 'sandy-pebble', 'golden-pebble', 'polished-aggregate-blue',
  'glass-bead-aqua', 'light-mosaic', 'blue-mosaic', 'dark-mosaic',
];

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function pascalPondsValue(raw: unknown): PascalPond[] {
  if (!Array.isArray(raw)) return [];
  const out: PascalPond[] = [];
  for (const item of raw) {
    if (!isRecord(item) || typeof item['id'] !== 'string') continue;
    const seed = item['seed'];
    const seedPair: [number, number] = Array.isArray(seed) && seed.length === 2
      ? [finiteOr(seed[0], 0), finiteOr(seed[1], 0)]
      : [0, 0];
    const quality = WATER_QUALITIES.includes(item['quality'] as WaterQuality)
      ? item['quality'] as WaterQuality : 'clear';
    const shoreline = item['shoreline'] === 'rocky' ? 'rocky' : 'soft';
    const props: PondProp[] = [];
    if (Array.isArray(item['props'])) {
      for (const p of item['props']) {
        if (!isRecord(p) || typeof p['id'] !== 'string') continue;
        const pos = p['position'];
        if (!Array.isArray(pos) || pos.length !== 2) continue;
        props.push({
          id: p['id'],
          kind: p['kind'] === 'koi' ? 'koi' : 'water-lily',
          position: [finiteOr(pos[0], 0), finiteOr(pos[1], 0)],
          yaw: finiteOr(p['yaw'], 0),
          scale: Math.max(0.2, finiteOr(p['scale'], 1)),
        });
      }
    }
    out.push({
      id: item['id'],
      seed: seedPair,
      waterLevel: typeof item['waterLevel'] === 'number' && Number.isFinite(item['waterLevel'])
        ? item['waterLevel'] : null,
      quality,
      shoreline,
      props,
      name: typeof item['name'] === 'string' ? item['name'] : undefined,
    });
  }
  return out;
}

function pascalPoolsValue(raw: unknown): PascalPool[] {
  if (!Array.isArray(raw)) return [];
  const out: PascalPool[] = [];
  for (const item of raw) {
    if (!isRecord(item) || typeof item['id'] !== 'string') continue;
    const overrides: Partial<Record<string, number | string>> = {};
    if (isRecord(item['waterOverrides'])) {
      for (const [k, v] of Object.entries(item['waterOverrides'])) {
        if (typeof v === 'number' && Number.isFinite(v)) {
          overrides[k] = k === 'underwaterTransparency' ? Math.max(0, Math.min(0.9, v)) : v;
        } else if (typeof v === 'string') overrides[k] = v;
      }
    }
    out.push({
      id: item['id'],
      x: finiteOr(item['x'], 0),
      z: finiteOr(item['z'], 0),
      rx: Math.max(0.5, finiteOr(item['rx'], 4)),
      rz: Math.max(0.5, finiteOr(item['rz'], 2.5)),
      depth: Math.max(0.3, finiteOr(item['depth'], 1.5)),
      bankWidth: typeof item['bankWidth'] === 'number' && Number.isFinite(item['bankWidth'])
        ? Math.max(0.8, Math.min(6, item['bankWidth'])) : undefined,
      waterLevel: finiteOr(item['waterLevel'], -0.12),
      shape: POOL_SHAPES.includes(item['shape'] as PoolShape) ? item['shape'] as PoolShape : 'rectangle',
      interiorFinish: POOL_FINISHES.includes(item['interiorFinish'] as PoolFinish)
        ? item['interiorFinish'] as PoolFinish : 'light-mosaic',
      waterPreset: WATER_PRESETS.includes(item['waterPreset'] as WaterPreset)
        ? item['waterPreset'] as WaterPreset : 'crystal-clear',
      waterMode: item['waterMode'] === 'calm' || item['waterMode'] === 'storm' ? item['waterMode'] : 'base',
      waterOverrides: Object.keys(overrides).length > 0 ? overrides : undefined,
      ...(item['origin'] === 'sculpt'
        ? {
            origin: 'sculpt' as const,
            sculptMaskB64: typeof item['sculptMaskB64'] === 'string' ? item['sculptMaskB64'] : undefined,
            autoWaterLevel: typeof item['autoWaterLevel'] === 'number' && Number.isFinite(item['autoWaterLevel'])
              ? item['autoWaterLevel'] : undefined,
            waterLevelOffset: typeof item['waterLevelOffset'] === 'number' && Number.isFinite(item['waterLevelOffset'])
              ? Math.max(-5, Math.min(5, item['waterLevelOffset'])) : undefined,
          }
        : {}),
      name: typeof item['name'] === 'string' ? item['name'] : undefined,
    });
  }
  return out;
}

function pascalRiversValue(raw: unknown): PascalRiver[] {
  if (!Array.isArray(raw)) return [];
  const out: PascalRiver[] = [];
  for (const item of raw) {
    if (!isRecord(item) || typeof item['id'] !== 'string') continue;
    const centerline: Array<readonly [number, number]> = [];
    if (Array.isArray(item['centerline'])) {
      for (const p of item['centerline']) {
        if (!Array.isArray(p) || p.length !== 2) continue;
        centerline.push([finiteOr(p[0], 0), finiteOr(p[1], 0)]);
      }
    }
    const origin = item['origin'] === 'sculpt' ? 'sculpt' : 'route';
    if (origin === 'route' && centerline.length < 2) continue;
    if (origin === 'sculpt' && typeof item['sculptMaskB64'] !== 'string') continue;
    const quality = WATER_QUALITIES.includes(item['quality'] as WaterQuality)
      ? item['quality'] as WaterQuality : 'clear';
    out.push({
      id: item['id'],
      centerline,
      width: Math.max(3, Math.min(30, finiteOr(item['width'], 12))),
      depth: Math.max(0.3, Math.min(6, finiteOr(item['depth'], 1.5))),
      drop: Math.max(0, Math.min(20, finiteOr(item['drop'], 0.8))),
      bedAmplitude: Math.max(0, Math.min(2, finiteOr(item['bedAmplitude'], 1.3))),
      meander: Math.max(0, Math.min(1, finiteOr(item['meander'], finiteOr(item['curvature'], 0.55)))),
      barStretch: Math.max(1.5, Math.min(12, finiteOr(item['barStretch'], 5))),
      rockDensity: Math.max(0, Math.min(1, finiteOr(item['rockDensity'], 0.55))),
      splashStrength: Math.max(0, Math.min(1.5, finiteOr(item['splashStrength'], 0.85))),
      quality,
      waterCover: typeof item['waterCover'] === 'number' && Number.isFinite(item['waterCover'])
        ? Math.max(0.1, Math.min(0.9, item['waterCover'])) : undefined,
      randomSeed: typeof item['randomSeed'] === 'number' && Number.isFinite(item['randomSeed'])
        ? Math.max(0, Math.min(999999, Math.round(item['randomSeed']))) : undefined,
      flowSpeed: Math.max(0.2, Math.min(2.5, finiteOr(item['flowSpeed'], 1))),
      flowDirection: ((finiteOr(item['flowDirection'], 0) % 360) + 360) % 360,
      origin,
      sculptMaskB64: typeof item['sculptMaskB64'] === 'string' ? item['sculptMaskB64'] : undefined,
      autoWaterLevel: typeof item['autoWaterLevel'] === 'number' && Number.isFinite(item['autoWaterLevel'])
        ? item['autoWaterLevel'] : undefined,
      waterLevelOffset: typeof item['waterLevelOffset'] === 'number' && Number.isFinite(item['waterLevelOffset'])
        ? Math.max(-5, Math.min(5, item['waterLevelOffset'])) : undefined,
      name: typeof item['name'] === 'string' ? item['name'] : undefined,
    });
  }
  return out;
}

/** 校验根节点的 format / version（validateProject 与读档共用的快速前置检查） */
export function hasSupportedHeader(value: unknown): value is Record<string, unknown> {
  if (!isRecord(value)) return false;
  if (value.format !== PROJECT_FORMAT) return false;
  const version = value.version;
  return (
    typeof version === 'number' &&
    Number.isInteger(version) &&
    version >= 1 &&
    version <= PROJECT_FORMAT_VERSION
  );
}
