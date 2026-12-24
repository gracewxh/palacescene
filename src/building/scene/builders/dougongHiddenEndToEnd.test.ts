// @vitest-environment node
/**
 * 端到端：组合建筑开启斗栱后，接缝处柱位上的斗栱不再跨实例共面。
 *
 * 回归背景：三卷勾连搭的柱 / 枋靠 hidden_ids 隐藏了接缝重复件，但斗栱层
 * 之前只消费 dgMask（抱厦 / 穿廊那套），没消费 hidden_ids，于是「没斗栱
 * 不闪、加斗栱就闪」。本测试锁定：开启斗栱后接缝的 8 对重合角科 / 柱头科
 * 全部消失，且单栋 / 无标记时斗栱数量不变。
 */
import { describe, expect, it } from 'vitest';
import {
  BoxGeometry,
  DoubleSide,
  Group,
  Mesh,
  MeshStandardMaterial,
  Texture,
  Vector3,
  type Object3D,
} from 'three';
import { resolvePresetState } from '../../params';
import { COMBO_PRESETS, type BuildingInstance } from '../../core/spec';
import { FANG_TEX_KEYS } from './efang';
import { dgStyleOf, dgTemplateUrl } from './dougong';
import { buildBuildingRoot } from './root';
import type { BuildingRec } from '../../types';

/** 假资产：让所有走资产路径的构件都产出节点（斗栱锚点不依赖模板几何） */
function fakeScene(): Group {
  const scene = new Group();
  scene.add(new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial({ side: DoubleSide })));
  return scene;
}
function fakeTextures(): Texture[] {
  const out: Texture[] = [];
  for (const k of FANG_TEX_KEYS) {
    for (const alt of [false, true]) {
      const t = new Texture();
      t.name = `${k}${alt ? '_alt' : ''}`;
      out.push(t);
    }
  }
  return out;
}

function buildWithDg(instances: BuildingInstance[], presetId: string): Group {
  const rec: BuildingRec = {
    id: 1,
    name: presetId,
    b: instances[0].b,
    presetId,
    instances,
    location: [0, 0, 0],
    rotationY: 0,
    level: 1,
    decorations: [],
  };
  const style = dgStyleOf(instances[0].b.dg_style);
  const dgTemplates: Record<string, Object3D> = {};
  for (const kind of ['corner', 'pillar', 'fillgap'] as const) {
    for (const balcony of [false, true]) {
      dgTemplates[dgTemplateUrl(kind, style, balcony)] = fakeScene();
    }
  }
  return buildBuildingRoot({
    rec,
    assets: {
      pillarBase: fakeScene(),
      pillarBody: fakeScene(),
      hangingPillar: fakeScene(),
      fangBig: fakeScene(),
      fangSmall: fakeScene(),
      youedianban: fakeScene(),
      paintRed: fakeScene(),
      fangTextures: fakeTextures(),
      queti: fakeScene(),
      bawangquan: fakeScene(),
      pingbanfang: fakeScene(),
      dgTiaoyan: fakeScene(),
      dgBoard: fakeScene(),
      dgBoardS: fakeScene(),
      dgTemplates,
    },
  });
}

/** 收集所有斗栱锚点（每朵一个空 group，世界坐标 = 斗栱中心） */
function dgAnchors(root: Object3D): { inst: string; pos: Vector3 }[] {
  root.updateMatrixWorld(true);
  const out: { inst: string; pos: Vector3 }[] = [];
  root.traverse((o) => {
    if (!o.name.startsWith('dg.') || o.userData?.anchor !== true) return;
    let inst = '?';
    let cur: Object3D | null = o;
    while (cur) {
      if (cur.userData?.instanceId) {
        inst = cur.userData.instanceId as string;
        break;
      }
      cur = cur.parent;
    }
    out.push({ inst, pos: new Vector3().setFromMatrixPosition(o.matrixWorld) });
  });
  return out;
}

/** 跨实例、距离 < 0.05m 的斗栱对数（严格共面 = 相机一动就闪） */
function crossInstanceCoincident(anchors: { inst: string; pos: Vector3 }[]): number {
  let dup = 0;
  for (let i = 0; i < anchors.length; i++) {
    for (let j = i + 1; j < anchors.length; j++) {
      if (anchors[i].inst === anchors[j].inst) continue;
      if (anchors[i].pos.distanceTo(anchors[j].pos) < 0.05) dup++;
    }
  }
  return dup;
}

