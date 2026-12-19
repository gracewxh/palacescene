import { describe, expect, it, vi } from 'vitest';
import {
  BoxGeometry,
  Color,
  Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  Vector3,
} from 'three';
import {
  DEFAULT_BDATA,
  getFloorGrid,
  getStepData,
  getTaimingData,
  type TaimingItem,
} from '../../core/spec';
import { up } from '../geom';
import {
  buildSteps,
  buildTaiming,
  disposeBuiltObject,
  isSharedResource,
  markShared,
  prismGeometry,
  STEP_STONE,
  taimingBoxesFromItems,
  TAIMING_COLORS,
} from './index';

describe('buildTaiming（台明）', () => {
  it('按颜色合批成 InstancedMesh，实例总数 = 镜像展开后的盒体数', () => {
    const b = DEFAULT_BDATA;
    const grid = getFloorGrid(b);
    const items = getTaimingData(b, grid.netX, grid.netY);
    const boxes = taimingBoxesFromItems(items);
    expect(boxes.length).toBeGreaterThan(0);

    const root = buildTaiming({ b });
    expect(root.name).toBe('taiming');
    const meshes = root.children as InstancedMesh[];
    expect(meshes.length).toBeGreaterThan(0);
    expect(meshes.every((m) => m.isInstancedMesh === true)).toBe(true);

    // 合批数 = 不同「颜色|透明度」数；实例总数 = 盒体总数
    const colorKeys = new Set(boxes.map((bx) => `${bx.color}|${bx.opacity}`));
    expect(meshes.length).toBe(colorKeys.size);
    expect(meshes.reduce((sum, m) => sum + m.count, 0)).toBe(boxes.length);

    for (const mesh of meshes) {
      expect(mesh.name.startsWith('taiming.batch.')).toBe(true);
      expect(mesh.castShadow).toBe(true);
      expect(mesh.receiveShadow).toBe(true);
      expect(mesh.frustumCulled).toBe(false);
      const mat = mesh.material as MeshStandardMaterial;
      expect(mat).toBeInstanceOf(MeshStandardMaterial);
      expect(mat.roughness).toBe(0.96);
      expect(mat.polygonOffset).toBe(false);
      // 单位盒为模块级共享几何：带共享标记，释放对象树时跳过
      expect(isSharedResource(mesh.geometry)).toBe(true);
    }
  });

  it('显式传 netX / netY 与缺省（getFloorGrid）产出完全一致', () => {
    const b = DEFAULT_BDATA;
    const grid = getFloorGrid(b);
    const implicit = buildTaiming({ b });
    const explicit = buildTaiming({ b, netX: grid.netX, netY: grid.netY });
    const a = implicit.children as InstancedMesh[];
    const c = explicit.children as InstancedMesh[];
    expect(a.length).toBe(c.length);
    a.forEach((mesh, i) => {
      expect(mesh.name).toBe(c[i].name);
      expect(mesh.count).toBe(c[i].count);
      expect(Array.from(mesh.instanceMatrix.array)).toEqual(Array.from(c[i].instanceMatrix.array));
    });
  });

  it('实例矩阵与盒体一一对应：平移 = up(loc)，缩放 = dim（three 轴序）', () => {
    const b = DEFAULT_BDATA;
    const grid = getFloorGrid(b);
    const boxes = taimingBoxesFromItems(getTaimingData(b, grid.netX, grid.netY));
    const root = buildTaiming({ b });
    const m4 = new Matrix4();
    const pos = new Vector3();
    const scale = new Vector3();
    for (const mesh of root.children as InstancedMesh[]) {
      const colorKey = mesh.name.slice('taiming.batch.'.length);
      const expectBoxes = boxes.filter((bx) => `${bx.color}|${bx.opacity}` === colorKey);
      expect(mesh.count).toBe(expectBoxes.length);
      expectBoxes.forEach((bx, i) => {
        mesh.getMatrixAt(i, m4);
        pos.setFromMatrixPosition(m4);
        scale.setFromMatrixScale(m4);
        const [x, y, z] = up(bx.loc[0], bx.loc[1], bx.loc[2]);
        expect(pos.x).toBeCloseTo(x, 6);
        expect(pos.y).toBeCloseTo(y, 6);
        expect(pos.z).toBeCloseTo(z, 6);
        expect(scale.x).toBeCloseTo(bx.dim[0], 6);
        expect(scale.y).toBeCloseTo(bx.dim[1], 6);
        expect(scale.z).toBeCloseTo(bx.dim[2], 6);
      });
    }
  });

  it('order > 0：polygonOffset 逐栋递增 + 根节点竖向微抬 1.2 mm × order', () => {
    const b = DEFAULT_BDATA;
    const r0 = buildTaiming({ b, order: 0 });
    const r2 = buildTaiming({ b, order: 2 });
    expect(r0.position.y).toBe(0);
    expect(r2.position.y).toBeCloseTo(0.0024, 8);

    const mat0 = (r0.children[0] as InstancedMesh).material as MeshStandardMaterial;
    const mat2 = (r2.children[0] as InstancedMesh).material as MeshStandardMaterial;
    expect(mat0.polygonOffset).toBe(false);
    expect(mat2.polygonOffset).toBe(true);
    expect(mat2.polygonOffsetFactor).toBe(-3);
    expect(mat2.polygonOffsetUnits).toBe(-6);
  });
});

