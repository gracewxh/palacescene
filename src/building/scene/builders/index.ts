/**
 * 古建命令式构件构建器（阶段 2 方案 B）
 * ---------------------------------------------------------------------------
 * 每个 `buildXxx(input)` 返回一棵 THREE.Object3D（不依赖 React / R3F）：
 *   · 输入：`BData` + 实测柱网等已派生量（与 Stage.tsx 对照组件同一 spec 口径）
 *   · 输出：几何 / 材质 / 实例矩阵与 R3F 对照件逐项一致的对象树
 *   · 释放：`disposeBuiltObject()`（共享资源以 `__stageShared` 标记跳过）
 *
 * 已替换的构件清单与依赖顺序见 `../pieces.ts`（STAGE_PIECES）。
 */
export { disposeBuiltObject, isSharedResource, markShared, unmarkShared } from './dispose';
export { buildTaiming, taimingBoxesFromItems, TAIMING_COLORS } from './taiming';
export type { TaimingBox, TaimingBuildInput } from './taiming';
export { buildSteps, prismGeometry, STEP_STONE } from './steps';
export type { StepsBuildInput } from './steps';
export {
  buildHangingPillars,
  buildPillarAxes,
  buildPillarBases,
  buildPillarBodies,
  buildPillarGrid,
  buildProceduralBases,
  buildProceduralBodies,
  hangingHeadDrop,
  pillarPartsFromData,
  ASSET_PILLAR_D,
  HANGING_PILLAR_URL,
  HP_SRC,
  PILLARBASE_URL,
  PILLAR_URL,
  PILLAR_AXIS_COLOR,
  BASE_DRUM_COLOR,
  BODY_FALLBACK_COLOR,
  COLUMN_STONE_COLOR,
  MARK_COLOR,
  RESERVE_COLOR,
} from './pillars';
export type {
  BaseItem,
  BodyItem,
  HangingItem,
  PillarAxesBuildInput,
  PillarGridAssets,
  PillarGridBuildInput,
  PillarParts,
} from './pillars';
/* 批 3：额枋族 / 雀替 / 霸王拳 / 梁架 / 上层梁架 */
export { buildSolidAsset, markAssetResources, tileLongAxisTexture } from './solid';
export type { SolidAssetBuildInput } from './solid';
export { buildAssetBatch } from './batch';
export type { AssetBatchInput } from './batch';
export {
  buildEfang,
  buildJinfang,
  fangBeamGeometry,
  fangBeamGeometryCached,
  fangMaterialOf,
  roundedPolygon,
  FANG_BEVEL,
  FANG_BIG_URL,
  FANG_SMALL_URL,
  FANG_TEX_KEYS,
  FANG_TEX_URLS,
  PAINT_RED_BASE_DIM,
  PAINT_RED_URL,
  YOUEDIANBAN_BASE_DIM,
  YOUEDIANBAN_URL,
} from './efang';
export type { EfangAssets, EfangBuildInput, JinfangBuildInput } from './efang';
export { buildQueti, quetiTemplates, QUETI_URL } from './queti';
export type { QuetiBuildInput } from './queti';
/* ACA 装修层 */
export {
  batchStaticDecorGroup,
  buildDecorations,
  DECOR_ASSET_URLS,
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
} from './decor';
export type {
  DecorAssets,
  DecorBuildInput,
  DecorPlanLeafAsset,
  DecorTexKey,
} from './decor';
export { buildBawangquan, BAWANGQUAN_ASSET_DIM, BAWANGQUAN_URL } from './bawangquan';
export type { BawangquanBuildInput } from './bawangquan';
export { buildBeams, BEAM_COLOR, TIE_COLOR } from './beams';
export type { BeamsBuildInput } from './beams';
export { beamGeometry, buildUpperFrame, FRAME_BOX_COLOR } from './upperFrame';
export type { UpperFrameBuildInput } from './upperFrame';
/* 批 4：斗栱 / 平坐 */
export {
  buildDgFangs,
  buildDgKindLayer,
  buildDougong,
  buildPingbanfangs,
  dgParts,
  dgStyleOf,
  dgTemplateUrl,
  dgYaw,
  stretchTiaojian,
  DG_BALCONY_EXPORTED,
  DG_BOARD_BASE_DIM,
  DG_BOARD_S_BASE_DIM,
  DG_BOARD_S_URL,
  DG_BOARD_URL,
  DG_STYLE_EXPORTED,
  DG_TIAOYAN_BASE_DIM,
  DG_TIAOYAN_URL,
  PINGBANFANG_BASE_DIM,
  PINGBANFANG_URL,
} from './dougong';
export type {
  DgAssetKind,
  DgFangsAssets,
  DgFangsBuildInput,
  DgKindLayerInput,
  DgPart,
  DougongAssets,
  DougongBuildInput,
} from './dougong';
export {
  buildPingzuo,
  buildRailingRun,
  railingItems,
  GUAYANBAN_ASPECT,
  GUAYANBAN_BASE_DIM,
  GUAYANBAN_URL,
  PINGZUO_COLOR,
  RAILING_RED,
  RAILING_VASE_COLOR,
  RAILING_WOOD,
  VASE_RADIUS,
} from './pingzuo';
export type { PingzuoBuildInput } from './pingzuo';
/* 批 5：檩 / 椽 / 望板 */
export {
  buildPurlin,
  purlinSolids,
  PURLIN_URL,
  PURLIN_BASE_DIM,
  PURLIN_BOX_COLOR,
  PURLIN_RADIUS_DK,
  BAN_DROP_DK,
  FANG_DROP_DK,
  FUJIMU_RISE_DK,
} from './purlin';
export type { PurlinBuildInput, PurlinBox, PurlinCyl, PurlinSolids } from './purlin';
export {
  buildCornerEave,
  buildRafterBatch,
  buildRafterExtrudeGeometry,
  buildRafterGuide,
  buildRafterItems,
  buildRafterSolid,
  buildRafterSolids,
  buildRafters,
  buildRoundRafters,
  boxQuaternionUpright,
  clipSegmentByBisect,
  dressJiaoliangGeometry,
  longestAxis,
  placeSolidSegment,
  prepareRafterTemplate,
  rafterSectionOf,
  solidAssetParts,
  solidSegmentMatrix,
  splitRafterSolids,
  vectorsToWorld,
  CORNERBEAM_BASE_DIM,
  CORNERBEAM_S_BASE_DIM,
  CORNERBEAM_S_URL,
  CORNERBEAM_URL,
  FLYRAFTER_BASE_DIM,
  FLYRAFTER_URL,
  RAFTER_BASE_DIM,
  RAFTER_BATCH_KEYS,
  RAFTER_DEPS,
  RAFTER_STYLE,
  RAFTER_URL,
  ROUND_RAFTER_GEO,
} from './rafter';
export type {
  RafterAssetTemplates,
  RafterAssets,
  RafterBuildInput,
  RafterBuilt,
  RafterGuide,
  RafterSection,
  RafterSolid,
} from './rafter';
export { buildWangban, SHANHUA_NORMAL_SCALE, SHANHUA_TEX_URLS, WANGBAN_DEPS } from './wangban';
export type { WangbanBuildInput } from './wangban';
/* 批 6：瓦作 / 八角亭 / 拼接裁剪 */
export {
  buildBentRidges,
  buildCutRidge,
  buildCutTiles,
  buildLudingBoards,
  buildTileAssetLoader,
  buildTileBatch,
  buildTileLayer,
  computeTileBatches,
  tileDataOf,
  TILE_APPEARANCE_DEPS,
  TILE_ASSET_URL,
  TILE_DEPS,
} from './tile';
export type { CutTile, TileBatches, TileData, TileLayerBuildInput } from './tile';
export { buildOctagonFrame } from './octagon';
export type { OctagonAssets, OctagonBuildInput } from './octagon';
export {
  ACA_CLIP_MAX_PLANES,
  ACA_CLIP_MAX_REGIONS,
  applyClipWrapToTree,
  applyShaderClipping,
  applyUnionClipping,
  attachSpliceMaterial,
  buildSpliceSpec,
  clipKeyOf,
  clipPlanesOf,
  combineSpliceSpec,
  createSpliceRuntimeState,
  createStaticBatchState,
  spliceKeyOf,
  syncSpliceRuntime,
  syncStaticBatch,
} from './splice';
export type {
  AcaSpliceMaterial,
  AcaSpliceSpec,
  SpliceRuntimeState,
  StaticBatchState,
} from './splice';
/* 批 7：场景效果（React 无关的阴影 / 素模策略） */
export {
  applyClayMode,
  bumpShadowUpdate,
  createClayModeState,
  createShadowFitState,
  createStaticShadowState,
  disposeClayMode,
  findShadowLight,
  installStaticShadow,
  isClayReplaceable,
  restoreStaticShadow,
  sceneSignature,
  syncClayMode,
  syncShadowFit,
  syncStaticShadow,
  CLAY_COLOR,
  SHADOW_MAP_SIZE,
  SHADOW_PAD,
} from './effects';
export type { ClayModeState, ShadowFitState, StaticShadowState } from './effects';
/* 批 8：整栋命令式总装（古建挂进编辑器主场景） */
export {
  buildBuildingRoot,
  BUILDING_ROOT_ASSET_URLS,
  BUILDING_ROOT_TEXTURE_URLS,
  dgTemplateUrlsOf,
} from './root';
export type { BuildingRootAssets, BuildBuildingRootInput } from './root';
