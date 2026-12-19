/**
 * 柱间枋（`dataFang.getFangData` 的额枋族）
 * ---------------------------------------------------------------------------
 * 来源：`buildFloor.py:504-505` → `__genFang`（额枋 / 由额垫板 / 小额枋 /
 * 霸王拳 / 穿插枋 / 金枋），golden 见 `docs/data/golden2/samples/*.json`
 * 的 `dataFang.getFangData`（30 样本，最多 94 件）。
 *
 * ## 三类构件（额枋族）自上而下
 *
 *   额枋 efang        高 6DK  厚 4.8DK   顶 = 柱顶
 *   由额垫板 youedianban 高 2DK  厚 1DK     紧贴额枋底
 *   小额枋 efang_small 高 4DK  厚 3.2DK   垫板之下（`use_smallfang` 时才有）
 *
 * 三者 1:1 同 `fangID`，所以规则只算一次，另两件按高度偏移派生。
 * **额枋顶 = 该边两根柱的实际柱顶**（不是 `b.pillar_height`）—— 有廊步时金柱
 * 升高，金柱之间的额枋要跟着升（三间悬山实测：檐柱边 3.751 / 金柱边 4.2118）。
 *
 * ## 哪条边有枋（golden 反推）
 *
 * 柱网相邻柱对构成"边"，按边所在的**圈层**分派：
 *
 *   · 4 坡（庑殿/歇山/腰檐/盝顶）圈层 = min(i, nx−1−i, j, ny−1−j)
 *   · 2 坡（悬山/硬山/卷棚族）只看进深：min(j, ny−1−j)
 *
 *   圈层 0 = 檐圈，1 = 金圈最外，≥2 = 内部。
 *
 * | 边 | 判据 | 归属 |
 * |---|---|---|
 * | x 向 @ 檐排 | 圈层 0 | 额枋 |
 * | x 向 @ 金外排 | 圈层 1（4 坡有廊时去掉最外一间＝山面廊） | 额枋 |
 * | x 向 @ 内部排 | 圈层 ≥2 | 金枋 |
 * | y 向 @ 檐列 | 圈层 0 | 额枋 |
 * | y 向 @ 金外列 | 两端都在金圈内 | 额枋 |
 * | y 向 @ 内部列 | 圈层 ≥2 | 金枋 |
 *
 * 2 坡的 x 边界列是山墙（源港口径里山墙柱属金柱层），它们的 y 向边全部做额枋。
 *
 * ## 尚未覆盖
 *
 * 霸王拳（`bawangquan`，4 角 × 2 向）与金枋（`jinfang`，受梁架裁剪影响）
 * 在 `getBawangquanData` / `getJinfangData` 里单独处理，见 docs/46。
 */

import type { BData } from './bdata';
import { getPillarHeightAt, pillarIdSet } from './pillar';
import { getLiftRatio, purlinStepCount, stepSpans } from './purlin';

/** 额枋高 6 DK（`const.EFANG_LARGE_H`） */
export const EFANG_H_DK = 6;
/** 额枋厚 4.8 DK（`const.EFANG_LARGE_Y`） */
export const EFANG_Y_DK = 4.8;
/** 小额枋高 4 DK（`const.EFANG_SMALL_H`） */
export const EFANG_SMALL_H_DK = 4;
/** 小额枋厚 3.2 DK（`const.EFANG_SMALL_Y`） */
export const EFANG_SMALL_Y_DK = 3.2;
/** 由额垫板高 2 DK（`const.BOARD_YOUE_H`） */
export const BOARD_YOUE_H_DK = 2;
/** 由额垫板厚 1 DK（`const.BOARD_YOUE_Y`） */
export const BOARD_YOUE_Y_DK = 1;

export type EfangKind = 'efang' | 'youedianban' | 'efang_small';

/**
 * 彩画档位（`texture.__setFangMat`，texture.py:834）
 *
 * 额枋材质 asset `Paint.Fang.Big` / `Paint.Fang.Small` 各有 **8 个槽**：
 *   0 XL / 1 L / 2 M / 3 S + 4 异色 XL / 5 异色 L / 6 异色 M / 7 异色 S
 * 图尺寸分别是 2912 / 1600 / 1200 / 900 × 228 —— 宽高比正好等于「该档开间长度 ÷ 枋高」，
 * 所以 **一根枋铺满一整幅**（图里自带左右箍头），不是按长度重复平铺。
 *
 * 选档：`fangLength` 与 `1.8 / 2.8 / 5 × dkScale` 比（dkScale = DK/0.08）；
 * 正/异色：开间序号 `roomIndex`（= 该边起点柱的 i 或 j）与
 * `int((rooms+1)/2)%2` 同奇偶则用异色（次间），否则正色（明间）。
 */
