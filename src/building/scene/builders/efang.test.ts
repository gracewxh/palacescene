// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  BoxGeometry,
  DoubleSide,
  FrontSide,
  Group,
  Mesh,
  MeshStandardMaterial,
  Texture,
  type Material,
  type Object3D,
} from 'three';
import {
  DEFAULT_BDATA,
  getEfangData,
  getFloorGrid,
  getJinfangData,
  type BData,
} from '../../core/spec';
import { up } from '../geom';
import { instanceQuaternion } from '../instance';
import { isSharedResource, markShared } from './dispose';
import {
  buildEfang,
  buildJinfang,
  fangBeamGeometry,
  fangBeamGeometryCached,
  fangMaterialOf,
  FANG_TEX_KEYS,
  PAINT_RED_BASE_DIM,
  YOUEDIANBAN_BASE_DIM,
} from './efang';
import { buildSolidAsset, tileLongAxisTexture } from './solid';

function fakeMaterialScene(): {
  scene: Group;
  material: MeshStandardMaterial;
  geometry: BoxGeometry;
} {
  const geometry = new BoxGeometry(1, 1, 1);
  const material = new MeshStandardMaterial({ color: '#ffffff', side: DoubleSide });
  const scene = new Group();
  scene.add(new Mesh(geometry, material));
  return { scene, material, geometry };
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

function fakeSolidScene(): Group {
  const scene = new Group();
  const mesh = new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial({ color: '#cccccc' }));
  mesh.name = 'solidMesh';
  scene.add(mesh);
  return scene;
}

describe('额枋几何（builders/efang）', () => {
  it('六棱柱几何：长轴 X 半长 L/2、高 Y、厚 Z，UV 落在 [0,1]', () => {
    const geo = fangBeamGeometry(4.224, 0.3072, 0.384, 0.04);
    geo.computeBoundingBox();
    const box = geo.boundingBox!;
    // 两端尖棱被倒圆削去一点：|x| 略小于 L/2，但左右对称
    expect(box.min.x + box.max.x).toBeCloseTo(0, 4);
    expect(box.max.x).toBeLessThan(2.112);
    expect(box.max.x).toBeGreaterThan(2.0);
    // 高 / 厚方向保留完整标称尺寸（倒圆只削角，不削顶底平面）
    expect(box.max.y - box.min.y).toBeCloseTo(0.384, 4);
    expect(box.max.z - box.min.z).toBeCloseTo(0.3072, 4);
    const uv = geo.getAttribute('uv');
    expect(uv.count).toBeGreaterThan(0);
    for (let i = 0; i < uv.count; i += 1) {
      expect(uv.getX(i)).toBeGreaterThanOrEqual(-1e-6);
      expect(uv.getX(i)).toBeLessThanOrEqual(1 + 1e-6);
      expect(uv.getY(i)).toBeGreaterThanOrEqual(-1e-6);
      expect(uv.getY(i)).toBeLessThanOrEqual(1 + 1e-6);
    }
  });

  it('同参数几何走缓存且标共享（多次调用同一实例）', () => {
    const a = fangBeamGeometryCached(3, 0.2, 0.3, 0.04);
    const b = fangBeamGeometryCached(3, 0.2, 0.3, 0.04);
    expect(a).toBe(b);
    expect(isSharedResource(a)).toBe(true);
    const c = fangBeamGeometryCached(3.5, 0.2, 0.3, 0.04);
    expect(c).not.toBe(a);
  });
});

