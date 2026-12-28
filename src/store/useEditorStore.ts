import { create } from 'zustand';
import type { DecorType } from '../building/decor';
import type {
  EditorMode,
  EndStyle,
  GroundTexKind,
  Level,
  LevelDisplayMode,
  Point2D,
  RailingStyle,
  RoofMaterialId,
  RoofType,
  SceneData,
  Selection,
  SnapMode,
  StairStyle,
  TerrainMode,
  ToolName,
  ViewMode,
} from '../types';
import {
  DEFAULT_ENV_HOUR,
  DEFAULT_PROJECT_TITLE,
  WALL_H_DEFAULT,
  clampEnvHour,
  createEmptyScene,
} from '../serializer/serializer';
import { DEFAULT_COAST_SEA_LEVEL, clampCoastSeaLevel } from '../scene/coastDefaults';
import { DEFAULT_OCEAN_PRESET } from '../ocean/presets';
import { useWaterStore } from '../pascalWater/waterStore';
import type { OceanParamValue, OceanParamValues } from '../ocean/oceanParams';
import {
  DOOR_DEFAULTS,
  FLORA_DEFAULT_FILE,
  ITEM_DEFAULT_FILE,
  RAILING_DEFAULTS,
  ROOF_DEFAULTS,
  STAIR_DEFAULTS,
  TREE_DEFAULT_FILE,
  TRUSS_DEFAULTS,
  WINDOW_DEFAULTS,
} from '../serializer/defaults';

/** 建墙子模式：矩形 / 多边形 / 两点直墙 / 三点圆弧 */
export type WallBuildMode = 'rectangle' | 'polygon' | 'walls' | 'arc';

/** 地面绘制笔刷模式：铺路 / 挖河 / 擦除 */
export type GroundPaintMode = 'path' | 'river' | 'erase';

/** 屋顶工具参数（对应 roofDefaults） */
export interface RoofToolParams {
  type: RoofType;
  pitch: number;
  overhang: number;
  thick: number;
  endStyle: EndStyle;
  ridge: boolean;
  gableFill: boolean;
  materialId: RoofMaterialId;
}

/** 屋架工具参数（对应 trussDefaults） */
export interface TrussToolParams {
  type: RoofType;
  pitch: number;
  overhang: number;
  endStyle: EndStyle;
  rafterGap: number;
  beams: boolean;
}

/** 楼梯工具参数 */
export interface StairToolParams {
  style: StairStyle;
  width: number;
  steps: number;
  railing: boolean;
}

/** 栏杆工具参数 */
export interface RailingToolParams {
  height: number;
  style: RailingStyle;
  spacing: number;
}

/** 自然物工具当前模型文件名（由 Nature 面板导入 / 选择后写入） */
export interface NatureModels {
  tree: string;
  grass: string;
  flower: string;
}

/**
 * 工具面板 / 快捷键共享的可调参数（全部放 store，便于面板双向绑定与快照测试）。
 */
export interface ToolOptions {
  wallMode: WallBuildMode;
  snap: SnapMode;
  terrainMode: TerrainMode;
  terrainRadius: number;
  terrainStrength: number;
  groundMode: 'path' | 'river' | 'erase';
  /** 地面绘制笔刷半径（米） */
  groundBrushRadius: number;
  /** 涂刷当前笔刷 spec：预设 id / 'color:#rrggbb' / 'custom:<id>' */
  paintSpec: string;
  /** 涂刷取色模式：下一次点击取样而不是涂刷 */
  paintPickMode: boolean;
  roof: RoofToolParams;
  truss: TrussToolParams;
  stair: StairToolParams;
  railing: RailingToolParams;
  windowWidth: number;
  windowHeight: number;
  windowSill: number;
  doorWidth: number;
  doorHeight: number;
  natureModels: NatureModels;
  itemModel: string;
  itemRotation: number;
  /** 地面 / 地形贴图种类（Paint 面板选中项） */
  groundTexKind: GroundTexKind;
}

/** 测量工具最近一次结果（供 UI 显示；不写入存档） */
export interface MeasureResult {
  from: Point2D;
  to: Point2D;
  distance: number;
}

/** 地形工具默认笔刷（与原版 BRUSH_R / BRUSH_STRENGTH 一致） */
export const TERRAIN_DEFAULT_RADIUS = 3.2;
export const TERRAIN_DEFAULT_STRENGTH = 0.14;
export const GROUND_BRUSH_DEFAULT_RADIUS = 3.2;

