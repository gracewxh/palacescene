/**
 * 水体雕刻会话：点击「河流 / 人工湖」菜单后自动切到地形雕刻工具，
 * 由用户下压雕刻出河道或湖盆；完成时按雕刻前后高度差生成水面掩码与自动水位。
 * 已完成水体可「继续雕刻」：继承上一次掩码与水位，叠加本次雕刻结果。
 *
 * 这里的高度完全来自用户雕刻的地形，不使用任何程序随机数高度场。
 */
import { create } from 'zustand';
import { useWaterStore } from '../pascalWater/waterStore';
import { useUiStore } from '../ui/uiStore';

// 地形网格固定 129×129（TERRAIN_SEG=128）；此处用字面量避免与 terrainBuilder 形成模块初始化环
export const SCULPT_CELLS = 129 * 129;
/** 下挖超过 8 cm 视为河道内部 */
const SCULPT_DELTA = 0.08;
/** 自动水位比雕刻前河道地面均值略低，使水留在挖出的凹槽中 */
const WATER_MARGIN = 0.25;
/** 卵石向岸上延伸的渐隐带（米） */
const PEBBLE_BAND = 0.45;
/** 湿地向岸上延伸的渐隐带（米）：比河流卵石带更宽，形成泥滩与苔藓过渡 */
const WETLAND_BAND = 1.15;

export type SculptKind = 'river' | 'pool';

