// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  BoxGeometry,
  DoubleSide,
  FrontSide,
  Group,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  Quaternion,
  Vector3,
  type InstancedMesh,
} from 'three';
import {
  DEFAULT_BDATA,
  dgMasked,
  getDgFangData,
  getDougongLayout,
  layoutGap,
  roofOrigin,
  type BData,
  type DgMask,
  type DgPlacement,
} from '../../core/spec';
import { assetUrl } from '../../assetUrl';
import { up } from '../geom';
import { instanceQuaternion } from '../instance';
import { isSharedResource } from './dispose';
import {
  buildDgFangs,
  buildDgKindLayer,
  buildDougong,
  buildPingbanfangs,
  dgParts,
  dgStyleOf,
  dgTemplateUrl,
  dgYaw,
  stretchTiaojian,
  DG_BOARD_BASE_DIM,
  DG_BOARD_S_BASE_DIM,
  DG_TIAOYAN_BASE_DIM,
  PINGBANFANG_BASE_DIM,
} from './dougong';
import { FANG_BIG_BASE_DIM } from './efang';

function fakeSolidScene(): Group {
  const scene = new Group();
  const mesh = new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial({ color: '#cccccc' }));
  mesh.name = 'solidMesh';
  scene.add(mesh);
  return scene;
}

/** 仿 dg-lod 模板：scene → root(带展示位偏移) → mesh（z ∈ [−depth/2, depth/2]） */
function fakeDgTemplate(depth = 1): {
  scene: Group;
  root: Group;
  mesh: Mesh;
  geometry: BoxGeometry;
  material: MeshStandardMaterial;
} {
  const geometry = new BoxGeometry(1, 1, depth);
  const material = new MeshStandardMaterial({ color: '#ffffff', side: DoubleSide });
  const mesh = new Mesh(geometry, material);
  mesh.name = 'body';
  const root = new Group();
  root.position.set(-22.5, 0, -6.5);
  root.add(mesh);
  const scene = new Group();
  scene.add(root);
  return { scene, root, mesh, geometry, material };
}

const placement = (
  p: Partial<DgPlacement> & Pick<DgPlacement, 'id' | 'x' | 'y' | 'rz'>,
): DgPlacement => ({
  kind: 'fillgap',
  mirrorX: false,
  mirrorY: false,
  tail: 0,
  alt: false,
  ...p,
});

function expectMatrix(got: Matrix4, expected: Matrix4): void {
  for (let i = 0; i < 16; i += 1) expect(got.elements[i]).toBeCloseTo(expected.elements[i], 5);
}

function instancesOf(root: Group): InstancedMesh[] {
  const out: InstancedMesh[] = [];
  root.traverse((o) => {
    if ((o as InstancedMesh).isInstancedMesh === true) out.push(o as InstancedMesh);
  });
  return out;
}

function anchorsOf(root: Group): Group[] {
  return root.children.filter((c) => c.name.startsWith('dg.')) as Group[];
}

