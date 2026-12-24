/**
 * 栏杆选中高亮（对应原版 applyRailingHighlight）：
 * 选中栏杆的所有网格材质加暖橙自发光 0x6b4200（玻璃材质同样略带暗橙，避免整片过亮），
 * 取消选中恢复 0x000000。楼层幽灵态下 levelVisibility 会把未选中对象 emissive 归零，与这里一致。
 */
import * as THREE from 'three';
import type { Selection } from '../types';
import { useEditorStore } from '../store/useEditorStore';
import { useSceneStore, type SceneState } from './sceneStore';
import { buildingStageRegistry } from '../building/buildingStageRegistry';

export const RAILING_HIGHLIGHT_EMISSIVE = 0x6b4200;
/** 选中包围框颜色（与原版墙体选中轮廓一致） */
export const SELECTION_BOX_COLOR = 0xf59e0b;
export const SELECTION_BOX_NAME = 'selection-highlight-box';

export function applyRailingHighlight(): void {
  const { railings } = useSceneStore.getState();
  const selection = useEditorStore.getState().selection;
  const selectedId = selection?.kind === 'railing' ? selection.id : null;
  for (const railing of railings) {
    const obj = railing.object;
    if (!obj) continue;
    const on = railing.id === selectedId;
    obj.traverse((child) => {
      if (!(child instanceof THREE.Mesh)) return;
      const mats = Array.isArray(child.material) ? child.material : [child.material];
      for (const mat of mats) {
        if (mat instanceof THREE.MeshStandardMaterial) {
          mat.emissive.setHex(on ? RAILING_HIGHLIGHT_EMISSIVE : 0x000000);
        }
      }
    });
  }
}

/** 选中实体当前对应的 Three 对象（楼板同时框住地板与天花板） */
function objectsForSelection(selection: Selection, store: SceneState): THREE.Object3D[] {
  switch (selection.kind) {
    case 'window': {
      const wall = store.walls.find((w) => w.windows.some((win) => win.id === selection.id));
      const win = wall?.windows.find((w) => w.id === selection.id);
      return win?.object ? [win.object] : [];
    }
    case 'door': {
      const wall = store.walls.find((w) => w.doors.some((d) => d.id === selection.id));
      const door = wall?.doors.find((d) => d.id === selection.id);
      return door?.object ? [door.object] : [];
    }
    case 'wall': {
      const wall = store.walls.find((w) => w.id === selection.id);
      return wall?.mesh ? [wall.mesh] : [];
    }
    case 'slab': {
      const slab = store.slabs.find((s) => s.id === selection.id);
      return [slab?.floorMesh, slab?.ceilMesh].filter(
        (obj): obj is THREE.Mesh => obj !== null && obj !== undefined,
      );
    }
    case 'stair': {
      const stair = store.stairs.find((s) => s.id === selection.id);
      return stair?.object ? [stair.object] : [];
    }
    case 'railing': {
      const railing = store.railings.find((r) => r.id === selection.id);
      return railing?.object ? [railing.object] : [];
    }
    case 'pillar': {
      const pillar = store.pillars.find((p) => p.id === selection.id);
      return pillar?.object ? [pillar.object] : [];
    }
    case 'roof': {
      const roof = store.roofs.find((r) => r.id === selection.id);
      return roof?.object ? [roof.object] : [];
    }
    case 'truss': {
      const truss = store.trusses.find((t) => t.id === selection.id);
      return truss?.object ? [truss.object] : [];
    }
    case 'tree': {
      const tree = store.trees.find((t) => t.id === selection.id);
      return tree?.object ? [tree.object] : [];
    }
    case 'item': {
      const item = store.items.find((it) => it.id === selection.id);
      return item?.object ? [item.object] : [];
    }
    case 'building': {
      // 古建根 group 在 R3F 叠加层场景里：按 buildingId 从注册表取
      const root = buildingStageRegistry.getRoot(selection.id);
      return root ? [root] : [];
    }
    default:
      return [];
  }
}

