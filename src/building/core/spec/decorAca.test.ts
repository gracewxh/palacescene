/**
 * ACA 装修尺寸链单测：逐项核对源码公式，防止几何层回退到近似值
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_BDATA } from './bdata';
import {
  ACA,
  acaFrame,
  acaGeshanData,
  acaKankuang,
  acaWall,
  acaRailing,
  acaMainDoorLeaf,
  type AcaDecorParams,
} from './decorAca';

const P: AcaDecorParams = {
  wall_span: 0,
  wall_bevel: 0,
  doorFrame_width_per: 1,
  topwin_height: 0,
  door_num: 2,
  door_ding_num: 5,
  gap_num: 5,
  gap: 0,
};

const AXIS = 2.64; // NET_X[1]→NET_X[2]

describe('ACA 模数与框高', () => {
  it('装修模数 pd = 6*DK，与实际柱径分开', () => {
    const f = acaFrame(DEFAULT_BDATA, AXIS, 'maindoor', P);
    expect(f.pd).toBeCloseTo(6 * DEFAULT_BDATA.DK, 9);
    expect(f.pillarD).toBeCloseTo(DEFAULT_BDATA.pillar_diameter, 9);
  });

  it('框高 = 柱高 − 大额枋 − 小额枋 − 垫板（小额枋制）', () => {
    const f = acaFrame(DEFAULT_BDATA, AXIS, 'maindoor', P);
    const expected =
      DEFAULT_BDATA.pillar_height -
      (ACA.EFANG_LARGE_H + ACA.EFANG_SMALL_H + ACA.BOARD_YOUE_H) * DEFAULT_BDATA.DK;
    expect(f.frameHeight).toBeCloseTo(expected, 9);
  });

  it('不使用小额枋时只扣大额枋', () => {
    const f = acaFrame({ ...DEFAULT_BDATA, use_smallfang: false }, AXIS, 'maindoor', P);
    expect(f.frameHeight).toBeCloseTo(
      DEFAULT_BDATA.pillar_height - ACA.EFANG_LARGE_H * DEFAULT_BDATA.DK,
      9,
    );
  });

  it('门口高度扣横披窗与走马板', () => {
    const base = acaFrame(DEFAULT_BDATA, AXIS, 'maindoor', P);
    const withTop = acaFrame(DEFAULT_BDATA, AXIS, 'maindoor', { ...P, topwin_height: 0.4 });
    const withSpan = acaFrame(DEFAULT_BDATA, AXIS, 'maindoor', { ...P, wall_span: 0.5 });
    expect(base.doorHeight - withTop.doorHeight).toBeCloseTo(0.4 + ACA.KAN_MID_HEIGHT * base.pd, 9);
    expect(base.doorHeight - withSpan.doorHeight).toBeCloseTo(0.5, 9);
    expect(withSpan.bUseTopBoard).toBe(true);
  });
});

describe('隔扇二~六抹部件序列', () => {
  const H = 2.0;
  const W = 0.6;
  const PD = 6 * DEFAULT_BDATA.DK;

  it('二抹（无槛墙）：抹头 / 扇心 / 抹头 + 两边梃 + 门轴', () => {
    const { parts } = acaGeshanData(PD, W, H, 2, false);
    const names = parts.map((p) => p.part);
    expect(names.filter((n) => n === '抹头')).toHaveLength(2);
    expect(names.filter((n) => n === '扇心')).toHaveLength(1);
    expect(names.filter((n) => n === '裙板')).toHaveLength(0);
    expect(names.filter((n) => n === '边梃')).toHaveLength(2);
    expect(names.filter((n) => n === '门轴')).toHaveLength(1);
    // 二抹扇心满做：高 = H − 2*border
    const heart = parts.find((p) => p.part === '扇心')!;
    expect(heart.dim[2]).toBeCloseTo(H - 2 * ACA.BORDER_WIDTH * PD, 9);
  });

  it('四抹（无槛墙）：扇心与裙板之间插入绦环', () => {
    const { parts } = acaGeshanData(PD, W, H, 4, false);
    const names = parts.map((p) => p.part);
    expect(names).toContain('绦环');
    expect(names).toContain('裙板');
    // 绦环厚 = 1/3 边梃厚，高 = 2*边梃宽
    const ring = parts.find((p) => p.part === '绦环')!;
    expect(ring.dim[1]).toBeCloseTo((ACA.BORDER_DEPTH * PD) / 3, 9);
    expect(ring.dim[2]).toBeCloseTo(2 * ACA.BORDER_WIDTH * PD, 9);
  });

  it('六抹：顶部多一组抹头+绦环', () => {
    const { parts } = acaGeshanData(PD, W, H, 6, false);
    const names = parts.map((p) => p.part);
    expect(names.slice(0, 2)).toEqual(['抹头', '绦环']);
    // 六抹扇心高 = H*0.6 − 4*border
    const heart = parts.find((p) => p.part === '扇心')!;
    expect(heart.dim[2]).toBeCloseTo(H * 0.6 - 4 * ACA.BORDER_WIDTH * PD, 9);
  });

  it('槛窗（useKanwall）不做裙板，边梃只到窗台', () => {
    const { parts, windowsillZ } = acaGeshanData(PD, W, H, 5, true);
    expect(parts.some((p) => p.part === '裙板')).toBe(false);
    const bianting = parts.find((p) => p.part === '边梃')!;
    expect(bianting.dim[2]).toBeCloseTo(H / 2 - windowsillZ, 9);
  });
});

describe('槛框构件（buildDoor.__buildKanKuang）', () => {
  it('门口满做时不生成下抱框与余塞板', () => {
    const f = acaFrame(DEFAULT_BDATA, AXIS, 'maindoor', P);
    const boxes = acaKankuang({ frame: f, b: DEFAULT_BDATA, type: 'maindoor', p: P });
    expect(boxes.some((b) => b.name.startsWith('下抱框'))).toBe(false);
    expect(boxes.some((b) => b.name.startsWith('余塞板'))).toBe(false);
    expect(boxes.some((b) => b.name === '下槛')).toBe(true);
    expect(boxes.some((b) => b.name === '中槛')).toBe(true);
  });

  it('门口非满做时生成余塞板 + 腰枋 + 下抱框', () => {
    const q = { ...P, doorFrame_width_per: 0.6 };
    const f = acaFrame(DEFAULT_BDATA, AXIS, 'maindoor', q);
    const boxes = acaKankuang({ frame: f, b: DEFAULT_BDATA, type: 'maindoor', p: q });
    expect(boxes.some((b) => b.name.startsWith('余塞板'))).toBe(true);
    expect(boxes.some((b) => b.name.startsWith('腰枋'))).toBe(true);
    expect(boxes.some((b) => b.name.startsWith('下抱框'))).toBe(true);
  });

  it('横披窗参数产生上槛 / 迎风板 / 横披扇', () => {
    const q = { ...P, topwin_height: 0.4 };
    const f = acaFrame(DEFAULT_BDATA, AXIS, 'maindoor', q);
    const boxes = acaKankuang({ frame: f, b: DEFAULT_BDATA, type: 'maindoor', p: q });
    expect(boxes.some((b) => b.name === '上槛')).toBe(true);
    expect(boxes.some((b) => b.name === '迎风板')).toBe(true);
  });

  it('板门两扇生成 4 枚门簪（GLB 门簪资产）', () => {
    const f = acaFrame(DEFAULT_BDATA, AXIS, 'maindoor', P);
    const boxes = acaKankuang({ frame: f, b: DEFAULT_BDATA, type: 'maindoor', p: P });
    const pins = boxes.filter((b) => b.asset === 'pin');
    expect(pins).toHaveLength(4);
  });
});

describe('板门门钉方阵', () => {
  it('door_ding_num=N 生成 N×N 门钉', () => {
    const f = acaFrame(DEFAULT_BDATA, AXIS, 'maindoor', { ...P, door_ding_num: 5 });
    const leaf = acaMainDoorLeaf(f, { ...P, door_ding_num: 5 });
    const nails = leaf.filter((b) => b.asset === 'nail');
    expect(nails).toHaveLength(25);
  });

  it('door_ding_num=0 不做门钉', () => {
    const f = acaFrame(DEFAULT_BDATA, AXIS, 'maindoor', { ...P, door_ding_num: 0 });
    const leaf = acaMainDoorLeaf(f, { ...P, door_ding_num: 0 });
    expect(leaf.filter((b) => b.asset === 'nail')).toHaveLength(0);
  });

  it('四扇屏门不做门钉 / 铺首 / 门簪', () => {
    const q = { ...P, door_num: 4 };
    const f = acaFrame(DEFAULT_BDATA, AXIS, 'maindoor', q);
    const leaf = acaMainDoorLeaf(f, q);
    expect(leaf.filter((b) => b.asset === 'nail')).toHaveLength(0);
    expect(leaf.filter((b) => b.asset === 'knocker')).toHaveLength(0);
    const frame = acaKankuang({ frame: f, b: DEFAULT_BDATA, type: 'maindoor', p: q });
    expect(frame.filter((b) => b.asset === 'pin')).toHaveLength(0);
  });
});

describe('墙体走马板（__drawWall）', () => {
  it('走马板下皮贴墙顶、上皮到框顶', () => {
    const q = { ...P, wall_span: 0.5 };
    const f = acaFrame(DEFAULT_BDATA, AXIS, 'wall', q);
    const boxes = acaWall(DEFAULT_BDATA, f, q);
    const head = boxes.find((b) => b.name === '走马板')!;
    const wallH = f.frameHeight - q.wall_span;
    expect(head.loc[2]).toBeCloseTo(wallH + q.wall_span / 2, 9);
    // 上皮 = floor中心 + span/2 = frameHeight
    expect(head.loc[2] + head.dim[2] / 2).toBeCloseTo(f.frameHeight, 9);
  });

  it('墙厚用实际柱径 1.5 倍，不是 6*DK', () => {
    const f = acaFrame(DEFAULT_BDATA, AXIS, 'wall', P);
    const boxes = acaWall(DEFAULT_BDATA, f, P);
    const bottom = boxes.find((b) => b.name === '下碱')!;
    // 下碱厚 = 墙厚 + 2*退花碱
    expect(bottom.dim[1]).toBeCloseTo(
      ACA.WALL_DEPTH * DEFAULT_BDATA.pillar_diameter + ACA.WALL_SHRINK * 2,
      9,
    );
  });
});

describe('栏杆（__buildRailing）', () => {
  it('权衡尺固定 0.08，长度用净跨（扣柱径）', () => {
    const f = acaFrame(DEFAULT_BDATA, AXIS, 'railing', P);
    expect(f.clearWidth).toBeCloseTo(AXIS - DEFAULT_BDATA.pillar_diameter, 9);
    const boxes = acaRailing(f, P);
    const pillar = boxes.find((b) => b.asset === 'railingPillar')!;
    expect(pillar.dim[2]).toBeCloseTo(ACA.RAILING_PILLAR_H * ACA.DEFAULT_DK, 9);
  });

  it('从下到上累计：地栿高 = 1 斗口', () => {
    const f = acaFrame(DEFAULT_BDATA, AXIS, 'railing', P);
    const boxes = acaRailing(f, P);
    const difu = boxes.find((b) => b.name === '地栿')!;
    expect(difu.dim[2]).toBeCloseTo(ACA.RAILING_DIFU_H * ACA.DEFAULT_DK, 9);
    expect(difu.loc[2]).toBeCloseTo(difu.dim[2] / 2, 9);
  });

  it('开口栏杆产生左右两半', () => {
    const f = acaFrame(DEFAULT_BDATA, AXIS, 'railing', { ...P, gap: 0.4 });
    const boxes = acaRailing(f, { ...P, gap: 0.4 });
    expect(boxes.some((b) => b.name.endsWith('.R'))).toBe(true);
  });
});
