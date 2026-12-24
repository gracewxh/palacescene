/**
 * 古建材质策略单测（隐藏 > 幽灵 > 素模 > 正常）
 * - buildingDisplayAt 与 levelDisplay 同口径（含漫游全显）；
 * - 每栋古建材质本地化隔离（共享原材质不被污染，保留 onBeforeCompile / __acaSplice）；
 * - 素模 / 幽灵 / 裁剪组克隆恢复 / 隐藏 / 漫游；materialForExport 归一导出材质。
 */
import { afterEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { DEFAULT_BDATA } from './core/spec';
import { buildingStageRegistry } from './buildingStageRegistry';
import { GHOST_COLOR, GHOST_OPACITY, setMaterialGhost, setObjectGhost } from './ghost';
import {
  BUILDING_CLAY_COLOR,
  applyBuildingMaterialPolicy,
  buildingDisplayAt,
  buildingMaterialPolicyStats,
  buildingMaterialStyleOf,
  materialForExport,
} from './materialPolicy';
import { useSceneStore } from '../scene/sceneStore';
import { useEditorStore } from '../store/useEditorStore';
import { useUiStore } from '../ui/uiStore';
import { levelDisplay } from '../scene/levelVisibility';
import type { BuildingRec } from './types';

function makeRec(id: number, level: number): BuildingRec {
  return {
    id,
    name: `古建${id}`,
    b: { ...DEFAULT_BDATA },
    presetId: 'single',
    instances: null,
    location: [id * 20, 0, 0],
    rotationY: 0,
    level,
    decorations: [],
  };
}

function makeRoot(
  id: number,
  material: THREE.Material | THREE.Material[],
): {
  root: THREE.Group;
  mesh: THREE.Mesh;
} {
  const root = new THREE.Group();
  root.name = `building.${id}`;
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), material);
  mesh.name = `m${id}`;
  root.add(mesh);
  root.position.set(id * 20, 0, 0);
  return { root, mesh };
}

const cleanupRoots: THREE.Object3D[] = [];

function register(id: number, root: THREE.Object3D): void {
  cleanupRoots.push(root);
  buildingStageRegistry.registerRoot(id, root);
}

afterEach(() => {
  while (cleanupRoots.length > 0) {
    const root = cleanupRoots.pop();
    if (root) {
      const id = Number(root.name.replace('building.', ''));
      buildingStageRegistry.unregisterRoot(id, root);
    }
  }
  buildingStageRegistry.setScene(null);
  useSceneStore.setState({ buildings: [] });
  useEditorStore.setState({ mode: 'edit', level: 1, levelDisplayMode: 'ghost' });
  useUiStore.setState({ materialsEnabled: true });
});

describe('buildingDisplayAt 与 levelDisplay 同口径', () => {
  it('ghost / section / only 全楼层组合一致，漫游全显不幽灵化', () => {
    for (const mode of ['ghost', 'section', 'only'] as const) {
      for (let level = 0; level <= 3; level += 1) {
        for (let cur = 0; cur <= 3; cur += 1) {
          expect(buildingDisplayAt(level, mode, cur, false)).toEqual(
            levelDisplay(level, mode, cur),
          );
          expect(buildingDisplayAt(level, mode, cur, true)).toEqual({ show: true, ghost: false });
        }
      }
    }
  });
});