describe('斗栱常量 / 工具（builders/dougong）', () => {
  it('dgStyleOf：已导出档位原样，未知 / 越界回退 2', () => {
    expect(dgStyleOf(0)).toBe(0);
    expect(dgStyleOf(5)).toBe(5);
    expect(dgStyleOf(6)).toBe(2);
    expect(dgStyleOf(-1)).toBe(2);
  });

  it('dgTemplateUrl：平坐优先 balcony 资产；缺平坐平身科档位回退屋面资产', () => {
    expect(dgTemplateUrl('pillar', 2, false)).toBe(assetUrl('/models/dg-lod/pillar-2.glb'));
    expect(dgTemplateUrl('pillar', 2, true)).toBe(assetUrl('/models/dg-lod/balcony-pillar-2.glb'));
    expect(dgTemplateUrl('fillgap', 2, true)).toBe(
      assetUrl('/models/dg-lod/balcony-fillgap-2.glb'),
    );
    // 一斗三升没有平坐平身科：回退屋面
    expect(dgTemplateUrl('fillgap', 0, true)).toBe(assetUrl('/models/dg-lod/fillgap-0.glb'));
    // 越界档位归一为 2
    expect(dgTemplateUrl('corner', 9, false)).toBe(assetUrl('/models/dg-lod/corner-2.glb'));
    expect(dgTemplateUrl('corner', 9, true)).toBe(assetUrl('/models/dg-lod/balcony-corner-2.glb'));
  });

  it('dgYaw：按位置推算（前后檐 / 两山 / 角科），八边形 yaw 覆盖优先', () => {
    expect(dgYaw('corner', placement({ id: 'c', x: 0, y: 0, rz: 0 }))).toBeCloseTo(Math.PI / 2, 6);
    // 前后檐：y<0 → π，y>0 → 0
    expect(dgYaw('fillgap', placement({ id: 'f1', x: 0, y: -2, rz: 0 }))).toBeCloseTo(Math.PI, 6);
    expect(dgYaw('fillgap', placement({ id: 'f2', x: 0, y: 2, rz: Math.PI }))).toBeCloseTo(0, 6);
    // 两山：x>0 → π/2，x<0 → −π/2
    expect(dgYaw('pillar', placement({ id: 'p1', x: 3, y: 0, rz: Math.PI / 2 }))).toBeCloseTo(
      Math.PI / 2,
      6,
    );
    expect(dgYaw('pillar', placement({ id: 'p2', x: -3, y: 0, rz: Math.PI / 2 }))).toBeCloseTo(
      -Math.PI / 2,
      6,
    );
    // yaw 覆盖（补间斗栱）
    expect(dgYaw('fillgap', placement({ id: 'f3', x: 0, y: -2, rz: 0, yaw: 0.37 }))).toBe(0.37);
  });

  it('stretchTiaojian：只改克隆几何的梁尾端面（z ≤ zMin+eps → −tail/s），模板几何不动', () => {
    const { scene, geometry } = fakeDgTemplate(1);
    const clone = scene.clone(true);
    stretchTiaojian(clone, 0.8, 0.8);
    const mesh = clone.children[0].children[0] as Mesh;
    expect(mesh.geometry).not.toBe(geometry);
    const pos = mesh.geometry.getAttribute('position');
    let zMin = Infinity;
    let zMax = -Infinity;
    for (let i = 0; i < pos.count; i += 1) {
      zMin = Math.min(zMin, pos.getZ(i));
      zMax = Math.max(zMax, pos.getZ(i));
    }
    expect(zMin).toBeCloseTo(-0.8 / 0.8, 6);
    expect(zMax).toBeCloseTo(0.5, 6);
    // 模板原几何不受影响
    const tpos = geometry.getAttribute('position');
    let tMin = Infinity;
    for (let i = 0; i < tpos.count; i += 1) tMin = Math.min(tMin, tpos.getZ(i));
    expect(tMin).toBeCloseTo(-0.5, 6);
    // 目标与原始 zMin 已一致：不重建几何
    const same = scene.clone(true);
    const before = (same.children[0].children[0] as Mesh).geometry;
    stretchTiaojian(same, 0.4, 0.8); // 原始 zMin = -0.5，target = -0.5
    expect((same.children[0].children[0] as Mesh).geometry).toBe(before);
  });

  it('dgParts：拆出 mesh 的几何 / 材质 / 名称（无名按 partN）', () => {
    const root = new Group();
    const g1 = new BoxGeometry(1, 1, 1);
    const m1 = new MeshStandardMaterial();
    const a = new Mesh(g1, m1);
    a.name = 'head';
    const b = new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial());
    root.add(a, b);
    const parts = dgParts(root);
    expect(parts.length).toBe(2);
    expect(parts[0]).toEqual({ geometry: g1, material: m1, name: 'head' });
    expect(parts[1].name).toBe('part1');
  });
});

