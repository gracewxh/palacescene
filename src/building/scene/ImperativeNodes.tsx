/**
 * 命令式构件的 R3F 挂载节点（阶段 2 过渡层）
 * ---------------------------------------------------------------------------
 * 阶段 2 按构件逐步把 Stage.tsx 的 R3F 组件替换为 `scene/builders/*` 的
 * `buildXxx(): Object3D`。替换后仍挂在原 R3F 叠加层 Canvas 里（同一套相机 /
 * 灯光 / 阴影 / 材质策略），用 `<primitive object={...} />` 挂载，从而可以和
 * 原 R3F 分支做逐像素截图对照（见 scripts/shot-building.mjs）。
 *
 * 复用 / 释放逻辑在 `useImperativeObject.ts`（deps 口径：SPEC_DEPS 字段值 + 柱网）。
 * 资产 / 贴图未就绪时构建器返回空 group（与 R3F Suspense fallback 同口径），
 * 加载完成后 `useStageAsset / useStageTextures` 触发重渲染并重建为资产版本。
 */
import { useEffect, useRef, type ReactNode } from 'react';
import { useThree } from '@react-three/fiber';
import { useSceneFrame } from '../useSceneFrame';
import type { Group } from 'three';
import { SPEC_DEPS, type BData, type ClipRegion, type DgMask } from '../core/spec';
import {
  buildBawangquan,
  buildBeams,
  buildDougong,
  buildEfang,
  buildJinfang,
  buildOctagonFrame,
  buildPillarAxes,
  buildPillarGrid,
  buildPingzuo,
  buildPurlin,
  buildQueti,
  buildRafters,
  buildSteps,
  buildTaiming,
  buildTileLayer,
  buildUpperFrame,
  buildWangban,
  applyClayMode,
  BAWANGQUAN_URL,
  CORNERBEAM_S_URL,
  CORNERBEAM_URL,
  createClayModeState,
  createShadowFitState,
  createSpliceRuntimeState,
  createStaticShadowState,
  disposeClayMode,
  DG_BOARD_S_URL,
  DG_BOARD_URL,
  DG_TIAOYAN_URL,
  dgStyleOf,
  dgTemplateUrl,
  FANG_BIG_URL,
  FANG_SMALL_URL,
  FANG_TEX_URLS,
  FLYRAFTER_URL,
  GUAYANBAN_URL,
  HANGING_PILLAR_URL,
  installStaticShadow,
  PAINT_RED_URL,
  PILLARBASE_URL,
  PILLAR_URL,
  PINGBANFANG_URL,
  PURLIN_URL,
  QUETI_URL,
  RAFTER_DEPS,
  RAFTER_URL,
  restoreStaticShadow,
  SHANHUA_TEX_URLS,
  syncClayMode,
  syncShadowFit,
  syncSpliceRuntime,
  syncStaticShadow,
  TILE_APPEARANCE_DEPS,
  TILE_ASSET_URL,
  TILE_DEPS,
  WANGBAN_DEPS,
  YOUEDIANBAN_URL,
} from './builders';
import { preloadStageAsset, preloadStageTexture, useStageAsset, useStageTextures } from './assets';
import { fieldValues, useImperativeObject } from './useImperativeObject';

/* 资产预取（对应 Stage.tsx 的 useGLTF.preload；无 DOM 环境自动跳过） */
if (typeof window !== 'undefined' && typeof ResizeObserver !== 'undefined') {
  for (const url of [
    PILLARBASE_URL,
    PILLAR_URL,
    HANGING_PILLAR_URL,
    FANG_BIG_URL,
    FANG_SMALL_URL,
    YOUEDIANBAN_URL,
    PAINT_RED_URL,
    QUETI_URL,
    BAWANGQUAN_URL,
    PINGBANFANG_URL,
    DG_TIAOYAN_URL,
    DG_BOARD_URL,
    DG_BOARD_S_URL,
    GUAYANBAN_URL,
    PURLIN_URL,
    RAFTER_URL,
    FLYRAFTER_URL,
    CORNERBEAM_URL,
    CORNERBEAM_S_URL,
    TILE_ASSET_URL,
  ]) {
    void preloadStageAsset(url);
  }
  for (const url of [...FANG_TEX_URLS, ...SHANHUA_TEX_URLS]) {
    void preloadStageTexture(url);
  }
}

