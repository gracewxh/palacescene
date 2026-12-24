/**
 * 平坐（roof_style = 9，源码 `ROOF_BALCONY`）
 * ---------------------------------------------------------------------------
 * 平坐不是一个屋顶，而是楼阁腰部的**平台层**。源码 `build.py` 里它不走
 * `buildRoof.py`，而是 `buildBalcony.buildBalcony()`：
 *
 *   `__buildFloor`  楼板 + 挂檐板（+ 地栿）
 *   `__buildProxy`  按开间排栏杆（已迁到 `dataBalcony.getBalconyRailingData`）
 *   `__buildRailing` 逐副栏杆装配 望柱 / 扶手 / 折柱 / 净瓶 / 牙子 / 下枋 / 绦环 / 中枋
 *
 * 本文件复刻的是**数据层**：楼板、挂檐板、地栿的盒子，以及每副栏杆的
 * proxy（位置 / 长度 / 朝向）与构件清单。装配与上色在 `Stage.tsx` 的 `Pingzuo`。
 *
 * 全部常数取自源码 `const.py`（见 §常量）。注意栏杆的权衡尺
 * **固定用 `DEFAULT_DK = 0.08`**，不随建筑斗口变 —— 源码注释：栏杆要适应人的身高，
 * 不能跟着 DK 缩放。所以一栋 DK=0.05 的亭子和 DK=0.08 的楼阁，栏杆一样大。
 *
 * 基准：`golden2` 的 `dataBalcony.getBalconyRailingData`（楼阁示例-B 12 副、
 * 楼阁示例-塔 3 组），`scripts/diff/verify-balcony.ts` 逐字段对账。
 */
import type { BData } from './bdata';
import { getFloorGrid } from './floor';
import type { Triple } from './rafter';

/** 栏杆权衡尺：固定 0.08 m，与建筑斗口无关（源码 `con.DEFAULT_DK`） */
export const RAILING_DK = 0.08;

const BALCONY_FLOOR_H = 2; // 楼板厚(DK)
const BALCONY_EXTENT = 7; // 平坐出挑(DK)，对齐桁出梢
const BALCONY_EAVE_H = 5; // 挂檐板高(DK)
const BALCONY_EAVE_Y = 0.5; // 挂檐板厚(DK)

const RAILING_DEPTH = 4; // 栏杆预留深度(DK)
const RAILING_PILLAR_H = 16; // 望柱高(DK)
const RAILING_PILLAR_D = 1.8; // 望柱径(DK)
const RAILING_DIFU_Y = 2.5; // 地栿宽(DK)
const RAILING_DIFU_H = 1; // 地栿高(DK)
const RAILING_FANG_Y = 1.1; // 中/下枋宽(DK)
const RAILING_FANG_H = 0.9; // 中/下枋高(DK)
const RAILING_YAZI_Y = 0.25; // 牙子板厚(DK)
const RAILING_YAZI_H = 1.8; // 牙子板高(DK)
const RAILING_TAOHUAN_Y = 0.25; // 绦环板厚(DK)
const RAILING_TAOHUAN_H = 2.7; // 绦环板高(DK)
const RAILING_ZZ_Y = 0.9; // 折柱深(DK)
const RAILING_ZZ_W = 1.1; // 折柱宽(DK)

const HANDRAIL_Z = 1; // 桪杖扶手高(m，绝对值)
const HANDRAIL_Y = 1.1; // 桪杖宽(DK)
const HANDRAIL_H = 0.9; // 桪杖高(DK)

export type PingzuoBoxKind = 'floor' | 'eave_fb' | 'eave_lr' | 'difu_fb' | 'difu_lr';

export interface PingzuoBox {
  kind: PingzuoBoxKind;
  /** 相对平坐根节点（= `roofOrigin`），Blender 坐标 */
  loc: Triple;
  dim: Triple;
}

export type RailingPartType =
  'wangzhu' | 'handrail' | 'zhezhu' | 'jingping' | 'yazi' | 'xiafang' | 'taohuan' | 'zhongfang';

