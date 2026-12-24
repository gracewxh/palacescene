// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  BoxGeometry,
  BufferGeometry,
  CylinderGeometry,
  DoubleSide,
  ExtrudeGeometry,
  Float32BufferAttribute,
  Group,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  Quaternion,
  Vector3,
  type InstancedMesh,
  type Object3D,
} from 'three';
import { Line2, LineMaterial } from 'three-stdlib';
import {
  DEFAULT_BDATA,
  SPEC_DEPS,
  getCornerRafterData,
  getPurlinPos,
  getRafterData,
  type BData,
  type RafterItem,
} from '../../core/spec';
import { assetUrl } from '../../assetUrl';
import { up, type Triple3 } from '../geom';
import {
  CORNERBEAM_BASE_DIM,
  CORNERBEAM_S_BASE_DIM,
  CORNERBEAM_S_URL,
  CORNERBEAM_URL,
  FLYRAFTER_BASE_DIM,
  FLYRAFTER_URL,
  RAFTER_BASE_DIM,
  RAFTER_BATCH_KEYS,
  RAFTER_DEPS,
  RAFTER_STYLE,
  RAFTER_URL,
  ROUND_RAFTER_GEO,
  boxQuaternionUpright,
  buildCornerEave,
  buildRafterBatch,
  buildRafterExtrudeGeometry,
  buildRafterGuide,
  buildRafterItems,
  buildRafterSolid,
  buildRafterSolids,
  buildRafters,
  buildRoundRafters,
  clipSegmentByBisect,
  dressJiaoliangGeometry,
  longestAxis,
  placeSolidSegment,
  prepareRafterTemplate,
  rafterSectionOf,
  solidAssetParts,
  solidSegmentMatrix,
  splitRafterSolids,
  vectorsToWorld,
  type RafterAssetTemplates,
  type RafterSolid,
} from './rafter';

function mkItem(over: Partial<RafterItem> = {}): RafterItem {
  return {
    type: 'rafter_yan',
    location: [0, 0, 0],
    rotation: [0, 0, 0],
    dimensions: [2, 0.15, 0.2],
    mirror_axis: [false, false, false],
    mirror_bisect: [false, false, false],
    array: null,
    bisect: null,
    layer: 0,
    ...over,
  };
}

function mkSolid(over: Partial<RafterSolid> = {}): RafterSolid {
  return {
    pts: [
      [0, 0, 0],
      [2, 0, 0],
    ],
    color: '#aaaaaa',
    shape: { round: false, radius: 0, section: [0.12, 0.2] },
    ...over,
  };
}

function fakeTemplate(meshName = 'body'): { scene: Group; mesh: Mesh } {
  const mesh = new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial({ color: '#ffffff' }));
  mesh.name = meshName;
  const scene = new Group();
  scene.add(mesh);
  return { scene, mesh };
}

function emptyTemplates(): RafterAssetTemplates {
  return { rafter: null, flyrafter: null, cornerbeam: null, cornerbeamS: null };
}

function expectMatrixClose(got: Matrix4, want: Matrix4): void {
  // InstancedMesh.instanceMatrix 是 Float32Array，按 float32 精度比较
  for (let i = 0; i < 16; i++) expect(got.elements[i]).toBeCloseTo(want.elements[i], 5);
}

function expectPtsClose(got: readonly Triple3[], want: readonly Triple3[], digits = 6): void {
  expect(got.length).toBe(want.length);
  got.forEach((p, i) => {
    expect(p[0]).toBeCloseTo(want[i][0], digits);
    expect(p[1]).toBeCloseTo(want[i][1], digits);
    expect(p[2]).toBeCloseTo(want[i][2], digits);
  });
}

function expectVecClose(got: Vector3, want: Vector3, digits = 6): void {
  expect(got.x).toBeCloseTo(want.x, digits);
  expect(got.y).toBeCloseTo(want.y, digits);
  expect(got.z).toBeCloseTo(want.z, digits);
}

const HEX: Triple3[] = [
  [0, 0, 0],
  [1, 0, 0],
  [1.5, 0, 0.5],
  [1, 0, 1],
  [0, 0, 1],
  [-0.5, 0, 0.5],
];

describe('椽件常量与依赖（rafter）', () => {
  it('资产 URL / 基准尺寸 / 样式表 / 合批键', () => {
    expect(RAFTER_URL).toBe(assetUrl('/models/solid/rafter.glb'));
    expect(FLYRAFTER_URL).toBe(assetUrl('/models/solid/flyrafter.glb'));
    expect(CORNERBEAM_URL).toBe(assetUrl('/models/solid/cornerbeam.glb'));
    expect(CORNERBEAM_S_URL).toBe(assetUrl('/models/solid/cornerbeam_s.glb'));
    expect(RAFTER_BASE_DIM).toEqual([2, 0.5, 0.5]);
    expect(FLYRAFTER_BASE_DIM).toEqual([2, 0.5, 0.5]);
    expect(CORNERBEAM_BASE_DIM).toEqual([5.635, 0.36, 0.24]);
    expect(CORNERBEAM_S_BASE_DIM).toEqual([1, 0.36, 0.24]);
    expect(RAFTER_BATCH_KEYS.has('rafter')).toBe(true);
    expect(RAFTER_BATCH_KEYS.has('flyrafter')).toBe(true);
    expect(RAFTER_BATCH_KEYS.has('cornerbeam')).toBe(false);
    expect(RAFTER_STYLE.rafter_yan).toEqual({ color: '#b8862f', w: 2 });
    expect(RAFTER_STYLE.corner_flyrafter_curve).toEqual({ color: '#e8b45a', w: 1.4 });
    expect(ROUND_RAFTER_GEO).toBeInstanceOf(CylinderGeometry);
  });

  it('RAFTER_DEPS 是檩位 / 檐椽 / 翼角三段依赖的并集且无重复', () => {
    const union = new Set<keyof BData>([
      ...SPEC_DEPS.getPurlinPos,
      ...SPEC_DEPS.getRafterData,
      ...SPEC_DEPS.getCornerRafterData,
    ]);
    expect(new Set(RAFTER_DEPS).size).toBe(RAFTER_DEPS.length);
    expect([...RAFTER_DEPS].sort()).toEqual([...union].sort());
    for (const k of RAFTER_DEPS) {
      expect(Object.prototype.hasOwnProperty.call(DEFAULT_BDATA, k), String(k)).toBe(true);
    }
  });
});

