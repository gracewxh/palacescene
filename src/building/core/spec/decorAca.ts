/**
 * ACA 装修尺寸链（纯计算，不依赖 Three.js / React）
 * ---------------------------------------------------------------------------
 * 逐行对齐 `ACA-Builder-main` 的以下源码，单位与变量名保持一致：
 *
 *   · `const.py`                 装修常量（PD = 柱径，DK = 斗口）
 *   · `buildWall.py:167 __drawWall`        墙体下碱 / 上身 / 签尖 / 走马板
 *   · `buildWall.py:36  __tempWallproxy`   装修框高 = 柱高 − 大额枋 − 小额枋 − 垫板
 *   · `buildDoor.py:534 __buildKanKuang`   槛框 15 类构件定位
 *   · `buildDoor.py:97  __getGeshanData`   隔扇二~六抹部件序列与高度公式
 *   · `buildDoor.py:1220 __addMaindoor`    板门门扇 / 门钉方阵 / 铺首
 *   · `buildDoor.py:1458 __addGeshan`      隔扇复制摆放
 *   · `buildDoor.py:1550 __addBarwindow`   直棂窗棂条阵列
 *   · `buildDoor.py:1679 __addFlipwindow`  支摘窗四幅
 *   · `buildBalcony.py:316 __buildRailing` 栏杆分栏与从下到上累计
 *   · `buildBalcony.py:800 __buildBench`   坐凳面 / 牙子 / 楣子
 *
 * 关键口径（旧实现的两处错误已在此纠正）：
 *   · 门窗尺寸链模数 `pd = PILLAR_D_EAVE * dk = 6*DK`，**不是**实际柱径；
 *     只有净宽与栏杆长度用 `pillar_diameter`。
 *   · 栏杆权衡尺固定 `DEFAULT_DK = 0.08`，与建筑 DK 无关。
 *   · 栏杆长度 = 轴线间距 − 柱径（净跨），不是轴线间距。
 *
 * 本模块只算尺寸与部件表，几何由 `scene/builders/decor.ts` 依据此表构建。
 */
import type { DecorType } from '../../decor';
import type { BData } from './bdata';

/* ---------------------------------------------------------------------------
 * ACA const.py 装修常量（原样搬运）
 * ------------------------------------------------------------------------- */
export const ACA = {
  DEFAULT_DK: 0.08, // 栏杆 / 坐凳固定权衡尺(m)
  PILLAR_D_EAVE: 6, // 理论檐柱径(DK)，门窗尺寸链模数
  EFANG_LARGE_H: 6, // 大额枋高(DK)
  EFANG_SMALL_H: 4, // 小额枋高(DK)
  BOARD_YOUE_H: 2, // 由额垫板高(DK)
  BOARD_YOUE_Y: 1, // 由额垫板厚(DK)

  WALL_DEPTH: 1.5, // 槛墙厚(PD)
  WALL_BOTTOM_RATE: 1 / 3, // 墙体下碱高度比例
  WALL_BOTTOM_LIMIT: 1.5, // 墙体下碱限高(m)
  WALL_SHRINK: 0.015, // 退花碱厚(m)
  BEVEL_HIGH: 0.02,
  BEVEL_LOW: 0.01,
  BEVEL_EXLOW: 0.005,

  KAN_DOWN_HEIGHT: 0.8, // 下槛高(PD)
  KAN_DOWN_DEPTH: 0.3, // 下槛厚(PD)
  KAN_MID_HEIGHT: 0.5, // 中槛高(PD)
  KAN_MID_DEPTH: 0.3,
  KAN_UP_HEIGHT: 0.5, // 上槛高(PD)
  KAN_UP_DEPTH: 0.3,
  KAN_WIND_HEIGHT: 0.5, // 风槛高(PD)
  KAN_WIND_DEPTH: 0.3,

  BAOKUANG_WIDTH: 0.5, // 抱框宽(PD)
  BAOKUANG_DEPTH: 0.3, // 抱框厚(PD)
  BORDER_WIDTH: 0.2, // 边梃 / 抹头看面宽(PD)
  BORDER_DEPTH: 0.3, // 边梃 / 抹头厚(PD)
  ZIBIAN_WIDTH: 0.1, // 仔边宽(PD) = BORDER_WIDTH*0.5
  ZIBIAN_DEPTH: 0.1,
  TABAN_DEPTH: 1.5, // 榻板宽(PD)
  TABAN_HEIGHT: 3 / 8, // 榻板高(PD)
  TABAN_EX: 0.1, // 榻板金边(m)
  GESHAN_GAP: 0.02, // 隔扇缝(m)
  MENYIN_DEPTH: 0.56, // 门楹/窗楹厚(PD)
  MENYIN_HEIGHT: 0.3, // 门楹/窗楹高(PD)
  MENYIN_WIDTH: 1.12, // 门楹/窗楹宽(PD)
  MENZHOU_R: 0.1, // 门轴半径(PD) = BORDER_WIDTH/2
  KANKUANG_INSET: 0.02, // 余塞板/走马板嵌入(m)

  DOOR_YANFENG: 0.07, // 板门掩缝(PD)
  DOOR_MIDFENG: 0.01, // 板门中缝(m)
  MAINDOOR_DEPTH: 0.22, // 板门厚(PD)
  DOOR_ZHEN_HEIGHT: 0.4, // 门枕高(PD)
  DOOR_ZHEN_WIDTH: 0.8, // 门枕宽(PD)
  DOOR_ZHEN_LENTH: 1.2, // 门枕长(PD)
  DOOR_BIAN_WIDTH: 0.32, // 门边宽(PD)

  RAILING_DEPTH: 4, // 栏杆深(DK)
  RAILING_PILLAR_H: 16, // 望柱高(DK)
  RAILING_PILLAR_D: 1.8, // 望柱径(DK)
  RAILING_DIFU_Y: 2.5, // 地栿宽(DK)
  RAILING_DIFU_H: 1, // 地栿高(DK)
  RAILING_FANG_Y: 1.1, // 中/下枋宽(DK)
  RAILING_FANG_H: 0.9, // 中/下枋高(DK)
  RAILING_YAZI_Y: 0.25, // 牙子板厚(DK)
  RAILING_YAZI_H: 1.8, // 牙子板高(DK)
  RAILING_TAOHUAN_Y: 0.25, // 绦环板厚(DK)
  RAILING_TAOHUAN_H: 2.7, // 绦环板高(DK)
  HANDRAIL_Z: 1, // 扶手高(m)，固定
  HANDRAIL_Y: 1.1, // 扶手宽(DK)
  HANDRAIL_H: 0.9, // 扶手高(DK)
  RAILING_ZZ_Y: 0.9, // 折柱深(DK)
  RAILING_ZZ_W: 1.1, // 折柱宽(DK)

  BENCH_FACE_Y: 1.2, // 坐凳面深(PD)
  BENCH_FACE_H: 0.06, // 坐凳面厚(m)
  BENCH_FACE_Z: 0.5, // 坐凳面高(m)
  BENCH_BORDER: 0.04, // 坐凳边抹(m)
  BENCH_YAZI_H: 0.38, // 坐凳牙子板高(m)
  BENCH_MEIZI_H: 0.3, // 坐凳楣子板高(m)
} as const;

