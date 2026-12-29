/**
 * 场景运行时数据 + Three.js 对象同步层（工具层的操作对象）。
 *
 * 职责边界：
 * - 维护与旧存档 SceneData 一一对应的实体记录（墙 / 门窗 / 楼板 / 屋顶 / 屋架 / 楼梯 / 栏杆 / 支柱 / 自然物 / 地形 / 地面遮罩）；
 * - 通过 builders/ 下的纯函数创建与更新 Three.js 对象，并挂到 attach(scene) 传入的场景分组里；
 * - captureSceneData() / restoreFromData() 构成撤销历史与场景层之间的适配器（整场景快照）；
 * - 不注册任何 DOM 事件监听（指针事件由 SceneManager → ToolManager → 工具 → 这里驱动）。
 *
 * 工具只调用本 store 的动作，不直接持有 Three 对象；创建 / 删除 / 改参数后由工具调用 pushHistory。
 */
import * as THREE from 'three';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';
import { create } from 'zustand';
import { Brush, Evaluator, SUBTRACTION } from 'three-bvh-csg';
import type {
  CityScene,
  CityTransform,
  ColorValue,
  CustomTexture,
  Door,
  DoorStyle,
  DoorType,
  EndStyle,
  Flora,
  FloraType,
  GroundTexKind,
  Item,
  Pillar,
  PillarType,
  Point2D,
  Railing,
  RailingStyle,
  Roof,
  RoofMaterialId,
  RoofType,
  SceneData,
  Selection,
  Slab,
  Stair,
  StairStyle,
  TerrainTex,
  TextureRecord,
  Tree,
  Truss,
  Wall,
  Window,
  WindowStyle,
  WindowType,
} from '../types';
import {
  DEFAULT_FLOOR_MATERIAL_ID,
  DEFAULT_SURFACE_COLOR,
  DEFAULT_WALL_COLOR,
  DEFAULT_WALL_MATERIAL_ID,
  FLORA_DEFAULT_FILE,
  ITEM_DEFAULT_FILE,
  PILLAR_DEFAULT_SIZE,
  RAILING_DEFAULTS,
  STAIR_DEFAULTS,
  TREE_DEFAULT_FILE,
  WINDOW_DEFAULTS,
  DOOR_DEFAULTS,
  defaultCityTransform,
} from '../serializer/defaults';
import { createEmptyScene, normalizeCityTransform } from '../serializer/serializer';
import { normalizeTitle } from '../serializer/normalize';
import { PAINT_PRESETS, parseColorSpec } from '../tools/paintSpecs';
import type { HistorySceneAdapter } from '../history/historyStore';
import { useEditorStore } from '../store/useEditorStore';
import {
  WALL_T,
  applyWallFaceGroups,
  applyWallUV,
  buildWall,
  computeWallQuadMap,
} from '../builders/wallBuilder';
import { applyWindowOpen, buildWindow } from '../builders/windowBuilder';
import { applyDoorOpen, buildDoor } from '../builders/doorBuilder';
import { buildStair } from '../builders/stairBuilder';
import { computeStairHolePolygon } from '../builders/stairHole';
import { buildRailing } from '../builders/railingBuilder';
import { buildPillar } from '../builders/pillarBuilder';
import { buildRoof } from '../builders/roofBuilder';
import { buildTruss } from '../builders/trussBuilder';
import {
  TERRAIN_VERTEX_COUNT,
  applyTerrainHeights,
  buildTerrain,
  createTerrainGeometry,
  heightAt,
  readTerrainHeights,
} from '../builders/terrainBuilder';
import { createMaskData, resetMaskData } from '../builders/groundPaintBuilder';
import { levelBaseY, normalizeLevel, pointInPolygon, resolveWallHeight } from '../builders/shared';
import { useUiStore } from '../ui/uiStore';
import { useWaterStore } from '../pascalWater/waterStore';
import { collectMissingModels } from './missingModels';
import { effectiveWindStrength, updateTreeWind } from './treeWind';
import {
  cloneBData,
  cloneBuildingInstances,
  cloneBuildingRec,
  defaultBuildingB,
  patchBuildingParams,
  propagateComboPatch,
  resolvePresetState,
} from '../building/params';
import { normalizeDecorList } from '../building/decor';
import type { DecorItem } from '../building/types';
import type {
  BuildingInput,
  BuildingMetaPatch,
  BuildingParamsPatch,
  BuildingRec,
} from '../building/types';

/** 海面启用时的海平面高度（null = 未启用）；树 / 自然物落点不低于此高度 */
let seaFloorY: number | null = null;
export function setSeaFloorY(y: number | null): void {
  seaFloorY = y;
}

/* =========================================================
   记录类型（存档实体 + 运行时 id / 派生 / Three 对象引用）
   ========================================================= */

export interface WallRec extends Wall {
  id: number;
  /** 内墙实际颜色（由 innerMaterialId 解析，运行时派生；存档只存 innerMaterialId） */
  innerColor: number;
  windows: WindowRec[];
  doors: DoorRec[];
  /** 内法线（单位向量，.x 世界 x，.y 世界 z），对应原版 Vector2 约定 */
  inward: THREE.Vector2;
  mesh: THREE.Mesh | null;
  baseGeo: THREE.BufferGeometry | null;
}

export interface WindowRec extends Window {
  id: number;
  wallId: number;
  object: THREE.Object3D | null;
}

export interface DoorRec extends Door {
  id: number;
  wallId: number;
  object: THREE.Object3D | null;
}

/** 楼板 / 天花板上的一个楼梯洞口（运行时数据，不入存档；读档 / 重建时按楼梯重算） */
export interface SlabHole {
  stairId: number;
  polygon: Point2D[];
}

export interface SlabRec extends Slab {
  id: number;
  floorMesh: THREE.Mesh | null;
  ceilMesh: THREE.Mesh | null;
  /** 地板上的楼梯洞口（由下一层的楼梯在楼板顶面开出） */
  floorHoles: SlabHole[];
  /** 天花板上的楼梯洞口（由本层的楼梯在天花板底面开出） */
  ceilHoles: SlabHole[];
}

export interface RoofRec extends Roof {
  id: number;
  object: THREE.Object3D | null;
}

export interface TrussRec extends Truss {
  id: number;
  object: THREE.Object3D | null;
}

export interface StairRec extends Stair {
  id: number;
  object: THREE.Object3D | null;
  /** 已生成的洞口包边（key = `${slabId}:floor|ceiling`，挂在楼梯对象下，随楼梯显隐 / 释放） */
  holeTrims: Map<string, THREE.Object3D>;
}

export interface RailingRec extends Railing {
  id: number;
  object: THREE.Object3D | null;
}

export interface PillarRec extends Pillar {
  id: number;
  object: THREE.Object3D | null;
}

export interface TreeRec extends Tree {
  id: number;
  object: THREE.Object3D | null;
}

export interface ItemRec extends Item {
  id: number;
  object: THREE.Object3D | null;
}

export interface FloraRec extends Flora {
  id: number;
  object: THREE.Object3D | null;
}

export interface SceneGroups {
  root: THREE.Group;
  walls: THREE.Group;
  windows: THREE.Group;
  doors: THREE.Group;
  slabs: THREE.Group;
  roofs: THREE.Group;
  trusses: THREE.Group;
  stairs: THREE.Group;
  railings: THREE.Group;
  pillars: THREE.Group;
  trees: THREE.Group;
  items: THREE.Group;
  flora: THREE.Group;
}

/* ---- 入口参数类型 ---- */

export interface WindowPlaceOverrides {
  width?: number;
  height?: number;
  sill?: number;
  type?: WindowType;
  style?: WindowStyle;
  flip?: boolean;
  open?: number;
  userFrameColor?: ColorValue | null;
  userSashColor?: ColorValue | null;
}

export interface DoorPlaceOverrides {
  width?: number;
  height?: number;
  type?: DoorType;
  style?: DoorStyle;
  flip?: boolean;
  open?: number;
  userPanelColor?: ColorValue | null;
}

export interface RoofInput {
  cx: number;
  cz: number;
  w: number;
  d: number;
  rot?: number;
  type?: RoofType;
  pitch?: number;
  overhang?: number;
  thick?: number;
  endStyle?: EndStyle;
  ridge?: boolean;
  gableFill?: boolean;
  materialId?: RoofMaterialId;
  color?: ColorValue | null;
  eaveY?: number;
  level?: number;
}

export interface TrussInput {
  cx: number;
  cz: number;
  w: number;
  d: number;
  rot?: number;
  type?: RoofType;
  pitch?: number;
  overhang?: number;
  endStyle?: EndStyle;
  rafterGap?: number;
  beams?: boolean;
  eaveY?: number;
  level?: number;
}

export interface StairInput {
  from: Point2D;
  to: Point2D;
  corner?: Point2D | null;
  style?: StairStyle;
  width?: number;
  steps?: number;
  railing?: boolean;
  treadColor?: ColorValue | null;
  bodyColor?: ColorValue | null;
  railingColor?: ColorValue | null;
  level?: number;
}

export interface RailingInput {
  from: Point2D;
  to: Point2D;
  height?: number;
  style?: RailingStyle;
  spacing?: number;
  color?: ColorValue | null;
  baseY?: number;
  skipFirstPost?: boolean;
  skipLastPost?: boolean;
  level?: number;
}

export interface PillarInput {
  x: number;
  z: number;
  size?: number;
  type?: PillarType;
  color?: ColorValue | null;
  level?: number;
}

export interface ItemInput {
  ry?: number;
  y?: number;
  scale?: number;
  fileName?: string;
  level?: number;
}

export interface FloraInput {
  y?: number;
  ry?: number;
  s?: number;
  fileName?: string;
  level?: number;
}

/** 森林批量种植参数（纯确定性种子，便于复现与撤销） */
export interface ForestInput {
  centerX?: number;
  centerZ?: number;
  /** 散布半径（米） */
  radius?: number;
  /** 目标棵数 */
  count?: number;
  /** 随机种子 */
  seed?: number;
  /** 候选树种文件名；空数组表示使用当前 Nature 面板所选树种 */
  models?: string[];
  /** 树间最小间距（米） */
  minSpacing?: number;
  /** 是否避让古建占地与指南针（默认 true） */
  avoidBuildings?: boolean;
  level?: number;
}

/* ---- Inspector 编辑用的局部字段补丁（增量更新并重建对应对象） ---- */

export type WindowPatch = Partial<
  Pick<
    Window,
    | 'u'
    | 'width'
    | 'height'
    | 'sill'
    | 'type'
    | 'style'
    | 'flip'
    | 'open'
    | 'userFrameColor'
    | 'userSashColor'
  >
>;

export type DoorPatch = Partial<
  Pick<Door, 'u' | 'width' | 'height' | 'type' | 'style' | 'flip' | 'open' | 'userPanelColor'>
>;

export interface WallPatch {
  color?: number;
  materialId?: string;
  innerColor?: number;
  innerMaterialId?: string;
  /** 对调内外两侧（翻转 inward 并设为用户指定） */
  swapInner?: boolean;
}

export type StairPatch = Partial<
  Pick<Stair, 'style' | 'width' | 'steps' | 'railing' | 'treadColor' | 'bodyColor' | 'railingColor'>
>;

export type RailingPatch = Partial<Pick<Railing, 'height' | 'style' | 'spacing' | 'color'>>;

export type PillarPatch = Partial<Pick<Pillar, 'size' | 'type' | 'color'>>;

export type ItemPatch = Partial<Pick<Item, 'ry' | 'y' | 'scale'>>;

export type RoofPatch = Partial<
  Pick<
    Roof,
    | 'type'
    | 'pitch'
    | 'overhang'
    | 'thick'
    | 'endStyle'
    | 'ridge'
    | 'gableFill'
    | 'materialId'
    | 'color'
  >
>;

export type TrussPatch = Partial<
  Pick<Truss, 'type' | 'pitch' | 'overhang' | 'endStyle' | 'rafterGap' | 'beams' | 'color'>
>;

export interface SceneMeta {
  title: string;
  projectStarted: boolean;
  terrainMask: string | null;
  terrainTex: TerrainTex;
  customTextures: CustomTexture[];
  city: CityScene | null;
}

export interface SceneState {
  attachedScene: THREE.Scene | null;
  groups: SceneGroups | null;
  terrainMesh: THREE.Mesh | null;
  /** 地面绘制遮罩数据（RGBA 512×512）；与 terrainMesh 的 splat 贴图共用 */
  maskData: Uint8ClampedArray;
  maskRev: number;
  /** 遮罩 PNG 数据 URL（由 DOM canvas 惰性编码；无 DOM 环境保持 null） */
  maskDataUrl: string | null;
  meta: SceneMeta;
  /** 运行时城市场景模型根节点（不序列化；读档缺失时等下次导入） */
  cityObject: THREE.Object3D | null;
  /** 读档后缺失的本地模型文件名（树 / 草 / 花 / 家具 / 城市；去重保序） */
  missingFiles: string[];
  /** 缺失模型恢复浮层是否显示（读档有缺失即为 true；点「暂不恢复」/ 恢复成功后为 false） */
  missingPromptVisible: boolean;

  walls: WallRec[];
  slabs: SlabRec[];
  roofs: RoofRec[];
  trusses: TrussRec[];
  stairs: StairRec[];
  railings: RailingRec[];
  pillars: PillarRec[];
  trees: TreeRec[];
  items: ItemRec[];
  flora: FloraRec[];
  /**
   * 古建实体（阶段 1 方案 C）：只存参数快照与位姿，Three 对象由 R3F 叠加层按 b 声明式渲染，
   * 因此这里不持 mesh / object 引用（也不参与 clearRuntime 的 Three 清理）。
   */
  buildings: BuildingRec[];
  /** 已注册模型的模板（fileName → Object3D），放置时克隆 */
  models: Record<string, THREE.Object3D>;
  /** 模型自带动画片段（fileName → clips，如风摆柳树），不落存档 */
  modelAnimations: Record<string, THREE.AnimationClip[]>;
  idSeq: number;

  attach: (scene: THREE.Scene) => void;
  detach: () => void;
  restoreFromData: (data: SceneData) => void;
  captureSceneData: () => SceneData;
  registerModel: (
    fileName: string,
    object: THREE.Object3D,
    animations?: THREE.AnimationClip[],
  ) => void;
  /** 逐帧推进带骨骼动画的树 */
  animateTreeAnimations: (dt: number) => void;

  addWallChain: (points: Point2D[], closed: boolean) => WallRec[];
  placeWindowOnWall: (
    wallId: number,
    u: number,
    overrides?: WindowPlaceOverrides,
  ) => WindowRec | null;
  placeDoorOnWall: (wallId: number, u: number, overrides?: DoorPlaceOverrides) => DoorRec | null;
  deleteOpening: (kind: 'window' | 'door', id: number) => boolean;
  deleteWall: (id: number) => boolean;
  deleteEntity: (selection: Selection) => boolean;

  addSlab: (polygonPts: Point2D[], level?: number) => SlabRec;
  addRoof: (input: RoofInput) => RoofRec;
  addTruss: (input: TrussInput) => TrussRec;
  addStair: (input: StairInput) => StairRec;
  addRailing: (input: RailingInput) => RailingRec;
  addRailingChain: (points: Point2D[], closed: boolean) => RailingRec[];
  addPillar: (input: PillarInput) => PillarRec;
  addTree: (x: number, z: number, fileName?: string, level?: number, pose?: { ry?: number; s?: number }) => TreeRec;
  /** 按种子 / 密度 / 避让规则批量种一片真实树森林 */
  plantForest: (input: ForestInput) => TreeRec[];
  addItem: (x: number, z: number, input?: ItemInput) => ItemRec;
  addFlora: (type: FloraType, x: number, z: number, input?: FloraInput) => FloraRec;

  /** 把材质 spec 应用到墙面 / 楼板（Paint 工具调用；返回是否命中有效对象） */
  applyPaint: (target: Selection, spec: string, color: number) => boolean;
  /** 地面绘制收笔：刷新修订号并按需编码 PNG dataURL */
  syncMaskAfterPaint: (rev: number) => void;
  /** 注册 / 覆盖一张自定义贴图（Paint 面板导入本地图片后调用） */
  addCustomTexture: (texture: CustomTexture) => void;
  /**
   * 补选缺失模型：entries 的 fileName 与场景里占位的树 / 草 / 花 / 家具 / 城市对上后，
   * 用真模型替换占位对象（保留全部变换 / 层级），并登记模型模板。返回成功恢复的件数。
   */
  applyRecoveredModels: (
    entries: ReadonlyArray<{ fileName: string; object: THREE.Object3D }>,
  ) => number;
  /** 关闭缺失模型恢复浮层（暂不恢复） */
  dismissMissingPrompt: () => void;
  /** 设置门窗开合目标（0 关 / 1 开）：由 animateOpenings 每帧插值 open → openTarget */
  setOpeningOpenTarget: (kind: 'window' | 'door', id: number, target: number) => boolean;
  /** 每帧推进门窗开合动画（open 向 openTarget 插值并刷新窗扇 / 门扇姿态）；返回是否有变化 */
  animateOpenings: (dt: number) => boolean;
  /**
   * 沿墙复制窗 / 门：偏移 width + 0.2，复制尺寸 / 样式 / 开向 / 颜色；
   * 超出墙长返回 null（调用方提示「空间不足」）。
   */
  copyOpening: (kind: 'window' | 'door', id: number) => number | null;
  /** 当前地形高度（4 位小数）；全平地返回 []（与空存档一致） */
  terrainHeightsArray: () => number[];
  /** 全局地面标高（1 层跟地形，其余层为楼板顶面） */
  surfaceY: (x: number, z: number, level?: number) => number;

