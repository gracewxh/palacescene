/**
 * 踏跺（台基前台阶）—— 复刻 `buildPlatform.py:276-700` 的尺寸链
 * ---------------------------------------------------------------------------
 * 交互与原版一致（`operators.py:296-325` / `buildPlatform.addStep:826-906`）：
 * **先选两根相邻的檐柱，再在柱间加踏跺**，数据落在 `bData.step_list`：
 *
 *   step_list = "1/0#2/0,2/0#3/0,"        // 每项 = 一对相邻柱位 ID
 *
 * 柱位 ID 就是柱网索引 `x/y`（x: 0..x_rooms，y: 0..y_rooms），与 `pillarID`
 * 同一套编号。合法性判据也与源码相同：
 *   · 两柱必须**相邻**（|Δx|+|Δy| = 1）
 *   · 必须在**外檐线**上（y=0 / y=y_rooms / x=0 / x=x_rooms），否则无方向
 *   · 同一位置只允许一座（`pFrom#pTo` 与 `pTo#pFrom` 视为同一座）
 *
 * 面板上的「踏跺位置 / 分布」下拉是**批量填充器**：改动时按整排重写
 * `step_list`；逐间点选后 `step_side` 变成 `custom`，下拉不再覆盖。
 *
 * ## 尺寸事实（全部来自源码，非拟合）
 *
 *   STEP_RATIO    = 2      踏跺进深 = 2 × 台明高（const.py:127）
 *   STEP_HEIGHT   = 0.16   每级踏步高上限（const.py:129，刘大可 P418）
 *   GROUND_BORDER = 0.05   土衬露明（const.py:133）
 *   BEVEL_HIGH    = 0.02   倒角（const.py:324）
 *   阶条石宽      = platform_extend − pillar_diameter，上限 14.4 DK（:475-480）
 *
 * ## 与源码的两处简化（已核，视觉等价）
 *
 * 1. 源码用 addCube + bisect 把垂带裁成三角（`pStart=(0,D/2,H/2)`），
 *    这里直接按三角棱柱构造，剖面斜率取「台明顶边缘 → 前缘地面」= (H−GB)/D，
 *    与象眼石斜面（斜率 (H−0.16−GB)/(D−0.32)）相差 1e-3 量级，拼成一条连续斜边。
 * 2. 源码「三连踏跺」用前后相邻关系决定垂带是否对齐柱中线；这里等价的判据是
 *    `step_width === 1` —— 此时垂带正落在柱中线，每间一座自然连做。
 */

import type { BData, StepSide, StepSpan } from './bdata';

export const STEP_RATIO = 2;
export const STEP_HEIGHT = 0.16;
export const STEP_GROUND_BORDER = 0.05;
export const STEP_BEVEL = 0.02;
/** 阶条石宽上限 = PLATFORM_EXTEND × PILLAR_D_EAVE（DK） */
export const STEP_STONE_EXT = 2.4 * 6;

/** 轴对齐盒体（台阶）：局部 Blender 轴序，(z=0) 是地面 */
export interface StepBox {
  /** 几何中心 [x, y, z] */
  loc: [number, number, number];
  /** [dx, dy, dz] */
  size: [number, number, number];
}

/**
 * 三角棱柱（垂带 / 象眼石）：剖面定义在 (y, z) 平面，沿 x 挤出。
 * `cx` 是棱柱中心 x，`width` 是挤出宽度。
 */
export interface StepPrism {
  cx: number;
  width: number;
  pts: [number, number][];
}

export interface StepUnit {
  /** 柱对 ID，如 `1/0#2/0` */
  id: string;
  /** 踏跺中心（Blender 轴序；z=0 为地面） */
  center: [number, number, number];
  dir: 'S' | 'N' | 'E' | 'W';
  /** three.js 绕 Y 的 yaw（Blender Rz 换轴后取负） */
  yaw: number;
  /** 开间净宽（未缩放） */
  bayWidth: number;
  /** 踏跺进深 = 2 × 台明高 */
  depth: number;
  height: number;
  boxes: StepBox[];
  prisms: StepPrism[];
}

const SIDES_OF: Record<Exclude<StepSide, 'none' | 'custom'>, StepUnit['dir'][]> = {
  front: ['S'],
  front_back: ['S', 'N'],
  east_west: ['E', 'W'],
  all: ['S', 'N', 'E', 'W'],
};

/** 阶条石宽：`pe − pd`，负值归零，上限 14.4 DK（buildPlatform.py:475-480） */
export function stepStoneWidth(b: BData): number {
  let sw = b.platform_extend - b.pillar_diameter;
  if (sw < 0) sw = 0;
  const max = STEP_STONE_EXT * b.DK;
  return sw > max ? max : sw;
}

/** 柱对 ID 规范化：按 (x, y) 字典序，小端在前（与源码的 stepID_alt 去重一致） */
export function normalizeStepId(a: string, c: string): string {
  const [ax, ay] = a.split('/').map(Number);
  const [cx, cy] = c.split('/').map(Number);
  const before = ax < cx || (ax === cx && ay < cy);
  return before ? `${a}#${c}` : `${c}#${a}`;
}

