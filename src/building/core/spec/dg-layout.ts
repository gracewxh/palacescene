/**
 * 斗栱层布置（平板枋 + 角科 / 柱头科 / 平身科）
 * ---------------------------------------------------------------------------
 * 规则来源：`ACA-Builder-main/buildDougong.py`
 *   · 根节点标高   `__addDougongRoot:31-36`   z = platform_height + pillar_height
 *   · 平板枋       `__buildPingbanFang:48-143`
 *   · 角科         `__buildDougong:452-484`
 *   · 柱头科       `__buildDougong:486-575`
 *   · 平身科       `__buildDougong:577-693`
 *
 * 本层只出「一朵在哪儿、朝哪、镜像哪侧」，不碰几何。
 *
 * 三处与源码一致、但看起来像 bug 的行为，**故意照搬**：
 *  1. 柱头科摆在 `net_y[0]` 再镜像 Y，平身科摆在 `net_y[-1]` 再镜像 Y ——
 *     两侧外圈柱列对称后落点一致，不需要「修正」成同一个起点。
 *  2. 攒当 `dg_gap` 小于 11 斗口时，源码把 bData 改成 11 斗口（`buildDougong.py:580-581`）。
 *     这里只在**计算时**取 max，不回写 bData —— 回写会让 UI 与数据层互相打架。
 *  3. 四坡顶两山柱头科的挑尖梁长度取 `|net_x[1]−net_x[0]| − PD/4`，
 *     即「第一间面阔」而不是进深 —— 源码 `564` 行就是这么写的。
 */

import type { BData } from './bdata';
import { netXList, netYList } from './floor';
import { PINGBANFANG_H_DK, resolveDougongGap } from './dougong';

/**
 * 有角科、且两山也做柱头科 + 平身科的屋顶类型。
 *
 * 源码分支集合（`const.py:111-119` 的字符串枚举）：
 *   '1' 庑殿 / '2' 歇山 / '5' 盝顶 / '8' 歇山卷棚 / '9' 平坐
 *
 * 注意：本项目 `bdata.ts` 的 `ROOF_STYLE` 对 5 / 9 的命名与源码相反
 * （项目把 5 叫「重檐下层顶」、9 叫「盝顶」，源码 5 是盝顶、9 是平坐）。
 * 但**数字集合完全一致**，斗栱分支只关心集合，所以按数字判断，不受命名影响。
 */
export const FOUR_SLOPE = new Set([1, 2, 5, 8, 9]);

/** 平板枋宽 3.5 DK（`const.py:161-162`）；高 2 DK 见 `dougong.ts` 的 PINGBANFANG_H_DK */
export const PINGBANFANG_W_DK = 3.5;

export type DgKind = 'corner' | 'pillar' | 'fillgap';

export interface DgPlacement {
  /** 调试用唯一标识，如 `fillgap.front.1.3`（间号.第 m 攒） */
  id: string;
  kind: DgKind;
  /** 斗栱中心（Blender x,y；z 统一取 layout.baseZ） */
  x: number;
  y: number;
  /** 绕 Z 轴转角（弧度），对应源码 `rotation_euler.z` */
  rz: number;
  /**
   * 渲染 yaw 覆盖（八边形补间斗栱用）：常规矩形建筑由 `dgYaw` 按 rx/rz 推，
   * 环形建筑每边朝向不同，直接给最终 three Y 转角 `π/2 − atan2(y,x)`。
   */
  yaw?: number;
  /**
   * 源码用 Mirror modifier 镜像到另一侧。这里已展开成**两个** placement，
   * 这两个字段只做标注（几何上斗栱左右对称，不需要真的镜像）。
   */
  mirrorX: boolean;
  mirrorY: boolean;
  /**
   * 柱头科挑尖梁的伸出长度（米，从柱心量到梁尾）。廊间 = 廊步 − PD/4，
   * 通檐 = y_total/2。源码靠 `dgPillarGN.Length` 逐朵拉伸，这里渲染层
   * 按这个值把柱头科资产里的梁尾顶点推到位（`Stage.tsx` 的 stretchTiaojian）。
   */
  tail: number;
  /** 平身科异色：true 用第二套配色资产（源码 `dgFillSource` 分支） */
  alt: boolean;
}

