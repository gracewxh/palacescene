import { describe, expect, it, vi } from 'vitest';
import type { CylinderGeometry, MeshBasicMaterial, RingGeometry } from 'three';
import {
  BoxGeometry,
  DoubleSide,
  FrontSide,
  Group,
  Mesh,
  MeshStandardMaterial,
  type BufferGeometry,
  type Material,
  type Object3D,
  type Side,
} from 'three';
import type { LineMaterial } from 'three-stdlib';
import { Line2, LineGeometry } from 'three-stdlib';
import { DEFAULT_BDATA, getFloorGrid, getPillarData, type BData } from '../../core/spec';
import { up } from '../geom';
import {
  ASSET_PILLAR_D,
  BASE_DRUM_COLOR,
  BODY_FALLBACK_COLOR,
  buildHangingPillars,
  buildPillarAxes,
  buildPillarBases,
  buildPillarBodies,
  buildPillarGrid,
  buildProceduralBases,
  buildProceduralBodies,
  COLUMN_STONE_COLOR,
  disposeBuiltObject,
  hangingHeadDrop,
  HP_SRC,
  isSharedResource,
  MARK_COLOR,
  PILLAR_AXIS_COLOR,
  pillarPartsFromData,
  RESERVE_COLOR,
  type BaseItem,
  type BodyItem,
  type HangingItem,
} from './index';

function sceneWithMesh(
  geometry: BufferGeometry,
  material: Material,
  pos: [number, number, number] = [0, 0, 0],
  side: Side = DoubleSide,
): Group {
  const mat = material as Material & { side: Side };
  mat.side = side;
  const scene = new Group();
  const mesh = new Mesh(geometry, mat);
  mesh.position.set(...pos);
  scene.add(mesh);
  return scene;
}

function assetScene(): Group {
  return sceneWithMesh(
    new BoxGeometry(0.6179, 5.0, 0.6179),
    new MeshStandardMaterial(),
    [-13, 2.5, 0],
  );
}

function meshesOf(root: Object3D): Mesh[] {
  const out: Mesh[] = [];
  root.traverse((o) => {
    if ((o as Mesh).isMesh === true) out.push(o as Mesh);
  });
  return out;
}

describe('pillarPartsFromData（柱件拆分）', () => {
  it('柱顶石按父柱底叠加局部偏移；柱身排除 dim.z=0；垂花柱带 headDrop；预留柱保留尺寸', () => {
    const b = { ...DEFAULT_BDATA, pillar_diameter: 0.3 };
    const items = [
      {
        type: 'pillar',
        location: [1, 2, 0.5] as [number, number, number],
        rotation: [0, 0, 0] as [number, number, number],
        dimensions: [0.3, 0.3, 4] as [number, number, number],
        pillarID: '1/2',
      },
      {
        type: 'pillar',
        location: [3, 4, 0.5] as [number, number, number],
        rotation: [0, 0, 0] as [number, number, number],
        dimensions: [0.3, 0.3, 0] as [number, number, number],
        pillarID: '3/4',
      },
      {
        type: 'zhuding',
        location: [-0.05, -0.05, -0.13] as [number, number, number],
        rotation: [0, 0, 0] as [number, number, number],
        dimensions: [0.6, 0.6, 0.3] as [number, number, number],
        parentPillarID: '1/2',
      },
      {
        type: 'chuihua',
        location: [5, 6, 4.2] as [number, number, number],
        rotation: [0, 0, 0] as [number, number, number],
        dimensions: [0.22, 0.22, 0] as [number, number, number],
      },
      {
        type: 'pillar_reserve',
        location: [7, 8, 0] as [number, number, number],
        rotation: [0, 0, 0] as [number, number, number],
        dimensions: [0.4, 0.5, 3.2] as [number, number, number],
      },
    ];
    const parts = pillarPartsFromData(b, items);

    expect(parts.bodies).toHaveLength(1);
    expect(parts.bodies[0]).toEqual({ id: '1/2', x: 1, y: 2, z: 0.5, dim: [0.3, 0.3, 4] });

    expect(parts.bases).toHaveLength(1);
    expect(parts.bases[0]).toEqual({
      x: 0.95,
      y: 1.95,
      pillarZ: 0.5,
      stoneZ: 0.37,
      dim: [0.6, 0.6, 0.3],
      pd: 0.3,
    });

    expect(parts.hangers).toHaveLength(1);
    expect(parts.hangers[0]).toMatchObject({ key: 'hp0', x: 5, y: 6, top: 4.2, pd: 0.22 });
    expect(parts.hangers[0].headDrop).toBeCloseTo(hangingHeadDrop(b, 0.22), 10);

    expect(parts.reserves).toEqual([{ location: [7, 8, 0], dimensions: [0.4, 0.5, 3.2] }]);
  });

  it('无父柱的柱顶石以 (0,0,0) 为基准', () => {
    const parts = pillarPartsFromData({ ...DEFAULT_BDATA, pillar_diameter: 0.3 }, [
      {
        type: 'zhuding',
        location: [0.1, 0.2, -0.13] as [number, number, number],
        dimensions: [0.6, 0.6, 0.3] as [number, number, number],
      },
    ]);
    expect(parts.bases[0]).toMatchObject({ x: 0.1, y: 0.2, pillarZ: 0, stoneZ: -0.13 });
  });
});

