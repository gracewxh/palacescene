/**
 * 装修开间定位（纯数据层，不依赖 Three.js）
 * ---------------------------------------------------------------------------
 * ACA 的装修写在柱对 ID 上（`wallID` / `geshan#1/0#2/0`），本程序沿用同一口径：
 *
 *   bayId = "i/j#i'/j'"   → netX[i], netY[j] → netX[i'], netY[j']
 *
 * 与 `step_list` / `fangID` 完全同构，因此拾取柱子（两根）或额枋（一根）
 * 得到的 ID 可以直接作为 `DecorItem.bayId` 使用。
 *
 * 只认**相邻柱对**（|Δi| + |Δj| === 1），与 ACA `utils.py:3772` 的相邻校验一致。
 * 坐标仍是 Blender 系 (x=面阔, y=进深, z=标高，z=0 为台明面)。
 */
import type { BData } from './bdata';

export type DecorPair = [[number, number], [number, number]];

/** 解析 `"i/j#i'/j'"`；非法返回 null */
export function parseDecorBay(bayId: string): DecorPair | null {
  const parts = bayId.split('#');
  if (parts.length !== 2) return null;
  const parseEnd = (text: string): [number, number] | null => {
    const xy = text.split('/').map(Number);
    if (xy.length !== 2 || xy.some((v) => !Number.isInteger(v) || v < 0)) return null;
    return [xy[0] as number, xy[1] as number];
  };
  const a = parseEnd(parts[0]);
  const b = parseEnd(parts[1]);
  return a === null || b === null ? null : [a, b];
}

/** 柱对是否合法（相邻且在柱网范围内） */
export function isValidDecorBay(bayId: string, nx: number, ny: number): boolean {
  const pair = parseDecorBay(bayId);
  if (!pair) return false;
  const [[ax, ay], [bx, by]] = pair;
  if (ax >= nx || bx >= nx || ay >= ny || by >= ny) return false;
  return Math.abs(ax - bx) + Math.abs(ay - by) === 1;
}

/** 当前柱网下全部可放装修的柱对 ID */
export function validDecorBayIds(netX: readonly number[], netY: readonly number[]): Set<string> {
  const out = new Set<string>();
  for (let j = 0; j < netY.length; j++) {
    for (let i = 0; i + 1 < netX.length; i++) out.add(`${i}/${j}#${i + 1}/${j}`);
  }
  for (let i = 0; i < netX.length; i++) {
    for (let j = 0; j + 1 < netY.length; j++) out.add(`${i}/${j}#${i}/${j + 1}`);
  }
  return out;
}

/** 一开间的定位几何（局部原点在两柱中点、台明面） */
export interface DecorBayGeom {
  bayId: string;
  /** 中点（Blender 系，z = 0 = 台明面） */
  center: [number, number, number];
  /** Blender Rz：局部 +X 指向开间另一端 */
  rotZ: number;
  /** 柱轴线间距 */
  axisLength: number;
  /** 净面宽 = 轴线间距 − 柱径 */
  clearWidth: number;
  /** 柱径 / 斗口（尺寸链的缩放基准） */
  pd: number;
  dk: number;
  /**
   * 装修是否需要绕竖轴翻 180°：装修几何一律建在局部 +Y 面（门钉/铺首所在面），
   * 若该面朝柱网中心则翻转，使「外面」背离中心（南边朝南、北边朝北、东西类推）。
   */
  outwardFlip: boolean;
}

/** 由柱对 ID 计算开间几何；非法 / 柱网越界返回 null */
export function decorBayGeom(
  b: BData,
  netX: readonly number[],
  netY: readonly number[],
  bayId: string,
): DecorBayGeom | null {
  const pair = parseDecorBay(bayId);
  if (!pair) return null;
  const [[ax, ay], [bx, by]] = pair;
  if (ax >= netX.length || bx >= netX.length || ay >= netY.length || by >= netY.length) {
    return null;
  }
  const x0 = netX[ax];
  const y0 = netY[ay];
  const x1 = netX[bx];
  const y1 = netY[by];
  const axisLength = Math.hypot(x1 - x0, y1 - y0);
  if (axisLength < 1e-6) return null;
  const center: [number, number, number] = [(x0 + x1) / 2, (y0 + y1) / 2, 0];
  const rotZ = Math.atan2(y1 - y0, x1 - x0);

  // 柱网几何中心（柱轴线外包络的中点）
  const cx = (netX[0] + netX[netX.length - 1]) / 2;
  const cy = (netY[0] + netY[netY.length - 1]) / 2;
  const dx = center[0] - cx;
  const dy = center[1] - cy;
  // 装修局部 +Y 面经开间 rotZ 旋转后的建筑平面法向 = (−sin rotZ, cos rotZ)。
  // 与「开间中心相对柱网中心的方位」点积 <0 表示外面朝中心，需翻 180° 使其背离中心。
  const outwardFlip = -Math.sin(rotZ) * dx + Math.cos(rotZ) * dy < 0;

  return {
    bayId,
    center,
    rotZ,
    axisLength,
    clearWidth: Math.max(0, axisLength - b.pillar_diameter),
    pd: b.pillar_diameter,
    dk: b.DK,
    outwardFlip,
  };
}