/** 通用盒体描述：name / 中心(x,y,z) / 尺寸(x,y,z)，均为 Blender 系（z 向上） */
export interface AcaBox {
  name: string;
  loc: [number, number, number];
  dim: [number, number, number];
  /** 材质角色，供 three 层映射贴图 */
  mat: AcaMat;
  /** 圆柱 / 三棱柱截面（门轴 / 门钉棂条） */
  shaft?: 'round' | 'tri';
  /** 六棱柱截面（榻板 / 槛墙 / 墙体）；half = 门楹半六棱 */
  hex?: 'full' | 'half';
  /** 墙体折角：0 两侧 / 1 左 / 2 右 / 3 不做 */
  bevelSide?: 0 | 1 | 2 | 3;
  /** GLB 附件（door-knocker / nail / pin / railing-pillar / vase），几何层用 prefab 实例化 */
  asset?: 'knocker' | 'nail' | 'pin' | 'railingPillar' | 'railingVase';
  /** 支摘窗上扇绕 X 开启角（rad） */
  rotateX?: number;
}

/** ACA 材质角色（对应 texture.py 的 M_* → aData.mat_*） */
export type AcaMat =
  | 'window' // M_WINDOW 朱漆 → mat_oilpaint
  | 'wallHead' // M_BOARD_WALLHEAD 走马板 → mat_oilpaint
  | 'wall' // M_WALL 抹灰 → mat_dust_wall
  | 'wallBottom' // M_WALL_BOTTOM / M_WINDOW_WALL 下碱/槛墙 → mat_rock
  | 'doorRing' // M_DOOR_RING 绦环板 → mat_paint_doorring
  | 'doorBottom' // M_DOOR_BOTTOM 裙板 → mat_paint_door
  | 'lattice' // M_WINDOW_INNER 棂心 → mat_geshanxin
  | 'latticeWan' // M_LINXIN_WAN 万字锦 → mat_geshanxin_wan
  | 'green' // M_ZHILINGCHUANG 直棂窗 → mat_green
  | 'gold' // M_GOLD 门钉/铺首 → mat_gold
  | 'rock' // M_ROCK 门枕 → mat_rock
  | 'wood' // M_WOOD 原木 → mat_wood
  | 'asset'; // 复杂资产（望柱/净瓶/门簪/门钉/铺首），用 GLB 自带材质

/** 门窗装修参数（与 DecorParams 一致，此处只取需要的字段） */
export interface AcaDecorParams {
  wall_span: number;
  wall_bevel: 0 | 1 | 2 | 3;
  doorFrame_width_per: number;
  topwin_height: number;
  door_num: number;
  door_ding_num: number;
  gap_num: number;
  gap: number;
}

export interface AcaFrame {
  /** 建筑斗口 */
  dk: number;
  /** 装修模数柱径 = 6*dk */
  pd: number;
  /** 实际柱径 */
  pillarD: number;
  /** 开间轴线间距（wallproxy 长 = frame_width） */
  frameWidth: number;
  /** 柱间净宽（栏杆 / 坐凳用） */
  clearWidth: number;
  /** 装修框总高 = 柱高 − 大额枋 − (小额枋+垫板) */
  frameHeight: number;
  /** 门口宽 */
  doorWidth: number;
  /** 门口高 */
  doorHeight: number;
  /** 装修底皮标高（下槛顶 / 窗台），相对台明面 */
  doorBottom: number;
  /** 中槛底皮 */
  midDownZ: number;
  /** 是否做横披窗 */
  bUseTopwin: boolean;
  /** 是否做走马板 */
  bUseTopBoard: boolean;
}

/**
 * `buildWall.__tempWallproxy` + `buildDoor.__buildKanKuang` 的尺寸链。
 * 窗台型（window/barwindow/flipwindow）的 doorBottom 由 __getGeshanData 反推。
 */
export function acaFrame(
  b: BData,
  axisLength: number,
  type: DecorType,
  p: AcaDecorParams,
): AcaFrame {
  const dk = b.DK;
  const pd = ACA.PILLAR_D_EAVE * dk;
  const pillarD = b.pillar_diameter;
  const frameWidth = axisLength;
  const clearWidth = Math.max(0, axisLength - pillarD);

  // __tempWallproxy: 装修高度取较低柱高（本程序单体只有 pillar_height）
  // 除去大额枋；小额枋制还要除去小额枋 + 由额垫板
  const frameHeight =
    b.pillar_height -
    ACA.EFANG_LARGE_H * dk -
    (b.use_smallfang ? (ACA.EFANG_SMALL_H + ACA.BOARD_YOUE_H) * dk : 0);

  // __buildKanKuang: 门口宽度（超过上限时不做余塞板，直接做到抱框）
  const doorWMax = frameWidth - ACA.BAOKUANG_WIDTH * pd * 2 - pillarD;
  let doorWidth =
    (frameWidth - pillarD - ACA.BAOKUANG_WIDTH * pd * 2) *
    Math.min(1, Math.max(0.1, p.doorFrame_width_per));
  if (doorWidth > doorWMax) doorWidth = doorWMax;
  doorWidth = Math.max(0, doorWidth);

  // __buildKanKuang: 门口高度 = 额枋下净高 − 下槛 − 上槛，再扣横披/走马板
  let doorHeight = frameHeight - ACA.KAN_DOWN_HEIGHT * pd - ACA.KAN_UP_HEIGHT * pd;
  const bUseTopwin = p.topwin_height > 0;
  if (bUseTopwin) {
    doorHeight -= p.topwin_height + ACA.KAN_MID_HEIGHT * pd;
  }
  const bUseTopBoard = p.wall_span > 0;
  if (bUseTopBoard) doorHeight -= p.wall_span;
  doorHeight = Math.max(0.1, doorHeight);

  const midDownZ = doorHeight + ACA.KAN_DOWN_HEIGHT * pd;
  let doorBottom = ACA.KAN_DOWN_HEIGHT * pd;

  // 窗台型：由隔扇的窗台计算反推 doorBottom
  if (type === 'window' || type === 'barwindow' || type === 'flipwindow') {
    const gapNum = type === 'window' ? p.gap_num : 6;
    const layout = acaGeshanData(pd, doorWidth, doorHeight, gapNum, true, 'L');
    doorBottom =
      layout.windowsillZ + doorHeight / 2 + ACA.KAN_DOWN_HEIGHT * pd - ACA.GESHAN_GAP / 2;
    if (type === 'flipwindow') doorBottom -= ACA.KAN_WIND_HEIGHT * pd;
  }

  return {
    dk,
    pd,
    pillarD,
    frameWidth,
    clearWidth,
    frameHeight,
    doorWidth,
    doorHeight,
    doorBottom,
    midDownZ,
    bUseTopwin,
    bUseTopBoard,
  };
}

/* ---------------------------------------------------------------------------
 * 隔扇 `__getGeshanData`：二~六抹部件序列
 * ------------------------------------------------------------------------- */
