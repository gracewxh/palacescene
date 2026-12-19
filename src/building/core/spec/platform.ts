/**
 * 台明（`dataPlatform.getTaimingData`）—— 几何层 buildPlatform.py:36-250 逐行翻译
 * ---------------------------------------------------------------------------
 * 输入：BData + **扩展柱网**（netX/netY，来自 dataBuilding.getFloorData，含廊/抱厦）
 * 输出：与 pyd 同构的 5 类台明盒体（location 是几何中心、dimensions 是三轴尺寸）
 *
 * 这个模块特殊之处：**全部公式来自可读的几何层源码**（不是反推拟合）——
 * pyd 只负责把 bData 打包，几何层拿到 net_x/net_y 后直接 addCube，没有二次计算。
 * 因此这里的每一条都能对上 buildPlatform.py 的行号。
 *
 * ## 实测闭合（40 实例，误差 ≤1e-6，见 scripts/analyze/p1~p3）
 *
 *   floor      40/40  方砖缦地：dim = (pW − 2sw, pD − 2sw, STEP_H)
 *   earth      39/39  夯土：h = pHeight − 0.23（STEP_H + 0.05 + 0.02）
 *   corner     39/39  埋头角柱：(sw, sw, pHeight − STEP_H − 0.05)
 *   around     78/78  陡板：前后檐 + 两山各一，mirror 补对称
 *   side_brick 336/336 阶条石：net_x/net_y 就地改写成"好头石 + 台基下出"后逐段
 *
 * ## 关键常量（const.py:123-135，全部已确认）
 *
 *   STEP_HEIGHT   = 0.16 m   阶条石/缦地/陡板高
 *   GROUND_BORDER = 0.05 m   土衬露明（源码 130 行）
 *   FIRST_LENGTH  = 0.3      好头石比例（源码 135 行）
 *   PLATFORM_EXTEND / PILLAR_D_EAVE = 2.4 / 6  → 阶条石宽上限 2.4×6×DK
 *
 * ## 三个容易踩的坑
 *
 * 1. **stoneWidth 有两套**：夯土用未 clamp 的 `pe − PD`（buildPlatform.py:44），
 *    阶条石/角柱/陡板用 clamp 到 [0, 14.4DK] 的版本（:75-80）。二者在 `pe − PD
 *    > 14.4DK` 的实例（十字歇山 / 楼阁C / 塔）不同 —— 这正是早期"例外"的根因。
 * 2. **net_x/net_y 就地改写**：前后檐阶条石先注入台基下出端点、再把次点改成好头石；
 *    两山阶条石把首尾替换成 ±(pDepth/2 − sw)。顺序不能乱（:105-142）。
 * 3. **实例配对**：重檐/组合建筑的每条记录用**自己子建筑的 bdata**（doc.buildings[inst]），
 *    不能用 doc.bdata（顶层 ph=0 的下檐会算错）。差分脚本按 stack 首段的 `#` 后名字配对。
 */

import type { BData } from './bdata';

/** 台明构件（与 pyd 返回同构） */
export interface TaimingItem {
  type: 'earth' | 'floor' | 'side_brick' | 'corner' | 'around';
  location: [number, number, number];
  dimensions: [number, number, number];
  /** 阶条石 / 陡板的镜像轴（镜像平面过台明根原点）；earth/floor/corner 无此字段 */
  mirror_axis?: [boolean, boolean, boolean];
}

export const TAIMING_STEP_H = 0.16;
export const TAIMING_GROUND_BORDER = 0.05;
export const TAIMING_FIRST_LENGTH = 0.3;
export const TAIMING_STONE_EXT = 2.4 * 6; // 阶条石宽上限 = 14.4 DK

/**
 * 阶条石宽（clamp 版，buildPlatform.py:75-80）。
 * 台基下出过小时为 0，此时不做阶条石/角柱/陡板。
 */
export function taimingStoneWidth(b: BData): number {
  let sw = b.platform_extend - b.pillar_diameter;
  if (sw < 0) sw = 0;
  const max = TAIMING_STONE_EXT * b.DK;
  if (sw > max) sw = max;
  return sw;
}

/**
 * 台明数据生成。
 *
 * @param b       子建筑的 BData（必须是 buildings[inst].bdata，不是顶层）
 * @param netX    该实例的扩展柱网 X（dataBuilding.getFloorData 第一条返回）
 * @param netY    该实例的扩展柱网 Y
 */
