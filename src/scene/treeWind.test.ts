/**
 * 静态树 GPU 叶片风摆测试：
 * - 只给白名单中的叶材质与对应阴影深度材质注入位移，树皮 / 柳树保持原样；
 * - 风强滑块与环境风速 / 雨雪联动，每帧推进时间并平滑插值。
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { applyTreeWind, effectiveWindStrength, treeWindUniforms, updateTreeWind } from './treeWind';
import { useEditorStore } from '../store/useEditorStore';

type ShaderParams = Parameters<NonNullable<THREE.Material['onBeforeCompile']>>[0];

function makeTree(names: readonly string[]): THREE.Group {
  const root = new THREE.Group();
  for (const name of names) {
    const mat = new THREE.MeshStandardMaterial({ name });
    root.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mat));
  }
  return root;
}

function runPatch(mat: THREE.Material): ShaderParams {
  const shader = {
    uniforms: {},
    vertexShader: '#include <common>\nvoid main() {\n#include <begin_vertex>\n}',
    fragmentShader: '',
  } as ShaderParams;
  mat.onBeforeCompile(shader, {} as THREE.WebGLRenderer);
  return shader;
}

describe('treeWind GPU 叶片风摆', () => {
  beforeEach(() => {
    useEditorStore.setState({
      treeWindStrength: 1,
      environmentEnabled: false,
      coastParams: {},
    });
    treeWindUniforms().uTreeWindTime.value = 0;
    treeWindUniforms().uTreeWindStrength.value = 1;
  });

  it('3 棵静态树只注入叶材质和阴影深度材质，树皮不动', () => {
    const cases: Array<[string, string[], string[]]> = [
      ['pine-classic.glb', ['Tree_0Mat', 'Tree_1Mat'], ['Tree_1Mat']],
      ['big-tree.glb', ['BarkB', 'CortexB', 'ClusterB', 'ClusterB2', 'VinesB', 'PruneB'], ['ClusterB', 'ClusterB2', 'VinesB', 'PruneB']],
      ['bodhi.glb', ['Material_0', 'Material.001', 'Material.002', 'Material.003'], ['Material.001', 'Material.002', 'Material.003']],
    ];
    for (const [fileName, allNames, leafNames] of cases) {
      const root = makeTree(allNames);
      applyTreeWind(root, fileName);
      root.traverse((obj) => {
        if (!(obj instanceof THREE.Mesh)) return;
        const mat = obj.material as THREE.MeshStandardMaterial;
        if (leafNames.includes(mat.name)) {
          expect(mat.userData.treeWind).toBe(true);
          expect(obj.customDepthMaterial).toBeInstanceOf(THREE.MeshDepthMaterial);
          const shader = runPatch(mat);
          expect(shader.vertexShader).toContain('uTreeWindTime');
          expect(shader.vertexShader).toContain('uTreeWindRootMatrix');
          expect(shader.vertexShader).toContain('uTreeWindInvNodeRot');
          expect(shader.vertexShader).toContain('transformed += uTreeWindInvNodeRot * twDeltaRoot;');
          expect(shader.uniforms.uTreeWindStrength).toBe(treeWindUniforms().uTreeWindStrength);
          expect(runPatch(obj.customDepthMaterial!).vertexShader).toContain('uTreeWindRootMatrix');
        } else {
          expect(mat.userData.treeWind).toBeUndefined();
          expect(obj.customDepthMaterial).toBeUndefined();
        }
      });
      // 幂等：重复注入不叠加代码
      const leaf = root.children.find(
        (c) => ((c as THREE.Mesh).material as THREE.Material).name === leafNames[0],
      ) as THREE.Mesh;
      const before = runPatch(leaf.material as THREE.Material).vertexShader;
      applyTreeWind(root, fileName);
      expect(runPatch(leaf.material as THREE.Material).vertexShader).toBe(before);
    }
  });

  it('柳树等带骨骼动画的树不受影响', () => {
    const root = makeTree(['willow_foliage', 'willow_bark']);
    applyTreeWind(root, 'willow-1.glb');
    root.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        expect(obj.customDepthMaterial).toBeUndefined();
        expect((obj.material as THREE.Material).userData.treeWind).toBeUndefined();
      }
    });
  });

  it('大树节点绕 X -90° 时仍按树根空间高度计算，并只做水平位移', () => {
    const scene = new THREE.Group();
    const wrapper = new THREE.Group();
    wrapper.name = 'tree_root';
    wrapper.scale.setScalar(0.5);
    const node = new THREE.Group();
    node.rotation.x = -Math.PI / 2;
    const mat = new THREE.MeshStandardMaterial({ name: 'ClusterB' });
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mat);
    node.add(mesh);
    wrapper.add(node);
    scene.add(wrapper);
    applyTreeWind(scene, 'big-tree.glb');

    const shader = runPatch(mat);
    const rootMatrix = shader.uniforms.uTreeWindRootMatrix.value as THREE.Matrix4;
    const invNodeRot = shader.uniforms.uTreeWindInvNodeRot.value as THREE.Matrix3;
    // 局部 (0, 0, 10) 绕 X -90° 后 y=10，再乘 wrapper 缩放 0.5 → 树根高度 5m
    const p = new THREE.Vector3(0, 0, 10).applyMatrix4(rootMatrix);
    expect(p.y).toBeCloseTo(5, 5);
    // 树根空间水平位移 (1,0,0) 转回局部后，再经 rootMatrix 变换应还原为同样的水平位移
    const back = new THREE.Vector3(1, 0, 0).applyMatrix3(invNodeRot).applyMatrix4(rootMatrix);
    expect(back.x).toBeCloseTo(1, 5);
    expect(back.y).toBeCloseTo(0, 5);
  });

  it('风强滑块与环境风速 / 雨雪联动，关环境回落滑块值', () => {
    const ed = useEditorStore.getState();
    expect(effectiveWindStrength()).toBe(1);
    ed.setTreeWindStrength(0);
    expect(effectiveWindStrength()).toBe(0);
    ed.setTreeWindStrength(1.6);
    expect(effectiveWindStrength()).toBe(1.6);
    ed.setTreeWindStrength(999);
    expect(useEditorStore.getState().treeWindStrength).toBe(2.5);
    ed.setTreeWindStrength(1);
    ed.setEnvironmentEnabled(true);
    ed.setCoastParam('uWindSpeed', 0.15);
    ed.setCoastParam('rainEnabled', true);
    expect(effectiveWindStrength()).toBeCloseTo(1 * (0.7 + 5 * 0.3) * 1.25, 5);
    ed.setCoastParam('snowEnabled', true);
    expect(effectiveWindStrength()).toBeCloseTo(2.75, 5);
    useEditorStore.setState({ environmentEnabled: false });
    expect(effectiveWindStrength()).toBe(1);
  });

  it('每帧推进风摆时间并平滑逼近目标风强', () => {
    useEditorStore.getState().setTreeWindStrength(2);
    updateTreeWind(0.05);
    expect(treeWindUniforms().uTreeWindTime.value).toBeCloseTo(0.05, 5);
    expect(treeWindUniforms().uTreeWindStrength.value).toBeGreaterThan(1);
    expect(treeWindUniforms().uTreeWindStrength.value).toBeLessThan(2);
    for (let i = 0; i < 40; i++) updateTreeWind(0.05);
    expect(treeWindUniforms().uTreeWindStrength.value).toBeCloseTo(2, 3);
  });
});