/** 台明（替代 Stage.tsx 的 `TaimingPlatform`） */
export function TaimingNode({
  b,
  netX,
  netY,
  order = 0,
}: {
  b: BData;
  netX?: readonly number[];
  netY?: readonly number[];
  order?: number;
}): JSX.Element {
  const needGrid = netX === undefined || netY === undefined;
  const object = useImperativeObject(
    () => buildTaiming({ b, netX, netY, order }),
    [
      ...fieldValues(b, SPEC_DEPS.getTaimingData),
      ...(needGrid ? fieldValues(b, SPEC_DEPS.getFloorGrid) : []),
      ...(netX ?? []),
      ...(netY ?? []),
      order,
    ],
  );
  return <primitive object={object} />;
}

/** 踏跺（替代 Stage.tsx 的 `Steps` + `PrismMesh`） */
export function StepsNode({
  b,
  netX,
  netY,
}: {
  b: BData;
  netX?: readonly number[];
  netY?: readonly number[];
}): JSX.Element {
  const needGrid = netX === undefined || netY === undefined;
  const object = useImperativeObject(
    () => buildSteps({ b, netX, netY }),
    [
      ...fieldValues(b, SPEC_DEPS.getStepData),
      ...(needGrid ? fieldValues(b, SPEC_DEPS.getFloorGrid) : []),
      ...(netX ?? []),
      ...(netY ?? []),
    ],
  );
  return <primitive object={object} />;
}

/**
 * 柱网（替代 Stage.tsx 的 `PillarGrid` + `PillarBases` / `PillarBodies` /
 * `HangingPillars` / `ProceduralBases` / `ProceduralBodies`）。
 *
 * 资产异步加载：未就绪时构建器按 `assets` 缺省走程序化占位（与 R3F 分支
 * `<Suspense fallback={<ProceduralBases/>}>` 一致）；三份 GLB 各自加载完成后
 * hook 触发重渲染，deps 里的 scene 引用变化 → 重建为资产版本。
 * 柱网轴线单独一个对象：resize 只重建轴线（LineMaterial.resolution 随画布变）。
 */
export function PillarGridNode({
  b,
  netX,
  netY,
  onPick,
  picked,
}: {
  b: BData;
  netX?: readonly number[];
  netY?: readonly number[];
  onPick?: (id: string) => void;
  picked?: readonly string[];
}): JSX.Element {
  const baseScene = useStageAsset(PILLARBASE_URL);
  const bodyScene = useStageAsset(PILLAR_URL);
  const hangingScene = useStageAsset(HANGING_PILLAR_URL);
  const size = useThree((state) => state.size);
  const needGrid = netX === undefined || netY === undefined;
  const pickedKey = picked?.join('\u0001') ?? '';

  const pillars = useImperativeObject(
    () =>
      buildPillarGrid({
        b,
        netX,
        netY,
        assets: { base: baseScene, body: bodyScene, hanging: hangingScene },
        picked,
        onPick,
      }),
    [
      ...fieldValues(b, SPEC_DEPS.getPillarData),
      ...(needGrid ? fieldValues(b, SPEC_DEPS.getFloorGrid) : []),
      ...(netX ?? []),
      ...(netY ?? []),
      pickedKey,
      onPick,
      baseScene,
      bodyScene,
      hangingScene,
    ],
  );

  const axes = useImperativeObject(
    () => buildPillarAxes({ b, netX, netY, resolution: [size.width, size.height] }),
    [
      ...fieldValues(b, SPEC_DEPS.getFloorGrid),
      ...(netX ?? []),
      ...(netY ?? []),
      size.width,
      size.height,
    ],
  );

  return (
    <>
      <primitive object={pillars} />
      <primitive object={axes} />
    </>
  );
}