describe('hangingHeadDrop（垂花柱下垂量）', () => {
  it('headZ = −scale + 6DK + (use_smallfang ? 6DK : 0) + 6DK', () => {
    const b = DEFAULT_BDATA;
    const pd = 0.3;
    const scale = pd / HP_SRC.x;
    const expected = b.use_smallfang ? -scale + 18 * b.DK : -scale + 12 * b.DK;
    expect(hangingHeadDrop(b, pd)).toBeCloseTo(expected, 12);
    const noSmall = { ...b, use_smallfang: false };
    expect(hangingHeadDrop(noSmall, pd)).toBeCloseTo(expected - 6 * b.DK, 12);
  });
});

describe('buildPillarBases / buildProceduralBases（柱础 + 柱顶石）', () => {
  const items: BaseItem[] = [
    { x: 1.2, y: -2.3, pillarZ: 0.5, stoneZ: 0.37, dim: [0.6, 0.6, 0.3], pd: 0.3 },
    { x: -1.2, y: 2.3, pillarZ: 0.5, stoneZ: 0.37, dim: [0.6, 0.6, 0.3], pd: 0.24 },
  ];

  it('资产版：柱顶石用共享单位盒 + 共享材质；柱础底面贴柱脚并等比缩放 pd / ASSET_PILLAR_D', () => {
    const scene = assetScene();
    const root = buildPillarBases({ items, scene });
    expect(root.name).toBe('pillar.bases');
    expect(root.children).toHaveLength(2);

    items.forEach((it, i) => {
      const wrap = root.children[i] as Group;
      const stone = wrap.children[0] as Mesh;
      expect(stone.geometry).toBeInstanceOf(BoxGeometry);
      expect(isSharedResource(stone.geometry)).toBe(true);
      expect((stone.geometry as BoxGeometry).parameters.width).toBe(1);
      expect(isSharedResource(stone.material as Material)).toBe(true);
      expect((stone.material as MeshStandardMaterial).color.getHexString()).toBe(
        COLUMN_STONE_COLOR.replace('#', ''),
      );
      expect((stone.material as MeshStandardMaterial).roughness).toBe(0.95);
      expect(stone.receiveShadow).toBe(true);
      expect(stone.castShadow).toBe(false);
      expect(stone.position.toArray()).toEqual(up(it.x, it.y, it.stoneZ));
      expect(stone.scale.toArray()).toEqual([it.dim[0], it.dim[2], it.dim[1]]);

      const baseWrap = wrap.children[1] as Group;
      expect(baseWrap.position.toArray()).toEqual(up(it.x, it.y, it.pillarZ));
      const k = it.pd / ASSET_PILLAR_D;
      expect(baseWrap.scale.toArray()).toEqual([k, k, k]);
      const clone = baseWrap.children[0];
      // 资产模板把源世界偏移归到「底面中心 = 原点」
      expect(clone.position.x).toBeCloseTo(13, 6);
      expect(clone.position.y).toBeCloseTo(0, 6);
      expect(clone.position.z).toBeCloseTo(0, 6);
      const meshes = meshesOf(clone);
      expect(meshes).toHaveLength(1);
      expect(meshes[0].castShadow).toBe(true);
      expect(meshes[0].receiveShadow).toBe(true);
      expect((meshes[0].material as MeshStandardMaterial).side).toBe(FrontSide);
      expect(isSharedResource(meshes[0].geometry)).toBe(true);
      expect(isSharedResource(meshes[0].material as Material)).toBe(true);
    });
  });

  it('同一 scene 的模板被缓存：两次构建共享同一份资产几何 / 材质引用', () => {
    const scene = assetScene();
    const a = buildPillarBases({ items, scene });
    const b = buildPillarBases({ items, scene });
    const meshA = meshesOf(a)[1] ?? meshesOf(a)[0];
    const meshB = meshesOf(b)[1] ?? meshesOf(b)[0];
    expect(meshA.geometry).toBe(meshB.geometry);
    expect(meshA.material).toBe(meshB.material);
  });

  it('程序化兜底：柱顶石 + 圆柱鼓镜（颜色 / 尺寸 / 阴影 / 位置）', () => {
    const root = buildProceduralBases(items);
    expect(root.name).toBe('pillar.bases.procedural');
    expect(root.children).toHaveLength(2);
    items.forEach((it, i) => {
      const wrap = root.children[i] as Group;
      expect(wrap.children).toHaveLength(2);
      const stone = wrap.children[0] as Mesh;
      expect(stone.receiveShadow).toBe(true);
      expect(isSharedResource(stone.geometry as BufferGeometry)).toBe(true);

      const drum = wrap.children[1] as Mesh;
      const geom = drum.geometry as CylinderGeometry;
      const drumR = it.pd * 0.6;
      const drumH = it.pd * 0.25;
      expect(geom.parameters.radiusTop).toBeCloseTo(drumR, 10);
      expect(geom.parameters.radiusBottom).toBeCloseTo(drumR, 10);
      expect(geom.parameters.height).toBeCloseTo(drumH, 10);
      expect(geom.parameters.radialSegments).toBe(24);
      expect(drum.position.toArray()).toEqual(up(it.x, it.y, it.pillarZ + drumH / 2));
      expect(drum.castShadow).toBe(true);
      expect(drum.receiveShadow).toBe(true);
      const mat = drum.material as MeshStandardMaterial;
      expect(mat.color.getHexString()).toBe(BASE_DRUM_COLOR.replace('#', ''));
      expect(mat.roughness).toBe(0.9);
    });
  });
});