export interface PingbanfangItem {
  /** 中心（相对斗栱根节点，Blender x,y,z） */
  cx: number;
  cy: number;
  cz: number;
  /** 未旋转时的长（沿 x） */
  lx: number;
  /** 宽（沿 y）= 3.5 DK */
  lw: number;
  /** 高 = 2 DK */
  lh: number;
  /** 绕 Z 转角：檐面 0，山面 π/2 */
  rz: number;
  mirrorX: boolean;
  mirrorY: boolean;
  /**
   * 两坡顶（悬山/硬山/卷棚）山面平板枋要裁到 `|y| ≤ cutHalf`，
   * 免得伸出山墙。源码 `buildDougong.py:118-139` 的 bisect。
   * undefined = 不裁。
   */
  cutHalf?: number;
}

export interface DougongLayout {
  /** 斗栱底面相对柱顶（斗栱根节点）的标高：有平板枋时为 2 DK，否则 0 */
  baseZ: number;
  pingbanfang: PingbanfangItem[];
  items: DgPlacement[];
}

const EMPTY: DougongLayout = { baseZ: 0, pingbanfang: [], items: [] };

/**
 * 实际用的攒当（米）——**源码强制 ≥ 11 斗口**（buildDougong.py）。
 *
 * 斗栱排布与栱垫板分块必须用同一个值：栱垫板按 `⌊间宽/攒当⌋` 等分、
 * 每块居中于两攒之间（`__setDgBoard`），拿 `dg_gap` 原值和排布对不上就会错位。
 */
export function layoutGap(b: BData): number {
  return Math.max(resolveDougongGap(b), 11 * b.DK);
}

