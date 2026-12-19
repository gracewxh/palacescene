// @vitest-environment node
/**
 * 整栋命令式总装单测（批 8）：验证 buildBuildingRoot 按 StageScene 的顺序把
 * 17 组构建器组合成一棵可挂进主场景的 Object3D，且根元数据 / 分层开关 /
 * 八角亭分支 / URL 助手与对照件一致。
 */
import { describe, expect, it } from 'vitest';
import { Vector3, type Group, type Object3D } from 'three';
import {
  DEFAULT_BDATA,
  getUpperFrameData,
  roofOrigin,
  type BData,
  type BuildingInstance,
} from '../../core/spec';
import type { BuildingRec } from '../../types';
import { makeDecorItem } from '../../decor';
import {
  buildBuildingRoot,
  BUILDING_ROOT_ASSET_URLS,
  BUILDING_ROOT_TEXTURE_URLS,
  dgTemplateUrlsOf,
} from './root';

function makeRec(
  b: Partial<BData> = {},
  instances: BuildingInstance[] | null = null,
  overrides: Partial<BuildingRec> = {},
): BuildingRec {
  return {
    id: 7,
    name: '古建7',
    b: { ...DEFAULT_BDATA, ...b },
    presetId: 'single',
    instances,
    location: [3, 0, -2],
    rotationY: 0.5,
    level: 1,
    decorations: [],
    ...overrides,
  };
}

function namesOf(root: Object3D): string[] {
  const out: string[] = [];
  root.traverse((o) => {
    if (o.name) out.push(o.name);
  });
  return out;
}

