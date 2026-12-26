/**
 * 真实树森林散布测试（node 环境，直接驱动 sceneStore）：
 * - 同一种子复现同一片森林；
 * - 最小间距、建筑占地与指南针避让；
 * - 逐棵朝向 / 缩放写回树对象并随存档序列化 / 读档还原。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { useSceneStore } from './sceneStore';
import { useUiStore } from '../ui/uiStore';
import { createEmptyScene } from '../serializer/serializer';
import { normalizeScene } from '../serializer/normalize';
import { serializeScene } from '../serializer/serializer';
import { BUILTIN_TREE_MODELS } from '../serializer/defaults';
import { DEFAULT_BDATA } from '../building/core/spec/bdata';

describe('plantForest 真实树森林散布', () => {
  beforeEach(() => {
    useSceneStore.setState({ models: {} });
    useSceneStore.getState().attach(new THREE.Scene());
    useSceneStore.getState().restoreFromData(createEmptyScene('森林测试'));
    useUiStore.setState({ importedModels: { tree: [], grass: [], flower: [], item: [] } });
  });

  afterEach(() => {
    useSceneStore.getState().detach();
  });

  it('同种子复现、满足最小间距并记录随机朝向与缩放', () => {
    const a = useSceneStore.getState().plantForest({
      models: [...BUILTIN_TREE_MODELS],
      count: 12,
      radius: 30,
      seed: 42,
      minSpacing: 5,
    });
    expect(a.length).toBe(12);
    for (let i = 0; i < a.length; i++) {
      expect(a[i].object?.rotation.y).toBeCloseTo(a[i].ry ?? 0, 6);
      expect(a[i].object?.scale.x).toBeCloseTo(a[i].s ?? 1, 6);
      for (let j = i + 1; j < a.length; j++) {
        expect(Math.hypot(a[i].x - a[j].x, a[i].z - a[j].z)).toBeGreaterThanOrEqual(5);
      }
    }
    useSceneStore.getState().restoreFromData(createEmptyScene('森林测试'));
    const b = useSceneStore.getState().plantForest({
      models: [...BUILTIN_TREE_MODELS],
      count: 12,
      radius: 30,
      seed: 42,
      minSpacing: 5,
    });
    expect(b.map((t) => [t.x, t.z, t.fileName])).toEqual(
      a.map((t) => [t.x, t.z, t.fileName]),
    );
  });

  it('避让古建占地与地面指南针', () => {
    useSceneStore.getState().addBuilding({
      name: '测试殿',
      b: DEFAULT_BDATA,
      location: [0, 0, 0],
    });
    const planted = useSceneStore.getState().plantForest({
      models: ['pine-classic.glb'],
      count: 40,
      radius: 40,
      seed: 7,
      minSpacing: 4,
    });
    expect(planted.length).toBeGreaterThan(0);
    const w = DEFAULT_BDATA.x_rooms * DEFAULT_BDATA.DK + 2 * DEFAULT_BDATA.platform_extend;
    const d = DEFAULT_BDATA.y_rooms * DEFAULT_BDATA.DK + 2 * DEFAULT_BDATA.platform_extend;
    const buildingR = Math.hypot(w, d) * 0.5 + 3;
    for (const t of planted) {
      expect(Math.hypot(t.x, t.z)).toBeGreaterThanOrEqual(buildingR);
      expect(Math.hypot(t.x - 0, t.z - 8)).toBeGreaterThanOrEqual(9);
    }
  });

  it('朝向与缩放随存档往返保留', () => {
    const [rec] = useSceneStore.getState().plantForest({
      models: ['bodhi.glb'],
      count: 1,
      radius: 20,
      seed: 3,
    });
    const data = useSceneStore.getState().captureSceneData();
    const restored = normalizeScene(serializeScene(data));
    expect(restored.trees).toHaveLength(1);
    expect(restored.trees[0].ry).toBeCloseTo(rec.ry ?? 0, 6);
    expect(restored.trees[0].s).toBeCloseTo(rec.s ?? 1, 6);
    expect(restored.trees[0].fileName).toBe('bodhi.glb');
  });
});