describe('平板枋（buildPingbanfangs）', () => {
  const b: BData = DEFAULT_BDATA;

  it('mirrorX / mirrorY 展开、cutHalf 裁半长、dim / 位置 / 朝向与 Pingbanfangs 一致', () => {
    const items = getDougongLayout(b).pingbanfang;
    expect(items.length).toBe(2);
    const root = buildPingbanfangs(items, null, fakeSolidScene());
    expect(root.name).toBe('pingbanfangs');
    expect(root.children.length).toBe(4);

    const item0 = items.find((p) => !p.mirrorX && p.mirrorY)!;
    const item1 = items.find((p) => p.mirrorX && !p.mirrorY)!;
    const names = root.children.map((c) => c.name);
    expect(names).toEqual([
      `pingbanfang.0.1.-1`,
      `pingbanfang.0.1.1`,
      `pingbanfang.1.-1.1`,
      `pingbanfang.1.1.1`,
    ]);
    // 第一根：前后檐两根（±y），不裁
    for (const [i, sy] of [
      [0, -1],
      [1, 1],
    ] as const) {
      const node = root.children[i];
      expect(node.position.toArray()).toEqual(up(item0.cx, item0.cy * sy, item0.cz));
      expect(node.scale.x).toBeCloseTo(item0.lx / PINGBANFANG_BASE_DIM[0], 5);
      expect(node.scale.y).toBeCloseTo(item0.lh / PINGBANFANG_BASE_DIM[1], 5);
      expect(node.scale.z).toBeCloseTo(item0.lw / PINGBANFANG_BASE_DIM[2], 5);
    }
    // 第二根：两山（±x），cutHalf 裁成 2×|cutHalf|，绕 Y 转 −rz
    expect(item1.cutHalf).toBeDefined();
    const len = Math.abs(item1.cutHalf!) * 2;
    for (const [i, sx] of [
      [2, -1],
      [3, 1],
    ] as const) {
      const node = root.children[i];
      expect(node.position.toArray()).toEqual(up(item1.cx * sx, item1.cy, item1.cz));
      expect(node.scale.x).toBeCloseTo(len / PINGBANFANG_BASE_DIM[0], 5);
      expect(node.scale.y).toBeCloseTo(item1.lh / PINGBANFANG_BASE_DIM[1], 5);
      expect(node.scale.z).toBeCloseTo(item1.lw / PINGBANFANG_BASE_DIM[2], 5);
      const expectedQ = new Quaternion()
        .setFromAxisAngle(new Vector3(0, 1, 0), -item1.rz)
        .multiply(instanceQuaternion([0, 0, 0]));
      expect(node.quaternion.angleTo(expectedQ)).toBeCloseTo(0, 6);
    }
  });

  it('隐藏掩码（dgMasked withWindow=false）整侧隐藏；缺资产返回空组', () => {
    const items = getDougongLayout(b).pingbanfang;
    const hide: DgMask = { rules: [{ axis: 'y', side: -1, panel: true }] };
    const root = buildPingbanfangs(items, hide, fakeSolidScene());
    // 第一根 y = −4.576 那件被隐藏（y*side > 0）；对称的 +4.576 保留；两山 cy=0 不受影响
    expect(root.children.map((c) => c.name)).toEqual([
      'pingbanfang.0.1.-1',
      'pingbanfang.1.-1.1',
      'pingbanfang.1.1.1',
    ]);
    expect(buildPingbanfangs(items, null, null).children.length).toBe(0);
  });
});