describe('ghost 工具（主场景 / 注入口径）', () => {
  it('标准 / 物理 / Phong / Lambert / Basic / Toon 材质可进幽灵态并还原，网格阴影开关成对恢复', () => {
    const makeMaterials = (): THREE.Material[] => [
      new THREE.MeshStandardMaterial({ color: 0xaa3322, emissive: 0x112233 }),
      new THREE.MeshPhysicalMaterial({ color: 0xaa3322, emissive: 0x112233 }),
      new THREE.MeshPhongMaterial({ color: 0xaa3322, emissive: 0x112233 }),
      new THREE.MeshLambertMaterial({ color: 0xaa3322, emissive: 0x112233 }),
      new THREE.MeshBasicMaterial({ color: 0xaa3322 }),
      new THREE.MeshToonMaterial({ color: 0xaa3322, emissive: 0x112233 }),
    ];
    for (const mat of makeMaterials()) {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mat);
      mesh.castShadow = true;
      mesh.receiveShadow = true;

      setObjectGhost(mesh, true);
      const colored = mat as THREE.Material & { color: THREE.Color; emissive?: THREE.Color };
      expect(colored.color.getHex()).toBe(GHOST_COLOR);
      if (colored.emissive) expect(colored.emissive.getHex()).toBe(0);
      expect(mat.opacity).toBe(GHOST_OPACITY);
      expect(mat.transparent).toBe(true);
      expect(mat.depthWrite).toBe(false);
      expect(mesh.castShadow).toBe(false);
      expect(mesh.receiveShadow).toBe(false);

      // 幂等：重复进入幽灵态不覆盖最初快照
      setObjectGhost(mesh, true);
      setObjectGhost(mesh, false);
      expect(colored.color.getHex()).toBe(0xaa3322);
      if (colored.emissive) expect(colored.emissive.getHex()).toBe(0x112233);
      expect(mat.opacity).toBe(1);
      expect(mat.transparent).toBe(false);
      expect(mat.depthWrite).toBe(true);
      expect(mesh.castShadow).toBe(true);
      expect(mesh.receiveShadow).toBe(true);
      expect((mat.userData as Record<string, unknown>)._ghostOrig).toBeUndefined();
    }
  });

  it('ShaderMaterial 不进入幽灵态（由上层裁切 / 注入着色器自行处理）', () => {
    const shader = new THREE.ShaderMaterial();
    setMaterialGhost(shader, true);
    expect(shader.opacity).toBe(1);
    expect(shader.transparent).toBe(false);
    expect(shader.userData._ghostOrig).toBeUndefined();
  });
});