export type GeshanPartName = '抹头' | '绦环' | '扇心' | '裙板' | '边梃' | '门轴';

export interface GeshanPart extends AcaBox {
  part: GeshanPartName;
}

export interface GeshanLayout {
  parts: GeshanPart[];
  /** 隔扇底皮剩余高度（窗台计算用） */
  windowsillZ: number;
}

/**
 * 逐行对齐 `buildDoor.py:97 __getGeshanData`。
 * @param pd 装修模数柱径 6*dk
 * @param geshanWidth 单扇隔扇宽
 * @param geshanHeight 单扇隔扇高
 * @param gapNum 抹头数 2~6
 * @param useKanwall 是否槛窗（窗台以上，不做裙板）
 * @param dir 开启方向
 */
export function acaGeshanData(
  pd: number,
  geshanWidth: number,
  geshanHeight: number,
  gapNum: number,
  useKanwall: boolean,
  dir: 'L' | 'R' = 'L',
): GeshanLayout {
  const borderWidth = ACA.BORDER_WIDTH * pd; // 边梃 / 抹头看面宽
  const borderDepth = ACA.BORDER_DEPTH * pd; // 边梃 / 抹头厚
  let gap = Math.min(6, Math.max(2, Math.round(gapNum)));

  const names: GeshanPartName[] = [];
  // 二抹：抹头 / 扇心 / 抹头
  if (gap >= 2) {
    names.push('抹头', '扇心', '抹头');
    if (gap === 2 && useKanwall) gap = 3; // 槛窗不做二抹，按三抹排布
  }
  // 三抹：槛窗不加裙板
  if (gap >= 3 && !useKanwall) names.push('裙板', '抹头');
  // 四抹：扇心与裙板之间加绦环
  if (gap >= 4) names.splice(3, 0, '绦环', '抹头');
  // 五抹：底部加绦环
  if (gap >= 5 && !useKanwall) names.push('绦环', '抹头');
  // 六抹：顶部加绦环
  if (gap >= 6) names.splice(0, 0, '抹头', '绦环');

  const innerWidth = geshanWidth - borderWidth * 2;
  let heartHeight = 0;
  let qunbanHeight = 0;
  if (gap === 2) heartHeight = geshanHeight - borderWidth * 2;
  else if (gap === 6) heartHeight = geshanHeight * 0.6 - borderWidth * 4;
  else heartHeight = geshanHeight * 0.6 - borderWidth; // 3/4/5
  if (gap === 3) qunbanHeight = geshanHeight * 0.4 - borderWidth * 2;
  else if (gap === 4) qunbanHeight = geshanHeight * 0.4 - borderWidth * 5;
  else if (gap === 5 || gap === 6) qunbanHeight = geshanHeight * 0.4 - borderWidth * 8;

  const parts: GeshanPart[] = [];
  let locZ = geshanHeight / 2;
  for (const name of names) {
    let height = 0;
    let depth = 0;
    let mat: AcaMat = 'window';
    switch (name) {
      case '抹头':
        height = borderWidth;
        depth = borderWidth;
        mat = 'window';
        break;
      case '绦环':
        height = borderWidth * 2;
        depth = borderDepth / 3;
        mat = 'doorRing';
        break;
      case '扇心':
        height = heartHeight;
        depth = borderDepth;
        mat = 'lattice';
        break;
      case '裙板':
        height = qunbanHeight;
        depth = borderDepth / 3;
        mat = 'doorBottom';
        break;
      default:
        continue;
    }
    height = Math.max(0.01, height);
    parts.push({
      part: name,
      name: `隔扇.${name}`,
      loc: [0, 0, locZ - height / 2],
      dim: [innerWidth, depth, height],
      mat,
    });
    locZ -= height;
  }

  // 边梃：槛窗只做到窗台，其余到整扇底
  const biantingHeight = useKanwall ? geshanHeight / 2 - locZ : geshanHeight;
  const sideLoc: [number, number, number] = [
    -geshanWidth / 2 + borderWidth / 2,
    0,
    (geshanHeight - biantingHeight) / 2,
  ];
  parts.push({
    part: '边梃',
    name: '隔扇.边梃.左',
    loc: sideLoc,
    dim: [borderWidth, borderDepth, biantingHeight],
    mat: 'window',
  });
  parts.push({
    part: '边梃',
    name: '隔扇.边梃.右',
    loc: [-sideLoc[0], sideLoc[1], sideLoc[2]],
    dim: [borderWidth, borderDepth, biantingHeight],
    mat: 'window',
  });

  // 门轴：上穿中槛、下抵下槛/风槛
  const menzhouExUp = ACA.KAN_MID_HEIGHT * pd;
  const menzhouExDown =
    (useKanwall
      ? ACA.KAN_WIND_HEIGHT - ACA.MENYIN_HEIGHT
      : ACA.KAN_DOWN_HEIGHT - ACA.MENYIN_HEIGHT) *
      pd +
    0.02;
  const menzhouHeight = biantingHeight + menzhouExUp + menzhouExDown;
  const menzhouX =
    dir === 'L' ? -geshanWidth / 2 + ACA.MENZHOU_R * pd : geshanWidth / 2 - ACA.MENZHOU_R * pd;
  const menzhouY = (ACA.BORDER_DEPTH * pd) / 2 + ACA.MENZHOU_R * pd;
  const menzhouZ = useKanwall
    ? geshanHeight / 2 - biantingHeight / 2 + menzhouExUp / 2 - menzhouExDown / 2
    : menzhouExUp / 2 - menzhouExDown / 2;
  parts.push({
    part: '门轴',
    name: '隔扇.门轴',
    loc: [menzhouX, menzhouY, menzhouZ],
    dim: [ACA.MENZHOU_R * pd, ACA.MENZHOU_R * pd, menzhouHeight],
    mat: 'window',
    shaft: 'round',
  });

  return { parts, windowsillZ: locZ };
}

/* ---------------------------------------------------------------------------
 * 槛墙 `buildDoor.py:401 __buildKanqiang`
 * 风槛 + 榻板 + 槛墙（石材），返回部件表；仅窗类使用
 * ------------------------------------------------------------------------- */
export function acaKanqiang(
  pd: number,
  frameWidth: number,
  doorBottom: number,
  type: DecorType,
): AcaBox[] {
  const out: AcaBox[] = [];
  // flipwindow 不做风槛
  const windH = type === 'flipwindow' ? 0 : ACA.KAN_WIND_HEIGHT * pd;
  if (windH > 0) {
    out.push({
      name: '风槛',
      loc: [0, 0, doorBottom - windH / 2],
      dim: [frameWidth, ACA.KAN_WIND_DEPTH * pd, windH],
      mat: 'wallBottom',
    });
  }
  const tabanH = ACA.TABAN_HEIGHT * pd;
  out.push({
    name: '榻板',
    loc: [0, 0, doorBottom - windH - tabanH / 2],
    dim: [frameWidth, ACA.TABAN_DEPTH * pd, tabanH],
    mat: 'wallBottom',
    hex: 'full',
  });
  const wallH = doorBottom - windH - tabanH;
  if (wallH > 0.01) {
    out.push({
      name: '槛墙',
      loc: [0, 0, wallH / 2],
      dim: [
        Math.max(0.05, frameWidth - ACA.TABAN_EX),
        Math.max(0.05, ACA.TABAN_DEPTH * pd - ACA.TABAN_EX),
        wallH,
      ],
      mat: 'wallBottom',
      hex: 'full',
    });
  }
  return out;
}