/** 对象自身与其所有父节点都可见时，才显示选中框（楼层隐藏 / 幽灵态之外） */
function isVisibleInHierarchy(object: THREE.Object3D): boolean {
  let current: THREE.Object3D | null = object;
  while (current !== null) {
    if (!current.visible) return false;
    current = current.parent;
  }
  return true;
}

/**
 * 通用选中包围框：由橙色 EdgesGeometry 单位立方体缩放/移动到所选实体的世界包围盒，
 * 对应原版墙体 outline 的穿透显示效果，且覆盖全部可选实体类型。
 *
 * 持有者（App）在 mount 时 attach，在选中 / 场景 / 楼层变化与每帧动画后 update，
 * 卸载时 dispose；模块自身不注册任何监听，也不保存全局可变状态。
 */
export class SelectionBoxOverlay {
  private scene: THREE.Scene | null = null;
  private readonly object: THREE.LineSegments<THREE.EdgesGeometry, THREE.LineBasicMaterial>;
  private readonly bounds = new THREE.Box3();

  constructor() {
    const cube = new THREE.BoxGeometry(1, 1, 1);
    const edges = new THREE.EdgesGeometry(cube);
    cube.dispose();
    const material = new THREE.LineBasicMaterial({
      color: SELECTION_BOX_COLOR,
      transparent: true,
      opacity: 0.95,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });
    this.object = new THREE.LineSegments(edges, material);
    this.object.name = SELECTION_BOX_NAME;
    this.object.visible = false;
    this.object.renderOrder = 999;
    this.object.frustumCulled = false;
  }

  attach(scene: THREE.Scene): void {
    if (this.scene === scene) return;
    this.detach();
    this.scene = scene;
    scene.add(this.object);
    this.update();
  }

  /** 选中实体变化 / 实体重建 / 楼层可见性变化 / 门窗动画后刷新包围框 */
  update(): void {
    if (this.scene === null) return;
    const editor = useEditorStore.getState();
    const selection = editor.selection;
    if (selection === null || editor.mode !== 'edit') {
      this.object.visible = false;
      return;
    }
    const targets = objectsForSelection(selection, useSceneStore.getState()).filter(
      isVisibleInHierarchy,
    );
    if (targets.length === 0) {
      this.object.visible = false;
      return;
    }

    this.bounds.makeEmpty();
    for (const target of targets) {
      target.updateWorldMatrix(true, true);
      this.bounds.expandByObject(target);
    }
    if (this.bounds.isEmpty()) {
      this.object.visible = false;
      return;
    }

    // 给极薄的楼板 / 平面一点厚度，避免包围框退化成一条线
    this.bounds.expandByScalar(0.04);
    const size = this.bounds.getSize(new THREE.Vector3());
    this.object.position.copy(this.bounds.getCenter(new THREE.Vector3()));
    this.object.scale.set(size.x, size.y, size.z);
    this.object.visible = true;
  }

  /**
   * 动画帧驱动：仅当本帧有门窗开合动画推进时才重算包围框。
   *
   * App 每帧回调原本无条件调用 update()，而 update() 会对选中对象整棵子树做
   * updateWorldMatrix(true, true) + expandByObject —— 选中古建（数千 Mesh /
   * InstancedMesh）时这是静止帧里的主要持续开销。选中变化、场景改动、楼层 /
   * 模式切换已由 App 的 store 订阅显式调用 update()，帧循环只需覆盖门窗动画
   * 这一种连续变化；动画停下的帧零 traverse。
   */
  updateIfAnimating(animating: boolean): void {
    if (animating) this.update();
  }

  detach(): void {
    if (this.scene !== null) this.scene.remove(this.object);
    this.scene = null;
    this.object.visible = false;
  }

  dispose(): void {
    this.detach();
    this.object.geometry.dispose();
    this.object.material.dispose();
  }
}