describe('applyBuildingMaterialPolicy 生命周期', () => {
  it('每栋本地化隔离 → 素模 → 幽灵 / 正常 → 裁剪组克隆恢复 → 隐藏 / 漫游', () => {
    const map = new THREE.Texture();
    const shared = new THREE.MeshStandardMaterial({
      color: 0xaa3322,
      map,
      roughness: 0.7,
      metalness: 0.1,
      emissive: 0x112233,
      opacity: 1,
      transparent: false,
      depthWrite: true,
    });
    const hook = (): void => {};
    const cacheKey = (): string => 'clip-x';
    shared.onBeforeCompile = hook;
    shared.customProgramCacheKey = cacheKey;
    (shared as THREE.Material & { __acaSplice?: unknown }).__acaSplice = { key: 'clip-x' };

    const a = makeRoot(1, shared);
    const b = makeRoot(2, shared);
    // 模拟叠加层场景：两栋根挂在同一 scene 里（注册表只需要 root 引用）
    const overlayScene = new THREE.Scene();
    overlayScene.add(a.root, b.root);
    buildingStageRegistry.setScene(overlayScene);
    register(1, a.root);
    register(2, b.root);
    useSceneStore.setState({ buildings: [makeRec(1, 1), makeRec(2, 2)] });

    // ---- 初始 normal（section 模式：两层都显示、非幽灵）：零克隆零标记
    useUiStore.setState({ materialsEnabled: true });
    useEditorStore.setState({ mode: 'edit', level: 2, levelDisplayMode: 'section' });
    applyBuildingMaterialPolicy();

    expect(a.root.visible).toBe(true);
    expect(b.root.visible).toBe(true);
    // normal 稳态两栋都直接用共享材质，不克隆、不打样式标记（省掉每栋约百个材质克隆）
    expect(a.mesh.material).toBe(shared);
    expect(b.mesh.material).toBe(shared);
    expect(buildingMaterialStyleOf(shared).mode).toBeNull();
    expect(buildingMaterialStyleOf(shared).id).toBeNull();
    // 共享材质外观与着色器钩子原样未动
    expect(shared.onBeforeCompile).toBe(hook);
    expect(shared.customProgramCacheKey).toBe(cacheKey);
    expect((shared as THREE.Material & { __acaSplice?: unknown }).__acaSplice).toEqual({
      key: 'clip-x',
    });
    expect(shared.map).toBe(map);
    expect(shared.color.getHex()).toBe(0xaa3322);
    expect(shared.emissive.getHex()).toBe(0x112233);
    expect(shared.opacity).toBe(1);

    // ---- 素模：此时才首次克隆并本地化，颜色 / 贴图 / 反光都压成素模，原材质不动
    useUiStore.setState({ materialsEnabled: false });
    applyBuildingMaterialPolicy();
    const localA = a.mesh.material as THREE.MeshStandardMaterial;
    const localB = b.mesh.material as THREE.MeshStandardMaterial;
    expect(localA).not.toBe(shared);
    expect(localB).not.toBe(shared);
    expect(localA).not.toBe(localB); // 每栋独立本地克隆
    expect(localA.onBeforeCompile).toBe(hook);
    expect(localA.customProgramCacheKey).toBe(cacheKey);
    expect((localA as THREE.Material & { __acaSplice?: unknown }).__acaSplice).toEqual({
      key: 'clip-x',
    });
    expect(buildingMaterialStyleOf(localA).mode).toBe('clay');
    expect(buildingMaterialStyleOf(localA).id).not.toBeNull();
    for (const mesh of [a.mesh, b.mesh]) {
      const mat = mesh.material as THREE.MeshStandardMaterial;
      expect(mat.color.getHex()).toBe(BUILDING_CLAY_COLOR);
      expect(mat.map).toBeNull();
      expect(mat.metalness).toBe(0);
      expect(mat.roughness).toBe(0.9);
      expect(mat.emissive.getHex()).toBe(0);
      expect(mat.opacity).toBe(1);
      expect(mat.transparent).toBe(false);
      expect(mat.depthWrite).toBe(true);
    }
    expect(shared.color.getHex()).toBe(0xaa3322);
    expect(shared.map).toBe(map);

    // ---- 切回材质 + 幽灵默认模式：level 1 是下层幽灵，level 2 是当前层正常
    useUiStore.setState({ materialsEnabled: true });
    useEditorStore.setState({ mode: 'edit', level: 2, levelDisplayMode: 'ghost' });
    applyBuildingMaterialPolicy();
    const ghostA = a.mesh.material as THREE.MeshStandardMaterial;
    const normalB = b.mesh.material as THREE.MeshStandardMaterial;
    expect(ghostA.color.getHex()).toBe(GHOST_COLOR);
    expect(ghostA.opacity).toBe(GHOST_OPACITY);
    expect(ghostA.transparent).toBe(true);
    expect(ghostA.depthWrite).toBe(false);
    expect(ghostA.map).toBeNull();
    expect(ghostA.metalness).toBe(0);
    expect(ghostA.roughness).toBe(0.9);
    expect(buildingMaterialStyleOf(ghostA).mode).toBe('ghost');

    expect(normalB.color.getHex()).toBe(0xaa3322);
    expect(normalB.emissive.getHex()).toBe(0x112233);
    expect(normalB.map).toBe(map);
    expect(normalB.opacity).toBe(1);
    expect(normalB.transparent).toBe(false);
    expect(normalB.depthWrite).toBe(true);
    expect(buildingMaterialStyleOf(normalB).mode).toBe('normal');

    // ---- 裁剪组从幽灵材质 clone 出来的副本：进入 normal 时能按继承的样式编号恢复贴图
    const clipClone = ghostA.clone() as THREE.MeshStandardMaterial;
    a.mesh.material = clipClone;
    useEditorStore.setState({ mode: 'edit', level: 1, levelDisplayMode: 'ghost' });
    applyBuildingMaterialPolicy();
    const restoredA = a.mesh.material as THREE.MeshStandardMaterial;
    expect(restoredA).toBe(clipClone);
    expect(restoredA.color.getHex()).toBe(0xaa3322);
    expect(restoredA.emissive.getHex()).toBe(0x112233);
    expect(restoredA.map).toBe(map);
    expect(restoredA.opacity).toBe(1);
    expect(restoredA.transparent).toBe(false);
    expect(restoredA.depthWrite).toBe(true);
    // 此时 level 2 非当前层 / 非下层 → 隐藏（但材质不被改成幽灵）
    expect(a.root.visible).toBe(true);
    expect(b.root.visible).toBe(false);
    expect(buildingMaterialStyleOf(b.mesh.material as THREE.Material).mode).toBe('normal');

    // ---- only 模式：仅当前层显示，隐藏层只切 visible
    useEditorStore.setState({ mode: 'edit', level: 2, levelDisplayMode: 'only' });
    applyBuildingMaterialPolicy();
    expect(a.root.visible).toBe(false);
    expect(b.root.visible).toBe(true);
    expect(buildingMaterialStyleOf(a.mesh.material as THREE.Material).mode).toBe('normal');

    // ---- 漫游：全显、不幽灵化（ghost 模式下 level 2 的下一层也按正常显示）
    useEditorStore.setState({ mode: 'walk', level: 1, levelDisplayMode: 'ghost' });
    applyBuildingMaterialPolicy();
    expect(a.root.visible).toBe(true);
    expect(b.root.visible).toBe(true);
    expect((a.mesh.material as THREE.MeshStandardMaterial).color.getHex()).toBe(0xaa3322);
    expect((b.mesh.material as THREE.MeshStandardMaterial).color.getHex()).toBe(0xaa3322);
  });

  it('materialForExport 克隆并还原受管材质，不改场景中的幽灵 / 素模材质', () => {
    const map = new THREE.Texture();
    const shared = new THREE.MeshStandardMaterial({
      color: 0xaa3322,
      map,
      opacity: 1,
      transparent: false,
      depthWrite: true,
    });
    const a = makeRoot(1, shared);
    buildingStageRegistry.setScene(new THREE.Scene());
    register(1, a.root);
    useSceneStore.setState({ buildings: [makeRec(1, 1)] });
    useEditorStore.setState({ mode: 'edit', level: 1, levelDisplayMode: 'ghost' });
    useUiStore.setState({ materialsEnabled: false }); // 素模
    applyBuildingMaterialPolicy();

    const clayMat = a.mesh.material as THREE.MeshStandardMaterial;
    expect(clayMat.color.getHex()).toBe(BUILDING_CLAY_COLOR);
    expect(clayMat.map).toBeNull();

    const exported = materialForExport(clayMat) as THREE.MeshStandardMaterial;
    expect(exported).not.toBe(clayMat);
    expect(exported).not.toBe(shared);
    expect(exported.color.getHex()).toBe(0xaa3322);
    expect(exported.map).toBe(map);
    expect(exported.opacity).toBe(1);
    expect(exported.transparent).toBe(false);
    expect(exported.depthWrite).toBe(true);
    expect(exported.userData.__bldStyleId).toBeUndefined();
    expect(exported.userData.__bldStyleMode).toBeUndefined();

    // 场景里的材质保持素模不受导出影响
    expect(clayMat.color.getHex()).toBe(BUILDING_CLAY_COLOR);
    expect(clayMat.map).toBeNull();

    // 非受管材质原样返回；受管原材质始终克隆（不把场景材质直接交出去）
    const shader = new THREE.ShaderMaterial();
    expect(materialForExport(shader)).toBe(shader);
    const exportedOriginal = materialForExport(shared) as THREE.MeshStandardMaterial;
    expect(exportedOriginal).not.toBe(shared);
    expect(exportedOriginal.color.getHex()).toBe(0xaa3322);
    expect(exportedOriginal.map).toBe(map);
    exported.dispose();
    exportedOriginal.dispose();
  });
});