/** 解析 `step_list`；同时容忍 ACA 的尾逗号与重复项 */
export function parseStepList(list: string): [string, string][] {
  const out: [string, string][] = [];
  const seen = new Set<string>();
  for (const raw of (list || '').split(',')) {
    const item = raw.trim();
    if (!item) continue;
    const [a, c] = item.split('#');
    if (!a || !c) continue;
    const key = normalizeStepId(a, c);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(key.split('#') as [string, string]);
  }
  return out;
}

/**
 * 判断柱对能落成哪一向的踏跺（源码 `buildPlatform.py:407-427`）。
 * 返回 null 表示：不在外檐线上 / 不相邻 / 索引越界 —— 都生成不了。
 */
export function stepDirOf(
  a: string,
  c: string,
  xRooms: number,
  yRooms: number,
): StepUnit['dir'] | null {
  const pa = a.split('/').map(Number);
  const pc = c.split('/').map(Number);
  if (pa.length !== 2 || pc.length !== 2) return null;
  const [ax, ay] = pa;
  const [cx, cy] = pc;
  if (![ax, ay, cx, cy].every((v) => Number.isInteger(v))) return null;
  if (ax < 0 || ay < 0 || cx < 0 || cy < 0) return null;
  if (ax > xRooms || cx > xRooms || ay > yRooms || cy > yRooms) return null;
  // 必须相邻
  if (Math.abs(ax - cx) + Math.abs(ay - cy) !== 1) return null;
  // 同一檐线，且必须是外檐（内檐没有"外面"可以下台阶）
  if (ay === cy) {
    if (ay === 0) return 'S';
    if (ay === yRooms) return 'N';
    return null;
  }
  if (ax === cx) {
    if (ax === 0) return 'W';
    if (ax === xRooms) return 'E';
    return null;
  }
  return null;
}

/**
 * 批量生成 `step_list`（面板下拉）。
 * `custom` 不改表，返回原值 —— 逐间点选的表由 add/remove 维护。
 */
export function buildStepList(
  b: BData,
  netX: number[],
  netY: number[],
  side: StepSide = b.step_side as StepSide,
  span: StepSpan = b.step_span as StepSpan,
): string {
  const dirs = SIDES_OF[side as Exclude<StepSide, 'none' | 'custom'>];
  if (!dirs) return side === 'custom' ? b.step_list : '';
  const xRooms = netX.length - 1;
  const yRooms = netY.length - 1;
  const pick = (bays: number) =>
    span === 'each' ? Array.from({ length: bays }, (_, i) => i) : [Math.floor((bays - 1) / 2)];

  const ids: string[] = [];
  for (const dir of dirs) {
    if (dir === 'S' || dir === 'N') {
      const y = dir === 'S' ? 0 : yRooms;
      for (const i of pick(xRooms)) ids.push(`${i}/${y}#${i + 1}/${y}`);
    } else {
      const x = dir === 'W' ? 0 : xRooms;
      for (const i of pick(yRooms)) ids.push(`${x}/${i}#${x}/${i + 1}`);
    }
  }
  return ids.length ? ids.join(',') + ',' : '';
}

/**
 * 反推下拉档位：当前 `step_list` 与哪一组「位置 + 分布」的批量结果一致。
 * 都不一致（逐间点选、或删掉了其中几座）→ `custom`。
 */
export function matchStepSide(b: BData, netX: number[], netY: number[]): StepSide {
  const cur = parseStepList(b.step_list)
    .map(([a, c]) => normalizeStepId(a, c))
    .sort()
    .join(',');
  if (!cur) return 'none';
  const sides: StepSide[] = ['front', 'front_back', 'east_west', 'all'];
  const spans: StepSpan[] = ['center', 'each'];
  for (const side of sides) {
    for (const span of spans) {
      const gen = parseStepList(buildStepList(b, netX, netY, side, span))
        .map(([a, c]) => normalizeStepId(a, c))
        .sort()
        .join(',');
      if (gen && gen === cur) return side;
    }
  }
  return 'custom';
}

/** 在 `step_list` 上增删一座踏跺（点选交互）：已存在则删，不存在则加 */
export function toggleStepId(list: string, a: string, c: string): string {
  const key = normalizeStepId(a, c);
  const items = parseStepList(list).map(([p, q]) => normalizeStepId(p, q));
  const i = items.indexOf(key);
  if (i >= 0) items.splice(i, 1);
  else items.push(key);
  return items.length ? items.join(',') + ',' : '';
}

/**
 * 裁掉非法/越界的踏跺项（改开间数后表里可能残留旧 ID）。
 * 判据与 `getStepData` 一致，避免"表里有一项但什么也不画"。
 */
export function pruneStepList(b: BData, netX: number[], netY: number[]): string {
  const xRooms = netX.length - 1;
  const yRooms = netY.length - 1;
  const items = parseStepList(b.step_list)
    .filter(([a, c]) => stepDirOf(a, c, xRooms, yRooms) !== null)
    .map(([a, c]) => normalizeStepId(a, c));
  return items.length ? items.join(',') + ',' : '';
}