describe('斗栱合批（buildDgKindLayer）', () => {
  const yawAxis = new Vector3(0, 1, 0);

  it('同种斗栱合批：InstancedMesh 名 / 矩阵 / 标记 / 共享 + 每朵空锚点；模板根节点归零不污染原场景', () => {
    const tpl = fakeDgTemplate(1);
    const items = [
      placement({ id: 'fillgap.a', x: 1, y: -2, rz: 0 }),
      placement({ id: 'fillgap.b', x: -1, y: 2, rz: 0 }),
    ];
    const scale: [number, number, number] = [0.8, 0.8, 0.8];
    const layer = buildDgKindLayer({
      kind: 'fillgap',
      style: 2,
      items,
      scale,
      baseZ: 0.128,
      template: tpl.scene,
    });
    expect(layer.name).toBe('dougong.fillgap');
    expect(layer.position.toArray()).toEqual([0, 0.128, 0]);
    expect(layer.children.length).toBe(3);

    const batch = layer.children[0] as InstancedMesh;
    expect(batch.isInstancedMesh).toBe(true);
    expect(batch.name).toBe('dgbatch.fillgap.static.body');
    expect(batch.count).toBe(2);
    expect(batch.castShadow).toBe(true);
    expect(batch.receiveShadow).toBe(true);
    expect(batch.frustumCulled).toBe(true);
    expect(batch.userData).toEqual({
      kind: 'fillgap',
      variant: 'static',
      part: 'body',
      count: 2,
      balcony: false,
    });
    expect(batch.geometry).toBe(tpl.geometry);
    expect(isSharedResource(batch.geometry)).toBe(true);
    expect(isSharedResource(tpl.material)).toBe(true);
    // prepareStageAsset 把克隆共享的基座材质归一到 FrontSide
    expect(tpl.material.side).toBe(FrontSide);

    const got = new Matrix4();
    items.forEach((it, i) => {
      batch.getMatrixAt(i, got);
      const expected = new Matrix4().compose(
        new Vector3(...up(it.x, it.y, 0)),
        new Quaternion().setFromAxisAngle(yawAxis, dgYaw('fillgap', it)),
        new Vector3(...scale),
      );
      expectMatrix(got, expected);
    });

    const anchors = anchorsOf(layer);
    expect(anchors.length).toBe(2);
    anchors.forEach((a, i) => {
      const it = items[i];
      expect(a.name).toBe(`dg.${it.id}`);
      expect(a.position.toArray()).toEqual(up(it.x, it.y, 0));
      expect(a.rotation.y).toBeCloseTo(dgYaw('fillgap', it), 6);
      expect(a.scale.toArray()).toEqual(scale);
      expect(a.userData).toEqual({
        anchor: true,
        kind: 'fillgap',
        variant: 'static',
        id: it.id,
      });
    });
    // 模板原场景根节点保留展示位偏移（builder 只动 clone）
    expect(tpl.root.position.toArray()).toEqual([-22.5, 0, -6.5]);
  });

  it('模板未就绪 / 空列表：空 group（仍带 baseZ 位移）', () => {
    const items = [placement({ id: 'x', x: 0, y: -2, rz: 0 })];
    const noTpl = buildDgKindLayer({
      kind: 'fillgap',
      style: 2,
      items,
      scale: [1, 1, 1],
      baseZ: 0.128,
      template: null,
    });
    expect(noTpl.children.length).toBe(0);
    expect(noTpl.position.y).toBe(0.128);
    const empty = buildDgKindLayer({
      kind: 'fillgap',
      style: 2,
      items: [],
      scale: [1, 1, 1],
      baseZ: 0.128,
      template: fakeDgTemplate().scene,
    });
    expect(empty.children.length).toBe(0);
  });

  it('柱头科按 tail 分变体并拉伸克隆几何（非共享）；平坐档退化为 static 共用模板几何', () => {
    const tpl = fakeDgTemplate(1);
    const items = [
      placement({ id: 'p.a', kind: 'pillar', x: 0, y: 0, rz: 0, tail: 0.3 }),
      placement({ id: 'p.b', kind: 'pillar', x: 0, y: 0, rz: 0, tail: 0.6 }),
    ];
    const layer = buildDgKindLayer({
      kind: 'pillar',
      style: 2,
      items,
      scale: [1.5, 1.5, 1.5],
      baseZ: 0,
      template: tpl.scene,
    });
    const batches = instancesOf(layer);
    expect(batches.map((m) => m.name)).toEqual([
      'dgbatch.pillar.0.3000.body',
      'dgbatch.pillar.0.6000.body',
    ]);
    for (const batch of batches) {
      expect(batch.count).toBe(1);
      expect(batch.name).toBe(`dgbatch.pillar.${batch.userData.variant}.body`);
      expect(batch.geometry).not.toBe(tpl.geometry);
      expect(isSharedResource(batch.geometry)).toBe(false);
      const expectedTail = batch.name.includes('0.3000') ? 0.3 : 0.6;
      const pos = batch.geometry.getAttribute('position');
      let zMin = Infinity;
      for (let i = 0; i < pos.count; i += 1) zMin = Math.min(zMin, pos.getZ(i));
      expect(zMin).toBeCloseTo(-expectedTail / 1.5, 6);
    }
    expect(isSharedResource(tpl.geometry)).toBe(true);

    // 平坐档（balcony=true）：柱头科不再按 tail 分组
    const tpl2 = fakeDgTemplate(1);
    const layer2 = buildDgKindLayer({
      kind: 'pillar',
      style: 2,
      items,
      scale: [1.5, 1.5, 1.5],
      baseZ: 0,
      balcony: true,
      template: tpl2.scene,
    });
    const batches2 = instancesOf(layer2);
    expect(batches2.length).toBe(1);
    expect(batches2[0].name).toBe('dgbatch.pillar.static.body');
    expect(batches2[0].count).toBe(2);
    expect(batches2[0].userData.balcony).toBe(true);
    expect(batches2[0].geometry).toBe(tpl2.geometry);
  });
});