describe('normal 免克隆（多栋常驻性能）', () => {
  afterEach(() => {
    while (cleanupRoots.length > 0) {
      const root = cleanupRoots.pop();
      if (root) {
        const id = Number(root.name.replace('building.', ''));
        buildingStageRegistry.unregisterRoot(id, root);
      }
    }
    useSceneStore.setState({ buildings: [] });
    useEditorStore.setState({ mode: 'edit', level: 1, levelDisplayMode: 'ghost' });
    useUiStore.setState({ materialsEnabled: true });
  });

  it('normal 常驻：多栋共享同一材质时全程零克隆 → 零样式编号分配', () => {
    const before = buildingMaterialPolicyStats();
    const shared = new THREE.MeshStandardMaterial({ color: 0x224466 });
    const a = makeRoot(1, shared);
    const b = makeRoot(2, shared);
    buildingStageRegistry.setScene(new THREE.Scene());
    register(1, a.root);
    register(2, b.root);
    useSceneStore.setState({ buildings: [makeRec(1, 1), makeRec(2, 1)] });
    useUiStore.setState({ materialsEnabled: true });
    useEditorStore.setState({ mode: 'edit', level: 1, levelDisplayMode: 'only' });

    // 反复触发策略（模拟签名各状态切换），normal 下都不产生克隆 / 样式编号
    for (let i = 0; i < 5; i += 1) applyBuildingMaterialPolicy();
    expect(a.mesh.material).toBe(shared);
    expect(b.mesh.material).toBe(shared);
    expect(buildingMaterialPolicyStats()).toEqual(before);
  });

  it('延迟克隆：先 normal 免克隆，切幽灵才克隆；A 幽灵不影响 B 与共享材质，钩子保留', () => {
    const map = new THREE.Texture();
    const hook = (): void => {};
    const cacheKey = (): string => 'clip-k';
    const shared = new THREE.MeshStandardMaterial({ color: 0x8899aa, map });
    shared.onBeforeCompile = hook;
    shared.customProgramCacheKey = cacheKey;
    (shared as THREE.Material & { __acaSplice?: unknown }).__acaSplice = { key: 'clip-k' };

    const a = makeRoot(1, shared);
    const b = makeRoot(2, shared);
    buildingStageRegistry.setScene(new THREE.Scene());
    register(1, a.root);
    register(2, b.root);
    useSceneStore.setState({ buildings: [makeRec(1, 1), makeRec(2, 2)] });
    useUiStore.setState({ materialsEnabled: true });

    // 先 normal（section 两层都显）
    useEditorStore.setState({ mode: 'edit', level: 2, levelDisplayMode: 'section' });
    applyBuildingMaterialPolicy();
    expect(a.mesh.material).toBe(shared);
    expect(b.mesh.material).toBe(shared);

    // 切幽灵模式：level 1 幽灵、level 2 当前层正常
    useEditorStore.setState({ mode: 'edit', level: 2, levelDisplayMode: 'ghost' });
    applyBuildingMaterialPolicy();
    const ghostA = a.mesh.material as THREE.MeshStandardMaterial;
    const normalB = b.mesh.material as THREE.MeshStandardMaterial;
    expect(ghostA).not.toBe(shared); // 幽灵栋延迟克隆
    expect(normalB).toBe(shared); // 正常栋仍用共享材质
    expect(ghostA.color.getHex()).toBe(GHOST_COLOR);
    expect(ghostA.map).toBeNull();
    expect(ghostA.onBeforeCompile).toBe(hook);
    expect(ghostA.customProgramCacheKey).toBe(cacheKey);
    expect((ghostA as THREE.Material & { __acaSplice?: unknown }).__acaSplice).toEqual({
      key: 'clip-k',
    });
    // 共享材质与正常栋完全未被幽灵化污染
    expect(shared.color.getHex()).toBe(0x8899aa);
    expect(shared.map).toBe(map);
    expect(shared.opacity).toBe(1);
    expect(normalB.color.getHex()).toBe(0x8899aa);

    // 幽灵栋切回 normal：仍用自己那份克隆，按快照恢复（不退回共享材质）
    useEditorStore.setState({ mode: 'edit', level: 1, levelDisplayMode: 'only' });
    applyBuildingMaterialPolicy();
    expect(a.mesh.material).toBe(ghostA);
    expect((a.mesh.material as THREE.MeshStandardMaterial).color.getHex()).toBe(0x8899aa);
    expect((a.mesh.material as THREE.MeshStandardMaterial).map).toBe(map);
  });
});
