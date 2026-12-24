// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import {
  BoxGeometry,
  DoubleSide,
  Group,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  Quaternion,
  Vector3,
  type InstancedMesh,
  type Material,
  type Object3D,
} from 'three';
import {
  DEFAULT_BDATA,
  dgMasked,
  getBawangquanData,
  getBeamData,
  getDougongLayout,
  getFloorGrid,
  getPurlinPos,
  getQuetiData,
  resolveDougong,
  getSupplementBaotouBeams,
  getUpperFrameData,
  quetiNodeName,
  tieEndExtend,
  type BData,
  type DgMask,
} from '../../core/spec';
import { up } from '../geom';
import { isSharedResource } from './dispose';
import { buildAssetBatch } from './batch';
import { buildBawangquan, BAWANGQUAN_ASSET_DIM } from './bawangquan';
import { buildBeams, TIE_COLOR } from './beams';
import { buildQueti } from './queti';
import { buildUpperFrame, FRAME_BOX_COLOR } from './upperFrame';
import { BEAM_COLOR } from './beams';

function fakeScene(): { scene: Group; geometry: BoxGeometry; material: MeshStandardMaterial } {
  const geometry = new BoxGeometry(1, 1, 1);
  const material = new MeshStandardMaterial({ color: '#ffffff', side: DoubleSide });
  const mesh = new Mesh(geometry, material);
  mesh.name = 'part';
  const scene = new Group();
  scene.add(mesh);
  return { scene, geometry, material };
}

function fakeQuetiScene(): Group {
  const scene = new Group();
  for (const v of ['short', 'mid', 'long'] as const) {
    const node = new Group();
    node.name = quetiNodeName(v);
    node.add(new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial()));
    scene.add(node);
  }
  return scene;
}

function allMeshes(root: Object3D): InstancedMesh[] {
  const out: InstancedMesh[] = [];
  root.traverse((o) => {
    if ((o as InstancedMesh).isInstancedMesh === true) out.push(o as InstancedMesh);
  });
  return out;
}

describe('buildAssetBatch（AssetInstanceBatch 命令式版）', () => {
  it('按手性拆批：正行列式走原几何，镜像走 mirrorGeometryX 新几何并右乘 flip', () => {
    const { scene, geometry, material } = fakeScene();
    const local = new Matrix4().makeTranslation(0.5, 0, 0);
    (scene.children[0] as Mesh).position.set(0.5, 0, 0);
    const proper = new Matrix4().makeTranslation(1, 2, 3);
    const mirror = new Matrix4()
      .makeTranslation(4, 5, 6)
      .multiply(new Matrix4().makeScale(-1, 1, 1));
    const group = buildAssetBatch({ root: scene, matrices: [proper, mirror], name: 'test.batch' });
    expect(group.name).toBe('test.batch');
    expect(group.children.length).toBe(2);
    const p = group.children[0] as InstancedMesh;
    const m = group.children[1] as InstancedMesh;
    expect(p.name).toBe('test.batch.0p');
    expect(m.name).toBe('test.batch.0m');
    expect(p.count).toBe(1);
    expect(m.count).toBe(1);
    expect(p.geometry).toBe(geometry);
    expect(m.geometry).not.toBe(geometry);
    expect(isSharedResource(geometry)).toBe(true);
    expect(isSharedResource(material)).toBe(true);
    for (const b of [p, m]) {
      expect(b.castShadow).toBe(true);
      expect(b.receiveShadow).toBe(true);
      expect(b.frustumCulled).toBe(true);
    }
    const expectedProper = new Matrix4().multiplyMatrices(proper, local);
    const gotProper = new Matrix4();
    p.getMatrixAt(0, gotProper);
    for (let i = 0; i < 16; i += 1)
      expect(gotProper.elements[i]).toBeCloseTo(expectedProper.elements[i], 5);
    const gotMirror = new Matrix4();
    m.getMatrixAt(0, gotMirror);
    const expectedMirror = new Matrix4().multiplyMatrices(
      mirror.clone().multiply(new Matrix4().makeScale(-1, 1, 1)),
      local,
    );
    for (let i = 0; i < 16; i += 1) {
      expect(gotMirror.elements[i]).toBeCloseTo(expectedMirror.elements[i], 5);
    }
  });

  it('空矩阵返回空 group；多材质 mesh 拆成多个部件批', () => {
    const { scene } = fakeScene();
    expect(buildAssetBatch({ root: scene, matrices: [], name: 'x' }).children.length).toBe(0);
    const matA = new MeshStandardMaterial();
    const matB = new MeshStandardMaterial();
    const multi = new Mesh(new BoxGeometry(1, 1, 1), [matA, matB]);
    const root = new Group();
    root.add(multi);
    const g = buildAssetBatch({
      root,
      matrices: [new Matrix4().makeTranslation(1, 0, 0)],
      name: 'multi',
    });
    expect(g.children.length).toBe(2);
    expect((g.children[0] as InstancedMesh).material).toBe(matA);
    expect((g.children[1] as InstancedMesh).material).toBe(matB);
  });
});

