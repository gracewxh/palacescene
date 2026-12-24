/**
 * 古建门窗开合（运行时状态 + 铰链动画）单测：
 * - 目标夹取 0..1、逐帧插值（与城市门窗同口径 dt*10）；
 * - 开启方向：向屋里（朝柱网中心）转 90°、左右对称；
 * - 古建重建后按 decor id 恢复姿态；碰撞放行判定。
 */
import { afterEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { DEFAULT_BDATA } from './core/spec';
import { makeDecorItem } from './decor';
import { buildDecorations } from './scene/builders/decor';
import { buildingStageRegistry } from './buildingStageRegistry';
import {
  BUILDING_OPENING_MAX_ANGLE,
  animateBuildingOpenings,
  getBuildingOpeningOpenTarget,
  isOpenBuildingOpeningObject,
  resetBuildingOpenings,
  setBuildingOpeningTarget,
} from './buildingOpenings';

const NET_X = [-2.64, 0, 2.64];
const NET_Y = [-1.8, 0, 1.8];
const BAY = '1/0#2/0';

interface OpeningMeta {
  id: string;
  kind: 'door' | 'window';
  sign: number;
  axis?: 'x' | 'y';
  maxAngle: number;
}

function makeBuildingRoot(item: ReturnType<typeof makeDecorItem>): THREE.Group {
  const root = new THREE.Group();
  root.name = 'building.opening.test';
  root.add(
    buildDecorations({ b: DEFAULT_BDATA, netX: NET_X, netY: NET_Y, items: [item] }),
  );
  root.updateMatrixWorld(true);
  return root;
}

function findOpeningNodes(root: THREE.Object3D, id: string): THREE.Object3D[] {
  const out: THREE.Object3D[] = [];
  root.traverse((obj) => {
    const meta = obj.userData.opening as OpeningMeta | undefined;
    if (meta !== undefined && meta.id === id) out.push(obj);
  });
  return out;
}

const registered: Array<{ id: number; root: THREE.Object3D }> = [];

function register(id: number, root: THREE.Object3D): void {
  buildingStageRegistry.registerRoot(id, root);
  registered.push({ id, root });
}

afterEach(() => {
  for (const { id, root } of registered.splice(0)) {
    buildingStageRegistry.unregisterRoot(id, root);
  }
  resetBuildingOpenings();
});

describe('古建门窗开合状态与动画', () => {
  it('setBuildingOpeningTarget 夹取 0..1；animateBuildingOpenings 逐帧向目标收敛', () => {
    const item = makeDecorItem('geshan', BAY);
    const root = makeBuildingRoot(item);
    register(1201, root);
    const pivots = findOpeningNodes(root, item.id);
    expect(pivots.length).toBe(4); // 默认 4 扇隔扇门
    const pivot = pivots[0];
    const meta = pivot.userData.opening as OpeningMeta;
    expect(meta.kind).toBe('door');

    expect(getBuildingOpeningOpenTarget(item.id)).toBe(0);
    expect(setBuildingOpeningTarget(item.id, 5)).toBe(true);
    expect(getBuildingOpeningOpenTarget(item.id)).toBe(1);
    // 非法 dt 不动
    expect(animateBuildingOpenings(0)).toBe(false);
    expect(animateBuildingOpenings(-1)).toBe(false);
    expect(animateBuildingOpenings(Number.NaN)).toBe(false);

    // dt=0.05 → step=0.5：半开
    expect(animateBuildingOpenings(0.05)).toBe(true);
    expect(pivot.rotation.y).toBeCloseTo(meta.sign * 0.5 * BUILDING_OPENING_MAX_ANGLE, 6);
    // 再一步全开
    expect(animateBuildingOpenings(0.05)).toBe(true);
    expect(pivot.rotation.y).toBeCloseTo(meta.sign * BUILDING_OPENING_MAX_ANGLE, 6);
    // 已到目标不再报变化
    expect(animateBuildingOpenings(0.05)).toBe(false);

    // 关闭：夹到 0，逐帧收敛
    expect(setBuildingOpeningTarget(item.id, -3)).toBe(true);
    expect(getBuildingOpeningOpenTarget(item.id)).toBe(0);
    expect(animateBuildingOpenings(0.05)).toBe(true);
    expect(pivot.rotation.y).toBeCloseTo(meta.sign * 0.5 * BUILDING_OPENING_MAX_ANGLE, 6);
    animateBuildingOpenings(0.05);
    expect(pivot.rotation.y).toBeCloseTo(0, 6);

    // 非法 target → 归零
    setBuildingOpeningTarget(item.id, 1);
    expect(setBuildingOpeningTarget(item.id, Number.NaN)).toBe(true);
    expect(getBuildingOpeningOpenTarget(item.id)).toBe(0);
    // 不存在的 decor id
    expect(setBuildingOpeningTarget('decor.main.maindoor.9/9#10/9', 1)).toBe(false);
  });

  it('开启方向：门扇向屋里（朝柱网中心）转 90°，左右两扇对称', () => {
    const item = makeDecorItem('maindoor', BAY);
    const root = makeBuildingRoot(item);
    register(1202, root);
    const leaf0 = root.getObjectByName('门扇.0') as THREE.Mesh;
    const leaf1 = root.getObjectByName('门扇.1') as THREE.Mesh;
    const decor = root.getObjectByName('decorations')!.children[0] as THREE.Group;
    const before0 = leaf0.getWorldPosition(new THREE.Vector3());
    const before1 = leaf1.getWorldPosition(new THREE.Vector3());

    expect(setBuildingOpeningTarget(item.id, 1)).toBe(true);
    expect(animateBuildingOpenings(0.1)).toBe(true); // step=1 一步全开
    root.updateMatrixWorld(true);
    const after0 = leaf0.getWorldPosition(new THREE.Vector3());
    const after1 = leaf1.getWorldPosition(new THREE.Vector3());

    // 南向开间外面朝南 = 世界 -Z、屋里朝北 = 世界 +Z：打开后门扇中心向屋里（北）偏进
    expect(after0.z).toBeGreaterThan(before0.z);
    expect(after1.z).toBeGreaterThan(before1.z);
    // 左右对称：z 相同、x 关于开间中心互反
    expect(after0.z).toBeCloseTo(after1.z, 6);
    expect(after0.x - decor.position.x).toBeCloseTo(-(after1.x - decor.position.x), 6);

    // 每扇转角 = 符号 × 90°
    for (const leaf of [leaf0, leaf1]) {
      const pivot = leaf.parent as THREE.Object3D;
      const meta = pivot.userData.opening as OpeningMeta;
      expect(Math.abs(pivot.rotation.y)).toBeCloseTo(Math.PI / 2, 6);
      expect(Math.sign(pivot.rotation.y)).toBe(meta.sign);
    }
  });

  it('隔扇窗：窗扇标 windowId，可开合；碰撞放行按开合目标判定', () => {
    const item = makeDecorItem('window', BAY);
    const root = makeBuildingRoot(item);
    register(1203, root);
    const pivots = findOpeningNodes(root, item.id);
    expect(pivots.length).toBe(4);
    for (const p of pivots) {
      expect(p.userData.windowId).toBe(item.id);
      expect(p.userData.doorId).toBeUndefined();
      expect((p.userData.opening as OpeningMeta).kind).toBe('window');
    }
    const leaf = root.getObjectByName('隔扇.边梃.左.0') as THREE.Mesh;
    const unrelated = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));

    expect(isOpenBuildingOpeningObject(leaf)).toBe(false);
    expect(isOpenBuildingOpeningObject(unrelated)).toBe(false);
    setBuildingOpeningTarget(item.id, 1);
    expect(isOpenBuildingOpeningObject(leaf)).toBe(true);
    // 刚点关闭（目标为 0）就恢复挡人，不等动画播完
    setBuildingOpeningTarget(item.id, 0);
    expect(isOpenBuildingOpeningObject(leaf)).toBe(false);
  });

  it('支摘窗：上扇绕顶边向外支起 30°（rotation.x），下扇固定无交互', () => {
    const item = makeDecorItem('flipwindow', BAY);
    const root = makeBuildingRoot(item);
    register(1205, root);
    const pivots = findOpeningNodes(root, item.id);
    expect(pivots).toHaveLength(2); // 只有左右两片上扇（支窗）
    for (const p of pivots) {
      expect(p.userData.windowId).toBe(item.id);
      const meta = p.userData.opening as OpeningMeta;
      expect(meta.kind).toBe('window');
      expect(meta.axis).toBe('x');
      expect(meta.sign).toBe(-1);
      expect(meta.maxAngle).toBeCloseTo(Math.PI / 6, 6);
    }
    // 下扇（摘窗）为静态几何：不在开合句柄里，有独立组名
    const decor = root.getObjectByName('decorations')!.children[0] as THREE.Group;
    expect(decor.getObjectByName('支摘窗.下扇.RD')).toBeDefined();
    expect(decor.getObjectByName('支摘窗.下扇.LD')).toBeDefined();

    const sash = pivots[0];
    const leaf = sash.children.find((c) => c.name.startsWith('棂心')) as THREE.Mesh;
    expect(leaf).toBeDefined();
    root.updateMatrixWorld(true);
    const pivotPos = sash.getWorldPosition(new THREE.Vector3());
    const before = leaf.getWorldPosition(new THREE.Vector3());
    // 铰链在顶边：关闭时棂心在 pivot 下方
    expect(before.y).toBeLessThan(pivotPos.y);

    expect(setBuildingOpeningTarget(item.id, 1)).toBe(true);
    expect(animateBuildingOpenings(0.05)).toBe(true); // 半开 15°
    expect(sash.rotation.x).toBeCloseTo(-Math.PI / 12, 6);
    animateBuildingOpenings(0.05);
    expect(sash.rotation.x).toBeCloseTo(-Math.PI / 6, 6);
    // 左右两片上扇同步开合
    expect(pivots[1].rotation.x).toBeCloseTo(-Math.PI / 6, 6);
    root.updateMatrixWorld(true);
    const after = leaf.getWorldPosition(new THREE.Vector3());
    // 南向开间屋外 = 世界 -Z：下缘向外摆出、同时抬起；顶边 pivot 不动
    expect(after.z).toBeLessThan(before.z);
    expect(after.y).toBeGreaterThan(before.y);
    expect(sash.getWorldPosition(new THREE.Vector3()).y).toBeCloseTo(pivotPos.y, 6);
    // 开合目标为开时放行碰撞
    expect(isOpenBuildingOpeningObject(leaf)).toBe(true);
    setBuildingOpeningTarget(item.id, 0);
    expect(isOpenBuildingOpeningObject(leaf)).toBe(false);
    for (let i = 0; i < 3; i++) animateBuildingOpenings(0.05);
    expect(sash.rotation.x).toBeCloseTo(0, 6);
  });

  it('古建重建后按 decor id 恢复当前开合姿态', () => {
    const item = makeDecorItem('maindoor', BAY);
    const first = makeBuildingRoot(item);
    register(1204, first);
    expect(setBuildingOpeningTarget(item.id, 1)).toBe(true);
    expect(animateBuildingOpenings(0.1)).toBe(true);
    const oldPivot = findOpeningNodes(first, item.id)[0];
    const sign = (oldPivot.userData.opening as OpeningMeta).sign;
    expect(oldPivot.rotation.y).toBeCloseTo(sign * BUILDING_OPENING_MAX_ANGLE, 6);

    // 模拟 BuildingOverlay：注销旧根 → 注册重建的新根
    buildingStageRegistry.unregisterRoot(1204, first);
    registered.splice(
      registered.findIndex((entry) => entry.root === first),
      1,
    );
    const second = makeBuildingRoot(item);
    register(1204, second);
    const newPivot = findOpeningNodes(second, item.id)[0];
    // 刷新句柄（无动画变化也返回 false），新扇立即套用当前 open 姿态
    expect(animateBuildingOpenings(0.05)).toBe(false);
    expect(newPivot.rotation.y).toBeCloseTo(sign * BUILDING_OPENING_MAX_ANGLE, 6);
  });
});
