// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { InstancedMesh } from 'three';
import {
  BoxGeometry,
  DoubleSide,
  Group,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  type Material,
  type Object3D,
} from 'three';
import { DEFAULT_BDATA, ROOF_STYLE, type BData, type ClipRegion } from '../../core/spec';
import { TILE_NODE } from '../tile-geo';
import { PAOSHOU_NODE, RIDGE_NODE } from '../ridge-geo';
import { RAILING_RED } from './pingzuo';
import {
  buildBentRidges,
  buildCutRidge,
  buildCutTiles,
  buildLudingBoards,
  buildTileAssetLoader,
  buildTileBatch,
  buildTileLayer,
  computeTileBatches,
  TILE_APPEARANCE_DEPS,
  TILE_ASSET_URL,
  TILE_DEPS,
  tileDataOf,
} from './tile';

/** 构造假瓦作资产：13 个 node（端头瓦双材质）+ 脊件 + 跑兽 */
function fakeTileScene(): Group {
  const scene = new Group();
  const add = (name: string, mats: Array<[string, string]>) => {
    const g = new Group();
    g.name = name;
    for (const [matName, color] of mats) {
      const mesh = new Mesh(
        new BoxGeometry(0.5, 0.1, 0.2),
        new MeshStandardMaterial({ name: matName, color }),
      );
      mesh.name = `${name}.${matName}`;
      g.add(mesh);
    }
    scene.add(g);
  };
  for (const node of Object.values(TILE_NODE)) {
    add(node, [
      ['Glaze.Yellow', '#c8912f'],
      ...(node === 'tile_eave' || node === 'tile_drip'
        ? ([['EndTile.Yellow', '#ffffff']] as Array<[string, string]>)
        : []),
    ]);
  }
  for (const node of Object.values(RIDGE_NODE)) add(node, [['Glaze.Yellow', '#c8912f']]);
  for (const node of PAOSHOU_NODE) add(node, [['RidgeBeast.Yellow', '#c8912f']]);
  add('ridge_baoding', [['Glaze.Yellow', '#c8912f']]);
  return scene;
}

const withStyle = (roof_style: number): BData => ({ ...DEFAULT_BDATA, roof_style });

function namesOf(root: Object3D): string[] {
  const out: string[] = [];
  root.traverse((o) => {
    if (o.name) out.push(o.name);
  });
  return out;
}

function materialOf(o: Object3D): MeshStandardMaterial & {
  userData: { spliceKey?: string; acaSpliceCode?: string };
} {
  const m = (o as InstancedMesh).material;
  return (Array.isArray(m) ? m[0] : m) as MeshStandardMaterial & {
    userData: { spliceKey?: string; acaSpliceCode?: string };
  };
}

function firstMesh(root: Object3D): Mesh {
  let hit: Mesh | null = null;
  root.traverse((o) => {
    const m = o as Mesh;
    if (!hit && (m as unknown as { isMesh?: boolean }).isMesh && m.material) hit = m;
  });
  if (!hit) throw new Error('没有 mesh');
  return hit;
}

