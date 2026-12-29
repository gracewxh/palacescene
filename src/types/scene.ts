import type { BuildingRec } from '../building/types';
import type { PascalPool, PascalPond, PascalRiver } from '../pascalWater/types';
import type {
  CityScene,
  Flora,
  Item,
  Level,
  PaintData,
  Pillar,
  Railing,
  Roof,
  SceneUiState,
  Slab,
  Stair,
  TerrainData,
  Tree,
  Truss,
  Wall,
} from './entities';

/** 项目文件格式标识（旧存档同名字段 format） */
export const PROJECT_FORMAT = 'pascal-editor-project' as const;
/** 当前支持的存档版本；更高版本的文件读档时会被明确拒绝 */
export const PROJECT_FORMAT_VERSION = 1;

/**
 * 一份完整项目存档（与旧版单文件编辑器的 serializeScene 输出逐字段对应）。
 *
 * 字段命名、层级全部沿用旧格式，保证旧 .json 可读：
 * - 顶层平铺：地形（TerrainData）、自定义贴图（PaintData）；
 * - 实体数组按旧格式各自平铺，顺序与原序列化输出一致；
 * - 所有可缺省字段（旧版本没有的新实体数组等）由读档层补默认值。
 */
export interface SceneData extends TerrainData, PaintData {
  format: typeof PROJECT_FORMAT;
  version: number;
  title: string;
  /** 全局层高（米），建墙前可调，开始建造后锁定 */
  WALL_H: number;
  /** 是否已经开始建造（决定层高是否锁定） */
  projectStarted: boolean;
  /** 环境时间（小时，0 ~ 24，保留 2 位小数） */
  envHour: number;
  levels: Level[];
  /** 旧存档随项目保存的界面恢复字段 */
  state: SceneUiState;
  walls: Wall[];
  slabs: Slab[];
  roofs: Roof[];
  trusses: Truss[];
  stairs: Stair[];
  railings: Railing[];
  pillars: Pillar[];
  trees: Tree[];
  items: Item[];
  city: CityScene | null;
  flora: Flora[];
  /** 古建实体（阶段 1：参数化生成的整栋古建，参数快照与放置位姿都入库） */
  buildings: BuildingRec[];
  /** Pascal 天然湖（地形洼地盆地 + 四档水质 + 岸线 / 睡莲锦鲤） */
  pascalPonds?: PascalPond[];
  /** Pascal 人工湖（自然湖式鹅卵石湖底 + 青草岸坡 + 三档水面预设） */
  pascalPools?: PascalPool[];
  /** Pascal 河流（分级水平水面 + 高度差跌坎 + 落水击石） */
  pascalRivers?: PascalRiver[];
}