describe('buildPillarBodies / buildProceduralBodies（柱身）', () => {
  const items: BodyItem[] = [
    { id: '0/0', x: 1, y: 2, z: 0.5, dim: [0.3, 0.3, 4] },
    { id: '1/0', x: 3, y: 2, z: 0.5, dim: [0.24, 0.24, 5] },
  ];

  it('资产版：每根柱一个 pillar.<id> 分组，外层按实测资产尺寸非等比拉伸', () => {
    const scene = assetScene();
    const root = buildPillarBodies({ items, scene });
    expect(root.name).toBe('pillar.bodies');
    expect(root.children).toHaveLength(2);
    const size = { x: 0.6179, y: 5.0, z: 0.6179 };
    items.forEach((it, i) => {
      const g = root.children[i] as Group;
      expect(g.name).toBe(`pillar.${it.id}`);
      expect(g.position.toArray()).toEqual(up(it.x, it.y, it.z));
      const scale = g.scale.toArray();
      expect(scale[0]).toBeCloseTo(it.dim[0] / size.x, 5);
      expect(scale[1]).toBeCloseTo(it.dim[2] / size.y, 5);
      expect(scale[2]).toBeCloseTo(it.dim[1] / size.z, 5);
      expect(g.userData.acaPick).toBeUndefined();
      const mesh = meshesOf(g)[0];
      expect(mesh.castShadow).toBe(true);
      expect(mesh.receiveShadow).toBe(true);
      expect(isSharedResource(mesh.geometry)).toBe(true);
      expect(isSharedResource(mesh.material as Material)).toBe(true);
    });
  });

  it('传 onPick 时柱身分组带 acaPick 标记（不参与自动合批）', () => {
    const root = buildPillarBodies({ items, scene: assetScene(), onPick: () => undefined });
    expect(root.children.every((g) => (g as Group).userData.acaPick === true)).toBe(true);
  });

  it('程序化兜底：16 边圆柱，位置抬到柱底 + 柱高/2，仅 castShadow', () => {
    const root = buildProceduralBodies(items);
    expect(root.name).toBe('pillar.bodies.procedural');
    items.forEach((it, i) => {
      const mesh = root.children[i] as Mesh;
      const geom = mesh.geometry as CylinderGeometry;
      expect(geom.parameters.radiusTop).toBeCloseTo(it.dim[0] / 2, 10);
      expect(geom.parameters.height).toBeCloseTo(it.dim[2], 10);
      expect(geom.parameters.radialSegments).toBe(16);
      expect(mesh.position.toArray()).toEqual(up(it.x, it.y, it.z + it.dim[2] / 2));
      expect(mesh.castShadow).toBe(true);
      expect(mesh.receiveShadow).toBe(false);
      const mat = mesh.material as MeshStandardMaterial;
      expect(mat.color.getHexString()).toBe(BODY_FALLBACK_COLOR.replace('#', ''));
    });
  });
});