describe('tileDataOf / computeTileBatches（TileLayer 数据层）', () => {
  it('默认样本（悬山）数据与瓦件 / 脊件计数', () => {
    const b = DEFAULT_BDATA;
    const data = tileDataOf(b);
    expect(data.grids).toHaveLength(1);
    expect(data.ridge).toHaveLength(3);
    const batches = computeTileBatches(b, data.grids, data.ridge);
    expect(batches).not.toBeNull();
    const all = batches!.all;
    expect(all.tile_flat).toHaveLength(1564);
    expect(all.tile_circular).toHaveLength(1564);
    expect(all.tile_eave).toHaveLength(186);
    expect(all.tile_drip).toHaveLength(192);
    expect(all.ridge_top).toHaveLength(46);
    expect(all.ridge_chiwen).toHaveLength(2);
    expect(all.ridge_end).toHaveLength(4);
    expect(all.ridge_front).toHaveLength(28);
    expect(all.paoshou_0).toHaveLength(4);
    expect(all.ridge_chuishou).toHaveLength(4);
    expect(batches!.cut).toHaveLength(0);
    expect(batches!.boards).toHaveLength(0);
    expect(batches!.cutRidge).toHaveLength(0);
  });

  it('无瓦面网格返回 null', () => {
    expect(computeTileBatches(DEFAULT_BDATA, [], [])).toBeNull();
  });

  it('各屋顶样式统计（庑殿/歇山/盝顶/卷棚/平坐）', () => {
    const count = (style: number) => {
      const b = withStyle(style);
      const d = tileDataOf(b);
      const res = computeTileBatches(b, d.grids, d.ridge)!;
      return {
        all: res.all,
        cut: res.cut.length,
        boards: res.boards.length,
        cutRidge: res.cutRidge.length,
        grids: d.grids.length,
        ridge: d.ridge.length,
      };
    };
    const wudian = count(ROOF_STYLE.WUDIAN);
    expect(wudian.grids).toBe(2);
    expect(wudian.cut).toBe(368);
    expect(wudian.cutRidge).toBe(4);
    expect(wudian.all.ridge_back).toHaveLength(60);
    expect(wudian.all.ridge_taoshou).toHaveLength(4);

    const xieshan = count(ROOF_STYLE.XIESHAN);
    expect(xieshan.cut).toBe(364);
    expect(xieshan.cutRidge).toBe(20);
    expect(xieshan.all.ridge_back).toHaveLength(8);

    const luding = count(ROOF_STYLE.LUDING);
    expect(luding.boards).toBe(4);
    expect(luding.cutRidge).toBe(28);
    expect(luding.all.ridge_corner_chiwen).toHaveLength(8);
    expect(luding.all.ridge_back).toHaveLength(96);

    const xieshanJuanpeng = count(ROOF_STYLE.XIESHAN_JUANPENG);
    expect(xieshanJuanpeng.cut).toBe(312);
    expect(xieshanJuanpeng.cutRidge).toBe(12);

    const balcony = count(ROOF_STYLE.BALCONY);
    expect(balcony.ridge).toBe(0);
    expect(Object.keys(balcony.all).every((k) => k.startsWith('tile_'))).toBe(true);
    expect(balcony.all.tile_flat).toHaveLength(1428);
  });

  it('跨界瓦带切割平面；盝顶盖板进 boards 而非 all', () => {
    const b = withStyle(ROOF_STYLE.WUDIAN);
    const d = tileDataOf(b);
    const res = computeTileBatches(b, d.grids, d.ridge)!;
    expect(res.cut[0].plane.co).toHaveLength(2);
    expect(typeof res.cut[0].keepInside).toBe('boolean');
    expect(res.cut.every((c) => ['flat', 'circular', 'eave', 'drip'].includes(c.kind))).toBe(true);
    // 盝顶盖板进 boards 而非 all
    const lb = withStyle(ROOF_STYLE.LUDING);
    const ld = tileDataOf(lb);
    const lres = computeTileBatches(lb, ld.grids, ld.ridge)!;
    expect(lres.boards.length).toBeGreaterThan(0);
    expect(lres.all['board.box']).toBeUndefined();
    // LUDING 也有跨界瓦
    expect(lres.cut.length).toBeGreaterThan(0);
  });
});