/**
 * 生成全部踏跺。
 *
 * @param netX 该实例的扩展柱网 X（升序、对称，来自 getFloorGrid）
 * @param netY 同 Y
 */
export function getStepData(b: BData, netX: number[], netY: number[]): StepUnit[] {
  const ph = b.platform_height;
  if (!ph || ph <= 0) return [];
  const pairs = parseStepList(b.step_list);
  if (!pairs.length) return [];

  const pe = b.platform_extend;
  const sw = stepStoneWidth(b);
  const D = ph * STEP_RATIO;
  const count = Math.max(1, Math.round(ph / STEP_HEIGHT));
  const stepH = (ph - STEP_GROUND_BORDER) / count;
  const stepD = D / count;
  const bevel = STEP_BEVEL;
  const ratio = Math.min(1, Math.max(0.3, b.step_width || 1));

  const xRooms = netX.length - 1;
  const yRooms = netY.length - 1;
  const xTotal = netX[xRooms] - netX[0];
  const yTotal = netY[yRooms] - netY[0];

  const out: StepUnit[] = [];

  for (const [a, c] of pairs) {
    const dir = stepDirOf(a, c, xRooms, yRooms);
    if (!dir) continue;
    const [ax, ay] = a.split('/').map(Number);
    const [cx, cy] = c.split('/').map(Number);

    // 开间净宽（两柱中距）
    const pitch =
      dir === 'S' || dir === 'N' ? Math.abs(netX[cx] - netX[ax]) : Math.abs(netY[cy] - netY[ay]);

    /**
     * 不连做时（width<1）踏跺做在柱边线内侧：先扣一条阶条石宽，再乘缩放
     * （buildPlatform.py:539-543）。下限保证踏步仍有净宽。
     */
    const pWidth = ratio < 1 ? Math.max(sw + 0.06, (pitch - sw) * ratio) : pitch;
    const stepW = Math.max(0.06, pWidth - sw);

    const boxes: StepBox[] = [];
    for (let i = 0; i < count; i++) {
      /**
       * 源码每级是一块薄板（厚 stepH）向上 array（buildPlatform.py:660-690），
       * 板下是空的 —— 正面看不出来，低角度看会露出缝隙。
       * 这里改为「从地面砌到该级踏面」的实心块：踏面标高与源码完全一致
       * （top = GB + stepH×(i+1)），外形轮廓不变，只是把空腔填实。
       */
      const top = STEP_GROUND_BORDER + stepH * (i + 1);
      boxes.push({
        // 源码从前往后 array：中心 y = −D/2 + stepD×(1.5+i)
        loc: [0, -D / 2 + stepD * (1.5 + i), top / 2],
        size: [stepW, stepD + bevel * 2, top],
      });
    }

    const prisms: StepPrism[] = [];
    if (sw > 0) {
      const zBase = STEP_GROUND_BORDER;
      /** 垂带：台明顶边缘 → 前缘地面的一条斜边（宽 = 阶条石宽） */
      const chuidai: [number, number][] = [
        [D / 2, zBase],
        [D / 2, ph],
        [-D / 2, zBase],
      ];
      /**
       * 象眼石：台阶两侧下方的三角填心。
       * 源码尺寸 `(sw, D − 0.32, H − GB − 0.16)`，中心 y=0.16 ⟹ 沿 y 从
       * `−D/2+0.32` 到 `D/2`，顶面 `H−0.16`。
       */
      const xiangyan: [number, number][] = [
        [D / 2, zBase],
        [D / 2, ph - STEP_HEIGHT],
        [-D / 2 + STEP_HEIGHT * STEP_RATIO, zBase],
      ];
      for (const sx of [-1, 1]) {
        prisms.push({ cx: (sx * pWidth) / 2, width: sw, pts: chuidai });
        // 内缩 4mm，避免与垂带共面 z-fighting
        prisms.push({
          cx: (sx * pWidth) / 2,
          width: Math.max(0.01, sw - 0.004),
          pts: xiangyan,
        });
      }
    }

    // 朝向 → 中心 + yaw（局部 +y 永远指向台明内侧，与源码 stepProxy 一致）
    let center: [number, number, number];
    let yaw: number;
    if (dir === 'S' || dir === 'N') {
      const sign = dir === 'S' ? -1 : 1;
      center = [(netX[ax] + netX[cx]) / 2, sign * (yTotal / 2 + pe + D / 2), 0];
      yaw = dir === 'S' ? 0 : Math.PI;
    } else {
      const sign = dir === 'E' ? 1 : -1;
      center = [sign * (xTotal / 2 + pe + D / 2), (netY[ay] + netY[cy]) / 2, 0];
      // 东：Rz(90°) → yaw −π/2；西：Rz(270°) → yaw +π/2
      yaw = dir === 'E' ? -Math.PI / 2 : Math.PI / 2;
    }

    out.push({
      id: normalizeStepId(a, c),
      center,
      dir,
      yaw,
      bayWidth: pitch,
      depth: D,
      height: ph,
      boxes,
      prisms,
    });
  }

  return out;
}
