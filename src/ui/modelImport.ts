/**
 * 本地 .glb 模型导入的公共逻辑（家具 / 树 / 草 / 花共用）：
 * 解析 GLB → 登记场景模型库 → 记入 UI 导入列表 → 写入当前笔刷并切换对应工具。
 */
import { loadGlbObject } from '../scene/glbIO';
import { useSceneStore } from '../scene/sceneStore';
import { useEditorStore } from '../store/useEditorStore';
import type { ToolName } from '../types';
import { useUiStore, type ModelLibKind } from './uiStore';

export type ImportKind = ModelLibKind;

export function toolNameOf(kind: ImportKind): ToolName {
  return kind === 'item' ? 'item' : kind;
}

/** 把模型文件名写入对应种类的当前笔刷（natureModels 三个字段必填，按种类合并） */
export function applyModelName(kind: ImportKind, fileName: string): void {
  const ed = useEditorStore.getState();
  if (kind === 'item') {
    ed.setToolOptions({ itemModel: fileName });
    return;
  }
  const base = ed.toolOptions.natureModels;
  if (kind === 'tree') ed.setToolOptions({ natureModels: { ...base, tree: fileName } });
  else if (kind === 'grass') ed.setToolOptions({ natureModels: { ...base, grass: fileName } });
  else ed.setToolOptions({ natureModels: { ...base, flower: fileName } });
}

export async function importGlbModel(file: File, kind: ImportKind): Promise<void> {
  const object = await loadGlbObject(file);
  useSceneStore.getState().registerModel(file.name, object);
  useUiStore.getState().addImportedModel(kind, file.name);
  applyModelName(kind, file.name);
  useEditorStore.getState().setTool(toolNameOf(kind));
}
