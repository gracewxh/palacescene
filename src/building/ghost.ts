/**
 * 楼层幽灵态（下层半透明预览）材质工具。
 *
 * 两个使用方共用同一套幽灵参数与恢复口径：
 *   · 编辑器主场景（scene/levelVisibility.ts）：对象树上的网格**就地**改材质属性，
 *     原始属性缓存在 `material.userData._ghostOrig`（结构简单，主场景材质由 builder 独占）；
 *   · 古建叠加层（building/materialPolicy.ts）：古建材质来自 useGLTF 共享缓存且带裁剪
 *     onBeforeCompile，由策略层先做「每栋本地克隆」再复用这里的颜色 / 透明度常量，
 *     不直接调用本文件的就地修改，避免一串多栋互相污染。
 */
import * as THREE from 'three';

export const GHOST_COLOR = 0x9a9a9a;
export const GHOST_OPACITY = 0.18;

/** 可做幽灵态的材质类型（带 color 的标准 / 物理 / 经典光照材质；ShaderMaterial / LineMaterial 排除） */
const GHOSTABLE_TYPES = new Set([
  'MeshStandardMaterial',
  'MeshPhysicalMaterial',
  'MeshPhongMaterial',
  'MeshLambertMaterial',
  'MeshBasicMaterial',
  'MeshToonMaterial',
]);

export interface GhostableMaterial extends THREE.Material {
  color?: THREE.Color;
  emissive?: THREE.Color;
  emissiveIntensity?: number;
}

export function isGhostableMaterial(
  mat: THREE.Material,
): mat is GhostableMaterial & THREE.MeshStandardMaterial {
  return GHOSTABLE_TYPES.has(mat.type) && (mat as GhostableMaterial).color instanceof THREE.Color;
}

interface GhostOrig {
  transparent: boolean;
  opacity: number;
  depthWrite: boolean;
  color: number | null;
  emissive: number | null;
}

/**
 * 就地切换材质幽灵态（原属性缓存在 userData._ghostOrig，重复调用幂等）。
 * 只处理带颜色的网格材质；线框 / 自定义着色器原样保留。
 */
export function setMaterialGhost(mat: THREE.Material, ghost: boolean): void {
  if (!isGhostableMaterial(mat)) return;
  const m = mat as GhostableMaterial;
  const data = mat.userData as Record<string, unknown>;
  if (ghost) {
    if (data._ghostOrig === undefined) {
      const orig: GhostOrig = {
        transparent: mat.transparent,
        opacity: mat.opacity,
        depthWrite: mat.depthWrite,
        color: m.color ? m.color.getHex() : null,
        emissive: m.emissive ? m.emissive.getHex() : null,
      };
      data._ghostOrig = orig;
    }
    mat.transparent = true;
    mat.opacity = GHOST_OPACITY;
    mat.depthWrite = false;
    if (m.color) m.color.setHex(GHOST_COLOR);
    if (m.emissive) m.emissive.setHex(0x000000);
    mat.needsUpdate = true;
  } else {
    const orig = data._ghostOrig as GhostOrig | undefined;
    if (orig === undefined) return;
    mat.transparent = orig.transparent;
    mat.opacity = orig.opacity;
    mat.depthWrite = orig.depthWrite;
    if (orig.color !== null && m.color) m.color.setHex(orig.color);
    if (orig.emissive !== null && m.emissive) m.emissive.setHex(orig.emissive);
    delete data._ghostOrig;
    mat.needsUpdate = true;
  }
}

interface ShadowOrig {
  cast: boolean;
  receive: boolean;
}

/** 递归设置对象树幽灵态（材质属性与阴影开关缓存在 userData，幂等） */
export function setObjectGhost(root: THREE.Object3D, ghost: boolean): void {
  root.traverse((obj) => {
    if ((obj as { isMesh?: boolean }).isMesh !== true) return;
    const mesh = obj as THREE.Mesh;
    const data = mesh.userData as Record<string, unknown>;
    if (data._ghostShadowOrig === undefined) {
      const shadow: ShadowOrig = { cast: mesh.castShadow, receive: mesh.receiveShadow };
      data._ghostShadowOrig = shadow;
    }
    const shadow = data._ghostShadowOrig as ShadowOrig;
    if (ghost) {
      mesh.castShadow = false;
      mesh.receiveShadow = false;
    } else {
      mesh.castShadow = shadow.cast;
      mesh.receiveShadow = shadow.receive;
    }
    if (!mesh.material) return;
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const mat of mats) setMaterialGhost(mat, ghost);
  });
}