describe('额枋材质（fangMaterialOf）', () => {
  it('按槽位替换贴图并缓存克隆材质（共享标记，不污染基座材质）', () => {
    const { scene, material } = fakeMaterialScene();
    const textures = fakeTextures();
    const a = fangMaterialOf(scene, textures, { tex: 'xl', alt: false });
    const again = fangMaterialOf(scene, textures, { tex: 'xl', alt: false });
    expect(a).not.toBeNull();
    expect(again).toBe(a);
    expect(a).not.toBe(material);
    expect(isSharedResource(a as Material)).toBe(true);
    expect(material.map).toBeNull();
    expect((a as MeshStandardMaterial).map).toBe(textures[0]);

    const alt = fangMaterialOf(scene, textures, { tex: 'xl', alt: true });
    expect(alt).not.toBe(a);
    expect((alt as MeshStandardMaterial).map).toBe(textures[1]);

    const l = fangMaterialOf(scene, textures, { tex: 'l', alt: false });
    // FANG_TEX_KEYS = ['xl','l','m','s']，每档 2 张（正 / 异色）
    expect((l as MeshStandardMaterial).map).toBe(textures[2]);
  });

  it('frontSide 选项：额枋基座归一到 FrontSide，小额枋保持基座原面（DoubleSide）', () => {
    const { scene, material } = fakeMaterialScene();
    const textures = fakeTextures();
    expect(material.side).toBe(DoubleSide);
    const big = fangMaterialOf(scene, textures, { tex: 'xl', alt: false }, true)!;
    const small = fangMaterialOf(scene, textures, { tex: 'xl', alt: false }, false)!;
    expect((big as MeshStandardMaterial).side).toBe(FrontSide);
    expect((small as MeshStandardMaterial).side).toBe(DoubleSide);
    expect(big).not.toBe(small);
    // 基座本身不被改写
    expect(material.side).toBe(DoubleSide);
  });

  it('基座 / 贴图缺失返回 null', () => {
    const textures = fakeTextures();
    expect(fangMaterialOf(null, textures, { tex: 'xl', alt: false })).toBeNull();
    expect(fangMaterialOf(fakeMaterialScene().scene, null, { tex: 'xl', alt: false })).toBeNull();
    expect(
      fangMaterialOf(fakeMaterialScene().scene, textures.slice(0, 2), { tex: 's', alt: false }),
    ).toBeNull();
  });
});

describe('单元件资产（buildSolidAsset）', () => {
  it('空模板返回 null；按 dim/baseDim 缩放、up(location) 到位、四元数由 rotation 决定', () => {
    expect(
      buildSolidAsset({ scene: null, baseDim: [1, 1, 1], dim: [1, 1, 1], location: [0, 0, 0] }),
    ).toBeNull();

    const scene = fakeSolidScene();
    const obj = buildSolidAsset({
      scene,
      baseDim: YOUEDIANBAN_BASE_DIM,
      dim: [4.224, 0.128, 0.064],
      location: [1, 2, 3],
      rotation: [0, 0, Math.PI / 2],
      name: 'plate',
    })!;
    expect(obj.name).toBe('plate');
    expect(obj.position.toArray()).toEqual(up(1, 2, 3));
    expect(obj.scale.x).toBeCloseTo(4.224 / YOUEDIANBAN_BASE_DIM[0], 6);
    expect(obj.scale.y).toBeCloseTo(0.128 / YOUEDIANBAN_BASE_DIM[1], 6);
    expect(obj.scale.z).toBeCloseTo(0.064 / YOUEDIANBAN_BASE_DIM[2], 6);
    const q = instanceQuaternion([0, 0, Math.PI / 2]);
    expect(obj.quaternion.angleTo(q)).toBeCloseTo(0, 6);
    // 资产几何 / 材质标共享
    const mesh = obj.children[0] as Mesh;
    expect(isSharedResource(mesh.geometry)).toBe(true);
    expect(isSharedResource(mesh.material as Material)).toBe(true);
    expect(mesh.castShadow).toBe(true);
    expect(mesh.receiveShadow).toBe(true);
  });

  it('长横幅贴图按 repeatX 平铺并缓存克隆材质（宽高比 ≤3 不克隆）', () => {
    const wide = new Texture();
    (wide as unknown as { image: { width: number; height: number } }).image = {
      width: 1024,
      height: 64,
    };
    const wideMat = new MeshStandardMaterial({ map: wide });
    const sceneA = new Group();
    sceneA.add(new Mesh(new BoxGeometry(1, 1, 1), wideMat));
    const objA = buildSolidAsset({
      scene: sceneA,
      baseDim: PAINT_RED_BASE_DIM,
      dim: [4, 0.3, 0.2],
      location: [0, 0, 0],
      tileLongAxis: true,
    })!;
    const meshA = objA.children[0] as Mesh;
    const matA = meshA.material as MeshStandardMaterial;
    expect(matA).not.toBe(wideMat);
    expect(matA.map?.repeat.x).toBeCloseTo(2, 6);
    expect(isSharedResource(matA)).toBe(true);
    const sceneB = new Group();
    sceneB.add(new Mesh(new BoxGeometry(1, 1, 1), wideMat));
    const objB = buildSolidAsset({
      scene: sceneB,
      baseDim: PAINT_RED_BASE_DIM,
      dim: [4, 0.3, 0.2],
      location: [0, 0, 0],
      tileLongAxis: true,
    })!;
    // 同原材质 + 同 repeatX → 复用同一个克隆材质（避免拖动参数反复克隆贴图）
    expect((objB.children[0] as Mesh).material).toBe(matA);

    // 方块图（比例 1）不克隆
    const square = new Texture();
    (square as unknown as { image: { width: number; height: number } }).image = {
      width: 256,
      height: 256,
    };
    const squareMat = new MeshStandardMaterial({ map: square });
    const objC = buildSolidAsset({
      scene: fakeSolidScene(),
      baseDim: PAINT_RED_BASE_DIM,
      dim: [4, 0.3, 0.2],
      location: [0, 0, 0],
    })!;
    expect(objC.children.length).toBeGreaterThan(0);
    const holder = new Group();
    holder.add(new Mesh(new BoxGeometry(1, 1, 1), squareMat));
    tileLongAxisTexture(holder, 3);
    expect((holder.children[0] as Mesh).material).toBe(squareMat);
  });
});