/* ---------------------------------------------------------------------------
 * 槛框 `buildDoor.py:534 __buildKanKuang`
 * 15 类构件（去掉由隔扇/板门子函数负责的门扇本体）
 * ------------------------------------------------------------------------- */
export interface KanKuangArgs {
  frame: AcaFrame;
  b: BData;
  type: DecorType;
  p: AcaDecorParams;
}

export function acaKankuang({ frame, b, type, p }: KanKuangArgs): AcaBox[] {
  const { dk, pd, pillarD, frameWidth, frameHeight, doorWidth, doorHeight, doorBottom, midDownZ } =
    frame;
  const out: AcaBox[] = [];
  const isDoor = type === 'maindoor';
  const isGeshan = type === 'geshan' || type === 'window';
  const frameDepth = ACA.BAOKUANG_DEPTH * pd;
  const kuangW = ACA.BAOKUANG_WIDTH * pd;
  const boardY = ACA.BOARD_YOUE_Y * dk;

  // 0、槛墙（仅窗类）
  if (type === 'window' || type === 'barwindow' || type === 'flipwindow') {
    out.push(...acaKanqiang(pd, frameWidth, doorBottom, type));
  }

  // 1、下槛（仅板门 / 隔扇门）
  if (isDoor || type === 'geshan') {
    out.push({
      name: '下槛',
      loc: [0, 0, (ACA.KAN_DOWN_HEIGHT * pd) / 2],
      dim: [frameWidth, ACA.KAN_DOWN_DEPTH * pd, ACA.KAN_DOWN_HEIGHT * pd],
      mat: 'window',
    });
  }

  // 2、中槛
  out.push({
    name: '中槛',
    loc: [0, 0, midDownZ + (ACA.KAN_MID_HEIGHT * pd) / 2],
    dim: [frameWidth, ACA.KAN_MID_DEPTH * pd, ACA.KAN_MID_HEIGHT * pd],
    mat: 'window',
  });

  const topBoardH = p.wall_span;
  const topUpZ = frame.bUseTopBoard ? frameHeight - topBoardH : frameHeight;

  // 3、上槛（做横披窗时）
  if (frame.bUseTopwin && topUpZ - midDownZ > ACA.KAN_UP_HEIGHT * pd) {
    out.push({
      name: '上槛',
      loc: [0, 0, topUpZ - (ACA.KAN_UP_HEIGHT * pd) / 2],
      dim: [frameWidth, ACA.KAN_UP_DEPTH * pd, ACA.KAN_UP_HEIGHT * pd],
      mat: 'window',
    });
  }

  // 4、门框（始终存在，100% 满做时取代下抱框）
  const kuangDoorH = midDownZ - doorBottom;
  const kuangDoorDim: [number, number, number] = [kuangW, frameDepth - 0.01, kuangDoorH];
  const kuangDoorX = doorWidth / 2 + kuangW / 2;
  const kuangDoorZ = kuangDoorH / 2 + doorBottom;
  for (const s of [-1, 1]) {
    out.push({
      name: `门框.${s}`,
      loc: [s * kuangDoorX, 0, kuangDoorZ],
      dim: kuangDoorDim,
      mat: 'window',
    });
  }

  const fullWidth = p.doorFrame_width_per >= 1;

  // 5、下抱框（门口非满铺）
  const baoKuangX = frameWidth / 2 - pillarD / 2 - kuangW / 2;
  if (!fullWidth) {
    for (const s of [-1, 1]) {
      out.push({
        name: `下抱框.${s}`,
        loc: [s * baoKuangX, 0, kuangDoorZ],
        dim: [kuangW, frameDepth, kuangDoorH],
        mat: 'window',
      });
    }
  }

  // 6、上抱框（做横披窗时）
  const kuangUpH = topUpZ - midDownZ - ACA.KAN_UP_HEIGHT * pd - ACA.KAN_MID_HEIGHT * pd;
  if (frame.bUseTopwin && kuangUpH > 0.01) {
    for (const s of [-1, 1]) {
      out.push({
        name: `上抱框.${s}`,
        loc: [s * baoKuangX, 0, midDownZ + kuangUpH / 2 + ACA.KAN_MID_HEIGHT * pd],
        dim: [kuangW, frameDepth, kuangUpH],
        mat: 'window',
      });
    }
  }

  // 7、余塞板 + 8、腰枋（门口不够宽时，两侧填板）
  const threshold = frameWidth - kuangW * 4 - pillarD;
  if (doorWidth < threshold) {
    const yusaiW =
      frameWidth / 2 - doorWidth / 2 - pillarD / 2 - kuangW * 2 + ACA.KANKUANG_INSET * 2;
    const midFangW = frameWidth / 2 - doorWidth / 2 - pillarD / 2 - kuangW * 2;
    for (const s of [-1, 1]) {
      if (yusaiW > 0.01) {
        out.push({
          name: `余塞板.${s}`,
          loc: [s * (doorWidth / 2 + kuangW + yusaiW / 2 - ACA.KANKUANG_INSET), 0, kuangDoorZ],
          dim: [yusaiW, boardY, kuangDoorH + ACA.KANKUANG_INSET * 2],
          mat: 'window',
        });
      }
      if (midFangW > 0.01) {
        out.push({
          name: `腰枋.${s}`,
          loc: [s * (doorWidth / 2 + kuangW + midFangW / 2), 0, kuangDoorZ],
          dim: [midFangW, ACA.KAN_MID_DEPTH * pd, ACA.KAN_MID_HEIGHT * pd],
          mat: 'window',
        });
      }
    }
  }

  // 9、迎风板（板门 + 横披窗）
  if (frame.bUseTopwin && isDoor) {
    const windBoardH =
      topUpZ - midDownZ - ACA.KAN_UP_HEIGHT * pd - ACA.KAN_MID_HEIGHT * pd + ACA.KANKUANG_INSET * 2;
    const windBoardW = frameWidth - pillarD - kuangW * 2 + ACA.KANKUANG_INSET * 2;
    if (windBoardH > 0.01) {
      out.push({
        name: '迎风板',
        loc: [0, 0, topUpZ - ACA.KAN_UP_HEIGHT * pd - windBoardH / 2 + ACA.KANKUANG_INSET],
        dim: [windBoardW, boardY, windBoardH],
        mat: 'window',
      });
    }
  }

  // 10、横披窗（做横披时，窗类与隔扇族）
  if (frame.bUseTopwin && (isGeshan || type === 'barwindow' || type === 'flipwindow')) {
    const isLatticeType = isGeshan || type === 'flipwindow';
    let topNum: number;
    if (isGeshan) {
      topNum = Math.max(3, p.door_num - 1);
    } else {
      topNum = 3;
    }
    const topWidth = (frameWidth - pillarD - (topNum + 1) * kuangW) / topNum;
    if (kuangUpH > 0.01 && topWidth > 0.01) {
      // 横披间框
      for (let n = 1; n < topNum; n++) {
        out.push({
          name: `横披间框.${n}`,
          loc: [
            baoKuangX - kuangW * n - topWidth * n,
            0,
            midDownZ + kuangUpH / 2 + ACA.KAN_MID_HEIGHT * pd,
          ],
          dim: [kuangW, frameDepth, kuangUpH],
          mat: 'window',
        });
      }
      // 横披棂心 / 直棂窗余塞板
      for (let n = 0; n < topNum; n++) {
        const x = baoKuangX - (kuangW + topWidth) * (n + 0.5);
        out.push({
          name: `横披扇.${n}`,
          loc: [x, 0, midDownZ + kuangUpH / 2 + ACA.KAN_MID_HEIGHT * pd],
          dim: [topWidth, ACA.ZIBIAN_DEPTH * pd, kuangUpH],
          mat: isLatticeType ? 'lattice' : 'window',
        });
      }
    }
  }

  // 11、走马板
  if (frame.bUseTopBoard && topBoardH > 0.01) {
    out.push({
      name: '走马板',
      loc: [0, 0, frameHeight - topBoardH / 2],
      dim: [frameWidth, boardY, topBoardH],
      mat: 'wallHead',
    });
  }

  // 12、门枕（板门非四扇）
  if (isDoor && p.door_num !== 4) {
    const zhenX = doorWidth / 2 + (ACA.MAINDOOR_DEPTH * pd) / 2 + ACA.DOOR_YANFENG * pd;
    for (const s of [-1, 1]) {
      out.push({
        name: `门枕.${s}`,
        loc: [s * zhenX, 0, (ACA.DOOR_ZHEN_HEIGHT * pd) / 2],
        dim: [ACA.DOOR_ZHEN_WIDTH * pd, ACA.DOOR_ZHEN_LENTH * pd, ACA.DOOR_ZHEN_HEIGHT * pd],
        mat: 'rock',
      });
    }
  }

  // 13、门楹（板门）/ 连二楹（隔扇族）
  const yinZ = doorHeight + ACA.KAN_DOWN_HEIGHT * pd + (ACA.KAN_MID_HEIGHT * pd) / 2;
  if (isDoor) {
    out.push({
      name: '连楹',
      loc: [0, (ACA.KAN_DOWN_DEPTH * pd) / 2, yinZ],
      dim: [frameWidth, ACA.MENYIN_DEPTH * pd, ACA.MENYIN_HEIGHT * pd],
      mat: 'window',
      hex: 'half',
    });
  } else if (isGeshan) {
    const yinPos = p.door_num === 6 ? [-3, -1, 1, 3] : [-1, 1];
    const yinY = (ACA.KAN_DOWN_DEPTH * pd) / 2;
    const upperZ = midDownZ + ACA.KAN_MID_HEIGHT * pd - (ACA.MENYIN_HEIGHT * pd) / 2;
    const lowerZ =
      type === 'geshan'
        ? doorBottom - ACA.KAN_DOWN_HEIGHT * pd + (ACA.MENYIN_HEIGHT * pd) / 2
        : doorBottom - ACA.KAN_WIND_HEIGHT * pd + (ACA.MENYIN_HEIGHT * pd) / 2;
    for (const pos of yinPos) {
      const x = (pos * doorWidth) / p.door_num;
      out.push({
        name: `上楹.${pos}`,
        loc: [x, yinY, upperZ],
        dim: [ACA.MENYIN_WIDTH * pd, ACA.MENYIN_DEPTH * pd, ACA.MENYIN_HEIGHT * pd],
        mat: 'window',
        hex: 'half',
      });
      out.push({
        name: `下楹.${pos}`,
        loc: [x, yinY, lowerZ],
        dim: [ACA.MENYIN_WIDTH * pd, ACA.MENYIN_DEPTH * pd, ACA.MENYIN_HEIGHT * pd],
        mat: 'window',
        hex: 'half',
      });
    }
  }

  // 14、门簪（板门非四扇，4 枚用 door-pin GLB）
  if (isDoor && p.door_num !== 4) {
    const span = (doorWidth + kuangW * 2) / 4;
    const zanY = -(ACA.KAN_UP_DEPTH * pd) / 2;
    for (let i = 0; i < 4; i++) {
      out.push({
        name: `门簪.${i}`,
        loc: [span * 1.5 - span * i, zanY, yinZ],
        dim: [0.2, 0.18, ACA.KAN_MID_HEIGHT * pd - ACA.BEVEL_HIGH * 2],
        mat: 'asset',
        asset: 'pin',
      });
    }
  }

  // 15、间框（支摘窗）
  if (type === 'flipwindow') {
    out.push({
      name: '间框',
      loc: [0, 0, kuangDoorZ],
      dim: kuangDoorDim,
      mat: 'window',
    });
  }

  void b;
  return out;
}

