// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  BoxGeometry,
  Group,
  Mesh,
  MeshStandardMaterial,
  RepeatWrapping,
  Texture,
  type CylinderGeometry,
} from 'three';
import { DEFAULT_BDATA, getPingzuoData, type BData, type RailingRun } from '../../core/spec';
import { up } from '../geom';
import { instanceQuaternion } from '../instance';
import { isSharedResource } from './dispose';
import {
  buildPingzuo,
  buildRailingRun,
  railingItems,
  GUAYANBAN_ASPECT,
  PINGZUO_COLOR,
  RAILING_RED,
  RAILING_VASE_COLOR,
  RAILING_WOOD,
  VASE_RADIUS,
} from './pingzuo';

/** 仿 guayanban 资产：宽高比 > 3 的横幅贴图（触发长轴平铺克隆） */
function fakeGuayanbanScene(): {
  scene: Group;
  map: Texture;
  material: MeshStandardMaterial;
} {
  const map = new Texture();
  (map as unknown as { image: { width: number; height: number } }).image = {
    width: 1024,
    height: 63,
  };
  const material = new MeshStandardMaterial({ map });
  const mesh = new Mesh(new BoxGeometry(1, 1, 1), material);
  mesh.name = 'guayanbanMesh';
  const scene = new Group();
  scene.add(mesh);
  return { scene, map, material };
}

describe('平坐盒体（buildPingzuo）', () => {
  const b: BData = DEFAULT_BDATA;

  it('默认样本（无栏杆）：楼板方盒尺寸 / 位置 / 颜色；缺挂檐板资产时仅缺挂檐板', () => {
    const data = getPingzuoData(b);
    expect(data.railings.length).toBe(0);
    const floorBox = data.boxes.find((x) => x.kind === 'floor')!;

    const noAsset = buildPingzuo({ b });
    expect(noAsset.name).toBe('pingzuo');
    expect(noAsset.children.length).toBe(1);
    const floor = noAsset.children[0] as Mesh;
    expect(floor.name).toBe('pingzuo.floor');
    expect(floor.position.toArray()).toEqual(up(floorBox.loc[0], floorBox.loc[1], floorBox.loc[2]));
    const geo = floor.geometry as BoxGeometry;
    expect(geo.parameters.width).toBeCloseTo(floorBox.dim[0], 6);
    expect(geo.parameters.height).toBeCloseTo(floorBox.dim[2], 6);
    expect(geo.parameters.depth).toBeCloseTo(floorBox.dim[1], 6);
    const mat = floor.material as MeshStandardMaterial;
    expect(`#${mat.color.getHexString()}`).toBe(PINGZUO_COLOR.floor);
    expect(mat.roughness).toBe(0.92);
    expect(floor.castShadow).toBe(true);
    expect(floor.receiveShadow).toBe(true);
  });

  it('有 guayanban 资产：前后檐 / 两山挂檐板轴序交换、repeatX 平铺克隆、同参数复用', () => {
    const data = getPingzuoData(b);
    expect(data.boxes.length).toBe(5);
    const { scene, map } = fakeGuayanbanScene();
    const root = buildPingzuo({ b, guayanban: scene });
    expect(root.children.length).toBe(5);
    expect(root.children.map((c) => c.name)).toEqual([
      'pingzuo.floor',
      'eave_fb',
      'eave_fb',
      'eave_lr',
      'eave_lr',
    ]);

    const eaveBoxes = data.boxes.filter((x) => x.kind === 'eave_fb' || x.kind === 'eave_lr');
    const nodes = root.children.slice(1);
    nodes.forEach((node, i) => {
      const box = eaveBoxes[i];
      const fb = box.kind === 'eave_fb';
      expect(node.position.toArray()).toEqual(up(box.loc[0], box.loc[1], box.loc[2]));
      const dim = fb ? [box.dim[0], box.dim[2], box.dim[1]] : [box.dim[1], box.dim[2], box.dim[0]];
      expect(node.scale.x).toBeCloseTo(dim[0], 6);
      expect(node.scale.y).toBeCloseTo(dim[1], 6);
      expect(node.scale.z).toBeCloseTo(dim[2], 6);
      const q = fb ? instanceQuaternion([0, 0, 0]) : instanceQuaternion([0, 0, Math.PI / 2]);
      expect(node.quaternion.angleTo(q)).toBeCloseTo(0, 6);

      // 长横幅贴图按 repeatX = 板长 / (图宽高比 × 板高) 克隆平铺
      const mesh = node.children[0] as Mesh;
      const mat = mesh.material as MeshStandardMaterial;
      expect(mat).not.toBe((scene.children[0] as Mesh).material);
      expect(mat.map).not.toBe(map);
      expect(mat.map!.wrapS).toBe(RepeatWrapping);
      const repeatX = (fb ? box.dim[0] : box.dim[1]) / (GUAYANBAN_ASPECT * box.dim[2]);
      expect(mat.map!.repeat.x).toBeCloseTo(repeatX, 6);
      expect(mat.map!.repeat.y).toBe(1);
      expect(isSharedResource(mat)).toBe(true);
    });

    // 两片前后檐板参数相同 → 复用同一个克隆材质 / 贴图
    const matFb0 = ((root.children[1] as Group).children[0] as Mesh)
      .material as MeshStandardMaterial;
    const matFb1 = ((root.children[2] as Group).children[0] as Mesh)
      .material as MeshStandardMaterial;
    expect(matFb1).toBe(matFb0);
    const matLr0 = ((root.children[3] as Group).children[0] as Mesh)
      .material as MeshStandardMaterial;
    expect(matLr0).not.toBe(matFb0);
    // 原始资产材质 / 贴图不被污染
    expect((scene.children[0] as Mesh).material as MeshStandardMaterial).not.toBe(matFb0);
    expect(map.repeat.x).toBe(1);
  });
});

