// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { COMBO_PRESETS } from './combo'
import { computeSplice, roofSurface, type ClipRegion } from './splice'
import { roofOrigin } from './dougong'
import { getTileDim } from './tile'
import { tileDataOf, computeTileBatches } from '../../scene/builders/tile'
import { TILE_NODE } from '../../scene/tile-geo'
import { up } from '../../scene/geom'
import { instanceQuaternion } from '../../scene/instance'
import { Matrix4, Vector3 } from 'three'
import { ACA_CLIP_MAX_PLANES, ACA_CLIP_MAX_REGIONS } from '../../scene/builders/splice'

function inside(r: ClipRegion, x: number, y: number, z: number): boolean {
  return r.planes.every((p) => p.n[0] * x + p.n[1] * y + p.n[2] * z + p.d > 0)
}

function discarded(regs: ClipRegion[], x: number, y: number, z: number): boolean {
  return regs.some((r) => inside(r, x, y, z))
}

/** 实例所有瓦件 / 脊件的世界中心（含瓦当、滴水、正脊与跨界切瓦） */
function roofPoints(it: (typeof COMBO_PRESETS)[number]['instances'][number], allNodes = false): Vector3[] {
  const root = new Matrix4().compose(
    new Vector3(...up(...it.location)),
    instanceQuaternion(it.rotation),
    new Vector3(1, 1, 1),
  ).multiply(new Matrix4().makeTranslation(0, roofOrigin(it.b), 0));
  const td = tileDataOf(it.b);
  const batches = computeTileBatches(it.b, td.grids, td.ridge)!;
  const nodes = allNodes ? Object.keys(batches.all) : Object.values(TILE_NODE);
  return [
    ...nodes.flatMap((node) =>
      (batches.all[node] ?? []).map((m) => new Vector3().setFromMatrixPosition(m).applyMatrix4(root)),
    ),
    ...batches.cut.map((p) => new Vector3().setFromMatrixPosition(p.matrix).applyMatrix4(root)),
    ...batches.cutRidge.map((p) => new Vector3().setFromMatrixPosition(p.matrix).applyMatrix4(root)),
  ];
}

