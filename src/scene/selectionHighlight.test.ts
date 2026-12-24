import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { useSceneStore } from './sceneStore';
import {
  applyRailingHighlight,
  RAILING_HIGHLIGHT_EMISSIVE,
  SelectionBoxOverlay,
  SELECTION_BOX_NAME,
} from './selectionHighlight';
import { useEditorStore } from '../store/useEditorStore';
import { createEmptyScene } from '../serializer/serializer';

function stdMaterials(rec: { object: THREE.Object3D | null }): THREE.MeshStandardMaterial[] {
  const mats: THREE.MeshStandardMaterial[] = [];
  rec.object?.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    const list = Array.isArray(o.material) ? o.material : [o.material];
    for (const mat of list) {
      if (mat instanceof THREE.MeshStandardMaterial) mats.push(mat);
    }
  });
  return mats;
}

describe('栏杆选中高亮（applyRailingHighlight）', () => {
  beforeEach(() => {
    useSceneStore.getState().attach(new THREE.Scene());
    useSceneStore.getState().restoreFromData(createEmptyScene('高亮测试'));
    useEditorStore.getState().clearSelection();
  });

  afterEach(() => {
    useEditorStore.getState().clearSelection();
    useSceneStore.getState().detach();
  });

  it('选中栏杆材质自发光变暖橙，取消选中 / 改选其它对象恢复黑色', () => {
    const rec = useSceneStore.getState().addRailing({ from: { x: 0, z: 0 }, to: { x: 3, z: 0 } });
    const mats = stdMaterials(rec);
    expect(mats.length).toBeGreaterThan(0);

    useEditorStore.getState().setSelection({ kind: 'railing', id: rec.id });
    applyRailingHighlight();
    for (const mat of mats) expect(mat.emissive.getHex()).toBe(RAILING_HIGHLIGHT_EMISSIVE);

    useEditorStore.getState().clearSelection();
    applyRailingHighlight();
    for (const mat of mats) expect(mat.emissive.getHex()).toBe(0);

    // 选中别的栏杆只点亮对应那一条
    const second = useSceneStore
      .getState()
      .addRailing({ from: { x: 0, z: 3 }, to: { x: 3, z: 3 } });
    const mats2 = stdMaterials(second);
    useEditorStore.getState().setSelection({ kind: 'railing', id: second.id });
    applyRailingHighlight();
    for (const mat of mats) expect(mat.emissive.getHex()).toBe(0);
    for (const mat of mats2) expect(mat.emissive.getHex()).toBe(RAILING_HIGHLIGHT_EMISSIVE);

    // 选中其它类型实体（如支柱）时不点亮栏杆
    useEditorStore.getState().setSelection({ kind: 'pillar', id: 99 });
    applyRailingHighlight();
    for (const mat of mats2) expect(mat.emissive.getHex()).toBe(0);
  });
});

function selectionBoxOf(scene: THREE.Scene): THREE.LineSegments | undefined {
  const obj = scene.getObjectByName(SELECTION_BOX_NAME);
  return obj instanceof THREE.LineSegments ? obj : undefined;
}

describe('选中包围框（SelectionBoxOverlay）', () => {
  let scene: THREE.Scene;
  let overlay: SelectionBoxOverlay;

  beforeEach(() => {
    scene = new THREE.Scene();
    useSceneStore.getState().attach(scene);
    useSceneStore.getState().restoreFromData(createEmptyScene('包围框测试'));
    useEditorStore.getState().clearSelection();
    overlay = new SelectionBoxOverlay();
    overlay.attach(scene);
  });

  afterEach(() => {
    overlay.dispose();
    useEditorStore.getState().clearSelection();
    useSceneStore.getState().detach();
  });

  it('选中实体时显示橙色穿透包围框，跟随改选，取消 / 隐藏 / 卸载后消失', () => {
    const box = selectionBoxOf(scene);
    expect(box?.visible).toBe(false);
    expect(box?.renderOrder).toBeGreaterThan(0);
    const mat = box?.material as THREE.LineBasicMaterial | undefined;
    expect(mat?.depthTest).toBe(false);

    const first = useSceneStore.getState().addRailing({ from: { x: 0, z: 0 }, to: { x: 3, z: 0 } });
    const second = useSceneStore
      .getState()
      .addRailing({ from: { x: 0, z: 3 }, to: { x: 3, z: 3 } });

    useEditorStore.getState().setSelection({ kind: 'railing', id: first.id });
    overlay.update();
    expect(box?.visible).toBe(true);
    expect(box?.position.x).toBeCloseTo(1.5, 1);
    expect(box?.position.z).toBeCloseTo(0, 1);
    expect(box?.scale.x).toBeGreaterThan(3);

    useEditorStore.getState().setSelection({ kind: 'railing', id: second.id });
    overlay.update();
    expect(box?.position.z).toBeCloseTo(3, 1);

    useEditorStore.getState().clearSelection();
    overlay.update();
    expect(box?.visible).toBe(false);

    useEditorStore.getState().setSelection({ kind: 'railing', id: second.id });
    if (second.object) second.object.visible = false;
    overlay.update();
    expect(box?.visible).toBe(false);
    if (second.object) second.object.visible = true;

    overlay.dispose();
    expect(selectionBoxOf(scene)).toBeUndefined();
  });

  it('updateIfAnimating 门闩：静止帧不重算包围框，动画帧才刷新', () => {
    const railing = useSceneStore.getState().addRailing({ from: { x: 0, z: 0 }, to: { x: 3, z: 0 } });
    useEditorStore.getState().setSelection({ kind: 'railing', id: railing.id });
    overlay.update();
    const box = selectionBoxOf(scene)!;
    expect(box.visible).toBe(true);

    const spy = vi.spyOn(overlay, 'update');
    // 静止帧：门闩为 false → 完全不触发重算
    overlay.updateIfAnimating(false);
    expect(spy).not.toHaveBeenCalled();

    // 动画帧：门闩为 true → 触发一次重算
    overlay.updateIfAnimating(true);
    expect(spy).toHaveBeenCalledTimes(1);

    // 动画确实带动包围框：移动选中对象后，只有动画帧才让包围框跟随
    railing.object?.position.set(10, 0, 0);
    overlay.updateIfAnimating(false);
    expect(box.position.x).toBeCloseTo(1.5, 1);
    overlay.updateIfAnimating(true);
    expect(box.position.x).toBeCloseTo(11.5, 1);
    spy.mockRestore();
  });

  it('墙 / 楼板 / 支柱选中时同样生成包围框', () => {
    const walls = useSceneStore.getState().addWallChain(
      [
        { x: 0, z: 0 },
        { x: 4, z: 0 },
      ],
      false,
    );
    useEditorStore.getState().setSelection({ kind: 'wall', id: walls[0].id });
    overlay.update();
    expect(selectionBoxOf(scene)?.visible).toBe(true);

    const slab = useSceneStore.getState().addSlab([
      { x: 0, z: 0 },
      { x: 4, z: 0 },
      { x: 4, z: 4 },
      { x: 0, z: 4 },
    ]);
    useEditorStore.getState().setSelection({ kind: 'slab', id: slab.id });
    overlay.update();
    expect(selectionBoxOf(scene)?.visible).toBe(true);

    const pillar = useSceneStore.getState().addPillar({ x: 1, z: 1 });
    useEditorStore.getState().setSelection({ kind: 'pillar', id: pillar.id });
    overlay.update();
    const box = selectionBoxOf(scene);
    expect(box?.visible).toBe(true);
    expect(box?.scale.x).toBeGreaterThan(0);
  });
});