export function getTaimingData(b: BData, netX: number[], netY: number[]): TaimingItem[] {
  const items: TaimingItem[] = [];
  const ph = b.platform_height;
  const pe = b.platform_extend;
  const pd = b.pillar_diameter;

  const xTotal = netX[netX.length - 1] - netX[0];
  const yTotal = netY[netY.length - 1] - netY[0];
  // pWidth / pDepth：buildPlatform.py:36-37
  const pWidth = pe * 2 + xTotal;
  const pDepth = pe * 2 + yTotal;

  const sw = taimingStoneWidth(b);
  const aroundH = ph - TAIMING_STEP_H - TAIMING_GROUND_BORDER;

  // ---- 2.0 夯土（:43-71）—— 注意用未 clamp 的 stoneWidth ----
  const swEarth = pe - pd;
  const earthW = xTotal + pd * 2 + swEarth * 2 - TAIMING_STEP_H * 2 - 0.02;
  const earthD = yTotal + pd * 2 + swEarth * 2 - TAIMING_STEP_H * 2 - 0.02;
  const earthH = ph - TAIMING_STEP_H - TAIMING_GROUND_BORDER - 0.02;
  if (earthH > 0) {
    // z = GB + h/2 + 0.01（源码 :60-62，GB=0.05 → 0.06 + h/2）
    const z = TAIMING_GROUND_BORDER + earthH / 2 + 0.01;
    items.push({
      type: 'earth',
      location: [0, 0, z],
      dimensions: [earthW, earthD, earthH],
    });
  }

  // ---- 2.1 方砖缦地（:82-98）----
  items.push({
    type: 'floor',
    location: [0, 0, ph - TAIMING_STEP_H / 2],
    dimensions: [pWidth - sw * 2, pDepth - sw * 2, TAIMING_STEP_H],
  });

  if (sw > 0) {
    // ---- 2.2.1 前后檐阶条石（:103-137）----
    // 就地改写 net_x：注入下出端点 + 好头石（:105-114）
    const firstRoom = netX[1] - netX[0];
    const xs = [...netX];
    xs.unshift(xs[0] - pe);
    xs.push(xs[xs.length - 1] + pe);
    xs[1] = xs[0] + (firstRoom + pe) * TAIMING_FIRST_LENGTH;
    xs[xs.length - 2] = xs[xs.length - 1] - (firstRoom + pe) * TAIMING_FIRST_LENGTH;
    for (let n = 0; n < xs.length - 1; n++) {
      items.push({
        type: 'side_brick',
        location: [(xs[n + 1] + xs[n]) / 2, pDepth / 2 - sw / 2, ph - TAIMING_STEP_H / 2],
        dimensions: [xs[n + 1] - xs[n], sw, TAIMING_STEP_H],
        mirror_axis: [false, true, false],
      });
    }

    // ---- 2.2.2 两山阶条石（:139-165）----
    // 就地改写 net_y 首尾（:141-142）
    const ys = [...netY];
    ys[0] = -pDepth / 2 + sw;
    ys[ys.length - 1] = pDepth / 2 - sw;
    for (let n = 0; n < ys.length - 1; n++) {
      items.push({
        type: 'side_brick',
        location: [pWidth / 2 - sw / 2, (ys[n + 1] + ys[n]) / 2, ph - TAIMING_STEP_H / 2],
        dimensions: [sw, ys[n + 1] - ys[n], TAIMING_STEP_H],
        mirror_axis: [true, false, false],
      });
    }

    // ---- 2.3 埋头角柱（:167-194）----
    const cornerH = ph - TAIMING_STEP_H - TAIMING_GROUND_BORDER;
    items.push({
      type: 'corner',
      location: [pWidth / 2 - sw / 2, pDepth / 2 - sw / 2, ph - TAIMING_STEP_H - cornerH / 2],
      dimensions: [sw, sw, cornerH],
    });
  }

  // ---- 2.4 陡板（:196-250）----
  if (aroundH > 0) {
    const z = ph - TAIMING_STEP_H - aroundH / 2;
    // 前后檐（:201-221）
    items.push({
      type: 'around',
      location: [0, pDepth / 2 - TAIMING_STEP_H / 2, z],
      dimensions: [pWidth - sw * 2, TAIMING_STEP_H, aroundH],
      mirror_axis: [false, true, false],
    });
    // 两山（:223-250）
    let brickLength = pDepth - sw * 2;
    if (sw === 0) brickLength -= TAIMING_STEP_H * 2;
    items.push({
      type: 'around',
      location: [pWidth / 2 - TAIMING_STEP_H / 2, 0, z],
      dimensions: [TAIMING_STEP_H, brickLength, aroundH],
      mirror_axis: [true, false, false],
    });
  }

  return items;
}