describe('椽件几何工具（rafter）', () => {
  it('rafterSectionOf：罗锅椽 / 飞椽 / 带 radius / 翼角飞椽 / 方木', () => {
    expect(rafterSectionOf(mkItem({ type: 'rafter_curve', bevel_depth: 0.08 }), 0.064)).toEqual({
      round: true,
      radius: 0.08,
      section: [0.16, 0.16],
    });
    expect(rafterSectionOf(mkItem({ type: 'rafter_curve' }), 0.064)).toEqual({
      round: true,
      radius: 0.05,
      section: [0.1, 0.1],
    });
    // 飞椽是方椽：取 dimensions[1]/[2]，缺失回退 1.5·DK
    expect(
      rafterSectionOf(mkItem({ type: 'rafter_fly', dimensions: [2, 0.2, 0.3] }), 0.064),
    ).toEqual({ round: false, radius: 0, section: [0.2, 0.3] });
    expect(rafterSectionOf(mkItem({ type: 'rafter_fly', dimensions: [2, 0, 0] }), 0.064)).toEqual({
      round: false,
      radius: 0,
      section: [0.096, 0.096],
    });
    // 带 radius → 圆断面（翼角椽等）
    expect(rafterSectionOf(mkItem({ type: 'corner_rafter', radius: 0.05 }), 0.064)).toEqual({
      round: true,
      radius: 0.05,
      section: [0.1, 0.1],
    });
    // 翼角飞椽：固定 1.5DK 见方
    expect(
      rafterSectionOf(mkItem({ type: 'corner_flyrafter', dimensions: [0, 0, 0] }), 0.064),
    ).toEqual({ round: false, radius: 0, section: [0.096, 0.096] });
    // 普通方木：dimensions[1]×[2]，缺失回退 0.15×0.2
    expect(rafterSectionOf(mkItem({ dimensions: [2, 0.12, 0.18] }), 0.064)).toEqual({
      round: false,
      radius: 0,
      section: [0.12, 0.18],
    });
    expect(rafterSectionOf(mkItem({ dimensions: [2, 0, 0] }), 0.064)).toEqual({
      round: false,
      radius: 0,
      section: [0.15, 0.2],
    });
  });

  it('clipSegmentByBisect：clear_outer 留法线负侧、clear_inner 留正侧，交点按比例插值', () => {
    // pStart→pEnd 沿 +Y，rotZ90 后法线 = (−1, 0)；d = −(x − pCut.x)
    const bis = (over: Partial<NonNullable<RafterItem['bisect']>> = {}) => ({
      pStart: [0, 0, 0] as Triple3,
      pEnd: [0, 1, 0] as Triple3,
      pCut: [0, 0, 0] as Triple3,
      clear_outer: true,
      clear_inner: false,
      ...over,
    });
    const a: Triple3 = [-2, 0, 1];
    const b: Triple3 = [2, 0, 3];

    // clear_outer：x<0 在法线正侧（d>0）被删，保留 x>=0 的一段
    const outer = clipSegmentByBisect(a, b, bis());
    expect(outer).toEqual([
      [0, 0, 2],
      [2, 0, 3],
    ]);
    // clear_inner：x>0（d<0）被删，保留 x<=0 的一段
    const inner = clipSegmentByBisect(a, b, bis({ clear_outer: false, clear_inner: true }));
    expect(inner).toEqual([
      [-2, 0, 1],
      [0, 0, 2],
    ]);
    // 两端都在保留侧 → 原样返回；都在删除侧 → null
    expect(clipSegmentByBisect([1, 0, 0], [2, 0, 0], bis())).toEqual([
      [1, 0, 0],
      [2, 0, 0],
    ]);
    expect(clipSegmentByBisect([-2, 0, 0], [-1, 0, 0], bis())).toBeNull();
    // 裁剪平面经过端点：一端保留（d=0 ≤ 1e-9）
    expect(clipSegmentByBisect([0, 0, 0], [1, 0, 0], bis())).toEqual([
      [0, 0, 0],
      [1, 0, 0],
    ]);
    // 未置 clear 标志 → 全保留
    const none = clipSegmentByBisect(a, b, bis({ clear_outer: false, clear_inner: false }));
    expect(none).toEqual([a, b]);
    // 退化平面（pStart==pEnd）→ 原样返回
    expect(clipSegmentByBisect(a, b, bis({ pEnd: [0, 0, 0] }))).toEqual([a, b]);
  });

  it('vectorsToWorld：按 rotation=[0,ry,rz] 的 Rz·Ry 基把局部点还原到世界', () => {
    const loc = mkItem({ location: [1, 2, 3], vectors: [[1, 0, 0]] });
    expect(vectorsToWorld(loc)).toEqual([[2, 2, 3]]);

    // rz=π/2：局部 X → 世界 Y，局部 Y → 世界 −X
    const rz = mkItem({
      location: [0, 0, 0],
      rotation: [0, 0, Math.PI / 2],
      vectors: [
        [1, 0, 0],
        [0, 1, 0],
      ],
    });
    const w = vectorsToWorld(rz);
    expectVecClose(new Vector3(...w[0]), new Vector3(0, 1, 0));
    expectVecClose(new Vector3(...w[1]), new Vector3(-1, 0, 0));

    // ry=π/2：局部 X → 世界 −Z
    const ry = mkItem({ rotation: [0, Math.PI / 2, 0], vectors: [[1, 0, 0]] });
    expectVecClose(new Vector3(...vectorsToWorld(ry)[0]), new Vector3(0, 0, -1));
    expect(vectorsToWorld(mkItem({ vectors: [] }))).toEqual([]);
    expect(vectorsToWorld(mkItem())).toEqual([]);
  });

  it('boxQuaternionUpright：局部 Y 对齐 dir，局部 Z 尽量朝世界竖直', () => {
    const check = (dir: Vector3) => {
      const q = boxQuaternionUpright(dir);
      const t = dir.clone().normalize();
      expectVecClose(new Vector3(0, 1, 0).applyQuaternion(q), t);
      const z = new Vector3(0, 0, 1).applyQuaternion(q);
      expect(z.y).toBeGreaterThanOrEqual(-1e-9);
      expect(z.dot(t)).toBeCloseTo(0, 6);
    };
    check(new Vector3(1, 0, 0));
    check(new Vector3(4, 0, 0));
    check(new Vector3(0, 1, 1));
    check(new Vector3(0, -1, 1));
    // 竖直方向走退化分支：仍把 Y 对齐 dir
    check(new Vector3(0, 1, 0));
    check(new Vector3(0, -1, 0));
  });

  it('longestAxis：取相距最远的两点方向（单位向量）', () => {
    const P = [new Vector3(0, 0, 0), new Vector3(0, 0, 1), new Vector3(3, 0, 0)];
    const a = longestAxis(P);
    expectVecClose(a, new Vector3(3, 0, -1).normalize());
    expect(a.length()).toBeCloseTo(1, 10);
  });

  it('dressJiaoliangGeometry：底面（朝下）→ slot1，其余 → slot0；补 uv / index / groups', () => {
    const geo = new BufferGeometry();
    // 三角 1 法线朝下 (0,-1,0)（底），三角 2 法线朝上 (0,1,0)（侧）
    geo.setAttribute(
      'position',
      new Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 1, 0, 0], 3),
    );
    const P = [new Vector3(0, 0, 0), new Vector3(1, 0, 0), new Vector3(0, 0, 1)];
    const g = dressJiaoliangGeometry(geo, P, 0.192);
    expect(g).not.toBe(geo);
    const uv = g.getAttribute('uv');
    expect(uv.count).toBe(6);
    expect(uv.itemSize).toBe(2);
    for (let i = 0; i < uv.count * 2; i++) expect(Number.isFinite(uv.array[i])).toBe(true);
    const index = g.getIndex();
    expect(index).not.toBeNull();
    expect(Array.from(index!.array)).toEqual([0, 1, 2, 3, 4, 5]);
    // 先面朝下的三角（3 顶点）进 group 1，其余进 group 0
    expect(g.groups.length).toBe(2);
    expect(g.groups[0]).toMatchObject({ start: 0, count: 3, materialIndex: 1 });
    expect(g.groups[1]).toMatchObject({ start: 3, count: 3, materialIndex: 0 });
  });

  it('solidAssetParts：逐段拆出中点 / 方向 / 长度，跳过零长段', () => {
    const parts = solidAssetParts(
      mkSolid({
        pts: [
          [0, 0, 0],
          [2, 0, 0],
          [2, 0, 0],
          [3, 1, 0],
        ],
      }),
    );
    expect(parts.length).toBe(2);
    expect(parts[0].mid.toArray()).toEqual([1, 0, 0]);
    expect(parts[0].dir.toArray()).toEqual([2, 0, 0]);
    expect(parts[0].len).toBeCloseTo(2, 10);
    expect(parts[1].mid.toArray()).toEqual([2.5, 0.5, 0]);
    expect(parts[1].len).toBeCloseTo(Math.SQRT2, 10);
  });

  it('solidSegmentMatrix：位置 / 缩放（长轴按 len、断面按 section）/ 朝向 / reverseAxis', () => {
    const pos = new Vector3();
    const quat = new Quaternion();
    const scl = new Vector3();

    const m = solidSegmentMatrix(
      'rafter',
      new Vector3(1, 2, 3),
      new Vector3(4, 0, 0),
      3,
      [0.2, 0.4],
    );
    m.decompose(pos, quat, scl);
    expect(pos.toArray()).toEqual([1, 2, 3]);
    expect(scl.x).toBeCloseTo(3 / 2, 10);
    expect(scl.y).toBeCloseTo(0.2 / 0.5, 10);
    expect(scl.z).toBeCloseTo(0.4 / 0.5, 10);
    expectVecClose(new Vector3(1, 0, 0).applyQuaternion(quat), new Vector3(1, 0, 0));
    expectVecClose(new Vector3(0, 1, 0).applyQuaternion(quat), new Vector3(0, 1, 0));

    // reverseAxis：长轴 X 反向对齐 dir（飞椽保留椽头彩画端）
    const rev = solidSegmentMatrix(
      'flyrafter',
      new Vector3(0, 0, 0),
      new Vector3(1, 0, 0),
      2,
      [0.5, 0.5],
      true,
    );
    rev.decompose(pos, quat, scl);
    expectVecClose(new Vector3(1, 0, 0).applyQuaternion(quat), new Vector3(-1, 0, 0));
    expectVecClose(new Vector3(0, 1, 0).applyQuaternion(quat), new Vector3(0, 1, 0));

    // 斜向：局部 Y 保持尽量竖直（正交基）
    const diag = solidSegmentMatrix(
      'cornerbeam',
      new Vector3(0, 0, 0),
      new Vector3(0, 1, 1),
      1,
      [0.24, 0.36],
    );
    diag.decompose(pos, quat, scl);
    const t = new Vector3(0, 1, 1).normalize();
    const ey = new Vector3(0, 1, 0).applyQuaternion(quat);
    expectVecClose(new Vector3(1, 0, 0).applyQuaternion(quat), t);
    expect(ey.y).toBeGreaterThan(0);
    expect(ey.dot(t)).toBeCloseTo(0, 6);
    // cornerbeam 基准尺寸 5.635 → 长轴缩放 len/5.635
    expect(scl.x).toBeCloseTo(1 / 5.635, 10);
    expect(scl.y).toBeCloseTo(0.24 / 0.36, 10);
    expect(scl.z).toBeCloseTo(0.36 / 0.24, 10);

    // 未知 key 回退 RAFTER_BASE_DIM
    const unknown = solidSegmentMatrix(
      'nope',
      new Vector3(0, 0, 0),
      new Vector3(1, 0, 0),
      4,
      [1, 1],
    );
    unknown.decompose(pos, quat, scl);
    expect(scl.x).toBeCloseTo(4 / 2, 10);
    expect(scl.y).toBeCloseTo(1 / 0.5, 10);
    expect(scl.z).toBeCloseTo(1 / 0.5, 10);

    // out 参数复用
    const out = new Matrix4();
    expect(
      solidSegmentMatrix(
        'rafter',
        new Vector3(0, 0, 0),
        new Vector3(1, 0, 0),
        1,
        [0.5, 0.5],
        false,
        out,
      ),
    ).toBe(out);
  });

  it('placeSolidSegment：深克隆模板并把矩阵分解到 position / quaternion / scale', () => {
    const { scene, mesh } = fakeTemplate('part');
    scene.name = 'tpl';
    const mid = new Vector3(1, 2, 3);
    const dir = new Vector3(1, 0, 0);
    const out = placeSolidSegment(scene, 'rafter', mid, dir, 3, [0.2, 0.4]);
    expect(out).not.toBe(scene);
    expect(out.name).toBe('tpl');
    expect(out.parent).toBeNull();
    expect(out.position.toArray()).toEqual([1, 2, 3]);
    expect(out.scale.x).toBeCloseTo(1.5, 10);
    expect(out.scale.y).toBeCloseTo(0.4, 10);
    expect(out.scale.z).toBeCloseTo(0.8, 10);
    expect(out.children.length).toBe(1);
    expect(out.children[0]).not.toBe(mesh);
    expect((out.children[0] as Mesh).geometry).toBe(mesh.geometry);
  });

  it('prepareRafterTemplate：clone + prepareStageAsset + 资源共享标记', () => {
    expect(prepareRafterTemplate(null)).toBeNull();
    expect(prepareRafterTemplate(undefined)).toBeNull();
    const { scene, mesh } = fakeTemplate();
    const tpl = prepareRafterTemplate(scene)!;
    expect(tpl).not.toBe(scene);
    // prepareStageAsset 把克隆网格设为投射 / 接收阴影
    const cloned = tpl.children[0] as Mesh;
    expect(cloned.castShadow).toBe(true);
    expect(cloned.receiveShadow).toBe(true);
    expect(cloned.geometry).toBe(mesh.geometry);
  });
});