/* ---------------------------------------------------------------------------
 * 板门门扇 `buildDoor.py:1220 __addMaindoor`
 * 生成一扇，配合 mirror 复制成 2/4 扇；门钉 N×N 方阵
 * ------------------------------------------------------------------------- */
export function acaMainDoorLeaf(frame: AcaFrame, p: AcaDecorParams): AcaBox[] {
  const { pd, doorWidth: holeWidth, doorHeight: holeHeight } = frame;
  const out: AcaBox[] = [];
  const leafW =
    holeWidth / p.door_num + ACA.MAINDOOR_DEPTH * pd + ACA.DOOR_YANFENG * pd - ACA.DOOR_MIDFENG;
  const leafH = holeHeight + ACA.DOOR_YANFENG * pd * 2;
  const doorX = leafW / 2 + ACA.DOOR_MIDFENG;
  const doorY = (ACA.KAN_DOWN_DEPTH * pd) / 2 + (ACA.MAINDOOR_DEPTH * pd) / 2;
  const doorZ = leafH / 2 + ACA.KAN_DOWN_HEIGHT * pd - ACA.DOOR_YANFENG * pd;

  // 1、门板
  out.push({
    name: '门扇',
    loc: [doorX, doorY, doorZ],
    dim: [leafW, ACA.MAINDOOR_DEPTH * pd, leafH],
    mat: 'window',
  });
  // 2、门轴（圆柱）
  out.push({
    name: '门轴',
    loc: [
      holeWidth / p.door_num + (ACA.MAINDOOR_DEPTH * pd) / 2 + ACA.DOOR_YANFENG * pd,
      doorY,
      doorZ,
    ],
    dim: [
      (ACA.MAINDOOR_DEPTH * pd) / 2 - ACA.BEVEL_LOW,
      0,
      holeHeight + ACA.KAN_MID_HEIGHT * pd * 2 - ACA.BEVEL_HIGH * 2,
    ],
    mat: 'window',
    shaft: 'round',
  });
  // 3、门边
  const headUp = ACA.KAN_MID_HEIGHT * pd - ACA.MENYIN_HEIGHT * pd;
  const headDown = (ACA.KAN_DOWN_HEIGHT * pd) / 2;
  out.push({
    name: '门边',
    loc: [
      (ACA.DOOR_BIAN_WIDTH * pd) / 2 + ACA.DOOR_YANFENG * pd,
      doorY,
      holeHeight / 2 + ACA.KAN_DOWN_HEIGHT * pd + headUp / 2 - headDown / 2,
    ],
    dim: [
      ACA.DOOR_BIAN_WIDTH * pd,
      ACA.MAINDOOR_DEPTH * pd - ACA.BEVEL_EXLOW * 2,
      holeHeight + headUp + headDown,
    ],
    mat: 'window',
  });

  // 4、门钉：door_ding_num × door_ding_num 方阵
  const dingNum = Math.min(9, Math.max(0, p.door_ding_num));
  if (p.door_num !== 4 && dingNum > 0) {
    const dingTotalW = holeWidth / p.door_num - ACA.DOOR_MIDFENG;
    const dingW = dingTotalW / 18; // 最多 9 路，中到中 2 倍径
    const dingX0 = holeWidth / p.door_num - dingTotalW / dingNum / 2;
    const dingYFront = doorY - (ACA.MAINDOOR_DEPTH * pd) / 2;
    const dingZ0 = ACA.KAN_DOWN_HEIGHT * pd + holeHeight / dingNum / 2;
    for (let r = 0; r < dingNum; r++) {
      for (let c = 0; c < dingNum; c++) {
        out.push({
          name: `门钉.${r}.${c}`,
          loc: [
            dingX0 - (c * dingTotalW) / dingNum,
            dingYFront,
            dingZ0 + (r * holeHeight) / dingNum,
          ],
          dim: [dingW, dingW, dingW],
          mat: 'gold',
          asset: 'nail',
        });
      }
    }
  }

  // 5、铺首
  if (p.door_num !== 4) {
    const span =
      dingNum > 0 ? holeHeight / dingNum - (holeWidth / p.door_num - ACA.DOOR_MIDFENG) / 18 : 0;
    const pushouH = dingNum > 0 ? Math.min(0.3, span) : 0.3;
    const pushouZ =
      dingNum === 0
        ? doorZ
        : ACA.KAN_DOWN_HEIGHT * pd + Math.round(dingNum / 2) * (holeHeight / dingNum);
    out.push({
      name: '铺首',
      loc: [
        pushouH / 2 + ACA.DOOR_MIDFENG + leafW * 0.1,
        doorY - (ACA.MAINDOOR_DEPTH * pd) / 2,
        pushouZ,
      ],
      dim: [0.2, 0.08, pushouH],
      mat: 'gold',
      asset: 'knocker',
    });
  }
  return out;
}