/**
 * 额枋族 + 金枋（替代 Stage.tsx 的 `Fangs` / `Jinfangs` / `FangBeamMesh`）。
 * 彩画 8 张贴图全部就绪才产出额枋（同 R3F Suspense）；垫板 / 金枋各自资产就绪即可出。
 */
export function EfangNode({
  b,
  netX,
  netY,
}: {
  b: BData;
  netX?: readonly number[];
  netY?: readonly number[];
}): JSX.Element {
  const bigBase = useStageAsset(FANG_BIG_URL);
  const smallBase = useStageAsset(FANG_SMALL_URL);
  const youedianban = useStageAsset(YOUEDIANBAN_URL);
  const paintRed = useStageAsset(PAINT_RED_URL);
  const textures = useStageTextures(FANG_TEX_URLS);
  const needGrid = netX === undefined || netY === undefined;

  const fangs = useImperativeObject(
    () =>
      buildEfang({
        b,
        netX,
        netY,
        assets: { bigBase, smallBase, youedianban, textures },
      }),
    [
      ...fieldValues(b, SPEC_DEPS.getEfangData),
      ...(needGrid ? fieldValues(b, SPEC_DEPS.getFloorGrid) : []),
      ...(netX ?? []),
      ...(netY ?? []),
      bigBase,
      smallBase,
      youedianban,
      textures,
    ],
  );

  const jinfangs = useImperativeObject(
    () => buildJinfang({ b, netX, netY, scene: paintRed }),
    [
      ...fieldValues(b, SPEC_DEPS.getJinfangData),
      ...(needGrid ? fieldValues(b, SPEC_DEPS.getFloorGrid) : []),
      ...(netX ?? []),
      ...(netY ?? []),
      paintRed,
    ],
  );

  return (
    <>
      <primitive object={fangs} />
      <primitive object={jinfangs} />
    </>
  );
}

/** 雀替（替代 Stage.tsx 的 `Queti`） */
export function QuetiNode({
  b,
  netX,
  netY,
}: {
  b: BData;
  netX?: readonly number[];
  netY?: readonly number[];
}): JSX.Element {
  const scene = useStageAsset(QUETI_URL);
  const needGrid = netX === undefined || netY === undefined;
  const object = useImperativeObject(
    () => buildQueti({ b, netX, netY, scene }),
    [
      ...fieldValues(b, SPEC_DEPS.getQuetiData),
      ...(needGrid ? fieldValues(b, SPEC_DEPS.getFloorGrid) : []),
      ...(netX ?? []),
      ...(netY ?? []),
      scene,
    ],
  );
  return <primitive object={object} />;
}

/** 霸王拳（替代 Stage.tsx 的 `Bawangquans`） */
export function BawangquanNode({
  b,
  netX,
  netY,
}: {
  b: BData;
  netX?: readonly number[];
  netY?: readonly number[];
}): JSX.Element {
  const scene = useStageAsset(BAWANGQUAN_URL);
  const needGrid = netX === undefined || netY === undefined;
  const object = useImperativeObject(
    () => buildBawangquan({ b, netX, netY, scene }),
    [
      ...fieldValues(b, SPEC_DEPS.getBawangquanData),
      ...(needGrid ? fieldValues(b, SPEC_DEPS.getFloorGrid) : []),
      ...(netX ?? []),
      ...(netY ?? []),
      scene,
    ],
  );
  return <primitive object={object} />;
}

/** 梁架首层穿插枋（替代 Stage.tsx 的 `Beams` / `Ties`） */
export function BeamsNode({ b }: { b: BData }): JSX.Element {
  const object = useImperativeObject(
    () => buildBeams({ b }),
    fieldValues(b, SPEC_DEPS.getBeamData),
  );
  return <primitive object={object} />;
}

