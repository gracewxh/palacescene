/**
 * ACA 装修尺寸链单测：逐项核对源码公式，防止几何层回退到近似值
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_BDATA } from './bdata';
import {
  ACA,
  WAN_LATTICE_UV_PERIOD,
  acaBench,
  acaFlipWindowSashes,
  acaFrame,
  acaGeshanData,
  acaGeshanLeaves,
  acaKankuang,
  acaKanqiang,
  acaWall,
  acaRailing,
  acaMainDoorLeaf,
  acaMainDoorLeafMetrics,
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

describe('隔扇门对齐 ACA 真实 GLB（硬山建筑导出件）', () => {
  const PD = 6 * DEFAULT_BDATA.DK;
  const W = 0.844;
  const H = 2.7448;

  it('抹头/绦环/裙板/边梃带 BEVEL_LOW 倒角；裙板/绦环板面外扩 0.02 压进框边', () => {
    const { parts } = acaGeshanData(PD, W, H, 5, false);
    for (const part of parts) {
      if (part.part === '门轴' || part.part === '扇心') expect(part.bevel).toBeUndefined();
      else expect(part.bevel, part.name).toBeCloseTo(ACA.BEVEL_LOW, 9);
    }
    const skirt = parts.find((p) => p.part === '裙板')!;
    const innerWidth = W - 2 * ACA.BORDER_WIDTH * PD;
    expect(skirt.dim[0]).toBeCloseTo(innerWidth + 0.02, 9);
    expect(skirt.dim[2]).toBeCloseTo(H * 0.4 - ACA.BORDER_WIDTH * PD * 8 + 0.02, 9);
  });

  it('门轴在扇框里侧（相对扇心 y = −0.096），直径 = 边梃宽 0.0768', () => {
    const { parts } = acaGeshanData(PD, W, H, 5, false);
    const hz = parts.find((p) => p.part === '门轴')!;
    expect(hz.loc[1]).toBeCloseTo(-((ACA.BORDER_DEPTH * PD) / 2 + ACA.MENZHOU_R * PD), 9);
    expect(hz.loc[1]).toBeCloseTo(-0.096, 6);
    expect(hz.dim[0]).toBeCloseTo(0.0768, 6);
    expect(hz.dim[2]).toBeCloseTo(3.1488, 4);
  });

  it('门枢（上楹/下楹，半六棱固定门轴）贴在下槛/中槛里侧（屋内面），不在外面', () => {
    const b = { ...DEFAULT_BDATA, pillar_height: 3.944, use_smallfang: false, platform_height: 0.8 };
    const p: AcaDecorParams = {
      wall_span: 0,
      wall_bevel: 0,
      doorFrame_width_per: 1,
      topwin_height: 0,
      door_num: 4,
      door_ding_num: 5,
      gap_num: 5,
      gap: 0,
    };
    const f = acaFrame(b, 4.224, 'geshan', p);
    const boxes = acaKankuang({ frame: f, b, type: 'geshan', p });
    const yin = boxes.filter((box) => box.name.startsWith('上楹.') || box.name.startsWith('下楹.'));
    expect(yin).toHaveLength(4);
    const kanInner = -(ACA.KAN_DOWN_DEPTH * f.pd) / 2; // 下槛/中槛里侧皮 = −0.0576
    for (const box of yin) {
      expect(box.hex).toBe('half');
      // 直径（最宽平边）贴槛里侧皮（loc.y = −0.3pd/2），弧顶朝屋里（−Y）凸出半深到 −0.16512
      expect(box.loc[1]).toBeCloseTo(kanInner, 9);
      expect(box.loc[1]).toBeCloseTo(-0.0576, 5);
      expect(box.loc[1] - box.dim[1] / 2).toBeCloseTo(
        -(ACA.KAN_DOWN_DEPTH * f.pd + ACA.MENYIN_DEPTH * f.pd) / 2,
        9,
      );
      expect(box.loc[1] - box.dim[1] / 2).toBeCloseTo(-0.16512, 5);
      // 门楹宽 1.12pd、半深 0.28pd、高 0.3pd
      expect(box.dim[0]).toBeCloseTo(ACA.MENYIN_WIDTH * f.pd, 9);
      expect(box.dim[1]).toBeCloseTo(ACA.MENYIN_DEPTH * f.pd, 9);
      expect(box.dim[2]).toBeCloseTo(ACA.MENYIN_HEIGHT * f.pd, 9);
    }
    // x 位置 = ±doorWidth/4（4 扇时 ±0.864），上下楹成对
    const xs = [...new Set(yin.map((box) => +box.loc[0].toFixed(4)))].sort((a, c) => a - c);
    expect(xs).toEqual([-0.864, 0.864]);
  });

  it('四扇排布与 ACA 一致：中心 ±0.5/±1.5 leafW，外对镜像方向与内对相反', () => {
    const b = { ...DEFAULT_BDATA, pillar_height: 3.648, use_smallfang: false, platform_height: 0.73 };
    const p = {
      wall_span: 0,
      wall_bevel: 0 as const,
      doorFrame_width_per: 1,
      topwin_height: 0,
      door_num: 4,
      door_ding_num: 5,
      gap_num: 5,
      gap: 0,
    };
    const f = acaFrame(b, 4.224, 'geshan', p);
    const leaves = acaGeshanLeaves(f, p);
    expect(leaves).toHaveLength(4);
    const leafW = 0.864;
    expect(leaves.map((l) => +l.x.toFixed(4))).toEqual([
      -0.5 * leafW,
      0.5 * leafW,
      -1.5 * leafW,
      1.5 * leafW,
    ]);
    expect(leaves.map((l) => l.flipped)).toEqual([false, true, true, false]);
    // 每扇宽 = geshanW（= leafW − GESHAN_GAP），与 ACA GLB 单扇 0.844 一致
    const leafMeshW = 0.844;
    expect(leafMeshW).toBeCloseTo(leafW - ACA.GESHAN_GAP, 9);
  });
});

describe('隔扇窗对齐 ACA 真实 GLB（三间悬山导出件）', () => {
  // 应用默认建筑（DEFAULT_BDATA：柱高 3.944、小额枋制、台明 0.8），次间开间 4.224
  const WPD = 6 * DEFAULT_BDATA.DK; // 0.384
  const P4: AcaDecorParams = { ...P, door_num: 4, gap_num: 5 };
  const f = acaFrame(DEFAULT_BDATA, 4.224, 'window', P4);

  it('槛框：风槛顶 1.06072、榻板 0.72472..0.86872、中槛底 2.984（与实测逐值一致）', () => {
    expect(f.frameHeight).toBeCloseTo(3.176, 6);
    expect(f.doorHeight).toBeCloseTo(2.6768, 6);
    expect(f.doorBottom).toBeCloseTo(1.06072, 6);
    expect(f.midDownZ).toBeCloseTo(2.984, 6);
    const boxes = acaKankuang({ frame: f, b: DEFAULT_BDATA, type: 'window', p: P4 });
    const get = (name: string) => boxes.find((box) => box.name === name)!;
    const wind = get('风槛');
    expect(wind.loc[2] + wind.dim[2] / 2).toBeCloseTo(1.06072, 6);
    expect(wind.dim[2]).toBeCloseTo(0.192, 6);
    expect(wind.mat).toBe('window'); // 窗台（风槛）朱漆红
    const taban = get('榻板');
    expect(taban.loc[2] - taban.dim[2] / 2).toBeCloseTo(0.72472, 6);
    expect(taban.loc[2] + taban.dim[2] / 2).toBeCloseTo(0.86872, 6);
    expect(taban.mat).toBe('window'); // 窗台（榻板）朱漆红
    const qiang = get('槛墙');
    expect(qiang.loc[2] - qiang.dim[2] / 2).toBeCloseTo(0, 5);
    expect(qiang.loc[2] + qiang.dim[2] / 2).toBeCloseTo(0.72472, 6);
    expect(qiang.mat).toBe('wallBottom'); // 槛墙为墙体石材，非红漆
    const mid = get('中槛');
    expect(mid.loc[2] - mid.dim[2] / 2).toBeCloseTo(2.984, 6);
    // 窗楹（半六棱）：下楹落在风槛段 0.86872..0.98392，上楹贴中槛段 3.0608..3.176
    const lower = boxes.filter((box) => box.name.startsWith('下楹.'));
    const upper = boxes.filter((box) => box.name.startsWith('上楹.'));
    expect(lower).toHaveLength(2);
    expect(upper).toHaveLength(2);
    for (const box of lower) {
      expect(box.loc[2] - box.dim[2] / 2).toBeCloseTo(0.86872, 5);
      expect(box.loc[2] + box.dim[2] / 2).toBeCloseTo(0.98392, 5);
      expect(Math.abs(box.loc[0])).toBeCloseTo(0.864, 5);
    }
    for (const box of upper) {
      expect(box.loc[2] - box.dim[2] / 2).toBeCloseTo(3.0608, 5);
      expect(box.loc[2] + box.dim[2] / 2).toBeCloseTo(3.176, 5);
    }
  });

  it('所有窗类窗台：风槛 / 榻板红漆（window），槛墙石材（wallBottom），三件均倒角 pd/24；支摘窗无风槛', () => {
    for (const type of ['window', 'barwindow'] as const) {
      const parts = acaKanqiang(0.384, 4.224, 1.06072, type);
      expect(parts.find((p) => p.name === '风槛')!.mat).toBe('window');
      expect(parts.find((p) => p.name === '榻板')!.mat).toBe('window');
      expect(parts.find((p) => p.name === '槛墙')!.mat).toBe('wallBottom');
      for (const name of ['风槛', '榻板', '槛墙']) {
        expect(parts.find((p) => p.name === name)!.bevel, name).toBeCloseTo(0.016, 6);
      }
    }
    const flip = acaKanqiang(0.384, 4.224, 1.06072, 'flipwindow');
    expect(flip.find((p) => p.name === '风槛')).toBeUndefined();
    expect(flip.find((p) => p.name === '榻板')!.mat).toBe('window');
    expect(flip.find((p) => p.name === '榻板')!.bevel).toBeCloseTo(0.016, 6);
    expect(flip.find((p) => p.name === '槛墙')!.mat).toBe('wallBottom');
    expect(flip.find((p) => p.name === '槛墙')!.bevel).toBeCloseTo(0.016, 6);
  });

  it('4 抹槛窗无裙板：扇 0.844×1.90128（顶 2.974 / 底 1.07272）、门轴 2.19008', () => {
    const leaves = acaGeshanLeaves(f, P4, true);
    expect(leaves).toHaveLength(4);
    expect(leaves.map((l) => +l.x.toFixed(4))).toEqual([-0.432, 0.432, -1.296, 1.296]);
    expect(leaves.map((l) => l.flipped)).toEqual([false, true, true, false]);
    for (const leaf of leaves) expect(leaf.leafHeight).toBeCloseTo(1.90128, 5);
    const parts = leaves[0].parts;
    expect(parts.filter((p) => p.part === '裙板')).toHaveLength(0);
    expect(parts.filter((p) => p.part === '抹头')).toHaveLength(3);
    expect(parts.filter((p) => p.part === '绦环')).toHaveLength(1);
    expect(parts.filter((p) => p.part === '扇心')).toHaveLength(1);
    // 扇心高 1.51728 = 名义 H(2.6568)*0.6 − 边梃宽 0.0768
    const heart = parts.find((p) => p.part === '扇心')!;
    expect(heart.dim[2]).toBeCloseTo(1.51728, 5);
    expect(heart.dim[0]).toBeCloseTo(0.6904, 5);
    // 边梃只到窗台：高 1.90128，z 范围 1.07272..2.974
    const bt = parts.find((p) => p.part === '边梃')!;
    expect(bt.dim[2]).toBeCloseTo(1.90128, 5);
    expect(bt.loc[2] - bt.dim[2] / 2).toBeCloseTo(1.07272, 4);
    expect(bt.loc[2] + bt.dim[2] / 2).toBeCloseTo(2.974, 4);
    // 绦环板外扩 0.02：0.7104 × 0.0384 × 0.1736，中心 z = 2.0072（实测 −0.84464 相对扇底）
    const ring = parts.find((p) => p.part === '绦环')!;
    expect(ring.dim[0]).toBeCloseTo(0.7104, 5);
    expect(ring.dim[1]).toBeCloseTo(WPD * 0.1, 5);
    expect(ring.dim[2]).toBeCloseTo(0.1736, 5);
    expect(ring.loc[2] - ring.dim[2] / 2 + 0.01).toBeCloseTo(1.14952, 4);
    expect(ring.loc[2] + ring.dim[2] / 2 - 0.01).toBeCloseTo(1.30312, 4);
    // 门轴总高 2.19008（上伸 0.192 / 下伸 0.0968），中心 z 2.07096，L 向在扇心左侧 −0.3836
    const hz = parts.find((p) => p.part === '门轴')!;
    expect(hz.dim[2]).toBeCloseTo(2.19008, 5);
    expect(hz.loc[2]).toBeCloseTo(2.07096, 5);
    expect(hz.loc[2] + hz.dim[2] / 2).toBeCloseTo(3.166, 5);
    expect(hz.loc[2] - hz.dim[2] / 2).toBeCloseTo(0.97592, 5);
    expect(hz.loc[0]).toBeCloseTo(-0.3836, 5);
    expect(hz.loc[1]).toBeCloseTo(-0.096, 6);
    expect(hz.dim[0]).toBeCloseTo(0.0768, 6);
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
    // 绦环厚 = 1/3 边梃厚，高 = 2*边梃宽（实测 ACA GLB：板面每边外扩 BEVEL_LOW 压进抹头）
    const ring = parts.find((p) => p.part === '绦环')!;
    expect(ring.dim[1]).toBeCloseTo((ACA.BORDER_DEPTH * PD) / 3, 9);
    expect(ring.dim[2]).toBeCloseTo(2 * ACA.BORDER_WIDTH * PD + 2 * ACA.BEVEL_LOW, 9);
    expect(ring.dim[0]).toBeCloseTo(W - 2 * ACA.BORDER_WIDTH * PD + 2 * ACA.BEVEL_LOW, 9);
    expect(ring.bevel).toBeCloseTo(ACA.BEVEL_LOW, 9);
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

  it('槛框木件倒角 0.016m=pd/24、门枕石 0.008m=pd/48（对齐导出 GLB 实测切角）', () => {
    const f = acaFrame(DEFAULT_BDATA, AXIS, 'maindoor', P);
    const boxes = acaKankuang({ frame: f, b: DEFAULT_BDATA, type: 'maindoor', p: P });
    for (const name of ['下槛', '中槛', '门框.-1', '门框.1']) {
      const box = boxes.find((b) => b.name === name)!;
      expect(box.bevel, name).toBeCloseTo(f.pd / 24, 9);
      expect(box.bevel).toBeCloseTo(0.016, 9);
    }
    const zhen = boxes.find((b) => b.name.startsWith('门枕.'))!;
    expect(zhen.bevel).toBeCloseTo(f.pd / 48, 9);
    expect(zhen.bevel).toBeCloseTo(0.008, 9);
  });

  it('连楹 / 门簪按导出的门框 GLB 对齐：连楹贴中槛里侧，门簪居中穿槛', () => {
    const f = acaFrame(DEFAULT_BDATA, AXIS, 'maindoor', P);
    const boxes = acaKankuang({ frame: f, b: DEFAULT_BDATA, type: 'maindoor', p: P });
    const pin = boxes.find((b) => b.asset === 'pin')!;
    const yin = boxes.find((b) => b.name === '连楹')!;
    const mid = boxes.find((b) => b.name === '中槛')!;
    const back = mid.loc[1] - mid.dim[1] / 2;
    // 连楹贴在中槛背面（里侧 −Y）：直径平边贴中槛里侧皮，弧顶朝屋里凸出半棱到 −(中槛深+半棱深)/2
    expect(yin.loc[1]).toBeCloseTo(-(ACA.KAN_MID_DEPTH * f.pd) / 2, 9);
    expect(yin.loc[1]).toBeCloseTo(back, 9);
    expect(yin.loc[1] - yin.dim[1] / 2).toBeCloseTo(
      -((ACA.KAN_MID_DEPTH * f.pd + ACA.MENYIN_DEPTH * f.pd) / 2),
      9,
    );
    // 门簪模板原点在中槛前面（+0.3pd/2），按中槛等高 1:1 比例缩放
    const pinH = ACA.KAN_MID_HEIGHT * f.pd - ACA.BEVEL_HIGH * 2;
    expect(pin.loc[1]).toBeCloseTo((ACA.KAN_MID_DEPTH * f.pd) / 2, 9);
    expect(pin.dim[2]).toBeCloseTo(pinH, 9);
    expect(pin.dim[0] / pinH).toBeCloseTo(0.2391 / 0.2071, 4);
    expect(pin.dim[1] / pinH).toBeCloseTo(0.5991 / 0.2071, 4);
    // 门簪木体从连楹里侧穿到中槛外面（模板几何相对原点 z −0.3647..+0.2294 × 缩放比）
    const k = pinH / 0.2071;
    expect(pin.loc[1] - 0.3647 * k).toBeLessThan(yin.loc[1]);
    expect(pin.loc[1] + 0.2294 * k).toBeGreaterThan((ACA.KAN_MID_DEPTH * f.pd) / 2);
  });
});

describe('门枕高 0.4pd（与门框 GLB 的 Rock 门枕石一致）', () => {
  it('门枕上表面顶住门扇底边，接触面在 0.4pd', () => {
    const f = acaFrame(DEFAULT_BDATA, AXIS, 'maindoor', P);
    const kan = acaKankuang({ frame: f, b: DEFAULT_BDATA, type: 'maindoor', p: P });
    const zhen = kan.find((b) => b.name.startsWith('门枕.'))!;
    const zhenTop = zhen.loc[2] + zhen.dim[2] / 2;
    const leaf = acaMainDoorLeaf(f, P);
    const door = leaf.find((b) => b.name === '门扇')!;
    const doorBottom = door.loc[2] - door.dim[2] / 2;

    // 真实 ACA：门枕高 0.4pd（门框 GLB 实测 Rock 高 0.154m）；回退盒体门扇底落到 0.4pd
    expect(ACA.DOOR_ZHEN_HEIGHT).toBeCloseTo(0.4, 9);
    expect(zhenTop).toBeCloseTo(0.4 * f.pd, 9);
    expect(doorBottom).toBeCloseTo(0.4 * f.pd, 9);
    expect(doorBottom).toBeCloseTo(zhenTop, 9);
  });
});

describe('门扇在槛框里侧半厚（真实 ACA 位置）', () => {
  it('门板中心在 −doorY（里侧），外表面（+Y 面）贴下槛内侧面', () => {
    const f = acaFrame(DEFAULT_BDATA, AXIS, 'maindoor', P);
    const m = acaMainDoorLeafMetrics(f, P);
    const leaf = acaMainDoorLeaf(f, P);
    const door = leaf.find((b) => b.name === '门扇')!;
    const kan = acaKankuang({ frame: f, b: DEFAULT_BDATA, type: 'maindoor', p: P });
    const xia = kan.find((b) => b.name === '下槛')!;
    // 开间局部 +Y 朝外：真实 ACA 门扇挂在槛框里侧半厚 → 中心 y 为负
    expect(m.doorY).toBeCloseTo(-((ACA.KAN_DOWN_DEPTH * f.pd) / 2 + (ACA.MAINDOOR_DEPTH * f.pd) / 2), 9);
    expect(m.doorY).toBeLessThan(0);
    expect(door.loc[1]).toBeCloseTo(m.doorY, 9);
    // 门板 +Y（朝外）表面正好贴下槛里侧表面（下槛中心 0、半厚 KAN_DOWN_DEPTH/2）
    expect(door.loc[1] + door.dim[1] / 2).toBeCloseTo(xia.loc[1] - xia.dim[1] / 2, 9);
    // 门轴/门边与门板同侧（同一个 doorY）
    const hinge = leaf.find((b) => b.name === '门轴')!;
    expect(hinge.loc[1]).toBeCloseTo(m.doorY, 9);
  });
});

describe('门扇上边贴中槛（拉长门扇）', () => {
  it('顶边恢复掩进中槛 0.07pd，底边仍顶门枕，门钉位置不动', () => {
    const f = acaFrame(DEFAULT_BDATA, AXIS, 'maindoor', P);
    const kan = acaKankuang({ frame: f, b: DEFAULT_BDATA, type: 'maindoor', p: P });
    const mid = kan.find((b) => b.name === '中槛')!;
    const zhen = kan.find((b) => b.name.startsWith('门枕.'))!;
    const midBottom = mid.loc[2] - mid.dim[2] / 2;
    const zhenTop = zhen.loc[2] + zhen.dim[2] / 2;

    const leaf = acaMainDoorLeaf(f, P);
    const door = leaf.find((b) => b.name === '门扇')!;
    const doorTop = door.loc[2] + door.dim[2] / 2;
    const doorBottom = door.loc[2] - door.dim[2] / 2;

    // 顶边回到 ACA 原掩缝：中槛底皮 + 0.07pd；底边仍贴门枕顶 0.4pd
    expect(doorTop).toBeCloseTo(midBottom + ACA.DOOR_YANFENG * f.pd, 9);
    expect(doorBottom).toBeCloseTo(zhenTop, 9);
    // 门扇自身比原高度长高 doorDrop（0.33pd），不是整体平移
    const doorDrop = (ACA.KAN_DOWN_HEIGHT - ACA.DOOR_YANFENG - ACA.DOOR_ZHEN_HEIGHT) * f.pd;
    expect(door.dim[2]).toBeCloseTo(f.doorHeight + ACA.DOOR_YANFENG * f.pd * 2 + doorDrop, 9);
    // 门钉不随门板拉长而移动，仍保持下移后的位置
    const nail = leaf.find((b) => b.asset === 'nail')!;
    expect(nail.loc[2]).toBeCloseTo(
      ACA.KAN_DOWN_HEIGHT * f.pd + f.doorHeight / P.door_ding_num / 2 - doorDrop,
      9,
    );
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

  it('门钉/铺首贴在门板外侧（+Y 外表面），不是被门板盖住的里侧', () => {
    const f = acaFrame(DEFAULT_BDATA, AXIS, 'maindoor', P);
    const leaf = acaMainDoorLeaf(f, P);
    const door = leaf.find((b) => b.name === '门扇')!;
    const outerY = door.loc[1] + door.dim[1] / 2; // 门板 +Y 外表面
    const nails = leaf.filter((b) => b.asset === 'nail');
    const knocker = leaf.find((b) => b.asset === 'knocker')!;
    expect(nails.length).toBeGreaterThan(0);
    for (const nail of nails) expect(nail.loc[1]).toBeCloseTo(outerY, 9);
    expect(knocker.loc[1]).toBeCloseTo(outerY, 9);
  });

  it('房间宽度变化（doorFrame_width_per）时门钉仍在门板外侧、不消失', () => {
    for (const per of [0.6, 0.8, 1]) {
      const q = { ...P, doorFrame_width_per: per };
      const f = acaFrame(DEFAULT_BDATA, AXIS, 'maindoor', q);
      const leaf = acaMainDoorLeaf(f, q);
      const door = leaf.find((b) => b.name === '门扇')!;
      const outerY = door.loc[1] + door.dim[1] / 2;
      const nails = leaf.filter((b) => b.asset === 'nail');
      expect(nails.length).toBe(25);
      for (const nail of nails) expect(nail.loc[1]).toBeCloseTo(outerY, 9);
    }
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

  it('墙体签尖：底面同墙身全厚截面、顶面进深收半（斜抹棱台），底面贴墙身顶、顶到 frameHeight', () => {
    const f = acaFrame(DEFAULT_BDATA, AXIS, 'wall', P);
    const boxes = acaWall(DEFAULT_BDATA, f, P);
    const body = boxes.find((b) => b.name === '墙体上身')!;
    const tip = boxes.find((b) => b.name === '墙体签尖')!;
    const wallDepth = ACA.WALL_DEPTH * DEFAULT_BDATA.pillar_diameter;
    // 底面与墙身同截面（全厚），不再是一根半厚窄棱柱；顶面进深收分 0.5
    expect(tip.dim[1]).toBeCloseTo(wallDepth, 9);
    expect(tip.dim[1]).toBeCloseTo(body.dim[1], 9);
    expect(tip.taperY).toBe(0.5);
    expect(tip.hex).toBe('full');
    // 签尖高 = extrudeH = wallHeight/10，底面接墙身顶面（连续无台阶）、顶面到墙高
    const extrudeH = tip.dim[2];
    expect(extrudeH).toBeCloseTo(f.frameHeight / 10, 9);
    expect(tip.loc[2] - extrudeH / 2).toBeCloseTo(body.loc[2] + body.dim[2] / 2, 9);
    expect(tip.loc[2] + extrudeH / 2).toBeCloseTo(f.frameHeight, 9);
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

describe('万字锦棂心 UV 平铺（ACA texture.py cubesize=0.25）', () => {
  it('坐凳牙子 / 楣子棂心：万字锦按 0.25m × 0.25m 重复，不再整幅拉伸', () => {
    const f = acaFrame(DEFAULT_BDATA, 2.64, 'bench', P);
    const boxes = acaBench(f, P, DEFAULT_BDATA);
    for (const name of ['牙子棂心', '楣子棂心']) {
      const box = boxes.find((x) => x.name === name)!;
      expect(box.mat, name).toBe('latticeWan');
      expect(box.uvRepeat, name).toBeDefined();
      expect(box.uvRepeat![0], name).toBeCloseTo(box.dim[0] / WAN_LATTICE_UV_PERIOD, 9);
      expect(box.uvRepeat![1], name).toBeCloseTo(box.dim[2] / WAN_LATTICE_UV_PERIOD, 9);
      expect(WAN_LATTICE_UV_PERIOD).toBe(0.25);
    }
    // 与 ACA 实测坐凳一致：牙子 dx=2.22 → du=8.88、dz=0.24 → dv=0.96（比例 1/0.25）
    const yazi = boxes.find((x) => x.name === '牙子棂心')!;
    expect(yazi.uvRepeat![0] / (yazi.dim[0] / 0.25)).toBeCloseTo(1, 9);
  });

  it('坐凳牙子 / 楣子为 ACA 双层仔边环 + 镂空棂心（外环、扇心环、5mm 棂心）', () => {
    const f = acaFrame(DEFAULT_BDATA, 2.64, 'bench', P);
    const boxes = acaBench(f, P, DEFAULT_BDATA);
    const get = (name: string) => boxes.find((x) => x.name === name)!;
    const border = ACA.ZIBIAN_WIDTH * f.pd;
    for (const [label, plateH] of [
      ['牙子', ACA.BENCH_YAZI_H],
      ['楣子', ACA.BENCH_MEIZI_H],
    ] as const) {
      const outer = get(`${label}仔边`);
      expect(outer.profile, label).toBe('zibian');
      // 外框 = 净宽 clearWidth × 板高 plateH，进深 = BENCH_BORDER*√2
      expect(outer.dim[0], label).toBeCloseTo(f.clearWidth, 9);
      expect(outer.dim[1], label).toBeCloseTo(ACA.BENCH_BORDER * Math.SQRT2, 9);
      expect(outer.dim[2], label).toBeCloseTo(plateH, 9);
      // 扇心内层仔边环：外框 = (clearWidth−2*BORDER) × (plateH−2*BORDER)
      const sx = f.clearWidth - ACA.BENCH_BORDER * 2;
      const sz = plateH - ACA.BENCH_BORDER * 2;
      const inner = get(`${label}扇心仔边`);
      expect(inner.profile, label).toBe('zibian');
      expect(inner.dim[0], label).toBeCloseTo(sx, 9);
      expect(inner.dim[1], label).toBeCloseTo(border * Math.SQRT2, 9);
      expect(inner.dim[2], label).toBeCloseTo(sz, 9);
      // 棂心：再缩 2×仔边宽，厚 0.005（ACA __buildShanxin linxinDim）
      const lin = get(`${label}棂心`);
      expect(lin.dim[0], label).toBeCloseTo(sx - border * 2, 9);
      expect(lin.dim[1], label).toBeCloseTo(0.005, 9);
      expect(lin.dim[2], label).toBeCloseTo(sz - border * 2, 9);
    }
    // 不再有实心方盒：所有板件除坐凳面（六棱）外均带 profile 或就是棂心
    expect(boxes.filter((x) => x.mat === 'window' && x.hex === undefined && x.profile === undefined)).toHaveLength(0);
  });

  it('支摘窗四扇：ACA 双层仔边环 + 万字镂空棂心，且按 0.25m 重复（实测 1.3816m→du=5.5264）', () => {
    const f = acaFrame(DEFAULT_BDATA, 2.64, 'flipwindow', P);
    const sashes = acaFlipWindowSashes(f, P);
    expect(sashes).toHaveLength(4);
    const border = ACA.BORDER_WIDTH * f.pd;
    const zb = ACA.ZIBIAN_WIDTH * f.pd;
    for (const sash of sashes) {
      // 外仔边环：外框 = 整扇 flipW × flipH，进深 BORDER_WIDTH*pd*√2
      const outer = sash.boxes.find((x) => x.name === `仔边.${sash.key}`)!;
      expect(outer.profile, sash.key).toBe('zibian');
      expect(outer.dim[0], sash.key).toBeCloseTo(sash.width, 9);
      expect(outer.dim[1], sash.key).toBeCloseTo(border * Math.SQRT2, 9);
      expect(outer.dim[2], sash.key).toBeCloseTo(sash.height, 9);
      // 扇心内层仔边环：缩 2*BORDER_WIDTH*pd，环宽 ZIBIAN_WIDTH*pd
      const sw = sash.width - border * 2;
      const sh = sash.height - border * 2;
      const inner = sash.boxes.find((x) => x.name === `扇心仔边.${sash.key}`)!;
      expect(inner.profile, sash.key).toBe('zibian');
      expect(inner.dim[0], sash.key).toBeCloseTo(sw, 9);
      expect(inner.dim[1], sash.key).toBeCloseTo(zb * Math.SQRT2, 9);
      expect(inner.dim[2], sash.key).toBeCloseTo(sh, 9);
      // 棂心：再缩 2*ZIBIAN_WIDTH*pd，厚 0.005
      const box = sash.boxes.find((x) => x.name === `棂心.${sash.key}`)!;
      expect(box.mat, sash.key).toBe('latticeWan');
      expect(box.dim[0], sash.key).toBeCloseTo(sw - zb * 2, 9);
      expect(box.dim[1], sash.key).toBeCloseTo(0.005, 9);
      expect(box.dim[2], sash.key).toBeCloseTo(sh - zb * 2, 9);
      expect(box.uvRepeat, sash.key).toBeDefined();
      expect(box.uvRepeat![0], sash.key).toBeCloseTo(box.dim[0] / WAN_LATTICE_UV_PERIOD, 9);
      expect(box.uvRepeat![1], sash.key).toBeCloseTo(box.dim[2] / WAN_LATTICE_UV_PERIOD, 9);
    }
  });
});