export function defaultToolOptions(): ToolOptions {
  return {
    wallMode: 'rectangle',
    snap: 'grid',
    terrainMode: 'raise',
    terrainRadius: TERRAIN_DEFAULT_RADIUS,
    terrainStrength: TERRAIN_DEFAULT_STRENGTH,
    groundMode: 'path',
    groundBrushRadius: GROUND_BRUSH_DEFAULT_RADIUS,
    paintSpec: 'brick',
    paintPickMode: false,
    roof: { ...ROOF_DEFAULTS, ridge: true, gableFill: true },
    truss: {
      type: TRUSS_DEFAULTS.type,
      pitch: TRUSS_DEFAULTS.pitch,
      overhang: TRUSS_DEFAULTS.overhang,
      endStyle: TRUSS_DEFAULTS.endStyle,
      rafterGap: TRUSS_DEFAULTS.rafterGap,
      beams: true,
    },
    stair: { ...STAIR_DEFAULTS, railing: true },
    railing: { ...RAILING_DEFAULTS },
    windowWidth: WINDOW_DEFAULTS.width,
    windowHeight: WINDOW_DEFAULTS.height,
    windowSill: WINDOW_DEFAULTS.sill,
    doorWidth: DOOR_DEFAULTS.width,
    doorHeight: DOOR_DEFAULTS.height,
    natureModels: { ...FLORA_DEFAULT_FILE, tree: TREE_DEFAULT_FILE },
    itemModel: ITEM_DEFAULT_FILE,
    itemRotation: 0,
    groundTexKind: 'ground',
  };
}

/** setToolOptions 的补丁类型：顶层可选，嵌套参数对象支持局部字段（内部做一层合并） */
export type ToolOptionsPatch = Partial<
  Omit<ToolOptions, 'roof' | 'truss' | 'stair' | 'railing' | 'natureModels'>
> & {
  roof?: Partial<RoofToolParams>;
  truss?: Partial<TrussToolParams>;
  stair?: Partial<StairToolParams>;
  railing?: Partial<RailingToolParams>;
  natureModels?: Partial<NatureModels>;
};

/**
 * 编辑器界面 / 视图状态（不持有任何 Three.js 对象）。
 *
 * - wallHeight：当前项目的全局层高（原版 WALL_H），各类 builder 通过它计算墙顶 / 门窗 / 楼梯 / 屋顶标高；
 * - toolOptions：各工具的吸附 / 笔刷 / 默认尺寸等可调参数；
 * - hint / cursor：当前工具设置的提示条与画布光标（由 ToolManager 写入）；
 * - 撤销 / 重做的快照栈与 UI 状态在 src/history/historyStore.ts，不在这里重复维护；
 *   读档或新建项目后请成对调用 resetProjectState(scene) 与 resetHistory()（或重新 bindHistoryScene）。
 */
export interface EditorState {
  // ---- 数据 ----
  levels: Level[];
  /** 当前编辑楼层 id（原版 state.level；1 层地面跟地形，其余层为楼板面） */
  level: number;
  /** 全局层高 WALL_H（米），建墙前可调，开始建造后由业务层锁定 */
  wallHeight: number;
  // ---- 工具与模式 ----
  tool: ToolName;
  mode: EditorMode;
  toolOptions: ToolOptions;
  /** 当前工具设置的提示条文案 */
  hint: string;
  /** 当前工具设置的画布光标 */
  cursor: string;
  // ---- 选择 ----
  selection: Selection | null;
  /** 古建装修工具当前要添加的类型（Inspector 选择后切换工具） */
  decorType: DecorType;
  /** 当前在 Inspector 中展开参数的装修条 id（不是场景 Selection，不进存档） */
  selectedDecorId: string | null;
  // ---- 测量 ----
  measure: MeasureResult | null;
  // ---- 视图 ----
  viewMode: ViewMode;
  levelDisplayMode: LevelDisplayMode;
  // ---- 环境 ----
  envHour: number;
  // ---- 统一环境（关 = 默认编辑器；开 = 环境层 + 右侧环境属性面板） ----
  environmentEnabled: boolean;
  /** 海平面高度（世界 Y） */
  coastSeaLevel: number;
  /** 海洋电影预设名（见 src/ocean/presets.ts） */
  coastPreset: string;
  /** 环境参数覆盖值（含 oceanEnabled / snowEnabled / rainEnabled 三个开关；切预设时清空） */
  coastParams: OceanParamValues;
  /** 树叶风摆强度（0 静止，1 默认微风，2.5 大风；开启环境后叠加风速与雨雪加成） */
  treeWindStrength: number;