  /* ---- UI / Inspector 编辑动作 ---- */
  setTitle: (title: string) => void;
  setTerrainTex: (kind: GroundTexKind, tex: TextureRecord | null) => void;
  removeCustomTexture: (id: string) => void;
  /** 导入城市模型：加入场景并记录 meta.city（默认变换） */
  importCityModel: (fileName: string, object: THREE.Object3D) => void;
  updateCityTransform: (patch: Partial<CityTransform>) => void;
  removeCity: () => void;

  updateWindow: (id: number, patch: WindowPatch) => boolean;
  updateDoor: (id: number, patch: DoorPatch) => boolean;
  updateWall: (id: number, patch: WallPatch) => boolean;
  updateStair: (id: number, patch: StairPatch) => boolean;
  updateRailing: (id: number, patch: RailingPatch) => boolean;
  updatePillar: (id: number, patch: PillarPatch) => boolean;
  updateItem: (id: number, patch: ItemPatch) => boolean;
  updateRoof: (id: number, patch: RoofPatch) => boolean;
  updateTruss: (id: number, patch: TrussPatch) => boolean;

  /* ---- 古建（阶段 1 方案 C） ---- */
  /** 新建一栋古建（默认三间悬山参数，落在当前层 / 给定位置） */
  addBuilding: (input?: BuildingInput) => BuildingRec;
  /**
   * 改参数：按 building-main 的联动规则产出新 b（及组合实例），只替换该条记录。
   * 增量重建由 StageScene 的 useFieldMemo / SPEC_DEPS 与 R3F 自动 dispose 完成，不整场景重建。
   */
  updateBuildingParams: (id: number, patch: BuildingParamsPatch) => boolean;
  /** 改名称 / 位置 / 朝向 / 楼层（不触碰参数） */
  updateBuilding: (id: number, patch: BuildingMetaPatch) => boolean;
  /** 整组替换按开间摆放的装修列表（调用方用 decor.ts 的纯函数产出；自动进历史 / 存档） */
  setBuildingDecorations: (id: number, decorations: DecorItem[]) => boolean;
  /** 套用预设：整组替换 params + instances（组合预设带子实例，单体形式为 null） */
  setBuildingPreset: (id: number, presetId: string) => boolean;
  /** 删除古建（deleteEntity 的 building 分支复用） */
  deleteBuilding: (id: number) => boolean;
}

/* =========================================================
   纯几何 / 对象辅助
   ========================================================= */

const MERGE_EPS = 0.05;
const WINDOW_MIN_WALL = 0.7;
const DOOR_MIN_WALL = 1.2;
const OPENING_GAP = 0.04;
const SLAB_LIFT = 0.02;
const CEIL_GAP = 0.03;

const evaluator = new Evaluator();
evaluator.useGroups = false;
evaluator.attributes = ['position', 'normal'];

const SIDE_DOUBLE = THREE.DoubleSide;

function disposeMaterial(mat: THREE.Material | THREE.Material[] | undefined): void {
  if (!mat) return;
  if (Array.isArray(mat)) {
    for (const m of mat) m.dispose();
  } else {
    mat.dispose();
  }
}

/** 释放对象树里的几何与材质（模型克隆对象只移除不释放，避免破坏模板） */
function disposeObject(obj: THREE.Object3D): void {
  if (obj.userData.fromModel === true) return;
  obj.traverse((child) => {
    if (
      child instanceof THREE.Mesh ||
      child instanceof THREE.Line ||
      child instanceof THREE.Points
    ) {
      child.geometry.dispose();
      disposeMaterial(child.material);
    }
  });
}

function samePoint(a: Point2D, b: Point2D): boolean {
  return Math.hypot(a.x - b.x, a.z - b.z) < MERGE_EPS;
}

function wallLength(wall: Pick<Wall, 'a' | 'b'>): number {
  return Math.hypot(wall.b.x - wall.a.x, wall.b.z - wall.a.z);
}

/** 墙方向单位向量（.x 世界 x，.y 世界 z）与左法线（指向 CCW 环内侧） */
function wallDir(wall: Pick<Wall, 'a' | 'b'>): THREE.Vector2 {
  const dx = wall.b.x - wall.a.x;
  const dz = wall.b.z - wall.a.z;
  const len = Math.hypot(dx, dz);
  if (len < 1e-9) return new THREE.Vector2(1, 0);
  return new THREE.Vector2(dx / len, dz / len);
}

function leftNormal(a: Point2D, b: Point2D): THREE.Vector2 {
  const d = wallDir({ a, b });
  return new THREE.Vector2(-d.y, d.x);
}

function segKey(a: Point2D, b: Point2D): string {
  return `${a.x.toFixed(4)},${a.z.toFixed(4)}>${b.x.toFixed(4)},${b.z.toFixed(4)}`;
}

/** 开口中心沿墙的世界坐标与绕 Y 旋转角（与原版 windowMatrix / doorMatrix 一致） */
function openingTransform(
  wall: WallRec,
  opening: Pick<Window | Door, 'u' | 'height'> & { sill?: number },
): { x: number; y: number; z: number; rotY: number } {
  const dir = wallDir(wall);
  const wallH = resolveWallHeight();
  const y = levelBaseY(wall.level, wallH) + SLAB_LIFT + (opening.sill ?? 0) + opening.height / 2;
  return {
    x: wall.a.x + dir.x * opening.u,
    y,
    z: wall.a.z + dir.y * opening.u,
    rotY: Math.atan2(-dir.y, dir.x),
  };
}

/** 沿墙方向判断新洞口（中心 u、宽 width）是否与已有洞口重叠（留 4cm 间隙） */
function openingOverlaps(wall: WallRec, u: number, width: number): boolean {
  const lo = u - width / 2;
  const hi = u + width / 2;
  for (const it of [...wall.windows, ...wall.doors]) {
    const iLo = it.u - it.width / 2;
    const iHi = it.u + it.width / 2;
    if (lo < iHi - OPENING_GAP && hi > iLo + OPENING_GAP) return true;
  }
  return false;
}

/** 单个洞口 cutter：比墙厚 0.6 的盒体，沿墙方向居中在洞口 u 处 */
function makeCutter(wall: WallRec, item: Window | Door, sill: number): THREE.BoxGeometry {
  const { x, y, z, rotY } = openingTransform(wall, { u: item.u, height: item.height, sill });
  const geo = new THREE.BoxGeometry(item.width, item.height, WALL_T + 0.6);
  const m = new THREE.Matrix4().compose(
    new THREE.Vector3(x, y, z),
    new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), rotY),
    new THREE.Vector3(1, 1, 1),
  );
  geo.applyMatrix4(m);
  return geo;
}

/**
 * 楼板 / 天花板多边形几何（(x,-z) Shape → 三角化 → 绕 X -90° 水平放置）。
 * holes 为楼梯洞口多边形（ShapeGeometry 内部用 earcut 三角化，自动挖出洞口）。
 */
function buildSlabGeometry(
  polygonPts: Point2D[],
  y: number,
  holes: readonly SlabHole[] = [],
): THREE.BufferGeometry {
  const shapePts = polygonPts.map((p) => new THREE.Vector2(p.x, -p.z));
  let area = 0;
  for (let i = 0; i < shapePts.length; i += 1) {
    const a = shapePts[i];
    const b = shapePts[(i + 1) % shapePts.length];
    area += a.x * b.y - b.x * a.y;
  }
  if (area < 0) shapePts.reverse();
  const shape = new THREE.Shape(shapePts);
  for (const hole of holes) {
    const holePts = hole.polygon.map((p) => new THREE.Vector2(p.x, -p.z));
    shape.holes.push(new THREE.Path(holePts));
  }
  const geo = new THREE.ShapeGeometry(shape);
  geo.rotateX(-Math.PI / 2);
  geo.translate(0, y, 0);
  return geo;
}

/** 释放一圈洞口包边（同一条包边的多条边共用一个材质，去重后只释放一次） */
function disposeTrimGroup(group: THREE.Object3D): void {
  const mats = new Set<THREE.Material>();
  group.traverse((child) => {
    if (!(child instanceof THREE.Mesh)) return;
    child.geometry.dispose();
    const mat = child.material;
    if (Array.isArray(mat)) {
      for (const m of mat) mats.add(m);
    } else {
      mats.add(mat);
    }
  });
  for (const mat of mats) mat.dispose();
  group.removeFromParent();
}

/**
 * 给楼板 / 天花板的洞口生成一圈深灰色收边条：
 * 楼板是零厚度单面几何，切出楼梯洞后边缘会露出切面，6cm 宽 × 6cm 厚的包边盖住切面。
 * 包边中心直接放在楼板平面上，上下各凸 3cm，避免共面闪烁。
 */
function buildHoleTrimGroup(polygon: readonly Point2D[], centerY: number): THREE.Group {
  const trimGroup = new THREE.Group();
  trimGroup.name = 'stairHoleTrim';
  const trimMat = new THREE.MeshStandardMaterial({
    color: 0x3a3a3a,
    roughness: 0.6,
    metalness: 0.4,
  });
  const trimH = 0.06;
  const trimW = 0.06;
  for (let i = 0; i < polygon.length; i += 1) {
    const a = polygon[i];
    const b = polygon[(i + 1) % polygon.length];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const len = Math.hypot(dx, dz);
    if (len < 0.01) continue;
    // 长度加上 trimW 让转角处能重叠，不留缝
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(len + trimW, trimH, trimW), trimMat);
    mesh.position.set((a.x + b.x) / 2, centerY, (a.z + b.z) / 2);
    mesh.rotation.y = Math.atan2(-dz, dx);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    trimGroup.add(mesh);
  }
  return trimGroup;
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

/** 读取场景里的 RGB 十六进制色（spec 为 'color:#rrggbb' 时取解析值） */
function clampHex(value: number): number {
  return Math.max(0, Math.min(0xffffff, Math.round(value)));
}

/** 存档颜色（数字或 #rrggbb 字符串）→ 0xRRGGBB；非法 / null 返回 null */
function colorToHex(value: ColorValue | null | undefined): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return clampHex(value);
  if (typeof value === 'string') {
    const m = /^#?([0-9a-fA-F]{6})$/.exec(value.trim());
    if (m) return parseInt(m[1], 16);
  }
  return null;
}

/** 材质 spec（预设 id / 'color:#rrggbb'）→ 近似颜色；未知回退 fallback */
function materialColor(spec: string | undefined, fallback: number): number {
  if (typeof spec !== 'string' || spec.length === 0) return fallback;
  const color = parseColorSpec(spec);
  if (color !== null) return color;
  return PAINT_PRESETS.find((preset) => preset.id === spec)?.color ?? fallback;
}

/**
 * 把用户变换叠加到城市模型自带的基准姿态上：
 * - 基准（导入时自动对位后的位置 / 缩放）缓存在 userData.basePosition / baseScale；
 * - 用户滑块调的是「相对基准」的偏移与倍率（baseScale * transform.scale）；
 * - 没有基准（测试直接传入的普通 Object3D）时退化为直接设置绝对变换。
 */
function applyCityTransformToObject(object: THREE.Object3D, transform: CityTransform): void {
  const data = object.userData as Record<string, unknown>;
  const baseScale = typeof data.baseScale === 'number' && data.baseScale > 0 ? data.baseScale : 1;
  const basePos = data.basePosition instanceof THREE.Vector3 ? data.basePosition : null;
  object.scale.setScalar(baseScale * transform.scale);
  if (basePos !== null) {
    object.position.set(basePos.x + transform.x, basePos.y + transform.y, basePos.z + transform.z);
  } else {
    object.position.set(transform.x, transform.y, transform.z);
  }
  object.updateMatrixWorld(true);
}

/** 城市自动对位参数（与原版一致）：尺寸明显离谱时才缩放到约 150m 并对齐原点 */
export const CITY_FIT_SIZE = 150;
export const CITY_FIT_MAX = 400;
export const CITY_FIT_MIN = 6;

/**
 * 首次导入城市模型的自动对位：
 * - 包围盒最大边在 [CITY_FIT_MIN, CITY_FIT_MAX] 之间 → 原样不动（返回 false）；
 * - 否则等比缩放到 CITY_FIT_SIZE，水平居中到原点，底面贴到原点处地形高度。
 * 返回是否做了对位。纯几何操作，可在 node 下单测。
 */
export function fitCityToPlot(root: THREE.Object3D, groundY: number): boolean {
  root.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(root);
  if (box.isEmpty()) return false;
  const size = box.getSize(new THREE.Vector3());
  const maxDim = Math.max(size.x, size.z, size.y);
  if (!(maxDim > 1e-4)) return false;
  if (maxDim <= CITY_FIT_MAX && maxDim >= CITY_FIT_MIN) return false;

  root.scale.multiplyScalar(CITY_FIT_SIZE / maxDim);
  root.updateMatrixWorld(true);
  const box2 = new THREE.Box3().setFromObject(root);
  const center = box2.getCenter(new THREE.Vector3());
  root.position.x -= center.x;
  root.position.z -= center.z;
  root.position.y -= box2.min.y - Math.max(groundY, 0.02);
  root.updateMatrixWorld(true);
  return true;
}

/** 兜底占位模型（未导入 .glb 时可见的低模）：树 / 家具 / 草 / 花 */
function buildFallbackModel(kind: 'tree' | 'item' | 'grass' | 'flower'): THREE.Object3D {
  const g = new THREE.Group();
  g.name = `fallback-${kind}`;
  g.userData.fromModel = true;
  const add = (
    geo: THREE.BufferGeometry,
    color: number,
    x: number,
    y: number,
    z: number,
  ): THREE.Mesh => {
    const mesh = new THREE.Mesh(
      geo,
      new THREE.MeshStandardMaterial({ color, roughness: 0.85, metalness: 0 }),
    );
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    g.add(mesh);
    return mesh;
  };
  if (kind === 'tree') {
    add(new THREE.CylinderGeometry(0.09, 0.13, 1.3, 7), 0x7a5a3a, 0, 0.65, 0);
    add(new THREE.SphereGeometry(0.72, 9, 7), 0x4c7a3d, 0, 1.85, 0);
  } else if (kind === 'item') {
    add(new THREE.BoxGeometry(0.7, 0.6, 0.7), 0x9a8f7a, 0, 0.3, 0);
  } else if (kind === 'grass') {
    add(new THREE.ConeGeometry(0.2, 0.42, 5), 0x5b8f45, 0, 0.21, 0);
    add(new THREE.ConeGeometry(0.15, 0.3, 5), 0x6da452, 0.16, 0.15, 0.05);
  } else {
    add(new THREE.CylinderGeometry(0.02, 0.025, 0.35, 5), 0x4f8a3f, 0, 0.175, 0);
    add(new THREE.SphereGeometry(0.1, 6, 5), 0xe58aa8, 0, 0.4, 0);
  }
  return g;
}

/** 世界 XZ 坐标（地面绘制 / 地形使用）——保留供外部工具换算（目前由 builder 直接提供） */
export type { GroundTexKind };

/* =========================================================
   Store
   ========================================================= */