describe('buildEfang（额枋族）', () => {
  const b: BData = DEFAULT_BDATA;

  it('与 getEfangData 逐件对齐：54 件（额枋 / 垫板 / 小额枋 各 18），名称 / 位置 / 朝向 / 材质', () => {
    const grid = getFloorGrid(b);
    const items = getEfangData(b, grid.netX, grid.netY);
    expect(items.length).toBe(54);
    const big = fakeMaterialScene();
    const small = fakeMaterialScene();
    const textures = fakeTextures();
    const solid = fakeSolidScene();
    const root = buildEfang({
      b,
      assets: {
        bigBase: big.scene,
        smallBase: small.scene,
        youedianban: solid,
        textures,
      },
    });
    expect(root.name).toBe('efang');
    expect(root.children.length).toBe(items.length);

    const byName = new Map<string, Object3D>();
    for (const c of root.children) byName.set(c.name, c);
    const youedianban = items.filter((it) => it.type === 'youedianban');
    const plate = byName.get(`fang.youedianban.${youedianban[0].fangID}`)!;
    expect(plate).toBeDefined();
    expect(plate.children.length).toBe(1);
    // 垫板 dim = [span, height, depth]
    const [span, depth, height] = youedianban[0].dimensions;
    expect(plate.scale.x).toBeCloseTo(span / YOUEDIANBAN_BASE_DIM[0], 5);
    expect(plate.scale.y).toBeCloseTo(height / YOUEDIANBAN_BASE_DIM[1], 5);
    expect(plate.scale.z).toBeCloseTo(depth / YOUEDIANBAN_BASE_DIM[2], 5);

    const efang = items.find((it) => it.type === 'efang')!;
    const mesh = byName.get(`fang.efang.${efang.fangID}`) as Mesh;
    expect(mesh).toBeInstanceOf(Mesh);
    expect(mesh.position.toArray()).toEqual(up(...efang.location));
    const q = instanceQuaternion(efang.rotation);
    expect(mesh.quaternion.angleTo(q)).toBeCloseTo(0, 6);
    expect(isSharedResource(mesh.geometry)).toBe(true);
    expect(mesh.castShadow).toBe(true);
    expect(mesh.receiveShadow).toBe(true);
    expect((mesh.material as MeshStandardMaterial).map).toBe(
      textures[FANG_TEX_KEYS.indexOf(efang.slot!.tex) * 2 + (efang.slot!.alt ? 1 : 0)],
    );

    const smallItem = items.find((it) => it.type === 'efang_small')!;
    const smallMesh = byName.get(`fang.efang_small.${smallItem.fangID}`) as Mesh;
    expect(smallMesh).toBeInstanceOf(Mesh);
    // 小额枋位置 = 父额枋位置 + 相对 z 偏移，朝向取父额枋
    const parent = items.find((it) => it.type === 'efang' && it.fangID === smallItem.fangID)!;
    expect(smallMesh.position.toArray()).toEqual(
      up(parent.location[0], parent.location[1], parent.location[2] + smallItem.location[2]),
    );
    expect(smallMesh.quaternion.angleTo(instanceQuaternion(parent.rotation))).toBeCloseTo(0, 6);
  });

  it('资产 / 贴图缺失时不产出对应枋（彩画缺贴图不产额枋，垫板独立产出）', () => {
    const grid = getFloorGrid(b);
    const items = getEfangData(b, grid.netX, grid.netY);
    const plateCount = items.filter((it) => it.type === 'youedianban').length;

    expect(buildEfang({ b }).children.length).toBe(0);

    const solidOnly = buildEfang({ b, assets: { youedianban: fakeSolidScene() } });
    expect(solidOnly.children.length).toBe(plateCount);
    expect(solidOnly.children.every((c) => c.name.startsWith('fang.youedianban.'))).toBe(true);

    // 缺 youedianban：额枋 / 小额枋照常出，垫板跳过
    const noSolid = buildEfang({
      b,
      assets: {
        bigBase: fakeMaterialScene().scene,
        smallBase: fakeMaterialScene().scene,
        textures: fakeTextures(),
      },
    });
    expect(noSolid.children.length).toBe(items.length - plateCount);
  });
});