describe('栏杆（railingItems / buildRailingRun / buildPingzuo）', () => {
  it('railingItems：单件 / 阵列展开、默认尺寸、颜色分派（木色牙子绦环 / 净瓶 / 红漆其余）', () => {
    const run: RailingRun = {
      id: 'test',
      location: [1, 2, 0.16],
      rotation: [0, 0, Math.PI / 2],
      length: 2,
      sectionCount: 2,
      useGap: false,
      parts: [
        { type: 'wangzhu', dim: [0.1, 0.1, 1.2], loc: [-0.5, 0, 0] },
        { type: 'yazi', dim: [0.3, 0.1, 0.3], loc: [0, 0, 0.2] },
        { type: 'taohuan', dim: [0.3, 0.1, 0.4], locFirst: [0.1, 0, 0.4], count: 2, offsetX: 0.5 },
        { type: 'jingping', locFirst: [0.2, 0, 0.5], vaseH: 0.7, count: 2, offsetX: 0.5 },
        { type: 'handrail', dim: [1.8, 0.1, 0.1], loc: [0, 0, 1] },
      ],
    };
    const items = railingItems(run);
    // 1 wangzhu + 1 yazi + 2 taohuan + 2 jingping + 1 handrail = 7
    expect(items.length).toBe(7);
    const wangzhu = items.find((it) => it.key === 'wangzhu.0')!;
    expect(wangzhu.color).toBe(RAILING_RED);
    expect(items.find((it) => it.key === 'yazi.1')!.color).toBe(RAILING_WOOD);
    // 阵列展开的键按 type.n（n 为阵列序号），不是全局序号
    expect(items.find((it) => it.key === 'taohuan.0')!.color).toBe(RAILING_WOOD);
    expect(items.find((it) => it.key === 'taohuan.1')!.color).toBe(RAILING_WOOD);
    const th2 = items.find((it) => it.key === 'taohuan.1')!;
    expect(th2.loc).toEqual([0.6, 0, 0.4]);
    const vaseFirst = items.find((it) => it.key === 'jingping.0')!;
    expect(vaseFirst.color).toBe(RAILING_VASE_COLOR);
    expect(vaseFirst.loc).toEqual([0.2, 0, 0.5]);
    // 净瓶无 dim：默认 [0.05, 0.05, vaseH ?? 0.3]
    expect(vaseFirst.dim).toEqual([0.05, 0.05, 0.7]);
    expect(items.filter((it) => it.key.startsWith('jingping.')).length).toBe(2);
  });

  it('buildRailingRun：净瓶圆柱（只 castShadow、roughness 0.85），其余方盒（cast+receive、0.9）', () => {
    const run: RailingRun = {
      id: 'run1',
      location: [1, 2, 0.16],
      rotation: [0, 0, Math.PI / 2],
      length: 2,
      sectionCount: 1,
      useGap: false,
      parts: [
        { type: 'wangzhu', dim: [0.1, 0.1, 1.2], loc: [-0.5, 0, 0] },
        { type: 'jingping', locFirst: [0.2, 0, 0.5], vaseH: 0.7, count: 2, offsetX: 0.5 },
      ],
    };
    const group = buildRailingRun(run);
    expect(group.name).toBe('rail.run1');
    expect(group.position.toArray()).toEqual(up(1, 2, 0.16));
    expect(group.rotation.y).toBeCloseTo(-Math.PI / 2, 6);
    expect(group.children.length).toBe(3);

    const wang = group.children[0] as Mesh;
    expect(wang.name).toBe('rail.run1.wangzhu.0');
    expect(wang.position.toArray()).toEqual(up(-0.5, 0, 0));
    const wg = wang.geometry as BoxGeometry;
    expect(wg.parameters.width).toBeCloseTo(0.1, 6);
    expect(wg.parameters.height).toBeCloseTo(1.2, 6);
    expect(wg.parameters.depth).toBeCloseTo(0.1, 6);
    const wm = wang.material as MeshStandardMaterial;
    expect(`#${wm.color.getHexString()}`).toBe(RAILING_RED);
    expect(wm.roughness).toBe(0.9);
    expect(wang.castShadow).toBe(true);
    expect(wang.receiveShadow).toBe(true);

    const vase = group.children[1] as Mesh;
    expect(vase.name).toBe('rail.run1.jingping.0');
    expect(vase.position.toArray()).toEqual(up(0.2, 0, 0.5));
    const vg = vase.geometry as CylinderGeometry;
    expect(vg.parameters.radiusTop).toBeCloseTo(VASE_RADIUS, 6);
    expect(vg.parameters.radiusBottom).toBeCloseTo(VASE_RADIUS * 1.35, 6);
    expect(vg.parameters.height).toBeCloseTo(0.7, 6);
    expect(vg.parameters.radialSegments).toBe(10);
    const vm = vase.material as MeshStandardMaterial;
    expect(`#${vm.color.getHexString()}`).toBe(RAILING_VASE_COLOR);
    expect(vm.roughness).toBe(0.85);
    expect(vase.castShadow).toBe(true);
    expect(vase.receiveShadow).toBe(false);
    expect(vase.position.toArray()).toEqual(up(0.2, 0, 0.5));
    // 第二个净瓶按 offsetX 展开
    const vase2 = group.children[2] as Mesh;
    expect(vase2.name).toBe('rail.run1.jingping.1');
    expect(vase2.position.toArray()).toEqual(up(0.7, 0, 0.5));
  });

  it('带栏杆平坐（use_balcony_railing）：地栿 + 每副栏杆 group，数量与数据一致', () => {
    const b: BData = { ...DEFAULT_BDATA, use_balcony_railing: true };
    const data = getPingzuoData(b);
    expect(data.railings.length).toBeGreaterThan(0);
    const { scene } = fakeGuayanbanScene();
    const root = buildPingzuo({ b, guayanban: scene });
    // 5 个挂檐板/楼板 + 4 地栿 + 栏杆
    const boxCount = data.boxes.length;
    expect(boxCount).toBe(9);
    expect(root.children.length).toBe(boxCount + data.railings.length);
    data.railings.forEach((run, i) => {
      const g = root.children[boxCount + i];
      expect(g.name).toBe(`rail.${run.id}`);
      expect(g.position.toArray()).toEqual(up(run.location[0], run.location[1], run.location[2]));
      expect(g.rotation.y).toBeCloseTo(-run.rotation[2], 6);
      const expectedItems = railingItems(run);
      expect(g.children.length).toBe(expectedItems.length);
      // 每组都应有净瓶圆柱（run 生成器恒出 jingping 且带 vaseH）
      const cylinders = g.children.filter(
        (c) => ((c as Mesh).geometry as CylinderGeometry).type === 'CylinderGeometry',
      );
      const vaseCount = run.parts
        .filter((p) => p.type === 'jingping')
        .reduce((n, p) => n + (p.count ?? 0), 0);
      expect(cylinders.length).toBe(vaseCount);
      for (const c of cylinders) {
        const mesh = c as Mesh;
        expect(mesh.castShadow).toBe(true);
        expect(mesh.receiveShadow).toBe(false);
        expect((mesh.geometry as CylinderGeometry).parameters.radiusTop).toBeCloseTo(
          VASE_RADIUS,
          6,
        );
        expect(isSharedResource(mesh.geometry)).toBe(false);
      }
    });
  });
});