/** 单件（望柱/扶手/枋）或阵列件（折柱/净瓶/牙子/绦环）的统一描述 */
export interface RailingPart {
  type: RailingPartType;
  dim?: Triple;
  loc?: Triple;
  locFirst?: Triple;
  count?: number;
  offsetX?: number;
  /** 净瓶拉伸后的高度 */
  vaseH?: number;
}

/** 一副栏杆：local 坐标系原点在两柱中间的楼板面上，+X 沿栏杆长度 */
export interface RailingRun {
  id: string;
  /** 相对平坐根节点 */
  location: Triple;
  /** 只有绕 Z 的转角（0 / ±90° / 180°） */
  rotation: Triple;
  length: number;
  sectionCount: number;
  /** 自动平坐永远整副满做（源码 `__buildProxy` 不产生 gap） */
  useGap: false;
  parts: RailingPart[];
}

export interface PingzuoData {
  boxes: PingzuoBox[];
  railings: RailingRun[];
}

/** 平坐根节点标高（相对建筑原点 / 台明面）：与 `roofOrigin` 同口径 */
export function pingzuoRootZ(b: BData): number {
  let z = b.platform_height + b.pillar_height;
  if (b.use_dg) {
    z += b.dg_height;
    if (b.use_pingbanfang) z += 2 * b.DK;
  } else {
    // 源码：无斗栱时以「大梁抬升檐桁垫板高度」当挑檐桁下皮
    z += 4.8 * b.DK;
  }
  return z;
}

/**
 * 平坐数据：楼板 / 挂檐板 / 地栿 + 每副栏杆的构件
 *
 * 平坐的进深出挑：`extend = dg_extend + BALCONY_EXTENT·DK·dk_scale − RAILING_DEPTH·DK/2`
 * —— 斗栱出跳 + 平坐出挑（对齐桁出梢）− 栏杆预留深度的一半。
 */
export function getPingzuoData(b: BData): PingzuoData {
  const dk = b.DK;
  const { halfX, halfY } = getFloorGrid(b);
  const floorZ = BALCONY_FLOOR_H * dk;
  const floorExtend = BALCONY_EXTENT * dk * 2 * b.dk_scale;
  const floorX = 2 * halfX + b.dg_extend * 2 + floorExtend;
  const floorY = 2 * halfY + b.dg_extend * 2 + floorExtend;

  const boxes: PingzuoBox[] = [];
  // 1) 楼板
  boxes.push({ kind: 'floor', loc: [0, 0, floorZ / 2], dim: [floorX, floorY, floorZ] });

  // 2) 挂檐板：前后檐沿 X、两山沿 Y，各镜像一件
  const eaveH = BALCONY_EAVE_H * dk;
  const eaveY = BALCONY_EAVE_Y * dk;
  const eaveFB: PingzuoBox = {
    kind: 'eave_fb',
    loc: [0, floorY / 2 - eaveY * 1.5, -eaveH / 2],
    dim: [floorX - 2 * eaveY, eaveY, eaveH],
  };
  boxes.push(eaveFB, { ...eaveFB, kind: 'eave_fb', loc: [0, -eaveFB.loc[1], -eaveH / 2] });
  const eaveLR: PingzuoBox = {
    kind: 'eave_lr',
    loc: [floorX / 2 - eaveY * 1.5, 0, -eaveH / 2],
    dim: [eaveY, floorY - 4 * eaveY, eaveH],
  };
  boxes.push(eaveLR, { ...eaveLR, kind: 'eave_lr', loc: [-eaveLR.loc[0], 0, -eaveH / 2] });

  // 3) 地栿：只有做栏杆才做，权衡尺固定 0.08
  if (b.use_balcony_railing) {
    const difuDepth = RAILING_DIFU_Y * RAILING_DK;
    const difuHeight = RAILING_DIFU_H * RAILING_DK;
    const fbLen = floorX - RAILING_DEPTH * dk + difuDepth;
    const fb: PingzuoBox = {
      kind: 'difu_fb',
      loc: [0, floorY / 2 - (RAILING_DEPTH * dk) / 2, floorZ + difuHeight / 2],
      dim: [fbLen, difuDepth, difuHeight],
    };
    boxes.push(fb, { ...fb, loc: [0, -fb.loc[1], fb.loc[2]] });
    const lrLen = floorY - RAILING_DEPTH * dk - difuDepth;
    const lr: PingzuoBox = {
      kind: 'difu_lr',
      loc: [floorX / 2 - (RAILING_DEPTH * dk) / 2, 0, floorZ + difuHeight / 2],
      dim: [difuDepth, lrLen, difuHeight],
    };
    boxes.push(lr, { ...lr, loc: [-lr.loc[0], 0, lr.loc[2]] });
  }

  return { boxes, railings: b.use_balcony_railing ? getRailingData(b) : [] };
}