describe('buildJinfang（金枋）', () => {
  it('与 getJinfangData 对齐：资产 paint_red 按 [长, 高, 厚] 缩放、名称 jinfang.<fangID>', () => {
    const b = DEFAULT_BDATA;
    const grid = getFloorGrid(b);
    const items = getJinfangData(b, grid.netX, grid.netY);
    expect(items.length).toBeGreaterThan(0);
    const solid = fakeSolidScene();
    const root = buildJinfang({ b, scene: solid });
    expect(root.name).toBe('jinfang');
    expect(root.children.length).toBe(items.length);
    const first = items[0];
    const obj = root.children[0];
    expect(obj.name).toBe(`jinfang.${first.fangID}`);
    expect(obj.position.toArray()).toEqual(up(...first.location));
    expect(obj.scale.x).toBeCloseTo(first.dimensions[0] / PAINT_RED_BASE_DIM[0], 5);
    expect(obj.scale.y).toBeCloseTo(first.dimensions[2] / PAINT_RED_BASE_DIM[1], 5);
    expect(obj.scale.z).toBeCloseTo(first.dimensions[1] / PAINT_RED_BASE_DIM[2], 5);
    const q = instanceQuaternion(first.rotation);
    expect(obj.quaternion.angleTo(q)).toBeCloseTo(0, 6);

    expect(buildJinfang({ b, scene: null }).children.length).toBe(0);
  });
});

describe('共享标记（markShared）', () => {
  it('标记后的对象 userData.__stageShared 为 true', () => {
    const mat = markShared(new MeshStandardMaterial());
    expect(isSharedResource(mat)).toBe(true);
    expect(isSharedResource(new MeshStandardMaterial())).toBe(false);
  });
});
