/**
 * 缺失本地模型检测（读档后提示用户补选 .glb）：
 * 存档只记模型文件名，.glb 本体不在 JSON 里；若本次会话没有导入过同名模型，
 * 场景里这些树 / 草 / 花 / 家具 / 城市只能先用占位模型，读档后要提示补选。
 *
 * 默认占位名称（「默认小树」「内置草丛」「内置花朵」「家具」）走内置低模，
 * 不算缺失；城市只要存档里有 fileName 且运行时没有 cityObject 就算缺失。
 */
import { FLORA_DEFAULT_FILE, ITEM_DEFAULT_FILE, TREE_DEFAULT_FILE } from '../serializer/defaults';

export interface MissingModelInput {
  trees: ReadonlyArray<{ fileName: string }>;
  flora: ReadonlyArray<{ type: string; fileName: string }>;
  items: ReadonlyArray<{ fileName: string }>;
  /** 存档里记录的城市文件名（没有则为 null） */
  cityFileName: string | null;
  /** 本次会话已注册的模型模板（fileName → 模板） */
  models: Readonly<Record<string, unknown>>;
}

/** 某类实体的内置默认模型文件名（用内置低模，不算缺失） */
export function defaultModelName(kind: 'tree' | 'grass' | 'flower' | 'item'): string {
  if (kind === 'tree') return TREE_DEFAULT_FILE;
  if (kind === 'item') return ITEM_DEFAULT_FILE;
  return FLORA_DEFAULT_FILE[kind];
}

/**
 * 收集缺失的本地模型文件名（去重，保持 树 → 草 / 花 → 家具 → 城市 的扫描顺序）。
 * 纯函数，不读写 store，便于单测。
 */
export function collectMissingModels(input: MissingModelInput): string[] {
  const missing: string[] = [];
  const seen = new Set<string>();
  const hasModel = (fileName: string): boolean =>
    Object.prototype.hasOwnProperty.call(input.models, fileName) &&
    input.models[fileName] !== undefined;
  const mark = (fileName: string): void => {
    if (fileName.length === 0 || seen.has(fileName)) return;
    seen.add(fileName);
    missing.push(fileName);
  };

  for (const tree of input.trees) {
    const fileName = tree.fileName || TREE_DEFAULT_FILE;
    if (fileName === TREE_DEFAULT_FILE) continue;
    if (!hasModel(fileName)) mark(fileName);
  }
  for (const plant of input.flora) {
    const kind = plant.type === 'flower' ? 'flower' : 'grass';
    const defaultName = defaultModelName(kind);
    const fileName = plant.fileName || defaultName;
    if (fileName === defaultName) continue;
    if (!hasModel(fileName)) mark(fileName);
  }
  for (const item of input.items) {
    const fileName = item.fileName || ITEM_DEFAULT_FILE;
    if (fileName === ITEM_DEFAULT_FILE) continue;
    if (!hasModel(fileName)) mark(fileName);
  }
  if (input.cityFileName !== null && input.cityFileName.length > 0) {
    mark(input.cityFileName);
  }
  return missing;
}