describe('椽件数据（buildRafterItems）', () => {
  const b: BData = DEFAULT_BDATA;
  const pts = getPurlinPos(b);

  it('悬山（无翼角）：与 getRafterData 一致，6 件', () => {
    const base = getRafterData(b, pts);
    expect(getCornerRafterData(b, pts, base).length).toBe(0);
    const items = buildRafterItems(b);
    expect(items.length).toBe(base.length);
    expect(items.map((x) => x.type)).toEqual(base.map((x) => x.type));
    expect(buildRafterItems(b, true).length).toBe(items.length);
  });

  it('歇山：剔除 rafter_tympanum，非八角亭追加翼角件；octagon 只保留正身', () => {
    const b2: BData = { ...DEFAULT_BDATA, roof_style: 2 };
    const p2 = getPurlinPos(b2);
    const base = getRafterData(b2, p2);
    const corner = getCornerRafterData(b2, p2, base);
    expect(base.some((x) => x.type === 'rafter_tympanum')).toBe(true);
    expect(corner.length).toBeGreaterThan(0);

    const oct = buildRafterItems(b2, true);
    expect(oct.some((x) => x.type === 'rafter_tympanum')).toBe(false);
    expect(oct.some((x) => x.type.startsWith('corner_'))).toBe(false);
    expect(oct.length).toBe(base.length - 1);

    const full = buildRafterItems(b2, false);
    expect(full.some((x) => x.type === 'rafter_tympanum')).toBe(false);
    expect(full.length).toBe(base.length - 1 + corner.length);
    const types = new Set(full.map((x) => x.type));
    for (const t of [
      'corner_rafter_curve',
      'corner_flyrafter_curve',
      'corner_rafter',
      'corner_flyrafter',
    ]) {
      expect(types.has(t), t).toBe(true);
    }
  });
});