describe('斗栱枋子（buildDgFangs）', () => {
  const b: BData = DEFAULT_BDATA;
  const gap = layoutGap(b);

  it('DEFAULT_BDATA：栱垫板按攒切块合批，通长枋 / 挑檐枋按资产逐个建（名 / 位置 / 缩放 / 朝向）', () => {
    const items = getDgFangData(b).items;
    expect(items.length).toBe(20);
    const boards = items.filter((f) => f.kind === 'board');
    const others = items.filter((f) => f.kind !== 'board');
    expect(boards.length).toBe(6);
    expect(others.length).toBe(14);

    const boardPieces = boards.reduce(
      (n, f) => n + Math.max(1, Math.floor((f.len + 0.001) / (gap || f.len))),
      0,
    );
    const root = buildDgFangs({
      items,
      dgGap: gap,
      smallBoard: false,
      assets: {
        fangBig: fakeSolidScene(),
        dgTiaoyan: fakeSolidScene(),
        dgBoard: fakeSolidScene(),
        dgBoardS: fakeSolidScene(),
      },
    });
    expect(root.name).toBe('dgfangs');
    expect(root.children.length).toBe(1 + others.length);

    const boardGroup = root.children[0] as Group;
    expect(boardGroup.name).toBe('dgf.board.batch');
    const boardBatch = boardGroup.children[0] as InstancedMesh;
    expect(boardBatch.isInstancedMesh).toBe(true);
    expect(boardBatch.name).toBe('dgf.board.batch.0p');
    expect(boardBatch.count).toBe(boardPieces);
    expect(boardBatch.castShadow).toBe(true);
    expect(boardBatch.receiveShadow).toBe(true);
    expect(boardBatch.frustumCulled).toBe(true);

    // 第一块垫板实例矩阵：compose(up(x + off, y, z), rotY(−rz), w/base，h/base，厚度比)
    const firstBoard = boards[0];
    const count = Math.max(1, Math.floor((firstBoard.len + 0.001) / (gap || firstBoard.len)));
    const w = firstBoard.len / count;
    const alongY = Math.abs(Math.sin(firstBoard.rz)) > 0.5;
    const off = 0.5 * w - firstBoard.len / 2;
    const expected = new Matrix4().compose(
      new Vector3(
        ...up(firstBoard.x + (alongY ? 0 : off), firstBoard.y + (alongY ? off : 0), firstBoard.z),
      ),
      new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), -firstBoard.rz),
      new Vector3(
        w / DG_BOARD_BASE_DIM[0],
        firstBoard.h / DG_BOARD_BASE_DIM[1],
        firstBoard.w / DG_BOARD_BASE_DIM[2],
      ),
    );
    const got = new Matrix4();
    boardBatch.getMatrixAt(0, got);
    expectMatrix(got, expected);

    others.forEach((f, k) => {
      const node = root.children[1 + k];
      expect(node.name).toBe(`dgf.${f.kind}.${f.id}`);
      expect(node.position.toArray()).toEqual(up(f.x, f.y, f.z));
      const base = f.kind === 'tiaoyan' ? DG_TIAOYAN_BASE_DIM : FANG_BIG_BASE_DIM;
      expect(node.scale.x).toBeCloseTo(f.len / base[0], 5);
      expect(node.scale.y).toBeCloseTo(f.h / base[1], 5);
      expect(node.scale.z).toBeCloseTo(f.w / base[2], 5);
      const q = new Quaternion()
        .setFromAxisAngle(new Vector3(0, 1, 0), -f.rz)
        .multiply(instanceQuaternion([0, 0, 0]));
      expect(node.quaternion.angleTo(q)).toBeCloseTo(0, 6);
    });
    expect(others.some((f) => f.kind === 'tiaoyan')).toBe(true);
    expect(others.some((f) => f.kind === 'fang')).toBe(true);
  });

  it('小号垫板走 dg_board_s（高 0.256 缩放）；缺垫板 / 全缺资产不抛错', () => {
    const items = getDgFangData(b).items;
    const boards = items.filter((f) => f.kind === 'board');
    const others = items.filter((f) => f.kind !== 'board');
    const root = buildDgFangs({
      items,
      dgGap: gap,
      smallBoard: true,
      assets: {
        fangBig: fakeSolidScene(),
        dgTiaoyan: fakeSolidScene(),
        dgBoardS: fakeSolidScene(),
      },
    });
    const boardBatch = (root.children[0] as Group).children[0] as InstancedMesh;
    const firstBoard = boards[0];
    const got = new Matrix4();
    boardBatch.getMatrixAt(0, got);
    const scale = new Vector3();
    const pos = new Vector3();
    const q = new Quaternion();
    got.decompose(pos, q, scale);
    expect(scale.y).toBeCloseTo(firstBoard.h / DG_BOARD_S_BASE_DIM[1], 5);

    // 缺垫板资产：不出 board batch，枋照常
    const noBoard = buildDgFangs({
      items,
      dgGap: gap,
      smallBoard: false,
      assets: { fangBig: fakeSolidScene(), dgTiaoyan: fakeSolidScene() },
    });
    expect(noBoard.children.length).toBe(others.length);
    expect(noBoard.children.some((c) => c.name === 'dgf.board.batch')).toBe(false);

    // 全缺：空 group
    expect(buildDgFangs({ items, dgGap: gap, smallBoard: false }).children.length).toBe(0);
  });
});