function sstep(a: number, b: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

function countMask(mask: Uint8Array): number {
  let n = 0;
  for (let i = 0; i < mask.length; i += 1) if (mask[i]! > 2) n += 1;
  return n;
}

export interface SculptResult {
  carvedCells: number;
  autoWaterLevel: number | null;
  waterLevel: number | null;
  mask: Uint8Array;
}

/** 由雕刻前基线与当前地形计算自动水位、雕刻区域与卵石掩码 */
export function computeSculpt(
  baseline: ArrayLike<number>,
  current: ArrayLike<number>,
  waterLevelOffset: number,
  inheritedAutoWaterLevel?: number | null,
  band: number = PEBBLE_BAND,
): SculptResult {
  const n = Math.min(baseline.length, current.length, SCULPT_CELLS);
  const delta = new Float32Array(n);
  let sumBase = 0;
  let carved = 0;
  for (let i = 0; i < n; i += 1) {
    const d = baseline[i]! - current[i]!;
    delta[i] = d;
    if (d > SCULPT_DELTA) {
      sumBase += baseline[i]!;
      carved += 1;
    }
  }
  const mask = new Uint8Array(n);
  if (carved === 0) {
    return {
      carvedCells: 0,
      autoWaterLevel: inheritedAutoWaterLevel ?? null,
      waterLevel: inheritedAutoWaterLevel === undefined || inheritedAutoWaterLevel === null
        ? null : inheritedAutoWaterLevel + waterLevelOffset,
      mask,
    };
  }

  const autoWaterLevel = inheritedAutoWaterLevel ?? sumBase / carved - WATER_MARGIN;
  const waterLevel = autoWaterLevel + waterLevelOffset;
  for (let i = 0; i < n; i += 1) {
    const d = delta[i]!;
    if (d <= SCULPT_DELTA) continue;
    // 仅水下与近岸铺岸带材质，水位以上 band 米渐隐
    const falloff = 1 - sstep(waterLevel, waterLevel + band, current[i]!);
    if (falloff <= 0) continue;
    mask[i] = Math.round(Math.min(1, d / 1.2) * falloff * 255);
  }
  return { carvedCells: carved, autoWaterLevel, waterLevel, mask };
}

/** 继承上一次掩码并叠加本次雕刻；本轮被填平的区域清除旧掩码 */
export function mergeSculptMask(
  inherited: Uint8Array,
  added: Uint8Array,
  baseline: ArrayLike<number>,
  current: ArrayLike<number>,
): Uint8Array {
  const out = new Uint8Array(SCULPT_CELLS);
  for (let i = 0; i < SCULPT_CELLS; i += 1) {
    if (current[i]! > baseline[i]! + SCULPT_DELTA) continue;
    out[i] = Math.max(inherited[i] ?? 0, added[i] ?? 0);
  }
  return out;
}

export function encodeMask(mask: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < mask.length; i += 0x8000) {
    bin += String.fromCharCode(...mask.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

export function decodeMask(b64: string, expected = SCULPT_CELLS): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(expected);
  for (let i = 0; i < Math.min(bin.length, expected); i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

export interface RiverSculptState {
  active: boolean;
  kind: SculptKind;
  baseline: Float32Array | null;
  /** 续雕目标河流 id；null 表示新建河流 */
  targetRiverId: string | null;
  /** 续雕目标人工湖 id；null 表示新建人工湖 */
  targetPoolId: string | null;
  /** 续雕继承的岸带 / 水面掩码 */
  inheritedMask: Uint8Array | null;
  waterLevelOffset: number;
  autoWaterLevel: number | null;
  carvedCells: number;
  start: (targetId?: string, kind?: SculptKind) => void;
  cancel: () => void;
  refresh: () => void;
  setWaterLevelOffset: (v: number) => void;
  finish: () => string | null;
}

const IDLE = {
  active: false,
  kind: 'river' as SculptKind,
  baseline: null,
  targetRiverId: null,
  targetPoolId: null,
  inheritedMask: null,
  waterLevelOffset: 0,
  autoWaterLevel: null,
  carvedCells: 0,
};

export const useRiverSculptStore = create<RiverSculptState>((set, get) => ({
  ...IDLE,
  start: (targetId, kind = 'river') => {
    const st = useWaterStore.getState();
    const river = targetId && kind === 'river'
      ? st.rivers.find((r) => r.id === targetId && r.origin === 'sculpt')
      : undefined;
    const pool = targetId && kind === 'pool'
      ? st.pools.find((p) => p.id === targetId && p.origin === 'sculpt')
      : undefined;
    if (targetId && !river && !pool) return;
    const target = river ?? pool;
    if (target) {
      // 续雕：以进入会话时的地形为基线，继承上一次掩码与水位
      const cur = st.terrainHeights;
      const inheritedMask = target.sculptMaskB64 ? decodeMask(target.sculptMaskB64) : null;
      set({
        active: true,
        kind,
        baseline: cur ? Float32Array.from(cur) : null,
        targetRiverId: river?.id ?? null,
        targetPoolId: pool?.id ?? null,
        inheritedMask,
        waterLevelOffset: target.waterLevelOffset ?? 0,
        autoWaterLevel: target.autoWaterLevel ?? null,
        carvedCells: inheritedMask ? countMask(inheritedMask) : 0,
      });
      return;
    }
    const src = st.baseTerrainHeights ?? st.terrainHeights;
    set({
      ...IDLE,
      active: true,
      kind,
      baseline: src ? Float32Array.from(src) : null,
    });
  },
  cancel: () => set(IDLE),
  refresh: () => {
    const { active, kind, baseline, waterLevelOffset, inheritedMask, autoWaterLevel } = get();
    if (!active || !baseline) return;
    const cur = useWaterStore.getState().terrainHeights;
    if (!cur) return;
    const band = kind === 'pool' ? WETLAND_BAND : PEBBLE_BAND;
    const r = computeSculpt(baseline, cur, waterLevelOffset, autoWaterLevel, band);
    const mask = inheritedMask ? mergeSculptMask(inheritedMask, r.mask, baseline, cur) : r.mask;
    set({ autoWaterLevel: r.autoWaterLevel, carvedCells: countMask(mask) });
  },
  setWaterLevelOffset: (v) => {
    set({ waterLevelOffset: v });
    get().refresh();
  },
  finish: () => {
    const {
      active, kind, baseline, waterLevelOffset, inheritedMask, autoWaterLevel,
      targetRiverId, targetPoolId,
    } = get();
    if (!active || !baseline) return null;
    const cur = useWaterStore.getState().terrainHeights;
    if (!cur) return null;
    const band = kind === 'pool' ? WETLAND_BAND : PEBBLE_BAND;
    const r = computeSculpt(baseline, cur, waterLevelOffset, autoWaterLevel, band);
    const mask = inheritedMask ? mergeSculptMask(inheritedMask, r.mask, baseline, cur) : r.mask;
    const carvedCells = countMask(mask);
    if (carvedCells < 4 || r.autoWaterLevel === null) {
      useUiStore.getState().showToast(kind === 'pool'
        ? '请先用地形下压笔刷挖出湖盆，再点「完成湖泊」'
        : '请先用地形下压笔刷挖出河道，再点「完成河流」');
      return null;
    }
    const store = useWaterStore.getState();
    let id: string | null = null;
    if (kind === 'pool') {
      id = targetPoolId;
      if (id) {
        store.updatePool(id, {
          sculptMaskB64: encodeMask(mask),
          autoWaterLevel: r.autoWaterLevel,
          waterLevelOffset,
        });
      } else {
        id = store.addSculptPool({
          sculptMaskB64: encodeMask(mask),
          autoWaterLevel: r.autoWaterLevel,
          waterLevelOffset,
        });
      }
    } else {
      id = targetRiverId;
      if (id) {
        store.updateRiver(id, {
          sculptMaskB64: encodeMask(mask),
          autoWaterLevel: r.autoWaterLevel,
          waterLevelOffset,
        });
      } else {
        id = store.addSculptRiver({
          sculptMaskB64: encodeMask(mask),
          autoWaterLevel: r.autoWaterLevel,
          waterLevelOffset,
        });
      }
    }
    set(IDLE);
    return id;
  },
}));
