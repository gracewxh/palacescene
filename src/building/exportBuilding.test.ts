/**
 * 场景 GLB 合并导出单测（主场景克隆 + 全部古建根）
 * - buildExportRoot：无场景 / 无古建返回 null；主场景与古建根都克隆、不共享对象；
 * - 隐藏楼层强制 visible=true 也导出；幽灵 / 素模材质归一为 normal 并去内部标记；
 * - 导出后只释放本次克隆的材质；exportSceneGlb 失败路径也释放；
 * - 场景未就绪时导出抛错。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { DEFAULT_BDATA } from './core/spec';
import { buildingStageRegistry } from './buildingStageRegistry';
import {
  buildExportRoot,
  disposeExportBundle,
  exportSceneGlb,
  type ExportSceneBundle,
} from './exportBuilding';
import { applyRootStyle } from './materialPolicy';
import { useSceneStore } from '../scene/sceneStore';
import type { BuildingRec } from './types';

interface RootLike {
  children: unknown[];
}

const glbMock = vi.hoisted(() => ({
  calls: [] as Array<{ fileName: string; childCount: number }>,
  lastRoot: null as RootLike | null,
  hook: null as null | ((fileName: string) => Promise<void>),
}));

vi.mock('../scene/glbIO', () => ({
  exportGlbFile: async (root: RootLike, fileName: string) => {
    glbMock.calls.push({ fileName, childCount: root.children.length });
    glbMock.lastRoot = root;
    if (glbMock.hook !== null) await glbMock.hook(fileName);
  },
}));

function makeRec(id: number, level: number): BuildingRec {
  return {
    id,
    name: `古建${id}`,
    b: { ...DEFAULT_BDATA },
    presetId: 'single',
    instances: null,
    location: [id * 10, 0, 0],
    rotationY: 0,
    level,
    decorations: [],
  };
}

const roots: Array<{ id: number; root: THREE.Object3D }> = [];

function setupScene(): {
  shared: THREE.MeshStandardMaterial;
  map: THREE.Texture;
  rootA: THREE.Group;
  rootB: THREE.Group;
} {
  useSceneStore.getState().detach();
  const scene = new THREE.Scene();
  useSceneStore.getState().attach(scene);
  const baseRoot = useSceneStore.getState().groups?.root;
  if (!baseRoot) throw new Error('attach 后缺少主场景根节点');
  const baseMesh = new THREE.Mesh(
    new THREE.BoxGeometry(2, 1, 2),
    new THREE.MeshStandardMaterial({ color: 0x334455 }),
  );
  baseMesh.name = 'base-mesh';
  baseRoot.add(baseMesh);

  const map = new THREE.Texture();
  const shared = new THREE.MeshStandardMaterial({
    color: 0xaa3322,
    map,
    emissive: 0x112233,
    roughness: 0.7,
    metalness: 0.1,
    opacity: 1,
    transparent: false,
    depthWrite: true,
  });
  const makeRoot = (id: number): THREE.Group => {
    const root = new THREE.Group();
    root.name = `building.${id}`;
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), shared);
    mesh.name = `mesh-${id}`;
    root.add(mesh);
    return root;
  };
  const rootA = makeRoot(1);
  const rootB = makeRoot(2);
  // 故意：A 隐藏 + 幽灵态，B 显示 normal（验证隐藏层也导出、幽灵归一）
  rootA.visible = false;
  applyRootStyle(rootA, 'ghost');
  const overlayScene = new THREE.Scene();
  overlayScene.add(rootA, rootB);
  buildingStageRegistry.setScene(overlayScene);
  buildingStageRegistry.registerRoot(1, rootA);
  buildingStageRegistry.registerRoot(2, rootB);
  roots.push({ id: 1, root: rootA }, { id: 2, root: rootB });
  useSceneStore.setState({ buildings: [makeRec(1, 1), makeRec(2, 2)] });
  return { shared, map, rootA, rootB };
}

function buildingClone(bundle: ExportSceneBundle, id: number): THREE.Object3D {
  const hit = bundle.root.children.find((child) => child.name === `building.${id}`);
  if (!hit) throw new Error(`导出根缺少 building.${id}`);
  return hit;
}

beforeEach(() => {
  glbMock.calls.length = 0;
  glbMock.lastRoot = null;
  glbMock.hook = null;
});

afterEach(() => {
  while (roots.length > 0) {
    const item = roots.pop();
    if (item) buildingStageRegistry.unregisterRoot(item.id, item.root);
  }
  buildingStageRegistry.setScene(null);
  useSceneStore.getState().detach();
  useSceneStore.setState({ buildings: [] });
  glbMock.hook = null;
  glbMock.lastRoot = null;
  vi.restoreAllMocks();
});

describe('buildExportRoot', () => {
  it('无主场景且无古建根时返回 null', () => {
    useSceneStore.getState().detach();
    useSceneStore.setState({ buildings: [makeRec(1, 1)] }); // 有记录但根尚未挂载
    expect(buildExportRoot()).toBeNull();
    useSceneStore.setState({ buildings: [] });
    expect(buildExportRoot()).toBeNull();
  });

  it('合并主场景克隆 + 全部古建根：隐藏层也导出、材质归一 normal、不污染场景', () => {
    const { shared, map, rootA, rootB } = setupScene();
    const bundle = buildExportRoot();
    expect(bundle).not.toBeNull();
    expect(bundle!.buildings).toBe(2);
    expect(bundle!.root.name).toBe('export-root');

    // 主场景克隆：对象是克隆体，但子对象名 / 结构保留
    const base = bundle!.root.children.find((child) => child.name === 'scene-root');
    expect(base).toBeDefined();
    expect(base).not.toBe(useSceneStore.getState().groups!.root);
    expect(base!.getObjectByName('base-mesh')).not.toBe(
      useSceneStore.getState().groups!.root.getObjectByName('base-mesh'),
    );

    // 两栋古建根都被克隆并加入导出根
    expect(bundle!.root.children).toHaveLength(3);
    for (const id of [1, 2]) {
      const clone = buildingClone(bundle!, id);
      expect(clone.visible).toBe(true); // 原 A 隐藏 → 导出强制 visible
      const source = id === 1 ? rootA : rootB;
      expect(clone).not.toBe(source);
      expect(clone.getObjectByName(`mesh-${id}`)).not.toBe(source.getObjectByName(`mesh-${id}`));
    }

    // 导出材质：每个网格都是本次新建的 normal 材质（含贴图 / 原色 / 透明度还原）
    const exportedMats: THREE.Material[] = [];
    for (const id of [1, 2]) {
      buildingClone(bundle!, id).traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (!mesh.isMesh) return;
        const mat = mesh.material as THREE.MeshStandardMaterial;
        exportedMats.push(mat);
        expect(mat).not.toBe(shared);
        expect(mat).not.toBe((rootA.children[0] as THREE.Mesh).material);
        expect(mat.color.getHex()).toBe(0xaa3322);
        expect(mat.emissive.getHex()).toBe(0x112233);
        expect(mat.map).toBe(map);
        expect(mat.roughness).toBe(0.7);
        expect(mat.metalness).toBe(0.1);
        expect(mat.opacity).toBe(1);
        expect(mat.transparent).toBe(false);
        expect(mat.depthWrite).toBe(true);
        expect(mat.userData.__bldStyleId).toBeUndefined();
        expect(mat.userData.__bldStyleMode).toBeUndefined();
      });
    }
    expect(exportedMats).toHaveLength(2);
    expect(bundle!.materials).toHaveLength(2);
    expect(new Set(bundle!.materials).size).toBe(2);

    // 场景内：A 仍是幽灵态（隐藏）、B 仍是原 normal；共享原材质未被改动
    const liveA = (rootA.children[0] as THREE.Mesh).material as THREE.MeshStandardMaterial;
    expect(liveA.color.getHex()).not.toBe(0xaa3322);
    expect(liveA.opacity).toBeLessThan(1);
    expect(shared.color.getHex()).toBe(0xaa3322);
    expect(shared.map).toBe(map);
    expect((rootB.children[0] as THREE.Mesh).material as THREE.Material).toBe(shared);

    // 释放：只清空导出根 + 释放本次克隆材质数组
    const owned = [...bundle!.materials];
    const disposeSpies = owned.map((mat) => vi.spyOn(mat, 'dispose'));
    disposeExportBundle(bundle!);
    expect(bundle!.root.children).toHaveLength(0);
    expect(bundle!.materials).toHaveLength(0);
    for (const spy of disposeSpies) expect(spy).toHaveBeenCalledTimes(1);
    // 场景材质未被释放
    expect(vi.isMockFunction(shared.dispose)).toBe(false);
  });
});

describe('exportSceneGlb', () => {
  it('成功：调用导出器、返回统计并在结束后释放', async () => {
    setupScene();
    const result = await exportSceneGlb('测试项目.glb');
    expect(result.fileName).toBe('测试项目.glb');
    expect(result.buildings).toBe(2);
    expect(result.objects).toBeGreaterThan(3); // export-root + scene-root + base-mesh + 两个 building + 2 mesh
    expect(glbMock.calls).toEqual([{ fileName: '测试项目.glb', childCount: 3 }]);
    expect(glbMock.lastRoot?.children).toHaveLength(0);
  });

  it('导出器失败：错误原样抛出且仍释放导出根', async () => {
    setupScene();
    glbMock.hook = async () => {
      throw new Error('导出器炸了');
    };
    await expect(exportSceneGlb('失败.glb')).rejects.toThrow('导出器炸了');
    expect(glbMock.calls).toHaveLength(1);
    expect(glbMock.lastRoot?.children).toHaveLength(0);
  });

  it('场景未就绪：抛出中文错误且不调用导出器', async () => {
    useSceneStore.getState().detach();
    useSceneStore.setState({ buildings: [] });
    await expect(exportSceneGlb('空.glb')).rejects.toThrow('场景尚未就绪，无法导出模型');
    expect(glbMock.calls).toHaveLength(0);
  });
});