export type FangTexKey = 'xl' | 'l' | 'm' | 's';

/** 一档彩画：档位 + 是否异色 */
export interface FangSlot {
  tex: FangTexKey;
  alt: boolean;
}

/** `const.DEFAULT_DK`（texture.py:873 的 dkScale 基准） */
export const DEFAULT_DK = 0.08;

/** 按源码规则选彩画槽（`__setFangMat`） */
export function fangSlotOf(b: BData, e: NetEdge, span: number): FangSlot {
  const dkScale = b.DK / DEFAULT_DK;
  const roomIndex = e.axis === 0 ? e.i : e.j;
  const rooms = e.axis === 0 ? b.x_rooms : b.y_rooms;
  const n = Math.trunc((rooms + 1) / 2) % 2;
  let tex: FangTexKey = 'xl';
  if (span < 1.8 * dkScale) tex = 's';
  else if (span < 2.8 * dkScale) tex = 'm';
  else if (span < 5 * dkScale) tex = 'l';
  return { tex, alt: roomIndex % 2 === n };
}

export interface FangItem {
  type: EfangKind;
  location: [number, number, number];
  rotation: [number, number, number];
  dimensions: [number, number, number];
  fangID: string;
  pillarHeight: number;
  fangLength: number;
  /** 彩画档位（`youedianban` 用公母草，固定档，字段不用） */
  slot?: FangSlot;
}

/**
 * 4 坡顶 —— **按 `buildFloor.py` 的判据**：`(ROOF_LUDING, ROOF_WUDIAN, ROOF_XIESHAN,
 * ROOF_XIESHAN_JUANPENG)` = {5, 1, 2, 8}。
 *
 * ⚠️ 别和 `dg-layout.FOUR_SLOPE`（{1,2,5,8,9}）混：那套是斗栱出梢的口径，含平坐 9；
 * 而 buildFloor 里所有四坡判据都**不含 9**、且**含歇山卷棚 8**。写成 {1,2,5,9}
 * 会让楼阁的平坐实例按四坡跳过山面金枋（楼阁A 少 2 条），歇山卷棚反而少做。
 */
const FOUR_SLOPE = new Set([1, 2, 5, 8]);

/**
 * 一条柱间的边。
 * `axis === 0` → 沿 x（`i → i+1`，`j` 固定）；`axis === 1` → 沿 y（`j → j+1`，`i` 固定）。
 */