describe('四出抱厦：两侧沿同一条真实瓦面交线竖直互补裁剪', () => {
  const preset = COMBO_PRESETS.find((p) => p.id === '四出抱厦')!;
  const res = computeSplice(preset.instances as never);
  const lower = preset.instances[0];
  const surf = roofSurface(lower)!;
  const hM = (x: number, z: number) => surf.h(x, z);
  /** 下檐真实瓦件中心 = 柱顶 + 瓦网格 + dgLift − tileHeight */
  const lift = roofOrigin(lower.b) - lower.b.platform_height - lower.b.pillar_height;
  const realOffset = lift - getTileDim(lower.b).tileHeight;
  /** 下檐腰檐内沿（盝顶平顶边缘）在东西 / 南北轴上的 s 与网格高度 */
  const innerEdge = (alongX: boolean) => {
    for (let s = 0; s <= 32; s += 0.02) {
      const h = alongX ? hM(s, 0) : hM(0, s);
      if (h != null) return { s, h };
    }
    throw new Error('未找到下檐腰檐内沿');
  };

  it('结构口径：下檐盝顶 + 上檐歇山，只裁抱厦不裁上檐', () => {
    expect(lower.b.roof_style).toBe(5);
    expect(preset.instances[3].b.roof_style).toBe(2);
    expect(res.cuts[3] ?? []).toHaveLength(0);
  });

  it('裁剪区域不超限且统一 scope:roof，不分 target；下檐保住围脊', () => {
    for (let i = 0; i < preset.instances.length; i++) {
      const regs = res.cuts[i] ?? [];
      const planes = regs.reduce((s, r) => s + r.planes.length, 0);
      expect(regs.length).toBeLessThanOrEqual(ACA_CLIP_MAX_REGIONS);
      expect(planes).toBeLessThanOrEqual(ACA_CLIP_MAX_PLANES);
      expect(regs.some((r) => r.target)).toBe(false);
      expect(regs.filter((r) => r.scope === 'roof').every((r) => r.mode === 'intersect')).toBe(true);
      if (i !== 0) expect(regs.some((r) => r.keepRidge)).toBe(false);
    }
    // 每条脊侧交线 = max(围脊内沿平段, 一条直线段) → 两端 × 两侧 × 2 段 = 8 个 4 面竖直切区，外加 1 个 base 区
    for (const i of [1, 2]) {
      const regs = res.cuts[i] ?? [];
      expect(regs.filter((r) => r.scope === 'roof').map((r) => r.planes.length)).toEqual(
        Array(8).fill(4),
      );
      expect(regs.filter((r) => r.scope === 'base')).toHaveLength(1);
    }
    // 下檐对东西 / 南北两个抱厦各沿同一条真实交线：2 对 × 2 端 × 2 侧 × 2 段 = 16 个 5 面竖直切区
    expect((res.cuts[0] ?? []).map((r) => `${r.scope}(${r.planes.length})`)).toEqual(
      Array(16).fill('roof(5)'),
    );
    expect((res.cuts[0] ?? []).every((r) => r.keepRidge === true)).toBe(true);
    // 交线切面必须是竖直平面（法向 y=0），保证望板/椽在交线各自一侧完整保留
    for (const i of [0, 1, 2]) {
      for (const r of (res.cuts[i] ?? []).filter((r) => r.scope === 'roof')) {
        expect(r.planes.every((p) => p.n[1] === 0)).toBe(true);
      }
    }
  });

  it('下檐伸进抱厦屋面下方的腰檐全部裁净，高出抱厦瓦面的不误裁', () => {
    const surfEW = roofSurface(preset.instances[1])!;
    const surfNS = roofSurface(preset.instances[2])!;
    const offEW = roofOrigin(preset.instances[1].b) -
      preset.instances[1].b.platform_height -
      preset.instances[1].b.pillar_height -
      getTileDim(preset.instances[1].b).tileHeight;
    const offNS = roofOrigin(preset.instances[2].b) -
      preset.instances[2].b.platform_height -
      preset.instances[2].b.pillar_height -
      getTileDim(preset.instances[2].b).tileHeight;
    const regs = (res.cuts[0] ?? []).filter((r) => r.scope === 'roof');
    for (const [alongX, sIn, sOut, surf, off] of [
      [true, 13.7, 18.34, surfEW, offEW],
      [false, 11.6, 16.24, surfNS, offNS],
    ] as const) {
      let under = 0;
      let underCut = 0;
      let above = 0;
      let aboveCut = 0;
      let seamLeak = 0;
      for (const q of roofPoints(lower)) {
        const s = alongX ? Math.abs(q.x) : Math.abs(q.z);
        // 内沿 sIn 是下檐平顶盖板与腰檐的接缝，靠内 0.3 m 的封口瓦须保留以免露洞
        if (s < sIn + 0.3 || s > sOut + 0.2) continue;
        const h = alongX ? surf.h(Math.abs(q.x), Math.abs(q.z)) : surf.h(s, Math.abs(q.x));
        if (h == null) continue;
        const d = q.y - (h + off - 0.01);
        const cut = discarded(regs, q.x, q.y, q.z);
        if (d < -0.05) {
          under++;
          if (cut) underCut++;
          else {
            // 交线分段平面只近似曲率，允许紧贴交线的半块瓦（|d| < 0.16）中心漏裁
            expect(d).toBeGreaterThan(-0.16);
            seamLeak++;
          }
        } else if (d > 0.25) {
          above++;
          if (cut) aboveCut++;
        }
      }
      expect(under).toBeGreaterThan(500);
      expect(seamLeak).toBeLessThanOrEqual(8);
      expect(aboveCut).toBe(0);
    }
  });

  it('外部腰檐带：伸进下檐瓦面下的瓦 / 瓦当 / 滴水全部裁净，高出下檐瓦面的不误裁', () => {
    const regsM = (res.cuts[0] ?? []).filter((r) => r.scope === 'roof');
    for (const i of [1, 2]) {
      const it = preset.instances[i];
      const regs = (res.cuts[i] ?? []).filter((r) => r.scope === 'roof');
      let under = 0;
      let underCut = 0;
      let above = 0;
      let aboveCut = 0;
      let seamLeak = 0;
      for (const q of roofPoints(it)) {
        const h = hM(q.x, q.z);
        if (h == null) continue;
        const cut = discarded(regs, q.x, q.y, q.z);
        const d = q.y - (h + realOffset);
        if (d < -0.02) {
          under++;
          if (cut) underCut++;
          else {
            // 交线向内让 0.10 m 的重叠带：抱厦贴交线的半排瓦略低于下檐瓦面，
            // 但下檐在交线内侧仍完整保留且更高，正好盖住这一带，不留缝也不冒瓦。
            expect(d).toBeGreaterThan(-0.12);
            seamLeak++;
          }
        } else if (d > 0.25) {
          above++;
          if (cut) aboveCut++;
        }
      }
      expect(under).toBeGreaterThan(100);
      expect(underCut).toBeGreaterThan(100);
      expect(seamLeak).toBeLessThanOrEqual(40);
      expect(aboveCut).toBe(0);
      // 抱厦高出下檐瓦面的位置，下檐必须已让出，不允许两片屋面叠冒
      for (const q of roofPoints(it)) {
        const h = hM(q.x, q.z);
        if (h == null) continue;
        if (q.y - (h + realOffset) > 0.25) {
          expect(discarded(regsM, q.x, q.y, q.z)).toBe(true);
        }
      }
    }
  });

  it('下檐内部十字交叉段（含正脊与贴脊瓦）整段拆净', () => {
    for (const [i, alongX] of [[1, true], [2, false]] as const) {
      const it = preset.instances[i];
      const regs = (res.cuts[i] ?? []).filter((r) => r.scope === 'roof');
      const edge = innerEdge(alongX);
      let insideHall = 0;
      let removed = 0;
      for (const q of roofPoints(it, true)) {
        const s = alongX ? Math.abs(q.x) : Math.abs(q.z);
        if (s >= edge.s - 0.05) continue;
        insideHall++;
        if (discarded(regs, q.x, q.y, q.z)) removed++;
      }
      expect(insideHall).toBeGreaterThan(2000);
      expect(removed).toBe(insideHall);
    }
  });
});
