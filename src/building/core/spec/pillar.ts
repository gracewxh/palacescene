/**
 * 柱网柱（`dataPillar.getPillarData`）—— buildFloor.py:937-1270 逐行翻译 + golden 校准
 * ---------------------------------------------------------------------------
 * 输入：BData + **扩展柱网**（netX/netY，来自 dataBuilding.getFloorData，含廊/抱厦）
 * 输出：与 pyd 同构的 4 类柱件（location 是柱底/柱顶原点，dimensions 是三轴尺寸）
 *
 * ## 实测闭合（59 条记录、1190 根柱，误差 ≤1e-5，见 scripts/analyze/p4_pillar_probe.py）
 *
 *   pillar        1190/1190 柱位 = net[x]/net[y]，柱高 = getPillarHeight（两档：檐柱/金柱）
 *   zhuding        734/734  柱顶石：dim = (PD·2·1.0001, 同, 0.3)，loc = (0,0,-0.13)
 *   chuihua         10/10   垂花柱：dim = (PD,PD,0)，loc.z = 柱高（顶部原点）
 *   pillar_reserve  52/52   预留柱：dim = PD/2，rot = (π/2,0,0)
 *
 * ## getPillarHeight 两条路径（buildFloor.py:937-1029）
 *
 *   ① 斗拱增高（needLiftDG）：金柱（2坡 y∈内 / 4坡 x,y∈内）且 use_dg 时
 *        h += dg_height
 *        h += 2·DK（平板枋，若 use_pingbanfang）
 *        dg_withbeam : h -= 4·DK（金桁垫板）或 5·DK（平坐 ROOF_BALCONY）
 *        否则        : h += dg_extend·lift0 − 4.8·DK（檐桁垫板）
 *   ② 廊步举架（needResizePillar）：y_rooms≥3 且 use_hallway 的内圈金柱
 *        h += (|netY[1]−netY[0]| + use_dg?dg_extend:0)·lift0
 *        !use_dg 时再 += (4.8−4)·DK（垫板高差补偿）
 *
 *       ⚠ 判据与「廊在哪一面」无关（docs/45）：金柱圈托同一层金桁，必须同高。
 *       2 坡顶看 y 内圈，4 坡顶 x,y 都内圈；`hallway_side` 的面只管廊间构件。
 *
 *   lift0 = getLiftRatio(b)[0]；juzhe=3 时由 roof_height 反解（docs/04 / purlin.ts）。
 *
 * ## 插柱（buildFloor.py:1193）
 *   location.z = pillar_insert（负值表示插入下层），柱高 -= pillar_insert
 *   楼阁D 平坐/重楼实测 insert = −1.393，命中。
 *
 * ## 减柱与柱型（buildFloor.py:1140-1180）
 *   pillar_net = "x/y[,#lift],..."：列出的柱位生成柱；`#lift` 生成垂花柱 chuihua；
 *   柱网上但未列出（或 pillar_hide / 月台 combo_terrace）→ pillar_reserve。
 *
 * ## 柱顶石生成条件（buildFloor.py:1236-1242）
 *   is_showPlatform && combo_type !== 'combo_multi_floor' && 非垂花柱。
 */

import type { BData } from './bdata';
import { getLiftRatio, purlinStepCount } from './purlin';
import { stepSpans } from './purlin';

/** 柱件（与 pyd 返回同构） */
export interface PillarItem {
  type: 'pillar' | 'zhuding' | 'chuihua' | 'pillar_reserve';
  location: [number, number, number];
  rotation: [number, number, number];
  dimensions: [number, number, number];
  pillarID?: string;
  parentPillarID?: string;
  pillarHeight?: number;
}

