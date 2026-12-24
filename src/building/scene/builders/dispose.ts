/**
 * 命令式构件构建的公共工具：共享资源标记 + 对象树释放
 * ---------------------------------------------------------------------------
 * 阶段 2（方案 B）的 `buildXxx()` 直接返回 THREE.Object3D，不再依赖 R3F 的
 * 自动 dispose。重建 / 卸载时必须显式释放自建的几何 / 材质 / 实例缓冲，
 * 但模块级共享资源（单位盒、GLB 资产缓存、共享贴图）不能释放 —— 用
 * `userData.__stageShared = true` 标记，`disposeBuiltObject` 跳过它们。
 */
import type { BufferGeometry, Material, Mesh, Object3D } from 'three';

const SHARED_KEY = '__stageShared';

interface UserDataCarrier {
  userData?: Record<string, unknown>;
}

/** 标记为共享资源（多构件 / 多次构建复用，不随对象树释放） */
export function markShared<T extends UserDataCarrier>(res: T): T {
  if (res.userData !== undefined) res.userData[SHARED_KEY] = true;
  return res;
}

/**
 * 取消共享标记：three 的 `BufferGeometry.clone()` 会连 userData 引用一起共享，
 * 从共享几何克隆出来的「自建变体」必须断开关联再清键，否则释放时会漏掉，
 * 且删键会反过来污染模板几何。
 */
export function unmarkShared<T extends UserDataCarrier>(res: T): T {
  if (res.userData !== undefined) {
    res.userData = { ...res.userData };
    delete res.userData[SHARED_KEY];
  }
  return res;
}

/** 是否共享资源 */
export function isSharedResource(res: UserDataCarrier | null | undefined): boolean {
  return res?.userData?.[SHARED_KEY] === true;
}

/**
 * 释放一棵由命令式 builder 构建的对象树：
 *   · 几何 / 材质：非共享的逐个 dispose（共享的跳过）
 *   · 贴图：只释放材质上挂的、非共享的 map（本工程自建材质目前均无贴图，
 *     资产材质由 `markShared` 标记，不会走到这里）
 *   · InstancedMesh：额外调用 `dispose()` 释放实例缓冲
 * 注意：不负责把对象从父节点摘下（调用方 / R3F 已处理）。
 */
export function disposeBuiltObject(root: Object3D | null | undefined): void {
  if (root === null || root === undefined) return;
  root.traverse((obj) => {
    const mesh = obj as Mesh & { isInstancedMesh?: boolean; dispose?: () => void };
    if (mesh.isMesh !== true) return;
    const geometry = mesh.geometry as BufferGeometry | undefined;
    if (geometry !== undefined && geometry !== null && !isSharedResource(geometry)) {
      geometry.dispose();
    }
    const raw = mesh.material as Material | Material[] | undefined;
    const materials = Array.isArray(raw) ? raw : raw ? [raw] : [];
    for (const mat of materials) {
      if (mat === undefined || mat === null || isSharedResource(mat)) continue;
      mat.dispose();
    }
    if (mesh.isInstancedMesh === true && typeof mesh.dispose === 'function') {
      mesh.dispose();
    }
  });
}