describe('taimingBoxesFromItems（盒体展开）', () => {
  it('corner 四象限镜像；around / side_brick 按 mirror_axis 镜像；dim 轴序换为 three', () => {
    const items: TaimingItem[] = [
      { type: 'earth', location: [1, 2, 3], dimensions: [4, 5, 6] },
      { type: 'corner', location: [1, 1, 0], dimensions: [0.5, 0.5, 0.8] },
      {
        type: 'around',
        location: [2, 0, 0.4],
        dimensions: [3, 0.4, 0.2],
        mirror_axis: [true, false, false],
      },
      {
        type: 'side_brick',
        location: [0, 2, 0.3],
        dimensions: [0.2, 3, 0.4],
        mirror_axis: [false, true, false],
      },
    ];
    const boxes = taimingBoxesFromItems(items);
    expect(boxes.length).toBe(1 + 4 + 2 + 2);

    // dim 换轴：Blender (dx,dy,dz) → three (dx,dz,dy)
    expect(boxes[0]).toMatchObject({
      loc: [1, 2, 3],
      dim: [4, 6, 5],
      color: TAIMING_COLORS.earth,
      opacity: 1,
    });

    const corners = boxes.filter((bx) => bx.color === TAIMING_COLORS.corner);
    expect(corners.map((c) => c.loc.slice(0, 2))).toEqual(
      expect.arrayContaining([
        [1, 1],
        [-1, 1],
        [1, -1],
        [-1, -1],
      ]),
    );

    const around = boxes.filter((bx) => bx.color === TAIMING_COLORS.around);
    expect(around.map((a) => a.loc[0])).toEqual([2, -2]);
    expect(around.every((a) => a.loc[1] === 0)).toBe(true);

    const sides = boxes.filter((bx) => bx.color === TAIMING_COLORS.side_brick);
    expect(sides.map((s) => s.loc[1])).toEqual([2, -2]);
    expect(sides.every((s) => s.loc[0] === 0)).toBe(true);
  });
});

describe('buildSteps（踏跺）', () => {
  it('每座踏跺一个 step.<dir> 子组：盒体 / 棱柱数量、位置、朝向、材质、阴影一致', () => {
    const b = DEFAULT_BDATA;
    const grid = getFloorGrid(b);
    const units = getStepData(b, grid.netX, grid.netY);
    expect(units.length).toBeGreaterThan(0);

    const root = buildSteps({ b });
    expect(root.name).toBe('steps');
    expect(root.children.length).toBe(units.length);

    units.forEach((u, i) => {
      const unit = root.children[i] as Group;
      expect(unit.name).toBe(`step.${u.dir}`);
      expect(unit.position.toArray()).toEqual(up(u.center[0], u.center[1], u.center[2]));
      expect(unit.rotation.y).toBe(u.yaw);

      const boxes = unit.children.filter((c) => c.name === 'step.box') as Mesh[];
      const prisms = unit.children.filter((c) => c.name === 'step.prism') as Mesh[];
      expect(boxes.length).toBe(u.boxes.length);
      expect(prisms.length).toBe(u.prisms.length);
      expect(boxes.length + prisms.length).toBe(unit.children.length);

      boxes.forEach((mesh, j) => {
        const bx = u.boxes[j];
        expect(mesh.position.toArray()).toEqual(up(bx.loc[0], bx.loc[1], bx.loc[2]));
        const geo = mesh.geometry as BoxGeometry;
        expect(geo.parameters.width).toBeCloseTo(bx.size[0], 6);
        expect(geo.parameters.height).toBeCloseTo(bx.size[2], 6);
        expect(geo.parameters.depth).toBeCloseTo(bx.size[1], 6);
        expect(mesh.castShadow).toBe(true);
        expect(mesh.receiveShadow).toBe(true);
        const mat = mesh.material as MeshStandardMaterial;
        expect(mat.color.getHexString()).toBe(new Color(STEP_STONE).getHexString());
        expect(mat.roughness).toBe(0.95);
      });

      for (const mesh of prisms) {
        expect(mesh.geometry.attributes.position.count).toBeGreaterThan(0);
        expect(mesh.castShadow).toBe(true);
        expect(mesh.receiveShadow).toBe(true);
        const mat = mesh.material as MeshStandardMaterial;
        expect(mat.color.getHexString()).toBe(new Color(STEP_STONE).getHexString());
      }
    });
  });
});

