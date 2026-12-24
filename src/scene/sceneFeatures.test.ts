/**
 * 第 7 步场景层功能测试（node 环境，直接驱动 sceneStore）：
 * - 城市场景自动对位 fitCityToPlot、导入基准 / 变换累加 / 同名沿用 / 异名重置 / 移除提示；
 * - 门窗开合目标 + 每帧插值动画；
 * - 沿墙复制门窗（保留参数、法式门强制玻璃门芯、空间不足返回 null）；
 * - 读档缺失本地模型检测（missingFiles / missingPromptVisible）与补选恢复（applyRecoveredModels / dismiss）。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  CITY_FIT_MAX,
  CITY_FIT_MIN,
  CITY_FIT_SIZE,
  fitCityToPlot,
  useSceneStore,
} from './sceneStore';
import { useEditorStore } from '../store/useEditorStore';
import { useUiStore } from '../ui/uiStore';
import { createEmptyScene } from '../serializer/serializer';
import type { SceneData } from '../types';

function resetUi(): void {
  useUiStore.setState({
    toast: null,
    contextMenu: null,
    confirmState: null,
    activeCategory: null,
    walkLocked: false,
    interactPrompt: null,
  });
}

/** 生成一个包围盒尺寸为 size 的城市场景根节点（几何体以原点为中心） */
function makeCityGroup(size: [number, number, number]): THREE.Group {
  const group = new THREE.Group();
  const mesh = new THREE.Mesh(
    new THREE.BoxGeometry(size[0], size[1], size[2]),
    new THREE.MeshStandardMaterial(),
  );
  group.add(mesh);
  return group;
}

function boxOf(root: THREE.Object3D): {
  size: THREE.Vector3;
  min: THREE.Vector3;
  center: THREE.Vector3;
} {
  root.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(root);
  return {
    size: box.getSize(new THREE.Vector3()),
    min: box.min.clone(),
    center: box.getCenter(new THREE.Vector3()),
  };
}

/** 带真实几何的模型模板（clone 后可断言 name / userData） */
function makeModelTemplate(name: string): THREE.Group {
  const group = new THREE.Group();
  group.name = name;
  group.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial()));
  group.userData.template = name;
  return group;
}

/** 含缺失本地模型的读档数据：默认名占位不算缺失，非默认且未注册的都算 */
function createMissingData(): SceneData {
  const data = createEmptyScene('缺模型的别墅');
  data.trees = [
    { level: 1, x: 7, z: 7, fileName: '' }, // 默认名 → 内置占位，不算缺失
    { level: 1, x: 3, z: 4, fileName: '松树.glb' },
  ];
  data.flora = [
    { type: 'grass', x: 1, y: 0, z: 1, ry: 0, s: 1, level: 1, fileName: '' },
    { type: 'flower', x: -2, y: 0.1, z: 2, ry: 0.7, s: 1.4, level: 1, fileName: '花.glb' },
  ];
  data.items = [
    { level: 1, x: -3, z: 0, ry: 0, y: 0, scale: 1, fileName: '' },
    { level: 1, x: 4, z: 5, ry: 0.3, y: 0.5, scale: 1.5, fileName: '椅子.glb' },
  ];
  data.city = { fileName: '城市.glb', transform: { scale: 2, x: 1, y: 0.5, z: -3 } };
  return data;
}