describe('buildTileBatch / buildTileAssetLoader', () => {
  it('buildTileBatch：空矩阵返回 null；否则 InstancedMesh 带名称 / 阴影 / 包围球', () => {
    const geo = new BoxGeometry(1, 1, 1);
    const mat = new MeshStandardMaterial();
    expect(buildTileBatch('x.batch', geo, mat, [])).toBeNull();
    const m = buildTileBatch('node.batch', geo, mat, [
      new Matrix4().makeTranslation(0, 0, 0),
      new Matrix4().makeTranslation(2, 0, 0),
    ])!;
    expect(m.isInstancedMesh).toBe(true);
    expect(m.name).toBe('node.batch');
    expect(m.count).toBe(2);
    expect(m.castShadow).toBe(true);
    expect(m.receiveShadow).toBe(true);
    expect(m.frustumCulled).toBe(true);
    expect(m.boundingSphere).not.toBeNull();
  });

  it('缺资产 / 空矩阵 / 未知 node 返回空数组', () => {
    expect(buildTileAssetLoader(null, 'tile_flat', [new Matrix4()], 0)).toEqual([]);
    const scene = fakeTileScene();
    expect(buildTileAssetLoader(scene, 'tile_flat', [], 0)).toEqual([]);
    expect(buildTileAssetLoader(scene, 'nope', [new Matrix4()], 0)).toEqual([]);
  });

  it('手性拆批：正矩阵用原几何，镜像矩阵用镜像几何', () => {
    const scene = fakeTileScene();
    const mats = [new Matrix4().makeTranslation(1, 2, 3)];
    const proper = buildTileAssetLoader(scene, 'tile_flat', mats, 0);
    expect(proper).toHaveLength(1);
    expect(proper[0].name).toBe('tile_flat.batch');
    const mirrorM = new Matrix4().makeScale(-1, 1, 1);
    const both = buildTileAssetLoader(scene, 'tile_flat', [mats[0], mirrorM], 0);
    expect(both).toHaveLength(2);
    expect(both[0].name).toBe('tile_flat.batch');
    expect(both[1].name).toBe('tile_flat.batch');
    expect(both[0].geometry).not.toBe(both[1].geometry);
    expect(both[0].count).toBe(1);
    expect(both[1].count).toBe(1);
  });

  it('瓦色只改 Glaze / RidgeBeast（EndTile 龙纹保持原材质），colorIndex=0 不 clone', () => {
    const scene = fakeTileScene();
    const mats = [new Matrix4()];
    const zero = buildTileAssetLoader(scene, 'tile_eave', mats, 0);
    expect(zero).toHaveLength(2);
    expect(zero.map((m) => (m.material as Material).name).sort()).toEqual([
      'EndTile.Yellow',
      'Glaze.Yellow',
    ]);
    expect(
      zero.every(
        (m) =>
          (m.material as MeshStandardMaterial).color.getHexString() === 'c8912f' ||
          (m.material as MeshStandardMaterial).color.getHexString() === 'ffffff',
      ),
    ).toBe(true);

    const colored = buildTileAssetLoader(scene, 'tile_eave', mats, 1);
    const glaze = colored.find((m) => (m.material as Material).name === 'Glaze.Yellow')!;
    const end = colored.find((m) => (m.material as Material).name === 'EndTile.Yellow')!;
    const gm = glaze.material as MeshStandardMaterial;
    const em = end.material as MeshStandardMaterial;
    expect(gm.color.getHexString()).toBe('2f6b4f');
    expect(gm.side).toBe(DoubleSide);
    expect(em.color.getHexString()).toBe('ffffff');
    expect(em.side).not.toBe(DoubleSide);
  });

  it('RidgeBeast 跑兽也吃瓦色', () => {
    const scene = fakeTileScene();
    const out = buildTileAssetLoader(scene, 'paoshou_0', [new Matrix4()], 3);
    expect(out.length).toBeGreaterThan(0);
    const m = out[0].material as MeshStandardMaterial;
    expect(m.color.getHexString()).toBe('2b4b7a');
    expect(m.side).toBe(DoubleSide);
  });
});