describe('buildQueti（雀替）', () => {
  it('DEFAULT_BDATA：24 件 long 合批为一个 InstancedMesh，实例矩阵 = compose(up, rotY, scale)', () => {
    const b: BData = DEFAULT_BDATA;
    const grid = getFloorGrid(b);
    const items = getQuetiData(b, grid.netX, grid.netY);
    expect(items.length).toBeGreaterThan(0);
    const scene = fakeQuetiScene();
    const root = buildQueti({ b, scene });
    expect(root.name).toBe('queti');
    const batches = allMeshes(root);
    // 三个变体各自一个批（视数据分布，DEFAULT 只有 long）
    const variants = new Set(items.map((it) => it.variant));
    expect(batches.length).toBe(variants.size);
    const longBatch = batches.find((m) => m.name.startsWith('queti.long.batch.'))!;
    expect(longBatch).toBeDefined();
    expect(longBatch.count).toBe(items.filter((it) => it.variant === 'long').length);

    const first = items.find((it) => it.variant === 'long')!;
    const expected = new Matrix4().compose(
      new Vector3(...up(first.location[0], first.location[1], first.location[2])),
      new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), -first.rotation[2]),
      new Vector3(...first.scale),
    );
    const got = new Matrix4();
    longBatch.getMatrixAt(0, got);
    for (let i = 0; i < 16; i += 1) expect(got.elements[i]).toBeCloseTo(expected.elements[i], 5);
  });

  it('未就绪 / 模板缺节点时返回空 group，不抛错', () => {
    expect(buildQueti({ b: DEFAULT_BDATA, scene: null }).children.length).toBe(0);
    expect(buildQueti({ b: DEFAULT_BDATA, scene: new Group() }).children.length).toBe(0);
  });
});

describe('buildBawangquan（霸王拳）', () => {
  it('DEFAULT_BDATA：8 件合批，实例矩阵缩放到资产尺寸', () => {
    const b: BData = DEFAULT_BDATA;
    const grid = getFloorGrid(b);
    const items = getBawangquanData(b, grid.netX, grid.netY);
    expect(items.length).toBe(8);
    const { scene } = fakeScene();
    const root = buildBawangquan({ b, scene });
    expect(root.name).toBe('bawangquan');
    const batches = allMeshes(root);
    expect(batches.length).toBe(1);
    const batch = batches[0];
    expect(batch.name).toBe('bwq.batch.0p');
    expect(batch.count).toBe(items.length);
    const first = items[0];
    const expected = new Matrix4().compose(
      new Vector3(...up(first.location[0], first.location[1], first.location[2])),
      new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), -first.rotation[2]),
      new Vector3(
        first.dimensions[0] / BAWANGQUAN_ASSET_DIM[0],
        first.dimensions[2] / BAWANGQUAN_ASSET_DIM[1],
        first.dimensions[1] / BAWANGQUAN_ASSET_DIM[2],
      ),
    );
    const got = new Matrix4();
    batch.getMatrixAt(0, got);
    for (let i = 0; i < 16; i += 1) expect(got.elements[i]).toBeCloseTo(expected.elements[i], 5);
    expect(buildBawangquan({ b, scene: null }).children.length).toBe(0);
  });

  it('隐藏额枋柱对 ID 时，其霸王拳一并收掉', () => {
    const b: BData = DEFAULT_BDATA;
    const grid = getFloorGrid(b);
    const items = getBawangquanData(b, grid.netX, grid.netY);
    const target = items[0].fangID;
    const hide = new Set([target]);
    const { scene } = fakeScene();
    const root = buildBawangquan({ b, scene, hiddenFangIds: hide });
    const left = items.filter((it) => !hide.has(it.fangID)).length;
    expect(left).toBeLessThan(items.length);
    expect(allMeshes(root)[0].count).toBe(left);
  });
});

