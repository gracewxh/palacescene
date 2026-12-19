/**
 * 柱网 —— 严格翻译 `data.py:352-419` 的 `_get_x_total` / `_get_y_total`
 * ---------------------------------------------------------------------------
 * 该段是**明文 Python**（注释自承「柱网构造逻辑提取自 dataBuilding.getFloorData」），
 * 所以这里是逐行翻译，不是拟合。特征：
 *  · X 方向按 x_rooms 分 3/5/7/9 档，累加式推进（`offset += x_k`，不是重新赋值）
 *  · Y 方向奇偶开间走两套完全不同的分支（偶数开间有中柱 0）
 *  · 柱位始终左右对称，返回的是「半边 → 镜像」后的完整列表
 *
 * 验收：`docs/data/golden/samples/*.json` 的 `dataPurlin.getPurlinPos` 第 2 点
 *       （正心桁）的 X/Y 必须等于 `half_x` / `half_y`，1e-9 内。
 *       已核：三间悬山 6.688/4.576、九间庑殿 20.68/7.04、五间歇山 9.24/5.72。
 */

import type { BData } from './bdata';

export interface FloorGrid {
  /** X 方向全部柱位（含镜像，升序） */
  netX: number[];
  /** Y 方向全部柱位（含镜像，升序） */
  netY: number[];
  /** 通面阔 / 2 */
  halfX: number;
  /** 通进深 / 2 */
  halfY: number;
  /** 通面阔 */
  xTotal: number;
  /** 通进深 */
  yTotal: number;
  /**
   * 最外柱距（檐柱 ↔ 相邻柱）。`use_hallway` 时的廊步就取它。
   * 依据：docs/04 §4.2 表（A06 廊步 = 1.76 = y2；A05 = 1.76 = y3）
   */
  outerBayX: number;
  outerBayY: number;
}

/** `_get_x_total` 的柱位列表（data.py:356-382） */
export function netXList(b: BData): number[] {
  const { x_rooms, x_1, x_2, x_3, x_4 } = b;
  let offset = x_1 / 2;
  const net = [-offset, offset];

  let cijianNum: number;
  if (x_rooms > 5) cijianNum = x_rooms - 5;
  else if (x_rooms > 3) cijianNum = x_rooms - 3;
  else cijianNum = x_rooms - 1;

  for (let n = 1; n <= Math.trunc(cijianNum / 2); n++) {
    offset = x_1 / 2 + x_2 * n;
    net.push(offset);
    net.unshift(-offset);
  }
  if (x_rooms >= 5) {
    offset += x_3;
    net.push(offset);
    net.unshift(-offset);
  }
  if (x_rooms >= 7) {
    offset += x_4;
    net.push(offset);
    net.unshift(-offset);
  }
  return net;
}

/** `_get_y_total` 的柱位列表（data.py:385-419） */
export function netYList(b: BData): number[] {
  const { y_rooms, y_1, y_2, y_3 } = b;
  const net: number[] = [];
  let offset: number;

  if (y_rooms % 2 === 1) {
    offset = y_1 / 2;
    net.push(-offset, offset);
    const cijianNum = y_rooms > 3 ? y_rooms - 3 : y_rooms - 1;
    for (let n = 1; n <= Math.trunc(cijianNum / 2); n++) {
      offset = y_1 / 2 + y_2 * n;
      net.push(offset);
      net.unshift(-offset);
    }
    if (y_rooms > 3) {
      offset += y_3;
      net.push(offset);
      net.unshift(-offset);
    }
  } else {
    offset = y_1;
    net.push(-offset, 0, offset); // 偶数开间：中柱在 0
    const cijianNum = y_rooms > 4 ? y_rooms - 4 : y_rooms - 2;
    for (let n = 1; n <= Math.trunc(cijianNum / 2); n++) {
      offset = y_1 + y_2 * n;
      net.push(offset);
      net.unshift(-offset);
    }
    if (y_rooms > 4) {
      offset += y_3;
      net.push(offset);
      net.unshift(-offset);
    }
  }
  return net.sort((a, c) => a - c);
}

/** 最外两个柱位之差 */
function outerBay(list: number[]): number {
  if (list.length < 2) return 0;
  const s = [...list].sort((a, c) => a - c);
  return s[s.length - 1] - s[s.length - 2];
}

/**
 * 最外柱距由**哪一间**的宽度决定（即「廊宽」到底是谁）。
 *
 * 源码没有独立的廊宽参数：廊占的永远是柱网最外那一间，所以廊宽就是那一间的
 * 间宽（`data.py:356-382` 的累加顺序决定）：
 *   x_rooms 3 → x_2（次间）；5 → x_3（梢间）；7/9 → x_4（尽间）
 *   y_rooms 3/4 → y_2（进深次间）；5 以上 → y_3（进深梢间）
 * 源码 `data.py:485` 对尽间的说明也印证这点：「如果做四面廊，一般取 2 攒斗栱」。
 */
export type XBayKey = 'x_1' | 'x_2' | 'x_3' | 'x_4';
export type YBayKey = 'y_1' | 'y_2' | 'y_3';

export function outerBayKeyX(b: BData): XBayKey {
  if (b.x_rooms >= 7) return 'x_4';
  if (b.x_rooms >= 5) return 'x_3';
  if (b.x_rooms >= 3) return 'x_2';
  return 'x_1';
}

export function outerBayKeyY(b: BData): YBayKey {
  // 梢间只在「>3 间（奇数）/ >4 间（偶数）」时出现，落到值上就是 ≥5
  if (b.y_rooms >= 5) return 'y_3';
  if (b.y_rooms >= 3) return 'y_2';
  return 'y_1';
}

export function getFloorGrid(b: BData): FloorGrid {
  const netX = netXList(b);
  const netY = netYList(b);
  const xTotal = netX[netX.length - 1] - netX[0];
  const yTotal = netY[netY.length - 1] - netY[0];
  return {
    netX,
    netY,
    halfX: xTotal / 2,
    halfY: yTotal / 2,
    xTotal,
    yTotal,
    outerBayX: outerBay(netX),
    outerBayY: outerBay(netY),
  };
}

/**
 * `pillar_net` 的占用位图 → 布尔矩阵。
 * 格式：`0/0,0/1,2/3,` 每个 token 是 `列/行`，末尾带逗号；不在表里的柱位不落柱。
 * 空串 / 缺省视为全落。
 */
export function pillarOccupancy(b: BData): Set<string> | null {
  const s = (b.pillar_net || '').trim();
  if (!s) return null;
  const set = new Set<string>();
  for (const tok of s.split(',')) {
    const t = tok.trim();
    if (!t) continue;
    set.add(t);
  }
  return set;
}
