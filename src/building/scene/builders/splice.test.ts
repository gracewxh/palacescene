// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import type { InstancedMesh } from 'three';
import {
  BoxGeometry,
  Group,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  type Material,
  type Object3D,
} from 'three';
import type { ClipRegion } from '../../core/spec';
import {
  ACA_CLIP_MAX_PLANES,
  ACA_CLIP_MAX_REGIONS,
  applyClipWrapToTree,
  applyShaderClipping,
  applyUnionClipping,
  attachSpliceMaterial,
  buildSpliceSpec,
  clipKeyOf,
  clipPlanesOf,
  combineSpliceSpec,
  createSpliceRuntimeState,
  createStaticBatchState,
  spliceKeyOf,
  syncSpliceRuntime,
  syncStaticBatch,
  type AcaSpliceMaterial,
} from './splice';

const unionCut: ClipRegion = {
  mode: 'union',
  planes: [{ n: [1, 0, 0], d: -1 }],
};
const intersectCut: ClipRegion = {
  mode: 'intersect',
  planes: [
    { n: [1, 0, 0], d: -1 },
    { n: [0, 1, 0], d: -1 },
  ],
};

function meshAt(x: number, geo: BoxGeometry, mat: Material, name = ''): Mesh {
  const m = new Mesh(geo, mat);
  m.name = name;
  m.position.set(x, 0, 0);
  return m;
}

describe('splice 键与 spec 构建', () => {
  it('clipKeyOf / spliceKeyOf / clipPlanesOf 口径', () => {
    expect(clipKeyOf([unionCut])).toBe('union|1,0,0,-1.0000');
    expect(clipKeyOf([intersectCut])).toBe('intersect|1,0,0,-1.0000;0,1,0,-1.0000');
    expect(spliceKeyOf([unionCut])).toBe('union:1.00000,0,0,-1.00000');
    // |v| < 1e-6 归零，避免 -0.00000 / 浮点噪声抖动
    expect(spliceKeyOf([{ mode: 'union', planes: [{ n: [1e-9, -0, 0], d: 0 }] }])).toBe(
      'union:0,0,0,0',
    );
    const planes = clipPlanesOf([unionCut, intersectCut]);
    expect(planes).toHaveLength(3);
    expect(planes[0].constant).toBe(-1);
    expect(planes[0].normal.toArray()).toEqual([1, 0, 0]);
    expect(planes[2].normal.toArray()).toEqual([0, 1, 0]);
  });

  it('buildSpliceSpec 跳过空平面区域；combineSpliceSpec 合并两组', () => {
    const spec = buildSpliceSpec([unionCut, { mode: 'union', planes: [] }, intersectCut], 'k');
    expect(spec.regions).toBe(2);
    expect(spec.usedPlanes).toBe(3);
    // region0: start=0 count=1 mode=0；region1: start=1 count=2 mode=1
    expect(Array.from(spec.info.slice(0, 8))).toEqual([0, 1, 0, 0, 1, 2, 1, 0]);
    expect(Array.from(spec.planes.slice(0, 4))).toEqual([1, 0, 0, -1]);

    const other = buildSpliceSpec([unionCut], 'm');
    const merged = combineSpliceSpec(spec, other, 'k\nm');
    expect(merged.regions).toBe(3);
    expect(merged.usedPlanes).toBe(4);
    expect(merged.key).toBe('k\nm');
  });

  it('buildSpliceSpec 超过上限截断（区域数 / 平面数）', () => {
    const many: ClipRegion[] = Array.from({ length: ACA_CLIP_MAX_REGIONS + 4 }, (_, i) => ({
      mode: 'union' as const,
      planes: [{ n: [1, 0, 0], d: i }],
    }));
    const spec = buildSpliceSpec(many, 'many');
    expect(spec.regions).toBe(ACA_CLIP_MAX_REGIONS);
    expect(spec.usedPlanes).toBe(ACA_CLIP_MAX_REGIONS);

    const wide: ClipRegion[] = [
      {
        mode: 'union',
        planes: Array.from({ length: ACA_CLIP_MAX_PLANES + 10 }, (_, i) => ({
          n: [1, 0, 0] as [number, number, number],
          d: i,
        })),
      },
    ];
    const s2 = buildSpliceSpec(wide, 'wide');
    expect(s2.usedPlanes).toBe(ACA_CLIP_MAX_PLANES);
    expect(s2.info[1]).toBe(ACA_CLIP_MAX_PLANES);
  });

  it('attachSpliceMaterial 注入 uniform 与 GLSL，program key 固定常量', () => {
    const m = new MeshStandardMaterial() as AcaSpliceMaterial;
    const spec = buildSpliceSpec([intersectCut], 'code');
    attachSpliceMaterial(m, spec);
    expect(m.__acaSplice).toBe(spec);
    expect(m.userData.acaSpliceCode).toBe('code');
    expect(m.customProgramCacheKey?.()).toBe('aca-splice-clip-uniform-v1');

    const shader = {
      uniforms: {} as Record<string, { value: unknown }>,
      vertexShader: 'void main() {\n#include <project_vertex>\n}',
      fragmentShader: 'void main() {\n#include <clipping_planes_fragment>\n}',
    };
    m.onBeforeCompile(shader as never, {} as never);
    expect(shader.uniforms.uAcaClipPlanes?.value).toBe(spec.planes);
    expect(shader.uniforms.uAcaClipInfo?.value).toBe(spec.info);
    expect(shader.uniforms.uAcaClipN?.value).toBe(1);
    expect(shader.vertexShader).toContain('varying vec3 vAcaW;');
    expect(shader.vertexShader).toContain('#ifdef USE_INSTANCING');
    expect(shader.vertexShader).toContain('vAcaW = (modelMatrix * acaWorldPos).xyz;');
    expect(shader.fragmentShader).toContain(
      `uniform vec4 uAcaClipPlanes[${ACA_CLIP_MAX_PLANES}];`,
    );
    expect(shader.fragmentShader).toContain('if (acaClipOut) discard;');
  });
});