describe('sceneStore 第 7 步功能', () => {
  beforeEach(() => {
    // models 是会话级模型模板缓存（不随读档清空），测试间显式重置保证隔离
    useSceneStore.setState({ models: {} });
    useSceneStore.getState().attach(new THREE.Scene());
    useSceneStore.getState().restoreFromData(createEmptyScene('测试场景'));
    resetUi();
  });

  afterEach(() => {
    useSceneStore.getState().detach();
    resetUi();
  });

  describe('城市场景自动对位 fitCityToPlot', () => {
    it('尺寸在常见范围内的城市保持原样，不做任何改动', () => {
      const city = makeCityGroup([50, 20, 40]);
      const before = boxOf(city);
      expect(fitCityToPlot(city, 0)).toBe(false);
      expect(city.scale.toArray()).toEqual([1, 1, 1]);
      expect(city.position.toArray()).toEqual([0, 0, 0]);
      const after = boxOf(city);
      expect(after.size.x).toBeCloseTo(before.size.x, 5);
    });

    it('空对象 / 尺寸近零不处理', () => {
      expect(fitCityToPlot(new THREE.Group(), 0)).toBe(false);
      const flat = makeCityGroup([0.00005, 0.00005, 0.00005]);
      expect(fitCityToPlot(flat, 0)).toBe(false);
    });

    it('超大模型等比缩放到约 150m、水平居中并落到地面上', () => {
      expect([CITY_FIT_MIN, CITY_FIT_MAX, CITY_FIT_SIZE]).toEqual([6, 400, 150]);
      const city = makeCityGroup([1000, 100, 1000]);
      city.position.set(300, 50, -200);
      expect(fitCityToPlot(city, 0)).toBe(true);

      const after = boxOf(city);
      expect(Math.max(after.size.x, after.size.z, after.size.y)).toBeCloseTo(CITY_FIT_SIZE, 3);
      expect(after.size.x).toBeCloseTo(150, 3);
      expect(after.center.x).toBeCloseTo(0, 4);
      expect(after.center.z).toBeCloseTo(0, 4);
      // 原版：底面贴到 max(groundY, 0.02)
      expect(after.min.y).toBeCloseTo(0.02, 4);
      expect(city.scale.x).toBeCloseTo(0.15, 5);
    });

    it('过小模型放大约 150m，底面按地形高度对齐', () => {
      const city = makeCityGroup([3, 1.5, 2]);
      expect(fitCityToPlot(city, 1.5)).toBe(true);
      const after = boxOf(city);
      expect(after.size.x).toBeCloseTo(150, 3);
      expect(after.size.z).toBeCloseTo(100, 3);
      expect(after.size.y).toBeCloseTo(75, 3);
      expect(after.center.x).toBeCloseTo(0, 4);
      expect(after.center.z).toBeCloseTo(0, 4);
      expect(after.min.y).toBeCloseTo(1.5, 4);
    });
  });

  describe('importCityModel / updateCityTransform / removeCity', () => {
    it('导入：对位 + 记录基准 + 关闭投影 + 提示自动缩放', () => {
      const city = makeCityGroup([1000, 20, 1000]);
      const store = useSceneStore.getState();
      store.importCityModel('城市.glb', city);

      const state = useSceneStore.getState();
      expect(state.cityObject).toBe(city);
      expect(city.name).toBe('city-root');
      expect(state.attachedScene?.children).toContain(city);
      expect(state.meta.city).toEqual({
        fileName: '城市.glb',
        transform: { scale: 1, x: 0, y: 0, z: 0 },
      });
      // 基准缓存：导入对位后的 position / scale
      expect(city.userData.baseScale).toBeCloseTo(0.15, 5);
      expect(city.userData.basePosition).toBeInstanceOf(THREE.Vector3);
      expect(city.userData.autoFitted).toBe(true);
      expect(city.userData.cityKind).toBe('model');
      // 城市体量太大：不投影只接收阴影
      city.traverse((child) => {
        if (child instanceof THREE.Mesh) {
          expect(child.castShadow).toBe(false);
          expect(child.receiveShadow).toBe(true);
        }
      });
      const after = boxOf(city);
      expect(after.min.y).toBeCloseTo(0.02, 4);
      expect(after.center.x).toBeCloseTo(0, 4);
      expect(useUiStore.getState().toast?.message).toContain('已自动缩放到约 150m');
    });

    it('变换面板：位移 / 缩放叠加在基准之上（相对偏移而非绝对值）', () => {
      const city = makeCityGroup([1000, 20, 1000]);
      useSceneStore.getState().importCityModel('城市.glb', city);
      const basePos = (city.userData.basePosition as THREE.Vector3).clone();
      const baseScale = city.userData.baseScale as number;

      useSceneStore.getState().updateCityTransform({ x: 5, y: 1, scale: 2 });
      const state = useSceneStore.getState();
      expect(state.meta.city?.transform).toEqual({ scale: 2, x: 5, y: 1, z: 0 });
      expect(city.position.x).toBeCloseTo(basePos.x + 5, 6);
      expect(city.position.y).toBeCloseTo(basePos.y + 1, 6);
      expect(city.position.z).toBeCloseTo(basePos.z, 6);
      expect(city.scale.x).toBeCloseTo(baseScale * 2, 6);

      // 再调 Z 偏移不影响已设的 X / Y
      useSceneStore.getState().updateCityTransform({ z: -3 });
      expect(state.meta.city).toBeDefined();
      expect(useSceneStore.getState().meta.city?.transform).toEqual({
        scale: 2,
        x: 5,
        y: 1,
        z: -3,
      });
      expect(city.position.z).toBeCloseTo(basePos.z - 3, 6);
      // 缩放被夹到城市缩放上下限（0.1 ~ 5）
      useSceneStore.getState().updateCityTransform({ scale: 99 });
      expect(useSceneStore.getState().meta.city?.transform.scale).toBe(5);
    });

    it('同名重新导入沿用已保存变换；换文件名导入重置变换且正常尺寸不弹自动缩放提示', () => {
      const first = makeCityGroup([1000, 20, 1000]);
      useSceneStore.getState().importCityModel('城市.glb', first);
      useSceneStore.getState().updateCityTransform({ x: 5, y: 1, scale: 2 });

      // 同名（补选恢复 / 重新导入）：沿用 meta.city.transform
      const second = makeCityGroup([1000, 20, 1000]);
      useSceneStore.getState().importCityModel('城市.glb', second);
      expect(first.parent).toBeNull();
      expect(useSceneStore.getState().cityObject).toBe(second);
      expect(second.scale.x).toBeCloseTo(0.15 * 2, 4);
      const base2 = second.userData.basePosition as THREE.Vector3;
      expect(second.position.x).toBeCloseTo(base2.x + 5, 5);
      expect(second.position.y).toBeCloseTo(base2.y + 1, 5);

      // 不同文件名：尺寸正常 → 不自动对位、不弹提示、变换回到默认
      useUiStore.setState({ toast: null });
      const third = makeCityGroup([50, 10, 50]);
      useSceneStore.getState().importCityModel('城市-新版.glb', third);
      expect(useUiStore.getState().toast).toBeNull();
      expect(useSceneStore.getState().meta.city).toEqual({
        fileName: '城市-新版.glb',
        transform: { scale: 1, x: 0, y: 0, z: 0 },
      });
      expect(third.scale.x).toBeCloseTo(1, 6);
      expect(third.position.toArray().map((v) => Number(v.toFixed(6)))).toEqual([0, 0, 0]);
    });

    it('updateCityTransform 在没有城市时静默忽略', () => {
      useSceneStore.getState().updateCityTransform({ x: 1 });
      expect(useSceneStore.getState().meta.city).toBeNull();
    });

    it('removeCity：从场景移除并清空元数据，提示「城市场景已移除」', () => {
      const city = makeCityGroup([50, 10, 50]);
      useSceneStore.getState().importCityModel('城市.glb', city);
      useSceneStore.getState().removeCity();
      const state = useSceneStore.getState();
      expect(state.cityObject).toBeNull();
      expect(state.meta.city).toBeNull();
      expect(city.parent).toBeNull();
      expect(useUiStore.getState().toast?.message).toBe('城市场景已移除');
    });
  });

  describe('门窗开合目标与插值动画', () => {
    function addWall(len: number, z = 0): number {
      const [wall] = useSceneStore.getState().addWallChain(
        [
          { x: 0, z },
          { x: len, z },
        ],
        false,
      );
      return wall.id;
    }

    it('setOpeningOpenTarget 夹取 0..1；animateOpenings 逐帧向目标收敛（窗）', () => {
      const wallId = addWall(8);
      const win = useSceneStore.getState().placeWindowOnWall(wallId, 2, { width: 1.5 });
      if (!win) throw new Error('窗户放置失败');
      const store = useSceneStore.getState();

      expect(store.setOpeningOpenTarget('window', win.id, 5)).toBe(true);
      expect(win.openTarget).toBe(1);
      expect(store.animateOpenings(0.05)).toBe(true);
      expect(win.open).toBeCloseTo(0.5, 6);
      expect(store.animateOpenings(0.05)).toBe(true);
      expect(win.open).toBeCloseTo(1, 6);
      // 已到目标：不再报变化
      expect(store.animateOpenings(0.05)).toBe(false);
      expect(win.open).toBe(1);

      // 关闭：夹到 0，逐帧收敛
      expect(store.setOpeningOpenTarget('window', win.id, -3)).toBe(true);
      expect(win.openTarget).toBe(0);
      store.animateOpenings(0.05);
      expect(win.open).toBeCloseTo(0.5, 6);
      store.animateOpenings(0.05);
      expect(win.open).toBeCloseTo(0, 6);

      // 非法 target → 归零；非法 dt → 不动
      expect(store.setOpeningOpenTarget('window', win.id, Number.NaN)).toBe(true);
      expect(win.openTarget).toBe(0);
      expect(store.animateOpenings(0)).toBe(false);
      expect(store.animateOpenings(-1)).toBe(false);
      expect(store.animateOpenings(Number.NaN)).toBe(false);
      // 不存在的洞口
      expect(store.setOpeningOpenTarget('window', 99999, 1)).toBe(false);
      expect(store.setOpeningOpenTarget('door', 99999, 1)).toBe(false);
    });

    it('门同样支持开合目标与动画；Esc 关门等逻辑可复用', () => {
      const wallId = addWall(8);
      const door = useSceneStore.getState().placeDoorOnWall(wallId, 1, { width: 0.9 });
      if (!door) throw new Error('门放置失败');
      const store = useSceneStore.getState();
      expect(store.setOpeningOpenTarget('door', door.id, 1)).toBe(true);
      expect(door.openTarget).toBe(1);
      store.animateOpenings(0.1); // step = min(1, 1) = 1 → 一步到位
      expect(door.open).toBeCloseTo(1, 6);
      expect(store.animateOpenings(0.1)).toBe(false);
    });
  });

  describe('沿墙复制门窗 copyOpening', () => {
    it('窗户：右移 width+0.2，复制尺寸 / 样式 / 开向 / 颜色 / 开合状态', () => {
      const [wall] = useSceneStore.getState().addWallChain(
        [
          { x: 0, z: 0 },
          { x: 8, z: 0 },
        ],
        false,
      );
      const store = useSceneStore.getState();
      const src = store.placeWindowOnWall(wall.id, 2, {
        width: 1.5,
        height: 1.3,
        sill: 1.0,
        type: 'fixed',
        style: 'grid',
        flip: true,
        open: 0,
        userFrameColor: 0x112233,
        userSashColor: 0x445566,
      });
      if (!src) throw new Error('源窗户放置失败');
      store.setOpeningOpenTarget('window', src.id, 1);
      store.animateOpenings(0.1);
      expect(src.open).toBe(1);

      const newId = store.copyOpening('window', src.id);
      expect(newId).not.toBeNull();
      expect(newId).not.toBe(src.id);
      const wallNow = useSceneStore.getState().walls[0];
      expect(wallNow.windows).toHaveLength(2);
      const copy = wallNow.windows.find((w) => w.id === newId);
      if (!copy) throw new Error('复制窗户未找到');
      expect(copy.u).toBeCloseTo(2 + 1.5 + 0.2, 6);
      expect(copy.width).toBe(1.5);
      expect(copy.height).toBe(1.3);
      expect(copy.sill).toBe(1.0);
      expect(copy.type).toBe('fixed');
      expect(copy.style).toBe('grid');
      expect(copy.flip).toBe(true);
      expect(copy.open).toBe(1);
      expect(copy.openTarget).toBe(1);
      expect(copy.userFrameColor).toBe(0x112233);
      expect(copy.userSashColor).toBe(0x445566);
      expect(copy.object).not.toBeNull();
    });

    it('空间不足（超出墙长）返回 null，不新增洞口；未知 id 返回 null', () => {
      const [wall] = useSceneStore.getState().addWallChain(
        [
          { x: 0, z: 0 },
          { x: 4, z: 0 },
        ],
        false,
      );
      const store = useSceneStore.getState();
      const win = store.placeWindowOnWall(wall.id, 3, { width: 1.5 });
      if (!win) throw new Error('源窗户放置失败');
      expect(win.u).toBeCloseTo(3, 6);
      expect(store.copyOpening('window', win.id)).toBeNull();
      expect(useSceneStore.getState().walls[0].windows).toHaveLength(1);
      expect(store.copyOpening('window', 99999)).toBeNull();
      expect(store.copyOpening('door', 99999)).toBeNull();
    });

    it('门：复制位置 / 尺寸 / 类型 / 样式 / 开合 / 门板色；法式门强制玻璃门芯', () => {
      const [wall] = useSceneStore.getState().addWallChain(
        [
          { x: 0, z: 0 },
          { x: 8, z: 0 },
        ],
        false,
      );
      const store = useSceneStore.getState();
      const src = store.placeDoorOnWall(wall.id, 1, {
        width: 1.0,
        height: 2.0,
        type: 'french',
        style: 'panel',
        flip: true,
        open: 0,
        userPanelColor: 0x778899,
      });
      if (!src) throw new Error('源门放置失败');
      store.setOpeningOpenTarget('door', src.id, 1);
      store.animateOpenings(0.1);
      expect(src.open).toBe(1);

      const newId = store.copyOpening('door', src.id);
      expect(newId).not.toBeNull();
      const wallNow = useSceneStore.getState().walls[0];
      expect(wallNow.doors).toHaveLength(2);
      const copy = wallNow.doors.find((d) => d.id === newId);
      if (!copy) throw new Error('复制门未找到');
      expect(copy.u).toBeCloseTo(1 + 1.0 + 0.2, 6);
      expect(copy.width).toBe(1.0);
      expect(copy.height).toBe(2.0);
      expect(copy.type).toBe('french');
      expect(copy.style).toBe('glass');
      expect(copy.flip).toBe(true);
      expect(copy.open).toBe(1);
      expect(copy.openTarget).toBe(1);
      expect(copy.userPanelColor).toBe(0x778899);
      expect(copy.object).not.toBeNull();
    });
  });

  describe('缺失本地模型：读档检测与补选恢复', () => {
    it('restoreFromData 统计缺失清单：默认名不算，非默认未注册按 树→花草→家具→城市 去重排序', () => {
      useSceneStore.getState().restoreFromData(createMissingData());
      const state = useSceneStore.getState();
      expect(state.missingFiles).toEqual(['松树.glb', '花.glb', '椅子.glb', '城市.glb']);
      expect(state.missingPromptVisible).toBe(true);
      // 没有模型的实体先显示占位低模
      expect(state.trees.map((t) => t.object?.name)).toEqual(['fallback-tree', 'fallback-tree']);
      expect(state.flora.map((f) => f.object?.name)).toEqual(['fallback-grass', 'fallback-flower']);
      expect(state.items.map((it) => it.object?.name)).toEqual(['fallback-item', 'fallback-item']);
      expect(state.cityObject).toBeNull();
      expect(state.meta.city?.fileName).toBe('城市.glb');
    });

    it('只含默认模型的场景：无缺失清单、不弹浮层', () => {
      const data = createEmptyScene('只有默认模型');
      data.trees = [{ level: 1, x: 1, z: 1, fileName: '' }];
      data.flora = [{ type: 'grass', x: 0, y: 0, z: 0, ry: 0, s: 1, level: 1, fileName: '' }];
      data.items = [{ level: 1, x: 0, z: 0, ry: 0, y: 0, scale: 1, fileName: '' }];
      useSceneStore.getState().restoreFromData(data);
      const state = useSceneStore.getState();
      expect(state.missingFiles).toEqual([]);
      expect(state.missingPromptVisible).toBe(false);
    });

    it('dismissMissingPrompt 关闭浮层但保留缺失清单', () => {
      useSceneStore.getState().restoreFromData(createMissingData());
      const state = useSceneStore.getState();
      expect(state.missingPromptVisible).toBe(true);
      state.dismissMissingPrompt();
      expect(useSceneStore.getState().missingPromptVisible).toBe(false);
      expect(useSceneStore.getState().missingFiles).toHaveLength(4);
      // 重复调用无副作用
      useSceneStore.getState().dismissMissingPrompt();
      expect(useSceneStore.getState().missingPromptVisible).toBe(false);
    });

    it('applyRecoveredModels：文件名对不上返回 0，清单与浮层不变', () => {
      useSceneStore.getState().restoreFromData(createMissingData());
      const updated = useSceneStore
        .getState()
        .applyRecoveredModels([{ fileName: '无关模型.glb', object: makeModelTemplate('无关') }]);
      expect(updated).toBe(0);
      const state = useSceneStore.getState();
      expect(state.missingFiles).toEqual(['松树.glb', '花.glb', '椅子.glb', '城市.glb']);
      expect(state.missingPromptVisible).toBe(true);
      expect(state.trees[1].object?.name).toBe('fallback-tree');
      expect(state.applyRecoveredModels([])).toBe(0);
    });

    it('applyRecoveredModels：全部对上 → 替换占位模型并保留位姿，恢复城市沿用变换，清空清单并关浮层', () => {
      useSceneStore.getState().restoreFromData(createMissingData());
      const before = useSceneStore.getState();
      const oldTree = before.trees[1].object as THREE.Object3D;
      const oldFlower = before.flora[1].object as THREE.Object3D;
      const oldItem = before.items[1].object as THREE.Object3D;
      const defaultTreeObj = before.trees[0].object;
      const defaultItemObj = before.items[0].object;

      const treeTpl = makeModelTemplate('松树');
      const flowerTpl = makeModelTemplate('花');
      const itemTpl = makeModelTemplate('椅子');
      const cityObj = makeCityGroup([20, 6, 20]);

      const updated = useSceneStore.getState().applyRecoveredModels([
        { fileName: '松树.glb', object: treeTpl },
        { fileName: '花.glb', object: flowerTpl },
        { fileName: '椅子.glb', object: itemTpl },
        { fileName: '城市.glb', object: cityObj },
      ]);
      expect(updated).toBe(4);

      const state = useSceneStore.getState();
      expect(state.missingFiles).toEqual([]);
      expect(state.missingPromptVisible).toBe(false);

      // 模型模板已登记
      expect(state.models['松树.glb']).toBe(treeTpl);
      expect(state.models['花.glb']).toBe(flowerTpl);
      expect(state.models['椅子.glb']).toBe(itemTpl);
      expect(state.models['城市.glb']).toBe(cityObj);

      // 树：替换占位，保持 x / z / 层级，挂到 trees 组
      const tree = state.trees[1];
      const newTree = tree.object as THREE.Object3D;
      expect(newTree).not.toBe(oldTree);
      expect(newTree.name).toBe('松树');
      expect(newTree.userData.fromModel).toBe(true);
      expect(newTree.userData.treeId).toBe(tree.id);
      expect(newTree.position.x).toBeCloseTo(3, 6);
      expect(newTree.position.z).toBeCloseTo(4, 6);
      expect(newTree.position.y).toBeCloseTo(0, 6);
      expect(state.groups?.trees.children).toContain(newTree);
      expect(state.groups?.trees.children).not.toContain(oldTree);
      // 默认树仍保持内置占位（不在补选清单里）
      expect(state.trees[0].object).toBe(defaultTreeObj);
      expect(state.trees[0].object?.name).toBe('fallback-tree');

      // 花草：保持位置 / 朝向 / 大小 / 层级
      const flower = state.flora[1];
      const newFlower = flower.object as THREE.Object3D;
      expect(newFlower).not.toBe(oldFlower);
      expect(newFlower.name).toBe('花');
      expect(newFlower.userData.floraId).toBe(flower.id);
      expect(newFlower.position.x).toBeCloseTo(-2, 6);
      expect(newFlower.position.y).toBeCloseTo(0.1, 6);
      expect(newFlower.position.z).toBeCloseTo(2, 6);
      expect(newFlower.rotation.y).toBeCloseTo(0.7, 6);
      expect(newFlower.scale.x).toBeCloseTo(1.4, 6);
      expect(state.groups?.flora.children).toContain(newFlower);
      expect(state.groups?.flora.children).not.toContain(oldFlower);
      // 默认草保持占位
      expect(state.flora[0].object?.name).toBe('fallback-grass');

      // 家具：保持位姿 / 朝向 / 相对地面高度 / 缩放
      const item = state.items[1];
      const newItem = item.object as THREE.Object3D;
      expect(newItem).not.toBe(oldItem);
      expect(newItem.name).toBe('椅子');
      expect(newItem.userData.itemId).toBe(item.id);
      expect(newItem.position.x).toBeCloseTo(4, 6);
      expect(newItem.position.y).toBeCloseTo(0.5, 6);
      expect(newItem.position.z).toBeCloseTo(5, 6);
      expect(newItem.rotation.y).toBeCloseTo(0.3, 6);
      expect(newItem.scale.x).toBeCloseTo(1.5, 6);
      expect(state.groups?.items.children).toContain(newItem);
      expect(state.groups?.items.children).not.toContain(oldItem);
      expect(state.items[0].object).toBe(defaultItemObj);

      // 城市：重新加载进场景，沿用读档时记录的变换（scale 2 / x 1 / y 0.5 / z -3）
      expect(state.cityObject).toBe(cityObj);
      expect(state.attachedScene?.children).toContain(cityObj);
      expect(state.meta.city).toEqual({
        fileName: '城市.glb',
        transform: { scale: 2, x: 1, y: 0.5, z: -3 },
      });
      expect(cityObj.scale.x).toBeCloseTo(2, 6);
      expect(cityObj.position.x).toBeCloseTo(1, 6);
      expect(cityObj.position.y).toBeCloseTo(0.5, 6);
      expect(cityObj.position.z).toBeCloseTo(-3, 6);
    });

    it('applyRecoveredModels：只恢复部分模型时，剩余缺失清单保留、浮层关闭', () => {
      useSceneStore.getState().restoreFromData(createMissingData());
      const updated = useSceneStore
        .getState()
        .applyRecoveredModels([{ fileName: '松树.glb', object: makeModelTemplate('松树') }]);
      expect(updated).toBe(1);
      const state = useSceneStore.getState();
      expect(state.missingFiles).toEqual(['花.glb', '椅子.glb', '城市.glb']);
      expect(state.missingPromptVisible).toBe(false);
      expect(state.trees[1].object?.name).toBe('松树');
      expect(state.flora[1].object?.name).toBe('fallback-flower');
      expect(state.cityObject).toBeNull();

      // 再次补选剩余三个 → 全部恢复
      const again = state.applyRecoveredModels([
        { fileName: '花.glb', object: makeModelTemplate('花') },
        { fileName: '椅子.glb', object: makeModelTemplate('椅子') },
        { fileName: '城市.glb', object: makeCityGroup([20, 6, 20]) },
      ]);
      expect(again).toBe(3);
      expect(useSceneStore.getState().missingFiles).toEqual([]);
      expect(useSceneStore.getState().flora[1].object?.name).toBe('花');
      expect(useSceneStore.getState().items[1].object?.name).toBe('椅子');
      expect(useSceneStore.getState().cityObject).not.toBeNull();
    });

    it('补选界面返回后重新读档恢复未注册模型会再次提示', () => {
      useSceneStore.getState().restoreFromData(createMissingData());
      expect(useSceneStore.getState().missingPromptVisible).toBe(true);
      // 编辑器重置不影响提示
      useEditorStore.getState().setMode('edit');
      expect(useSceneStore.getState().missingPromptVisible).toBe(true);
    });
  });

  describe('墙体拐角自动闭合（斜接）', () => {
    /** 墙 mesh 的几何顶点里是否包含世界 (x, z) 平面上的该点 */
    function meshHasCorner(wall: { mesh: THREE.Object3D | null }, x: number, z: number): boolean {
      const mesh = wall.mesh;
      if (!(mesh instanceof THREE.Mesh)) throw new Error('墙 mesh 缺失');
      const pos = mesh.geometry.attributes.position;
      for (let i = 0; i < pos.count; i += 1) {
        if (Math.abs(pos.getX(i) - x) < 1e-4 && Math.abs(pos.getZ(i) - z) < 1e-4) return true;
      }
      return false;
    }

    it('分次建的两面直墙共享端点斜接闭合；删掉一面后拐角退回平头', () => {
      const st = useSceneStore.getState();
      const [first] = st.addWallChain(
        [
          { x: 6, z: 3 },
          { x: 9, z: 3 },
        ],
        false,
      );
      expect(first.id).toBeGreaterThan(0);
      // 第二面墙从已有墙端点 (9,3) 起笔 → 串联重建为 A→B + B→C 两段
      st.addWallChain(
        [
          { x: 9, z: 3 },
          { x: 9, z: 6 },
        ],
        false,
      );
      const walls = useSceneStore.getState().walls;
      expect(walls).toHaveLength(2);
      const horizontal = walls.find(
        (w) => Math.abs(w.a.z - 3) < 1e-6 && Math.abs(w.b.z - 3) < 1e-6,
      );
      const vertical = walls.find((w) => Math.abs(w.a.x - 9) < 1e-6 && Math.abs(w.b.x - 9) < 1e-6);
      if (!horizontal || !vertical) throw new Error('墙段识别失败');
      // 拐角 (9,3)：外角 (9.05, 2.95) / 内角 (8.95, 3.05) 两面墙几何都包含 → 闭合无缺口
      for (const wall of [horizontal, vertical]) {
        expect(meshHasCorner(wall, 9.05, 2.95)).toBe(true);
        expect(meshHasCorner(wall, 8.95, 3.05)).toBe(true);
      }
      // 远端仍为平头（不向外延伸半墙厚）
      expect(meshHasCorner(horizontal, 6, 3.05)).toBe(true);
      expect(meshHasCorner(vertical, 9.05, 6)).toBe(true);

      // 删掉竖直墙：水平墙在 (9,3) 不再有邻墙，端点恢复平头（不再出现 x=9.05）
      expect(useSceneStore.getState().deleteWall(vertical.id)).toBe(true);
      const after = useSceneStore.getState().walls;
      expect(after).toHaveLength(1);
      expect(meshHasCorner(after[0], 9.05, 2.95)).toBe(false);
      expect(meshHasCorner(after[0], 9, 3.05)).toBe(true);
    });

    it('矩形房间四角自动斜接闭合，读档重建后斜接保持', () => {
      const ring = [
        { x: 0, z: 0 },
        { x: 4, z: 0 },
        { x: 4, z: 3 },
        { x: 0, z: 3 },
      ];
      useSceneStore.getState().addWallChain(ring, true);
      const checkClosed = (): void => {
        const ws = useSceneStore.getState().walls;
        expect(ws).toHaveLength(4);
        // 4 个房间外角各被相邻两面墙的斜接四边形共用
        const outer: Array<[number, number]> = [
          [-0.05, -0.05],
          [4.05, -0.05],
          [4.05, 3.05],
          [-0.05, 3.05],
        ];
        for (const [x, z] of outer) {
          expect(ws.filter((w) => meshHasCorner(w, x, z))).toHaveLength(2);
        }
      };
      checkClosed();

      // 序列化 → 读档重建：按端点连通性重新成链，四角斜接保持
      const data = useSceneStore.getState().captureSceneData();
      useSceneStore.getState().restoreFromData(data);
      checkClosed();
    });
  });

  describe('楼梯自动裁剪楼板（洞口 + 收边）', () => {
    const room = [
      { x: 0, z: 0 },
      { x: 8, z: 0 },
      { x: 8, z: 8 },
      { x: 0, z: 8 },
    ];

    function trimGroupsOf(stair: { object: THREE.Object3D | null }): THREE.Object3D[] {
      return (stair.object?.children ?? []).filter((c) => c.name === 'stairHoleTrim');
    }

    function polyBounds(poly: { x: number; z: number }[]): {
      minX: number;
      maxX: number;
      minZ: number;
      maxZ: number;
    } {
      return {
        minX: Math.min(...poly.map((p) => p.x)),
        maxX: Math.max(...poly.map((p) => p.x)),
        minZ: Math.min(...poly.map((p) => p.z)),
        maxZ: Math.max(...poly.map((p) => p.z)),
      };
    }

    it('直跑楼梯切开本层天花板与上一层楼板并生成包边；删楼梯后补回', () => {
      const st = useSceneStore.getState();
      st.addWallChain(room, true);
      const slab1 = useSceneStore.getState().slabs[0];
      if (!slab1.ceilMesh || !slab1.floorMesh) throw new Error('楼板 mesh 缺失');
      const ceilBase = slab1.ceilMesh.geometry.attributes.position.count;
      const floorBase = slab1.floorMesh.geometry.attributes.position.count;
      expect(slab1.ceilHoles).toHaveLength(0);

      const stair = useSceneStore.getState().addStair({
        from: { x: 2, z: 7 },
        to: { x: 2, z: 3 },
        width: 1,
        steps: 13,
        level: 1,
      });
      // 本层天花板开洞（地板不切），三角形数增加
      expect(slab1.ceilHoles).toHaveLength(1);
      expect(slab1.ceilHoles[0].stairId).toBe(stair.id);
      expect(slab1.floorHoles).toHaveLength(0);
      expect(slab1.ceilMesh.geometry.attributes.position.count).toBeGreaterThan(ceilBase);
      expect(slab1.floorMesh.geometry.attributes.position.count).toBe(floorBase);
      // 收边挂在楼梯对象下，位于天花板平面 y = wallH - 0.03
      const trimCeil = trimGroupsOf(stair);
      expect(trimCeil).toHaveLength(1);
      expect(trimCeil[0].children).toHaveLength(4);
      expect(trimCeil[0].children[0].position.y).toBeCloseTo(2.5 - 0.03, 6);

      // 后补二层楼板：自动开洞口 + 生成楼板面收边
      const slab2 = useSceneStore.getState().addSlab(room, 2);
      if (!slab2.floorMesh) throw new Error('二层楼板 mesh 缺失');
      expect(slab2.floorHoles).toHaveLength(1);
      expect(slab2.floorHoles[0].stairId).toBe(stair.id);
      expect(slab2.ceilHoles).toHaveLength(0);
      expect(slab2.floorMesh.geometry.attributes.position.count).toBeGreaterThan(floorBase);
      expect(stair.holeTrims.size).toBe(2);
      expect(trimGroupsOf(stair)).toHaveLength(2);
      const trimYs = trimGroupsOf(stair)
        .map((g) => g.children[0].position.y)
        .sort((a, b) => a - b);
      expect(trimYs[0]).toBeCloseTo(2.5 - 0.03, 6);
      expect(trimYs[1]).toBeCloseTo(2.5 + 0.02, 6);

      // 删除楼梯：两块板的洞口与收边都清理，几何恢复成实心板
      expect(useSceneStore.getState().deleteEntity({ kind: 'stair', id: stair.id })).toBe(true);
      expect(useSceneStore.getState().slabs[0].ceilHoles).toHaveLength(0);
      expect(useSceneStore.getState().slabs[1].floorHoles).toHaveLength(0);
      expect(useSceneStore.getState().slabs[0].ceilMesh?.geometry.attributes.position.count).toBe(
        ceilBase,
      );
      expect(useSceneStore.getState().slabs[1].floorMesh?.geometry.attributes.position.count).toBe(
        floorBase,
      );
      expect(stair.holeTrims.size).toBe(0);
      expect(trimGroupsOf(stair)).toHaveLength(0);
      expect(useSceneStore.getState().stairs).toHaveLength(0);
    });

    it('改楼梯宽度 / 级数重算洞口；删楼板只移除这块板对应的收边', () => {
      useSceneStore.getState().addWallChain(room, true);
      const stair = useSceneStore.getState().addStair({
        from: { x: 2, z: 7 },
        to: { x: 2, z: 2 },
        width: 1,
        steps: 13,
        level: 1,
      });
      const slab1 = useSceneStore.getState().slabs[0];
      expect(slab1.ceilHoles).toHaveLength(1);
      expect(slab1.ceilHoles[0].polygon).toHaveLength(4);
      // 直跑沿 -z：两侧余量 0.04 → 宽 1.0 时 x ∈ [1.46, 2.54]
      const first = polyBounds(slab1.ceilHoles[0].polygon);
      expect(first.minX).toBeCloseTo(1.46, 6);
      expect(first.maxX).toBeCloseTo(2.54, 6);
      // 13 级：洞起点在 7 - (5/13)*4 ≈ 5.4615
      expect(first.maxZ).toBeCloseTo(7 - (5 / 13) * 4, 6);

      const oldGeo = slab1.ceilMesh?.geometry;
      expect(useSceneStore.getState().updateStair(stair.id, { width: 1.6 })).toBe(true);
      const afterWidth = polyBounds(slab1.ceilHoles[0].polygon);
      expect(afterWidth.minX).toBeCloseTo(2 - 0.84, 6);
      expect(afterWidth.maxX).toBeCloseTo(2 + 0.84, 6);
      expect(slab1.ceilMesh?.geometry).not.toBe(oldGeo);
      // 收边也按新宽度重建
      const trimMesh = trimGroupsOf(stair)[0].children[0];
      expect(trimMesh instanceof THREE.Mesh).toBe(true);
      if (trimMesh instanceof THREE.Mesh) {
        expect(trimMesh.geometry.attributes.position.count).toBeGreaterThan(0);
      }

      // 10 级：run=0.5、阈值 0.85/0.25 → 第 4 级（idx 3）起，起点 z = 7 - 1.5 = 5.5
      expect(useSceneStore.getState().updateStair(stair.id, { steps: 10 })).toBe(true);
      expect(polyBounds(slab1.ceilHoles[0].polygon).maxZ).toBeCloseTo(5.5, 6);

      // 加二层楼板后再删掉：只清理二层楼板上的洞口与收边，本层天花板洞口保留
      const slab2 = useSceneStore.getState().addSlab(room, 2);
      expect(slab2.floorHoles).toHaveLength(1);
      expect(stair.holeTrims.size).toBe(2);
      expect(useSceneStore.getState().deleteEntity({ kind: 'slab', id: slab2.id })).toBe(true);
      expect(useSceneStore.getState().slabs).toHaveLength(1);
      expect(useSceneStore.getState().slabs[0].ceilHoles).toHaveLength(1);
      expect(stair.holeTrims.size).toBe(1);
      expect(stair.holeTrims.has(`${slab1.id}:ceiling`)).toBe(true);
      expect(trimGroupsOf(stair)).toHaveLength(1);
    });

    it('L 型楼梯开 L 形洞口，读档重建后洞口与包边保持', () => {
      const bigRoom = [
        { x: 0, z: 0 },
        { x: 10, z: 0 },
        { x: 10, z: 10 },
        { x: 0, z: 10 },
      ];
      useSceneStore.getState().addWallChain(bigRoom, true);
      const stair = useSceneStore.getState().addStair({
        from: { x: 1, z: 8 },
        to: { x: 8, z: 1 },
        style: 'L',
        width: 1,
        steps: 13,
        level: 1,
      });
      const slab = useSceneStore.getState().slabs[0];
      expect(slab.ceilHoles).toHaveLength(1);
      expect(slab.ceilHoles[0].polygon).toHaveLength(6);
      expect(trimGroupsOf(stair)).toHaveLength(1);
      expect(trimGroupsOf(stair)[0].children).toHaveLength(6);

      // 洞口 / 包边是运行时数据，不进存档
      const data = useSceneStore.getState().captureSceneData();
      expect('ceilHoles' in data.slabs[0]).toBe(false);
      expect('floorHoles' in data.slabs[0]).toBe(false);

      // 读档后按楼梯重新开洞并生成包边
      useSceneStore.getState().restoreFromData(data);
      const restoredSlab = useSceneStore.getState().slabs[0];
      const restoredStair = useSceneStore.getState().stairs[0];
      expect(restoredSlab.ceilHoles).toHaveLength(1);
      expect(restoredSlab.ceilHoles[0].stairId).toBe(restoredStair.id);
      expect(restoredSlab.ceilHoles[0].polygon).toHaveLength(6);
      expect(restoredSlab.ceilMesh?.geometry.attributes.position.count).toBeGreaterThan(
        restoredSlab.floorMesh?.geometry.attributes.position.count ?? 0,
      );
      expect(restoredStair.holeTrims.size).toBe(1);
      expect(restoredStair.holeTrims.has(`${restoredSlab.id}:ceiling`)).toBe(true);
      expect(trimGroupsOf(restoredStair)).toHaveLength(1);
      expect(trimGroupsOf(restoredStair)[0].children).toHaveLength(6);
    });
  });
});