/* ---------------------------------------------------------------------------
 * 墙体 `buildWall.py:167 __drawWall`：下碱 + 上身 + 签尖 + 走马板
 * 注意墙厚用实际柱径（WALL_DEPTH * pillar_diameter），门窗才用 6*dk
 * ------------------------------------------------------------------------- */
export function acaWall(b: BData, frame: AcaFrame, p: AcaDecorParams): AcaBox[] {
  const out: AcaBox[] = [];
  const wallDepth = ACA.WALL_DEPTH * b.pillar_diameter;
  const shrink = ACA.WALL_SHRINK;
  const bevelSide = p.wall_bevel;

  let wallHeight = frame.frameHeight;
  if (p.wall_span > 0) wallHeight -= p.wall_span;
  wallHeight = Math.max(0.2, wallHeight);

  const bottomH = Math.min(wallHeight * ACA.WALL_BOTTOM_RATE, ACA.WALL_BOTTOM_LIMIT);
  out.push({
    name: '下碱',
    loc: [0, 0, bottomH / 2],
    dim: [frame.frameWidth, wallDepth + shrink * 2, bottomH],
    mat: 'wallBottom',
    hex: 'full',
    bevelSide,
  });

  const extrudeH = wallHeight / 10;
  let bodyWidth = frame.frameWidth;
  let bodyX = 0;
  if (bevelSide === 0) bodyWidth -= shrink * 2 * 1.414;
  else if (bevelSide === 1 || bevelSide === 2) bodyWidth -= shrink;
  if (bevelSide === 1) bodyX += shrink / 2;
  else if (bevelSide === 2) bodyX -= shrink / 2;
  const bodyH = Math.max(0.05, wallHeight - extrudeH);
  out.push({
    name: '墙体上身',
    loc: [bodyX, 0, wallHeight / 2 - extrudeH / 2],
    dim: [Math.max(0.05, bodyWidth), wallDepth, bodyH],
    mat: 'wall',
    hex: 'full',
    bevelSide,
  });
  // 签尖：顶部挤出 extrudeH，Y 向收半厚（用梯形六棱近似，几何层处理）
  out.push({
    name: '墙体签尖',
    loc: [bodyX, 0, wallHeight - extrudeH / 2],
    dim: [Math.max(0.05, bodyWidth), wallDepth / 2, extrudeH],
    mat: 'wall',
    hex: 'full',
    bevelSide,
  });

  if (p.wall_span > 0.01) {
    // ACA: 走马板以墙体上身对象为父，local z = wallHeight/2 + extrudeH/2 + span/2，
    // 上身原点 z = wallHeight/2 - extrudeH/2，两者相加 = wallHeight + span/2，
    // 即走马板下皮贴墙顶、上皮到框顶 frameHeight。
    out.push({
      name: '走马板',
      loc: [0, 0, wallHeight + p.wall_span / 2],
      dim: [frame.frameWidth, ACA.BOARD_YOUE_Y * frame.dk, p.wall_span],
      mat: 'wallHead',
    });
  }
  return out;
}

/* ---------------------------------------------------------------------------
 * 栏杆 `buildBalcony.py:316 __buildRailing`
 * 权衡尺固定 DEFAULT_DK=0.08；长度=净跨；按望柱高分栏，从下到上累计
 * ------------------------------------------------------------------------- */