export const useSceneStore = create<SceneState>()((set, get) => {
  /** 带骨骼动画树实例的 mixer 集合（纯运行时，不落存档） */
  const treeMixers = new Set<THREE.AnimationMixer>();
  const stopTreeAnimations = (): void => {
    for (const mixer of treeMixers) mixer.stopAllAction();
    treeMixers.clear();
  };

  /** 分配单调递增的运行时 id */
  const nextId = (): number => {
    const id = get().idSeq + 1;
    set({ idSeq: id });
    return id;
  };

  const ensureGroups = (): SceneGroups | null => get().groups;

  /* ---------- 墙体对象与洞口 ---------- */

  /** 在 baseGeo 上按墙上的门窗顺序做 CSG 差集，返回最终几何（无洞口直接返回 baseGeo） */
  const cutWallGeometry = (wall: WallRec, baseGeo: THREE.BufferGeometry): THREE.BufferGeometry => {
    const items: Array<{ item: Window | Door; sill: number }> = [
      ...wall.windows.map((w) => ({ item: w, sill: w.sill })),
      ...wall.doors.map((d) => ({ item: d, sill: 0 })),
    ];
    if (items.length === 0) return baseGeo;

    let current = baseGeo;
    for (const { item, sill } of items) {
      try {
        const dummyMat = new THREE.MeshBasicMaterial();
        const a = new Brush(current.clone(), dummyMat);
        a.updateMatrixWorld(true);
        const b = new Brush(makeCutter(wall, item, sill), dummyMat);
        b.updateMatrixWorld(true);
        const out = evaluator.evaluate(a, b, SUBTRACTION);
        const g = out.geometry.clone();
        g.computeVertexNormals();
        applyWallUV(g);
        applyWallFaceGroups(g, wall.inward, wall.a, WALL_T);
        a.geometry.dispose();
        b.geometry.dispose();
        out.geometry.dispose();
        dummyMat.dispose();
        if (current !== baseGeo) current.dispose();
        current = g;
      } catch (err) {
        console.warn('[CSG] 洞口切割失败', err);
        break;
      }
    }
    if (current !== baseGeo) baseGeo.dispose();
    return current;
  };

  const rebuildWindowObject = (wall: WallRec, win: WindowRec): void => {
    const groups = ensureGroups();
    if (win.object) {
      groups?.windows.remove(win.object);
      disposeObject(win.object);
      win.object = null;
    }
    if (!groups) return;
    const obj = buildWindow({
      width: win.width,
      height: win.height,
      type: win.type,
      style: win.style,
      flip: win.flip,
      open: win.open,
      frameColor: win.userFrameColor,
      sashColor: win.userSashColor,
      id: win.id,
    });
    const t = openingTransform(wall, win);
    obj.position.set(t.x, t.y, t.z);
    obj.rotation.y = t.rotY;
    obj.userData.windowId = win.id;
    groups.windows.add(obj);
    win.object = obj;
  };

  const rebuildDoorObject = (wall: WallRec, door: DoorRec): void => {
    const groups = ensureGroups();
    if (door.object) {
      groups?.doors.remove(door.object);
      disposeObject(door.object);
      door.object = null;
    }
    if (!groups) return;
    const obj = buildDoor({
      width: door.width,
      height: door.height,
      type: door.type,
      style: door.style,
      flip: door.flip,
      open: door.open,
      panelColor: door.userPanelColor,
      id: door.id,
    });
    const t = openingTransform(wall, door);
    obj.position.set(t.x, t.y, t.z);
    obj.rotation.y = t.rotY;
    obj.userData.doorId = door.id;
    groups.doors.add(obj);
    door.object = obj;
  };

  /** 释放墙的 mesh 与 baseGeo（不处理门窗对象） */
  const disposeWallObject = (wall: WallRec): void => {
    const groups = ensureGroups();
    if (wall.mesh) {
      const geo = wall.mesh.geometry;
      groups?.walls.remove(wall.mesh);
      geo.dispose();
      if (wall.baseGeo && wall.baseGeo !== geo) wall.baseGeo.dispose();
      disposeMaterial(wall.mesh.material);
      wall.mesh = null;
    } else if (wall.baseGeo) {
      wall.baseGeo.dispose();
    }
    wall.baseGeo = null;
  };

  /**
   * 重建一面墙的网格（基体 + 全部洞口 CSG）与尚未创建的门窗对象。
   * 墙面材质：槽 0 外墙（wall.color），槽 1 内墙（默认白灰）。
   *
   * @param quadMap 同层墙体的斜接四边形映射（整批重建时只算一次）；缺省按当前 walls 现算，
   *                使 A→B、B→C 这类分次建的墙在拐角端点处斜接闭合而非平头对接
   */
  const rebuildWallObject = (wall: WallRec, quadMap?: Map<number, THREE.Vector2[]>): void => {
    disposeWallObject(wall);
    const groups = ensureGroups();
    if (!groups) return;

    const quads =
      quadMap ??
      computeWallQuadMap(
        get().walls.filter((w) => w.level === wall.level),
        WALL_T,
      );
    const quad = quads.get(wall.id) ?? null;

    const built = buildWall({
      a: wall.a,
      b: wall.b,
      level: wall.level,
      inward: { x: wall.inward.x, z: wall.inward.y },
      quad,
      outerColor: wall.color,
      innerColor: wall.innerColor,
    });
    if (!(built instanceof THREE.Mesh)) {
      disposeObject(built);
      return;
    }
    const baseGeo = built.geometry;
    const segmentInfo = built.userData.wallSegment;
    disposeMaterial(built.material);

    const geo = cutWallGeometry(wall, baseGeo);
    wall.baseGeo = geo;
    const outerMat = new THREE.MeshStandardMaterial({
      color: clampHex(wall.color),
      roughness: 0.9,
      metalness: 0,
      side: SIDE_DOUBLE,
    });
    const innerMat = new THREE.MeshStandardMaterial({
      color: clampHex(wall.innerColor),
      roughness: 0.9,
      metalness: 0,
      side: SIDE_DOUBLE,
    });
    const mesh = new THREE.Mesh(geo, [outerMat, innerMat]);
    mesh.name = 'wall';
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.userData.wallId = wall.id;
    mesh.userData.wallSegment = segmentInfo;
    groups.walls.add(mesh);
    wall.mesh = mesh;

    for (const win of wall.windows) {
      if (!win.object) rebuildWindowObject(wall, win);
    }
    for (const d of wall.doors) {
      if (!d.object) rebuildDoorObject(wall, d);
    }
  };

  /** 整层重建墙体：先按端点连通性统一算斜接，再逐面重建（拓扑变化时相邻墙的拐角一起更新） */
  const rebuildWallsOnLevel = (level: number): void => {
    const list = get().walls.filter((w) => w.level === level);
    if (list.length === 0) return;
    const quadMap = computeWallQuadMap(list, WALL_T);
    for (const w of list) rebuildWallObject(w, quadMap);
  };

  /** 去掉墙上的某条洞口（内部用） */
  const removeOpeningFromWall = (kind: 'window' | 'door', rec: WindowRec | DoorRec): void => {
    const groups = ensureGroups();
    if (rec.object) {
      if (kind === 'window') groups?.windows.remove(rec.object);
      else groups?.doors.remove(rec.object);
      disposeObject(rec.object);
      rec.object = null;
    }
  };

  interface AbsorbedWall {
    wall: WallRec;
    windows: WindowRec[];
    doors: DoorRec[];
  }

  const makeWallRec = (a: Point2D, b: Point2D, level: number): WallRec => {
    const id = nextId();
    return {
      id,
      level,
      a: { x: a.x, z: a.z },
      b: { x: b.x, z: b.z },
      color: DEFAULT_WALL_COLOR,
      materialId: DEFAULT_WALL_MATERIAL_ID,
      innerColor: DEFAULT_WALL_COLOR,
      innerMaterialId: DEFAULT_WALL_MATERIAL_ID,
      innerNrm: null,
      innerUserSet: false,
      windows: [],
      doors: [],
      inward: leftNormal(a, b),
      mesh: null,
      baseGeo: null,
    };
  };

  /* ---------- 其它实体对象创建 ---------- */

  const surfaceYOf = (x: number, z: number, level: number): number => {
    if (level === 1) {
      const terrain = get().terrainMesh;
      const y = terrain ? heightAt(x, z, readTerrainHeights(terrain.geometry)) : 0;
      // 海面启用时与指南针同口径：不让树沉到海平面以下
      return seaFloorY !== null ? Math.max(y, seaFloorY) : y;
    }
    return levelBaseY(level, resolveWallHeight()) + SLAB_LIFT;
  };

  const makeModelObject = (
    kind: 'tree' | 'item' | 'grass' | 'flower',
    fileName: string,
  ): THREE.Object3D => {
    const template = get().models[fileName];
    if (template) {
      let hasSkinned = false;
      template.traverse((o) => {
        if ((o as THREE.SkinnedMesh).isSkinnedMesh) hasSkinned = true;
      });
      const cloned = hasSkinned ? cloneSkinned(template) : template.clone(true);
      cloned.userData.fromModel = true;
      const clips = get().modelAnimations[fileName];
      if (clips?.length) {
        const mixer = new THREE.AnimationMixer(cloned);
        for (const clip of clips) mixer.clipAction(clip).play();
        treeMixers.add(mixer);
      }
      return cloned;
    }
    return buildFallbackModel(kind);
  };

  const addSlabMesh = (rec: SlabRec, polygonPts: Point2D[]): void => {
    const groups = ensureGroups();
    const wallH = resolveWallHeight();
    const floorMat = new THREE.MeshStandardMaterial({
      color: clampHex(rec.color),
      roughness: 0.9,
      metalness: 0,
      side: SIDE_DOUBLE,
    });
    const floorGeo = buildSlabGeometry(
      polygonPts,
      levelBaseY(rec.level, wallH) + SLAB_LIFT,
      rec.floorHoles,
    );
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.name = 'slab-floor';
    floor.receiveShadow = true;
    floor.userData.slabId = rec.id;
    floor.userData.slabType = 'floor';
    rec.floorMesh = floor;
    groups?.slabs.add(floor);

    if (rec.ceilExists) {
      const ceilMat = new THREE.MeshStandardMaterial({
        color: clampHex(rec.ceilColor ?? DEFAULT_SURFACE_COLOR),
        roughness: 0.95,
        metalness: 0,
        side: SIDE_DOUBLE,
      });
      const ceilGeo = buildSlabGeometry(
        polygonPts,
        levelBaseY(rec.level, wallH) + wallH - CEIL_GAP,
        rec.ceilHoles,
      );
      const ceil = new THREE.Mesh(ceilGeo, ceilMat);
      ceil.name = 'slab-ceiling';
      ceil.receiveShadow = true;
      ceil.userData.slabId = rec.id;
      ceil.userData.slabType = 'ceiling';
      rec.ceilMesh = ceil;
      groups?.slabs.add(ceil);
    }
  };

  /** 洞口变化后原地重建楼板 / 天花板几何，保留材质与 userData */
  const rebuildSlabGeometry = (rec: SlabRec): void => {
    const wallH = resolveWallHeight();
    if (rec.floorMesh) {
      rec.floorMesh.geometry.dispose();
      rec.floorMesh.geometry = buildSlabGeometry(
        rec.polygonPts,
        levelBaseY(rec.level, wallH) + SLAB_LIFT,
        rec.floorHoles,
      );
    }
    if (rec.ceilMesh) {
      rec.ceilMesh.geometry.dispose();
      rec.ceilMesh.geometry = buildSlabGeometry(
        rec.polygonPts,
        levelBaseY(rec.level, wallH) + wallH - CEIL_GAP,
        rec.ceilHoles,
      );
    }
  };

  /** 清理某座楼梯的全部洞口包边 */
  const clearStairTrims = (stair: StairRec): void => {
    for (const group of stair.holeTrims.values()) disposeTrimGroup(group);
    stair.holeTrims.clear();
  };

  /** 清理某块楼板 / 天花板关联的洞口包边（删除楼板时调用） */
  const clearSlabTrims = (slabId: number): void => {
    const prefix = `${slabId}:`;
    for (const stair of get().stairs) {
      for (const key of [...stair.holeTrims.keys()]) {
        if (!key.startsWith(prefix)) continue;
        const group = stair.holeTrims.get(key);
        if (group) disposeTrimGroup(group);
        stair.holeTrims.delete(key);
      }
    }
  };

  /** 给某座楼梯在某块楼板（floor / ceiling）上的洞口生成一圈包边 */
  const buildHoleTrim = (
    stair: StairRec,
    slab: SlabRec,
    kind: 'floor' | 'ceiling',
    polygon: Point2D[],
  ): void => {
    if (!stair.object) return;
    const key = `${slab.id}:${kind}`;
    const old = stair.holeTrims.get(key);
    if (old) {
      disposeTrimGroup(old);
      stair.holeTrims.delete(key);
    }
    const wallH = resolveWallHeight();
    const planeY =
      kind === 'ceiling'
        ? levelBaseY(slab.level, wallH) + wallH - CEIL_GAP
        : levelBaseY(slab.level, wallH) + SLAB_LIFT;
    const trimGroup = buildHoleTrimGroup(polygon, planeY);
    stair.object.add(trimGroup);
    stair.holeTrims.set(key, trimGroup);
  };

  /** 清除某座楼梯在所有楼板 / 天花板上的洞口并重建受影响几何 */
  const clearStairHole = (stair: StairRec): void => {
    const touched = new Set<SlabRec>();
    for (const slab of get().slabs) {
      const beforeFloor = slab.floorHoles.length;
      slab.floorHoles = slab.floorHoles.filter((h) => h.stairId !== stair.id);
      if (slab.floorHoles.length !== beforeFloor) touched.add(slab);
      const beforeCeil = slab.ceilHoles.length;
      slab.ceilHoles = slab.ceilHoles.filter((h) => h.stairId !== stair.id);
      if (slab.ceilHoles.length !== beforeCeil) touched.add(slab);
    }
    for (const slab of touched) rebuildSlabGeometry(slab);
    clearStairTrims(stair);
  };

  /**
   * 重算某座楼梯的洞口（先清旧洞，再开新洞）：
   * 本层楼梯切开本层天花板（level === stair.level）与上一层楼板（level === stair.level + 1），
   * 楼板上的洞口只有当楼梯终点落在该楼板轮廓内时才开。
   */
  const applyStairHole = (stair: StairRec): void => {
    clearStairHole(stair);
    const wallH = resolveWallHeight();
    const polygon = computeStairHolePolygon(stair, wallH);
    if (!polygon || polygon.length < 3) return;
    for (const slab of get().slabs) {
      let kind: 'floor' | 'ceiling' | null = null;
      if (slab.level === stair.level + 1) kind = 'floor';
      else if (slab.level === stair.level) kind = 'ceiling';
      if (!kind) continue;
      if (kind === 'ceiling' && !slab.ceilExists) continue;
      if (!pointInPolygon(stair.to.x, stair.to.z, slab.polygonPts)) continue;
      const hole: SlabHole = {
        stairId: stair.id,
        polygon: polygon.map((p) => ({ x: p.x, z: p.z })),
      };
      if (kind === 'floor') slab.floorHoles = [...slab.floorHoles, hole];
      else slab.ceilHoles = [...slab.ceilHoles, hole];
      rebuildSlabGeometry(slab);
      buildHoleTrim(stair, slab, kind, polygon);
    }
  };

  /** 某层新增楼板后：重算与该层相关的楼梯洞口（本层天花板 / 上一层楼板） */
  const reapplyStairHolesForLevel = (level: number): void => {
    for (const stair of get().stairs) {
      if (stair.level === level || stair.level === level - 1) applyStairHole(stair);
    }
  };

  const disposeSlabObject = (rec: SlabRec): void => {
    const groups = ensureGroups();
    for (const mesh of [rec.floorMesh, rec.ceilMesh]) {
      if (!mesh) continue;
      groups?.slabs.remove(mesh);
      mesh.geometry.dispose();
      disposeMaterial(mesh.material);
    }
    rec.floorMesh = null;
    rec.ceilMesh = null;
  };

  const removeEntityObject = (
    group: THREE.Group | undefined,
    rec: { object: THREE.Object3D | null },
  ): void => {
    if (!rec.object) return;
    group?.remove(rec.object);
    disposeObject(rec.object);
    rec.object = null;
  };

  /* ---------- 地形 / 遮罩 ---------- */

  const rebuildTerrain = (data?: Partial<Pick<SceneData, 'terrainHeights'>>): void => {
    const state = get();
    const groups = state.groups;
    const scene = state.attachedScene;
    // 移除旧地形
    if (state.terrainMesh) {
      scene?.remove(state.terrainMesh);
      state.terrainMesh.geometry.dispose();
      disposeMaterial(state.terrainMesh.material);
    }
    if (!scene || !groups) {
      set({ terrainMesh: null });
      return;
    }
    const geo = createTerrainGeometry();
    const heights = data?.terrainHeights;
    const base =
      heights && heights.length === TERRAIN_VERTEX_COUNT
        ? Float32Array.from(heights)
        : new Float32Array(TERRAIN_VERTEX_COUNT);
    applyTerrainHeights(geo, base);
    // Pascal 人工湖通过轮廓开洞实现，河流通过高度图真实雕刻阶梯河谷
    const displayHeights = useWaterStore.getState().setTerrainHeights(base);
    applyTerrainHeights(geo, displayHeights);
    const terrain = buildTerrain({ geometry: geo });
    if (!(terrain instanceof THREE.Mesh)) {
      set({ terrainMesh: null });
      return;
    }
    terrain.name = 'terrain';
    scene.add(terrain);
    set({ terrainMesh: terrain });
  };

  /* ---------- 恢复 / 捕获 ---------- */

  const clearRuntime = (): void => {
    stopTreeAnimations();
    const state = get();
    const groups = state.groups;
    if (state.cityObject) {
      state.attachedScene?.remove(state.cityObject);
      disposeObject(state.cityObject);
    }
    for (const w of state.walls) {
      disposeWallObject(w);
      for (const win of w.windows) {
        if (win.object) {
          groups?.windows.remove(win.object);
          disposeObject(win.object);
        }
      }
      for (const d of w.doors) {
        if (d.object) {
          groups?.doors.remove(d.object);
          disposeObject(d.object);
        }
      }
    }
    for (const s of state.slabs) disposeSlabObject(s);
    for (const r of state.roofs) removeEntityObject(groups?.roofs, r);
    for (const t of state.trusses) removeEntityObject(groups?.trusses, t);
    for (const s of state.stairs) {
      clearStairTrims(s);
      removeEntityObject(groups?.stairs, s);
    }
    for (const r of state.railings) removeEntityObject(groups?.railings, r);
    for (const p of state.pillars) removeEntityObject(groups?.pillars, p);
    for (const t of state.trees) removeEntityObject(groups?.trees, t);
    for (const it of state.items) removeEntityObject(groups?.items, it);
    for (const f of state.flora) removeEntityObject(groups?.flora, f);

    const maskData = createMaskData();
    set({
      walls: [],
      slabs: [],
      roofs: [],
      trusses: [],
      stairs: [],
      railings: [],
      pillars: [],
      trees: [],
      items: [],
      flora: [],
      maskData,
      maskRev: 0,
      maskDataUrl: null,
      cityObject: null,
      idSeq: 0,
    });
  };

  const restoreFromData = (data: SceneData): void => {
    // resetProjectState 会清空选中；撤销 / 重做若原选中实体仍在新场景里则回填，面板保持打开并回显
    const prevSelection = useEditorStore.getState().selection;
    useEditorStore.getState().resetProjectState(data);
    clearRuntime();

    // 运行时空数组已清空，接下来的重建均基于局部数组，最后一次性写回
    let idSeq = 0;
    const nid = (): number => {
      idSeq += 1;
      return idSeq;
    };

    const wallH = resolveWallHeight();
    const level = normalizeLevel(useEditorStore.getState().level);

    const walls: WallRec[] = data.walls.map((w) => {
      const inward =
        w.innerNrm && Number.isFinite(w.innerNrm.x) && Number.isFinite(w.innerNrm.z)
          ? new THREE.Vector2(w.innerNrm.x, w.innerNrm.z)
          : leftNormal(w.a, w.b);
      if (inward.lengthSq() < 1e-8) inward.copy(leftNormal(w.a, w.b));
      else inward.normalize();
      const wallId = nid();
      const windows: WindowRec[] = w.windows.map((win) => ({
        ...win,
        id: nid(),
        wallId,
        object: null,
      }));
      const doors: DoorRec[] = w.doors.map((d) => ({ ...d, id: nid(), wallId, object: null }));
      return {
        ...w,
        a: { ...w.a },
        b: { ...w.b },
        innerColor: materialColor(w.innerMaterialId, DEFAULT_WALL_COLOR),
        windows,
        doors,
        inward,
        id: wallId,
        mesh: null,
        baseGeo: null,
      };
    });

    const slabs: SlabRec[] = data.slabs.map((s) => ({
      ...s,
      polygonPts: s.polygonPts.map((p) => ({ ...p })),
      id: nid(),
      floorMesh: null,
      ceilMesh: null,
      floorHoles: [],
      ceilHoles: [],
    }));
    const roofs: RoofRec[] = data.roofs.map((r) => {
      const rec: RoofRec = { ...r, id: nid(), object: null };
      rec.object = buildRoof({
        id: rec.id,
        level: rec.level,
        cx: rec.cx,
        cz: rec.cz,
        w: rec.w,
        d: rec.d,
        rot: rec.rot,
        type: rec.type,
        pitch: rec.pitch,
        overhang: rec.overhang,
        thick: rec.thick,
        endStyle: rec.endStyle,
        ridge: rec.ridge,
        gableFill: rec.gableFill,
        materialId: rec.materialId,
        color: rec.color,
        eaveY: rec.eaveY,
      });
      rec.object.userData.roofId = rec.id;
      return rec;
    });
    const trusses: TrussRec[] = data.trusses.map((t) => {
      const rec: TrussRec = { ...t, id: nid(), object: null };
      rec.object = buildTruss({
        id: rec.id,
        level: rec.level,
        cx: rec.cx,
        cz: rec.cz,
        w: rec.w,
        d: rec.d,
        rot: rec.rot,
        type: rec.type,
        pitch: rec.pitch,
        overhang: rec.overhang,
        endStyle: rec.endStyle,
        rafterGap: rec.rafterGap,
        beams: rec.beams,
        color: rec.color,
        eaveY: rec.eaveY,
      });
      rec.object.userData.trussId = rec.id;
      return rec;
    });
    const stairs: StairRec[] = data.stairs.map((s) => {
      const rec: StairRec = {
        ...s,
        from: { ...s.from },
        to: { ...s.to },
        corner: s.corner ? { ...s.corner } : null,
        id: nid(),
        object: null,
        holeTrims: new Map(),
      };
      rec.object = buildStair({
        id: rec.id,
        level: rec.level,
        from: rec.from,
        to: rec.to,
        corner: rec.corner,
        style: rec.style,
        width: rec.width,
        steps: rec.steps,
        railing: rec.railing,
        treadColor: rec.treadColor,
        bodyColor: rec.bodyColor,
        railingColor: rec.railingColor,
        wallHeight: wallH,
      });
      rec.object.userData.stairId = rec.id;
      return rec;
    });
    const railings: RailingRec[] = data.railings.map((r) => {
      const rec: RailingRec = {
        ...r,
        from: { ...r.from },
        to: { ...r.to },
        id: nid(),
        object: null,
      };
      rec.object = buildRailing({
        id: rec.id,
        level: rec.level,
        from: rec.from,
        to: rec.to,
        height: rec.height,
        style: rec.style,
        spacing: rec.spacing,
        color: rec.color,
        skipFirstPost: rec.skipFirstPost,
        skipLastPost: rec.skipLastPost,
        wallHeight: wallH,
        groundAt: (x, z) => surfaceYOf(x, z, 1),
      });
      rec.object.userData.railingId = rec.id;
      return rec;
    });
    const pillars: PillarRec[] = data.pillars.map((p) => {
      const rec: PillarRec = { ...p, id: nid(), object: null };
      rec.object = buildPillar({
        id: rec.id,
        level: rec.level,
        x: rec.x,
        z: rec.z,
        size: rec.size,
        type: rec.type,
        color: rec.color,
        wallHeight: wallH,
        groundAt: (x, z) => surfaceYOf(x, z, 1),
      });
      rec.object.userData.pillarId = rec.id;
      return rec;
    });
    const trees: TreeRec[] = data.trees.map((t) => {
      const rec: TreeRec = { ...t, id: nid(), object: null };
      const obj = makeModelObject('tree', t.fileName || TREE_DEFAULT_FILE);
      obj.position.set(t.x, surfaceYOf(t.x, t.z, t.level), t.z);
      if (t.ry !== undefined) obj.rotation.y = t.ry;
      if (t.s !== undefined) obj.scale.setScalar(t.s);
      obj.userData.treeId = rec.id;
      rec.object = obj;
      return rec;
    });
    const items: ItemRec[] = data.items.map((it) => {
      const rec: ItemRec = { ...it, id: nid(), object: null };
      const obj = makeModelObject('item', it.fileName || ITEM_DEFAULT_FILE);
      obj.position.set(it.x, surfaceYOf(it.x, it.z, it.level) + it.y, it.z);
      obj.rotation.y = it.ry;
      obj.scale.setScalar(it.scale > 0 ? it.scale : 1);
      obj.userData.itemId = rec.id;
      rec.object = obj;
      return rec;
    });
    const flora: FloraRec[] = data.flora.map((f) => {
      const rec: FloraRec = { ...f, id: nid(), object: null };
      const obj = makeModelObject(f.type === 'flower' ? 'flower' : 'grass', f.fileName);
      obj.position.set(f.x, f.y, f.z);
      obj.rotation.y = f.ry;
      obj.scale.setScalar(f.s > 0 ? f.s : 1);
      obj.userData.floraId = rec.id;
      rec.object = obj;
      return rec;
    });

    // 古建：保留存档里的 id（撤销 / 读档后 id 不变 → R3F 根节点不因 key 变化重挂）
    const buildings: BuildingRec[] = (data.buildings ?? []).map((rec) => cloneBuildingRec(rec));
    const maxBuildingId = buildings.reduce((max, rec) => Math.max(max, rec.id), 0);

    const maskData = createMaskData();
    resetMaskData(maskData);
    // 读档后统计缺失的本地模型（存档只记文件名，模型本体不在 JSON 里）
    const missingFiles = collectMissingModels({
      trees,
      flora,
      items,
      cityFileName: data.city && data.city.fileName ? data.city.fileName : null,
      models: get().models,
    });

    set({
      walls,
      slabs,
      roofs,
      trusses,
      stairs,
      railings,
      pillars,
      trees,
      items,
      flora,
      buildings,
      idSeq: Math.max(idSeq, maxBuildingId),
      maskData,
      maskRev: 0,
      maskDataUrl: null,
      missingFiles,
      missingPromptVisible: missingFiles.length > 0,
      meta: {
        title: data.title,
        projectStarted: data.projectStarted,
        terrainMask: data.terrainMask,
        terrainTex: data.terrainTex,
        customTextures: data.customTextures.map((c) => ({ ...c })),
        city: data.city ? { ...data.city, transform: { ...data.city.transform } } : null,
      },
    });

    // 地形高度
    rebuildTerrain({ terrainHeights: data.terrainHeights });
    useWaterStore.getState().replaceAll(
      data.pascalPonds ?? [],
      data.pascalPools ?? [],
      data.pascalRivers ?? [],
    );

    const groups = get().groups;
    if (groups) {
      // 读档：全场景按端点连通性串链后统一斜接（矩形房间四角 / L 型转角闭合）
      const wallQuadMap = computeWallQuadMap(walls, WALL_T);
      for (const wall of walls) rebuildWallObject(wall, wallQuadMap);
      for (const slab of slabs) addSlabMesh(slab, slab.polygonPts);
      for (const r of roofs) if (r.object) groups.roofs.add(r.object);
      for (const t of trusses) if (t.object) groups.trusses.add(t.object);
      for (const s of stairs) if (s.object) groups.stairs.add(s.object);
      for (const r of railings) if (r.object) groups.railings.add(r.object);
      for (const p of pillars) if (p.object) groups.pillars.add(p.object);
      for (const t of trees) if (t.object) groups.trees.add(t.object);
      for (const it of items) if (it.object) groups.items.add(it.object);
      for (const f of flora) if (f.object) groups.flora.add(f.object);
      // 楼梯洞口不入存档：按当前楼梯 / 楼板重算（本层天花板 + 上一层楼板 + 一圈包边）
      for (const stair of stairs) applyStairHole(stair);
    }
    // 保持 editor store 的当前层号合理：restore 后回到存档记录的楼层
    if (level !== useEditorStore.getState().level) {
      useEditorStore.setState({ level });
    }
    if (prevSelection !== null) {
      const kept = ((): boolean => {
        switch (prevSelection.kind) {
          case 'window':
            return walls.some((wall) => wall.windows.some((win) => win.id === prevSelection.id));
          case 'door':
            return walls.some((wall) => wall.doors.some((door) => door.id === prevSelection.id));
          case 'wall':
            return walls.some((wall) => wall.id === prevSelection.id);
          case 'slab':
            return slabs.some((slab) => slab.id === prevSelection.id);
          case 'roof':
            return roofs.some((roof) => roof.id === prevSelection.id);
          case 'truss':
            return trusses.some((truss) => truss.id === prevSelection.id);
          case 'stair':
            return stairs.some((stair) => stair.id === prevSelection.id);
          case 'railing':
            return railings.some((railing) => railing.id === prevSelection.id);
          case 'pillar':
            return pillars.some((pillar) => pillar.id === prevSelection.id);
          case 'tree':
            return trees.some((tree) => tree.id === prevSelection.id);
          case 'item':
            return items.some((item) => item.id === prevSelection.id);
          case 'building':
            return buildings.some((building) => building.id === prevSelection.id);
          default:
            return false;
        }
      })();
      if (kept) useEditorStore.getState().setSelection(prevSelection);
    }
  };

  const captureSceneData = (): SceneData => {
    const st = get();
    const ed = useEditorStore.getState();
    const base = createEmptyScene(st.meta.title);
    const heights = st.terrainHeightsArray();

    const walls: Wall[] = st.walls.map((w) => ({
      level: w.level,
      a: { x: w.a.x, z: w.a.z },
      b: { x: w.b.x, z: w.b.z },
      color: w.color,
      materialId: w.materialId,
      innerMaterialId: w.innerMaterialId,
      innerNrm: w.innerUserSet ? { x: w.inward.x, z: w.inward.y } : null,
      innerUserSet: w.innerUserSet,
      windows: w.windows.map((win) => ({
        u: win.u,
        width: win.width,
        height: win.height,
        sill: win.sill,
        type: win.type,
        style: win.style,
        flip: win.flip,
        open: win.open,
        openTarget: win.openTarget,
        userFrameColor: win.userFrameColor,
        userSashColor: win.userSashColor,
      })),
      doors: w.doors.map((d) => ({
        u: d.u,
        width: d.width,
        height: d.height,
        type: d.type,
        style: d.style,
        flip: d.flip,
        open: d.open,
        openTarget: d.openTarget,
        userPanelColor: d.userPanelColor,
      })),
    }));

    const slabs: Slab[] = st.slabs.map((s) => ({
      level: s.level,
      polygonPts: s.polygonPts.map((p) => ({ x: p.x, z: p.z })),
      color: s.color,
      materialId: s.materialId,
      ceilExists: s.ceilExists,
      ceilColor: s.ceilColor,
      ceilMaterialId: s.ceilMaterialId,
    }));

    const roofs: Roof[] = st.roofs.map((r) => ({
      level: r.level,
      cx: r.cx,
      cz: r.cz,
      w: r.w,
      d: r.d,
      rot: r.rot,
      type: r.type,
      pitch: r.pitch,
      overhang: r.overhang,
      thick: r.thick,
      endStyle: r.endStyle,
      ridge: r.ridge,
      gableFill: r.gableFill,
      materialId: r.materialId,
      color: r.color,
      eaveY: r.eaveY,
    }));

    const trusses: Truss[] = st.trusses.map((t) => ({
      level: t.level,
      cx: t.cx,
      cz: t.cz,
      w: t.w,
      d: t.d,
      rot: t.rot,
      type: t.type,
      pitch: t.pitch,
      overhang: t.overhang,
      endStyle: t.endStyle,
      rafterGap: t.rafterGap,
      beams: t.beams,
      color: t.color,
      eaveY: t.eaveY,
    }));

    const stairs: Stair[] = st.stairs.map((s) => ({
      level: s.level,
      from: { x: s.from.x, z: s.from.z },
      to: { x: s.to.x, z: s.to.z },
      corner: s.corner ? { x: s.corner.x, z: s.corner.z } : null,
      style: s.style,
      width: s.width,
      steps: s.steps,
      treadColor: s.treadColor,
      bodyColor: s.bodyColor,
      railing: s.railing,
      railingColor: s.railingColor,
    }));

    const railings: Railing[] = st.railings.map((r) => ({
      level: r.level,
      from: { x: r.from.x, z: r.from.z },
      to: { x: r.to.x, z: r.to.z },
      height: r.height,
      style: r.style,
      spacing: r.spacing,
      color: r.color,
      baseY: r.baseY,
      skipFirstPost: r.skipFirstPost,
      skipLastPost: r.skipLastPost,
    }));

    const pillars: Pillar[] = st.pillars.map((p) => ({
      level: p.level,
      x: p.x,
      z: p.z,
      size: p.size,
      type: p.type,
      color: p.color,
    }));

    const trees: Tree[] = st.trees.map((t) => ({
      level: t.level,
      x: t.x,
      z: t.z,
      fileName: t.fileName,
      ...(t.ry !== undefined ? { ry: t.ry } : {}),
      ...(t.s !== undefined ? { s: t.s } : {}),
    }));

    const items: Item[] = st.items.map((it) => ({
      level: it.level,
      x: it.x,
      z: it.z,
      ry: it.ry,
      y: it.y,
      scale: it.scale,
      fileName: it.fileName,
    }));

    const flora: Flora[] = st.flora.map((f) => ({
      type: f.type,
      x: f.x,
      y: f.y,
      z: f.z,
      ry: f.ry,
      s: f.s,
      level: f.level,
      fileName: f.fileName,
    }));

    const buildings: BuildingRec[] = st.buildings.map(cloneBuildingRec);

    const terrainTex: TerrainTex = {
      ground: st.meta.terrainTex.ground ? { ...st.meta.terrainTex.ground } : null,
      road: st.meta.terrainTex.road ? { ...st.meta.terrainTex.road } : null,
      water: st.meta.terrainTex.water ? { ...st.meta.terrainTex.water } : null,
    };

    return {
      ...base,
      title: st.meta.title,
      WALL_H: ed.wallHeight,
      projectStarted: st.meta.projectStarted,
      envHour: ed.envHour,
      levels: ed.levels.map((l) => ({ ...l })),
      state: {
        level: ed.level,
        snap: ed.toolOptions.snap,
        terrainMode: ed.toolOptions.terrainMode,
      },
      terrainHeights: heights,
      terrainMask: st.maskDataUrl ?? st.meta.terrainMask,
      terrainTex,
      customTextures: st.meta.customTextures.map((c) => ({ ...c })),
      walls,
      slabs,
      roofs,
      trusses,
      stairs,
      railings,
      pillars,
      trees,
      items,
      city: st.meta.city ? { ...st.meta.city, transform: { ...st.meta.city.transform } } : null,
      flora,
      buildings,
      pascalPonds: useWaterStore.getState().ponds,
      pascalPools: useWaterStore.getState().pools,
      pascalRivers: useWaterStore.getState().rivers,
    };
  };

  /* ---------- 动作实现 ---------- */

  const attachImpl = (scene: THREE.Scene): void => {
    if (get().attachedScene === scene && get().groups !== null) return;
    if (get().attachedScene !== null) get().detach();

    const root = new THREE.Group();
    root.name = 'scene-root';
    const groups: SceneGroups = {
      root,
      walls: new THREE.Group(),
      windows: new THREE.Group(),
      doors: new THREE.Group(),
      slabs: new THREE.Group(),
      roofs: new THREE.Group(),
      trusses: new THREE.Group(),
      stairs: new THREE.Group(),
      railings: new THREE.Group(),
      pillars: new THREE.Group(),
      trees: new THREE.Group(),
      items: new THREE.Group(),
      flora: new THREE.Group(),
    };
    groups.walls.name = 'walls';
    groups.windows.name = 'windows';
    groups.doors.name = 'doors';
    groups.slabs.name = 'slabs';
    groups.roofs.name = 'roofs';
    groups.trusses.name = 'trusses';
    groups.stairs.name = 'stairs';
    groups.railings.name = 'railings';
    groups.pillars.name = 'pillars';
    groups.trees.name = 'trees';
    groups.items.name = 'items';
    groups.flora.name = 'flora';
    for (const key of Object.keys(groups) as Array<keyof SceneGroups>) {
      if (key !== 'root') root.add(groups[key]);
    }
    scene.add(root);
    set({ attachedScene: scene, groups });
    useWaterStore.getState().attach(scene);
    rebuildTerrain();
  };

  const detachImpl = (): void => {
    const state = get();
    const scene = state.attachedScene;
    useWaterStore.getState().detach();
    clearRuntime();
    if (state.groups) {
      scene?.remove(state.groups.root);
    }
    if (state.terrainMesh) {
      scene?.remove(state.terrainMesh);
      state.terrainMesh.geometry.dispose();
      disposeMaterial(state.terrainMesh.material);
    }
    set({ attachedScene: null, groups: null, terrainMesh: null, buildings: [] });
  };

  const addWallChainImpl = (rawPoints: Point2D[], closed: boolean): WallRec[] => {
    const ed = useEditorStore.getState();
    const level = normalizeLevel(ed.level);
    const existingWalls = get().walls;

    // 1) 清理相邻重合点
    const pts: Point2D[] = [];
    for (const p of rawPoints) {
      const prev = pts[pts.length - 1];
      if (prev && samePoint(prev, p)) continue;
      pts.push({ x: p.x, z: p.z });
    }
    if (pts.length < 2) return [];

    let closedFinal = closed;
    const absorbed: AbsorbedWall[] = [];
    let chain = pts;

    // 2) 开放折线：与端点相接的旧墙自动串联重建（保证拐角斜接；闭合成环同样生成楼板）
    if (!closed) {
      const used = new Set<WallRec>();
      const wallAt = (p: Point2D): { wall: WallRec; other: Point2D } | null => {
        for (const w of existingWalls) {
          if (w.level !== level || used.has(w)) continue;
          if (samePoint(w.a, p)) return { wall: w, other: w.b };
          if (samePoint(w.b, p)) return { wall: w, other: w.a };
        }
        return null;
      };

      for (let guard = 0; guard < 64; guard += 1) {
        const hit = wallAt(chain[0]);
        if (!hit) break;
        used.add(hit.wall);
        absorbed.push({ wall: hit.wall, windows: hit.wall.windows, doors: hit.wall.doors });
        if (chain.length >= 3 && samePoint(hit.other, chain[chain.length - 1])) {
          closedFinal = true;
          break;
        }
        if (chain.some((q) => samePoint(q, hit.other))) {
          used.delete(hit.wall);
          absorbed.pop();
          break;
        }
        chain = [{ x: hit.other.x, z: hit.other.z }, ...chain];
      }

      if (!closedFinal) {
        for (let guard = 0; guard < 64; guard += 1) {
          const hit = wallAt(chain[chain.length - 1]);
          if (!hit) break;
          used.add(hit.wall);
          absorbed.push({ wall: hit.wall, windows: hit.wall.windows, doors: hit.wall.doors });
          if (chain.length >= 3 && samePoint(hit.other, chain[0])) {
            closedFinal = true;
            break;
          }
          if (chain.some((q) => samePoint(q, hit.other))) {
            used.delete(hit.wall);
            absorbed.pop();
            break;
          }
          chain = [...chain, { x: hit.other.x, z: hit.other.z }];
        }
      }

      // 二次清理相邻重合点
      const cleaned: Point2D[] = [];
      for (const p of chain) {
        const prev = cleaned[cleaned.length - 1];
        if (prev && samePoint(prev, p)) continue;
        cleaned.push(p);
      }
      chain = cleaned;
      if (chain.length < 2) return [];
    }

    const isLoop = closedFinal && chain.length >= 3;
    // 闭环内法线符号（CCW 环左法线指向环内）
    let area = 0;
    if (isLoop) {
      for (let i = 0; i < chain.length; i += 1) {
        const a = chain[i];
        const b = chain[(i + 1) % chain.length];
        area += a.x * b.z - b.x * a.z;
      }
    }
    const innerSign = isLoop && area < 0 ? -1 : 1;

    // 3) 生成新墙段
    const created: WallRec[] = [];
    const segCount = isLoop ? chain.length : chain.length - 1;
    for (let i = 0; i < segCount; i += 1) {
      const a = chain[i];
      const b = chain[(i + 1) % chain.length];
      if (samePoint(a, b)) continue;
      const rec = makeWallRec(a, b, level);
      if (isLoop) rec.inward = leftNormal(a, b).multiplyScalar(innerSign);
      created.push(rec);
    }
    if (created.length === 0) return [];

    // 4) 搬运被串联旧墙的材质与洞口（按段端点匹配，正反向都算）
    const byKey = new Map<string, { rec: WallRec; reversed: boolean }>();
    for (const nw of created) {
      byKey.set(segKey(nw.a, nw.b), { rec: nw, reversed: false });
      byKey.set(segKey(nw.b, nw.a), { rec: nw, reversed: true });
    }
    const absorbedWalls = new Set(absorbed.map((item) => item.wall));
    for (const item of absorbed) {
      const hit = byKey.get(segKey(item.wall.a, item.wall.b));
      if (!hit) continue;
      const dst = hit.rec;
      const src = item.wall;
      dst.color = src.color;
      dst.materialId = src.materialId;
      dst.innerMaterialId = src.innerMaterialId;
      dst.innerUserSet = src.innerUserSet;
      if (src.innerUserSet && src.innerNrm) {
        dst.inward = new THREE.Vector2(src.innerNrm.x, src.innerNrm.z).normalize();
      }
      const dstLen = wallLength(dst);
      const mapU = (u: number): number => (hit.reversed ? dstLen - u : u);
      for (const win of item.windows) {
        const nw: WindowRec = {
          ...win,
          id: nextId(),
          wallId: dst.id,
          u: THREE.MathUtils.clamp(
            mapU(win.u),
            win.width / 2 + 0.05,
            Math.max(win.width / 2 + 0.05, dstLen - win.width / 2 - 0.05),
          ),
          object: null,
        };
        if (!openingOverlaps(dst, nw.u, nw.width)) dst.windows.push(nw);
      }
      for (const d of item.doors) {
        const nd: DoorRec = {
          ...d,
          id: nextId(),
          wallId: dst.id,
          u: THREE.MathUtils.clamp(
            mapU(d.u),
            d.width / 2 + 0.05,
            Math.max(d.width / 2 + 0.05, dstLen - d.width / 2 - 0.05),
          ),
          object: null,
        };
        if (!openingOverlaps(dst, nd.u, nd.width)) dst.doors.push(nd);
      }
    }

    // 5) 释放被吸收旧墙的对象（门窗对象先随旧墙释放）
    for (const item of absorbed) {
      const w = item.wall;
      for (const win of w.windows) {
        const groups = get().groups;
        if (win.object) {
          groups?.windows.remove(win.object);
          disposeObject(win.object);
        }
      }
      for (const d of w.doors) {
        const groups = get().groups;
        if (d.object) {
          groups?.doors.remove(d.object);
          disposeObject(d.object);
        }
      }
      disposeWallObject(w);
    }

    const nextWalls = existingWalls.filter((w) => !absorbedWalls.has(w)).concat(created);

    // 6) 闭环 → 生成楼板（地板 + 天花板）
    let nextSlabs = get().slabs;
    if (isLoop) {
      const slab = {
        level,
        polygonPts: chain.map((p) => ({ x: p.x, z: p.z })),
        color: DEFAULT_SURFACE_COLOR,
        materialId: DEFAULT_FLOOR_MATERIAL_ID,
        ceilExists: true,
        ceilColor: DEFAULT_SURFACE_COLOR,
        ceilMaterialId: DEFAULT_FLOOR_MATERIAL_ID,
        id: nextId(),
        floorMesh: null,
        ceilMesh: null,
        floorHoles: [],
        ceilHoles: [],
      } satisfies SlabRec;
      addSlabMesh(slab, slab.polygonPts);
      nextSlabs = [...nextSlabs, slab];
    }

    set({ walls: nextWalls, slabs: nextSlabs });
    // 整层重建：新建墙与未吸收的旧墙可能共享新端点，统一重算斜接才能保证拐角闭合
    rebuildWallsOnLevel(level);
    // 新房间楼板可能正好是已有楼梯的上一层楼板 / 本层天花板：补一遍洞口
    if (isLoop) reapplyStairHolesForLevel(level);
    return created;
  };

  const placeWindowImpl = (
    wallId: number,
    u: number,
    overrides: WindowPlaceOverrides = {},
  ): WindowRec | null => {
    const wall = get().walls.find((w) => w.id === wallId);
    if (!wall) return null;
    const len = wallLength(wall);
    if (len < WINDOW_MIN_WALL) return null;
    const opts = useEditorStore.getState().toolOptions;
    const rawWidth = overrides.width ?? opts.windowWidth ?? WINDOW_DEFAULTS.width;
    const width = Math.min(Math.max(0.2, rawWidth), len - 0.3);
    const half = width / 2 + 0.05;
    const cu = THREE.MathUtils.clamp(u, half, Math.max(half + 0.01, len - half));
    if (openingOverlaps(wall, cu, width)) return null;

    const rec: WindowRec = {
      id: nextId(),
      wallId: wall.id,
      u: cu,
      width,
      height: overrides.height ?? opts.windowHeight ?? WINDOW_DEFAULTS.height,
      sill: overrides.sill ?? opts.windowSill ?? WINDOW_DEFAULTS.sill,
      type: overrides.type ?? 'casement',
      style: overrides.style ?? 'single',
      flip: overrides.flip ?? false,
      open: overrides.open ?? 0,
      openTarget: overrides.open ?? 0,
      userFrameColor: overrides.userFrameColor ?? null,
      userSashColor: overrides.userSashColor ?? null,
      object: null,
    };
    wall.windows.push(rec);
    set({ walls: [...get().walls] });
    rebuildWallObject(wall);
    return rec;
  };

  const placeDoorImpl = (
    wallId: number,
    u: number,
    overrides: DoorPlaceOverrides = {},
  ): DoorRec | null => {
    const wall = get().walls.find((w) => w.id === wallId);
    if (!wall) return null;
    const len = wallLength(wall);
    if (len < DOOR_MIN_WALL) return null;
    const opts = useEditorStore.getState().toolOptions;
    const rawWidth = overrides.width ?? opts.doorWidth ?? DOOR_DEFAULTS.width;
    const width = Math.min(Math.max(0.3, rawWidth), len - 0.3);
    const half = width / 2 + 0.05;
    const cu = THREE.MathUtils.clamp(u, half, Math.max(half + 0.01, len - half));
    if (openingOverlaps(wall, cu, width)) return null;

    const rec: DoorRec = {
      id: nextId(),
      wallId: wall.id,
      u: cu,
      width,
      height: overrides.height ?? opts.doorHeight ?? DOOR_DEFAULTS.height,
      type: overrides.type ?? 'hinged',
      style: overrides.style ?? 'panel',
      flip: overrides.flip ?? false,
      open: overrides.open ?? 0,
      openTarget: overrides.open ?? 0,
      userPanelColor: overrides.userPanelColor ?? null,
      object: null,
    };
    wall.doors.push(rec);
    set({ walls: [...get().walls] });
    rebuildWallObject(wall);
    return rec;
  };

  const deleteOpeningImpl = (kind: 'window' | 'door', id: number): boolean => {
    for (const wall of get().walls) {
      if (kind === 'window') {
        const idx = wall.windows.findIndex((w) => w.id === id);
        if (idx < 0) continue;
        const [rec] = wall.windows.splice(idx, 1);
        removeOpeningFromWall('window', rec);
        set({ walls: [...get().walls] });
        rebuildWallObject(wall);
        return true;
      }
      const idx = wall.doors.findIndex((d) => d.id === id);
      if (idx < 0) continue;
      const [rec] = wall.doors.splice(idx, 1);
      removeOpeningFromWall('door', rec);
      set({ walls: [...get().walls] });
      rebuildWallObject(wall);
      return true;
    }
    return false;
  };

  const deleteWallImpl = (id: number): boolean => {
    const wall = get().walls.find((w) => w.id === id);
    if (!wall) return false;
    const groups = get().groups;
    for (const win of wall.windows) {
      if (win.object) {
        groups?.windows.remove(win.object);
        disposeObject(win.object);
      }
    }
    for (const d of wall.doors) {
      if (d.object) {
        groups?.doors.remove(d.object);
        disposeObject(d.object);
      }
    }
    disposeWallObject(wall);
    set({ walls: get().walls.filter((w) => w !== wall) });
    // 删墙后原拐角退化为平头端：重建同层剩余墙体的斜接
    rebuildWallsOnLevel(wall.level);
    return true;
  };

  const deleteEntityImpl = (selection: Selection): boolean => {
    const { kind, id } = selection;
    const state = get();
    const groups = state.groups;
    const ed = useEditorStore.getState();
    let ok = false;

    if (kind === 'window') ok = deleteOpeningImpl('window', id);
    else if (kind === 'door') ok = deleteOpeningImpl('door', id);
    else if (kind === 'wall') ok = deleteWallImpl(id);
    else if (kind === 'slab') {
      const rec = state.slabs.find((s) => s.id === id);
      if (rec) {
        // 楼板被删掉后，它洞口上的那圈包边也要一起收掉，否则会在半空留一个方框
        clearSlabTrims(rec.id);
        disposeSlabObject(rec);
        set({ slabs: state.slabs.filter((s) => s !== rec) });
        ok = true;
      }
    } else if (kind === 'roof') {
      const rec = state.roofs.find((r) => r.id === id);
      if (rec) {
        removeEntityObject(groups?.roofs, rec);
        set({ roofs: state.roofs.filter((r) => r !== rec) });
        ok = true;
      }
    } else if (kind === 'truss') {
      const rec = state.trusses.find((t) => t.id === id);
      if (rec) {
        removeEntityObject(groups?.trusses, rec);
        set({ trusses: state.trusses.filter((t) => t !== rec) });
        ok = true;
      }
    } else if (kind === 'stair') {
      const rec = state.stairs.find((s) => s.id === id);
      if (rec) {
        // 先补洞再删楼梯（补洞需要 stair.id），同时清理洞口包边
        clearStairHole(rec);
        removeEntityObject(groups?.stairs, rec);
        set({ stairs: state.stairs.filter((s) => s !== rec) });
        ok = true;
      }
    } else if (kind === 'railing') {
      const rec = state.railings.find((r) => r.id === id);
      if (rec) {
        removeEntityObject(groups?.railings, rec);
        set({ railings: state.railings.filter((r) => r !== rec) });
        ok = true;
      }
    } else if (kind === 'pillar') {
      const rec = state.pillars.find((p) => p.id === id);
      if (rec) {
        removeEntityObject(groups?.pillars, rec);
        set({ pillars: state.pillars.filter((p) => p !== rec) });
        ok = true;
      }
    } else if (kind === 'tree') {
      const rec = state.trees.find((t) => t.id === id);
      if (rec) {
        removeEntityObject(groups?.trees, rec);
        set({ trees: state.trees.filter((t) => t !== rec) });
        ok = true;
      }
    } else if (kind === 'item') {
      const rec = state.items.find((it) => it.id === id);
      if (rec) {
        removeEntityObject(groups?.items, rec);
        set({ items: state.items.filter((it) => it !== rec) });
        ok = true;
      }
    } else if (kind === 'building') {
      ok = deleteBuildingImpl(id);
    }
    if (ok && ed.selection && ed.selection.kind === kind && ed.selection.id === id) {
      ed.clearSelection();
    }
    return ok;
  };

  const addSlabImpl = (polygonPts: Point2D[], level?: number): SlabRec => {
    const lvl = normalizeLevel(level ?? useEditorStore.getState().level);
    const rec: SlabRec = {
      id: nextId(),
      level: lvl,
      polygonPts: polygonPts.map((p) => ({ x: p.x, z: p.z })),
      color: DEFAULT_SURFACE_COLOR,
      materialId: DEFAULT_FLOOR_MATERIAL_ID,
      ceilExists: true,
      ceilColor: DEFAULT_SURFACE_COLOR,
      ceilMaterialId: DEFAULT_FLOOR_MATERIAL_ID,
      floorMesh: null,
      ceilMesh: null,
      floorHoles: [],
      ceilHoles: [],
    };
    addSlabMesh(rec, rec.polygonPts);
    set({ slabs: [...get().slabs, rec] });
    // 新楼板可能正好压在已有楼梯的上一层 / 构成本层天花板：补一遍洞口
    reapplyStairHolesForLevel(lvl);
    return rec;
  };

  const addRoofImpl = (input: RoofInput): RoofRec => {
    const ed = useEditorStore.getState();
    const level = normalizeLevel(input.level ?? ed.level);
    const wallH = resolveWallHeight();
    const eaveY = isFiniteNumber(input.eaveY) ? input.eaveY : levelBaseY(level, wallH) + wallH;
    const id = nextId();
    const rec: RoofRec = {
      id,
      level,
      cx: input.cx,
      cz: input.cz,
      w: Math.max(0.4, input.w),
      d: Math.max(0.4, input.d),
      rot: input.rot ?? 0,
      type: input.type ?? 'gable',
      pitch: input.pitch ?? 30,
      overhang: input.overhang ?? 0.5,
      thick: input.thick ?? 0.12,
      endStyle: input.endStyle ?? 'flush',
      ridge: input.ridge ?? true,
      gableFill: input.gableFill ?? true,
      materialId: input.materialId ?? 'tile',
      color: colorToHex(input.color),
      eaveY,
      object: null,
    };
    rec.object = buildRoof({
      id,
      level: rec.level,
      cx: rec.cx,
      cz: rec.cz,
      w: rec.w,
      d: rec.d,
      rot: rec.rot,
      type: rec.type,
      pitch: rec.pitch,
      overhang: rec.overhang,
      thick: rec.thick,
      endStyle: rec.endStyle,
      ridge: rec.ridge,
      gableFill: rec.gableFill,
      materialId: rec.materialId,
      color: rec.color,
      eaveY: rec.eaveY,
    });
    rec.object.userData.roofId = rec.id;
    get().groups?.roofs.add(rec.object);
    set({ roofs: [...get().roofs, rec] });
    return rec;
  };

  const addTrussImpl = (input: TrussInput): TrussRec => {
    const ed = useEditorStore.getState();
    const level = normalizeLevel(input.level ?? ed.level);
    const wallH = resolveWallHeight();
    const eaveY = isFiniteNumber(input.eaveY) ? input.eaveY : levelBaseY(level, wallH) + wallH;
    const id = nextId();
    const rec: TrussRec = {
      id,
      level,
      cx: input.cx,
      cz: input.cz,
      w: Math.max(0.4, input.w),
      d: Math.max(0.4, input.d),
      rot: input.rot ?? 0,
      type: input.type ?? 'gable',
      pitch: input.pitch ?? 30,
      overhang: input.overhang ?? 0.5,
      endStyle: input.endStyle ?? 'span',
      rafterGap: input.rafterGap ?? 0.32,
      beams: input.beams ?? true,
      color: null,
      eaveY,
      object: null,
    };
    rec.object = buildTruss({
      id,
      level: rec.level,
      cx: rec.cx,
      cz: rec.cz,
      w: rec.w,
      d: rec.d,
      rot: rec.rot,
      type: rec.type,
      pitch: rec.pitch,
      overhang: rec.overhang,
      endStyle: rec.endStyle,
      rafterGap: rec.rafterGap,
      beams: rec.beams,
      color: rec.color,
      eaveY: rec.eaveY,
    });
    rec.object.userData.trussId = rec.id;
    get().groups?.trusses.add(rec.object);
    set({ trusses: [...get().trusses, rec] });
    return rec;
  };

  const addStairImpl = (input: StairInput): StairRec => {
    const ed = useEditorStore.getState();
    const level = normalizeLevel(input.level ?? ed.level);
    const wallH = resolveWallHeight();
    const id = nextId();
    const rec: StairRec = {
      id,
      level,
      from: { x: input.from.x, z: input.from.z },
      to: { x: input.to.x, z: input.to.z },
      corner: input.corner ? { x: input.corner.x, z: input.corner.z } : null,
      style: input.style ?? 'straight',
      width: input.width ?? STAIR_DEFAULTS.width,
      steps: input.steps ?? STAIR_DEFAULTS.steps,
      treadColor: colorToHex(input.treadColor),
      bodyColor: colorToHex(input.bodyColor),
      railing: input.railing ?? true,
      railingColor: colorToHex(input.railingColor),
      object: null,
      holeTrims: new Map(),
    };
    rec.object = buildStair({
      id,
      level: rec.level,
      from: rec.from,
      to: rec.to,
      corner: rec.corner,
      style: rec.style,
      width: rec.width,
      steps: rec.steps,
      railing: rec.railing,
      treadColor: rec.treadColor,
      bodyColor: rec.bodyColor,
      railingColor: rec.railingColor,
      wallHeight: wallH,
    });
    rec.object.userData.stairId = rec.id;
    get().groups?.stairs.add(rec.object);
    set({ stairs: [...get().stairs, rec] });
    // 放好楼梯后切开本层天花板 / 上一层楼板并生成收边
    applyStairHole(rec);
    return rec;
  };

  const addRailingImpl = (input: RailingInput): RailingRec => {
    const ed = useEditorStore.getState();
    const level = normalizeLevel(input.level ?? ed.level);
    const wallH = resolveWallHeight();
    const id = nextId();
    // 与原版 railingBaseY 一致：1 层取中点地形高，2 层及以上踩在楼板面（+0.02）
    const baseY = isFiniteNumber(input.baseY)
      ? input.baseY
      : level === 1
        ? surfaceYOf((input.from.x + input.to.x) / 2, (input.from.z + input.to.z) / 2, 1)
        : levelBaseY(level, wallH) + SLAB_LIFT;
    const rec: RailingRec = {
      id,
      level,
      from: { x: input.from.x, z: input.from.z },
      to: { x: input.to.x, z: input.to.z },
      height: input.height ?? RAILING_DEFAULTS.height,
      style: input.style ?? 'rail',
      spacing: input.spacing ?? RAILING_DEFAULTS.spacing,
      color: colorToHex(input.color),
      baseY,
      skipFirstPost: input.skipFirstPost === true,
      skipLastPost: input.skipLastPost === true,
      object: null,
    };
    // baseY 只作数据记录：几何按层规则逐点取地面高（1 层跟地形起伏，2 层+ 楼板面 +0.02）
    rec.object = buildRailing({
      id,
      level: rec.level,
      from: rec.from,
      to: rec.to,
      height: rec.height,
      style: rec.style,
      spacing: rec.spacing,
      color: rec.color,
      skipFirstPost: rec.skipFirstPost,
      skipLastPost: rec.skipLastPost,
      wallHeight: wallH,
      groundAt: (x, z) => surfaceYOf(x, z, 1),
    });
    rec.object.userData.railingId = rec.id;
    get().groups?.railings.add(rec.object);
    set({ railings: [...get().railings, rec] });
    return rec;
  };

  const addRailingChainImpl = (points: Point2D[], closed: boolean): RailingRec[] => {
    const cleaned: Point2D[] = [];
    for (const p of points) {
      const prev = cleaned[cleaned.length - 1];
      if (prev && Math.hypot(prev.x - p.x, prev.z - p.z) < 0.1) continue;
      cleaned.push({ x: p.x, z: p.z });
    }
    if (cleaned.length < 2) return [];
    const chain = closed ? [...cleaned, { ...cleaned[0] }] : cleaned;
    const segCount = chain.length - 1;
    const created: RailingRec[] = [];
    const opts = useEditorStore.getState().toolOptions.railing;
    for (let i = 0; i < segCount; i += 1) {
      const a = chain[i];
      const b = chain[i + 1];
      if (Math.hypot(b.x - a.x, b.z - a.z) < 0.1) continue;
      const rec = addRailingImpl({
        from: a,
        to: b,
        height: opts.height,
        style: opts.style,
        spacing: opts.spacing,
        skipFirstPost: i > 0,
        skipLastPost: closed && i === segCount - 1,
      });
      created.push(rec);
    }
    return created;
  };

  const addPillarImpl = (input: PillarInput): PillarRec => {
    const ed = useEditorStore.getState();
    const level = normalizeLevel(input.level ?? ed.level);
    const wallH = resolveWallHeight();
    const id = nextId();
    const rec: PillarRec = {
      id,
      level,
      x: input.x,
      z: input.z,
      size: input.size ?? PILLAR_DEFAULT_SIZE,
      type: input.type ?? 'square',
      color: colorToHex(input.color),
      object: null,
    };
    rec.object = buildPillar({
      id,
      level: rec.level,
      x: rec.x,
      z: rec.z,
      size: rec.size,
      type: rec.type,
      color: rec.color,
      wallHeight: wallH,
      groundAt: (x, z) => surfaceYOf(x, z, 1),
    });
    rec.object.userData.pillarId = rec.id;
    get().groups?.pillars.add(rec.object);
    set({ pillars: [...get().pillars, rec] });
    return rec;
  };

  const addTreeImpl = (
    x: number,
    z: number,
    fileName?: string,
    level?: number,
    pose?: { ry?: number; s?: number },
  ): TreeRec => {
    const lvl = normalizeLevel(level ?? useEditorStore.getState().level);
    const file = fileName || TREE_DEFAULT_FILE;
    const ry = pose?.ry && Number.isFinite(pose.ry) ? pose.ry : undefined;
    const s = pose?.s && Number.isFinite(pose.s) && pose.s > 0 ? pose.s : undefined;
    const id = nextId();
    const rec: TreeRec = { id, level: lvl, x, z, fileName: file, ...(ry !== undefined ? { ry } : {}), ...(s !== undefined ? { s } : {}), object: null };
    const obj = makeModelObject('tree', file);
    obj.position.set(x, surfaceYOf(x, z, lvl), z);
    if (ry !== undefined) obj.rotation.y = ry;
    if (s !== undefined) obj.scale.setScalar(s);
    obj.userData.treeId = id;
    rec.object = obj;
    get().groups?.trees.add(obj);
    set({ trees: [...get().trees, rec] });
    return rec;
  };

  /** 确定性伪随机（LCG），保证同一种子复现同一片森林 */
  const seededRandom = (seed: number): (() => number) => {
    let state = (Math.floor(seed) >>> 0) || 1;
    return () => {
      state = (Math.imul(1664525, state) + 1013904223) >>> 0;
      return state / 4294967296;
    };
  };

  const plantForestImpl = (input: ForestInput): TreeRec[] => {
    const st = get();
    const cx = Number.isFinite(input.centerX) ? (input.centerX as number) : 0;
    const cz = Number.isFinite(input.centerZ) ? (input.centerZ as number) : 0;
    const radius = THREE.MathUtils.clamp(input.radius ?? 42, 5, 160);
    const count = Math.max(1, Math.min(300, Math.floor(input.count ?? 28)));
    const minSpacing = THREE.MathUtils.clamp(input.minSpacing ?? 4.5, 1.5, 20);
    const rand = seededRandom(input.seed ?? 1);
    const lvl = normalizeLevel(input.level ?? useEditorStore.getState().level);
    const models =
      input.models && input.models.length > 0
        ? input.models
        : [useEditorStore.getState().toolOptions.natureModels.tree];
    const avoid = input.avoidBuildings !== false;

    // 古建占地近似排除区（柱网尺寸 + 出檐 + 树冠安全距）
    const exclusions: Array<{ x: number; z: number; r: number }> = [];
    if (avoid) {
      for (const b of st.buildings) {
        const w = b.b.x_rooms * b.b.DK + 2 * b.b.platform_extend;
        const d = b.b.y_rooms * b.b.DK + 2 * b.b.platform_extend;
        exclusions.push({ x: b.location[0], z: b.location[2], r: Math.hypot(w, d) * 0.5 + 3 });
      }
      // 保留地面指南针周边视野
      exclusions.push({ x: 0, z: 8, r: 9 });
    }

    const existing = st.trees.map((t) => ({ x: t.x, z: t.z }));
    const placed: TreeRec[] = [];
    const maxAttempts = count * 60;
    for (let attempt = 0; attempt < maxAttempts && placed.length < count; attempt++) {
      const angle = rand() * Math.PI * 2;
      const dist = Math.sqrt(rand()) * radius;
      const x = cx + Math.cos(angle) * dist;
      const z = cz + Math.sin(angle) * dist;
      if (exclusions.some((e) => Math.hypot(x - e.x, z - e.z) < e.r)) continue;
      if (
        existing.some((t) => Math.hypot(x - t.x, z - t.z) < minSpacing) ||
        placed.some((t) => Math.hypot(x - t.x, z - t.z) < minSpacing)
      ) {
        continue;
      }
      const fileName = models[Math.floor(rand() * models.length)];
      const pose = { ry: rand() * Math.PI * 2, s: 0.78 + rand() * 0.48 };
      const rec = addTreeImpl(x, z, fileName, lvl, pose);
      placed.push(rec);
    }
    return placed;
  };

  const addItemImpl = (x: number, z: number, input: ItemInput = {}): ItemRec => {
    const lvl = normalizeLevel(input.level ?? useEditorStore.getState().level);
    const edOpts = useEditorStore.getState().toolOptions;
    const file = input.fileName || edOpts.itemModel || ITEM_DEFAULT_FILE;
    const ry = isFiniteNumber(input.ry) ? input.ry : edOpts.itemRotation;
    const scale = input.scale && input.scale > 0 ? input.scale : 1;
    const y = isFiniteNumber(input.y) ? input.y : 0;
    const id = nextId();
    const rec: ItemRec = { id, level: lvl, x, z, ry, y, scale, fileName: file, object: null };
    const obj = makeModelObject('item', file);
    obj.position.set(x, surfaceYOf(x, z, lvl) + y, z);
    obj.rotation.y = ry;
    obj.scale.setScalar(scale);
    obj.userData.itemId = id;
    rec.object = obj;
    get().groups?.items.add(obj);
    set({ items: [...get().items, rec] });
    return rec;
  };

  const addFloraImpl = (
    type: FloraType,
    x: number,
    z: number,
    input: FloraInput = {},
  ): FloraRec => {
    const lvl = normalizeLevel(input.level ?? useEditorStore.getState().level);
    const models = useEditorStore.getState().toolOptions.natureModels;
    const file =
      input.fileName ||
      (type === 'flower' ? models.flower : models.grass) ||
      FLORA_DEFAULT_FILE[type];
    const ry = isFiniteNumber(input.ry) ? input.ry : 0;
    const s = isFiniteNumber(input.s) && input.s > 0 ? input.s : 1;
    const y = isFiniteNumber(input.y) ? input.y : surfaceYOf(x, z, lvl);
    const id = nextId();
    const rec: FloraRec = { id, type, x, y, z, ry, s, level: lvl, fileName: file, object: null };
    const obj = makeModelObject(type === 'flower' ? 'flower' : 'grass', file);
    obj.position.set(x, y, z);
    obj.rotation.y = ry;
    obj.scale.setScalar(s);
    obj.userData.floraId = id;
    rec.object = obj;
    get().groups?.flora.add(obj);
    set({ flora: [...get().flora, rec] });
    return rec;
  };

  const applyPaintImpl = (target: Selection, spec: string, color: number): boolean => {
    const state = get();
    if (target.kind === 'wall') {
      const wall = state.walls.find((w) => w.id === target.id);
      if (!wall || !wall.mesh) return false;
      wall.color = clampHex(color);
      wall.materialId = spec;
      const mats = wall.mesh.material;
      if (Array.isArray(mats) && mats[0] instanceof THREE.MeshStandardMaterial) {
        mats[0].color.setHex(clampHex(color));
      }
      set({ walls: [...state.walls] });
      return true;
    }
    if (target.kind === 'slab') {
      const slab = state.slabs.find((s) => s.id === target.id);
      if (!slab) return false;
      slab.color = clampHex(color);
      slab.materialId = spec;
      const fm = slab.floorMesh?.material;
      if (fm instanceof THREE.MeshStandardMaterial) fm.color.setHex(clampHex(color));
      const cm = slab.ceilMesh?.material;
      if (cm instanceof THREE.MeshStandardMaterial) cm.color.setHex(clampHex(color));
      slab.ceilColor = clampHex(color);
      slab.ceilMaterialId = spec;
      set({ slabs: [...state.slabs] });
      return true;
    }
    return false;
  };

  /* ---------- Inspector / 城市 / 元信息更新 ---------- */

  const replaceEntityObject = (
    group: THREE.Group | undefined,
    rec: { object: THREE.Object3D | null },
    next: THREE.Object3D,
  ): void => {
    if (rec.object) {
      group?.remove(rec.object);
      disposeObject(rec.object);
    }
    rec.object = next;
    group?.add(next);
  };

  const rebuildStairRec = (rec: StairRec): void => {
    const wallH = resolveWallHeight();
    // 旧包边挂在旧楼梯对象下，重建后按新尺寸 / 新样式重新生成
    clearStairTrims(rec);
    const next = buildStair({
      id: rec.id,
      level: rec.level,
      from: rec.from,
      to: rec.to,
      corner: rec.corner,
      style: rec.style,
      width: rec.width,
      steps: rec.steps,
      railing: rec.railing,
      treadColor: rec.treadColor,
      bodyColor: rec.bodyColor,
      railingColor: rec.railingColor,
      wallHeight: wallH,
    });
    next.userData.stairId = rec.id;
    replaceEntityObject(get().groups?.stairs, rec, next);
  };

  const rebuildRailingRec = (rec: RailingRec): void => {
    const wallH = resolveWallHeight();
    const next = buildRailing({
      id: rec.id,
      level: rec.level,
      from: rec.from,
      to: rec.to,
      height: rec.height,
      style: rec.style,
      spacing: rec.spacing,
      color: rec.color,
      skipFirstPost: rec.skipFirstPost,
      skipLastPost: rec.skipLastPost,
      wallHeight: wallH,
      groundAt: (x, z) => surfaceYOf(x, z, 1),
    });
    next.userData.railingId = rec.id;
    replaceEntityObject(get().groups?.railings, rec, next);
  };

  const rebuildPillarRec = (rec: PillarRec): void => {
    const wallH = resolveWallHeight();
    const next = buildPillar({
      id: rec.id,
      level: rec.level,
      x: rec.x,
      z: rec.z,
      size: rec.size,
      type: rec.type,
      color: rec.color,
      wallHeight: wallH,
      groundAt: (x, z) => surfaceYOf(x, z, 1),
    });
    next.userData.pillarId = rec.id;
    replaceEntityObject(get().groups?.pillars, rec, next);
  };

  const rebuildRoofRec = (rec: RoofRec): void => {
    const next = buildRoof({
      id: rec.id,
      level: rec.level,
      cx: rec.cx,
      cz: rec.cz,
      w: rec.w,
      d: rec.d,
      rot: rec.rot,
      type: rec.type,
      pitch: rec.pitch,
      overhang: rec.overhang,
      thick: rec.thick,
      endStyle: rec.endStyle,
      ridge: rec.ridge,
      gableFill: rec.gableFill,
      materialId: rec.materialId,
      color: rec.color,
      eaveY: rec.eaveY,
    });
    next.userData.roofId = rec.id;
    replaceEntityObject(get().groups?.roofs, rec, next);
  };

  const rebuildTrussRec = (rec: TrussRec): void => {
    const next = buildTruss({
      id: rec.id,
      level: rec.level,
      cx: rec.cx,
      cz: rec.cz,
      w: rec.w,
      d: rec.d,
      rot: rec.rot,
      type: rec.type,
      pitch: rec.pitch,
      overhang: rec.overhang,
      endStyle: rec.endStyle,
      rafterGap: rec.rafterGap,
      beams: rec.beams,
      color: rec.color,
      eaveY: rec.eaveY,
    });
    next.userData.trussId = rec.id;
    replaceEntityObject(get().groups?.trusses, rec, next);
  };

  const updateWindowImpl = (id: number, patch: WindowPatch): boolean => {
    const wall = get().walls.find((w) => w.windows.some((win) => win.id === id));
    const win = wall?.windows.find((item) => item.id === id);
    if (!wall || !win) return false;
    const len = wallLength(wall);
    const prevW = win.width;
    const prevH = win.height;
    const prevSill = win.sill;
    const prevU = win.u;

    if (patch.width !== undefined) {
      win.width = Math.min(Math.max(0.1, patch.width), Math.max(0.15, len - 0.3));
    }
    if (patch.height !== undefined) win.height = Math.max(0.1, patch.height);
    if (patch.sill !== undefined) win.sill = Math.max(0, patch.sill);
    if (patch.u !== undefined) win.u = patch.u;
    const half = win.width / 2 + 0.05;
    win.u = THREE.MathUtils.clamp(win.u, half, Math.max(half + 0.001, len - half));

    let appearance = false;
    if (patch.type !== undefined) {
      win.type = patch.type;
      appearance = true;
    }
    if (patch.style !== undefined) {
      win.style = patch.style;
      appearance = true;
    }
    if (patch.flip !== undefined) {
      win.flip = patch.flip;
      appearance = true;
    }
    if (patch.userFrameColor !== undefined) {
      win.userFrameColor = patch.userFrameColor;
      appearance = true;
    }
    if (patch.userSashColor !== undefined) {
      win.userSashColor = patch.userSashColor;
      appearance = true;
    }
    const openChanged = patch.open !== undefined;
    if (patch.open !== undefined) {
      const open = THREE.MathUtils.clamp(patch.open, 0, 1);
      win.open = open;
      win.openTarget = open;
    }

    const geometryChanged =
      prevW !== win.width || prevH !== win.height || prevSill !== win.sill || prevU !== win.u;
    set({ walls: [...get().walls] });
    if (geometryChanged) {
      rebuildWallObject(wall);
      rebuildWindowObject(wall, win);
    } else if (appearance) {
      rebuildWindowObject(wall, win);
    } else if (openChanged && win.object) {
      applyWindowOpen(win.object, win.open);
    }
    return true;
  };

  const updateDoorImpl = (id: number, patch: DoorPatch): boolean => {
    const wall = get().walls.find((w) => w.doors.some((item) => item.id === id));
    const door = wall?.doors.find((item) => item.id === id);
    if (!wall || !door) return false;
    const len = wallLength(wall);
    const prevW = door.width;
    const prevH = door.height;
    const prevU = door.u;

    if (patch.width !== undefined) {
      door.width = Math.min(Math.max(0.15, patch.width), Math.max(0.2, len - 0.3));
    }
    if (patch.height !== undefined) door.height = Math.max(0.2, patch.height);
    if (patch.u !== undefined) door.u = patch.u;
    const half = door.width / 2 + 0.05;
    door.u = THREE.MathUtils.clamp(door.u, half, Math.max(half + 0.001, len - half));

    let appearance = false;
    if (patch.type !== undefined) {
      door.type = patch.type;
      appearance = true;
    }
    if (patch.style !== undefined) {
      door.style = patch.style;
      appearance = true;
    }
    if (patch.flip !== undefined) {
      door.flip = patch.flip;
      appearance = true;
    }
    if (patch.userPanelColor !== undefined) {
      door.userPanelColor = patch.userPanelColor;
      appearance = true;
    }
    const openChanged = patch.open !== undefined;
    if (patch.open !== undefined) {
      const open = THREE.MathUtils.clamp(patch.open, 0, 1);
      door.open = open;
      door.openTarget = open;
    }

    const geometryChanged = prevW !== door.width || prevH !== door.height || prevU !== door.u;
    set({ walls: [...get().walls] });
    if (geometryChanged) {
      rebuildWallObject(wall);
      rebuildDoorObject(wall, door);
    } else if (appearance) {
      rebuildDoorObject(wall, door);
    } else if (openChanged && door.object) {
      applyDoorOpen(door.object, door.open);
    }
    return true;
  };

  const updateWallImpl = (id: number, patch: WallPatch): boolean => {
    const wall = get().walls.find((w) => w.id === id);
    if (!wall) return false;
    if (patch.swapInner === true) {
      wall.inward.multiplyScalar(-1);
      wall.innerUserSet = true;
    }
    if (patch.color !== undefined) wall.color = clampHex(patch.color);
    if (patch.materialId !== undefined) wall.materialId = patch.materialId;
    if (patch.innerColor !== undefined) wall.innerColor = clampHex(patch.innerColor);
    if (patch.innerMaterialId !== undefined) wall.innerMaterialId = patch.innerMaterialId;
    set({ walls: [...get().walls] });
    rebuildWallObject(wall);
    return true;
  };

  const updateStairImpl = (id: number, patch: StairPatch): boolean => {
    const rec = get().stairs.find((s) => s.id === id);
    if (!rec) return false;
    if (patch.style !== undefined) {
      rec.style = patch.style;
      rec.corner = null;
    }
    if (patch.width !== undefined) rec.width = Math.min(3, Math.max(0.3, patch.width));
    if (patch.steps !== undefined) rec.steps = Math.min(60, Math.max(3, Math.round(patch.steps)));
    if (patch.railing !== undefined) rec.railing = patch.railing;
    if (patch.treadColor !== undefined) rec.treadColor = colorToHex(patch.treadColor);
    if (patch.bodyColor !== undefined) rec.bodyColor = colorToHex(patch.bodyColor);
    if (patch.railingColor !== undefined) rec.railingColor = colorToHex(patch.railingColor);
    rebuildStairRec(rec);
    // 宽 / 级数 / 样式变化后洞口跟着重算（直跑 1 个矩形 / L 型 1 个 L 形，起点按眼高裁剪）
    applyStairHole(rec);
    set({ stairs: [...get().stairs] });
    return true;
  };

  const updateRailingImpl = (id: number, patch: RailingPatch): boolean => {
    const rec = get().railings.find((r) => r.id === id);
    if (!rec) return false;
    if (patch.height !== undefined) rec.height = Math.min(3, Math.max(0.3, patch.height));
    if (patch.style !== undefined) rec.style = patch.style;
    if (patch.spacing !== undefined) rec.spacing = Math.min(4, Math.max(0.2, patch.spacing));
    if (patch.color !== undefined) rec.color = colorToHex(patch.color);
    rebuildRailingRec(rec);
    set({ railings: [...get().railings] });
    return true;
  };

  const updatePillarImpl = (id: number, patch: PillarPatch): boolean => {
    const rec = get().pillars.find((p) => p.id === id);
    if (!rec) return false;
    if (patch.size !== undefined) rec.size = Math.min(2, Math.max(0.05, patch.size));
    if (patch.type !== undefined) rec.type = patch.type;
    if (patch.color !== undefined) rec.color = colorToHex(patch.color);
    rebuildPillarRec(rec);
    set({ pillars: [...get().pillars] });
    return true;
  };

  const updateItemImpl = (id: number, patch: ItemPatch): boolean => {
    const rec = get().items.find((it) => it.id === id);
    if (!rec) return false;
    if (patch.ry !== undefined && Number.isFinite(patch.ry)) rec.ry = patch.ry;
    if (patch.y !== undefined && Number.isFinite(patch.y)) rec.y = patch.y;
    if (patch.scale !== undefined && Number.isFinite(patch.scale)) {
      rec.scale = Math.min(10, Math.max(0.05, patch.scale));
    }
    if (rec.object) {
      rec.object.position.set(rec.x, surfaceYOf(rec.x, rec.z, rec.level) + rec.y, rec.z);
      rec.object.rotation.y = rec.ry;
      rec.object.scale.setScalar(rec.scale);
    }
    set({ items: [...get().items] });
    return true;
  };

  const updateRoofImpl = (id: number, patch: RoofPatch): boolean => {
    const rec = get().roofs.find((r) => r.id === id);
    if (!rec) return false;
    if (patch.type !== undefined) rec.type = patch.type;
    if (patch.pitch !== undefined) rec.pitch = Math.min(85, Math.max(3, patch.pitch));
    if (patch.overhang !== undefined) rec.overhang = Math.min(4, Math.max(0, patch.overhang));
    if (patch.thick !== undefined) rec.thick = Math.min(1, Math.max(0.02, patch.thick));
    if (patch.endStyle !== undefined) rec.endStyle = patch.endStyle;
    if (patch.ridge !== undefined) rec.ridge = patch.ridge;
    if (patch.gableFill !== undefined) rec.gableFill = patch.gableFill;
    if (patch.materialId !== undefined) rec.materialId = patch.materialId;
    if (patch.color !== undefined) rec.color = colorToHex(patch.color);
    rebuildRoofRec(rec);
    set({ roofs: [...get().roofs] });
    return true;
  };

  const updateTrussImpl = (id: number, patch: TrussPatch): boolean => {
    const rec = get().trusses.find((t) => t.id === id);
    if (!rec) return false;
    if (patch.type !== undefined) rec.type = patch.type;
    if (patch.pitch !== undefined) rec.pitch = Math.min(85, Math.max(3, patch.pitch));
    if (patch.overhang !== undefined) rec.overhang = Math.min(4, Math.max(0, patch.overhang));
    if (patch.endStyle !== undefined) rec.endStyle = patch.endStyle;
    if (patch.rafterGap !== undefined) rec.rafterGap = Math.min(1, Math.max(0.1, patch.rafterGap));
    if (patch.beams !== undefined) rec.beams = patch.beams;
    if (patch.color !== undefined) rec.color = colorToHex(patch.color);
    rebuildTrussRec(rec);
    set({ trusses: [...get().trusses] });
    return true;
  };

  const setTitleImpl = (title: string): void => {
    set((s) => ({ meta: { ...s.meta, title: normalizeTitle(title) } }));
  };

  const setTerrainTexImpl = (kind: GroundTexKind, tex: TextureRecord | null): void => {
    set((s) => ({
      meta: {
        ...s.meta,
        terrainTex: {
          ...s.meta.terrainTex,
          [kind]: tex ? { name: tex.name, data: tex.data } : null,
        },
      },
    }));
  };

  const removeCustomTextureImpl = (id: string): void => {
    set((s) => ({
      meta: {
        ...s.meta,
        customTextures: s.meta.customTextures.filter((t) => t.id !== id),
      },
    }));
  };

  /**
   * 城市模型导入（导航栏）或补选恢复共用：
   * 自动对位（尺寸离谱才缩放）→ 基准写入 userData.basePosition / baseScale → 叠加上一次变换 → 关闭投影。
   * 同名文件的补选沿用 meta.city 里已保存的变换（不把用户调好的缩放 / 位移清空）。
   */
  const importCityModelImpl = (fileName: string, object: THREE.Object3D): void => {
    const state = get();
    if (state.cityObject) {
      state.attachedScene?.remove(state.cityObject);
      disposeObject(state.cityObject);
    }
    const previous = state.meta.city;
    const transform =
      previous !== null && previous.fileName === fileName
        ? normalizeCityTransform(previous.transform)
        : defaultCityTransform();
    const terrain = state.terrainMesh;
    const groundY = terrain ? heightAt(0, 0, readTerrainHeights(terrain.geometry)) : 0;

    const fitted = fitCityToPlot(object, groundY);
    object.userData.basePosition = object.position.clone();
    object.userData.baseScale = object.scale.x;
    object.userData.autoFitted = fitted;
    object.userData.cityKind = 'model';
    object.traverse((child) => {
      if (!(child instanceof THREE.Mesh)) return;
      child.castShadow = false; // 城市体量太大，全量投影会把整张地图压黑还掉帧
      child.receiveShadow = true;
    });
    applyCityTransformToObject(object, transform);
    object.name = 'city-root';
    state.attachedScene?.add(object);
    set({ cityObject: object, meta: { ...get().meta, city: { fileName, transform } } });

    // 补选 / 重新导入对上了缺失清单里的城市 → 视为已恢复
    const missing = get().missingFiles;
    if (missing.includes(fileName)) {
      const remaining = missing.filter((name) => name !== fileName);
      set({
        missingFiles: remaining,
        missingPromptVisible: get().missingPromptVisible && remaining.length > 0,
      });
    }
    if (fitted) {
      useUiStore.getState().showToast('城市场景尺寸偏离常见范围，已自动缩放到约 150m 并对齐原点');
    }
  };

  const updateCityTransformImpl = (patch: Partial<CityTransform>): void => {
    const state = get();
    const city = state.meta.city;
    if (!city) return;
    const transform = normalizeCityTransform({ ...city.transform, ...patch });
    if (state.cityObject) applyCityTransformToObject(state.cityObject, transform);
    set({ meta: { ...state.meta, city: { ...city, transform } } });
  };

  const removeCityImpl = (): void => {
    const state = get();
    if (state.cityObject) {
      state.attachedScene?.remove(state.cityObject);
      disposeObject(state.cityObject);
    }
    set({ cityObject: null, meta: { ...state.meta, city: null } });
    useUiStore.getState().showToast('城市场景已移除');
  };

  /* ---------- 门窗开合 / 复制 ---------- */

  const setOpeningOpenTargetImpl = (
    kind: 'window' | 'door',
    id: number,
    target: number,
  ): boolean => {
    const value = Math.min(1, Math.max(0, Number.isFinite(target) ? target : 0));
    for (const wall of get().walls) {
      if (kind === 'window') {
        const rec = wall.windows.find((w) => w.id === id);
        if (rec) {
          rec.openTarget = value;
          return true;
        }
      } else {
        const rec = wall.doors.find((d) => d.id === id);
        if (rec) {
          rec.openTarget = value;
          return true;
        }
      }
    }
    return false;
  };

  /** 每帧把 open 向 openTarget 线性插值（系数 dt*10，与原版 animate 一致），只改运行时姿态不写 store */
  const animateOpeningsImpl = (dt: number): boolean => {
    const step = Math.min(1, Math.max(0, Number.isFinite(dt) ? dt : 0) * 10);
    if (step <= 0) return false;
    let changed = false;
    for (const wall of get().walls) {
      for (const win of wall.windows) {
        const diff = win.openTarget - win.open;
        if (Math.abs(diff) < 1e-4) continue;
        win.open = Math.abs(diff) <= step ? win.openTarget : win.open + diff * step;
        if (win.object) applyWindowOpen(win.object, win.open);
        changed = true;
      }
      for (const door of wall.doors) {
        const diff = door.openTarget - door.open;
        if (Math.abs(diff) < 1e-4) continue;
        door.open = Math.abs(diff) <= step ? door.openTarget : door.open + diff * step;
        if (door.object) applyDoorOpen(door.object, door.open);
        changed = true;
      }
    }
    return changed;
  };

  const copyOpeningImpl = (kind: 'window' | 'door', id: number): number | null => {
    for (const wall of get().walls) {
      if (kind === 'window') {
        const src = wall.windows.find((w) => w.id === id);
        if (!src) continue;
        const len = wallLength(wall);
        const width = src.width;
        const half = width / 2 + 0.05;
        const cu = src.u + width + 0.2;
        if (cu + half > len) return null; // 沿墙右移放不下 → 空间不足
        const rec = placeWindowImpl(wall.id, cu, {
          width,
          height: src.height,
          sill: src.sill,
          type: src.type,
          style: src.style,
          flip: src.flip,
          open: src.open,
          userFrameColor: src.userFrameColor,
          userSashColor: src.userSashColor,
        });
        if (!rec) return null;
        rec.openTarget = src.openTarget;
        if (rec.object) applyWindowOpen(rec.object, rec.open);
        return rec.id;
      }
      const src = wall.doors.find((d) => d.id === id);
      if (!src) continue;
      const len = wallLength(wall);
      const width = src.width;
      const half = width / 2 + 0.05;
      const cu = src.u + width + 0.2;
      if (cu + half > len) return null;
      const rec = placeDoorImpl(wall.id, cu, {
        width,
        height: src.height,
        type: src.type,
        // 原版：法式门强制玻璃门芯
        style: src.type === 'french' ? 'glass' : src.style,
        flip: src.flip,
        open: src.open,
        userPanelColor: src.userPanelColor,
      });
      if (!rec) return null;
      rec.openTarget = src.openTarget;
      if (rec.object) applyDoorOpen(rec.object, rec.open);
      return rec.id;
    }
    return null;
  };

  /* ---------- 缺失本地模型补选恢复 ---------- */

  const isFallbackObject = (obj: THREE.Object3D): boolean => obj.name.startsWith('fallback-');

  const applyRecoveredModelsImpl = (
    entries: ReadonlyArray<{ fileName: string; object: THREE.Object3D }>,
  ): number => {
    const map = new Map<string, THREE.Object3D>();
    for (const entry of entries) {
      if (entry.fileName.length > 0 && entry.object) map.set(entry.fileName, entry.object);
    }
    if (map.size === 0) return 0;

    // 先登记模板（makeModelObject 会从 models 里克隆）
    set((s) => {
      const models = { ...s.models };
      for (const [name, object] of map) models[name] = object;
      return { models };
    });

    const groups = get().groups;
    const recovered = new Set<string>();
    let updated = 0;

    // 树：占位低模 → 真模型（保持 x / z / 层级）
    const trees = get().trees.map((rec) => {
      const fileName = rec.fileName || TREE_DEFAULT_FILE;
      const entry = map.get(fileName);
      if (!entry || !rec.object || !isFallbackObject(rec.object)) return rec;
      const obj = makeModelObject('tree', fileName);
      obj.position.set(rec.x, surfaceYOf(rec.x, rec.z, rec.level), rec.z);
      if (rec.ry !== undefined) obj.rotation.y = rec.ry;
      if (rec.s !== undefined) obj.scale.setScalar(rec.s);
      obj.userData.treeId = rec.id;
      groups?.trees.remove(rec.object);
      disposeObject(rec.object);
      groups?.trees.add(obj);
      recovered.add(fileName);
      updated += 1;
      return { ...rec, object: obj };
    });

    // 花草：占位柱 → 真模型（保持位置 / 朝向 / 大小 / 层级）
    const flora = get().flora.map((rec) => {
      const kind = rec.type === 'flower' ? 'flower' : 'grass';
      const fileName = rec.fileName || FLORA_DEFAULT_FILE[kind];
      const entry = map.get(fileName);
      if (!entry || !rec.object || !isFallbackObject(rec.object)) return rec;
      const obj = makeModelObject(kind, fileName);
      obj.position.set(rec.x, rec.y, rec.z);
      obj.rotation.y = rec.ry;
      obj.scale.setScalar(rec.s > 0 ? rec.s : 1);
      obj.userData.floraId = rec.id;
      groups?.flora.remove(rec.object);
      disposeObject(rec.object);
      groups?.flora.add(obj);
      recovered.add(fileName);
      updated += 1;
      return { ...rec, object: obj };
    });

    // 家具：占位盒 → 真模型（保持位姿 / 朝向 / 高低 / 缩放 / 层级）
    const items = get().items.map((rec) => {
      const fileName = rec.fileName || ITEM_DEFAULT_FILE;
      const entry = map.get(fileName);
      if (!entry || !rec.object || !isFallbackObject(rec.object)) return rec;
      const obj = makeModelObject('item', fileName);
      obj.position.set(rec.x, surfaceYOf(rec.x, rec.z, rec.level) + rec.y, rec.z);
      obj.rotation.y = rec.ry;
      obj.scale.setScalar(rec.scale > 0 ? rec.scale : 1);
      obj.userData.itemId = rec.id;
      groups?.items.remove(rec.object);
      disposeObject(rec.object);
      groups?.items.add(obj);
      recovered.add(fileName);
      updated += 1;
      return { ...rec, object: obj };
    });

    if (trees.some((rec, i) => rec !== get().trees[i])) set({ trees });
    if (flora.some((rec, i) => rec !== get().flora[i])) set({ flora });
    if (items.some((rec, i) => rec !== get().items[i])) set({ items });

    // 城市：补选文件里有它 → 重新加载并保留读档记下的 transform
    const city = get().meta.city;
    if (city && !get().cityObject) {
      const entry = map.get(city.fileName);
      if (entry) {
        importCityModelImpl(city.fileName, entry);
        recovered.add(city.fileName);
        updated += 1;
      }
    }

    if (updated > 0) {
      const remaining = get().missingFiles.filter((name) => !recovered.has(name));
      set({ missingFiles: remaining, missingPromptVisible: false });
    }
    return updated;
  };

  const dismissMissingPromptImpl = (): void => {
    if (get().missingPromptVisible) set({ missingPromptVisible: false });
  };

  const syncMaskAfterPaintImpl = (rev: number): void => {
    let dataUrl: string | null = get().maskDataUrl;
    if (typeof document !== 'undefined') {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = 512;
        canvas.height = 512;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          const img = ctx.createImageData(512, 512);
          img.data.set(get().maskData);
          ctx.putImageData(img, 0, 0);
          dataUrl = canvas.toDataURL('image/png');
        }
      } catch {
        // 非浏览器环境忽略编码
      }
    }
    set((s) => ({
      maskRev: rev,
      maskDataUrl: dataUrl,
      meta: dataUrl ? { ...s.meta, terrainMask: dataUrl } : s.meta,
    }));
  };

  const terrainHeightsArrayImpl = (): number[] => {
    // 存档只保存不含河流 / 人工湖开挖的基础地形，读档时由 waterStore 重算显示高度，避免重复下挖
    const base = useWaterStore.getState().baseTerrainHeights;
    const mesh = get().terrainMesh;
    if (!base && !mesh) return [];
    const raw = base ?? readTerrainHeights(mesh!.geometry);
    let hasAny = false;
    for (let i = 0; i < raw.length; i += 1) {
      if (Math.abs(raw[i]) > 1e-6) {
        hasAny = true;
        break;
      }
    }
    if (!hasAny) return [];
    const out: number[] = new Array(raw.length);
    for (let i = 0; i < raw.length; i += 1) out[i] = Math.round(raw[i] * 1e4) / 1e4;
    return out;
  };

  /* ---------- 古建（阶段 1 方案 C） ---------- */

  /** 古建 id：同时参考 idSeq 与已有古建 id，避免读档保留 id 后与自增冲突 */
  const nextBuildingId = (): number => {
    const st = get();
    let max = st.idSeq;
    for (const rec of st.buildings) if (rec.id > max) max = rec.id;
    const id = max + 1;
    set({ idSeq: id });
    return id;
  };

  const addBuildingImpl = (input: BuildingInput = {}): BuildingRec => {
    const id = nextBuildingId();
    const rec: BuildingRec = {
      id,
      name: input.name?.trim() || `古建 ${id}`,
      b: input.b ? cloneBData(input.b) : defaultBuildingB(),
      presetId: input.presetId ?? 'single',
      instances: input.instances ? cloneBuildingInstances(input.instances) : null,
      location: input.location
        ? [input.location[0], input.location[1], input.location[2]]
        : [0, 0, 0],
      rotationY: input.rotationY ?? 0,
      level: input.level ?? normalizeLevel(useEditorStore.getState().level),
      decorations: input.decorations ? normalizeDecorList(input.decorations) : [],
    };
    set({ buildings: [...get().buildings, rec] });
    return rec;
  };

  const updateBuildingParamsImpl = (id: number, patch: BuildingParamsPatch): boolean => {
    const rec = get().buildings.find((item) => item.id === id);
    if (!rec) return false;
    const nextB = patchBuildingParams(rec.b, patch);
    const nextInstances = rec.instances ? propagateComboPatch(rec.instances, patch) : null;
    set({
      buildings: get().buildings.map((item) =>
        item.id === id ? { ...item, b: nextB, instances: nextInstances } : item,
      ),
    });
    return true;
  };

  const updateBuildingImpl = (id: number, patch: BuildingMetaPatch): boolean => {
    const rec = get().buildings.find((item) => item.id === id);
    if (!rec) return false;
    const next: BuildingRec = { ...rec };
    if (patch.name !== undefined) {
      const trimmed = patch.name.trim();
      if (trimmed.length > 0 && trimmed !== rec.name) next.name = trimmed;
    }
    if (patch.location !== undefined) {
      const [x, y, z] = patch.location;
      if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
        next.location = [x, y, z];
      }
    }
    if (patch.rotationY !== undefined && Number.isFinite(patch.rotationY)) {
      next.rotationY = patch.rotationY;
    }
    if (patch.level !== undefined && Number.isFinite(patch.level)) {
      next.level = normalizeLevel(Math.round(patch.level));
    }
    set({ buildings: get().buildings.map((item) => (item.id === id ? next : item)) });
    return true;
  };

  const setBuildingDecorationsImpl = (id: number, decorations: DecorItem[]): boolean => {
    const rec = get().buildings.find((item) => item.id === id);
    if (!rec) return false;
    const next = normalizeDecorList(decorations);
    set({
      buildings: get().buildings.map((item) =>
        item.id === id ? { ...item, decorations: next } : item,
      ),
    });
    return true;
  };

  const setBuildingPresetImpl = (id: number, presetId: string): boolean => {
    const rec = get().buildings.find((item) => item.id === id);
    if (!rec) return false;
    const resolved = resolvePresetState(presetId);
    if (resolved === null) return false;
    set({
      buildings: get().buildings.map((item) =>
        item.id === id
          ? {
              ...item,
              presetId: resolved.presetId,
              b: resolved.b,
              instances: resolved.instances,
            }
          : item,
      ),
    });
    return true;
  };

  const deleteBuildingImpl = (id: number): boolean => {
    const list = get().buildings;
    const next = list.filter((item) => item.id !== id);
    if (next.length === list.length) return false;
    set({ buildings: next });
    return true;
  };

  const initialScene = createEmptyScene();

  return {
    attachedScene: null,
    groups: null,
    terrainMesh: null,
    maskData: createMaskData(),
    maskRev: 0,
    maskDataUrl: null,
    cityObject: null,
    missingFiles: [],
    missingPromptVisible: false,
    meta: {
      title: initialScene.title,
      projectStarted: false,
      terrainMask: null,
      terrainTex: { ground: null, road: null, water: null },
      customTextures: [],
      city: null,
    },
    walls: [],
    slabs: [],
    roofs: [],
    trusses: [],
    stairs: [],
    railings: [],
    pillars: [],
    trees: [],
    items: [],
    flora: [],
    buildings: [],
    models: {},
    modelAnimations: {},
    idSeq: 0,

    attach: attachImpl,
    detach: detachImpl,
    restoreFromData,
    captureSceneData,
    registerModel: (fileName, object, animations) => {
      set((s) => ({
        models: { ...s.models, [fileName]: object },
        modelAnimations: animations?.length
          ? { ...s.modelAnimations, [fileName]: animations }
          : s.modelAnimations,
      }));
    },
    animateTreeAnimations: (dt) => {
      updateTreeWind(dt);
      // 柳树骨骼风摆也跟随风强：0 静止、1 原速、大风加快（上限 2×）
      const windScale = Math.min(2, Math.max(0, effectiveWindStrength()));
      for (const mixer of treeMixers) {
        const root = mixer.getRoot();
        if (!(root instanceof THREE.Object3D) || !root.parent) {
          mixer.stopAllAction();
          treeMixers.delete(mixer);
        } else {
          mixer.timeScale = windScale;
          mixer.update(dt);
        }
      }
    },

    addWallChain: addWallChainImpl,
    placeWindowOnWall: placeWindowImpl,
    placeDoorOnWall: placeDoorImpl,
    deleteOpening: deleteOpeningImpl,
    deleteWall: deleteWallImpl,
    deleteEntity: deleteEntityImpl,

    addSlab: addSlabImpl,
    addRoof: addRoofImpl,
    addTruss: addTrussImpl,
    addStair: addStairImpl,
    addRailing: addRailingImpl,
    addRailingChain: addRailingChainImpl,
    addPillar: addPillarImpl,
    addTree: addTreeImpl,
    plantForest: plantForestImpl,
    addItem: addItemImpl,
    addFlora: addFloraImpl,

    applyPaint: applyPaintImpl,
    syncMaskAfterPaint: syncMaskAfterPaintImpl,
    applyRecoveredModels: applyRecoveredModelsImpl,
    dismissMissingPrompt: dismissMissingPromptImpl,
    setOpeningOpenTarget: setOpeningOpenTargetImpl,
    animateOpenings: animateOpeningsImpl,
    copyOpening: copyOpeningImpl,
    setTitle: setTitleImpl,
    setTerrainTex: setTerrainTexImpl,
    removeCustomTexture: removeCustomTextureImpl,
    importCityModel: importCityModelImpl,
    updateCityTransform: updateCityTransformImpl,
    removeCity: removeCityImpl,
    updateWindow: updateWindowImpl,
    updateDoor: updateDoorImpl,
    updateWall: updateWallImpl,
    updateStair: updateStairImpl,
    updateRailing: updateRailingImpl,
    updatePillar: updatePillarImpl,
    updateItem: updateItemImpl,
    updateRoof: updateRoofImpl,
    updateTruss: updateTrussImpl,

    addBuilding: addBuildingImpl,
    updateBuildingParams: updateBuildingParamsImpl,
    updateBuilding: updateBuildingImpl,
    setBuildingDecorations: setBuildingDecorationsImpl,
    setBuildingPreset: setBuildingPresetImpl,
    deleteBuilding: deleteBuildingImpl,

    addCustomTexture: (texture) =>
      set((s) => ({
        meta: {
          ...s.meta,
          customTextures: [
            ...s.meta.customTextures.filter((t) => t.id !== texture.id),
            { ...texture },
          ],
        },
      })),
    terrainHeightsArray: terrainHeightsArrayImpl,
    surfaceY: (x, z, level) =>
      surfaceYOf(x, z, normalizeLevel(level ?? useEditorStore.getState().level)),
  };
});

/** 撤销 / 重做历史使用的场景适配器（整场景快照） */
export function createSceneHistoryAdapter(): HistorySceneAdapter {
  return {
    capture: () => useSceneStore.getState().captureSceneData(),
    restore: (scene) => useSceneStore.getState().restoreFromData(scene),
  };
}

/** 地面贴图类型守卫辅助（避免未使用导入告警；贴图种类由 Paint 面板保存在 toolOptions） */
export function isGroundTexKind(value: string): value is GroundTexKind {
  return value === 'ground' || value === 'road' || value === 'water';
}

/** 供 UI 展示的贴图记录类型别名 */
export type { TextureRecord };
