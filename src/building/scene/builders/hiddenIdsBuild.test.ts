// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  BoxGeometry,
  DoubleSide,
  Group,
  Mesh,
  MeshStandardMaterial,
  Texture,
  type Object3D,
} from 'three';
import { COMBO_PRESETS, parseHiddenIds } from '../../core/spec';
import { buildEfang, FANG_TEX_KEYS } from './efang';
import { buildPillarGrid } from './pillars';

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

function namesOf(root: Object3D): string[] {
  const out: string[] = [];
  root.traverse((o) => {
    if (o.name) out.push(o.name);
  });
  return out;
}

const preset = COMBO_PRESETS.find((p) => p.id === '一殿一卷垂花门')!;
const hanging = preset.instances.find((i) => i.id === '垂花柱')!;
const net = preset.instances.find((i) => i.id === '柱网')!;
const hidden = parseHiddenIds(hanging.hiddenIds);

const assets = {
  bigBase: fakeScene(),
  smallBase: fakeScene(),
  youedianban: fakeScene(),
  textures: fakeTextures(),
};

describe('hidden_ids 构建层过滤（组合接缝不共面）', () => {
  it('额枋族三类按 fangID 一起过滤，不留共面副本', () => {
    const full = buildEfang({
      b: hanging.b,
      netX: hanging.netX,
      netY: hanging.netY,
      assets,
    });
    const filtered = buildEfang({
      b: hanging.b,
      netX: hanging.netX,
      netY: hanging.netY,
      assets,
      hiddenFangIds: hidden.fang,
    });

    const target = [...hidden.fang][0];
    const fullNames = namesOf(full);
    const filteredNames = namesOf(filtered);
    for (const type of ['efang', 'youedianban', 'efang_small']) {
      const name = `fang.${type}.${target}`;
      expect(fullNames, `${name} 应先存在`).toContain(name);
      expect(filteredNames, `${name} 应被隐藏`).not.toContain(name);
    }
    // 其它开间的枋不受影响
    expect(filteredNames.length).toBeGreaterThan(0);
    expect(filteredNames.length).toBeLessThan(fullNames.length);
  });

  it('大额枋两侧 neighbors 保持不变（只删目标那一条）', () => {
    const full = buildEfang({ b: hanging.b, netX: hanging.netX, netY: hanging.netY, assets });
    const filtered = buildEfang({
      b: hanging.b,
      netX: hanging.netX,
      netY: hanging.netY,
      assets,
      hiddenFangIds: hidden.fang,
    });
    const fullBig = namesOf(full).filter((n) => n.startsWith('fang.efang.'));
    const filteredBig = namesOf(filtered).filter((n) => n.startsWith('fang.efang.'));
    expect(fullBig.length - filteredBig.length).toBe(1);
  });

  it('柱网按柱位隐藏：柱身与柱顶石一起消失，其它柱保留', () => {
    const full = buildPillarGrid({
      b: hanging.b,
      netX: hanging.netX,
      netY: hanging.netY,
      assets: { base: fakeScene(), body: fakeScene(), hanging: null },
    });
    const filtered = buildPillarGrid({
      b: hanging.b,
      netX: hanging.netX,
      netY: hanging.netY,
      assets: { base: fakeScene(), body: fakeScene(), hanging: null },
      hiddenPillarIds: hidden.pillar,
    });
    const fullNames = namesOf(full).filter((n) => n.startsWith('pillar.'));
    const filteredNames = namesOf(filtered).filter((n) => n.startsWith('pillar.'));
    for (const id of hidden.pillar) {
      expect(fullNames).toContain(`pillar.${id}`);
      expect(filteredNames).not.toContain(`pillar.${id}`);
    }
    expect(filteredNames.length).toBeLessThan(fullNames.length);
  });

  it('单栋空 hidden_ids 时，三个构建器产出与不传完全一致', () => {
    const b = net.b;
    expect(net.hiddenIds === undefined || net.hiddenIds === '').toBe(true);
    const a = buildEfang({ b, netX: net.netX, netY: net.netY, assets });
    const c = buildEfang({
      b,
      netX: net.netX,
      netY: net.netY,
      assets,
      hiddenFangIds: parseHiddenIds(net.hiddenIds).fang,
    });
    expect(namesOf(a)).toEqual(namesOf(c));

    const p1 = buildPillarGrid({ b, netX: net.netX, netY: net.netY });
    const p2 = buildPillarGrid({
      b,
      netX: net.netX,
      netY: net.netY,
      hiddenPillarIds: parseHiddenIds(net.hiddenIds).pillar,
    });
    expect(namesOf(p1)).toEqual(namesOf(p2));
  });
});