/** 上层梁架（替代 Stage.tsx 的 `UpperFrame` / `BeamMesh` / `FrameBoxes`） */
export function UpperFrameNode({ b }: { b: BData }): JSX.Element {
  const object = useImperativeObject(
    () => buildUpperFrame({ b }),
    fieldValues(b, SPEC_DEPS.getUpperFrameData),
  );
  return <primitive object={object} />;
}

/** 斗栱层依赖键（与 Stage.tsx `DougongLayer` 的 memo 比较口径一致） */
const DOUGONG_DEPS: readonly (keyof BData)[] = [
  ...new Set<keyof BData>([
    ...SPEC_DEPS.getDougongLayout,
    ...SPEC_DEPS.getDgFangData,
    'dg_scale',
    'dg_style',
    'roof_style',
  ]),
];

/**
 * 斗栱层（替代 Stage.tsx 的 `DougongLayer` / `Pingbanfangs` / `DgKindLayer` / `DgFangs`）。
 * 平板枋 / 枋子 / 垫板资产与当前档位的三类斗栱模板全部就绪后重建；
 * 模板未就绪时对应类为空 group（与 Suspense fallback 同口径）。
 */
export function DougongNode({ b, hide }: { b: BData; hide?: DgMask | null }): JSX.Element {
  const style = dgStyleOf(b.dg_style);
  const balcony = b.roof_style === 9;
  const pingbanfang = useStageAsset(PINGBANFANG_URL);
  const fangBig = useStageAsset(FANG_BIG_URL);
  const dgTiaoyan = useStageAsset(DG_TIAOYAN_URL);
  const dgBoard = useStageAsset(DG_BOARD_URL);
  const dgBoardS = useStageAsset(DG_BOARD_S_URL);
  const cornerUrl = dgTemplateUrl('corner', style, balcony);
  const pillarUrl = dgTemplateUrl('pillar', style, balcony);
  const fillgapUrl = dgTemplateUrl('fillgap', style, balcony);
  const cornerTpl = useStageAsset(cornerUrl);
  const pillarTpl = useStageAsset(pillarUrl);
  const fillgapTpl = useStageAsset(fillgapUrl);

  const object = useImperativeObject(
    () =>
      buildDougong({
        b,
        hide,
        assets: {
          pingbanfang,
          fangBig,
          dgTiaoyan,
          dgBoard,
          dgBoardS,
          dgTemplates: {
            [cornerUrl]: cornerTpl,
            [pillarUrl]: pillarTpl,
            [fillgapUrl]: fillgapTpl,
          },
        },
      }),
    [
      ...fieldValues(b, DOUGONG_DEPS),
      hide,
      pingbanfang,
      fangBig,
      dgTiaoyan,
      dgBoard,
      dgBoardS,
      cornerUrl,
      pillarUrl,
      fillgapUrl,
      cornerTpl,
      pillarTpl,
      fillgapTpl,
    ],
  );
  return <primitive object={object} />;
}

/** 平坐（替代 Stage.tsx 的 `Pingzuo` / `RailingRunView`；仅 roof_style=9 挂载） */
export function PingzuoNode({ b }: { b: BData }): JSX.Element {
  const guayanban = useStageAsset(GUAYANBAN_URL);
  const object = useImperativeObject(
    () => buildPingzuo({ b, guayanban }),
    [...fieldValues(b, SPEC_DEPS.getPingzuoData), guayanban],
  );
  return <primitive object={object} />;
}

/** 檩条（替代 Stage.tsx 的 `PurlinSolid`） */
export function PurlinNode({ b }: { b: BData }): JSX.Element {
  const scene = useStageAsset(PURLIN_URL);
  const object = useImperativeObject(
    () => buildPurlin({ b, scene }),
    [...fieldValues(b, SPEC_DEPS.getPurlinPos), scene],
  );
  return <primitive object={object} />;
}

/**
 * 椽架（替代 Stage.tsx 的 `RafterSkeleton` / `RafterSolidMesh` / `CornerEave` /
 * `RoundRafterBatch` / `RafterBatch`）。定位线 LineMaterial.resolution 随画布尺寸，
 * 所以 size 进 deps（同 PillarGridNode 的轴线）。
 */
