/**
 * 阶段 2（方案 B：按构件命令式重建）构件清单
 * ---------------------------------------------------------------------------
 * 把 `Stage.tsx` 的 R3F 组件树按「可独立重建的构件」切成 16 组，并按依赖顺序
 * 编号（被依赖的先落，供后续逐构件替换 / 验收）：
 *
 *   台明 → 踏跺 → 柱网 → 额枋族 → 雀替 → 霸王拳 → 梁架 → 上层梁架
 *        → 斗栱 → 平坐 → 檩 → 椽 → 望板 → 瓦 → 八角亭 → 拼接裁剪 / 场景效果
 *
 * 每条记录回答三个问题：
 *   · `legacy`   —— 对应 Stage.tsx 里哪些 R3F 组件（保留作对照，全部替换验收后删除）
 *   · `depKeys`  —— 构建函数读取的 SPEC_DEPS 键（字段不变则复用上次构建结果，
 *                   与 R3F 侧 useFieldMemo 同口径）
 *   · `imperative` —— 是否已切到 `scene/builders/*` 命令式构建
 *
 * 替换规则（阶段 2 通用约束）：先保留 R3F 分支 → 命令式分支构建同参数对象 →
 * 截图 diff 通过（阈值 0.5%）后把该构件加入 `STAGE2_IMPERATIVE_PIECES`；
 * R3F 分支在批 8 收尾后不再参与渲染，仅留作历史对照源（pieces.test.ts 校验清单）。
 */

export type StagePieceId =
  | 'taiming'
  | 'steps'
  | 'pillars'
  | 'efang'
  | 'queti'
  | 'bawangquan'
  | 'beams'
  | 'upperFrame'
  | 'dougong'
  | 'pingzuo'
  | 'purlin'
  | 'rafter'
  | 'wangban'
  | 'tile'
  | 'octagon'
  | 'splice'
  | 'effects';

/** 构件分组（仅用于清单展示 / 验收分批，不影响依赖顺序） */
export type StagePieceGroup = 'platform' | 'frame' | 'dougong' | 'rafters' | 'roof' | 'special';

export interface StagePieceDef {
  id: StagePieceId;
  /** 中文名（构件清单 / 诊断展示） */
  label: string;
  /** 依赖顺序编号（越小越先落） */
  order: number;
  /** 对应 Stage.tsx 原 R3F 组件名（对照用） */
  legacy: readonly string[];
  /** 构建函数依赖的 SPEC_DEPS 键；空数组 = 独立数据层（八角亭）或场景级后处理 */
  depKeys: readonly string[];
  group: StagePieceGroup;
  /** 是否已切换为命令式构建（由 STAGE2_IMPERATIVE_PIECES 派生） */
  imperative: boolean;
}

/**
 * 已切换为命令式构建的构件（每批替换 + 截图 diff 验收通过后追加）。
 * 未列入的构件仍走 Stage.tsx 里的 R3F 组件分支（两者在 StageScene 内按此开关二选一）。
 */
export const STAGE2_IMPERATIVE_PIECES: readonly StagePieceId[] = [
  'taiming',
  'steps',
  'pillars',
  'efang',
  'queti',
  'bawangquan',
  'beams',
  'upperFrame',
  'dougong',
  'pingzuo',
  'purlin',
  'rafter',
  'wangban',
  'tile',
  'octagon',
  'splice',
  'effects',
];