describe('斗栱接缝隐藏（hidden_ids 消费，三卷勾连搭）', () => {
  const state = resolvePresetState('三卷勾连搭')!;
  const withDg = (insts: BuildingInstance[]) =>
    insts.map((i) => ({ ...i, b: { ...i.b, use_dg: true } }));

  it('对照组：清空 hiddenIds 后，接缝有 8 对斗栱严格共面（证明检测有效）', () => {
    const insts = withDg(state.instances!).map((i) => ({ ...i, hiddenIds: '' }));
    const dup = crossInstanceCoincident(dgAnchors(buildWithDg(insts, '三卷勾连搭')));
    expect(dup).toBe(8);
  });

  it('修复后：保留 hiddenIds，接缝斗栱跨实例共面数为 0', () => {
    const insts = withDg(state.instances!);
    const dup = crossInstanceCoincident(dgAnchors(buildWithDg(insts, '三卷勾连搭')));
    expect(dup).toBe(0);
  });

  it('隐藏只作用于接缝一侧，不动中殿自身斗栱（每体仍有斗栱）', () => {
    const insts = withDg(state.instances!);
    const anchors = dgAnchors(buildWithDg(insts, '三卷勾连搭'));
    const byInst = new Map<string, number>();
    for (const a of anchors) byInst.set(a.inst, (byInst.get(a.inst) ?? 0) + 1);
    // 中殿（hiddenIds 无 pillar 项）斗栱数量不变
    expect(byInst.get('勾连搭.中殿')).toBeGreaterThan(0);
    // 前殿 / 后殿仍有各自的斗栱（只隐藏接缝柱位那一排）
    expect(byInst.get('勾连搭.前殿')).toBeGreaterThan(0);
    expect(byInst.get('勾连搭.后殿')).toBeGreaterThan(0);
  });

  it('单栋建筑（无 hiddenIds）开斗栱：数量不因新逻辑变化', () => {
    const solo = COMBO_PRESETS.find((p) => p.single === true)!;
    const insts = solo.instances.map((i) => ({ ...i, b: { ...i.b, use_dg: true } }));
    const root = buildWithDg(insts, solo.id);
    const anchors = dgAnchors(root);
    expect(anchors.length).toBeGreaterThan(0);
    // 单实例无跨实例重合
    expect(crossInstanceCoincident(anchors)).toBe(0);
  });
});

/**
 * 三卷勾连搭「只留整体最外一圈」：中殿前后檐埋在相邻体屋面下，本不该有斗栱。
 * 之前 hidden_ids 只标了严格重合的柱位、中殿没有任何柱标记，于是中殿前后檐
 * 各摆一整圈（12 柱头科 + 10 平身科 + 角科）堆在整体内部（用户「里面也有斗栱」）。
 * 现在等宽勾连搭的 dgMask 隐藏每体朝接缝那一整排，x 窗口留两山角科。
 */
describe('等宽勾连搭只留整体最外一圈斗栱', () => {
  const state = resolvePresetState('三卷勾连搭')!;
  const withDg = (insts: BuildingInstance[]) =>
    insts.map((i) => ({ ...i, b: { ...i.b, use_dg: true } }));

  /** 内部接缝区：面阔柱网内（|x|<11）且进深在中段（|z|<6），不该有任何斗栱 */
  const interiorDg = (anchors: { pos: Vector3 }[]) =>
    anchors.filter((a) => Math.abs(a.pos.x) < 11 && Math.abs(a.pos.z) < 6);

  it('内部接缝区斗栱为 0，只剩最外一圈（前檐 / 后檐 / 两山）', () => {
    const anchors = dgAnchors(buildWithDg(withDg(state.instances!), '三卷勾连搭'));
    expect(anchors.length).toBeGreaterThan(0);
    expect(interiorDg(anchors)).toHaveLength(0);
  });

  it('中殿只剩两山一圈：前后檐柱头科 / 平身科全清', () => {
    const anchors = dgAnchors(buildWithDg(withDg(state.instances!), '三卷勾连搭'));
    const mid = anchors.filter((a) => a.inst === '勾连搭.中殿');
    // 中殿两山：4 角科 + 4 柱头科 + 4 平身科 = 12；且全部在 |x|≈11.62
    expect(mid).toHaveLength(12);
    for (const a of mid) expect(Math.abs(a.pos.x)).toBeGreaterThan(11);
  });

  it('前殿 / 后殿保留各自外檐整排（前后端 z≈±10.91）', () => {
    const anchors = dgAnchors(buildWithDg(withDg(state.instances!), '三卷勾连搭'));
    const front = anchors.filter((a) => a.inst === '勾连搭.前殿');
    const back = anchors.filter((a) => a.inst === '勾连搭.后殿');
    // 各有一整排外檐（2 角科 + 6 柱头科 + 6 平身科 = 14）在 z≈±10.91
    expect(front.filter((a) => a.pos.z < -10)).toHaveLength(14);
    expect(back.filter((a) => a.pos.z > 10)).toHaveLength(14);
  });

  it('单栋开斗栱不受等宽勾连搭规则影响（内部无接缝判定）', () => {
    const solo = COMBO_PRESETS.find((p) => p.single === true)!;
    const insts = solo.instances.map((i) => ({ ...i, b: { ...i.b, use_dg: true } }));
    const anchors = dgAnchors(buildWithDg(insts, solo.id));
    // 单栋斗栱照常生成（含前后檐），不被 dgMask 误伤
    expect(anchors.length).toBeGreaterThan(0);
    expect(crossInstanceCoincident(anchors)).toBe(0);
  });
});