describe('applyUnionClipping（ClipGroup 等价）', () => {
  it('同材质只 clone 一份、幂等、挂裁剪面与 spliceKey', () => {
    const geo = new BoxGeometry(1, 1, 1);
    const mat = new MeshStandardMaterial();
    const root = new Group();
    const a = meshAt(0, geo, mat);
    const b = meshAt(2, geo, mat);
    root.add(a, b);
    applyUnionClipping(root, [unionCut]);
    const key = clipKeyOf([unionCut]);
    expect(a.material).not.toBe(mat);
    expect(a.material).toBe(b.material);
    const cloned = a.material as MeshStandardMaterial & { userData: { spliceKey?: string } };
    expect(cloned.clippingPlanes).toHaveLength(1);
    expect(cloned.clipIntersection).toBe(false);
    expect(cloned.clipShadows).toBe(true);
    expect(cloned.userData.spliceKey).toBe(key);
    // 第二次扫描同 key：跳过不再 clone
    applyUnionClipping(root, [unionCut]);
    expect(a.material).toBe(cloned);
    expect(b.material).toBe(cloned);
  });

  it('intersect 模式设 clipIntersection；材质数组逐个处理', () => {
    const geo = new BoxGeometry(1, 1, 1);
    const m1 = new MeshStandardMaterial();
    const m2 = new MeshStandardMaterial();
    const mesh = new Mesh(geo, [m1, m2]);
    const root = new Group();
    root.add(mesh);
    applyUnionClipping(root, [intersectCut]);
    const mats = mesh.material as MeshStandardMaterial[];
    expect(mats[0].clipIntersection).toBe(true);
    expect(mats[0].clippingPlanes).toHaveLength(2);
    expect(mats[1]).not.toBe(m2);
    expect(mats[1].clipIntersection).toBe(true);
  });
});

describe('applyShaderClipping（SpliceGroup 等价）', () => {
  it('克隆材质 attachSpliceMaterial，同材质共享一份，重复扫描不滚雪球', () => {
    const geo = new BoxGeometry(1, 1, 1);
    const mat = new MeshStandardMaterial();
    const root = new Group();
    const a = meshAt(0, geo, mat);
    const b = meshAt(1, geo, mat);
    root.add(a, b);
    applyShaderClipping(root, [intersectCut]);
    const code = spliceKeyOf([intersectCut]);
    const cloned = a.material as AcaSpliceMaterial;
    expect(cloned).not.toBe(mat);
    expect(b.material).toBe(cloned);
    expect(cloned.userData.acaSpliceCode).toBe(code);
    expect(cloned.__acaSplice?.regions).toBe(1);

    applyShaderClipping(root, [intersectCut]);
    expect(a.material).toBe(cloned);
    expect(cloned.__acaSplice?.regions).toBe(1);
  });

  it('嵌套扫描把两组区域合并进同一 uniform 数组', () => {
    const geo = new BoxGeometry(1, 1, 1);
    const mat = new MeshStandardMaterial();
    const root = new Group();
    const mesh = meshAt(0, geo, mat);
    root.add(mesh);
    const codeA = spliceKeyOf([intersectCut]);
    const codeB = spliceKeyOf([unionCut]);
    applyShaderClipping(root, [intersectCut]);
    applyShaderClipping(root, [unionCut]);
    const merged = mesh.material as AcaSpliceMaterial;
    expect(merged.userData.acaSpliceCode).toBe(`${codeA}\n${codeB}`);
    expect(merged.__acaSplice?.regions).toBe(2);
    expect(merged.__acaSplice?.usedPlanes).toBe(3);
  });

  it('空 planes 区域不产生裁剪材质', () => {
    const geo = new BoxGeometry(1, 1, 1);
    const mat = new MeshStandardMaterial();
    const root = new Group();
    const mesh = meshAt(0, geo, mat);
    root.add(mesh);
    applyShaderClipping(root, [{ mode: 'union', planes: [] }]);
    expect(mesh.material).toBe(mat);
  });
});