describe('斗栱层（buildDougong）', () => {
  const b: BData = DEFAULT_BDATA;

  function defaultAssets() {
    return {
      pingbanfang: fakeSolidScene(),
      fangBig: fakeSolidScene(),
      dgTiaoyan: fakeSolidScene(),
      dgBoard: fakeSolidScene(),
      dgBoardS: fakeSolidScene(),
      dgTemplates: {
        [dgTemplateUrl('corner', 2, false)]: fakeDgTemplate().scene,
        [dgTemplateUrl('pillar', 2, false)]: fakeDgTemplate().scene,
        [dgTemplateUrl('fillgap', 2, false)]: fakeDgTemplate().scene,
      },
    };
  }

  it('DEFAULT_BDATA：平板枋 → 柱头科 → 平身科 → 枋子；无角科不挂角科层', () => {
    const L = getDougongLayout(b);
    const F = getDgFangData(b);
    expect(L.items.length).toBe(40);
    expect(L.items.some((i) => i.kind === 'corner')).toBe(false);
    const root = buildDougong({ b, assets: defaultAssets() });
    expect(root.name).toBe('dougong');
    expect(root.children.map((c) => c.name)).toEqual([
      'pingbanfangs',
      'dougong.pillar',
      'dougong.fillgap',
      'dgfangs',
    ]);

    const pingban = root.children[0] as Group;
    expect(pingban.children.length).toBe(4);

    const pillarItems = L.items.filter((i) => i.kind === 'pillar');
    const variants = new Set(pillarItems.map((i) => i.tail.toFixed(4)));
    const pillarLayer = root.children[1] as Group;
    expect(pillarLayer.position.y).toBe(L.baseZ);
    const pillarBatches = instancesOf(pillarLayer);
    expect(pillarBatches.length).toBe(variants.size);
    expect(pillarBatches.reduce((n, m) => n + m.count, 0)).toBe(pillarItems.length);
    expect(anchorsOf(pillarLayer).length).toBe(pillarItems.length);

    const fillItems = L.items.filter((i) => i.kind === 'fillgap');
    const fillLayer = root.children[2] as Group;
    expect(fillLayer.position.y).toBe(L.baseZ);
    const fillBatches = instancesOf(fillLayer);
    expect(fillBatches.length).toBe(1);
    expect(fillBatches[0].name).toBe('dgbatch.fillgap.static.body');
    expect(fillBatches[0].count).toBe(fillItems.length);
    expect(anchorsOf(fillLayer).length).toBe(fillItems.length);

    const dgfangs = root.children[3] as Group;
    const others = F.items.filter((f) => f.kind !== 'board');
    expect(dgfangs.children.length).toBe(1 + others.length);
  });

  it('use_dg=false 返回空 group；模板缺失时对应层为空但平板枋 / 枋子照常', () => {
    expect(
      buildDougong({ b: { ...b, use_dg: false }, assets: defaultAssets() }).children.length,
    ).toBe(0);
    const assets = { ...defaultAssets(), dgTemplates: {} };
    const root = buildDougong({ b, assets });
    expect(root.children.map((c) => c.name)).toEqual([
      'pingbanfangs',
      'dougong.pillar',
      'dougong.fillgap',
      'dgfangs',
    ]);
    expect((root.children[1] as Group).children.length).toBe(0);
    expect((root.children[2] as Group).children.length).toBe(0);
    expect((root.children[3] as Group).children.length).toBeGreaterThan(0);
  });

  it('平坐（roof_style=9）：用 balcony 模板、柱头科不分 tail、高于楼板面的枋被裁掉', () => {
    const b9: BData = { ...b, roof_style: 9 };
    const L = getDougongLayout(b9);
    const F = getDgFangData(b9);
    const assets9 = {
      ...defaultAssets(),
      dgTemplates: {
        [dgTemplateUrl('corner', 2, true)]: fakeDgTemplate().scene,
        [dgTemplateUrl('pillar', 2, true)]: fakeDgTemplate().scene,
        [dgTemplateUrl('fillgap', 2, true)]: fakeDgTemplate().scene,
      },
    };
    const root = buildDougong({ b: b9, assets: assets9 });
    // 平坐四角照样有角科（用 balcony 矮资产）
    expect(L.items.some((i) => i.kind === 'corner')).toBe(true);
    expect(root.children.map((c) => c.name)).toEqual([
      'pingbanfangs',
      'dougong.corner',
      'dougong.pillar',
      'dougong.fillgap',
      'dgfangs',
    ]);
    const cornerBatches = instancesOf(root.children[1] as Group);
    expect(cornerBatches.length).toBeGreaterThan(0);
    expect(cornerBatches.every((m) => m.userData.balcony === true)).toBe(true);
    const pillarBatches = instancesOf(root.children[2] as Group);
    expect(pillarBatches.length).toBe(1);
    expect(pillarBatches[0].userData.variant).toBe('static');
    expect(pillarBatches[0].userData.balcony).toBe(true);
    expect(pillarBatches[0].count).toBe(L.items.filter((i) => i.kind === 'pillar').length);

    const deckTopRel = roofOrigin(b9) + 2 * b9.DK - (b9.platform_height + b9.pillar_height);
    const kept = F.items.filter((it) => it.z + it.h / 2 <= deckTopRel + 1e-6);
    expect(kept.length).toBeLessThan(F.items.length);
    const keptBoardPieces = kept
      .filter((f) => f.kind === 'board')
      .reduce((n, f) => n + Math.max(1, Math.floor((f.len + 0.001) / (layoutGap(b9) || f.len))), 0);
    const dgfangs = root.children[4] as Group;
    expect(dgfangs.children.length).toBe(
      (keptBoardPieces > 0 ? 1 : 0) + kept.filter((f) => f.kind !== 'board').length,
    );
  });

  it('拼接缝掩码 hide：平板枋（withWindow=false）/ 斗栱 / 枋子按 dgMasked 口径收掉', () => {
    const hide: DgMask = { rules: [{ axis: 'y', side: -1, panel: true }] };
    const L = getDougongLayout(b);
    const F = getDgFangData(b);
    const root = buildDougong({ b, hide, assets: defaultAssets() });
    const pingban = root.children[0] as Group;
    let pingbanExpected = 0;
    for (const p of L.pingbanfang) {
      for (const sx of p.mirrorX ? [-1, 1] : [1]) {
        for (const sy of p.mirrorY ? [-1, 1] : [1]) {
          if (!dgMasked(hide, p.cx * sx, p.cy * sy, false)) pingbanExpected += 1;
        }
      }
    }
    expect(pingban.children.length).toBe(pingbanExpected);
    expect(pingbanExpected).toBe(3);

    const pillarItems = L.items.filter((i) => i.kind === 'pillar' && !dgMasked(hide, i.x, i.y));
    const fillItems = L.items.filter((i) => i.kind === 'fillgap' && !dgMasked(hide, i.x, i.y));
    expect(anchorsOf(root.children[1] as Group).length).toBe(pillarItems.length);
    expect(anchorsOf(root.children[2] as Group).length).toBe(fillItems.length);
    expect(fillItems.length).toBeLessThan(L.items.filter((i) => i.kind === 'fillgap').length);

    const kept = F.items.filter((it) => !dgMasked(hide, it.x, it.y, it.kind === 'board'));
    expect(kept.length).toBeLessThan(F.items.length);
    const keptBoardPieces = kept
      .filter((f) => f.kind === 'board')
      .reduce((n, f) => n + Math.max(1, Math.floor((f.len + 0.001) / (layoutGap(b) || f.len))), 0);
    const dgfangs = root.children[3] as Group;
    expect(dgfangs.children.length).toBe(
      (keptBoardPieces > 0 ? 1 : 0) + kept.filter((f) => f.kind !== 'board').length,
    );
  });

  it('带 window + panel 的拼接缝掩码：按间栱垫板走窗口，通长枋整侧收掉', () => {
    const hide: DgMask = {
      rules: [{ axis: 'y', side: 1, window: { axis: 'x', min: -1, max: 1 }, panel: true }],
    };
    const F = getDgFangData(b);
    // 窗口外、同侧的按间栱垫板：整侧口径会误隐藏，带窗口口径必须保留
    const boardsOutsideWindow = F.items.filter(
      (it) =>
        it.kind === 'board' &&
        it.y > 0 &&
        Math.abs(it.x) > 1 &&
        dgMasked(hide, it.x, it.y, false) === true &&
        dgMasked(hide, it.x, it.y, true) === false,
    );
    expect(boardsOutsideWindow.length).toBeGreaterThan(0);
    const kept = F.items.filter((it) => !dgMasked(hide, it.x, it.y, it.kind === 'board'));
    const expectedBoardPieces = kept
      .filter((f) => f.kind === 'board')
      .reduce((n, f) => n + Math.max(1, Math.floor((f.len + 0.001) / (layoutGap(b) || f.len))), 0);
    const root = buildDougong({ b, hide, assets: defaultAssets() });
    const dgfangs = root.children.find((c) => c.name === 'dgfangs') as Group;
    const boardGroup = dgfangs.children.find((c) => c.name === 'dgf.board.batch') as Group;
    const boardBatch = boardGroup?.children[0] as InstancedMesh;
    expect(boardBatch.count).toBe(expectedBoardPieces);
    expect(boardBatch.count).toBeGreaterThan(0);
    // 同侧通长枋按 panel=true 整侧收掉
    for (const f of F.items.filter((it) => it.kind !== 'board' && dgMasked(hide, it.x, it.y, false))) {
      expect(dgfangs.children.some((c) => c.name === `dgf.${f.kind}.${f.id}`)).toBe(false);
    }
  });
});
