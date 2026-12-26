/**
 * 真实树深度写入修复。
 *
 * GLTFLoader 对 `alphaMode=BLEND` 的材质默认设 `transparent=true, depthWrite=false`。
 * 体积云从 `hdrRT.depthTexture` 截断步进、云后雨雪也采样同一张深度纹理来遮挡粒子；
 * 树冠一旦不写深度，就会被当成远景天空，出现「体积云跑树前面」的层次错误。
 *
 * 大树的叶片贴图带索引透明（tRNS），因此先设 `alphaTest` 裁掉全透明片元，再关闭
 * `transparent` 并开启 `depthWrite`，与其余 MASK 真实树一致：既不会让透明区域写成
 * 隐形方块，也能正确写入主场景深度与阴影深度。
 */
import * as THREE from 'three';

/** BLEND 叶片转为遮罩裁剪时的最低 alpha 阈值 */
export const BLEND_LEAF_ALPHA_TEST = 0.4;

/** 修正所有「透明且不写深度」的材质；返回被修正的材质数（幂等） */
export function ensureTreeDepthWrites(root: THREE.Object3D): number {
  let fixed = 0;
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const materials = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const mat of materials) {
      if (!mat || !mat.transparent || mat.depthWrite) continue;
      mat.alphaTest = Math.max(mat.alphaTest, BLEND_LEAF_ALPHA_TEST);
      mat.transparent = false;
      mat.depthWrite = true;
      mat.needsUpdate = true;
      fixed += 1;
    }
  });
  return fixed;
}