describe('buildBuildingRoot（整栋总装）', () => {
  it('根元数据与阶段 1 BuildingRoot 一致：name / 位置 / 朝向 / buildingId', () => {
    const root = buildBuildingRoot({ rec: makeRec() });
    expect(root.name).toBe('building.7');
    expect(root.position.toArray()).toEqual([3, 0, -2]);
    expect(root.rotation.y).toBeCloseTo(0.5);
    expect(root.userData.buildingId).toBe(7);
    expect(root.children.length).toBeGreaterThan(0);
  });

  it('默认单体按 StageScene 顺序产出各构件（缺资产也出程序化几何）', () => {
    const root = buildBuildingRoot({ rec: makeRec(), resolution: [800, 600] });
    const names = namesOf(root);
    // 台明 / 踏跺
    expect(names.some((n) => n.startsWith('taiming'))).toBe(true);
    expect(names.some((n) => n.startsWith('step.'))).toBe(true);
    // 柱网 / 额枋 / 斗栱
    expect(names.some((n) => n.startsWith('pillar'))).toBe(true);
    expect(names.some((n) => n.startsWith('efang'))).toBe(true);
    expect(names.some((n) => n.startsWith('jinfang'))).toBe(true);
    expect(names.some((n) => n.startsWith('dougong'))).toBe(true);
    // 檩 / 椽 / 望板 / 瓦
    expect(names.some((n) => n.startsWith('purlin'))).toBe(true);
    expect(names.some((n) => n.startsWith('rafter'))).toBe(true);
    expect(names.some((n) => n.startsWith('wangban'))).toBe(true);
    expect(names.some((n) => n.startsWith('tile'))).toBe(true);
  });

  it('梁架 / 檩椽随屋面层抬到 roofOrigin，不落在地面', () => {
    const rec = makeRec({}, null, { location: [0, 0, 0], rotationY: 0 });
    const root = buildBuildingRoot({ rec });
    root.updateMatrixWorld(true);

    const beamData = getUpperFrameData(rec.b).beams;
    expect(beamData.length).toBeGreaterThan(0);
    const first = beamData[0];
    const found: Object3D[] = [];
    root.traverse((o) => {
      if (o.name === `beam.${first.id}`) found.push(o);
    });
    expect(found.length).toBeGreaterThan(0);

    const world = new Vector3();
    found[0].getWorldPosition(world);
    // up(x,y,z) 把 spec z 映射到 three y；屋面 group 再整体抬 roofOrigin
    expect(world.y).toBeCloseTo(roofOrigin(rec.b) + first.z, 5);
    expect(world.y).toBeGreaterThan(rec.b.platform_height + rec.b.pillar_height);
  });

  it('is_showPlatform=false / combo_pingzuo 不出台明与踏跺', () => {
    const root = buildBuildingRoot({ rec: makeRec({ is_showPlatform: false }) });
    const names = namesOf(root);
    expect(names.some((n) => n.startsWith('taiming'))).toBe(false);
    expect(names.some((n) => n.startsWith('step.'))).toBe(false);
  });

  it('combo_terrace 月台只出台明 / 踏跺与柱网，不出屋面构件', () => {
    const root = buildBuildingRoot({ rec: makeRec({ combo_type: 'combo_terrace' }) });
    const names = namesOf(root);
    expect(names.some((n) => n.startsWith('taiming'))).toBe(true);
    expect(names.some((n) => n.startsWith('tile'))).toBe(false);
    expect(names.some((n) => n.startsWith('dg.'))).toBe(false);
  });

  it('roof_style=9 平坐档出平坐而不出檩椽瓦', () => {
    const root = buildBuildingRoot({ rec: makeRec({ roof_style: 9 }) });
    const names = namesOf(root);
    expect(names.some((n) => n.startsWith('pingzuo'))).toBe(true);
    expect(names.some((n) => n.startsWith('tile'))).toBe(false);
  });

  it('装修按开间挂进整栋总装，台明面之上', () => {
    const bay = '1/0#2/0';
    const rec = makeRec({}, null, {
      decorations: [makeDecorItem('geshan', bay)],
      location: [0, 0, 0],
      rotationY: 0,
    });
    const root = buildBuildingRoot({ rec });
    root.updateMatrixWorld(true);
    const decor = root.getObjectByName(`decor.geshan.${bay}`);
    expect(decor).toBeDefined();
    expect(decor?.userData.bayId).toBe(bay);
    const world = new Vector3();
    decor!.getWorldPosition(world);
    expect(world.y).toBeCloseTo(rec.b.platform_height, 5);
  });

  it('关掉装修开关时整栋不挂装修层', () => {
    const rec = makeRec({ is_showWalls: false }, null, {
      decorations: [makeDecorItem('wall', '1/0#2/0')],
    });
    const names = namesOf(buildBuildingRoot({ rec }));
    expect(names.some((n) => n.startsWith('decor.'))).toBe(false);
  });

  it('combo_octagon 走八角亭独立构建（出连檐 / 望板）', () => {
    const rec = makeRec({ combo_type: 'combo_octagon' });
    const root = buildBuildingRoot({ rec });
    const names = namesOf(root);
    expect(names.some((n) => n.startsWith('lianyan.oct.'))).toBe(true);
    expect(names.includes('wangban.oct')).toBe(true);
  });

  it('组合实例逐栋装配：每个实例产出自己的台明树', () => {
    const inst = (id: string): BuildingInstance => ({
      id,
      name: id,
      b: { ...DEFAULT_BDATA, is_showPlatform: true },
      netX: [0, 1, 2],
      netY: [0, 1, 2],
      location: [0, 0, 0],
      rotation: [0, 0, 0],
      comboType: 'combo_main',
    });
    const root = buildBuildingRoot({ rec: makeRec({}, [inst('a'), inst('b')]) });
    const taimingGroups: Group[] = [];
    root.traverse((o) => {
      if (o.name === 'taiming') taimingGroups.push(o as Group);
    });
    expect(taimingGroups.length).toBe(2);
  });
});

describe('资产 / 模板 URL 助手', () => {
  it('固定资产 URL 唯一且覆盖柱 / 枋 / 斗栱 / 檩椽 / 瓦', () => {
    expect(new Set(BUILDING_ROOT_ASSET_URLS).size).toBe(BUILDING_ROOT_ASSET_URLS.length);
    expect(BUILDING_ROOT_ASSET_URLS.some((u) => u.includes('pillarbase'))).toBe(true);
    expect(BUILDING_ROOT_ASSET_URLS.some((u) => u.includes('tile-assets'))).toBe(true);
  });

  it('贴图 URL 为 8 张彩画 + 3 张山花', () => {
    expect(BUILDING_ROOT_TEXTURE_URLS).toHaveLength(11);
  });

  it('斗栱模板 URL 按档位与平坐开关切换', () => {
    const plain = dgTemplateUrlsOf(DEFAULT_BDATA);
    expect(plain).toHaveLength(3);
    expect(plain.every((u) => !u.includes('balcony-'))).toBe(true);
    const balcony = dgTemplateUrlsOf({ ...DEFAULT_BDATA, roof_style: 9 });
    expect(balcony.some((u) => u.includes('balcony-'))).toBe(true);
  });
});