describe('椽件实体化（buildRafterSolids）', () => {
  const b: BData = DEFAULT_BDATA;

  it('普通檐椽阵列：offset 落在局部 Y → 沿局部 Y 铺开；每根从 −L/2 到 +L/2', () => {
    const item = mkItem({
      location: [1, 0, 0],
      dimensions: [2, 0.15, 0.2],
      array: { count: 2, offset: [0, 1, 0] },
      mirror_axis: [false, false, false],
      mirror_bisect: [false, false, false],
    });
    const built = buildRafterSolids(b, [item]);
    expect(built.guides).toEqual([]);
    expect(built.eaves).toEqual([]);
    expect(built.solids.length).toBe(2);
    // raw0=(1−1, k, 0)、raw1=(1+1, k, 0) → up(x,y,z)=[x,z,y] 后 z=k
    expect(built.solids[0].pts).toEqual([
      [0, 0, 0],
      [2, 0, 0],
    ]);
    expect(built.solids[1].pts).toEqual([
      [0, 0, 1],
      [2, 0, 1],
    ]);
    for (const s of built.solids) {
      expect(s.assetKey).toBe('rafter');
      expect(s.color).toBe(RAFTER_STYLE.rafter_yan.color);
      expect(s.shape).toEqual({ round: false, radius: 0, section: [0.15, 0.2] });
    }
  });

  it('飞椽：offset 落在局部 X → 沿 X 铺开；从椽根 location 到 location+L，assetKey=flyrafter', () => {
    const item = mkItem({
      type: 'rafter_fly',
      rotation: [0, 0, 0],
      dimensions: [2, 0.12, 0.12],
      array: { count: 2, offset: [2, 0, 0] },
    });
    const built = buildRafterSolids(b, [item]);
    expect(built.solids.length).toBe(2);
    expect(built.solids[0].pts).toEqual([
      [0, 0, 0],
      [2, 0, 0],
    ]);
    expect(built.solids[1].pts).toEqual([
      [2, 0, 0],
      [4, 0, 0],
    ]);
    for (const s of built.solids) {
      expect(s.assetKey).toBe('flyrafter');
      expect(s.color).toBe(RAFTER_STYLE.rafter_fly.color);
      expect(s.shape.section).toEqual([0.12, 0.12]);
    }
  });

  it('mirror_axis：x、y 各自复制并取反（y 镜像落到 z 轴）', () => {
    const item = mkItem({
      location: [2, 1, 1],
      dimensions: [2, 0.15, 0.2],
      mirror_axis: [true, true, false],
    });
    const built = buildRafterSolids(b, [item]);
    expect(built.solids.length).toBe(4);
    // raw0=(1,1,1) raw1=(3,1,1) → up(x,y,z)=[x,z,y]
    const got = built.solids.map((s) => s.pts);
    const expected: Triple3[][] = [
      [
        [1, 1, 1],
        [3, 1, 1],
      ],
      [
        [1, 1, -1],
        [3, 1, -1],
      ],
      [
        [-1, 1, 1],
        [-3, 1, 1],
      ],
      [
        [-1, 1, -1],
        [-3, 1, -1],
      ],
    ];
    got.forEach((pts, i) => expectPtsClose(pts, expected[i]));
  });

  it('bisect：先裁后镜像；裁光时不出实体', () => {
    // pStart→pEnd 沿 +Y，法线 = (−1,0)；d = −(x − pCut.x)
    // clear_inner 保留正侧（d>=0）即 x <= pCut.x
    const bis = {
      pStart: [0, 0, 0] as Triple3,
      pEnd: [0, 1, 0] as Triple3,
      pCut: [1, 0, 0] as Triple3,
      clear_outer: false,
      clear_inner: true,
    };
    const item = mkItem({
      type: 'rafter_fly',
      dimensions: [4, 0.12, 0.12],
      bisect: bis,
    });
    const built = buildRafterSolids(b, [item]);
    expect(built.solids.length).toBe(1);
    expectPtsClose(built.solids[0].pts, [
      [0, 0, 0],
      [1, 0, 0],
    ]);

    // 平面切在 x=−1（保留 x≤−1）：整根都在删除侧 → 无实体
    const gone = mkItem({
      type: 'rafter_fly',
      dimensions: [4, 0.12, 0.12],
      bisect: { ...bis, pCut: [-1, 0, 0] },
    });
    expect(buildRafterSolids(b, [gone]).solids.length).toBe(0);
  });

  it('翼角椽：diagonal_* 追加对角镜像形态，assetKey=rafter、圆断面', () => {
    const item = mkItem({
      type: 'corner_rafter',
      radius: 0.05,
      diagonal_rotation: Math.PI / 4,
      diagonal_location: [0, 0, 0],
    });
    const built = buildRafterSolids(b, [item]);
    expect(built.solids.length).toBe(2);
    for (const s of built.solids) {
      expect(s.assetKey).toBe('rafter');
      expect(s.shape).toEqual({ round: true, radius: 0.05, section: [0.1, 0.1] });
      expect(s.color).toBe(RAFTER_STYLE.corner_rafter.color);
    }
    // 原形态：raw (−1,0,0)→(1,0,0) → up 不变
    expectPtsClose(built.solids[0].pts, [
      [-1, 0, 0],
      [1, 0, 0],
    ]);
    // 对角镜像（c=0, φ=π/4）：(±1,0) → (0,∓1)/(0,1)，up 后落到 z 轴
    expectPtsClose(built.solids[1].pts, [
      [0, 0, -1],
      [0, 0, 1],
    ]);
  });

  it('翼角飞椽（vectors 五点轮廓）：取 v4 椽尾 → (v1+v2)/2 椽头连一根 flyrafter', () => {
    const item = mkItem({
      type: 'corner_flyrafter',
      vectors: [
        [0, 0, 0],
        [1, 2, 0],
        [3, 2, 0],
        [0, 0, 0],
        [0, 0, 0],
      ],
      mirror_axis: [true, false, false],
    });
    const built = buildRafterSolids(b, [item]);
    expect(built.solids.length).toBe(2);
    // spine: tail [0,0,0] → head [2,2,0]；up → [0,0,0] → [2,0,2]
    expectPtsClose(built.solids[0].pts, [
      [0, 0, 0],
      [2, 0, 2],
    ]);
    // x 镜像
    expectPtsClose(built.solids[1].pts, [
      [0, 0, 0],
      [-2, 0, 2],
    ]);
    for (const s of built.solids) {
      expect(s.assetKey).toBe('flyrafter');
      expect(s.shape).toEqual({ round: false, radius: 0, section: [0.096, 0.096] });
      expect(s.color).toBe(RAFTER_STYLE.corner_flyrafter.color);
    }
  });

  it('仔角梁（6 点闭合轮廓）：沿 Y 挤出 3DK，assetKey=jiaoliang_child', () => {
    const item = mkItem({
      type: 'jiaoliang_child',
      vectors: HEX,
    });
    const built = buildRafterSolids(b, [item]);
    expect(built.solids.length).toBe(1);
    const s = built.solids[0];
    expect(s.assetKey).toBe('jiaoliang_child');
    expect(s.extrudeY).toBeCloseTo(3 * b.DK, 10);
    expect(s.pts.length).toBe(6);
    expect(s.pts[0]).toEqual(up(0, 0, 0));
    expect(s.pts[1]).toEqual(up(1, 0, 0));
    expect(s.color).toBe(RAFTER_STYLE.jiaoliang_child.color);
  });

  it('罗锅椽（curve_points 折线）：x 取 location.x，y/z 为绝对坐标；array 沿局部 X 平移', () => {
    const curve: Triple3[] = [
      [0, 1, 2],
      [0, 2, 3],
    ];
    const item = mkItem({
      type: 'rafter_curve',
      location: [0.5, 0, 0],
      dimensions: [1, 0, 0],
      curve_points: curve,
      bevel_depth: 0.05,
      array: { count: 2, offset: [1, 0, 0] },
    });
    const built = buildRafterSolids(b, [item]);
    expect(built.solids.length).toBe(2);
    expect(built.solids[0].pts).toEqual([up(0.5, 1, 2), up(0.5, 2, 3)]);
    expect(built.solids[1].pts).toEqual([up(1.5, 1, 2), up(1.5, 2, 3)]);
    for (const s of built.solids) {
      expect(s.assetKey).toBeUndefined();
      expect(s.shape).toEqual({ round: true, radius: 0.05, section: [0.1, 0.1] });
      expect(s.color).toBe(RAFTER_STYLE.rafter_curve.color);
    }
  });

  it('翼角定位线（corner_*_curve）：curve_points 直接作为定位线（含 x/y 镜像与对角形态），同时是小连檐扫掠源', () => {
    const curve: Triple3[] = [
      [1, 2, 3],
      [1, 2, 3],
      [2, 2, 3],
      [3, 2, 3],
    ];
    const item = mkItem({
      type: 'corner_rafter_curve',
      curve_points: curve,
      mirror_axis: [true, true, false],
    });
    const built = buildRafterSolids(b, [item]);
    expect(built.solids.length).toBe(0);
    expect(built.eaves.length).toBe(1);
    expect(built.eaves[0]).toBe(item);
    // 2×2 镜像形态
    expect(built.guides.length).toBe(4);
    for (const g of built.guides) {
      expect(g.pts.length).toBe(4);
      expect(g.color).toBe(RAFTER_STYLE.corner_rafter_curve.color);
      expect(g.w).toBe(RAFTER_STYLE.corner_rafter_curve.w);
    }
    const xs = built.guides.map((g) => g.pts[0][0]);
    const zs = built.guides.map((g) => g.pts[0][2]);
    expect(new Set(xs)).toEqual(new Set([1, -1]));
    // up(x,y,z)=[x,z,y]：原始 [1,2,3] → [1,3,2]，y 镜像后落在第三分量（取反）
    expect(new Set(zs)).toEqual(new Set([2, -2]));
    expect(built.guides[0].pts[0]).toEqual([1, 3, 2]);

    // 带 diagonal_* → 追加对角镜像形态，8 条
    const diagItem = mkItem({
      type: 'corner_flyrafter_curve',
      curve_points: curve,
      mirror_axis: [true, true, false],
      diagonal_rotation: Math.PI / 4,
      diagonal_location: [0, 0, 0],
    });
    const diagBuilt = buildRafterSolids(b, [diagItem]);
    expect(diagBuilt.guides.length).toBe(8);
    expect(
      diagBuilt.guides.every((g) => g.color === RAFTER_STYLE.corner_flyrafter_curve.color),
    ).toBe(true);
  });

  it('默认样本（悬山）：632 段实体、无定位线 / 小连檐；624 合批 + 8 单件', () => {
    const b3: BData = DEFAULT_BDATA;
    const items = buildRafterItems(b3);
    const built = buildRafterSolids(b3, items);
    expect(built.solids.length).toBe(632);
    expect(built.guides.length).toBe(0);
    expect(built.eaves.length).toBe(0);
    const split = splitRafterSolids(built.solids);
    expect(split.batch.length).toBe(624);
    expect(split.round.length).toBe(0);
    expect(split.single.length).toBe(8);
    expect(built.solids.filter((s) => s.assetKey === 'rafter').length).toBe(468);
    expect(built.solids.filter((s) => s.assetKey === 'flyrafter').length).toBe(156);
  });

  it('庑殿（有翼角）：836 段、16 条定位线、2 件小连檐；合批 804（含 4 根角梁 + 4 件仔角梁挤出）', () => {
    const b1: BData = { ...DEFAULT_BDATA, roof_style: 1 };
    const items = buildRafterItems(b1);
    const built = buildRafterSolids(b1, items);
    // 正身大连檐已连到翼角，不再补一层翼角连檐
    expect(built.solids.length).toBe(836);
    expect(built.guides.length).toBe(16);
    expect(built.eaves.length).toBe(2);
    expect(built.eaves.map((e) => e.type)).toEqual([
      'corner_rafter_curve',
      'corner_flyrafter_curve',
    ]);

    // 前 8 条翼角定位线、后 8 条翼角飞椽定位线
    for (let i = 0; i < 16; i++) {
      const g = built.guides[i];
      expect(g.pts.length).toBe(4);
      if (i < 8) {
        expect(g.color).toBe(RAFTER_STYLE.corner_rafter_curve.color);
        expect(g.w).toBe(RAFTER_STYLE.corner_rafter_curve.w);
      } else {
        expect(g.color).toBe(RAFTER_STYLE.corner_flyrafter_curve.color);
        expect(g.w).toBe(RAFTER_STYLE.corner_flyrafter_curve.w);
      }
    }
    // 镜像后四角都有（x 有正有负）
    const allX = built.guides.flatMap((g) => g.pts.map((p) => p[0]));
    expect(allX.some((x) => x > 0)).toBe(true);
    expect(allX.some((x) => x < 0)).toBe(true);

    const split = splitRafterSolids(built.solids);
    expect(split.batch.length).toBe(804);
    expect(split.round.length).toBe(0);
    expect(split.single.length).toBe(32);

    const kids = built.solids.filter((s) => s.assetKey === 'jiaoliang_child');
    expect(kids.length).toBe(4);
    for (const k of kids) {
      expect(k.extrudeY).toBeCloseTo(3 * b1.DK, 10);
      expect(k.pts.length).toBe(6);
      expect(k.color).toBe(RAFTER_STYLE.jiaoliang_child.color);
    }
    expect(built.solids.filter((s) => s.assetKey === 'cornerbeam').length).toBe(4);
  });

  it('歇山卷棚（roof_style=8）：罗锅椽为无资产圆断面 → round 分流 112 段', () => {
    const b8: BData = { ...DEFAULT_BDATA, roof_style: 8 };
    const built = buildRafterSolids(b8, buildRafterItems(b8));
    const split = splitRafterSolids(built.solids);
    expect(split.round.length).toBe(112);
    expect(split.batch.length).toBe(776);
    for (const s of split.round) {
      expect(s.assetKey).toBeUndefined();
      expect(s.shape.round).toBe(true);
      expect(s.color).toBe(RAFTER_STYLE.rafter_curve.color);
    }
  });
});

