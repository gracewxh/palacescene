/**
 * 场景存档的序列化与反序列化（纯数据层，不依赖 Three.js / DOM / 全局状态）。
 *
 * 约定：
 * - 存档是自描述的 JSON 文本，format + version 用于识别与后续迁移；
 * - 字段命名、层级完全沿用旧版单文件编辑器的输出，旧 .json 可直接读入；
 * - serializeScene 输出「当前版本」的规范化数据（深拷贝，不修改入参）；
 * - loadScene 接受 JSON 文本或已解析对象，校验后返回规范化后的新 SceneData；
 * - serializeScene → loadScene → serializeScene 结果稳定一致（同一套规范化规则）。
 */
import type { Level, SceneData } from '../types';
import { PROJECT_FORMAT, PROJECT_FORMAT_VERSION } from '../types';
import { DEFAULT_ENV_HOUR, DEFAULT_PROJECT_TITLE, WALL_H_DEFAULT } from './defaults';
import { SceneFormatError } from './errors';
import { hasSupportedHeader, normalizeScene, normalizeTitle } from './normalize';

export { PROJECT_FORMAT, PROJECT_FORMAT_VERSION };
export { SceneFormatError };
export { clampEnvHour, normalizeCityTransform } from './normalize';
export {
  DEFAULT_ENV_HOUR,
  DEFAULT_PROJECT_TITLE,
  MAX_ENV_HOUR,
  MIN_ENV_HOUR,
  WALL_H_DEFAULT,
} from './defaults';
export type { Level, SceneData } from '../types';

function createDefaultLevels(): Level[] {
  return [
    { id: 1, name: '1 层' },
    { id: 2, name: '2 层' },
  ];
}

/** 全新的空场景（深拷贝默认楼层，调用方可以安全修改） */
export function createEmptyScene(title: string = DEFAULT_PROJECT_TITLE): SceneData {
  return {
    format: PROJECT_FORMAT,
    version: PROJECT_FORMAT_VERSION,
    title: normalizeTitle(title),
    WALL_H: WALL_H_DEFAULT,
    projectStarted: false,
    envHour: DEFAULT_ENV_HOUR,
    levels: createDefaultLevels(),
    state: { level: 1, snap: 'grid', terrainMode: 'raise' },
    terrainHeights: [],
    terrainMask: null,
    terrainTex: { ground: null, road: null, water: null },
    customTextures: [],
    walls: [],
    slabs: [],
    roofs: [],
    trusses: [],
    stairs: [],
    railings: [],
    pillars: [],
    trees: [],
    items: [],
    city: null,
    flora: [],
    buildings: [],
    pascalPonds: [],
    pascalPools: [],
    pascalRivers: [],
  };
}

/**
 * 场景数据 → 规范化后的新 SceneData（深拷贝，不修改入参）。
 *
 * 规范化包括：枚举白名单回退、数值缺省兜底、envHour / 城市场景缩放限幅、
 * 地形高度取 4 位小数、未知多余字段剔除。与 loadScene 共用同一套规则，
 * 保证 serialize → load → serialize 结果一致。
 */
export function serializeScene(scene: SceneData): SceneData {
  return normalizeScene(scene);
}

/** 场景数据 → 写盘的 JSON 文本（字段顺序固定，便于 diff 与版本管理） */
export function serializeSceneJSON(scene: SceneData, pretty = false): string {
  const canonical = serializeScene(scene);
  return pretty ? JSON.stringify(canonical, null, 2) : JSON.stringify(canonical);
}

/** JSON 文本 → 校验并规范化后的场景数据（不修改任何全局 / 入参） */
export function parseSceneJSON(text: string): SceneData {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new SceneFormatError('项目文件不是有效的 JSON 文本');
  }
  return normalizeScene(parsed);
}

/**
 * 读档：接受 JSON 文本，或已解析的对象 / 未知值；校验后返回规范化后的新 SceneData。
 * 纯函数，不触碰 DOM / Three.js；版本过新或结构非法时抛 SceneFormatError。
 */
export function loadScene(raw: unknown): SceneData {
  return typeof raw === 'string' ? parseSceneJSON(raw) : normalizeScene(raw);
}

/**
 * 项目数据守卫：format 正确、version 为 1..PROJECT_FORMAT_VERSION 的整数，且整体可被规范化。
 *
 * 旧版 .json 缺失的新字段（flora / city / customTextures 等）按默认值处理，不会因此被拒；
 * 任一结构错误（如 levels 为空、walls 不是数组）都会返回 false。
 */
export function validateProject(data: unknown): data is SceneData {
  if (!hasSupportedHeader(data)) return false;
  try {
    normalizeScene(data);
    return true;
  } catch {
    return false;
  }
}