describe('syncStaticBatch（StaticBatcher 等价）', () => {
  it('同几何同材质 ≥2 件合批并隐藏原件；单件不合批；签名不变返回 false', () => {
    const geo = new BoxGeometry(1, 1, 1);
    const mat = new MeshStandardMaterial();
    const root = new Group();
    const a = meshAt(0, geo, mat);
    const b = meshAt(2, geo, mat);
    const single = meshAt(4, new BoxGeometry(2, 2, 2), mat);
    root.add(a, b, single);
    const state = createStaticBatchState();
    expect(syncStaticBatch(root, state, '', undefined, '0|0')).toBe(true);
    const inst = root.children.filter((o) => (o as InstancedMesh).isInstancedMesh);
    expect(inst).toHaveLength(1);
    const batch = inst[0] as InstancedMesh;
    expect(batch.name.startsWith('static.batch.')).toBe(true);
    expect(batch.count).toBe(2);
    expect(batch.frustumCulled).toBe(true);
    expect(batch.castShadow).toBe(false);
    expect(a.visible).toBe(false);
    expect(b.visible).toBe(false);
    expect(single.visible).toBe(true);
    expect(a.parent).toBe(root);
    // 合批后自身新增了 1 个 InstancedMesh → 第二次会因 mesh 总数变化重扫一次，
    // 重扫结果稳定后（总数不再变）签名一致才跳过。
    syncStaticBatch(root, state, '', undefined, '0|0');
    expect(syncStaticBatch(root, state, '', undefined, '0|0')).toBe(false);
    expect(state.batches).toHaveLength(1);
    const batch2 = state.batches[0];
    // rev 变化重扫：旧批移除并重建（原件恢复后再次被合批隐藏）
    expect(syncStaticBatch(root, state, '', { rev: 1 }, '0|0')).toBe(true);
    expect(root.children.includes(batch2)).toBe(false);
    expect(state.batches).toHaveLength(1);
    const batch3 = state.batches[0];
    expect(batch3).not.toBe(batch2);
    expect(a.visible).toBe(false);
    // 只剩单件时不再合批，原件恢复可见
    root.remove(b);
    expect(syncStaticBatch(root, state, '', undefined, '0|0')).toBe(true);
    expect(root.children.includes(batch3)).toBe(false);
    expect(state.batches).toHaveLength(0);
    expect(a.visible).toBe(true);
  });

  it('镜像件使用 mirrorGeometryX 新几何并标记 acaMirrored，重扫时释放', () => {
    const geo = new BoxGeometry(1, 1, 1);
    const mat = new MeshStandardMaterial();
    const root = new Group();
    const mirrorM = new Matrix4()
      .makeTranslation(1, 0, 0)
      .multiply(new Matrix4().makeScale(-1, 1, 1));
    const a = new Mesh(geo, mat);
    a.applyMatrix4(mirrorM);
    const b = new Mesh(geo, mat);
    b.applyMatrix4(
      new Matrix4().makeTranslation(3, 0, 0).multiply(new Matrix4().makeScale(-1, 1, 1)),
    );
    root.add(a, b);
    const state = createStaticBatchState();
    syncStaticBatch(root, state, '', undefined, '');
    const batch = state.batches[0];
    expect(batch.userData.acaMirrored).toBe(true);
    expect(batch.geometry).not.toBe(geo);
    const dispose = vi.spyOn(batch.geometry, 'dispose');
    syncStaticBatch(root, state, '', { rev: 1 }, '');
    expect(dispose).toHaveBeenCalled();
    expect(batch.geometry).not.toBe(geo);
  });

  it('可点选祖先（acaPick）与 ShaderMaterial 不参与合批', () => {
    const geo = new BoxGeometry(1, 1, 1);
    const mat = new MeshStandardMaterial();
    const root = new Group();
    const pick = new Group();
    pick.userData.acaPick = true;
    const p1 = meshAt(0, geo, mat);
    const p2 = meshAt(1, geo, mat);
    pick.add(p1, p2);
    const shader = new MeshStandardMaterial();
    shader.type = 'ShaderMaterial';
    const s1 = meshAt(0, new BoxGeometry(2, 2, 2), shader);
    const s2 = meshAt(1, new BoxGeometry(2, 2, 2), shader);
    root.add(pick, s1, s2);
    const state = createStaticBatchState();
    syncStaticBatch(root, state, '', undefined, '');
    expect(state.batches).toHaveLength(0);
    expect(state.hidden).toHaveLength(0);
  });
});