export function acaRailing(frame: AcaFrame, p: AcaDecorParams): AcaBox[] {
  const out: AcaBox[] = [];
  const dk = ACA.DEFAULT_DK;
  const length = frame.clearWidth; // ACA: railingLen = 柱间距 − 柱径
  if (length <= 0) return out;

  // 开口比例上限：单侧至少 4 倍望柱径
  let gap = Math.min(0.9, Math.max(0, p.gap));
  const railingMin = ACA.RAILING_PILLAR_D * dk * 4;
  const gapMaxRate = Math.max(0, (length - railingMin * 2) / length);
  if (gap > gapMaxRate) gap = gapMaxRate;
  const useGap = gap > 0.0001;

  const proxyW = useGap ? (length * (1 - gap)) / 2 : length;
  const proxyX = useGap ? -length / 2 + proxyW / 2 : 0;
  const pillarD = ACA.RAILING_PILLAR_D * dk;
  const pillarH = ACA.RAILING_PILLAR_H * dk;

  const sectionTotal = proxyW - pillarD * 2;
  let sectionCount = Math.ceil(sectionTotal / pillarH);
  if (sectionCount <= 0) sectionCount = 1;
  const sectionWidth = sectionTotal / sectionCount;

  // 望柱（左右各一；开口时以 proxy 镜像，等价于左右各一）
  for (const s of [-1, 1]) {
    out.push({
      name: `望柱.${s}`,
      loc: [s * (length / 2 - pillarD / 2), 0, 0],
      dim: [pillarD, pillarD, pillarH],
      mat: 'asset',
      asset: 'railingPillar',
    });
  }
  // 扶手
  out.push({
    name: '扶手',
    loc: [proxyX, 0, ACA.HANDRAIL_Z],
    dim: [proxyW - pillarD, ACA.HANDRAIL_Y * dk, ACA.HANDRAIL_H * dk],
    mat: 'window',
  });

  const zzWidth = ACA.RAILING_ZZ_W * dk;
  const zzDepth = ACA.RAILING_ZZ_Y * dk;
  const vaseZ =
    (ACA.RAILING_DIFU_H +
      ACA.RAILING_YAZI_H +
      ACA.RAILING_FANG_H +
      ACA.RAILING_TAOHUAN_H +
      ACA.RAILING_FANG_H) *
    dk;
  const vaseH = Math.max(0.05, ACA.HANDRAIL_Z - (ACA.HANDRAIL_H * dk) / 2 - vaseZ);

  // 折柱 + 净瓶（分栏数 + 1）
  for (let n = 0; n <= sectionCount; n++) {
    const x = -length / 2 + pillarD + n * sectionWidth;
    out.push({
      name: `折柱.${n}`,
      loc: [x, 0, ACA.HANDRAIL_Z / 2],
      dim: [zzWidth, zzDepth, ACA.HANDRAIL_Z],
      mat: 'window',
    });
    out.push({
      name: `净瓶.${n}`,
      loc: [x, 0, vaseZ],
      dim: [0.26, 0.08, vaseH],
      mat: 'asset',
      asset: 'railingVase',
    });
  }

  // 从下到上累计：地栿 → 牙子 → 下枋 → 绦环 → 中枋
  let sumZ = 0;
  const difuH = ACA.RAILING_DIFU_H * dk;
  out.push({
    name: '地栿',
    loc: [proxyX, 0, difuH / 2],
    dim: [proxyW + pillarD / 2, ACA.RAILING_DIFU_Y * dk, difuH],
    mat: 'window',
  });
  sumZ += difuH;

  const yaziH = ACA.RAILING_YAZI_H * dk;
  const yaziW = sectionWidth - zzWidth;
  for (let n = 0; n < sectionCount; n++) {
    out.push({
      name: `牙子板.${n}`,
      loc: [-length / 2 + pillarD + (n + 0.5) * zzWidth + (n + 0.5) * yaziW, 0, sumZ + yaziH / 2],
      dim: [yaziW, ACA.RAILING_YAZI_Y * dk, yaziH],
      mat: 'window',
    });
  }
  sumZ += yaziH;

  const fangW = proxyW - pillarD;
  const fangD = ACA.RAILING_FANG_Y * dk;
  const fangH = ACA.RAILING_FANG_H * dk;
  out.push({
    name: '下枋',
    loc: [proxyX, 0, sumZ + fangH / 2],
    dim: [fangW, fangD, fangH],
    mat: 'window',
  });
  sumZ += fangH;

  const taohuanH = ACA.RAILING_TAOHUAN_H * dk;
  const taohuanW = sectionWidth - zzWidth;
  for (let n = 0; n < sectionCount; n++) {
    out.push({
      name: `绦环板.${n}`,
      loc: [
        -length / 2 + pillarD + (n + 0.5) * zzWidth + (n + 0.5) * taohuanW,
        0,
        sumZ + taohuanH / 2,
      ],
      dim: [taohuanW, ACA.RAILING_TAOHUAN_Y * dk, taohuanH],
      mat: 'doorRing',
    });
  }
  sumZ += taohuanH;

  out.push({
    name: '中枋',
    loc: [proxyX, 0, sumZ + fangH / 2],
    dim: [fangW, fangD, fangH],
    mat: 'window',
  });

  if (useGap) {
    // 开口栏杆：镜像到右侧（左半幅先建，再整体镜像）
    const mirror: AcaBox[] = [];
    for (const item of out) {
      if (item.name.startsWith('望柱')) continue; // 望柱已左右各一
      mirror.push({
        ...item,
        name: `${item.name}.R`,
        loc: [-item.loc[0], item.loc[1], item.loc[2]],
      });
    }
    out.push(...mirror);
  }
  return out;
}

/* ---------------------------------------------------------------------------
 * 坐凳 `buildBalcony.py:800 __buildBench`
 * 坐凳面（六棱柱）+ 牙子仔边/万字棂心 + 楣子仔边/万字棂心
 * ------------------------------------------------------------------------- */
export function acaBench(frame: AcaFrame, p: AcaDecorParams, b: BData): AcaBox[] {
  const out: AcaBox[] = [];
  const pd = b.pillar_diameter; // 坐凳用实际柱径
  const length = frame.clearWidth;
  if (length <= 0) return out;
  const faceExtend = 0.75 * pd;

  out.push({
    name: '坐凳面',
    loc: [0, 0, ACA.BENCH_FACE_Z],
    dim: [length + faceExtend * 2, ACA.BENCH_FACE_Y * pd, ACA.BENCH_FACE_H],
    mat: 'window',
    hex: 'full',
  });
  // 牙子（下裙）
  const yaziL = length - ACA.BENCH_BORDER;
  const yaziZ = ACA.BENCH_FACE_Z - ACA.BENCH_FACE_H / 2 - ACA.BENCH_YAZI_H / 2;
  out.push({
    name: '牙子仔边',
    loc: [0, 0, yaziZ],
    dim: [yaziL, 0.02, ACA.BENCH_YAZI_H - ACA.BENCH_BORDER],
    mat: 'window',
  });
  out.push({
    name: '牙子棂心',
    loc: [0, 0.015, yaziZ],
    dim: [yaziL - ACA.BENCH_BORDER, 0.01, ACA.BENCH_YAZI_H - ACA.BENCH_BORDER * 2],
    mat: 'latticeWan',
  });
  // 楣子（上裙）
  const meiziL = length - ACA.BENCH_BORDER;
  const meiziZ = frame.frameHeight - ACA.BENCH_MEIZI_H / 2;
  out.push({
    name: '楣子仔边',
    loc: [0, 0, meiziZ],
    dim: [meiziL, 0.02, ACA.BENCH_MEIZI_H - ACA.BENCH_BORDER],
    mat: 'window',
  });
  out.push({
    name: '楣子棂心',
    loc: [0, 0.015, meiziZ],
    dim: [meiziL - ACA.BENCH_BORDER, 0.01, ACA.BENCH_MEIZI_H - ACA.BENCH_BORDER * 2],
    mat: 'latticeWan',
  });
  void p;
  return out;
}