/**
 * 栏杆排布（源码 `buildBalcony.__buildProxy`，现已迁入 `dataBalcony`）
 *
 * 逐开间一副栏杆，长度 = 开间净距 + 一根望柱径 − 0.001（与邻间共用望柱、防 z-fight）；
 * 尽间再各延长一个 `extend` 并把中心外移 `extend/2`，好让转角望柱对齐平坐出挑。
 */
export function getRailingData(b: BData): RailingRun[] {
  const dk = b.DK;
  const { netX, netY } = getFloorGrid(b);
  const extend = balconyExtend(b);
  const floorTop = BALCONY_FLOOR_H * dk;
  const runs: RailingRun[] = [];

  // 前后檐
  for (const y of [0, b.y_rooms]) {
    for (let x = 0; x < b.x_rooms; x++) {
      const north = netY[y] > 0;
      const locY = netY[y] + (north ? extend : -extend);
      const rotZ = north ? Math.PI : 0;
      let locX = (netX[x] + netX[x + 1]) / 2;
      let length = netX[x + 1] - netX[x] + RAILING_PILLAR_D * dk - 0.001;
      if (x === 0 || x === b.x_rooms - 1) {
        length += extend;
        if (netX[x] > 0) locX += extend / 2;
        else locX -= extend / 2;
        if (b.x_rooms === 1) {
          length += extend;
          locX = 0;
        }
      }
      runs.push(buildRun(`${x}/${y}#${x + 1}/${y}`, [locX, locY, floorTop], rotZ, length, extend));
    }
  }

  // 两山
  for (const x of [0, b.x_rooms]) {
    for (let y = 0; y < b.y_rooms; y++) {
      const east = netX[x] > 0;
      const locX = netX[x] + (east ? extend : -extend);
      const rotZ = east ? Math.PI / 2 : -Math.PI / 2;
      let locY = (netY[y] + netY[y + 1]) / 2;
      let length = netY[y + 1] - netY[y] + RAILING_PILLAR_D * dk - 0.001;
      if (y === 0 || y === b.y_rooms - 1) {
        length += extend;
        if (netY[y] > 0) locY += extend / 2;
        else locY -= extend / 2;
        if (b.y_rooms === 1) {
          length += extend;
          locY = 0;
        }
      }
      runs.push(buildRun(`${x}/${y}#${x}/${y + 1}`, [locX, locY, floorTop], rotZ, length, extend));
    }
  }

  return runs;
}

/** 平坐出挑：斗栱出跳 + 平坐扩展 − 半个栏杆深度 */
function balconyExtend(b: BData): number {
  return b.dg_extend + BALCONY_EXTENT * b.DK * b.dk_scale - (RAILING_DEPTH * b.DK) / 2;
}

/**
 * 一副栏杆的构件清单（源码 `__buildRailing`，`connect=True` 的连续栏杆口径）
 *
 * 从下往上累计：地栿（连续栏杆做在楼板里，这里不重复）→ 牙子板 → 下枋 →
 * 绦环板 → 中枋 → 净瓶（拉到扶手底）→ 折柱（贯穿到扶手）→ 扶手。
 * 分栏数 = ceil((长 − 2×望柱径) / 望柱高)，源码「按望柱高四舍五入」。
 */