describe('椽件分流与合批（splitRafterSolids / buildRafterBatch / buildRoundRafters）', () => {
  it('splitRafterSolids：合批（无挤出且 assetKey∈{rafter,flyrafter}）/ 圆椽（无资产、圆、无挤出）/ 其余单件', () => {
    const batchRafter = mkSolid({
      assetKey: 'rafter',
      shape: { round: true, radius: 0.05, section: [0.1, 0.1] },
    });
    const batchFly = mkSolid({ assetKey: 'flyrafter' });
    const round = mkSolid({
      shape: { round: true, radius: 0.05, section: [0.1, 0.1] },
    });
    const singleBeam = mkSolid({ assetKey: 'cornerbeam' });
    const extrudeFly = mkSolid({ assetKey: 'flyrafter', extrudeY: 1 });
    const square = mkSolid();
    const roundWithAsset = mkSolid({
      assetKey: 'cornerbeam',
      shape: { round: true, radius: 0.05, section: [0.1, 0.1] },
    });
    const split = splitRafterSolids([
      batchRafter,
      batchFly,
      round,
      singleBeam,
      extrudeFly,
      square,
      roundWithAsset,
    ]);
    expect(split.batch).toEqual([batchRafter, batchFly]);
    expect(split.round).toEqual([round]);
    expect(split.single).toEqual([singleBeam, extrudeFly, square, roundWithAsset]);
  });

  it('buildRafterBatch：空输入 / 无模板 → 空 group `rafter.batch`', () => {
    const empty = buildRafterBatch([], null, null);
    expect(empty).toBeInstanceOf(Group);
    expect(empty.name).toBe('rafter.batch');
    expect(empty.children.length).toBe(0);

    const solid = mkSolid({ assetKey: 'rafter' });
    expect(buildRafterBatch([solid], null, null).children.length).toBe(0);
    // 单段 2 点 = 1 个实例
    expect(buildRafterBatch([solid], null, null).children.length).toBe(0);
  });

  it('buildRafterBatch：默认样本生成 rb.rafter.* / rb.flyrafter.* 两个 InstancedMesh，矩阵与 solidSegmentMatrix 一致', () => {
    const b: BData = DEFAULT_BDATA;
    const split = splitRafterSolids(buildRafterSolids(b, buildRafterItems(b)).solids);
    const tplR = fakeTemplate('body');
    const tplF = fakeTemplate('body');
    // 用同一模板名区分 key：name 前缀不同
    const root = buildRafterBatch(split.batch, tplR.scene, tplF.scene);
    expect(root.name).toBe('rafter.batch');
    expect(root.children.length).toBe(2);

    const instR = root.children.find((c) => c.name === 'rb.rafter.body') as InstancedMesh;
    const instF = root.children.find((c) => c.name === 'rb.flyrafter.body') as InstancedMesh;
    expect(instR).toBeDefined();
    expect(instF).toBeDefined();
    expect(instR.count).toBe(468);
    expect(instF.count).toBe(156);

    for (const inst of [instR, instF]) {
      expect((inst as unknown as { isInstancedMesh: boolean }).isInstancedMesh).toBe(true);
      expect(inst.castShadow).toBe(true);
      expect(inst.receiveShadow).toBe(true);
      expect(inst.frustumCulled).toBe(true);
    }
    expect(instR.geometry).toBe(tplR.mesh.geometry);
    expect(instR.material).toBe(tplR.mesh.material);
    expect(instF.geometry).toBe(tplF.mesh.geometry);
    expect(instF.material).toBe(tplF.mesh.material);

    // 第一根 rafter 的实例矩阵 = solidSegmentMatrix('rafter', …, false)
    const firstR = split.batch.find((s) => s.assetKey === 'rafter')!;
    const partR = solidAssetParts(firstR)[0];
    const wantR = solidSegmentMatrix(
      'rafter',
      partR.mid,
      partR.dir,
      partR.len,
      firstR.shape.section,
    );
    const gotR = new Matrix4();
    instR.getMatrixAt(0, gotR);
    expectMatrixClose(gotR, wantR);

    // 第一根 flyrafter = reverseAxis=true
    const firstF = split.batch.find((s) => s.assetKey === 'flyrafter')!;
    const partF = solidAssetParts(firstF)[0];
    const wantF = solidSegmentMatrix(
      'flyrafter',
      partF.mid,
      partF.dir,
      partF.len,
      firstF.shape.section,
      true,
    );
    const gotF = new Matrix4();
    instF.getMatrixAt(0, gotF);
    expectMatrixClose(gotF, wantF);

    // castShadow 参数可关；模板缺失时对应 key 不出实例
    const noShadow = buildRafterBatch(split.batch, tplR.scene, tplF.scene, false);
    expect(noShadow.children.every((c) => (c as InstancedMesh).castShadow === false)).toBe(true);
    const onlyR = buildRafterBatch(split.batch, tplR.scene, null);
    expect(onlyR.children.length).toBe(1);
    expect(onlyR.children[0].name).toBe('rb.rafter.body');
  });

  it('buildRafterBatch：飞椽方向按 reverseAxis 反向对齐；无 mesh 名时回退 out.length', () => {
    const fly = mkSolid({
      assetKey: 'flyrafter',
      pts: [
        [0, 0, 0],
        [2, 0, 0],
      ],
      shape: { round: false, radius: 0, section: [0.12, 0.12] },
    });
    const tplR = fakeTemplate('body');
    const tplF = fakeTemplate('');
    const root = buildRafterBatch([fly], tplR.scene, tplF.scene);
    expect(root.children.length).toBe(1);
    const inst = root.children[0] as InstancedMesh;
    expect(inst.name).toBe('rb.flyrafter.0');
    const got = new Matrix4();
    inst.getMatrixAt(0, got);
    const wantRev = solidSegmentMatrix(
      'flyrafter',
      new Vector3(1, 0, 0),
      new Vector3(2, 0, 0),
      2,
      [0.12, 0.12],
      true,
    );
    expectMatrixClose(got, wantRev);
    // 反向与非反向必须不同（局部 X 分别对 −dir / +dir）
    const wantFwd = solidSegmentMatrix(
      'flyrafter',
      new Vector3(1, 0, 0),
      new Vector3(2, 0, 0),
      2,
      [0.12, 0.12],
      false,
    );
    expect(got.elements[0]).not.toBeCloseTo(wantFwd.elements[0], 3);
  });

  it('buildRoundRafters：按颜色合批圆椽；只收无资产 / 无挤出的圆断面件', () => {
    const b8: BData = { ...DEFAULT_BDATA, roof_style: 8 };
    const built = buildRafterSolids(b8, buildRafterItems(b8));
    const split = splitRafterSolids(built.solids);
    const insts = buildRoundRafters(split.round);
    expect(insts.length).toBe(1);
    const inst = insts[0];
    expect(inst.name).toBe(`rafter.round.${RAFTER_STYLE.rafter_curve.color}`);
    const totalParts = split.round.reduce((n, s) => n + solidAssetParts(s).length, 0);
    expect(totalParts).toBeGreaterThan(split.round.length);
    expect(inst.count).toBe(totalParts);
    expect(inst.geometry).toBe(ROUND_RAFTER_GEO);
    expect(inst.castShadow).toBe(true);
    expect(inst.receiveShadow).toBe(true);
    expect(inst.frustumCulled).toBe(true);
    const mat = inst.material as MeshStandardMaterial;
    expect(`#${mat.color.getHexString()}`).toBe(RAFTER_STYLE.rafter_curve.color);
    expect(mat.roughness).toBe(0.8);

    // 首实例：位置 = 段中点，缩放 = (radius, len, radius)，Y 轴对齐段方向
    const first = split.round[0];
    const part = solidAssetParts(first)[0];
    const m = new Matrix4();
    inst.getMatrixAt(0, m);
    const pos = new Vector3();
    const quat = new Quaternion();
    const scl = new Vector3();
    m.decompose(pos, quat, scl);
    expectVecClose(pos, part.mid);
    // instanceMatrix 是 float32，缩放按 float32 精度比较
    expect(scl.x).toBeCloseTo(first.shape.radius, 5);
    expect(scl.y).toBeCloseTo(part.len, 5);
    expect(scl.z).toBeCloseTo(first.shape.radius, 5);
    expectVecClose(new Vector3(0, 1, 0).applyQuaternion(quat), part.dir.clone().normalize());

    // 合成样本：两种颜色 → 两个 InstancedMesh；带资产 / 挤出 / 方断面的被跳过
    const r = { round: true, radius: 0.05, section: [0.1, 0.1] as [number, number] };
    const red = mkSolid({ color: '#ff0000', shape: r });
    const blue = mkSolid({ color: '#0000ff', shape: r });
    const skipped = [
      mkSolid({ color: '#123456', shape: r, assetKey: 'rafter' }),
      mkSolid({ color: '#123456', shape: r, extrudeY: 0.1 }),
      mkSolid({ color: '#123456' }),
    ];
    const mixed = buildRoundRafters([red, blue, ...skipped]);
    expect(mixed.map((x) => x.name).sort()).toEqual([
      'rafter.round.#0000ff',
      'rafter.round.#ff0000',
    ]);
    expect(mixed.every((x) => x.count === 1)).toBe(true);
  });
});