/* ---------------------------------------------------------------------------
 * 直棂窗 / 支摘窗 / 隔扇门的"扇"生成器
 * ------------------------------------------------------------------------- */
/** `__addBarwindow`：槛墙之上的竖棂阵列 */
export function acaBarWindow(frame: AcaFrame, p: AcaDecorParams): AcaBox[] {
  const { pd, doorWidth: holeWidth, doorHeight: holeHeight, doorBottom } = frame;
  const out: AcaBox[] = [];
  const barBottom = doorBottom;
  const barH = Math.max(0.1, holeHeight + ACA.KAN_DOWN_HEIGHT * pd - barBottom);
  const z = barBottom + barH / 2;
  const span = ACA.ZIBIAN_WIDTH * pd * 4;
  const count = Math.max(2, Math.round(holeWidth / span));
  const realSpan = holeWidth / count;
  // 仔边外框
  const border = ACA.ZIBIAN_WIDTH * pd;
  for (const s of [-1, 1]) {
    out.push({
      name: `仔边.${s}`,
      loc: [s * (holeWidth / 2 - border / 2), 0, z],
      dim: [border, ACA.ZIBIAN_DEPTH * pd, barH],
      mat: 'window',
    });
  }
  out.push({
    name: '仔边上',
    loc: [0, 0, z + barH / 2 - border / 2],
    dim: [holeWidth, ACA.ZIBIAN_DEPTH * pd, border],
    mat: 'window',
  });
  out.push({
    name: '仔边下',
    loc: [0, 0, z - barH / 2 + border / 2],
    dim: [holeWidth, ACA.ZIBIAN_DEPTH * pd, border],
    mat: 'window',
  });
  // 直棂条：三棱柱，Y 压扁 50%
  for (let i = 0; i < count; i++) {
    out.push({
      name: `直棂条.${i}`,
      loc: [holeWidth / 2 - realSpan * (i + 1), 0, z],
      dim: [border, border * 0.5, barH - ACA.BEVEL_HIGH],
      mat: 'green',
      shaft: 'tri',
    });
  }
  void p;
  return out;
}

/** `__addFlipwindow`：四幅支摘窗（下两幅固定，上两幅外支 30°） */
export function acaFlipWindow(frame: AcaFrame, p: AcaDecorParams): AcaBox[] {
  const { pd, doorWidth: holeWidth, doorBottom } = frame;
  const out: AcaBox[] = [];
  const flipW = holeWidth / 2 - (ACA.BAOKUANG_WIDTH * pd) / 2 - ACA.GESHAN_GAP;
  const flipH =
    frame.doorHeight / 2 - doorBottom / 2 + (ACA.KAN_DOWN_HEIGHT * pd) / 2 - ACA.GESHAN_GAP * 0.75;
  if (flipW <= 0.05 || flipH <= 0.05) return out;
  const flipX = (ACA.BAOKUANG_WIDTH * pd) / 2 + flipW / 2 + ACA.GESHAN_GAP / 2;
  const flipZ = doorBottom + flipH / 2 + ACA.GESHAN_GAP / 2;
  const border = ACA.BORDER_WIDTH * pd;

  const oneSash = (x: number, z: number, open: boolean, key: string): AcaBox[] => {
    const sash: AcaBox[] = [
      {
        name: `仔边上.${key}`,
        loc: [x, 0, z + flipH / 2 - border / 2],
        dim: [flipW, ACA.ZIBIAN_DEPTH * pd, border],
        mat: 'window',
      },
      {
        name: `仔边下.${key}`,
        loc: [x, 0, z - flipH / 2 + border / 2],
        dim: [flipW, ACA.ZIBIAN_DEPTH * pd, border],
        mat: 'window',
      },
      {
        name: `仔边左.${key}`,
        loc: [x - flipW / 2 + border / 2, 0, z],
        dim: [border, ACA.ZIBIAN_DEPTH * pd, flipH],
        mat: 'window',
      },
      {
        name: `仔边右.${key}`,
        loc: [x + flipW / 2 - border / 2, 0, z],
        dim: [border, ACA.ZIBIAN_DEPTH * pd, flipH],
        mat: 'window',
      },
      {
        name: `棂心.${key}`,
        loc: [x, 0, z],
        dim: [flipW - border * 2, 0.01, flipH - border * 2],
        mat: 'latticeWan',
      },
    ];
    if (open) {
      return sash.map((box) => ({
        ...box,
        // 上扇绕顶边外支：几何层以 sash 中心为轴，这里给出绕 X 开启角
        rotateX: -Math.PI / 6,
        loc: [box.loc[0], box.loc[1], box.loc[2]] as [number, number, number],
      }));
    }
    return sash;
  };

  out.push(...oneSash(flipX, flipZ, false, 'RD'));
  out.push(...oneSash(-flipX, flipZ, false, 'LD'));
  out.push(...oneSash(flipX, flipZ + flipH + ACA.GESHAN_GAP * 0.5, true, 'RU'));
  out.push(...oneSash(-flipX, flipZ + flipH + ACA.GESHAN_GAP * 0.5, true, 'LU'));
  void p;
  return out;
}

/** 隔扇门 / 隔扇窗：按门数复制单扇（隔扇本体的部件表来自 acaGeshanData） */
export function acaGeshanLeaves(
  frame: AcaFrame,
  p: AcaDecorParams,
): Array<{ x: number; flipped: boolean; parts: GeshanPart[] }> {
  const { pd, doorWidth: holeWidth, doorHeight: holeHeight } = frame;
  const num = p.door_num === 6 ? 6 : p.door_num === 4 ? 4 : 2;
  const leafW = holeWidth / num;
  const geshanW = leafW - ACA.GESHAN_GAP;
  const geshanH = holeHeight - ACA.GESHAN_GAP;
  const geshanZ = ACA.KAN_DOWN_HEIGHT * pd + holeHeight / 2;
  const useKanwall = false; // 隔扇门；槛窗的窗台已在 acaFrame 处理，扇体仍按无槛墙
  const layout = acaGeshanData(pd, geshanW, geshanH, p.gap_num, useKanwall, 'L');
  // 部件 loc 是相对扇心，统一抬到 geshanZ
  const parts = layout.parts.map((part) => ({
    ...part,
    loc: [part.loc[0], part.loc[1], part.loc[2] + geshanZ] as [number, number, number],
  }));
  const xBase = -leafW + ACA.MENZHOU_R * pd + ACA.GESHAN_GAP / 2;
  const out: Array<{ x: number; flipped: boolean; parts: GeshanPart[] }> = [
    { x: xBase, flipped: false, parts },
    { x: -xBase, flipped: true, parts },
  ];
  if (num >= 4) {
    out.push({ x: xBase + leafW * 2, flipped: false, parts });
    out.push({ x: -xBase - leafW * 2, flipped: true, parts });
  }
  if (num >= 6) {
    out.push({ x: xBase - leafW * 2, flipped: false, parts });
    out.push({ x: -xBase + leafW * 2, flipped: true, parts });
  }
  return out;
}
