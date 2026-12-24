import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { SPEC_DEPS } from '../core/spec';
import {
  STAGE2_IMPERATIVE_PIECES,
  STAGE_PIECES,
  stage2Progress,
  stagePiece,
  stagePieceUsesImperative,
  type StagePieceId,
} from './pieces';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const STAGE_SOURCE = readFileSync(path.join(HERE, 'Stage.tsx'), 'utf-8');

describe('STAGE_PIECES（阶段 2 构件清单）', () => {
  it('id 唯一、依赖顺序严格递增且按顺序排列', () => {
    const ids = STAGE_PIECES.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (let i = 1; i < STAGE_PIECES.length; i += 1) {
      expect(STAGE_PIECES[i].order).toBeGreaterThan(STAGE_PIECES[i - 1].order);
    }
    // 依赖顺序：台明 → 踏跺 → 柱网 → 枋 → 梁架 → 斗栱 → 檩 → 椽 → 望板 → 瓦
    const orderOf = (id: StagePieceId): number => stagePiece(id).order;
    expect(orderOf('taiming')).toBeLessThan(orderOf('steps'));
    expect(orderOf('steps')).toBeLessThan(orderOf('pillars'));
    expect(orderOf('pillars')).toBeLessThan(orderOf('efang'));
    expect(orderOf('efang')).toBeLessThan(orderOf('beams'));
    expect(orderOf('beams')).toBeLessThan(orderOf('dougong'));
    expect(orderOf('dougong')).toBeLessThan(orderOf('purlin'));
    expect(orderOf('purlin')).toBeLessThan(orderOf('rafter'));
    expect(orderOf('rafter')).toBeLessThan(orderOf('wangban'));
    expect(orderOf('wangban')).toBeLessThan(orderOf('tile'));
    expect(orderOf('tile')).toBeLessThan(orderOf('splice'));
    expect(orderOf('splice')).toBeLessThan(orderOf('effects'));
  });

  it('depKeys 全部是 SPEC_DEPS 的键；非 special 构件至少登记一个依赖键', () => {
    const known = new Set(Object.keys(SPEC_DEPS));
    for (const piece of STAGE_PIECES) {
      for (const key of piece.depKeys) expect(known.has(key), `${piece.id} -> ${key}`).toBe(true);
      if (piece.group !== 'special') expect(piece.depKeys.length).toBeGreaterThan(0);
      expect(piece.label.length).toBeGreaterThan(0);
    }
  });

  it('legacy 组件名均真实存在于 Stage.tsx（清单与源码不脱节）', () => {
    for (const piece of STAGE_PIECES) {
      expect(piece.legacy.length).toBeGreaterThan(0);
      for (const name of piece.legacy) {
        const declared = new RegExp(`(?:function|const)\\s+${name}\\b`).test(STAGE_SOURCE);
        expect(declared, `${piece.id} 的对照组件 ${name} 未在 Stage.tsx 中找到`).toBe(true);
      }
    }
  });

  it('legacy 组件不跨构件重复归属（每个组件只属于一个构件）', () => {
    const owner = new Map<string, StagePieceId>();
    for (const piece of STAGE_PIECES) {
      for (const name of piece.legacy) {
        expect(owner.has(name), `${name} 同时属于 ${owner.get(name)} 与 ${piece.id}`).toBe(false);
        owner.set(name, piece.id);
      }
    }
  });

  it('STAGE2_IMPERATIVE_PIECES 是清单子集，imperative 标记 / 查询函数与之一致', () => {
    const ids = new Set(STAGE_PIECES.map((p) => p.id));
    for (const id of STAGE2_IMPERATIVE_PIECES) expect(ids.has(id)).toBe(true);
    for (const piece of STAGE_PIECES) {
      expect(piece.imperative).toBe(STAGE2_IMPERATIVE_PIECES.includes(piece.id));
      expect(stagePieceUsesImperative(piece.id)).toBe(piece.imperative);
    }
    // 批 1：台明、踏跺；批 2：柱网；批 3：额枋族 / 雀替 / 霸王拳 / 梁架 / 上层梁架；
    // 批 4：斗栱 / 平坐；批 5：檩 / 椽 / 望板；批 6：瓦作 / 八角亭 / 拼接裁剪；
    // 批 7：场景效果（阴影 / 素模策略）
    expect(STAGE2_IMPERATIVE_PIECES).toEqual([
      'taiming',
      'steps',
      'pillars',
      'efang',
      'queti',
      'bawangquan',
      'beams',
      'upperFrame',
      'dougong',
      'pingzuo',
      'purlin',
      'rafter',
      'wangban',
      'tile',
      'octagon',
      'splice',
      'effects',
    ]);
    for (const id of STAGE2_IMPERATIVE_PIECES) {
      expect(stagePieceUsesImperative(id)).toBe(true);
    }
    expect(stagePieceUsesImperative('tile')).toBe(true);
    expect(stagePieceUsesImperative('octagon')).toBe(true);
    expect(stagePieceUsesImperative('splice')).toBe(true);
    expect(stagePieceUsesImperative('effects')).toBe(true);
  });

  it('stage2Progress 汇总已替换 / 待替换构件', () => {
    const progress = stage2Progress();
    expect(progress.done).toEqual([...STAGE2_IMPERATIVE_PIECES]);
    expect(progress.done.length + progress.pending.length).toBe(STAGE_PIECES.length);
    expect(progress.pending).not.toContain('efang');
    expect(progress.pending).not.toContain('dougong');
    expect(progress.pending).not.toContain('pingzuo');
    expect(progress.pending).not.toContain('purlin');
    expect(progress.pending).not.toContain('rafter');
    expect(progress.pending).not.toContain('wangban');
    expect(progress.pending).not.toContain('tile');
    expect(progress.pending).not.toContain('octagon');
    expect(progress.pending).not.toContain('splice');
    expect(progress.pending).not.toContain('effects');
    expect(progress.pending).toEqual([]);
  });

  it('stagePiece 对未知 id 抛错', () => {
    expect(() => stagePiece('nope' as StagePieceId)).toThrow(/未知古建构件/);
  });
});
