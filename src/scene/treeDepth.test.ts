import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { BLEND_LEAF_ALPHA_TEST, ensureTreeDepthWrites } from './treeDepth';
import { applyTreeWind } from './treeWind';

describe('ensureTreeDepthWrites', () => {
  it('把 BLEND 不写深度的叶片材质转为写深度的遮罩材质', () => {
    const root = new THREE.Group();
    const blend = new THREE.MeshStandardMaterial({
      name: 'ClusterB',
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), blend);
    root.add(mesh);

    expect(ensureTreeDepthWrites(root)).toBe(1);
    expect(blend.transparent).toBe(false);
    expect(blend.depthWrite).toBe(true);
    expect(blend.alphaTest).toBe(BLEND_LEAF_ALPHA_TEST);
    expect(blend.side).toBe(THREE.DoubleSide);
    // 幂等
    expect(ensureTreeDepthWrites(root)).toBe(0);
  });

  it('保留更高的 alphaTest，且不动不透明或已写深度的材质', () => {
    const root = new THREE.Group();
    const highCut = new THREE.MeshStandardMaterial({
      transparent: true,
      depthWrite: false,
      alphaTest: 0.6,
    });
    const opaque = new THREE.MeshStandardMaterial({ transparent: false, depthWrite: true });
    const already = new THREE.MeshStandardMaterial({ transparent: true, depthWrite: true });
    root.add(new THREE.Mesh(new THREE.BoxGeometry(), highCut));
    root.add(new THREE.Mesh(new THREE.BoxGeometry(), opaque));
    root.add(new THREE.Mesh(new THREE.BoxGeometry(), already));

    expect(ensureTreeDepthWrites(root)).toBe(1);
    expect(highCut.alphaTest).toBe(0.6);
    expect(highCut.depthWrite).toBe(true);
    expect(opaque.transparent).toBe(false);
    expect(already.transparent).toBe(true);
  });

  it('与风摆注入串联后，阴影深度材质继承修正后的 alphaTest', () => {
    const root = new THREE.Group();
    root.name = 'tree_root';
    const blend = new THREE.MeshStandardMaterial({
      name: 'ClusterB',
      transparent: true,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), blend);
    root.add(mesh);

    expect(ensureTreeDepthWrites(root)).toBe(1);
    applyTreeWind(root, 'big-tree.glb');

    expect(blend.userData.treeWind).toBe(true);
    expect(mesh.customDepthMaterial).not.toBeNull();
    expect((mesh.customDepthMaterial as THREE.MeshDepthMaterial).alphaTest).toBe(BLEND_LEAF_ALPHA_TEST);
  });
});