describe('prismGeometry（垂带 / 象眼石棱柱）', () => {
  it('剖面按 (z, y) 换到 shape 平面、沿 x 挤出并按 cx / width 居中', () => {
    const geo = prismGeometry({
      cx: 1.5,
      width: 2,
      pts: [
        [0, 0],
        [1, 0],
        [0, 1],
      ],
    });
    geo.computeBoundingBox();
    const box = geo.boundingBox;
    expect(box).not.toBeNull();
    // 挤出方向 → three x：cx ± width/2
    expect(box!.min.x).toBeCloseTo(0.5, 5);
    expect(box!.max.x).toBeCloseTo(2.5, 5);
    // shape.x = Blender z、shape.y = Blender y
    expect(box!.min.y).toBeCloseTo(0, 5);
    expect(box!.max.y).toBeCloseTo(1, 5);
    expect(box!.min.z).toBeCloseTo(0, 5);
    expect(box!.max.z).toBeCloseTo(1, 5);
    expect(geo.attributes.normal).toBeDefined();
    geo.dispose();
  });

  it('点序方向不影响几何（逆时针 / 顺时针剖面结果一致）', () => {
    const ccw = prismGeometry({
      cx: 0,
      width: 1,
      pts: [
        [0, 0],
        [1, 0],
        [1, 1],
      ],
    });
    const cw = prismGeometry({
      cx: 0,
      width: 1,
      pts: [
        [0, 0],
        [1, 1],
        [1, 0],
      ],
    });
    ccw.computeBoundingBox();
    cw.computeBoundingBox();
    expect(ccw.boundingBox!.min.toArray()).toEqual(cw.boundingBox!.min.toArray());
    expect(ccw.boundingBox!.max.toArray()).toEqual(cw.boundingBox!.max.toArray());
    ccw.dispose();
    cw.dispose();
  });
});

describe('disposeBuiltObject（对象树释放）', () => {
  it('释放自建几何 / 材质 / 实例缓冲，跳过 __stageShared 共享资源', () => {
    const sharedGeo = markShared(new BoxGeometry(1, 1, 1));
    const sharedMat = markShared(new MeshStandardMaterial());
    const ownGeo = new BoxGeometry(2, 2, 2);
    const ownMat = new MeshStandardMaterial();
    const instGeo = new BoxGeometry(3, 3, 3);
    const instMat = new MeshStandardMaterial();
    const inst = new InstancedMesh(instGeo, instMat, 2);

    const spies = {
      sharedGeo: vi.spyOn(sharedGeo, 'dispose'),
      sharedMat: vi.spyOn(sharedMat, 'dispose'),
      ownGeo: vi.spyOn(ownGeo, 'dispose'),
      ownMat: vi.spyOn(ownMat, 'dispose'),
      instGeo: vi.spyOn(instGeo, 'dispose'),
      instMat: vi.spyOn(instMat, 'dispose'),
      inst: vi.spyOn(inst, 'dispose'),
    };
    expect(isSharedResource(sharedGeo)).toBe(true);
    expect(isSharedResource(ownGeo)).toBe(false);

    const root = new Group();
    root.add(new Mesh(ownGeo, ownMat));
    root.add(new Mesh(sharedGeo, sharedMat));
    root.add(inst);
    disposeBuiltObject(root);

    expect(spies.ownGeo).toHaveBeenCalledTimes(1);
    expect(spies.ownMat).toHaveBeenCalledTimes(1);
    expect(spies.sharedGeo).not.toHaveBeenCalled();
    expect(spies.sharedMat).not.toHaveBeenCalled();
    expect(spies.instGeo).toHaveBeenCalledTimes(1);
    expect(spies.instMat).toHaveBeenCalledTimes(1);
    expect(spies.inst).toHaveBeenCalledTimes(1);

    // null / undefined 安全
    expect(() => disposeBuiltObject(null)).not.toThrow();
    expect(() => disposeBuiltObject(undefined)).not.toThrow();
  });

  it('构建出的台明不释放共享单位盒但释放自建材质；踏跺几何与材质均释放', () => {
    const taiming = buildTaiming({ b: DEFAULT_BDATA });
    const inst = taiming.children[0] as InstancedMesh;
    const geoSpy = vi.spyOn(inst.geometry, 'dispose');
    const matSpy = vi.spyOn(inst.material as MeshStandardMaterial, 'dispose');
    disposeBuiltObject(taiming);
    expect(geoSpy).not.toHaveBeenCalled();
    expect(matSpy).toHaveBeenCalledTimes(1);

    const steps = buildSteps({ b: DEFAULT_BDATA });
    const boxMesh = steps.children[0].children[0] as Mesh;
    const sGeoSpy = vi.spyOn(boxMesh.geometry, 'dispose');
    const sMatSpy = vi.spyOn(boxMesh.material as MeshStandardMaterial, 'dispose');
    disposeBuiltObject(steps);
    expect(sGeoSpy).toHaveBeenCalledTimes(1);
    expect(sMatSpy).toHaveBeenCalledTimes(1);
  });
});
