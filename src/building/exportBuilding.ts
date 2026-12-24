/**
 * 场景模型导出（.glb）：主场景 + 古建叠加层合并
 * ---------------------------------------------------------------------------
 * 阶段 1 方案 C 里古建在独立的 R3F 叠加层（另一个 scene / renderer），不在编辑器主场景
 * `groups.root` 里，因此导出不能只给 Navbar 传 `groups.root`。这里组装一个临时导出根：
 *   · 主场景：`groups.root` 的深克隆（结构与原导出一致；GLTFExporter 的 onlyVisible
 *     默认跳过隐藏对象，与被楼层隐藏的语义保持一致）；
 *   · 古建：按 store.buildings 顺序把 buildingStageRegistry 的根深克隆进来；
 *     隐藏楼层照常导出（克隆根 visible 强制 true）；ghost / 素模状态由
 *     materialPolicy.materialForExport 归一成 normal 外观（含 map / 透明度还原），
 *     不影响场景里正在显示的叠加层。
 * 导出完成后释放本次克隆的材质（几何 / 纹理与场景共享，不释放）。
 */
import * as THREE from 'three';
import { exportGlbFile } from '../scene/glbIO';
import { useSceneStore } from '../scene/sceneStore';
import { buildingStageRegistry } from './buildingStageRegistry';
import { materialForExport } from './materialPolicy';
import type { BuildingRec } from './types';

export interface ExportSceneBundle {
  root: THREE.Group;
  /** 合并进导出根的古建数量 */
  buildings: number;
  /** 本次导出临时克隆的材质（导出后由 disposeExportBundle 释放） */
  materials: THREE.Material[];
}

export interface ExportSceneResult {
  fileName: string;
  /** 导出根下的古建数量 */
  buildings: number;
  /** 导出根下的对象总数（诊断 / 测试） */
  objects: number;
}

interface BuildingEntry {
  rec: BuildingRec;
  root: THREE.Object3D;
}

/** 克隆单栋古建根，并把材质归一为导出外观（normal + 去内部标记） */
function appendBuildingRoot(out: THREE.Group, root: THREE.Object3D, owned: THREE.Material[]): void {
  const clone = root.clone(true);
  // 隐藏楼层（only / section / ghost 模式）也导出完整场景
  clone.visible = true;
  const cache = new Map<THREE.Material, THREE.Material>();
  const convert = (mat: THREE.Material): THREE.Material => {
    const hit = cache.get(mat);
    if (hit !== undefined) return hit;
    const normalized = materialForExport(mat);
    cache.set(mat, normalized);
    if (normalized !== mat) owned.push(normalized);
    return normalized;
  };
  clone.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if ((mesh as { isMesh?: boolean }).isMesh !== true || !mesh.material) return;
    const material = mesh.material;
    if (Array.isArray(material)) mesh.material = material.map(convert);
    else mesh.material = convert(material);
  });
  out.add(clone);
}

/**
 * 组装导出根（纯函数，不触发下载）：主场景克隆 + 全部已挂载的古建根。
 * 主场景未 attach 且没有古建根时返回 null。
 */
export function buildExportRoot(): ExportSceneBundle | null {
  const store = useSceneStore.getState();
  const baseRoot = store.groups?.root ?? null;
  const entries: BuildingEntry[] = [];
  for (const rec of store.buildings) {
    const root = buildingStageRegistry.getRoot(rec.id);
    if (root !== null) entries.push({ rec, root });
  }
  if (baseRoot === null && entries.length === 0) return null;

  const root = new THREE.Group();
  root.name = 'export-root';
  const owned: THREE.Material[] = [];

  if (baseRoot !== null) {
    const base = baseRoot.clone(true);
    base.name = base.name || 'scene-root';
    root.add(base);
  }
  for (const { root: buildingRoot } of entries) appendBuildingRoot(root, buildingRoot, owned);

  root.updateMatrixWorld(true);
  return { root, buildings: entries.length, materials: owned };
}

/** 释放导出临时资源：只释放本次克隆的材质，几何 / 纹理与场景共享不释放 */
export function disposeExportBundle(bundle: ExportSceneBundle): void {
  for (const mat of bundle.materials) mat.dispose();
  bundle.materials.length = 0;
  bundle.root.clear();
}

/**
 * 导出当前场景为 .glb：主场景 + 全部古建（隐藏楼层 / ghost / 素模状态在导出时还原）。
 * 场景尚未就绪时抛出错误，由调用方提示。
 */
export async function exportSceneGlb(fileName: string): Promise<ExportSceneResult> {
  const bundle = buildExportRoot();
  if (bundle === null) throw new Error('场景尚未就绪，无法导出模型');
  const buildings = bundle.buildings;
  let objects = 0;
  bundle.root.traverse(() => {
    objects += 1;
  });
  try {
    await exportGlbFile(bundle.root, fileName);
  } finally {
    disposeExportBundle(bundle);
  }
  return { fileName, buildings, objects };
}