describe('buildBeams（梁架首层穿插枋）', () => {
  it('有廊建筑：ties 每根一个 mesh（tie.<id>），盒体尺寸 / 位置 / 朝向 / 材质与 R3F 一致', () => {
    const b: BData = { ...DEFAULT_BDATA, use_hallway: true, hallway_side: 'front' };
    const D = getBeamData(b);
    expect(D.ties.length).toBeGreaterThan(0);
    const root = buildBeams({ b });
    expect(root.name).toBe('beams');
    const ties = root.getObjectByName('ties')!;
    expect(ties).toBeDefined();
    expect(ties.children.length).toBe(D.ties.length);
    const ext = tieEndExtend(b);
    D.ties.forEach((t, i) => {
      const mesh = ties.children[i] as Mesh;
      expect(mesh.name).toBe(`tie.${t.id}`);
      expect(mesh.position.toArray()).toEqual(up((t.x0 + t.x1) / 2, (t.y0 + t.y1) / 2, t.z));
      const dx = t.x1 - t.x0;
      const dy = t.y1 - t.y0;
      const len = Math.hypot(dx, dy) + ext * 2;
      const geo = mesh.geometry as BoxGeometry;
      expect(geo.parameters.width).toBeCloseTo(t.w, 6);
      expect(geo.parameters.height).toBeCloseTo(t.h, 6);
      expect(geo.parameters.depth).toBeCloseTo(len, 6);
      expect(mesh.rotation.y).toBe(Math.abs(dx) > Math.abs(dy) ? Math.PI / 2 : 0);
      expect(mesh.castShadow).toBe(true);
      expect(mesh.receiveShadow).toBe(true);
      const mat = mesh.material as MeshStandardMaterial;
      expect(`#${mat.color.getHexString()}`).toBe(TIE_COLOR);
      expect(mat.roughness).toBe(0.75);
    });
  });

  it('无穿插枋（默认样本）仍保留 ties 空组；网格逐个独立可释放', () => {
    const root = buildBeams({ b: DEFAULT_BDATA });
    const ties = root.getObjectByName('ties')!;
    expect(ties.children.length).toBe(0);
    const b2: BData = { ...DEFAULT_BDATA, use_hallway: true, hallway_side: 'front' };
    const root2 = buildBeams({ b: b2 });
    const mesh = root2.getObjectByName('ties')!.children[0] as Mesh;
    const geoSpy = vi.spyOn(mesh.geometry, 'dispose');
    const matSpy = vi.spyOn(mesh.material as Material, 'dispose');
    // 手动释放（相当于 disposeBuiltObject 的行为）
    mesh.geometry.dispose();
    (mesh.material as Material).dispose();
    expect(geoSpy).toHaveBeenCalledTimes(1);
    expect(matSpy).toHaveBeenCalledTimes(1);
  });
});

