/**
 * 古建接入编辑器主场景（阶段 2 批 8）
 * ---------------------------------------------------------------------------
 * 移除阶段 1 的透明 R3F 叠加层：整栋古建由 `buildBuildingRoot()` 命令式装配，
 * 直接 `scene.add()` 到 SceneManager 的主场景 —— 单一 renderer / 单一 scene /
 * 同一套相机与光照（编辑器 sun + 环境光，古建与编辑器物体互相投影、阴影落地面）。
 *
 *   · 注册表 scene / renderer 指向主场景（拾取 / 包围框 / 导出 / 诊断沿用原出口）；
 *   · 每栋一个根 group（name = building.<id>，userData.buildingId），与阶段 1 一致；
 *   · 参数 / 组合实例 / 资产 / 画布尺寸变化 → 重建根并释放旧树；
 *   · 材质策略（楼层显隐 / 幽灵 / 素模）由 `useBuildingMaterialPolicy` 帧驱动；
 *   · 漫游 / 2D / 分屏不再需要隐藏或相机同步：古建本来就在主场景里。
 */
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import type { Object3D, Scene, Texture, WebGLRenderer } from 'three';
import { SceneManager } from '../scene/SceneManager';
import { buildingStageRegistry } from './buildingStageRegistry';
import { planBuildingRebuild } from './buildingRebuildDiff';
import type { BuildingRec } from './types';
import {
  buildBuildingRoot,
  BUILDING_ROOT_ASSET_URLS,
  dgTemplateUrlsOf,
  type BuildingRootAssets,
} from './scene/builders/root';
import {
  disposeBuiltObject,
  BAWANGQUAN_URL,
  DECOR_TEXTURE_URLS,
  DOOR_KNOCKER_URL,
  DOOR_MAIN_LEAF_MIRROR_URL,
  DOOR_MAIN_LEAF_URL,
  GESHAN_LEAF_MIRROR_URL,
  GESHAN_LEAF_URL,
  GESHAN_WINDOW_LEAF_MIRROR_URL,
  GESHAN_WINDOW_LEAF_URL,
  DOOR_NAIL_URL,
  DOOR_PIN_URL,
  PENDENT_FISH_URL,
  RAILING_PILLAR_URL,
  RAILING_VASE_URL,
  WALL_EAVE_URL,
  CORNERBEAM_S_URL,
  CORNERBEAM_URL,
  type DecorAssets,
  DG_BOARD_S_URL,
  DG_BOARD_URL,
  DG_TIAOYAN_URL,
  FANG_BIG_URL,
  FANG_SMALL_URL,
  FANG_TEX_URLS,
  FLYRAFTER_URL,
  GUAYANBAN_URL,
  HANGING_PILLAR_URL,
  PAINT_RED_URL,
  PILLARBASE_URL,
  PILLAR_URL,
  PINGBANFANG_URL,
  PURLIN_URL,
  QUETI_URL,
  RAFTER_URL,
  SHANHUA_TEX_URLS,
  TILE_ASSET_URL,
  YOUEDIANBAN_URL,
} from './scene/builders';
import { useStageAssets, useStageTextures } from './scene/assets';
import { useSceneFrame } from './useSceneFrame';
import { useBuildingMaterialPolicy } from './useBuildingMaterialPolicy';
import { applyLevelVisibility } from '../scene/levelVisibility';
import { useEditorStore } from '../store/useEditorStore';

/** 固定 URL + 当前所有古建（含组合实例）的斗栱模板 URL，去重 */
function assetUrlsOf(buildings: readonly BuildingRec[]): string[] {
  const urls = new Set<string>(BUILDING_ROOT_ASSET_URLS);
  const collect = (b: BuildingRec['b']): void => {
    for (const url of dgTemplateUrlsOf(b)) urls.add(url);
  };
  for (const rec of buildings) {
    collect(rec.b);
    for (const inst of rec.instances ?? []) collect(inst.b);
  }
  return [...urls];
}

/**
 * 画布 CSS 尺寸（定位线 LineMaterial.resolution）：mount 早于 canvas 时按 1×1 起，
 * 之后随主画布尺寸变化更新（窗口 resize / 分屏）。
 */