  // ---- 动作 ----
  setLevels: (levels: Level[]) => void;
  setLevel: (level: number) => void;
  setWallHeight: (wallHeight: number) => void;
  setTool: (tool: ToolName) => void;
  setMode: (mode: EditorMode) => void;
  setToolOptions: (patch: ToolOptionsPatch) => void;
  resetToolOptions: () => void;
  /** 循环切换吸附模式（Shift） */
  cycleSnap: () => SnapMode;
  setHint: (hint: string) => void;
  setCursor: (cursor: string) => void;
  setMeasure: (measure: MeasureResult | null) => void;
  setSelection: (selection: Selection | null) => void;
  clearSelection: () => void;
  setDecorType: (type: DecorType) => void;
  setSelectedDecor: (id: string | null) => void;
  setViewMode: (viewMode: ViewMode) => void;
  setLevelDisplayMode: (levelDisplayMode: LevelDisplayMode) => void;
  setEnvHour: (envHour: number) => void;
  setEnvironmentEnabled: (enabled: boolean) => void;
  setCoastSeaLevel: (seaLevel: number) => void;
  setCoastPreset: (preset: string) => void;
  setCoastParam: (id: string, value: OceanParamValue) => void;
  setTreeWindStrength: (strength: number) => void;
  resetProjectState: (scene?: SceneData) => void;
}

const SNAP_CYCLE: readonly SnapMode[] = ['grid', 'lines', 'angles', 'off'];

/** 树叶风强滑块范围与默认值 */
export const TREE_WIND_MIN = 0;
export const TREE_WIND_MAX = 2.5;
export const DEFAULT_TREE_WIND_STRENGTH = 1;

/** 切预设时保留的三个环境模式开关（其余数值参数回归预设默认值） */
const ENV_MODE_KEYS = ['oceanEnabled', 'snowEnabled', 'rainEnabled'] as const;

const emptyScene = createEmptyScene(DEFAULT_PROJECT_TITLE);

function validWallHeight(value: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : WALL_H_DEFAULT;
}