// const.py
const PINGBANFANG_H = 2;
const BOARD_JINHENG_H = 4;
const BOARD_YANHENG_H = 4.8;
const BALCONY_FANG_H = 5;
const PILLARBASE_WIDTH = 2;
const ROOF_BALCONY = 9;
/** 2 坡顶（悬山族：悬山/硬山/卷棚/硬山卷棚）：金柱 = y 在内圈 */
const ROOF_2 = new Set([3, 4, 6, 7, 8]);
/** 4 坡顶（庑殿/歇山/攒尖/腰檐/盝顶）：金柱 = x,y 均内圈 */
const ROOF_4 = new Set([1, 2, 5, 9]);

/**
 * 某根柱是否因廊步架而升高（`buildFloor.py:1000-1029`，见 docs/34 / docs/45）
 *
 * **与「廊在哪一面」无关**：升高的柱子是「金柱圈」—— 它们托的是同一层金桁，
 * 所以必须同高。分面只会造成同一排金柱一高一矮（如五间 3 进深「前廊」时
 * y=1 排中间 4 根升到 6.396、两端 2 根停在 5.276），梁架坐不下来。
 *
 * 因此判据只有源码那一条：
 *   · 2 坡顶只判 y（山面 x 边界的柱是「山墙/排山梁架」柱，与金柱同高）；
 *   · 4 坡顶要 x、y 都内圈（庑殿/歇山最外一圈檐柱是环通的，含角柱）。
 *
 * `hallway_side` 的面只影响**廊间构件**（穿插枋 / 抱头梁，见 beam.ts 的 ccFang），
 * 以及 `none` 与「有廊」的开关。
 */
export function hallwayLifts(b: BData, x: number, y: number): boolean {
  if (b.hallway_side === 'none' || b.y_rooms < 3) return false;
  const inX = x !== 0 && x !== b.x_rooms;
  const inY = y !== 0 && y !== b.y_rooms;
  return ROOF_2.has(b.roof_style) ? inY : inX && inY;
}

/**
 * 单根柱高（buildFloor.py:937-1029）
 * @param lift0 举架系数首项 getLiftRatio(b)[0]
 */
export function getPillarHeightAt(
  b: BData,
  x: number,
  y: number,
  netY: number[],
  lift0: number,
): number {
  const dk = b.DK;
  let h = b.pillar_height;
  const rs = b.roof_style;
  const xr = b.x_rooms;
  const yr = b.y_rooms;

  // ① 斗拱增高
  let needLiftDG = false;
  if (ROOF_2.has(rs)) {
    if (y !== 0 && y !== yr) needLiftDG = true;
  }
  if (ROOF_4.has(rs)) {
    if (x !== 0 && x !== xr && y !== 0 && y !== yr) needLiftDG = true;
  }
  if (needLiftDG && b.use_dg) {
    h += b.dg_height;
    if (b.use_pingbanfang) h += PINGBANFANG_H * dk;
    if (b.dg_withbeam) {
      h -= (rs === ROOF_BALCONY ? BALCONY_FANG_H : BOARD_JINHENG_H) * dk;
    } else {
      h += b.dg_extend * lift0;
      h -= BOARD_YANHENG_H * dk;
    }
  }

  // ② 廊步举架（按 hallway_side 逐面判定，'all' = 源码口径）
  const needResize = hallwayLifts(b, x, y);
  if (needResize) {
    let span = Math.abs(netY[1] - netY[0]);
    if (b.use_dg) span += b.dg_extend;
    h += span * lift0;
    if (!b.use_dg) h += (BOARD_YANHENG_H - BOARD_JINHENG_H) * dk;
  }
  return h;
}

/**
 * 柱位集合（源码 `bData.pillar_net.rstrip(',').split(',')` 的存在性口径）
 *
 * `'auto'` = 当前柱网全部柱位（源码本身就把 pillar_net 回写成全表）；
 * `''` / `'pillar_hide'` = 无柱；其余按字面量解析。
 */
export function pillarIdSet(b: BData, netX: number[], netY: number[]): Set<string> {
  const out = new Set<string>();
  if (b.pillar_net === 'pillar_hide' || b.pillar_net === '') return out;
  if (b.pillar_net === 'auto') {
    for (let y = 0; y < netY.length; y++)
      for (let x = 0; x < netX.length; x++) out.add(`${x}/${y}`);
    return out;
  }
  for (const id of parsePillarNet(b.pillar_net).keys()) out.add(id);
  return out;
}

