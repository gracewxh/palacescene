// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { COMBO_PRESETS } from './combo';
import { hiddenPillarPoints, parseHiddenIds, pointHiddenAt } from './hiddenIds';

describe('hidden_ids 解析（core/spec/hiddenIds）', () => {
  it('单栋空串 → 三个空集', () => {
    const h = parseHiddenIds('');
    expect(h.fang.size).toBe(0);
    expect(h.pillar.size).toBe(0);
    expect(h.queti.size).toBe(0);
    expect(parseHiddenIds(undefined)).toBe(h);
    expect(parseHiddenIds(null)).toBe(h);
  });

  it('按 fang# / pillar# / queti# 分流，保留完整 ID', () => {
    const h = parseHiddenIds('fang#0/1#1/1,pillar#0/1,pillar#1/1,queti#0/0#0/1');
    expect([...h.fang]).toEqual(['0/1#1/1']);
    expect([...h.pillar]).toEqual(['0/1', '1/1']);
    expect([...h.queti]).toEqual(['0/0#0/1']);
  });

  it('忽略脏项：未知类型 / 空 ID / 空白 / 无 #', () => {
    const h = parseHiddenIds('fang#,  ,junk,nopound,pillar#1/1,unknown#x/y');
    expect([...h.fang]).toEqual([]);
    expect([...h.pillar]).toEqual(['1/1']);
    expect([...h.queti]).toEqual([]);
  });

  it('COMBO_PRESETS 把 ACA 的 hidden_ids 提到实例层，单栋实例不带', () => {
    const preset = COMBO_PRESETS.find((p) => p.id === '一殿一卷垂花门');
    expect(preset).toBeDefined();
    const hanging = preset!.instances.find((i) => i.id === '垂花柱');
    expect(hanging).toBeDefined();
    expect(hanging!.hiddenIds).toBe('fang#0/1#1/1,pillar#0/1,pillar#1/1');
    const h = parseHiddenIds(hanging!.hiddenIds);
    expect([...h.fang]).toEqual(['0/1#1/1']);
    expect([...h.pillar]).toEqual(['0/1', '1/1']);

    const sole = COMBO_PRESETS.find((p) => p.single === true)!;
    for (const inst of sole.instances) expect(inst.hiddenIds).toBeUndefined();
  });
});

describe('hiddenPillarPoints / pointHiddenAt（柱位 ID → 平面坐标，供斗栱过滤）', () => {
  const netX = [-10, -5, 0, 5, 10];
  const netY = [-4, -2, 2, 4];

  it('空隐藏集 / 空网格 → 空集合，pointHiddenAt 恒 false', () => {
    const pts = hiddenPillarPoints(netX, netY, new Set());
    expect(pts.size).toBe(0);
    expect(pointHiddenAt(pts, 0, 0)).toBe(false);
    expect(hiddenPillarPoints(netX, netY, undefined).size).toBe(0);
  });

  it('pillar#i/j 转成 (netX[i], netY[j]) 坐标，越界 / 脏项忽略', () => {
    const pts = hiddenPillarPoints(netX, netY, new Set(['0/2', '4/3', '9/0', '1/9', 'bad', 'x/y']));
    expect([...pts].sort()).toEqual(['-10.000,2.000', '10.000,4.000']);
  });

  it('pointHiddenAt 精确命中 + 0.01m 容差（覆盖网格浮点精度差）', () => {
    const pts = hiddenPillarPoints(netX, netY, new Set(['2/1'])); // (0, -2)
    expect(pointHiddenAt(pts, 0, -2)).toBe(true);
    expect(pointHiddenAt(pts, 0.005, -1.996)).toBe(true);
    expect(pointHiddenAt(pts, 0, 2)).toBe(false);
    expect(pointHiddenAt(pts, 5, -2)).toBe(false);
  });

  it('三卷勾连搭前殿的隐藏柱位能映射出 16 个接缝坐标', () => {
    const preset = COMBO_PRESETS.find((p) => p.id === '三卷勾连搭')!;
    const front = preset.instances.find((i) => i.id === '勾连搭.前殿')!;
    const pts = hiddenPillarPoints(front.netX, front.netY, parseHiddenIds(front.hiddenIds).pillar);
    expect(pts.size).toBe(16);
    // 前殿隐藏的是靠近中殿那一排（局部 y 为正：2.464 / 3.872）
    for (const key of pts) {
      const y = Number(key.slice(key.indexOf(',') + 1));
      expect(y).toBeGreaterThan(0);
    }
  });
});