const PIECES: readonly Omit<StagePieceDef, 'imperative'>[] = [
  {
    id: 'taiming',
    label: '台明',
    order: 10,
    legacy: ['TaimingPlatform'],
    depKeys: ['getTaimingData', 'getFloorGrid'],
    group: 'platform',
  },
  {
    id: 'steps',
    label: '踏跺',
    order: 20,
    legacy: ['Steps', 'PrismMesh'],
    depKeys: ['getStepData', 'getFloorGrid'],
    group: 'platform',
  },
  {
    id: 'pillars',
    label: '柱网 / 柱础 / 垂花柱',
    order: 30,
    legacy: [
      'PillarGrid',
      'ColumnStone',
      'PillarBases',
      'ProceduralBases',
      'HangingPillars',
      'PillarBodies',
      'ProceduralBodies',
      'SolidAsset',
    ],
    depKeys: ['getPillarData', 'getFloorGrid'],
    group: 'frame',
  },
  {
    id: 'efang',
    label: '额枋族（额枋 / 小额枋 / 由额垫板 / 金枋）',
    order: 40,
    legacy: ['Fangs', 'Jinfangs', 'FangBeamMesh'],
    depKeys: ['getEfangData', 'getJinfangData', 'getFloorGrid'],
    group: 'frame',
  },
  {
    id: 'queti',
    label: '雀替',
    order: 50,
    legacy: ['Queti'],
    depKeys: ['getQuetiData', 'getFloorGrid'],
    group: 'frame',
  },
  {
    id: 'bawangquan',
    label: '霸王拳',
    order: 55,
    legacy: ['Bawangquans'],
    depKeys: ['getBawangquanData', 'getFloorGrid'],
    group: 'frame',
  },
  {
    id: 'beams',
    label: '梁架（首层梁 / 穿插枋 / 瓜柱）',
    order: 60,
    legacy: ['Beams', 'BeamMesh', 'Ties'],
    depKeys: ['getBeamData'],
    group: 'frame',
  },
  {
    id: 'upperFrame',
    label: '上层梁架（金梁 / 蜀柱 / 趴梁）',
    order: 65,
    legacy: ['UpperFrame', 'FrameBoxes'],
    depKeys: ['getUpperFrameData'],
    group: 'frame',
  },
  {
    id: 'dougong',
    label: '斗栱（角科 / 柱头科 / 平身科 + 枋）',
    order: 70,
    legacy: ['DougongLayer', 'DgKindLayer', 'Pingbanfangs', 'DgFangs', 'AssetInstanceBatch'],
    depKeys: ['getDougongLayout', 'getDgFangData'],
    group: 'dougong',
  },
  {
    id: 'pingzuo',
    label: '平坐（楼板 / 挂檐板 / 栏杆）',
    order: 75,
    legacy: ['Pingzuo', 'RailingRunView'],
    depKeys: ['getPingzuoData'],
    group: 'dougong',
  },
  {
    id: 'purlin',
    label: '檩条（含垫板 / 枋 / 伏脊木）',
    order: 80,
    legacy: ['PurlinSolid'],
    depKeys: ['getPurlinPos'],
    group: 'rafters',
  },
  {
    id: 'rafter',
    label: '椽架（檐椽 / 飞椽 / 翼角 / 仔角梁）',
    order: 90,
    legacy: ['RafterSkeleton', 'RafterSolidMesh', 'CornerEave', 'RoundRafterBatch', 'RafterBatch'],
    depKeys: ['getPurlinPos', 'getRafterData', 'getCornerRafterData'],
    group: 'rafters',
  },
  {
    id: 'wangban',
    label: '望板',
    order: 95,
    legacy: ['WangbanLayer'],
    depKeys: ['getWangbanData', 'getGridData', 'getPurlinPos', 'getRafterData', 'getRidgeData'],
    group: 'rafters',
  },
  {
    id: 'tile',
    label: '瓦作（瓦面 / 屋脊 / 切割件 / 宝顶）',
    order: 100,
    legacy: [
      'TileLayer',
      'TileBatch',
      'CutRidge',
      'LudingBoards',
      'AssetLoader',
      'CutTiles',
      'BentRidge',
    ],
    depKeys: ['getGridData', 'getPurlinPos', 'getRafterData', 'getRidgeData', 'tileAppearance'],
    group: 'roof',
  },
  {
    id: 'octagon',
    label: '八角攒尖亭（独立数据层）',
    order: 105,
    // 八角亭不读 SPEC_DEPS（自算柱网 / 举折 / 瓦网格 / 放射椽 / 宝顶），按整个 b 重建
    legacy: ['OctagonFrame', 'OctagonRafters', 'OctagonTiles'],
    depKeys: [],
    group: 'special',
  },
  {
    id: 'splice',
    label: '拼接裁剪（勾连搭 / 抱厦 ClipWrap / SpliceGroup / StaticBatcher）',
    order: 110,
    legacy: ['ClipGroup', 'SpliceGroup', 'StaticBatcher', 'StaticOnly', 'ClipWrap'],
    depKeys: [],
    group: 'special',
  },
  {
    id: 'effects',
    label: '场景效果（StaticShadow / ShadowFit / ClayMode → 材质策略）',
    order: 120,
    legacy: ['StaticShadow', 'ShadowFit', 'ClayMode'],
    depKeys: [],
    group: 'special',
  },
];

/** 完整构件清单（按依赖顺序） */
export const STAGE_PIECES: readonly StagePieceDef[] = [...PIECES]
  .sort((a, b) => a.order - b.order)
  .map((piece) => ({ ...piece, imperative: STAGE2_IMPERATIVE_PIECES.includes(piece.id) }));

/** 按 id 取构件定义 */
export function stagePiece(id: StagePieceId): StagePieceDef {
  const hit = STAGE_PIECES.find((piece) => piece.id === id);
  if (hit === undefined) throw new Error(`未知古建构件：${id}`);
  return hit;
}

/** 该构件是否已切换为命令式构建（StageScene 内二选一开关） */
export function stagePieceUsesImperative(id: StagePieceId): boolean {
  return STAGE2_IMPERATIVE_PIECES.includes(id);
}

/** 阶段 2 进度摘要（诊断 / 测试 / README 用） */
export function stage2Progress(): { done: StagePieceId[]; pending: StagePieceId[] } {
  return {
    done: STAGE_PIECES.filter((p) => p.imperative).map((p) => p.id),
    pending: STAGE_PIECES.filter((p) => !p.imperative).map((p) => p.id),
  };
}