export function RafterNode({ b }: { b: BData }): JSX.Element {
  const rafter = useStageAsset(RAFTER_URL);
  const flyrafter = useStageAsset(FLYRAFTER_URL);
  const cornerbeam = useStageAsset(CORNERBEAM_URL);
  const cornerbeamS = useStageAsset(CORNERBEAM_S_URL);
  const size = useThree((state) => state.size);
  const object = useImperativeObject(
    () =>
      buildRafters({
        b,
        resolution: [size.width, size.height],
        assets: { rafter, flyrafter, cornerbeam, cornerbeamS },
      }),
    [
      ...fieldValues(b, RAFTER_DEPS),
      rafter,
      flyrafter,
      cornerbeam,
      cornerbeamS,
      size.width,
      size.height,
    ],
  );
  return <primitive object={object} />;
}

/** 望板（替代 Stage.tsx 的 `WangbanLayer`；三张山花贴图就绪后产出） */
export function WangbanNode({ b }: { b: BData }): JSX.Element {
  const textures = useStageTextures(SHANHUA_TEX_URLS);
  const object = useImperativeObject(
    () => buildWangban({ b, textures }),
    [...fieldValues(b, WANGBAN_DEPS), textures],
  );
  return <primitive object={object} />;
}

/**
 * 瓦作（替代 Stage.tsx 的 `TileLayer` + `TileBatch` / `AssetLoader` /
 * `CutTiles` / `CutRidge` / `LudingBoards` / `BentRidge`）。
 * 内部按 `cuts.target` 自行包瓦面 / 屋脊两棵裁剪子树（见 builders/tile.ts）。
 */
export function TileNode({
  b,
  cuts,
  ridgeExempt,
  hideRidges,
}: {
  b: BData;
  cuts?: readonly ClipRegion[];
  ridgeExempt?: boolean;
  hideRidges?: boolean;
}): JSX.Element {
  const scene = useStageAsset(TILE_ASSET_URL);
  const object = useImperativeObject(
    () => buildTileLayer({ b, scene, cuts, ridgeExempt, hideRidges }),
    [
      ...fieldValues(b, [...TILE_DEPS, ...TILE_APPEARANCE_DEPS]),
      cuts,
      ridgeExempt,
      hideRidges,
      scene,
    ],
  );
  return <primitive object={object} />;
}

/**
 * 八角攒尖亭（替代 Stage.tsx 的 `OctagonFrame` / `OctagonRafters` / `OctagonTiles`）。
 * 独立数据层（`getOctagon*`），不读四角亭檩位 / 椽位；按整个 `b` 与资产就绪情况重建。
 */
export function OctagonNode({ b }: { b: BData }): JSX.Element {
  const style = dgStyleOf(b.dg_style);
  const pillar = useStageAsset(PILLAR_URL);
  const fangBig = useStageAsset(FANG_BIG_URL);
  const fangTextures = useStageTextures(FANG_TEX_URLS);
  const cornerUrl = dgTemplateUrl('corner', style);
  const fillgapUrl = dgTemplateUrl('fillgap', style);
  const dgCorner = useStageAsset(cornerUrl);
  const dgFillgap = useStageAsset(fillgapUrl);
  const dgTiaoyan = useStageAsset(DG_TIAOYAN_URL);
  const dgBoard = useStageAsset(DG_BOARD_URL);
  const dgBoardS = useStageAsset(DG_BOARD_S_URL);
  const rafter = useStageAsset(RAFTER_URL);
  const flyrafter = useStageAsset(FLYRAFTER_URL);
  const tile = useStageAsset(TILE_ASSET_URL);
  const purlin = useStageAsset(PURLIN_URL);

  const object = useImperativeObject(
    () =>
      buildOctagonFrame({
        b,
        assets: {
          pillar,
          fangBig,
          fangTextures,
          dgCorner,
          dgFillgap,
          dgTiaoyan,
          dgBoard,
          dgBoardS,
          rafter,
          flyrafter,
          tile,
          purlin,
        },
      }),
    [
      b,
      style,
      pillar,
      fangBig,
      fangTextures,
      dgCorner,
      dgFillgap,
      dgTiaoyan,
      dgBoard,
      dgBoardS,
      rafter,
      flyrafter,
      tile,
      purlin,
    ],
  );
  return <primitive object={object} />;
}