function useStageResolution(): readonly [number, number] {
  const [size, setSize] = useState<readonly [number, number]>(() => {
    const canvas = SceneManager.getInstance().getCanvas();
    return [canvas?.clientWidth ?? 1, canvas?.clientHeight ?? 1];
  });
  useEffect(() => {
    const update = (): void => {
      const canvas = SceneManager.getInstance().getCanvas();
      const w = Math.max(1, canvas?.clientWidth ?? 1);
      const h = Math.max(1, canvas?.clientHeight ?? 1);
      setSize((prev) => (prev[0] === w && prev[1] === h ? prev : [w, h]));
    };
    update();
    window.addEventListener('resize', update);
    return () => {
      window.removeEventListener('resize', update);
    };
  }, []);
  return size;
}

/** URL → builder 所需资产快照 */
function assetsFrom(
  map: ReadonlyMap<string, Object3D | null>,
  fangTextures: readonly Texture[] | null,
  shanhuaTextures: readonly Texture[] | null,
  decorTextures: readonly Texture[] | null,
): BuildingRootAssets {
  const get = (url: string) => map.get(url) ?? null;
  return {
    pillarBase: get(PILLARBASE_URL),
    pillarBody: get(PILLAR_URL),
    hangingPillar: get(HANGING_PILLAR_URL),
    fangBig: get(FANG_BIG_URL),
    fangSmall: get(FANG_SMALL_URL),
    youedianban: get(YOUEDIANBAN_URL),
    paintRed: get(PAINT_RED_URL),
    queti: get(QUETI_URL),
    bawangquan: get(BAWANGQUAN_URL),
    pingbanfang: get(PINGBANFANG_URL),
    dgTiaoyan: get(DG_TIAOYAN_URL),
    dgBoard: get(DG_BOARD_URL),
    dgBoardS: get(DG_BOARD_S_URL),
    guayanban: get(GUAYANBAN_URL),
    purlin: get(PURLIN_URL),
    rafter: get(RAFTER_URL),
    flyrafter: get(FLYRAFTER_URL),
    cornerbeam: get(CORNERBEAM_URL),
    cornerbeamS: get(CORNERBEAM_S_URL),
    tile: get(TILE_ASSET_URL),
    fangTextures,
    shanhuaTextures,
    dgTemplates: Object.fromEntries(map),
    decorAssets: {
      doorKnocker: get(DOOR_KNOCKER_URL),
      doorNail: get(DOOR_NAIL_URL),
      doorPin: get(DOOR_PIN_URL),
      railingPillar: get(RAILING_PILLAR_URL),
      railingVase: get(RAILING_VASE_URL),
      wallEave: get(WALL_EAVE_URL),
      pendentFish: get(PENDENT_FISH_URL),
      doorMainLeaf: get(DOOR_MAIN_LEAF_URL),
      doorMainLeafMirror: get(DOOR_MAIN_LEAF_MIRROR_URL),
      geshanLeaf: get(GESHAN_LEAF_URL),
      geshanLeafMirror: get(GESHAN_LEAF_MIRROR_URL),
      geshanWindowLeaf: get(GESHAN_WINDOW_LEAF_URL),
      geshanWindowLeafMirror: get(GESHAN_WINDOW_LEAF_MIRROR_URL),
      textures:
        decorTextures === null
          ? null
          : new Map(DECOR_TEXTURE_URLS.map((url, i) => [url, decorTextures[i] ?? null])),
    } as DecorAssets,
  };
}

export interface BuildingOverlayProps {
  /** 场景里的全部古建（来自 useSceneStore，进历史 / 存档） */
  buildings: readonly BuildingRec[];
}

interface MountedRoots {
  scene: Scene | null;
  renderer: WebGLRenderer | null;
  roots: Map<number, { rec: BuildingRec; root: ReturnType<typeof buildBuildingRoot> }>;
  lastBuildings: readonly BuildingRec[] | null;
  lastAssets: ReadonlyMap<string, Object3D | null> | null;
  lastFang: readonly Texture[] | null;
  lastShanhua: readonly Texture[] | null;
  lastDecor: readonly Texture[] | null;
  lastResolution: readonly [number, number] | null;
  lastPick: boolean;
}

/**
 * 兼容阶段 1 的组件名（App.tsx 不改动）：现在只做主场景挂载，不再产出画布。
 */