describe('buildHangingPillars（垂花柱）', () => {
  function hangingScene(): Group {
    const geo = new BoxGeometry(0.5996, 1.6509, 0.5996);
    geo.translate(0, -0.82545, 0); // y ∈ [−1.6509, 0]，顶部为原点
    return sceneWithMesh(geo, new MeshStandardMaterial());
  }

  function itemsWith(pd: number, count = 2): HangingItem[] {
    const b = DEFAULT_BDATA;
    return Array.from({ length: count }, (_, i) => ({
      key: `hp${i}`,
      x: i,
      y: i * 2,
      top: 4.2,
      pd: pd + i * 0.01,
      headDrop: hangingHeadDrop(b, pd + i * 0.01),
    }));
  }

  it('headDrop > 0 时把 y < −1.0 的顶点按 rootDropLocal 下移，顶部顶点不动', () => {
    const scene = hangingScene();
    const items = itemsWith(0.3);
    const root = buildHangingPillars({ items, scene });
    expect(root.name).toBe('pillar.hanging');
    expect(root.children).toHaveLength(2);

    const first = items[0];
    const k0 = first.pd / HP_SRC.x;
    const rootDropLocal = Math.max(0, first.headDrop) / k0;
    expect(rootDropLocal).toBeGreaterThan(0);

    root.children.forEach((clone, i) => {
      const it = items[i];
      const k = it.pd / HP_SRC.x;
      expect(clone.position.toArray()).toEqual(up(it.x, it.y, it.top));
      expect(clone.scale.toArray()).toEqual([k, k, k]);
      const mesh = meshesOf(clone)[0];
      const pos = mesh.geometry.getAttribute('position');
      let minY = Infinity;
      let maxY = -Infinity;
      for (let j = 0; j < pos.count; j += 1) {
        minY = Math.min(minY, pos.getY(j));
        maxY = Math.max(maxY, pos.getY(j));
      }
      expect(maxY).toBeCloseTo(0, 6);
      expect(minY).toBeCloseTo(-1.6509 - rootDropLocal, 5);
    });
  });

  it('headDrop ≤ 0 时不下移顶点（复用资产原几何）', () => {
    const scene = hangingScene();
    const items = itemsWith(1.5);
    expect(items[0].headDrop).toBeLessThanOrEqual(0);
    const root = buildHangingPillars({ items, scene });
    const mesh = meshesOf(root.children[0])[0];
    const pos = mesh.geometry.getAttribute('position');
    let minY = Infinity;
    for (let j = 0; j < pos.count; j += 1) minY = Math.min(minY, pos.getY(j));
    expect(minY).toBeCloseTo(-1.6509, 6);
    // 未改写的模板与资产 scene 共用几何
    expect(mesh.geometry).toBe(meshesOf(scene)[0].geometry);
  });

  it('模板按 rootDropLocal 缓存：同一 headDrop 共享改写后的几何，不同 headDrop 各自独立', () => {
    const scene = hangingScene();
    const a = buildHangingPillars({ items: itemsWith(0.3, 2), scene });
    const b = buildHangingPillars({ items: itemsWith(0.3, 2), scene });
    expect(meshesOf(a.children[0])[0].geometry).toBe(meshesOf(b.children[0])[0].geometry);

    const c = buildHangingPillars({ items: itemsWith(0.25, 2), scene });
    expect(meshesOf(c.children[0])[0].geometry).not.toBe(meshesOf(a.children[0])[0].geometry);
    expect(meshesOf(c.children[0])[0].geometry).not.toBe(meshesOf(scene)[0].geometry);
  });

  it('空列表返回空组', () => {
    const root = buildHangingPillars({ items: [], scene: hangingScene() });
    expect(root.children).toHaveLength(0);
  });
});

