/**
 * 斗栱尺寸（严格取资产自定义属性，不用清式常规推导）
 * ---------------------------------------------------------------------------
 * 事实来源
 *  · `docs/data/assets/assets-index.json` —— acaAssets.blend 里 24 个斗栱对象的
 *    `dg_height` / `dgExtend` 自定义属性（`scripts/blender/aca_assets.py` 导出）
 *  · `docs/08-Q31翼角垄数闭合报告.md` §3 —— 同一建筑只换 `dg_style` 扫 0→5，
 *    `W − 大连檐长 − 21·DK` 与资产 `dgExtend` **逐位相符**（残差 0）
 *  · 黄金库 `三间悬山`：`dg_style=2, dg_scale=[0.8,0.8,0.8]`
 *    → `dg_height 0.5888 = 0.736×0.8`、`dg_extend 0.384 = 0.48×0.8`（已验证）
 *
 * 重要：这些值是**米**（基准 DK=0.08），乘 `dg_scale` 后才是本建筑的值。
 *       Blender 侧改 DK 时**不会**自动重算 `dg_gap`（照搬此行为，不修）。
 */

import type { BData } from './bdata';

/** 斗口基准：资产尺寸都是在 DK = 0.08 下量出来的 */
export const DK_BASE = 0.08;

export interface DougongSpec {
  style: number;
  name: string;
  /** 斗栱层高（米 @DK=0.08） */
  height: number;
  /** 出挑（米 @DK=0.08）；0 = 不设挑檐桁 */
  extend: number;
  /** 跳数，仅用于文档对照 */
  tiao: number;
}

/**
 * 六档斗栱（`data.py` 的 dg_style 枚举顺序）
 * height / extend 均为资产实测值，见 docs/05 §3 与 docs/08 §3
 */
export const DOUGONG_TABLE: readonly DougongSpec[] = [
  { style: 0, name: '一斗三升', height: 0.416, extend: 0.0, tiao: 0 },
  { style: 1, name: '斗口单昂', height: 0.576, extend: 0.24, tiao: 1 },
  { style: 2, name: '单翘单昂', height: 0.736, extend: 0.48, tiao: 2 },
  { style: 3, name: '斗口重昂', height: 0.736, extend: 0.48, tiao: 2 },
  { style: 4, name: '单翘重昂', height: 0.896, extend: 0.72, tiao: 3 },
  { style: 5, name: '宋-四铺作', height: 0.99, extend: 0.45, tiao: 2 },
];

export function dougongSpec(style: number): DougongSpec {
  return DOUGONG_TABLE[style] ?? DOUGONG_TABLE[2];
}

/**
 * 本建筑实际的斗栱层高 / 出挑（米）。
 *
 * 两档取值来源，优先级从高到低：
 *  1. `bData.dg_height` / `dg_extend` —— 黄金库里的真实快照，**直接采信**；
 *  2. 都没有时用 `DOUGONG_TABLE × dg_scale` 兜底（例如 UI 改 DK 后的重算）。
 *
 * 之所以不能一律用表 × 缩放：`dg_scale` 是三维缩放手柄，用户可能只调一个轴，
 * 而 Blender 端 `dg_height` 是独立写入的属性。
 */
export function resolveDougong(b: BData): {
  height: number;
  extend: number;
  hasTiaoyanheng: boolean;
} {
  const spec = dougongSpec(b.dg_style);
  const height = b.dg_height > 0 ? b.dg_height : spec.height * (b.dg_scale[2] || 1);
  const extend = b.dg_extend >= 0 ? b.dg_extend : spec.extend * (b.dg_scale[0] || 1);
  return { height, extend, hasTiaoyanheng: extend > 1e-9 };
}

/**
 * UI 改 `dg_style` 后**必须**回写的派生量。
 *
 * `dg_height` / `dg_extend` 在 Blender 端是独立写入的自定义属性，换档时**不会**重算
 * （照搬该行为，见 bdata.ts 头注）。但网页侧没有「重新生成」这一步，
 * 只把 dg_style 改掉就会得到「斗栱按新档、桁按旧档」的错位：
 *
 *   单体默认 DK=0.08、dg_scale=0.8、dg_height=0.5888（= 0.736×0.8，单翘单昂）
 *   换成 一斗三升（表高 0.416）→ 桁少降 0.256 m，挑檐桁 / 正心桁整排浮在枋顶之上；
 *   换成 单翘重昂（表高 0.896）→ 反过来压进枋里 0.128 m。
 *
 * 因此只在下拉**改档**时按 `DOUGONG_TABLE × dg_scale` 回写一次；
 * 黄金库里带快照的建筑照旧走 `resolveDougong` 的第一优先级。
 */
export function derivedDougongSize(b: { dg_style: number; dg_scale: [number, number, number] }) {
  const spec = dougongSpec(b.dg_style);
  return {
    dg_height: spec.height * (b.dg_scale[2] || 1),
    dg_extend: spec.extend * (b.dg_scale[0] || 1),
  };
}

/**
 * 斗栱攒当（米）。
 * 实测 `= 11 × DK`（三间悬山 DK=0.064 → 0.704；九间庑殿 DK=0.08 → 0.88）。
 * Blender 端不随 DK 重算，若 bData 已有值则照用。
 */
export function resolveDougongGap(b: BData): number {
  if (b.dg_gap > 1e-9) return b.dg_gap;
  return 11 * b.DK;
}

/** 平板枋高 = 2 DK（const.PINGBANFANG_H） */
export const PINGBANFANG_H_DK = 2;

/** 无斗栱时屋顶层的固定抬升 = 4.8 DK（docs/04 §1，buildBeam.py:39-55 明文） */
export const NO_DG_LIFT_DK = 4.8;

/**
 * 屋顶层原点（**梁架 / 椽望 / 瓦作三层内所有标高都相对它**）
 *
 *   origin = platform_height + pillar_height
 *          + ( use_dg ? dg_height + (use_pingbanfang ? 2·DK : 0) : 4.8·DK )
 *
 * 依据：docs/04 §1（S1，112 个样本实测；两次踩坑记录见该节）
 */
export function roofOrigin(b: BData): number {
  const dg = resolveDougong(b);
  const dgLift = b.use_dg
    ? dg.height + (b.use_pingbanfang ? PINGBANFANG_H_DK * b.DK : 0)
    : NO_DG_LIFT_DK * b.DK;
  return b.platform_height + b.pillar_height + dgLift;
}

/**
 * 正心桁相对 origin 的标高差
 *
 *   正心桁 z = origin + (2 + k_e/2)·DK ，其中 k_e·DK = dg_extend
 *
 * 即「正心桁比挑檐桁高半个出跳」。六档实测残差 0（docs/04 §3 S3）。
 * k_e = 0（一斗三升）时没有挑檐桁，正心桁落到 origin + 2DK。
 */
export function zhengxinHengZ(b: BData): number {
  const dg = resolveDougong(b);
  return 2 * b.DK + dg.extend / 2;
}

/** 挑檐桁相对 origin 的标高差 = 2 DK（docs/04 §2 S2） */
export function tiaoyanHengZ(b: BData): number {
  return 2 * b.DK;
}