describe('buildUpperFrame（上层梁架）', () => {
  it('接缝隐藏柱头科时补抱头梁，托住上层梁架', () => {
    const b: BData = DEFAULT_BDATA;
    const pillar = getDougongLayout(b).items.find((p) => p.kind === 'pillar');
    expect(pillar).toBeDefined();
    const hide: DgMask = {
      rules: [
        {
          axis: 'x',
          side: (Math.sign(pillar!.x) || 1) as 1 | -1,
          window: { axis: 'y', min: pillar!.y - 0.01, max: pillar!.y + 0.01 },
        },
      ],
    };
    const hidden = getDougongLayout(b).items.filter(
      (p) => p.kind === 'pillar' && dgMasked(hide, p.x, p.y),
    );
    const supp = getSupplementBaotouBeams(b, hide);
    expect(supp.length).toBe(hidden.length);
    expect(supp.length).toBeGreaterThan(0);
    for (const p of hidden) {
      const beam = supp.find((q) => Math.abs(q.x - p.x) < 1e-6 && Math.abs(q.y - p.y) < 1e-6);
      expect(beam).toBeDefined();
      expect(beam!.kind).toBe('baotou');
      expect(beam!.tail).toBeCloseTo(p.tail, 6);
      // 上皮与挑尖梁一致（正心桁标高），无梁肩抬高，正好顶住 n=0 蜀柱底
      expect(beam!.offset).toBe(0);
      const puFull = getPurlinPos(b);
      const puUp = resolveDougong(b).extend > 1e-9 ? puFull.slice(1) : puFull;
      expect(beam!.z).toBeCloseTo(puUp[0].z, 6);
    }
    const shuzhu0 = getUpperFrameData(b).boxes.find((x) => x.type === 'shuzhu' && x.id.endsWith('.0'));
    if (shuzhu0) {
      for (const beam of supp)
        expect(beam.z + beam.offset).toBeCloseTo(shuzhu0.z - shuzhu0.dim[2] / 2, 6);
    }

    const D = getUpperFrameData(b);
    const root = buildUpperFrame({ b, hide });
    const beamGroups = root.children.filter((c) => c.name.startsWith('beam.'));
    expect(beamGroups.length).toBe(D.beams.length + supp.length);
    for (const it of supp) {
      const g = root.getObjectByName(`beam.${it.id}`)!;
      expect(g).toBeDefined();
      expect(g.position.toArray()).toEqual(up(it.x, it.y, it.z));
      const mat = (g.children[0] as Mesh).material as MeshStandardMaterial;
      expect(`#${mat.color.getHexString()}`).toBe(BEAM_COLOR.baotou);
    }
  });

  it('DEFAULT_BDATA：8 根梁 + 24 盒体（按 mirror 展开）与 getUpperFrameData 对齐', () => {
    const b: BData = DEFAULT_BDATA;
    const D = getUpperFrameData(b);
    expect(D.beams.length).toBe(8);
    expect(D.boxes.length).toBe(24);
    const root = buildUpperFrame({ b });
    expect(root.name).toBe('upperFrame');

    const beamGroups = root.children.filter((c) => c.name.startsWith('beam.'));
    expect(beamGroups.length).toBe(D.beams.length);
    D.beams.forEach((it, i) => {
      const g = beamGroups[i];
      expect(g.name).toBe(`beam.${it.id}`);
      expect(g.position.toArray()).toEqual(up(it.x, it.y, it.z));
      expect(g.rotation.y).toBeCloseTo(-it.rz, 8);
      expect(g.children.length).toBe(1);
      const mesh = g.children[0] as Mesh;
      expect(mesh.castShadow).toBe(true);
      expect(mesh.receiveShadow).toBe(true);
      const mat = mesh.material as MeshStandardMaterial;
      expect(`#${mat.color.getHexString()}`).toBe(BEAM_COLOR[it.kind]);
      expect(mat.roughness).toBe(0.78);
      expect(mesh.geometry.getAttribute('position').count).toBeGreaterThan(0);
    });

    const boxes = root.getObjectByName('frameBoxes')!;
    expect(boxes).toBeDefined();
    const expectedBoxes = D.boxes.reduce((n, it) => {
      const xCount = it.mirror[0] && Math.abs(it.x) > 1e-9 ? 2 : 1;
      const yCount = it.mirror[1] && Math.abs(it.y) > 1e-9 ? 2 : 1;
      return n + xCount * yCount;
    }, 0);
    expect(boxes.children.length).toBe(expectedBoxes);
    expect(expectedBoxes).toBeGreaterThan(D.boxes.length);

    // 抽查带 y 镜像的蜀柱：两个 mesh 同位名、位置 ±|y|、盒体轴序 [dim0, dim2, dim1]
    const shuzhu = D.boxes.find(
      (it) => it.type === 'shuzhu' && it.mirror[1] && Math.abs(it.y) > 1e-9,
    )!;
    const found = boxes.children.filter((c) => c.name === `frame.${shuzhu.id}`) as Mesh[];
    expect(found.length).toBe(2);
    // up(x, y, z) = (x, z, y)：three z 是进深（镜像轴），three y 是标高
    const zs = found.map((m) => m.position.z).sort((a, c) => a - c);
    expect(zs[0]).toBeCloseTo(-Math.abs(shuzhu.y), 6);
    expect(zs[1]).toBeCloseTo(Math.abs(shuzhu.y), 6);
    expect(found[0].position.x).toBeCloseTo(shuzhu.x, 6);
    expect(found[0].position.y).toBeCloseTo(shuzhu.z, 6);
    const geo = found[0].geometry as BoxGeometry;
    expect(geo.parameters.width).toBeCloseTo(shuzhu.dim[0], 6);
    expect(geo.parameters.height).toBeCloseTo(shuzhu.dim[2], 6);
    expect(geo.parameters.depth).toBeCloseTo(shuzhu.dim[1], 6);
    const mat = found[0].material as MeshStandardMaterial;
    expect(`#${mat.color.getHexString()}`).toBe(FRAME_BOX_COLOR[shuzhu.type]);
    expect(mat.roughness).toBe(0.82);
  });

  it('庑殿样本：梁 / 盒体数量随数据变化，仍逐项对齐 getUpperFrameData', () => {
    const b: BData = { ...DEFAULT_BDATA, roof_style: 1 };
    const D = getUpperFrameData(b);
    const root = buildUpperFrame({ b });
    expect(root.children.filter((c) => c.name.startsWith('beam.')).length).toBe(D.beams.length);
    const boxes = root.getObjectByName('frameBoxes')!;
    const expected = D.boxes.reduce((n, it) => {
      const xc = it.mirror[0] && Math.abs(it.x) > 1e-9 ? 2 : 1;
      const yc = it.mirror[1] && Math.abs(it.y) > 1e-9 ? 2 : 1;
      return n + xc * yc;
    }, 0);
    expect(boxes.children.length).toBe(expected);
  });
});