describe('buildPillarGrid（柱网总装）', () => {
  const b = DEFAULT_BDATA;
  const grid = getFloorGrid(b);
  const parts = pillarPartsFromData(b, getPillarData(b, grid.netX, grid.netY));

  it('无资产时走程序化兜底，结构顺序：柱础 → 柱身 → 高亮环 → 预留柱', () => {
    const root = buildPillarGrid({ b });
    expect(root.name).toBe('pillars');
    const names = root.children.map((c) => c.name);
    expect(names[0]).toBe('pillar.bases.procedural');
    expect(names[1]).toBe('pillar.bodies.procedural');
    expect(names).not.toContain('pillar.hanging');
    expect(root.children.some((c) => c.name.startsWith('mark.'))).toBe(false);
  });

  it('提供三份资产时使用资产版本（含垂花柱）', () => {
    // `0/0` = 真柱；`1/0#lift` = 垂花柱（其余柱位成为预留柱）
    const withHanger: BData = { ...b, pillar_net: '0/0,1/0#lift' };
    const asset = assetScene();
    const root = buildPillarGrid({
      b: withHanger,
      assets: { base: asset, body: asset, hanging: asset },
    });
    const names = root.children.map((c) => c.name);
    expect(names[0]).toBe('pillar.bases');
    expect(names[1]).toBe('pillar.bodies');
    expect(names).toContain('pillar.hanging');
    expect(meshesOf(root).length).toBeGreaterThan(0);
  });

  it('点选高亮环：每根被选柱一个 mark.<id>，两圈黄环（外/内径 / 段数 / 材质 / 旋转）', () => {
    const target = parts.bodies[0];
    expect(target).toBeDefined();
    const root = buildPillarGrid({ b, picked: [target.id] });
    const mark = root.children.find((c) => c.name === `mark.${target.id}`) as Group;
    expect(mark).toBeDefined();
    expect(mark.children).toHaveLength(2);
    mark.children.forEach((ringObj) => {
      const ring = ringObj as Mesh;
      const geom = ring.geometry as RingGeometry;
      expect(geom.parameters.innerRadius).toBeCloseTo(target.dim[0] * 0.62, 6);
      expect(geom.parameters.outerRadius).toBeCloseTo(target.dim[0] * 1.05, 6);
      expect(geom.parameters.thetaSegments).toBe(28);
      expect(ring.rotation.x).toBeCloseTo(-Math.PI / 2, 10);
      const mat = ring.material as MeshBasicMaterial;
      expect(mat.color.getHexString()).toBe(MARK_COLOR.replace('#', ''));
      expect(mat.side).toBe(DoubleSide);
      expect(mat.transparent).toBe(true);
      expect(mat.opacity).toBe(0.95);
      expect(mat.depthWrite).toBe(false);
      // raycast 被禁用（高亮环不参与拾取）
      expect(ring.raycast({} as never, [])).toBeUndefined();
    });
    expect(mark.children[0].position.y).toBeCloseTo(up(target.x, target.y, target.z + 0.02)[1], 10);
  });

  it('预留柱：半透明蓝灰方盒（尺寸 / 位置 / 材质）', () => {
    const custom: BData = { ...b, pillar_net: '0/0' };
    const g = getFloorGrid(custom);
    const customParts = pillarPartsFromData(custom, getPillarData(custom, g.netX, g.netY));
    expect(customParts.reserves.length).toBeGreaterThan(0);
    const root = buildPillarGrid({ b: custom });
    const reserveMeshes = root.children.filter((c) => {
      const mat = (c as Mesh).material as MeshStandardMaterial | undefined;
      return (
        (c as Mesh).isMesh === true &&
        mat !== undefined &&
        mat.color.getHexString() === RESERVE_COLOR.replace('#', '') &&
        mat.transparent === true
      );
    }) as Mesh[];
    expect(reserveMeshes).toHaveLength(customParts.reserves.length);
    reserveMeshes.forEach((mesh, i) => {
      const it = customParts.reserves[i];
      const geom = mesh.geometry as BoxGeometry;
      expect(geom.parameters.width).toBeCloseTo(it.dimensions[0], 6);
      expect(geom.parameters.height).toBeCloseTo(it.dimensions[2], 6);
      expect(geom.parameters.depth).toBeCloseTo(it.dimensions[1], 6);
      expect(mesh.position.toArray()).toEqual(up(it.location[0], it.location[1], it.location[2]));
      const mat = mesh.material as MeshStandardMaterial;
      expect(mat.opacity).toBe(0.5);
      expect(mat.roughness).toBe(0.9);
    });
  });

  it('显式 netX / netY 与缺省 getFloorGrid 等价', () => {
    const implicit = buildPillarGrid({ b });
    const explicit = buildPillarGrid({ b, netX: grid.netX, netY: grid.netY });
    expect(meshesOf(explicit).length).toBe(meshesOf(implicit).length);
    expect(explicit.children.map((c) => c.name)).toEqual(implicit.children.map((c) => c.name));
  });

  it('disposeBuiltObject 跳过标记共享的资产几何 / 材质，释放自建高亮环与轴线', () => {
    const scene = assetScene();
    const assetMesh = meshesOf(scene)[0];
    const assetGeomDispose = vi.spyOn(assetMesh.geometry, 'dispose');
    const assetMatDispose = vi.spyOn(assetMesh.material as Material, 'dispose');
    const target = parts.bodies[0];
    const gridRoot = buildPillarGrid({
      b,
      assets: { base: scene, body: scene, hanging: scene },
      picked: [target.id],
    });
    const mark = gridRoot.children.find((c) => c.name === `mark.${target.id}`) as Group;
    const ringGeomDispose = vi.spyOn((mark.children[0] as Mesh).geometry, 'dispose');
    const ringMatDispose = vi.spyOn((mark.children[0] as Mesh).material as Material, 'dispose');
    disposeBuiltObject(gridRoot);
    expect(assetGeomDispose).not.toHaveBeenCalled();
    expect(assetMatDispose).not.toHaveBeenCalled();
    expect(ringGeomDispose).toHaveBeenCalledTimes(1);
    expect(ringMatDispose).toHaveBeenCalledTimes(1);

    const axes = buildPillarAxes({ b, resolution: [800, 600] });
    const line = axes.children[0] as Line2;
    const lineGeomDispose = vi.spyOn(line.geometry, 'dispose');
    const lineMatDispose = vi.spyOn(line.material as Material, 'dispose');
    disposeBuiltObject(axes);
    expect(lineGeomDispose).toHaveBeenCalledTimes(1);
    expect(lineMatDispose).toHaveBeenCalledTimes(1);
  });
});

