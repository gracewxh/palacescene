// @vitest-environment node
/**
 * 整栋命令式总装单测（批 8）：验证 buildBuildingRoot 按 StageScene 的顺序把
 * 17 组构建器组合成一棵可挂进主场景的 Object3D，且根元数据 / 分层开关 /
 * 八角亭分支 / URL 助手与对照件一致。
 */
import { describe, expect, it } from 'vitest';
import { Box3, Plane, Vector3, type Group, type Object3D } from 'three';
import {
  COMBO_PRESETS,
  DEFAULT_BDATA,
  computeSplice,
  parseHiddenIds,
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
  buildingRootMatrix,
  dgTemplateUrlsOf,
  transformCutsToWorld,
} from './root';
import type { ClipRegion } from '../../core/spec';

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

  it('重檐上檐（combo_double_eave）不出半空台明 / 踏跺', () => {
    // ACA buildingCombo.py:938「不做重屋时关闭上层台基」；模板 XML 里
    // is_showPlatform=True / platform_height=1.0 只是 panel.py 用下檐统一显示。
    const root = buildBuildingRoot({
      rec: makeRec({ combo_type: 'combo_double_eave', is_showPlatform: true }),
    });
    const names = namesOf(root);
    expect(names.some((n) => n.startsWith('taiming'))).toBe(false);
    expect(names.some((n) => n.startsWith('step.'))).toBe(false);
    // 柱网与屋面仍照常生成
    expect(names.some((n) => n.startsWith('pillar'))).toBe(true);
    expect(names.some((n) => n.startsWith('tile'))).toBe(true);
  });

  it('四出抱厦重檐：下檐盝顶 + 上檐歇山，上檐按 ACA 公式定位，只有下檐出台明', () => {
    const preset = COMBO_PRESETS.find((p) => p.id === '四出抱厦')!;
    const root = buildBuildingRoot({
      rec: makeRec({}, preset.instances as never, { location: [0, 0, 0], rotationY: 0 }),
    });
    const upper = preset.instances.find((it) => it.id === '上檐')!;
    const lower = preset.instances.find((it) => it.id === '下檐')!;
    // 下檐盝顶（roof_style=5）、上檐歇山（roof_style=2），ACA 模板标高 3.972
    expect(lower.b.roof_style).toBe(5);
    expect(upper.b.roof_style).toBe(2);
    expect(upper.location[2]).toBeCloseTo(3.972, 3);
    // 大厅口径：上檐外圈 20 檐柱 + 内圈 4×4 共 16 金柱全部保留（二层中心 4×4 不减柱）
    expect(parseHiddenIds(upper.hiddenIds).pillar.size).toBe(0);
    // 下檐留外圈 28 根檐柱 + 内圈一圈 20 根加高金柱，仅中心 4×4 共 16 根金柱隐去
    expect(parseHiddenIds(lower.hiddenIds).pillar.size).toBe(16);

    const byId = (id: string): Object3D | undefined => {
      let hit: Object3D | undefined;
      root.traverse((o) => {
        if (o.userData.instanceId === id) hit = o;
      });
      return hit;
    };
    const upperRoot = byId('上檐');
    const lowerRoot = byId('下檐');
    expect(upperRoot).toBeDefined();
    expect(lowerRoot).toBeDefined();
    expect(namesOf(upperRoot!).some((n) => n.startsWith('taiming'))).toBe(false);
    expect(namesOf(upperRoot!).some((n) => n.startsWith('step.'))).toBe(false);
    // 上檐柱脚接在下檐金柱柱顶，不出柱顶石 / 柱础；下檐正常出柱础
    expect(namesOf(upperRoot!).some((n) => n.startsWith('pillar.bases'))).toBe(false);
    expect(namesOf(lowerRoot!).some((n) => n.startsWith('pillar.bases'))).toBe(true);
    expect(namesOf(upperRoot!).some((n) => n.startsWith('pillar.bodies'))).toBe(true);
    expect(namesOf(lowerRoot!).some((n) => n.startsWith('taiming'))).toBe(true);
    expect(namesOf(upperRoot!).some((n) => n.startsWith('tile'))).toBe(true);

    // 上檐保持 ACA 模板标高 3.972：大连檐随屋檐落在下檐围脊上方，不整体抬高
    expect(upper.location[2]).toBeCloseTo(3.972, 3);
    // 上檐大连檐（rafter_dly_fb 局部 z=0.184968）世界标高
    expect(upper.location[2] + roofOrigin(upper.b) + 0.184968).toBeCloseTo(11.305, 2);

    // 上檐柱脚接到下檐一圈加高金柱柱顶 6.0788，同轴相接（梁上接柱 /
    // 童柱、同柱）；柱顶与斗栱 / 大连檐保持 ACA 模板标高
    const jinzhuTop = lower.b.platform_height + 5.0788;
    root.updateMatrixWorld(true);
    const bodyBoxOf = (r: Object3D): Box3 | null => {
      let hit: Object3D | null = null;
      r.traverse((o) => {
        if (o.name.startsWith('pillar.bodies')) hit = o;
      });
      return hit ? new Box3().setFromObject(hit) : null;
    };
    const upperBox = bodyBoxOf(upperRoot!);
    const lowerBox = bodyBoxOf(lowerRoot!);
    expect(upperBox?.min.y).toBeCloseTo(jinzhuTop, 3);
    expect(upperBox?.max.y).toBeCloseTo(upper.location[2] + upper.b.platform_height + 5.9558, 3);
    expect(lowerBox?.min.y).toBeCloseTo(lower.b.platform_height, 3);
    expect(lowerBox?.max.y).toBeCloseTo(jinzhuTop, 3);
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

describe('组合裁剪面随建筑根变换到世界系', () => {
  /** 局部 z=1.2 的刀口（一殿保留 z≤1.2），与 computeSplice 的 cut 同形状 */
  const localCut: ClipRegion[] = [{ mode: 'union', planes: [{ n: [0, 0, -1], d: 1.2 }] }];
  /** 刀口平面上的一点 + 两侧采样点（局部坐标） */
  const samples = [new Vector3(0, 4, 0), new Vector3(0, 4, 1.2), new Vector3(0, 4, 2.4)];

  function keepFlags(cuts: ClipRegion[]): boolean[] {
    const p = cuts[0].planes[0];
    const plane = new Plane(new Vector3(...p.n), p.d);
    return samples.map((s) => plane.distanceToPoint(s) >= 0);
  }

  it('原点无变换时裁剪面保持不变', () => {
    const cuts = transformCutsToWorld(localCut, buildingRootMatrix([0, 0, 0], 0))!;
    expect(keepFlags(cuts)).toEqual([true, true, false]);
  });

  it('建筑平移后裁剪面随之平移，局部采样判定不变（瓦片不会被整体切光）', () => {
    const M = buildingRootMatrix([0, 0, 5], 0);
    const cuts = transformCutsToWorld(localCut, M)!;
    // 采样点同样随建筑变换到世界，判定必须与局部一致
    const p = cuts[0].planes[0];
    const plane = new Plane(new Vector3(...p.n), p.d);
    const flags = samples.map((s) => plane.distanceToPoint(s.clone().applyMatrix4(M)) >= 0);
    expect(flags).toEqual([true, true, false]);
  });

  it('建筑绕 Y 旋转 90° 后裁剪面随之旋转', () => {
    const M = buildingRootMatrix([0, 0, 0], Math.PI / 2);
    const cuts = transformCutsToWorld(localCut, M)!;
    const p = cuts[0].planes[0];
    const plane = new Plane(new Vector3(...p.n), p.d);
    const flags = samples.map((s) => plane.distanceToPoint(s.clone().applyMatrix4(M)) >= 0);
    expect(flags).toEqual([true, true, false]);
  });

  it('非单位法线的斜切面：单位变换必须是恒等变换，平移 / 旋转保持方程等价', () => {
    // 拼接斜切面 n=[m,0,-1] 模长 >1；three 的 Plane.applyMatrix4 按单位法线反算 constant，
    // 不先归一化会把 d 乘 |n|²，导致工字顶 / 平行抱厦 / 四出抱厦屋面错位。
    const slope: ClipRegion[] = [
      { mode: 'intersect', planes: [{ n: [0.9920706362340085, 0, 1], d: 9.469680457717777 }] },
    ];
    const evalAt = (cuts: ClipRegion[], x: number, y: number, z: number) => {
      const p = cuts[0].planes[0];
      return p.n[0] * x + p.n[1] * y + p.n[2] * z + p.d;
    };
    // 原点：变换前后方程等价（输出为归一化法线）
    const same = transformCutsToWorld(slope, buildingRootMatrix([0, 0, 0], 0))!;
    const k = Math.hypot(slope[0].planes[0].n[0], 0, slope[0].planes[0].n[2]);
    expect(same[0].planes[0].n[0]).toBeCloseTo(slope[0].planes[0].n[0] / k, 10);
    expect(same[0].planes[0].n[2]).toBeCloseTo(slope[0].planes[0].n[2] / k, 10);
    expect(same[0].planes[0].d).toBeCloseTo(slope[0].planes[0].d / k, 10);
    // 平移 + 旋转：世界点判定 == 局部点判定
    const M = buildingRootMatrix([3, 0, 5], Math.PI / 2);
    const moved = transformCutsToWorld(slope, M)!;
    for (const s of [new Vector3(3.2, 8, -6.3), new Vector3(-4.4, 7, -5.3), new Vector3(0, 9, 0)]) {
      const w = s.clone().applyMatrix4(M);
      // 因输出为归一化法线，比较符号即可（等价的平面方程）
      expect(Math.sign(evalAt(moved, w.x, w.y, w.z))).toBe(
        Math.sign(evalAt(slope, s.x, s.y, s.z)),
      );
    }
  });

  it('全部组合预设：非单位法线在单位变换下方程严格等价（平行抱厦 / 四出抱厦 / 工字顶等）', () => {
    const M = buildingRootMatrix([0, 0, 0], 0);
    for (const preset of COMBO_PRESETS) {
      const raw = computeSplice(preset.instances as never).cuts;
      const transformed = raw.map((c) => transformCutsToWorld(c, M));
      for (let i = 0; i < (raw.length ?? 0); i++) {
        const a = raw[i] ?? [];
        const b = transformed[i] ?? [];
        expect(b.length).toBe(a.length);
        for (let r = 0; r < a.length; r++) {
          expect(b[r].planes.length).toBe(a[r].planes.length);
          for (let k = 0; k < a[r].planes.length; k++) {
            const p = a[r].planes[k];
            const q = b[r].planes[k];
            const s = Math.hypot(...p.n);
            expect(q.n[0]).toBeCloseTo(p.n[0] / s, 9);
            expect(q.n[1]).toBeCloseTo(p.n[1] / s, 9);
            expect(q.n[2]).toBeCloseTo(p.n[2] / s, 9);
            expect(q.d).toBeCloseTo(p.d / s, 9);
          }
        }
      }
    }
  });

  it('无裁剪（null / 空）保持原样', () => {
    const M = buildingRootMatrix([3, 0, 5], 0.5);
    expect(transformCutsToWorld(null, M)).toBeNull();
    expect(transformCutsToWorld([], M)).toEqual([]);
  });

  it('不修改输入的裁剪面（纯函数）', () => {
    const before = JSON.stringify(localCut[0].planes[0]);
    transformCutsToWorld(localCut, buildingRootMatrix([0, 0, 5], 0));
    expect(JSON.stringify(localCut[0].planes[0])).toBe(before);
  });
});
