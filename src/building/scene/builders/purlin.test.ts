// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { BoxGeometry, Group, Mesh, MeshStandardMaterial, Vector3, type Object3D } from 'three';
import { DEFAULT_BDATA, LR_STYLE_SET, getPurlinPos, type BData } from '../../core/spec';
import { assetUrl } from '../../assetUrl';
import {
  BAN_DROP_DK,
  FANG_DROP_DK,
  FUJIMU_RISE_DK,
  PURLIN_BASE_DIM,
  PURLIN_BOX_COLOR,
  PURLIN_RADIUS_DK,
  PURLIN_URL,
  buildPurlin,
  purlinSolids,
} from './purlin';

function fakePurlinScene(): { scene: Group; mesh: Mesh; material: MeshStandardMaterial } {
  const material = new MeshStandardMaterial({ color: '#ffffff' });
  const mesh = new Mesh(new BoxGeometry(1, 1, 1), material);
  mesh.name = 'purlinMesh';
  const scene = new Group();
  scene.add(mesh);
  return { scene, mesh, material };
}

describe('檩条数据（purlinSolids）', () => {
  const b: BData = DEFAULT_BDATA;
  const pts = getPurlinPos(b);

  it('默认三间悬山：圆檩 10 根 + 垫板枋盒体 10 件；前后坡成对、脊只一根 + 伏脊木', () => {
    const { cyls, boxes } = purlinSolids(b, pts);
    const dk = b.DK;
    const r = PURLIN_RADIUS_DK * dk;

    expect(pts.length).toBe(5);
    // 圆檩：挑檐桁 2 + 正心桁 2 + 金桁 4 + 脊桁 1 + 伏脊木 1
    expect(cyls.length).toBe(10);
    expect(cyls.filter((c) => c.kind === 'tiao').length).toBe(2);
    expect(cyls.filter((c) => c.kind === 'zheng').length).toBe(2);
    expect(cyls.filter((c) => c.kind === 'jin').length).toBe(5);
    expect(cyls.filter((c) => c.kind === 'fujimu').length).toBe(1);
    expect(cyls.every((c) => c.axis === 'x')).toBe(true);

    // 挑檐桁（i=0）：three 坐标 z=±p.y、y=p.z
    const tiao = cyls.filter((c) => c.kind === 'tiao');
    expect(tiao[0].pos).toEqual([0, pts[0].z, pts[0].y]);
    expect(tiao[1].pos).toEqual([0, pts[0].z, -pts[0].y]);
    expect(tiao[0].len).toBeCloseTo(2 * pts[0].x, 10);
    expect(tiao[0].r).toBeCloseTo(r, 10);

    // 脊桁（i=4, y=0）：只在 z=0 出一根
    const ridge = cyls.filter((c) => c.kind === 'jin' && Math.abs(c.pos[2]) < 1e-12);
    expect(ridge.length).toBe(1);
    expect(ridge[0].pos[1]).toBeCloseTo(pts[4].z, 10);
    expect(ridge[0].len).toBeCloseTo(2 * pts[4].x, 10);

    // 伏脊木：脊檩正上方 +FUJIMU_RISE_DK·DK
    const fujimu = cyls.find((c) => c.kind === 'fujimu')!;
    expect(fujimu.pos).toEqual([0, pts[4].z + FUJIMU_RISE_DK * dk, 0]);
    expect(fujimu.len).toBeCloseTo(2 * pts[4].x, 10);
    expect(fujimu.r).toBeCloseTo(r, 10);

    // 垫板 + 枋：仅 i>=2（金桁 / 脊桁），每坡各一件
    expect(boxes.length).toBe(10);
    expect(boxes.filter((x) => x.kind === 'ban').length).toBe(5);
    expect(boxes.filter((x) => x.kind === 'fang').length).toBe(5);

    // i=2 第一坡（+y 侧）
    const p2 = pts[2];
    expect(boxes[0]).toEqual({
      pos: [0, p2.z - BAN_DROP_DK * dk, p2.y],
      size: [2 * Math.max(p2.x, 0.1), 4 * dk, 1.5 * dk],
      kind: 'ban',
    });
    expect(boxes[1]).toEqual({
      pos: [0, p2.z - FANG_DROP_DK * dk, p2.y],
      size: [2 * Math.max(p2.x, 0.1), 3.6 * dk, 3 * dk],
      kind: 'fang',
    });

    // 脊架（i=4, y=0）：只一坡
    const p4 = pts[4];
    expect(boxes[8].pos).toEqual([0, p4.z - BAN_DROP_DK * dk, 0]);
    expect(boxes[9].pos).toEqual([0, p4.z - FANG_DROP_DK * dk, 0]);
  });

  it('两山檐檩 / 正心桁：庑殿 / 歇山 / 盝顶 / 歇山卷棚（LR_STYLE_SET）各加 4 根沿 Y 轴的檩', () => {
    for (const style of LR_STYLE_SET) {
      const bl: BData = { ...DEFAULT_BDATA, roof_style: style };
      const p = getPurlinPos(bl);
      const { cyls } = purlinSolids(bl, p);
      const side = cyls.filter((c) => c.axis === 'y');
      expect(side.length, `roof_style=${style}`).toBe(4);
      expect(side.map((c) => c.kind)).toEqual(['tiao', 'tiao', 'zheng', 'zheng']);

      const [p0, p1] = p;
      const x0 = Math.max(p0.x, 0.1);
      const x1 = Math.max(p1.x, 0.1);
      expect(side[0].pos).toEqual([x0, p0.z, 0]);
      expect(side[1].pos).toEqual([-x0, p0.z, 0]);
      expect(side[0].len).toBeCloseTo(2 * Math.max(p0.y, 0.1), 10);
      expect(side[2].pos).toEqual([x1, p1.z, 0]);
      expect(side[3].pos).toEqual([-x1, p1.z, 0]);
      expect(side[2].len).toBeCloseTo(2 * Math.max(p1.y, 0.1), 10);
      expect(side.every((c) => c.r === side[0].r)).toBe(true);
    }
  });

  it('非两山样式（悬山）不出沿 Y 轴檩；剖面不足 2 点时也不出两山檩', () => {
    const pang: BData = { ...DEFAULT_BDATA, roof_style: 3 };
    expect(purlinSolids(pang, getPurlinPos(pang)).cyls.some((c) => c.axis === 'y')).toBe(false);

    const bl: BData = { ...DEFAULT_BDATA, roof_style: 1 };
    const p = getPurlinPos(bl);
    expect(purlinSolids(bl, [p[0]]).cyls.some((c) => c.axis === 'y')).toBe(false);
  });
});