describe('buildPillarAxes（柱网轴线）', () => {
  it('每条横向 / 纵向轴线一根 Line2：颜色 / 线宽 / resolution / 端点坐标', () => {
    const b = DEFAULT_BDATA;
    const { netX: xs, netY: ys } = getFloorGrid(b);
    const root = buildPillarAxes({ b, resolution: [1280, 720] });
    expect(root.name).toBe('pillar.axes');
    expect(root.children).toHaveLength(xs.length + ys.length);
    expect(root.children.every((c) => c instanceof Line2)).toBe(true);

    root.children.forEach((lineObj) => {
      const line = lineObj as Line2;
      const mat = line.material as LineMaterial;
      expect(mat.color.getHexString()).toBe(PILLAR_AXIS_COLOR.replace('#', ''));
      expect(mat.linewidth).toBe(1);
      expect(mat.resolution.toArray()).toEqual([1280, 720]);
      expect(line.geometry).toBeInstanceOf(LineGeometry);
    });

    // 横向轴线：从 (xs[0], 0.01, y) 到 (xs[last], 0.01, y)
    const horiz = root.children[0] as Line2;
    const start = horiz.geometry.getAttribute('instanceStart');
    const end = horiz.geometry.getAttribute('instanceEnd');
    expect(start.getX(0)).toBeCloseTo(xs[0], 5);
    expect(start.getY(0)).toBeCloseTo(0.01, 5);
    expect(start.getZ(0)).toBeCloseTo(ys[0], 5);
    expect(end.getX(0)).toBeCloseTo(xs[xs.length - 1], 5);
    expect(end.getY(0)).toBeCloseTo(0.01, 5);
    expect(end.getZ(0)).toBeCloseTo(ys[0], 5);

    // 纵向轴线（紧随横向之后）：从 (x, 0.01, ys[0]) 到 (x, 0.01, ys[last])
    const vert = root.children[ys.length] as Line2;
    const vStart = vert.geometry.getAttribute('instanceStart');
    const vEnd = vert.geometry.getAttribute('instanceEnd');
    expect(vStart.getX(0)).toBeCloseTo(xs[0], 5);
    expect(vStart.getY(0)).toBeCloseTo(0.01, 5);
    expect(vStart.getZ(0)).toBeCloseTo(ys[0], 5);
    expect(vEnd.getX(0)).toBeCloseTo(xs[0], 5);
    expect(vEnd.getY(0)).toBeCloseTo(0.01, 5);
    expect(vEnd.getZ(0)).toBeCloseTo(ys[ys.length - 1], 5);
  });

  it('空柱网返回空组（不访问越界索引）', () => {
    const root = buildPillarAxes({ b: DEFAULT_BDATA, netX: [], netY: [], resolution: [10, 10] });
    expect(root.children).toHaveLength(0);
  });
});