export interface NetEdge {
  axis: 0 | 1;
  i: number;
  j: number;
  id: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** 枚举柱网所有相邻柱对（与 `__genFang` 的遍历顺序一致：先 x 向逐排，再 y 向逐列） */
export function netEdges(netX: number[], netY: number[]): NetEdge[] {
  const out: NetEdge[] = [];
  for (let j = 0; j < netY.length; j++) {
    for (let i = 0; i + 1 < netX.length; i++) {
      out.push({
        axis: 0,
        i,
        j,
        id: `${i}/${j}#${i + 1}/${j}`,
        x0: netX[i],
        y0: netY[j],
        x1: netX[i + 1],
        y1: netY[j],
      });
    }
  }
  for (let i = 0; i < netX.length; i++) {
    for (let j = 0; j + 1 < netY.length; j++) {
      out.push({
        axis: 1,
        i,
        j,
        id: `${i}/${j}#${i}/${j + 1}`,
        x0: netX[i],
        y0: netY[j],
        x1: netX[i],
        y1: netY[j + 1],
      });
    }
  }
  return out;
}

/** 这条边是否做额枋（规则见文件头） */
export function isEfangEdge(b: BData, e: NetEdge, nx: number, ny: number): boolean {
  const four = FOUR_SLOPE.has(b.roof_style);
  if (e.axis === 0) {
    const ringJ = Math.min(e.j, ny - 1 - e.j);
    if (ringJ === 0) return true;
    if (ringJ === 1) {
      // 4 坡：金外排最外一间是山面（撒头/廊），不做额枋
      if (four && (e.i === 0 || e.i === nx - 2)) return false;
      return true;
    }
    return false;
  }
  const ringI = Math.min(e.i, nx - 1 - e.i);
  if (!four) return ringI === 0;
  if (ringI === 0) return true;
  if (ringI === 1) return e.j >= 1 && e.j + 1 <= ny - 2;
  return false;
}

/**
 * 额枋族数据（`dataFang.getFangData` 中的 efang / youedianban / efang_small）
 *
 * @param b     该子建筑的 bdata
 * @param netX  扩展柱网 X（含廊）
 * @param netY  扩展柱网 Y（含廊）
 */
export function getEfangData(b: BData, netX: number[], netY: number[]): FangItem[] {
  const nx = netX.length;
  const ny = netY.length;
  if (nx < 2 || ny < 2) return [];

  const dk = b.DK;
  const n = purlinStepCount(b);
  const lift0 = getLiftRatio(b, n, stepSpans(b, n))[0] ?? 0.5;

  const hE = EFANG_H_DK * dk;
  const hBoard = BOARD_YOUE_H_DK * dk;
  const hSmall = EFANG_SMALL_H_DK * dk;
  const out: FangItem[] = [];

  for (const e of netEdges(netX, netY)) {
    if (!isEfangEdge(b, e, nx, ny)) continue;
    const span = e.axis === 0 ? Math.abs(e.x1 - e.x0) : Math.abs(e.y1 - e.y0);
    if (span < 1e-6) continue;
    // 枋顶取两端柱高的**较小值**（= 檐柱那一端）—— 源码把「檐柱↔金柱」的枋
    // 落在檐柱顶上；三间悬山山面实测 3.751（檐柱顶），不是金柱顶 4.2118
    const hA = getPillarHeightAt(b, e.i, e.j, netY, lift0);
    const hB =
      e.axis === 0
        ? getPillarHeightAt(b, e.i + 1, e.j, netY, lift0)
        : getPillarHeightAt(b, e.i, e.j + 1, netY, lift0);
    const top = Math.min(hA, hB);
    const cx = (e.x0 + e.x1) / 2;
    const cy = (e.y0 + e.y1) / 2;
    // 朝向：枋面法线朝外（南面 rot 0、北面 π；西面 −π/2、东面 +π/2）
    const rot: [number, number, number] =
      e.axis === 0 ? [0, 0, cy > 0 ? Math.PI : 0] : [0, 0, cx > 0 ? Math.PI / 2 : -Math.PI / 2];

    // 额枋：顶 = 柱顶 − 0.001（源码固定偏移，golden 四个样本实测同一常数）
    out.push({
      type: 'efang',
      location: [cx, cy, top - 0.001 - hE / 2],
      rotation: rot,
      dimensions: [span, EFANG_Y_DK * dk, hE],
      fangID: e.id,
      pillarHeight: top,
      fangLength: span,
      slot: fangSlotOf(b, e, span),
    });
    if (!b.use_smallfang) continue;
    // 由额垫板：location 是**相对额枋中心**的偏移（golden 语义）
    out.push({
      type: 'youedianban',
      location: [0, 0, -(hE / 2 + hBoard / 2)],
      rotation: [0, 0, 0],
      dimensions: [span, BOARD_YOUE_Y_DK * dk, hBoard],
      fangID: e.id,
      pillarHeight: top,
      fangLength: span,
    });
    // 小额枋：垫板之下（同样相对额枋中心）
    out.push({
      type: 'efang_small',
      location: [0, 0, -(hE / 2 + hBoard + hSmall / 2)],
      rotation: [0, 0, 0],
      dimensions: [span, EFANG_SMALL_Y_DK * dk, hSmall],
      fangID: e.id,
      pillarHeight: top,
      fangLength: span,
      slot: fangSlotOf(b, e, span),
    });
  }
  return out;
}

/* ============================================================================
 * 霸王拳（`buildFloor.__buildFangBWQ` → `__drawBWQ`，buildFloor.py:168-249）
 * ==========================================================================*/

/** 檐柱径 6DK（`const.PILLAR_D_EAVE`）——霸王拳的尺度基准，不是 `b.pillar_diameter` */
export const PILLAR_D_EAVE_DK = 6;
/** 霸王拳长 1D / 厚 0.5D / 高 0.8D（`const.BAWANGQUAN_L/Y/H`，马炳坚 P163） */
export const BAWANGQUAN_L_D = 1;
export const BAWANGQUAN_Y_D = 0.5;
export const BAWANGQUAN_H_D = 0.8;

export interface BawangquanItem {
  type: 'bawangquan';
  fangID: string;
  /** 相对所属额枋中心的偏移（golden 的 `location` 就是父对象局部坐标） */
  locLocal: [number, number, number];
  /** 绝对位置（柱脚系），渲染用 */
  location: [number, number, number];
  /** 绝对朝向 = 额枋 rotZ + 霸王拳 rotZ */
  rotation: [number, number, number];
  dimensions: [number, number, number];
  /** 相对额枋中心沿枋长方向的偏移（golden 字段） */
  bwqX: number;
  /** 霸王拳自身朝向（golden 字段） */
  rotZ: number;
}

/**
 * 霸王拳数据（4 个平面角上、沿两条檐面各一件，共 8 件；单开间小建筑一枋两头）
 *
 * 判据（`__buildFangBWQ`）：把额枋两端柱号相加成 `"x/x'/y/y'"`，
 * 命中四个角对应的四个和值才做：左向（bwqX = −L/2，rotZ = π）与
 * 右向（bwqX = +L/2，rotZ = 0）。
 *
 * 三类建筑整体不做（`buildFloor.py:852-864`）：重檐层 / 平坐层（避免与合角吻冲突）、
 * 仿宋（paint_style 1/3）、硬山族（roof_style 4/7）。
 */
export function getBawangquanData(b: BData, netX: number[], netY: number[]): BawangquanItem[] {
  const nx = netX.length;
  const ny = netY.length;
  if (nx < 2 || ny < 2) return [];
  if (b.combo_type === 'combo_double_eave' || b.combo_type === 'combo_pingzuo') return [];
  // 仿宋（paint_style 1 / 3）不做霸王拳
  if (b.paint_style === 1 || b.paint_style === 3) return [];
  if (b.roof_style === 4 || b.roof_style === 7) return [];

  const dk = b.DK;
  const pd = PILLAR_D_EAVE_DK * dk;
  const xtop = nx - 1;
  const ytop = ny - 1;
  const left = new Set([
    '1/0',
    `${xtop * 2}/1`,
    `${xtop * 2 - 1}/${ytop * 2}`,
    `0/${ytop * 2 - 1}`,
  ]);
  const right = new Set([
    `${xtop * 2 - 1}/0`,
    `${xtop * 2}/${ytop * 2 - 1}`,
    `1/${ytop * 2}`,
    '0/1',
  ]);

  const out: BawangquanItem[] = [];

  for (const f of getEfangData(b, netX, netY)) {
    if (f.type !== 'efang') continue;
    const [i0, j0, i1, j1] = parseEdge(f.fangID);
    const sum = `${i0 + i1}/${j0 + j1}`;
    const isLeft = left.has(sum);
    const isRight = right.has(sum);
    if (!isLeft && !isRight) continue;

    const half = f.fangLength / 2;
    const zLocal = (EFANG_H_DK * dk) / 2;
    // 额枋朝向（golden 的 rotation[2]），霸王拳朝向 = 父朝向 + rotZ
    const fangRot = f.rotation[2];
    const cos = Math.cos(fangRot);
    const sin = Math.sin(fangRot);
    const push = (side: -1 | 1) => {
      // golden 实测 bwqX 恒等于 ±L/2：源码那行「按实际柱径补半个差量」的
      // `(pillar_diameter − 6DK)/2` 在 pyd 里没生效（0.88 而非 0.865），以 golden 为准
      const bwqX = side * half;
      const rotZ = side < 0 ? Math.PI : 0;
      out.push({
        type: 'bawangquan',
        fangID: f.fangID,
        locLocal: [bwqX, 0, zLocal],
        location: [f.location[0] + bwqX * cos, f.location[1] + bwqX * sin, f.location[2] + zLocal],
        rotation: [0, 0, fangRot + rotZ],
        dimensions: [BAWANGQUAN_L_D * pd, BAWANGQUAN_Y_D * pd, BAWANGQUAN_H_D * pd],
        bwqX,
        rotZ,
      });
    };
    // 单开间小建筑的角枋同时命中左右两条判据 → 同一根枋两头各一件（源码注释明说）
    if (isLeft) push(-1);
    if (isRight) push(1);
  }
  return out;
}

/* ============================================================================
 * 金枋（`buildFloor.__buildJinFang`，buildFloor.py:551-690）
 * ==========================================================================*/

/** 金枋高 3.6DK / 厚 3DK（`const.HENGFANG_H/Y`），源码再各减 0.01 以免与桁打架 */
export const HENGFANG_H_DK = 3.6;
export const HENGFANG_Y_DK = 3;
const HENGFANG_SHRINK = 0.01;

export interface JinfangItem {
  type: 'jinfang';
  /** 柱对 id：`"x/y#x'/y'"`（与 golden 的 fangID 同格式） */
  fangID: string;
  location: [number, number, number];
  rotation: [number, number, number];
  dimensions: [number, number, number];
  startPoint: [number, number, number];
  endPoint: [number, number, number];
  pillarHeight: number;
}

/**
 * 金枋数据（金柱之间的枋，在柱头）
 *
 * 判据（`__buildJinFang`）：
 *   · 横向（x 向）：4 坡顶跳过 `px ∈ {0, x_rooms−1, x_rooms}`，2 坡只跳 `x_rooms`；
 *     且 `py ∉ {0, 1, y_rooms−1, y_rooms}`（只在纯内圈柱之间做）
 *   · 纵向（y 向）：4 坡跳过 `px ∈ {0, 1, x_rooms−1, x_rooms}`，2 坡只跳 `0/x_rooms`；
 *     且 `py ∉ {0, y_rooms−1, y_rooms}`
 *   · 重檐上檐：前后檐与 4 坡两山的廊间用金枋代替穿插枋，连向里侧相邻柱
 *
 * 柱存在性以 `pillar_net` 为准（`pillarIdSet`）。
 */
export function getJinfangData(b: BData, netX: number[], netY: number[]): JinfangItem[] {
  const nx = netX.length;
  const ny = netY.length;
  if (nx < 2 || ny < 2) return [];

  const dk = b.DK;
  const exist = pillarIdSet(b, netX, netY);
  if (!exist.size) return [];

  const n = purlinStepCount(b);
  const lift0 = getLiftRatio(b, n, stepSpans(b, n))[0] ?? 0.5;
  const four = FOUR_SLOPE.has(b.roof_style);

  const xr = b.x_rooms;
  const yr = b.y_rooms;
  const skipXPlain = new Set([xr]);
  const skipXFour = new Set([0, xr - 1, xr]);
  const skipXPlain2 = new Set([0, xr]);
  const skipXFour2 = new Set([0, 1, xr - 1, xr]);
  const skipY1 = new Set([0, 1, yr - 1, yr]);
  const skipY2 = new Set([0, yr - 1, yr]);

  const pairs: Array<[string, string]> = [];
  const add = (a: string, c: string) => {
    if (exist.has(a) && exist.has(c)) pairs.push([a, c]);
  };

  for (const id of exist) {
    const [px, py] = id.split('/').map(Number);
    // 横向金枋（仅内金柱之间）
    const skipX = four ? skipXFour : skipXPlain;
    if (!skipX.has(px) && !skipY1.has(py)) add(id, `${px + 1}/${py}`);
    // 纵向金枋
    const skipX2 = four ? skipXFour2 : skipXPlain2;
    if (!skipX2.has(px) && !skipY2.has(py)) add(id, `${px}/${py + 1}`);
  }

  // 重檐上檐：金枋代替穿插枋
  if (b.use_double_eave && b.combo_type === 'combo_double_eave') {
    for (const id of exist) {
      const [px, py] = id.split('/').map(Number);
      if ((py === 0 || py === yr) && px !== 0 && px !== xr) {
        add(id, netY[py] > 0 ? `${px}/${py - 1}` : `${px}/${py + 1}`);
      }
      if (four && (px === 0 || px === xr) && py !== 0 && py !== yr) {
        add(id, netX[px] > 0 ? `${px - 1}/${py}` : `${px + 1}/${py}`);
      }
    }
  }

  const out: JinfangItem[] = [];
  for (const [a, c] of pairs) {
    const [ax, ay] = a.split('/').map(Number);
    const [cx, cy] = c.split('/').map(Number);
    const ha = getPillarHeightAt(b, ax, ay, netY, lift0);
    const hc = getPillarHeightAt(b, cx, cy, netY, lift0);
    const h = Math.min(ha, hc);
    const z = h - (HENGFANG_H_DK * dk) / 2;
    const p0: [number, number, number] = [netX[ax], netY[ay], z];
    const p1: [number, number, number] = [netX[cx], netY[cy], z];
    const dx = p1[0] - p0[0];
    const dy = p1[1] - p0[1];
    const len = Math.hypot(dx, dy);
    if (len < 1e-9) continue;
    out.push({
      type: 'jinfang',
      fangID: `${a}#${c}`,
      location: [(p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2, z],
      rotation: [0, 0, Math.atan2(dy, dx)],
      dimensions: [len, HENGFANG_Y_DK * dk - HENGFANG_SHRINK, HENGFANG_H_DK * dk - HENGFANG_SHRINK],
      startPoint: p0,
      endPoint: p1,
      pillarHeight: h,
    });
  }
  return out;
}

/** `"i/j#i'/j'"` → 四个整数 */
function parseEdge(id: string): [number, number, number, number] {
  const [h, t] = id.split('#');
  const [i0, j0] = h.split('/').map(Number);
  const [i1, j1] = t.split('/').map(Number);
  return [i0, j0, i1, j1];
}