export function getDougongLayout(b: BData): DougongLayout {
  if (!b.use_dg) return EMPTY;

  const netX = netXList(b);
  const netY = netYList(b);
  if (netX.length < 2 || netY.length < 2) return EMPTY;

  const dk = b.DK;
  const pd = b.pillar_diameter;
  const xFirst = netX[0];
  const xLast = netX[netX.length - 1];
  const yFirst = netY[0];
  const yLast = netY[netY.length - 1];
  const xTotal = xLast - xFirst;
  const yTotal = Math.abs(yLast - yFirst);

  const fourSlope = FOUR_SLOPE.has(b.roof_style);
  const baseZ = b.use_pingbanfang ? PINGBANFANG_H_DK * dk : 0;

  // 攒当：源码强制 ≥ 11 斗口
  const gap = layoutGap(b);

  const items: DgPlacement[] = [];

  // ── 1. 角科（仅四坡顶，四角各一，逐角转 90°） ──────────────────────
  if (fourSlope) {
    const corners: [number, number][] = [
      [xLast, yFirst],
      [xLast, yLast],
      [xFirst, yLast],
      [xFirst, yFirst],
    ];
    corners.forEach(([x, y], n) => {
      items.push({
        id: `corner.${n}`,
        kind: 'corner',
        x,
        y,
        rz: (n * Math.PI) / 2,
        mirrorX: false,
        mirrorY: false,
        tail: 0,
        alt: false,
      });
    });
  }

  // ── 2. 柱头科 ──────────────────────────────────────────────────────
  // 挑尖梁：廊间取「廊步 − PD/4」，否则通檐半深（buildDougong.py:502-513）
  const tailFront = b.use_hallway ? Math.abs(netY[1] - netY[0]) - pd / 4 : yTotal / 2;
  // 前后檐：四坡顶跳过两角（角上有角科），两坡顶做到最后一个柱头
  const pillarFrom = fourSlope ? 1 : 0;
  const pillarTo = fourSlope ? netX.length - 2 : netX.length - 1;
  for (let n = pillarFrom; n <= pillarTo; n++) {
    for (const [suffix, x, y] of [
      ['a', netX[n], yFirst],
      ['b', netX[n], -yFirst],
    ] as const) {
      items.push({
        id: `pillar.front.${n}.${suffix}`,
        kind: 'pillar',
        x,
        y,
        rz: 0,
        mirrorX: false,
        mirrorY: true,
        tail: tailFront,
        alt: false,
      });
    }
  }
  // 两山柱头科（四坡顶）：跳过两端角柱，转角 90°
  if (fourSlope) {
    const tailSide = Math.abs(netX[1] - netX[0]) - pd / 4;
    for (let n = 0; n < netY.length - 2; n++) {
      for (const [suffix, x, y] of [
        ['a', xLast, netY[n + 1]],
        ['b', -xLast, netY[n + 1]],
      ] as const) {
        items.push({
          id: `pillar.side.${n}.${suffix}`,
          kind: 'pillar',
          x,
          y,
          rz: Math.PI / 2,
          mirrorX: true,
          mirrorY: false,
          tail: tailSide,
          alt: false,
        });
      }
    }
  }

  // ── 3. 平身科 ──────────────────────────────────────────────────────
  // 每间：攒数 = floor((间宽 + 0.001) / 攒当)，实际摆 count-1 朵
  // （首尾两朵位置留给柱头科 / 角科）
  const pushFillgap = (
    n: number,
    _span: number,
    count: number,
    at: (m: number) => [number, number],
    axis: 'front' | 'side',
  ) => {
    for (let m = 1; m < count; m++) {
      // 异色：奇数攒用另一套配色；若攒当数为奇数，中线右侧再翻回来
      // （源码 buildDougong.py:606-621，效果是绿|蓝|绿|【蓝|蓝】|绿|蓝|绿）
      let alt = m % 2 === 1;
      if (count % 2 !== 0 && m >= count / 2) alt = !alt;
      for (const [suffix, k] of [
        ['a', 1],
        ['b', -1],
      ] as const) {
        const [x, y] = at(m);
        items.push({
          id: `fillgap.${axis}.${n}.${m}.${suffix}`,
          kind: 'fillgap',
          x: axis === 'front' ? x : k * x,
          y: axis === 'front' ? k * y : y,
          rz: axis === 'front' ? Math.PI : (3 * Math.PI) / 2,
          mirrorX: axis === 'side',
          mirrorY: axis === 'front',
          tail: 0,
          alt,
        });
      }
    }
  };

  // 前后檐
  for (let n = 0; n < netX.length - 1; n++) {
    const w = Math.abs(netX[n + 1] - netX[n]);
    const count = Math.floor((w + 0.001) / gap);
    if (count === 0) continue;
    const span = w / count;
    pushFillgap(n, span, count, (m) => [netX[n] + span * m, yLast], 'front');
  }
  // 两山（四坡顶）
  if (fourSlope) {
    for (let n = 0; n < netY.length - 1; n++) {
      const w = Math.abs(netY[n + 1] - netY[n]);
      const count = Math.floor((w + 0.001) / gap);
      if (count === 0) continue;
      const span = w / count;
      pushFillgap(n, span, count, (m) => [xFirst, netY[n] + span * m], 'side');
    }
  }

  // ── 4. 平板枋 ──────────────────────────────────────────────────────
  // 贯穿整栋，不按间断开（源码 `__buildPingbanFang` 注释）
  // 两端各出柱径（pillar_diameter × 2 是「两端合计」，源码 :63）
  const ext = pd * 2;
  const lw = PINGBANFANG_W_DK * dk;
  const lh = PINGBANFANG_H_DK * dk;
  const pingbanfang: PingbanfangItem[] = [
    {
      cx: 0,
      cy: yFirst,
      cz: lh / 2,
      lx: xTotal + ext,
      lw,
      lh,
      rz: 0,
      mirrorX: false,
      mirrorY: true,
    },
    {
      cx: xFirst,
      cy: 0,
      cz: lh / 2,
      lx: yTotal + ext,
      lw,
      lh,
      rz: Math.PI / 2,
      mirrorX: true,
      mirrorY: false,
      // 两坡顶：山面平板枋裁到内圈柱位；四坡顶不裁
      cutHalf: fourSlope ? undefined : Math.abs(netY[1]),
    },
  ];

  return { baseZ, pingbanfang, items };
}

/** 斗栱层根节点标高（柱顶）：platform_height + pillar_height */
export function dougongRootZ(b: BData): number {
  return b.platform_height + b.pillar_height;
}
