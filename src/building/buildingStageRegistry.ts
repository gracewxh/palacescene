/**
 * 古建舞台注册表（阶段 1 方案 C：透明 R3F 叠加层）
 * ---------------------------------------------------------------------------
 * 编辑器主场景（SceneManager）与古建叠加层（R3F Canvas）各有一套独立渲染上下文，
 * 但以下能力必须能按「古建 id」拿到叠加层里的真实 Object3D：
 *   · 拾取（raycast 对 R3F 根做射线求交，读 userData.buildingId）
 *   · 选中包围框（SelectionBoxOverlay 求世界包围盒）
 *   · 导出 GLB（复制 R3F 根进合并导出根）
 *   · 楼层幽灵态 / 材质策略（按根遍历网格）
 *   · 诊断出口 window.__buildingStage（截图 / golden 脚本读取场景对象）
 *
 * 本模块不依赖 React 与 @react-three/fiber，只存引用；由 Canvas 内的桥接组件写入，
 * 编辑器侧任意模块只读。所有变更同步递增 version 并通知订阅者（配合
 * React 18 的 useSyncExternalStore 可在根节点上线 / 卸载后刷新拾取候选）。
 */
import * as THREE from 'three';

export type BuildingStageListener = () => void;

class BuildingStageRegistry {
  private scene: THREE.Scene | null = null;
  private renderer: THREE.WebGLRenderer | null = null;
  /** 古建根 group 的注册表（buildingId 使用场景数据里的数字 id，与 Selection.id 同口径） */
  private readonly roots = new Map<number, THREE.Object3D>();
  private readonly listeners = new Set<BuildingStageListener>();
  /** 单调递增版本号：useSyncExternalStore 快照，根/场景变更即 +1 */
  private version = 0;

  setScene(scene: THREE.Scene | null): void {
    if (this.scene === scene) return;
    this.scene = scene;
    this.notify();
  }

  setRenderer(renderer: THREE.WebGLRenderer | null): void {
    if (this.renderer === renderer) return;
    this.renderer = renderer;
    this.notify();
  }

  getScene(): THREE.Scene | null {
    return this.scene;
  }

  getRenderer(): THREE.WebGLRenderer | null {
    return this.renderer;
  }

  /** 场景与渲染器都已就绪（Canvas onCreated 之后） */
  isReady(): boolean {
    return this.scene !== null && this.renderer !== null;
  }

  /** 注册 / 替换某栋古建的根 group（幂等：同一对象重复注册不通知） */
  registerRoot(id: number, root: THREE.Object3D): void {
    if (this.roots.get(id) === root) return;
    this.roots.set(id, root);
    this.notify();
  }

  /**
   * 注销某栋古建的根。传入 expected 时仅当当前登记对象一致才删除，
   * 避免 React 重挂载时旧节点的 cleanup 误删新节点（StrictMode / 快速重建）。
   */
  unregisterRoot(id: number, expected?: THREE.Object3D): void {
    const current = this.roots.get(id);
    if (current === undefined) return;
    if (expected !== undefined && current !== expected) return;
    this.roots.delete(id);
    this.notify();
  }

  getRoot(id: number): THREE.Object3D | null {
    return this.roots.get(id) ?? null;
  }

  /** 已注册的全部根（按注册顺序） */
  getRoots(): THREE.Object3D[] {
    return [...this.roots.values()];
  }

  /** 浅拷贝，避免调用方直接改内部 Map */
  getRootsMap(): ReadonlyMap<number, THREE.Object3D> {
    return new Map(this.roots);
  }

  /**
   * 若干古建根的世界包围盒并集；ids 省略表示全部古建。
   * 无根或全部为空盒时返回 null。系数矩阵按需刷新（不依赖上一帧的矩阵缓存）。
   */
  getWorldBounds(ids?: readonly number[]): THREE.Box3 | null {
    const targets: THREE.Object3D[] = [];
    if (ids === undefined) {
      for (const root of this.roots.values()) targets.push(root);
    } else {
      for (const id of ids) {
        const root = this.roots.get(id);
        if (root !== undefined && root.visible) targets.push(root);
      }
    }
    if (targets.length === 0) return null;
    const box = new THREE.Box3();
    for (const root of targets) {
      root.updateWorldMatrix(true, true);
      box.expandByObject(root);
    }
    return box.isEmpty() ? null : box;
  }

  /** 订阅变更；返回取消订阅函数 */
  subscribe(listener: BuildingStageListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** 版本号快照（供 useSyncExternalStore 判定是否需要重渲染） */
  getVersion(): number {
    return this.version;
  }

  private notify(): void {
    this.version += 1;
    for (const listener of [...this.listeners]) listener();
  }
}

/** 全局单例：同一编辑器里只允许存在一个古建叠加层 */
export const buildingStageRegistry = new BuildingStageRegistry();

/** 诊断出口形状（只读）：`window.__buildingStage` */
export interface BuildingStageDiagnostics {
  readonly scene: THREE.Scene | null;
  readonly renderer: THREE.WebGLRenderer | null;
  readonly roots: ReadonlyMap<number, THREE.Object3D>;
}

declare global {
  interface Window {
    __buildingStage?: BuildingStageDiagnostics;
  }
}

/** 挂诊断出口（幂等；用 getter 保证始终读到最新注册表） */
export function attachBuildingStageDiagnostics(): void {
  if (typeof window === 'undefined') return;
  if (window.__buildingStage !== undefined) return;
  const diagnostics: BuildingStageDiagnostics = {
    get scene() {
      return buildingStageRegistry.getScene();
    },
    get renderer() {
      return buildingStageRegistry.getRenderer();
    },
    get roots() {
      return buildingStageRegistry.getRootsMap();
    },
  };
  window.__buildingStage = diagnostics;
}

attachBuildingStageDiagnostics();