function buildRun(
  id: string,
  location: Triple,
  rotZ: number,
  length: number,
  _extend: number,
): RailingRun {
  const dk = RAILING_DK;
  const pd = RAILING_PILLAR_D * dk;
  const sectionTotal = length - pd * 2;
  const sectionCount = Math.max(1, Math.ceil(sectionTotal / (RAILING_PILLAR_H * dk)));
  const sectionWidth = sectionTotal / sectionCount;

  const parts: RailingPart[] = [];

  // 望柱（连续栏杆只出左侧一根，与邻间共用）
  parts.push({
    type: 'wangzhu',
    dim: [pd, pd, RAILING_PILLAR_H * dk],
    loc: [-length / 2 + pd / 2, 0, 0],
  });

  // 桪杖扶手
  const handrailW = length - pd;
  parts.push({
    type: 'handrail',
    dim: [handrailW, HANDRAIL_Y * dk, HANDRAIL_H * dk],
    loc: [0, 0, HANDRAIL_Z],
  });

  // 折柱：sectionCount+1 根，从楼板面直顶扶手
  const zzX = -length / 2 + pd;
  parts.push({
    type: 'zhezhu',
    dim: [RAILING_ZZ_W * dk, RAILING_ZZ_Y * dk, HANDRAIL_Z],
    locFirst: [zzX, 0, HANDRAIL_Z / 2],
    count: sectionCount + 1,
    offsetX: sectionWidth,
  });

  // 净瓶：从「地栿 + 牙子 + 下枋 + 绦环 + 中枋」顶面拉到扶手底
  const vaseZ =
    RAILING_DIFU_H * dk +
    RAILING_YAZI_H * dk +
    RAILING_FANG_H * dk +
    RAILING_TAOHUAN_H * dk +
    RAILING_FANG_H * dk;
  const vaseH = HANDRAIL_Z - (HANDRAIL_H * dk) / 2 - vaseZ;
  parts.push({
    type: 'jingping',
    locFirst: [zzX, 0, vaseZ],
    vaseH,
    count: sectionCount + 1,
    offsetX: sectionWidth,
  });

  // 牙子板：每栏一块，扣掉两侧各半根折柱
  const yaziW = sectionWidth - RAILING_ZZ_W * dk;
  parts.push({
    type: 'yazi',
    dim: [yaziW, RAILING_YAZI_Y * dk, RAILING_YAZI_H * dk],
    locFirst: [
      zzX + (RAILING_ZZ_W * dk) / 2 + yaziW / 2,
      0,
      (RAILING_DIFU_H + RAILING_YAZI_H / 2) * dk,
    ],
    count: sectionCount,
    offsetX: sectionWidth,
  });

  // 下枋 / 中枋 / 绦环板，自下而上
  let sumZ = (RAILING_DIFU_H + RAILING_YAZI_H) * dk;
  parts.push({
    type: 'xiafang',
    dim: [handrailW, RAILING_FANG_Y * dk, RAILING_FANG_H * dk],
    loc: [0, 0, sumZ + (RAILING_FANG_H * dk) / 2],
  });
  sumZ += RAILING_FANG_H * dk;
  parts.push({
    type: 'taohuan',
    dim: [yaziW, RAILING_TAOHUAN_Y * dk, RAILING_TAOHUAN_H * dk],
    locFirst: [zzX + (RAILING_ZZ_W * dk) / 2 + yaziW / 2, 0, sumZ + (RAILING_TAOHUAN_H * dk) / 2],
    count: sectionCount,
    offsetX: sectionWidth,
  });
  sumZ += RAILING_TAOHUAN_H * dk;
  parts.push({
    type: 'zhongfang',
    dim: [handrailW, RAILING_FANG_Y * dk, RAILING_FANG_H * dk],
    loc: [0, 0, sumZ + (RAILING_FANG_H * dk) / 2],
  });

  return { id, location, rotation: [0, 0, rotZ], length, sectionCount, useGap: false, parts };
}
