/**
 * 古建实体数据（阶段 1 方案 C）
 * ---------------------------------------------------------------------------
 * 参数与放置位置都进 useSceneStore（进 SceneData → 进撤销历史 / 项目存档），
 * 场景里的古建是受控展示：改 b → 命令式构建器按字段重建，不反向写状态。
 *
 * 坐标约定（与编辑器 SceneManager 一致）：世界系 Y 向上、单位米。
 * 古建自身几何在 StageScene 内部已统一到 Y-up（geom.up: (x,y,z)_b → (x,z,y)_t），
 * 所以这里 location / rotationY 直接作为外层 group 的 position / rotation.y。
 */
import type { BData, BuildingInstance, ComboPreset } from './core/spec';
import type { DecorItem } from './decor';

export type { BData, BuildingInstance, ComboPreset };
export type { DecorItem } from './decor';

export interface BuildingRec {
  /** 场景实体 id（数字，与 Selection.id 同口径；随存档保留，撤销后不变以免 React 重挂） */
  id: number;
  /** 展示名（Inspector 标题 / 选中提示） */
  name: string;
  /** 参数快照：building-main 的 BData（全部 71 个字段，纯数据） */
  b: BData;
  /** building-main 预设 id（'single' 或 COMBO_PRESETS 的条目） */
  presetId: string;
  /**
   * 组合预设的子实例（各实例的参数 / 实测柱网 / 变换）。
   * 单体建筑或「单体形式」预设（亭子 / 垂花门 / 回廊等）为 null，StageScene 走单栋路径。
   */
  instances: BuildingInstance[] | null;
  /** 根 group 世界位置（编辑器世界坐标，米，Y 向上） */
  location: [number, number, number];
  /** 绕 Y 轴朝向（弧度）；0 = 古建默认朝向 */
  rotationY: number;
  /** 所属楼层（Level.id）：用于楼层可见性 / 幽灵态与拾取过滤 */
  level: number;
  /**
   * 按开间摆放的装修列表（ACA「装修属性」）。每条含类型 / 柱对 ID / ACA 参数，
   * 与 b 分开存放，避免破坏 BData 的 75 字段 golden 对账。
   */
  decorations: DecorItem[];
}

/** 新建古建的可选初始值（未给的字段取默认） */
export interface BuildingInput {
  name?: string;
  b?: BData;
  presetId?: string;
  instances?: BuildingInstance[] | null;
  location?: [number, number, number];
  rotationY?: number;
  level?: number;
  decorations?: DecorItem[];
}

/** 古建位置 / 名称 / 楼层等非参数字段的补丁 */
export interface BuildingMetaPatch {
  name?: string;
  location?: [number, number, number];
  rotationY?: number;
  level?: number;
}

/** 古建参数补丁：BData 的任意子集（Inspector 每次只改一个字段或一组三元组） */
export type BuildingParamsPatch = Partial<BData>;
