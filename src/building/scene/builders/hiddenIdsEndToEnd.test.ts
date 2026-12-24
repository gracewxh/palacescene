// @vitest-environment node
/**
 * 端到端：一殿一卷垂花门经 buildBuildingRoot 后，接缝处的三类枋不再重叠。
 * 用真实 COMBO_PRESETS 实例数据 + 假资产让所有构件都产出，按实例子树核对。
 */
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
import type { BuildingRec } from '../../types';
import { FANG_TEX_KEYS } from './efang';
import { buildBuildingRoot } from './root';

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

const preset = COMBO_PRESETS.find((p) => p.id === '一殿一卷垂花门')!;
const hanging = preset.instances.find((i) => i.id === '垂花柱')!;
const hidden = parseHiddenIds(hanging.hiddenIds);
const target = [...hidden.fang][0]; // 0/1#1/1

const rec: BuildingRec = {
  id: 1,
  name: '一殿一卷垂花门',
  b: preset.instances[0].b,
  presetId: '一殿一卷垂花门',
  instances: preset.instances,
  location: [0, 0, 0],
  rotationY: 0,
  level: 1,
  decorations: [],
};

const root = buildBuildingRoot({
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
  },
});

function instanceRoot(id: string): Object3D {
  const hit = root.children.find((o) => o.userData.instanceId === id);
  if (!hit) throw new Error(`instance ${id} not found`);
  return hit;
}
function namesWithin(node: Object3D): string[] {
  const out: string[] = [];
  node.traverse((o) => {
    if (o.name) out.push(o.name);
  });
  return out;
}

describe('端到端：一殿一卷垂花门隐藏标记生效', () => {
  it('垂花柱实例里被标记的三类枋全部消失，其它枋保留', () => {
    const names = namesWithin(instanceRoot('垂花柱'));
    for (const type of ['efang', 'youedianban', 'efang_small']) {
      expect(names, `垂花柱的 fang.${type}.${target} 应被隐藏`).not.toContain(
        `fang.${type}.${target}`,
      );
    }
    // 同实例其它开间的枋仍在（4 条里只删 1 条）
    expect(names.filter((n) => n.startsWith('fang.efang.'))).toHaveLength(3);
  });

  it('柱网实例的同一 fangID 仍在（隐藏只作用于标记它的那个实例）', () => {
    const names = namesWithin(instanceRoot('柱网'));
    for (const type of ['efang', 'youedianban', 'efang_small']) {
      expect(names).toContain(`fang.${type}.0/0#1/0`);
    }
  });

  it('垂花柱实例的两根柱被隐藏，柱网实例的柱保留', () => {
    const hangingNames = namesWithin(instanceRoot('垂花柱')).filter((n) => /^pillar\.\d/.test(n));
    for (const id of hidden.pillar) expect(hangingNames).not.toContain(`pillar.${id}`);
    expect(hangingNames).toHaveLength(0);

    const netNames = namesWithin(instanceRoot('柱网')).filter((n) => /^pillar\.\d/.test(n));
    expect(netNames).toContain('pillar.0/1');
    expect(netNames).toContain('pillar.1/1');
  });
});