describe('檩条构建（buildPurlin）', () => {
  const b: BData = DEFAULT_BDATA;

  it('资产 URL / 基准尺寸常量', () => {
    expect(PURLIN_URL).toBe(assetUrl('/models/solid/purlin.glb'));
    expect(PURLIN_BASE_DIM).toEqual([2, 0.321, 0.321]);
    expect(PURLIN_BOX_COLOR).toEqual({ ban: '#b08a3f', fang: '#6d4b22' });
  });

  it('资产未就绪（scene 为 null / 省略）返回空 group（不出任何檩与盒体）', () => {
    const a = buildPurlin({ b, scene: null });
    expect(a).toBeInstanceOf(Group);
    expect(a.name).toBe('purlin');
    expect(a.children.length).toBe(0);
    expect(buildPurlin({ b }).children.length).toBe(0);
  });

  it('默认样本：圆檩走 purlin.glb 资产（位置 / 缩放 / 旋转 / name）', () => {
    const { scene } = fakePurlinScene();
    const root = buildPurlin({ b, scene });
    expect(root.name).toBe('purlin');
    const pts = getPurlinPos(b);
    const { cyls, boxes } = purlinSolids(b, pts);
    expect(root.children.length).toBe(cyls.length + boxes.length);

    const base = PURLIN_BASE_DIM;
    cyls.forEach((c, i) => {
      const node = root.children.find((o) => o.name === `purlin.${c.kind}.${i}`) as Object3D;
      expect(node, `purlin.${c.kind}.${i}`).toBeDefined();
      expect(node.position.toArray()).toEqual(c.pos);
      expect(node.scale.x).toBeCloseTo(c.len / base[0], 10);
      expect(node.scale.y).toBeCloseTo((2 * c.r) / base[1], 10);
      expect(node.scale.z).toBeCloseTo((2 * c.r) / base[2], 10);
      // axis='x' 不转；axis='y' 额外绕 Y 转 π/2（局部 X 轴 → 世界 −Z）
      const xAxis = new Vector3(1, 0, 0).applyQuaternion(node.quaternion);
      if (c.axis === 'x') {
        expect(xAxis.x).toBeCloseTo(1, 10);
        expect(xAxis.y).toBeCloseTo(0, 10);
        expect(xAxis.z).toBeCloseTo(0, 10);
      } else {
        expect(xAxis.x).toBeCloseTo(0, 10);
        expect(xAxis.y).toBeCloseTo(0, 10);
        expect(xAxis.z).toBeCloseTo(-1, 10);
      }
      // 克隆自资产场景，其子网格仍是模板里的那个 mesh
      expect(node.children[0]?.name).toBe('purlinMesh');
    });
  });

  it('默认样本：垫板 / 枋盒体（几何 / 位置 / 颜色 / 粗糙度 / 阴影）', () => {
    const { scene } = fakePurlinScene();
    const root = buildPurlin({ b, scene });
    const pts = getPurlinPos(b);
    const { boxes } = purlinSolids(b, pts);

    boxes.forEach((s, i) => {
      const mesh = root.children.find((o) => o.name === `purlin.box.${s.kind}.${i}`) as Mesh;
      expect(mesh, `purlin.box.${s.kind}.${i}`).toBeDefined();
      expect(mesh).toBeInstanceOf(Mesh);
      expect(mesh.position.toArray()).toEqual(s.pos);
      const geo = mesh.geometry as BoxGeometry;
      expect(geo).toBeInstanceOf(BoxGeometry);
      expect(geo.parameters.width).toBeCloseTo(s.size[0], 10);
      expect(geo.parameters.height).toBeCloseTo(s.size[1], 10);
      expect(geo.parameters.depth).toBeCloseTo(s.size[2], 10);
      const mat = mesh.material as MeshStandardMaterial;
      expect(mat).toBeInstanceOf(MeshStandardMaterial);
      expect(`#${mat.color.getHexString()}`).toBe(PURLIN_BOX_COLOR[s.kind]);
      expect(mat.roughness).toBe(0.82);
      expect(mesh.castShadow).toBe(true);
      expect(mesh.receiveShadow).toBe(true);
    });

    // 抽查颜色常量本身：垫板偏黄、枋偏深褐
    expect(PURLIN_BOX_COLOR.ban).toBe('#b08a3f');
    expect(PURLIN_BOX_COLOR.fang).toBe('#6d4b22');
  });

  it('两山屋面：沿 Y 轴檩同样走资产并额外转 π/2', () => {
    const bl: BData = { ...DEFAULT_BDATA, roof_style: 1 };
    const { scene } = fakePurlinScene();
    const root = buildPurlin({ b: bl, scene });
    const side = purlinSolids(bl, getPurlinPos(bl)).cyls.filter((c) => c.axis === 'y');
    expect(side.length).toBe(4);
    // name 后缀是 cyls 数组下标：两山檩排在全剖面檩之后，逐一核对位置与朝向
    const cyls = purlinSolids(bl, getPurlinPos(bl)).cyls;
    const firstSideIdx = cyls.findIndex((c) => c.axis === 'y');
    side.forEach((c, k) => {
      const idx = firstSideIdx + k;
      const node = root.children.find((o) => o.name === `purlin.${c.kind}.${idx}`);
      expect(node, `purlin.${c.kind}.${idx}`).toBeDefined();
      expect(node!.position.toArray()).toEqual(c.pos);
      const xAxis = new Vector3(1, 0, 0).applyQuaternion(node!.quaternion);
      expect(xAxis.x).toBeCloseTo(0, 10);
      expect(xAxis.y).toBeCloseTo(0, 10);
      expect(xAxis.z).toBeCloseTo(-1, 10);
    });
  });
});