/** 解析 pillar_net 字符串 → 柱位映射（ID → 是否垂花柱） */
function parsePillarNet(s: string): Map<string, boolean> {
  const out = new Map<string, boolean>();
  if (!s) return out;
  for (const token of s.replace(/,+$/, '').split(',')) {
    if (!token) continue;
    const lift = token.includes('#lift');
    const id = token.split('#')[0];
    if (/^\d+\/\d+$/.test(id)) out.set(id, lift);
  }
  return out;
}

/**
 * 生成柱数据（与 dataPillar.getPillarData 同构）
 *
 * @param b      该子建筑的 bdata（组合建筑用子建筑自己的）
 * @param netX   扩展柱网 x
 * @param netY   扩展柱网 y
 */
export function getPillarData(b: BData, netX: number[], netY: number[]): PillarItem[] {
  const items: PillarItem[] = [];
  const pd = b.pillar_diameter;
  const insert = b.pillar_insert || 0;

  const n = purlinStepCount(b);
  const sx = stepSpans(b, n);
  const lift0 = getLiftRatio(b, n, sx)[0] ?? 0.5;

  const pn = parsePillarNet(b.pillar_net);
  const hidden = b.pillar_net === 'pillar_hide' || b.pillar_net === '';
  /**
   * `'auto'` = 按当前柱网回写（pyd `buildFloor.py:490-497` 本来就是回写 pillar_net）。
   * 每个柱位都生成真柱，不产生预留柱。
   * 之前默认值把 3 间时的 4×4 柱位表**写死**成了常量，
   * 改大间数时新柱位不在表里 → 全变预留柱（灰半透明方块），表现为「台明变宽但柱子没增加」。
   */
  const autoNet = b.pillar_net === 'auto';

  const useBase = b.is_showPlatform && b.combo_type !== 'combo_multi_floor';
  const zhudingSize = PILLARBASE_WIDTH * pd * 1.0001;

  // 按 y 外层、x 内层顺序（与 buildFloor.py:1141 循环一致）
  for (let y = 0; y < netY.length; y++) {
    for (let x = 0; x < netX.length; x++) {
      const id = `${x}/${y}`;
      const px = netX[x];
      const py = netY[y];
      const style = pn.get(id);

      if (style === true) {
        // 垂花柱：顶部原点，高为柱高；dimensions.z = 0（资产尺寸由 GN 决定）
        const h = getPillarHeightAt(b, x, y, netY, lift0);
        items.push({
          type: 'chuihua',
          location: [px, py, h],
          rotation: [0, 0, 0],
          dimensions: [pd, pd, 0],
          pillarHeight: h,
        });
        continue;
      }

      const listed = autoNet || pn.has(id);
      // 柱网上但未列出的位 → 预留柱（含月台 pillar_hide、重檐下檐内圈自动减柱）
      if (!listed || hidden) {
        items.push({
          type: 'pillar_reserve',
          location: [px, py, 0],
          rotation: [Math.PI / 2, 0, 0],
          dimensions: [pd / 2, pd / 2, pd / 2],
        });
        continue;
      }

      // 普通柱
      const hRaw = getPillarHeightAt(b, x, y, netY, lift0);
      const h = hRaw - insert;
      items.push({
        type: 'pillar',
        location: [px, py, insert],
        rotation: [0, 0, 0],
        dimensions: [pd, pd, h],
        pillarID: id,
        pillarHeight: h,
      });
      if (useBase) {
        items.push({
          type: 'zhuding',
          location: [0, 0, -0.13],
          rotation: [0, 0, 0],
          dimensions: [zhudingSize, zhudingSize, 0.3],
          parentPillarID: id,
        });
      }
    }
  }

  return items;
}