describe('applyClipWrapToTree / syncSpliceRuntime', () => {
  it('空裁剪只做静态合批，不克隆材质', () => {
    const geo = new BoxGeometry(1, 1, 1);
    const mat = new MeshStandardMaterial();
    const root = new Group();
    const a = meshAt(0, geo, mat);
    const b = meshAt(1, geo, mat);
    root.add(a, b);
    applyClipWrapToTree(root, []);
    expect(a.material).toBe(mat);
    expect(root.children.some((o) => (o as InstancedMesh).isInstancedMesh)).toBe(true);
    expect(a.visible).toBe(false);
  });

  it('全 union 走裁剪面（clipShadows / spliceKey）', () => {
    const geo = new BoxGeometry(1, 1, 1);
    const mat = new MeshStandardMaterial();
    const root = new Group();
    root.add(meshAt(0, geo, mat));
    applyClipWrapToTree(root, [unionCut]);
    const m = (root.children[0] as Mesh).material as MeshStandardMaterial & {
      userData: { spliceKey?: string };
    };
    expect(m.userData.spliceKey).toBe(clipKeyOf([unionCut]));
    expect(m.clipShadows).toBe(true);
  });

  it('含 intersect 走着色器裁剪（acaSpliceCode）', () => {
    const geo = new BoxGeometry(1, 1, 1);
    const mat = new MeshStandardMaterial();
    const root = new Group();
    root.add(meshAt(0, geo, mat));
    applyClipWrapToTree(root, [intersectCut]);
    const m = (root.children[0] as Mesh).material as AcaSpliceMaterial;
    expect(m.userData.acaSpliceCode).toBe(spliceKeyOf([intersectCut]));
  });

  it('syncSpliceRuntime 按签名同步裁剪 + 合批，签名未变不重复扫描', () => {
    const geo = new BoxGeometry(1, 1, 1);
    const mat = new MeshStandardMaterial();
    const root = new Group();
    const a = meshAt(0, geo, mat);
    const b = meshAt(1, geo, mat);
    root.add(a, b);
    const state = createSpliceRuntimeState();
    syncSpliceRuntime(root, state, [unionCut], undefined, 1, 0);
    const cloned = a.material as MeshStandardMaterial;
    expect(cloned).not.toBe(mat);
    expect(b.material).toBe(cloned);
    expect(a.visible).toBe(false);
    expect(state.staticState.batches).toHaveLength(1);
    // 签名相同（geoms/textures/children 不变）→ 仍相同材质
    syncSpliceRuntime(root, state, [unionCut], undefined, 1, 0);
    expect(a.material).toBe(cloned);
    // 裁剪模式切换（union → intersect）→ 重新挂 shader 裁剪
    syncSpliceRuntime(root, state, [intersectCut], undefined, 1, 0);
    const m = a.material as AcaSpliceMaterial;
    expect(m.userData.acaSpliceCode).toBe(spliceKeyOf([intersectCut]));
    // 空裁剪 → 只静态合批（code ''），材质保留原样
    const root2 = new Group();
    const c1 = meshAt(0, geo, new MeshStandardMaterial());
    root2.add(c1);
    const st2 = createSpliceRuntimeState();
    syncSpliceRuntime(root2, st2, [], undefined, 1, 0);
    expect(c1.visible).toBe(true);
    expect(st2.staticState.batches).toHaveLength(0);
  });

  it('同步后 traverse 不包含非 Mesh 干扰（空组无害）', () => {
    const root: Object3D = new Group();
    const state = createSpliceRuntimeState();
    expect(() => syncSpliceRuntime(root, state, [unionCut], 1, 0, 0)).not.toThrow();
  });
});