/** 数值型工具参数兜底：非有限数回退默认并夹到 [min, max] */
function clampOption(value: number, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

export const useEditorStore = create<EditorState>()((set, get) => ({
  levels: emptyScene.levels,
  level: 1,
  wallHeight: WALL_H_DEFAULT,
  tool: 'select',
  mode: 'edit',
  toolOptions: defaultToolOptions(),
  hint: '',
  cursor: 'default',
  selection: null,
  decorType: 'geshan',
  selectedDecorId: null,
  measure: null,
  viewMode: '3d',
  levelDisplayMode: 'ghost',
  envHour: DEFAULT_ENV_HOUR,
  environmentEnabled: false,
  coastSeaLevel: DEFAULT_COAST_SEA_LEVEL,
  coastPreset: DEFAULT_OCEAN_PRESET,
  coastParams: {},
  treeWindStrength: DEFAULT_TREE_WIND_STRENGTH,

  setLevels: (levels) => set({ levels: levels.map((level) => ({ ...level })) }),
  setLevel: (level) => set({ level: Number.isFinite(level) ? Math.max(1, Math.round(level)) : 1 }),
  setWallHeight: (wallHeight) => set({ wallHeight: validWallHeight(wallHeight) }),
  setTool: (tool) => set({ tool }),
  setMode: (mode) => set({ mode }),
  setToolOptions: (patch) => {
    const prev = get().toolOptions;
    const { roof, truss, stair, railing, natureModels, ...flat } = patch;
    const next: ToolOptions = { ...prev, ...flat };
    // 嵌套对象做一层合并，避免只传部分字段时丢字段
    if (roof) next.roof = { ...prev.roof, ...roof };
    if (truss) next.truss = { ...prev.truss, ...truss };
    if (stair) next.stair = { ...prev.stair, ...stair };
    if (railing) next.railing = { ...prev.railing, ...railing };
    if (natureModels) next.natureModels = { ...prev.natureModels, ...natureModels };
    // 切换笔刷即退出取色模式
    if (patch.paintSpec !== undefined) next.paintPickMode = patch.paintPickMode ?? false;
    // 数值参数防御：半径 / 强度 / 尺寸必须为有限正数
    next.terrainRadius = clampOption(next.terrainRadius, TERRAIN_DEFAULT_RADIUS, 0.2, 20);
    next.terrainStrength = clampOption(next.terrainStrength, TERRAIN_DEFAULT_STRENGTH, 0.01, 1);
    next.groundBrushRadius = clampOption(
      next.groundBrushRadius,
      GROUND_BRUSH_DEFAULT_RADIUS,
      0.8,
      14,
    );
    next.windowWidth = clampOption(next.windowWidth, WINDOW_DEFAULTS.width, 0.3, 6);
    next.windowHeight = clampOption(next.windowHeight, WINDOW_DEFAULTS.height, 0.3, 4);
    next.windowSill = clampOption(next.windowSill, WINDOW_DEFAULTS.sill, 0, 4);
    next.doorWidth = clampOption(next.doorWidth, DOOR_DEFAULTS.width, 0.4, 4);
    next.doorHeight = clampOption(next.doorHeight, DOOR_DEFAULTS.height, 0.5, 4);
    set({ toolOptions: next });
  },
  resetToolOptions: () => set({ toolOptions: defaultToolOptions() }),
  cycleSnap: () => {
    const cur = get().toolOptions.snap;
    const idx = SNAP_CYCLE.indexOf(cur);
    const next = SNAP_CYCLE[(idx + 1) % SNAP_CYCLE.length];
    set({ toolOptions: { ...get().toolOptions, snap: next } });
    return next;
  },
  setHint: (hint) => set({ hint }),
  setCursor: (cursor) => set({ cursor }),
  setMeasure: (measure) => set({ measure: measure ? { ...measure } : null }),
  setSelection: (selection) => {
    if (selection) useWaterStore.getState().selectWater(null);
    set({ selection: selection ? { ...selection } : null });
  },
  clearSelection: () => {
    useWaterStore.getState().selectWater(null);
    set({ selection: null });
  },
  setDecorType: (decorType) => set({ decorType }),
  setSelectedDecor: (selectedDecorId) => set({ selectedDecorId }),
  // 环境层与 2D / 分屏互斥：切到非 3D 视图自动关闭环境，恢复默认编辑器
  setViewMode: (viewMode) =>
    set((s) => ({ viewMode, environmentEnabled: viewMode === '3d' ? s.environmentEnabled : false })),
  setLevelDisplayMode: (levelDisplayMode) => set({ levelDisplayMode }),
  setEnvHour: (envHour) => set({ envHour: clampEnvHour(envHour) }),
  // 开启环境时自动回到 3D 单视图；三项模式开关由右侧环境属性面板控制
  setEnvironmentEnabled: (enabled) =>
    set((s) => ({
      environmentEnabled: enabled,
      viewMode: enabled && s.viewMode !== '3d' ? '3d' : s.viewMode,
    })),
  setCoastSeaLevel: (seaLevel) => set({ coastSeaLevel: clampCoastSeaLevel(seaLevel) }),
  setCoastPreset: (preset) =>
    set((state) => {
      const modes: OceanParamValues = {};
      for (const key of ENV_MODE_KEYS) {
        if (state.coastParams[key] !== undefined) modes[key] = state.coastParams[key];
      }
      return { coastPreset: preset, coastParams: modes };
    }),
  setCoastParam: (id, value) =>
    set((state) => {
      const next = { ...state.coastParams, [id]: value };
      // 雨与雪互斥，海洋可与雨 / 雪共存
      if (id === 'snowEnabled' && value === true) next.rainEnabled = false;
      if (id === 'rainEnabled' && value === true) next.snowEnabled = false;
      return { coastParams: next };
    }),
  setTreeWindStrength: (strength) =>
    set({
      treeWindStrength:
        typeof strength === 'number' && Number.isFinite(strength)
          ? Math.min(TREE_WIND_MAX, Math.max(TREE_WIND_MIN, strength))
          : DEFAULT_TREE_WIND_STRENGTH,
    }),
  resetProjectState: (scene) =>
    set((state) => ({
      levels: scene ? scene.levels.map((level) => ({ ...level })) : createEmptyScene().levels,
      level: scene ? Math.max(1, Math.round(scene.state.level) || 1) : 1,
      wallHeight: scene ? validWallHeight(scene.WALL_H) : WALL_H_DEFAULT,
      envHour: scene ? clampEnvHour(scene.envHour) : DEFAULT_ENV_HOUR,
      toolOptions: scene
        ? {
            ...state.toolOptions,
            snap: scene.state.snap,
            terrainMode: scene.state.terrainMode,
          }
        : state.toolOptions,
      selection: null,
      selectedDecorId: null,
      measure: null,
      coastParams: {},
    })),
}));