describe('buildCutTiles / buildCutRidge / buildLudingBoards / buildBentRidges', () => {
  it('buildCutTiles：null / 空瓦件返回空；否则 tile.cut 双面投射接收', () => {
    expect(buildCutTiles(null, [], 0)).toEqual([]);
    const scene = fakeTileScene();
    const b = withStyle(ROOF_STYLE.WUDIAN);
    const d = tileDataOf(b);
    const res = computeTileBatches(b, d.grids, d.ridge)!;
    expect(buildCutTiles(scene, [], 0)).toEqual([]);
    const meshes = buildCutTiles(scene, res.cut, 1);
    expect(meshes.length).toBeGreaterThan(0);
    for (const m of meshes) {
      expect(m.name).toBe('tile.cut');
      expect(m.castShadow).toBe(true);
      expect(m.receiveShadow).toBe(true);
      expect((m.material as Material).side).toBe(DoubleSide);
    }
    expect(
      meshes.some((m) => (m.material as MeshStandardMaterial).color.getHexString() === '2f6b4f'),
    ).toBe(true);
  });

  it('buildCutRidge：null / 空件返回空；脊件接缝产出 ridge.cut', () => {
    expect(buildCutRidge(null, [], 0)).toEqual([]);
    const scene = fakeTileScene();
    const b = withStyle(ROOF_STYLE.LUDING);
    const d = tileDataOf(b);
    const res = computeTileBatches(b, d.grids, d.ridge)!;
    expect(buildCutRidge(scene, [], 0)).toEqual([]);
    const meshes = buildCutRidge(scene, res.cutRidge, 2);
    expect(meshes.length).toBeGreaterThan(0);
    for (const m of meshes) {
      expect(m.name).toBe('ridge.cut');
      expect(m.castShadow).toBe(true);
      expect(m.receiveShadow).toBe(true);
      expect((m.material as Material).side).toBe(DoubleSide);
    }
    // 跳过 BOARD_NODE（盖板另有盒件）
    expect(
      buildCutRidge(
        scene,
        res.cutRidge.filter((p) => p.node === 'board.box'),
        0,
      ),
    ).toEqual([]);
  });

  it('buildLudingBoards：单位盒 + 世界矩阵 + RAILING_RED + matrixAutoUpdate=false', () => {
    expect(buildLudingBoards([])).toEqual([]);
    const mats = [new Matrix4().makeTranslation(1, 2, 3), new Matrix4().makeTranslation(-1, 0, 0)];
    const out = buildLudingBoards(mats);
    expect(out).toHaveLength(2);
    for (const [i, m] of out.entries()) {
      expect(m.name).toBe('ridge.luding_board');
      expect(m.matrixAutoUpdate).toBe(false);
      expect(m.matrix.elements).toEqual(mats[i].elements);
      expect(m.castShadow).toBe(true);
      expect(m.receiveShadow).toBe(true);
      expect((m.material as MeshStandardMaterial).color.getHexString()).toBe(
        RAILING_RED.replace('#', ''),
      );
    }
  });

  it('buildBentRidges：缺资产 / 空 fronts 返回空；真弯补筒不投阴影（对齐对照件）', () => {
    expect(
      buildBentRidges(null, [], { tileScale: 1 } as never, 0, () => null as never, 'bent.cap'),
    ).toEqual([]);
    const scene = fakeTileScene();
    const b = DEFAULT_BDATA;
    const data = tileDataOf(b);
    const batches = computeTileBatches(b, data.grids, data.ridge)!;
    expect(batches).toBeTruthy();
    const root = buildTileLayer({ b, scene });
    const bent = namesOf(root).filter((n) => n.startsWith('bent.cap.'));
    expect(bent.length).toBeGreaterThan(0);
    let bentMesh: Mesh | null = null;
    root.traverse((o) => {
      if (o.name === 'bent.cap.0') bentMesh = o as Mesh;
    });
    expect(bentMesh).not.toBeNull();
    expect(bentMesh!.castShadow).toBe(false);
    expect(bentMesh!.receiveShadow).toBe(false);
    // 颜色：卷棚/山尖补筒亦吃剪边色
    const colored = buildTileLayer({ b: { ...b, tile_alt_color: 1 }, scene });
    let cm: MeshStandardMaterial | null = null;
    colored.traverse((o) => {
      if (o.name === 'bent.cap.0') cm = (o as Mesh).material as MeshStandardMaterial;
    });
    expect(cm!.color.getHexString()).toBe('2f6b4f');
    expect(cm!.side).toBe(DoubleSide);
  });
});