describe('单件椽件（buildRafterSolid / buildRafterGuide / buildCornerEave）', () => {
  it('buildRafterExtrudeGeometry：挤出厚度居中；不足 3 点 / 共线 / 无 extrudeY 返回 null', () => {
    const s = mkSolid({
      pts: HEX,
      extrudeY: 0.2,
      assetKey: 'jiaoliang_child',
    });
    const geo = buildRafterExtrudeGeometry(s);
    expect(geo).not.toBeNull();
    const pos = geo!.getAttribute('position');
    expect(pos.count).toBeGreaterThan(0);
    // 挤出后 y 范围 = 轮廓 y ± 0.1（轮廓 y=0）
    geo!.computeBoundingBox();
    expect(geo!.boundingBox!.min.y).toBeCloseTo(-0.1, 5);
    expect(geo!.boundingBox!.max.y).toBeCloseTo(0.1, 5);

    expect(buildRafterExtrudeGeometry(mkSolid({ extrudeY: 0.2 }))).toBeNull();
    expect(
      buildRafterExtrudeGeometry(
        mkSolid({
          pts: [
            [0, 0, 0],
            [1, 0, 0],
          ],
          extrudeY: 0.2,
        }),
      ),
    ).toBeNull();
    expect(
      buildRafterExtrudeGeometry(
        mkSolid({
          pts: [
            [0, 0, 0],
            [1, 0, 0],
            [2, 0, 0],
          ],
          extrudeY: 0.2,
        }),
      ),
    ).toBeNull();
    expect(buildRafterExtrudeGeometry(mkSolid({ pts: HEX }))).toBeNull();
  });

  it('buildRafterSolid：挤出体无角梁模板 → 单材质 DoubleSide 的 `jl.plain`', () => {
    const s = mkSolid({
      pts: HEX,
      extrudeY: 0.192,
      color: '#c05a34',
      assetKey: 'jiaoliang_child',
      shape: { round: false, radius: 0, section: [0.12, 0.2] },
    });
    const out = buildRafterSolid(s, emptyTemplates());
    expect(out).toBeInstanceOf(Mesh);
    expect(out.name).toBe('jl.plain');
    expect((out as Mesh).geometry).toBeInstanceOf(ExtrudeGeometry);
    const mat = (out as Mesh).material as MeshStandardMaterial;
    expect(mat).toBeInstanceOf(MeshStandardMaterial);
    expect(`#${mat.color.getHexString()}`).toBe('#c05a34');
    expect(mat.roughness).toBe(0.78);
    expect(mat.side).toBe(DoubleSide);
    expect(out.castShadow).toBe(true);
    expect(out.receiveShadow).toBe(true);
  });

  it('buildRafterSolid：仔角梁配 cornerbeamS 模板 → `jl.extrude` 双材质按名字匹配两槽', () => {
    const dragon = new MeshStandardMaterial({ color: '#ff0000' });
    dragon.name = 'Paint.samll-corner-rafter';
    const green = new MeshStandardMaterial({ color: '#00ff00' });
    green.name = 'Paint.Green.Dark';
    // 故意把双槽顺序颠倒，验证按名字匹配
    const mesh = new Mesh(new BoxGeometry(1, 1, 1), [dragon, green]);
    const cornerbeamS = new Group();
    cornerbeamS.add(mesh);

    const s = mkSolid({
      pts: HEX,
      extrudeY: 0.192,
      color: '#c05a34',
      assetKey: 'jiaoliang_child',
    });
    const out = buildRafterSolid(s, { ...emptyTemplates(), cornerbeamS });
    expect(out).toBeInstanceOf(Mesh);
    expect(out.name).toBe('jl.extrude');
    const mats = (out as Mesh).material as MeshStandardMaterial[];
    expect(Array.isArray(mats)).toBe(true);
    expect(mats.length).toBe(2);
    expect(mats[0]).toBe(green);
    expect(mats[1]).toBe(dragon);
    expect(out.castShadow).toBe(true);
    expect(out.receiveShadow).toBe(true);

    // 模板只有一个材质 → 退回单材质 `jl.plain`
    const single = new Group();
    single.add(new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial()));
    const plain = buildRafterSolid(s, { ...emptyTemplates(), cornerbeamS: single });
    expect(plain.name).toBe('jl.plain');
  });

  it('buildRafterSolid：资产段套模板（rafter 正向 / flyrafter 反向），缺模板退回程序化几何', () => {
    const tpl = fakeTemplate('part');
    tpl.scene.name = 'rafterTpl';
    const s = mkSolid({
      assetKey: 'rafter',
      pts: [
        [0, 0, 0],
        [2, 0, 0],
      ],
      shape: { round: false, radius: 0, section: [0.2, 0.3] },
    });
    const group = buildRafterSolid(s, { ...emptyTemplates(), rafter: tpl.scene });
    expect(group).toBeInstanceOf(Group);
    expect(group.name).toBe('rafter.solid');
    expect(group.children.length).toBe(1);
    const child = group.children[0];
    expect(child.name).toBe('rafterTpl');
    expect(child.position.toArray()).toEqual([1, 0, 0]);
    expect(child.scale.x).toBeCloseTo(1, 10);
    expect(child.scale.y).toBeCloseTo(0.4, 10);
    expect(child.scale.z).toBeCloseTo(0.6, 10);
    expectVecClose(new Vector3(1, 0, 0).applyQuaternion(child.quaternion), new Vector3(1, 0, 0));

    // flyrafter：reverseAxis 让局部 X 对齐 −dir
    const fly = mkSolid({
      assetKey: 'flyrafter',
      pts: [
        [0, 0, 0],
        [2, 0, 0],
      ],
      shape: { round: false, radius: 0, section: [0.12, 0.12] },
    });
    const flyGroup = buildRafterSolid(fly, { ...emptyTemplates(), flyrafter: tpl.scene });
    expect(flyGroup.children.length).toBe(1);
    expectVecClose(
      new Vector3(1, 0, 0).applyQuaternion(flyGroup.children[0].quaternion),
      new Vector3(-1, 0, 0),
    );

    // 缺资产模板：assetKey 仍按断面走程序化圆柱 / 方盒
    const roundSolid = mkSolid({
      assetKey: 'rafter',
      shape: { round: true, radius: 0.05, section: [0.1, 0.1] },
    });
    const cylGroup = buildRafterSolid(roundSolid, emptyTemplates());
    expect(cylGroup.name).toBe('rafter.solid');
    expect(cylGroup.children[0].name).toBe('rafter.cyl');
    const cubeGroup = buildRafterSolid(s, emptyTemplates());
    expect(cubeGroup.children[0].name).toBe('rafter.box');
  });

  it('buildRafterSolid：程序化圆椽（CylinderGeometry 7 段、roughness 0.8）与方木（boxQuaternionUpright）', () => {
    const round = mkSolid({
      color: '#336699',
      pts: [
        [0, 0, 0],
        [0, 0, 2],
      ],
      shape: { round: true, radius: 0.08, section: [0.16, 0.16] },
    });
    const g1 = buildRafterSolid(round, emptyTemplates());
    expect(g1.name).toBe('rafter.solid');
    expect(g1.children.length).toBe(1);
    const cyl = g1.children[0] as Mesh;
    expect(cyl.name).toBe('rafter.cyl');
    const cgeo = cyl.geometry as CylinderGeometry;
    expect(cgeo).toBeInstanceOf(CylinderGeometry);
    expect(cgeo.parameters.radiusTop).toBeCloseTo(0.08, 10);
    expect(cgeo.parameters.radiusBottom).toBeCloseTo(0.08, 10);
    expect(cgeo.parameters.height).toBeCloseTo(2, 10);
    expect(cgeo.parameters.radialSegments).toBe(7);
    expect(cyl.position.toArray()).toEqual([0, 0, 1]);
    expectVecClose(new Vector3(0, 1, 0).applyQuaternion(cyl.quaternion), new Vector3(0, 0, 1));
    const cmat = cyl.material as MeshStandardMaterial;
    expect(`#${cmat.color.getHexString()}`).toBe('#336699');
    expect(cmat.roughness).toBe(0.8);
    expect(cyl.castShadow).toBe(true);

    const cube = mkSolid({
      color: '#996633',
      pts: [
        [0, 0, 0],
        [2, 0, 0],
      ],
      shape: { round: false, radius: 0, section: [0.12, 0.2] },
    });
    const g2 = buildRafterSolid(cube, emptyTemplates());
    const box = g2.children[0] as Mesh;
    expect(box.name).toBe('rafter.box');
    const bgeo = box.geometry as BoxGeometry;
    expect(bgeo).toBeInstanceOf(BoxGeometry);
    expect(bgeo.parameters.width).toBeCloseTo(0.12, 10);
    expect(bgeo.parameters.height).toBeCloseTo(2, 10);
    expect(bgeo.parameters.depth).toBeCloseTo(0.2, 10);
    expect(box.position.toArray()).toEqual([1, 0, 0]);
    expect(box.quaternion.angleTo(boxQuaternionUpright(new Vector3(1, 0, 0)))).toBeLessThan(1e-9);
    const bmat = box.material as MeshStandardMaterial;
    expect(`#${bmat.color.getHexString()}`).toBe('#996633');
    expect(bmat.roughness).toBe(0.82);
    expect(box.castShadow).toBe(true);
  });

  it('buildRafterSolid：多段折线 → 每段一个子网格', () => {
    const solid = mkSolid({
      shape: { round: true, radius: 0.05, section: [0.1, 0.1] },
      pts: [
        [0, 0, 0],
        [1, 0, 0],
        [1, 0, 1],
      ],
    });
    const g = buildRafterSolid(solid, emptyTemplates());
    expect(g.children.length).toBe(2);
    expect(g.children.every((c) => c.name === 'rafter.cyl')).toBe(true);
  });

  it('buildRafterGuide：Line2 / LineGeometry / LineMaterial（颜色、线宽、resolution、name）', () => {
    const guide = {
      pts: [
        [0, 0, 0],
        [1, 2, 3],
        [4, 5, 6],
      ] as Triple3[],
      color: '#ff8800',
      w: 2.4,
    };
    const line = buildRafterGuide(guide, [640, 480], 'rafter.guide.0');
    expect(line).toBeInstanceOf(Line2);
    expect(line.name).toBe('rafter.guide.0');
    expect(line.geometry.getAttribute('instanceStart')).toBeDefined();
    expect(line.geometry.getAttribute('instanceStart').count).toBe(2);
    const mat = line.material as LineMaterial;
    expect(mat).toBeInstanceOf(LineMaterial);
    expect(mat.linewidth).toBe(2.4);
    expect(mat.color.getHexString()).toBe('ff8800');
    expect(mat.resolution.x).toBe(640);
    expect(mat.resolution.y).toBe(480);

    const noName = buildRafterGuide(guide, [1, 2]);
    expect(noName.name).toBe('');
  });

  it('buildCornerEave：翼角小连檐（材质 / 名字 / 阴影）；无 curve_points 返回 null', () => {
    const b1: BData = { ...DEFAULT_BDATA, roof_style: 1 };
    const built = buildRafterSolids(b1, buildRafterItems(b1));
    const eave = buildCornerEave(built.eaves[0], b1.DK);
    expect(eave).not.toBeNull();
    expect(eave!.name).toBe('corner.eave');
    const mat = eave!.material as MeshStandardMaterial;
    expect(mat).toBeInstanceOf(MeshStandardMaterial);
    expect(`#${mat.color.getHexString()}`).toBe(RAFTER_STYLE.lkm.color);
    expect(mat.roughness).toBe(0.85);
    expect(mat.side).toBe(DoubleSide);
    expect(eave!.castShadow).toBe(true);
    expect(eave!.receiveShadow).toBe(true);
    expect(eave!.geometry.getAttribute('position').count).toBeGreaterThan(0);

    expect(buildCornerEave(mkItem(), b1.DK)).toBeNull();
  });
});