/**
 * 拼接裁剪 / 静态合批（替代 Stage.tsx 的 `ClipWrap` + 其内部 `ClipGroup` /
 * `SpliceGroup` / `StaticOnly` / `StaticBatcher`）。
 *
 * 用 R3F `<group>` 承载 children（其中可能是命令式构件的 `<primitive>` 或其它
 * R3F 节点），每帧按「裁剪签名 + 场景结构 + rev」同步一次（签名未变零遍历）：
 *   · 无裁剪 → 仅静态合批；
 *   · 全 union → three 裁剪面（克隆材质挂 `clippingPlanes`，需开 localClippingEnabled）；
 *   · 含 intersect → fragment shader 裁剪（uniform 平面数组，嵌套合并）。
 */
export function ImperativeClipWrap({
  cuts,
  rev,
  children,
}: {
  cuts: readonly ClipRegion[];
  rev?: unknown;
  children: ReactNode;
}): JSX.Element {
  const ref = useRef<Group>(null);
  const state = useRef(createSpliceRuntimeState());
  const gl = useThree((s) => s.gl);
  const allUnion = cuts.length > 0 && cuts.every((c) => c.mode === 'union');

  useEffect(() => {
    if (allUnion) gl.localClippingEnabled = true;
  }, [gl, allUnion]);

  useSceneFrame(() => {
    const root = ref.current;
    if (!root) return;
    syncSpliceRuntime(
      root,
      state.current,
      cuts,
      rev,
      gl.info.memory.geometries,
      gl.info.memory.textures,
    );
  });

  return <group ref={ref}>{children}</group>;
}

/**
 * 场景效果命令式入口（替代 Stage.tsx 的 `ClayMode / StaticShadow / ShadowFit`）。
 *
 * 三者都收敛到 `builders/effects.ts` 的纯函数状态机，帧驱动走 SceneManager 的
 * 主循环（`useSceneFrame`）；编辑器叠加层里素模仍由 `materialPolicy.ts` 接管，
 * 这里 clay=false 时仅同步静态阴影 / 阴影相机适配。批 8 挂进主场景后同一套
 * 状态机继续生效，无需再写一份 R3F 版本。
 */
export function SceneEffects({ b, clay = false }: { b: BData; clay?: boolean }): null {
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  const shadow = useRef(createStaticShadowState());
  const fit = useRef(createShadowFitState());
  const clayState = useRef(createClayModeState());

  useEffect(() => {
    const state = shadow.current;
    installStaticShadow(gl, state, b);
    return () => {
      restoreStaticShadow(gl, state);
    };
    // rev 初值只在挂载时记录，后续变化由 useSceneFrame 内的 sync 处理
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gl]);

  useEffect(() => {
    const state = clayState.current;
    return () => {
      disposeClayMode(state, scene);
    };
  }, [scene]);

  useSceneFrame(() => {
    syncStaticShadow(gl, scene, shadow.current, b);
    syncShadowFit(gl, scene, fit.current, b);
    // 编辑器叠加层的素模由 materialPolicy 接管（clay 恒为 false）；此时不要重复写
    // shadowMap.enabled，否则会把「素模关阴影」覆盖回 true。只有显式 clay=true
    // （历史 Stage 对照壳）或刚从素模切回时才让本状态机处理。
    if (clay || clayState.current.lastOn === true) {
      applyClayMode(clayState.current, gl, scene, clay, b);
      syncClayMode(clayState.current, gl, scene, clay);
    }
  });

  return null;
}