describe('buildTileLayer（TileLayer 等价）', () => {
  it('缺资产返回空 group（name=tile）', () => {
    const root = buildTileLayer({ b: DEFAULT_BDATA, scene: null });
    expect(root.name).toBe('tile');
    expect(root.children).toHaveLength(0);
  });

  it('默认样本：瓦面 + 屋脊子树节点齐全，瓦面不吃脊色 / 脊件吃剪边色', () => {
    const scene = fakeTileScene();
    const b = { ...DEFAULT_BDATA, tile_color: 1, tile_alt_color: 2 };
    const root = buildTileLayer({ b, scene });
    expect(root.name).toBe('tile');
    const names = namesOf(root);
    for (const key of [
      'tile_flat.batch',
      'tile_circular.batch',
      'tile_eave.batch',
      'tile_drip.batch',
    ]) {
      expect(names).toContain(key);
    }
    for (const key of [
      'ridge_top.batch',
      'ridge_chiwen.batch',
      'paoshou_0.batch',
      'ridge_chuishou.batch',
    ]) {
      expect(names).toContain(key);
    }
    // 非脊节点走瓦色（idx=1 → #2f6b4f），脊节点走剪边色（alt=2 → #6d6c68）
    const findMat = (node: string) => {
      let mat: MeshStandardMaterial | null = null;
      root.traverse((o) => {
        if (mat === null && (o as InstancedMesh).isInstancedMesh && o.name === `${node}.batch`) {
          mat = (o as InstancedMesh).material as MeshStandardMaterial;
        }
      });
      return mat!;
    };
    expect(findMat('tile_flat').color.getHexString()).toBe('2f6b4f');
    expect(findMat('ridge_top').color.getHexString()).toBe('6d6c68');
    expect(findMat('tile_flat').side).toBe(DoubleSide);
  });

  it('hideRidges：只出瓦面、不出任何脊件', () => {
    const scene = fakeTileScene();
    const root = buildTileLayer({ b: DEFAULT_BDATA, scene, hideRidges: true });
    const names = namesOf(root);
    expect(names.some((n) => n.startsWith('tile_'))).toBe(true);
    expect(names.some((n) => n.startsWith('ridge_'))).toBe(false);
    expect(names.some((n) => n.startsWith('paoshou_'))).toBe(false);
    expect(names.some((n) => n.startsWith('bent.'))).toBe(false);
  });

  it('cuts.target 分流：target=tile 只包瓦面子树并在其上挂裁剪', () => {
    const scene = fakeTileScene();
    const cut: ClipRegion = {
      mode: 'union',
      planes: [{ n: [1, 0, 0], d: 0 }],
      target: 'tile',
    };
    const root = buildTileLayer({ b: DEFAULT_BDATA, scene, cuts: [cut] });
    expect(root.name).toBe('tile');
    // 瓦面子树被包成 group；屋脊仍在根下
    const wrapped = root.children[0] as Group;
    expect(wrapped.type).toBe('Group');
    const wrappedNames = namesOf(wrapped);
    expect(wrappedNames.some((n) => n.startsWith('tile_'))).toBe(true);
    expect(wrappedNames.some((n) => n.startsWith('ridge_'))).toBe(false);
    expect(namesOf(root).some((n) => n.startsWith('ridge_'))).toBe(true);
    // 裁剪材质已挂 spliceKey
    expect(
      (firstMesh(wrapped).material as MeshStandardMaterial & { userData: { spliceKey?: string } })
        .userData.spliceKey,
    ).toBe('union|1,0,0,0.0000');
  });

  it('檐口瓦与板筒瓦一样继承瓦面裁剪；无 target:eave 时也不漏裁', () => {
    const scene = fakeTileScene();
    const cut: ClipRegion = {
      mode: 'union',
      planes: [{ n: [1, 0, 0], d: 0 }],
      target: 'tile',
    };
    const root = buildTileLayer({ b: DEFAULT_BDATA, scene, cuts: [cut] });
    const keyOf = (name: string): string | undefined => {
      let key: string | undefined;
      root.traverse((o) => {
        if (key === undefined && o.name === name) key = materialOf(o).userData.spliceKey;
      });
      return key;
    };
    expect(keyOf('tile_eave.batch')).toBe('union|1,0,0,0.0000');
    expect(keyOf('tile_drip.batch')).toBe('union|1,0,0,0.0000');
    expect(keyOf('tile_flat.batch')).toBe('union|1,0,0,0.0000');
    expect(keyOf('tile_circular.batch')).toBe('union|1,0,0,0.0000');
    expect(keyOf('ridge_top.batch')).toBeUndefined();
  });

  it('cuts.target 分流：target=eave 只裁檐口瓦（tile_eave / tile_drip），不碰板筒瓦与屋脊', () => {
    const scene = fakeTileScene();
    const cut: ClipRegion = {
      mode: 'union',
      planes: [{ n: [1, 0, 0], d: 0 }],
      target: 'eave',
    };
    const root = buildTileLayer({ b: DEFAULT_BDATA, scene, cuts: [cut] });
    const keyOf = (name: string): string | undefined => {
      let key: string | undefined;
      root.traverse((o) => {
        if (key === undefined && o.name === name) key = materialOf(o).userData.spliceKey;
      });
      return key;
    };
    expect(keyOf('tile_eave.batch')).toBe('union|1,0,0,0.0000');
    expect(keyOf('tile_drip.batch')).toBe('union|1,0,0,0.0000');
    expect(keyOf('tile_flat.batch')).toBeUndefined();
    expect(keyOf('tile_circular.batch')).toBeUndefined();
    expect(keyOf('ridge_top.batch')).toBeUndefined();
  });

  it('ridgeExempt：屋脊不裁；缺省时屋脊按 target=ridge 区域包组裁剪', () => {
    const scene = fakeTileScene();
    const cut: ClipRegion = {
      mode: 'union',
      planes: [{ n: [0, 1, 0], d: -0.5 }],
      target: 'ridge',
    };
    // 只裁屋脊：瓦面不包（瓦面区域为空），屋脊包组并挂 spliceKey
    const clipped = buildTileLayer({ b: DEFAULT_BDATA, scene, cuts: [cut] });
    const tileMesh = clipped.children.find(
      (c) =>
        c.name.startsWith('tile_') ||
        (c as Group).children?.some((g) => g.name.startsWith('tile_')),
    );
    expect(tileMesh).toBeDefined();
    // 找一个脊件材质，带 spliceKey
    let ridgeKey: string | undefined;
    clipped.traverse((o) => {
      if (ridgeKey === undefined && o.name === 'ridge_top.batch') {
        ridgeKey = materialOf(o).userData.spliceKey;
      }
    });
    expect(ridgeKey).toBe('union|0,1,0,-0.5000');
    // 瓦面材质不裁
    let tileKey: string | undefined;
    clipped.traverse((o) => {
      if (tileKey === undefined && o.name === 'tile_flat.batch') {
        tileKey = materialOf(o).userData.spliceKey;
      }
    });
    expect(tileKey).toBeUndefined();

    // ridgeExempt：屋脊原样放根下（不挂裁剪）
    const exempt = buildTileLayer({ b: DEFAULT_BDATA, scene, cuts: [cut], ridgeExempt: true });
    let exemptKey: string | undefined = '__unset';
    exempt.traverse((o) => {
      if (exemptKey === '__unset' && o.name === 'ridge_top.batch') {
        exemptKey = materialOf(o).userData.spliceKey;
      }
    });
    expect(exemptKey).toBeUndefined();
  });

  it('无裁剪切含 intersect 时走 shader 裁剪（嵌套 splice 子树）', () => {
    const scene = fakeTileScene();
    const cut: ClipRegion = {
      mode: 'intersect',
      planes: [
        { n: [1, 0, 0], d: 0 },
        { n: [0, 0, 1], d: 0 },
      ],
      target: 'tile',
    };
    const root = buildTileLayer({ b: DEFAULT_BDATA, scene, cuts: [cut] });
    let code: string | undefined;
    root.traverse((o) => {
      if (code === undefined && o.name === 'tile_flat.batch') {
        code = materialOf(o).userData.acaSpliceCode;
      }
    });
    expect(typeof code).toBe('string');
    expect(code).toContain('intersect:');
  });

  it('依赖键常量与 TileLayer 口径一致', () => {
    expect(TILE_DEPS).toEqual(expect.arrayContaining(['roof_style']));
    expect(TILE_APPEARANCE_DEPS).toEqual(expect.arrayContaining(['tile_color', 'tile_alt_color']));
    expect(TILE_ASSET_URL).toContain('/models/tile/');
  });
});