export function BuildingOverlay({ buildings }: BuildingOverlayProps): JSX.Element {
  const urls = useMemo(() => assetUrlsOf(buildings), [buildings]);
  const assets = useStageAssets(urls);
  const fangTextures = useStageTextures(FANG_TEX_URLS);
  const shanhuaTextures = useStageTextures(SHANHUA_TEX_URLS);
  const decorTextures = useStageTextures(DECOR_TEXTURE_URLS);
  const resolution = useStageResolution();
  /** 装修 / 踏跺点选工具激活时才给柱身打拾取标记，平时保持静态合批 */
  const pickEnabled = useEditorStore(
    (state) => state.tool === 'building_decor' || state.tool === 'building_step',
  );

  const mounted = useRef<MountedRoots>({
    scene: null,
    renderer: null,
    roots: new Map(),
    lastBuildings: null,
    lastAssets: null,
    lastFang: null,
    lastShanhua: null,
    lastDecor: null,
    lastResolution: null,
    lastPick: false,
  });

  // 每帧同步：等 SceneManager mount 完成 + 资产就绪后一次性建根；签名未变零开销。
  useSceneFrame(() => {
    const state = mounted.current;
    const manager = SceneManager.getInstance();
    const scene = manager.getScene();
    const renderer = manager.getRenderer();
    if (scene === null || renderer === null) return;

    if (scene !== state.scene || renderer !== state.renderer) {
      // 场景重建（manager.dispose + mount）：旧根随旧 scene 一起销毁，只清注册表引用
      for (const [id, item] of state.roots) buildingStageRegistry.unregisterRoot(id, item.root);
      state.roots.clear();
      state.scene = scene;
      state.renderer = renderer;
      state.lastBuildings = null;
      buildingStageRegistry.setScene(scene);
      buildingStageRegistry.setRenderer(renderer);
    }

    if (assets === null) return;

    // 资产 / 贴图 / 分辨率 / 拾取开关是整棵树的装配输入 → 全量重建；
    // 仅 buildings 记录变化 → 按 id 增量重建，未变化的根原样保留。
    const globalChanged =
      state.lastBuildings === null ||
      state.lastAssets !== assets ||
      state.lastFang !== fangTextures ||
      state.lastShanhua !== shanhuaTextures ||
      state.lastDecor !== decorTextures ||
      state.lastResolution !== resolution ||
      state.lastPick !== pickEnabled;

    if (globalChanged || state.lastBuildings !== buildings) {
      const mounted = new Map<number, BuildingRec>();
      for (const [id, item] of state.roots) mounted.set(id, item.rec);
      const plan = planBuildingRebuild(mounted, buildings, globalChanged);

      for (const id of plan.removeIds) {
        const item = state.roots.get(id);
        if (item === undefined) continue;
        scene.remove(item.root);
        buildingStageRegistry.unregisterRoot(id, item.root);
        disposeBuiltObject(item.root);
        state.roots.delete(id);
      }
      // 几何未变的根：只更新缓存里的记录引用，不碰场景对象与 GPU 资源
      for (const rec of plan.keep) {
        const item = state.roots.get(rec.id);
        if (item !== undefined) item.rec = rec;
      }
      if (plan.build.length > 0) {
        const snapshot = assetsFrom(assets, fangTextures, shanhuaTextures, decorTextures);
        for (const rec of plan.build) {
          const root = buildBuildingRoot({
            rec,
            assets: snapshot,
            resolution,
            pickEnabled,
            batchStatics: true,
          });
          scene.add(root);
          buildingStageRegistry.registerRoot(rec.id, root);
          state.roots.set(rec.id, { rec, root });
        }
      }
      // 楼层 / 名称等不改几何的字段也要立刻刷新显隐与材质策略（不等下一帧）
      applyLevelVisibility();
    }
    state.lastBuildings = buildings;
    state.lastAssets = assets;
    state.lastFang = fangTextures;
    state.lastShanhua = shanhuaTextures;
    state.lastDecor = decorTextures;
    state.lastResolution = resolution;
    state.lastPick = pickEnabled;
  });

  useBuildingMaterialPolicy();

  // 卸载：从主场景摘除并释放自建资源；恢复注册表引用
  useEffect(
    () => () => {
      const state = mounted.current;
      const scene = state.scene ?? SceneManager.getInstance().getScene();
      for (const [id, item] of state.roots) {
        scene?.remove(item.root);
        buildingStageRegistry.unregisterRoot(id, item.root);
        disposeBuiltObject(item.root);
      }
      state.roots.clear();
      buildingStageRegistry.setScene(null);
      buildingStageRegistry.setRenderer(null);
    },
    [],
  );

  const placeholder: CSSProperties = { display: 'none' };
  return <div data-building-overlay style={placeholder} aria-hidden="true" />;
}