describe('椽架层（buildRafters）', () => {
  it('默认悬山、无资产：根 `rafter`，顺序 = 空合批 group → 8 件单件（程序化方木），无小连檐 / 定位线', () => {
    const b: BData = DEFAULT_BDATA;
    const root = buildRafters({ b, resolution: [800, 600] });
    expect(root).toBeInstanceOf(Group);
    expect(root.name).toBe('rafter');
    const built = buildRafterSolids(b, buildRafterItems(b));
    const split = splitRafterSolids(built.solids);
    expect(root.children.length).toBe(1 + split.single.length);
    expect(root.children[0].name).toBe('rafter.batch');
    expect(root.children[0].children.length).toBe(0);
    for (const child of root.children.slice(1)) {
      expect(child.name).toBe('rafter.solid');
      expect(child.children.length).toBe(1);
      expect(child.children[0].name).toBe('rafter.box');
    }
  });

  it('默认悬山、带 rafter/flyrafter 模板：合批 group 下出现 2 个 InstancedMesh', () => {
    const b: BData = DEFAULT_BDATA;
    const tplR = fakeTemplate('body');
    const tplF = fakeTemplate('body');
    const root = buildRafters({
      b,
      resolution: [800, 600],
      assets: { rafter: tplR.scene, flyrafter: tplF.scene },
    });
    const batch = root.children[0];
    expect(batch.name).toBe('rafter.batch');
    expect(batch.children.length).toBe(2);
    expect(batch.children.map((c) => c.name).sort()).toEqual([
      'rb.flyrafter.body',
      'rb.rafter.body',
    ]);
  });

  it('庑殿：子节点顺序 合批 → 单件 → 小连檐 → 定位线；定位线 resolution 透传画布尺寸', () => {
    const b1: BData = { ...DEFAULT_BDATA, roof_style: 1 };
    const built = buildRafterSolids(b1, buildRafterItems(b1));
    const split = splitRafterSolids(built.solids);
    const root = buildRafters({ b: b1, resolution: [640, 480] });
    expect(root.name).toBe('rafter');
    expect(root.children.length).toBe(
      1 + split.single.length + built.eaves.length + built.guides.length,
    );
    expect(root.children[0].name).toBe('rafter.batch');

    const singleEnd = 1 + split.single.length;
    expect(
      root.children
        .slice(1, singleEnd)
        .every((c) => c.name === 'rafter.solid' || c.name === 'jl.plain'),
    ).toBe(true);
    const eaves = root.children.slice(singleEnd, singleEnd + built.eaves.length);
    expect(eaves.every((c) => c.name === 'corner.eave')).toBe(true);
    const guides = root.children.slice(singleEnd + built.eaves.length);
    expect(guides.map((c) => c.name)).toEqual(built.guides.map((_, i) => `rafter.guide.${i}`));
    for (const g of guides) {
      const mat = (g as unknown as { material: LineMaterial }).material;
      expect(mat.resolution.x).toBe(640);
      expect(mat.resolution.y).toBe(480);
    }
  });

  it('歇山卷棚：合批 group 之后是圆椽 InstancedMesh（位于单件之前）', () => {
    const b8: BData = { ...DEFAULT_BDATA, roof_style: 8 };
    const built = buildRafterSolids(b8, buildRafterItems(b8));
    const split = splitRafterSolids(built.solids);
    const root = buildRafters({ b: b8, resolution: [100, 50] });
    expect(root.children[0].name).toBe('rafter.batch');
    const roundChild = root.children[1] as InstancedMesh;
    expect(roundChild.name).toBe(`rafter.round.${RAFTER_STYLE.rafter_curve.color}`);
    expect((roundChild as unknown as { isInstancedMesh?: boolean }).isInstancedMesh).toBe(true);
    expect(roundChild.count).toBe(split.round.reduce((n, s) => n + solidAssetParts(s).length, 0));
    // 其余为单件 + 小连檐 + 定位线
    expect(root.children.length).toBe(
      1 + 1 + split.single.length + built.eaves.length + built.guides.length,
    );
  });

  it('octagon=true（八角亭）：不追加翼角件，无小连檐与定位线', () => {
    const b2: BData = { ...DEFAULT_BDATA, roof_style: 2 };
    const itemsOct = buildRafterItems(b2, true);
    const builtOct = buildRafterSolids(b2, itemsOct);
    const splitOct = splitRafterSolids(builtOct.solids);
    expect(builtOct.guides.length).toBe(0);
    expect(builtOct.eaves.length).toBe(0);

    const rootOct = buildRafters({ b: b2, octagon: true, resolution: [320, 240] });
    expect(rootOct.children.length).toBe(1 + splitOct.single.length);
    expect(
      rootOct.children.some((c) => c.name.startsWith('rafter.guide.') || c.name === 'corner.eave'),
    ).toBe(false);

    // 对照：非 octagon 的歇山有翼角定位线 / 小连檐
    const rootFull = buildRafters({ b: b2, resolution: [320, 240] });
    expect(rootFull.children.length).toBeGreaterThan(rootOct.children.length);
    expect(rootFull.children.some((c) => c.name === 'corner.eave')).toBe(true);
    expect(rootFull.children.some((c) => c.name.startsWith('rafter.guide.'))).toBe(true);
  });

  it('节点均不挂父级 / 模板克隆后彼此独立（可安全释放）', () => {
    const b: BData = DEFAULT_BDATA;
    const tplR = fakeTemplate('body');
    const root = buildRafters({
      b,
      resolution: [1, 1],
      assets: { rafter: tplR.scene, flyrafter: fakeTemplate('body').scene },
    });
    const batch = root.children[0] as Object3D;
    expect(batch.parent).toBe(root);
    // 模板原始 scene 未被挂走
    expect(tplR.scene.parent).toBeNull();
    expect(batch.children.every((c) => c.parent === batch)).toBe(true);
  });
});
