/**
 * Pascal 河流单元测试：中心线重采样、分级落差、河床 / 水帘 / 击石几何、
 * 折射通道命名、store 与存档往返。
 */
import { describe, expect, it, beforeEach } from 'vitest';
import * as THREE from 'three';
import {
  applyRiverExcavation,
  buildPascalRiver,
  buildRiverBankMask,
  buildRiverBedGeometry,
  buildRiverPath,
  buildRiverProfile,
  buildRiverSurfaceGeometry,
  buildRiverWaterline,
  resampleCenterline,
  riverCorridorWidths,
  riverCutoutOutline,
  riverBankUniforms,
  riverHeightsFromField,
  riverPathOf,
  sampleRiverWaterline,
  setRiverBankUniforms,
  RIVER_WATER_FRAGMENT_SHADER,
  setPascalWaterSurfaceVisible,
  terrainFieldFromHeights,
  terrainTriangleHeightAt,
  tickPascalWater,
} from './index';
import { useWaterStore } from './waterStore';
import { createEmptyScene, loadScene, serializeScene } from '../serializer/serializer';
import {
  RIVER_BANK_MASK_SIZE,
  TERRAIN_COLS,
  TERRAIN_SIZE,
  TERRAIN_SPACING,
  terrainPoolCutoutUniforms,
} from '../builders/terrainBuilder';
import type { PascalRiver, Point2 } from './types';

function flatHeights(): Float32Array {
  return new Float32Array(TERRAIN_COLS * TERRAIN_COLS);
}

const LINE: Point2[] = [[-24, -16], [-10, -8], [6, 4], [22, 14]];

function makeRiver(patch: Partial<PascalRiver> = {}): PascalRiver {
  return {
    id: 'river-test',
    centerline: LINE,
    width: 4.2,
    depth: 1.4,
    drop: 2.4,
    steps: 2,
    rockDensity: 0.7,
    splashStrength: 0.8,
    quality: 'clear',
    waterCover: 0.42,
    curvature: 0.45,
    widthVariation: 0.3,
    randomSeed: 123456,
    flowSpeed: 1,
    ...patch,
  };
}

describe('Pascal 河流：中心线、纵坡与轮廓', () => {
  it('等弧长重采样中心线并生成切向 / 法向', () => {
    const points = resampleCenterline(LINE, 0.75);
    expect(points.length).toBeGreaterThan(30);
    const path = buildRiverPath(LINE);
    expect(path.length).toBeGreaterThan(50);
    for (let i = 1; i < path.stations.length; i += 1) {
      const prev = path.stations[i - 1]!;
      const cur = path.stations[i]!;
      expect(cur.s).toBeGreaterThan(prev.s);
      expect(Math.hypot(cur.tx, cur.tz)).toBeCloseTo(1, 5);
      expect(Math.hypot(cur.nx, cur.nz)).toBeCloseTo(1, 5);
      expect(cur.tx * cur.nx + cur.tz * cur.nz).toBeCloseTo(0, 5);
    }
  });

  it('阶梯纵坡总落差精确，分级水面水平且逐级下降', () => {
    const river = makeRiver({ drop: 3.2, steps: 3 });
    const path = buildRiverPath(LINE);
    const field = terrainFieldFromHeights(flatHeights());
    const profile = buildRiverProfile(river, path, field);
    expect(profile.fallPositions).toHaveLength(2);
    expect(profile.levels).toHaveLength(3);
    expect(profile.startBed - profile.endBed).toBeCloseTo(3.2, 5);
    for (let k = 1; k < profile.levels.length; k += 1) {
      expect(profile.levels[k]!).toBeLessThan(profile.levels[k - 1]!);
    }
    expect(profile.fallPositions[0]!).toBeLessThan(profile.fallPositions[1]!);
    expect(profile.startGround).toBeCloseTo(0, 5);
    expect(profile.groundAt(0) - profile.groundAt(path.length)).toBeCloseTo(3.2, 5);
    for (const s of [0, 10, 28, 40, path.length]) {
      expect(profile.bedAt(s)).toBeCloseTo(profile.groundAt(s) - river.depth - 0.15, 5);
    }
    expect(riverCutoutOutline(river, path).length).toBeLessThanOrEqual(64);
  });

  it('真实雕刻自然河谷：河床随落差下切、谷壁接回原地面且幂等', () => {
    const river = makeRiver({ drop: 3.2, steps: 3 });
    const base = flatHeights();
    const path = buildRiverPath(LINE);
    const display = applyRiverExcavation(base, [river]);
    const startIdx = Math.round((LINE[0]![0] + 100) / TERRAIN_SPACING) + Math.round((LINE[0]![1] + 100) / TERRAIN_SPACING) * TERRAIN_COLS;
    const end = LINE[LINE.length - 1]!;
    const endIdx = Math.round((end[0] + 100) / TERRAIN_SPACING) + Math.round((end[1] + 100) / TERRAIN_SPACING) * TERRAIN_COLS;
    // 上游河槽中心真实下切到设计河床，下游随落差持续加深
    expect(display[startIdx]).toBeLessThan(-1.2);
    expect(display[startIdx]).toBeGreaterThan(-2.0);
    expect(display[endIdx]).toBeLessThan(-4.2);
    expect(display[endIdx]).toBeGreaterThan(-5.2);
    // 远离河道的地面完全不受影响
    expect(display[Math.round((80 + 100) / TERRAIN_SPACING) + Math.round((80 + 100) / TERRAIN_SPACING) * TERRAIN_COLS]).toBe(0);
    const again = applyRiverExcavation(display, [river]);
    for (let i = 0; i < display.length; i += 1) expect(again[i]).toBeCloseTo(display[i]!, 4);
    // 裁剪宽度不随落差外扩
    const shallow = riverCutoutOutline(river, path);
    const steep = riverCutoutOutline({ ...river, drop: 8 }, path);
    expect(steep).toEqual(shallow);
    expect(riverCorridorWidths({ ...river, drop: 1 }).cutoutHalf).toBeCloseTo(
      riverCorridorWidths({ ...river, drop: 8 }).cutoutHalf, 5,
    );
    expect(riverCorridorWidths(river).outerHalf).toBeLessThan(riverCorridorWidths(river).bankHalf + 5);
  });

  it('河床与水面水线同源、河面连续缓降、跌坎带流向参数', () => {
    const river = makeRiver();
    const path = buildRiverPath(LINE);
    const field = terrainFieldFromHeights(applyRiverExcavation(flatHeights(), [river]));
    const profile = buildRiverProfile(river, path, field);
    const bed = buildRiverBedGeometry(river, path, profile, field);
    expect(bed.getAttribute('aBedUv').count).toBe(bed.getAttribute('position').count);
    expect(bed.getAttribute('position').count).toBeGreaterThan(30);
    const water = buildRiverSurfaceGeometry(river, path, profile, field, 0)!;
    expect(water.getAttribute('waterDepth').count).toBe(water.getAttribute('position').count);
    const pos = water.getAttribute('position');
    // 级内连续缓降，而不是一整块绝对水平的平板
    const ys = Array.from({ length: pos.count }, (_, i) => pos.getY(i));
    expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(0.02);
    expect(Math.max(...ys)).toBeLessThanOrEqual(profile.levels[0]! + 1e-4);
    // 河床覆盖整条河道（多于单级水面），带湿润权重
    expect(bed.getAttribute('position').count).toBeGreaterThan(pos.count);
    expect(bed.getAttribute('aWetness').count).toBe(bed.getAttribute('position').count);
    const depth = water.getAttribute('waterDepth');
    // 网格横向覆盖到真实水线，因此校验河心最大水深而非固定列索引
    expect(Math.max(...(depth.array as Float32Array))).toBeGreaterThan(0.5);
    expect(water.getAttribute('aFlowUv').count).toBe(pos.count);
    expect(water.getAttribute('aFlowTangent').count).toBe(pos.count);
    expect(water.getAttribute('aFallLip').count).toBe(pos.count);
    expect(water.getAttribute('aFallWake').count).toBe(pos.count);
  });

  it('落差处单一连续水面贯穿全河，不生成白色补丁覆层', () => {
    const river = makeRiver({ drop: 3.6, steps: 3 });
    const base = flatHeights();
    const carved = applyRiverExcavation(base, [river]);
    const field = terrainFieldFromHeights(carved);
    const path = riverPathOf(river);
    const profile = buildRiverProfile(river, path, terrainFieldFromHeights(base));
    const water = buildRiverSurfaceGeometry(river, path, profile, field, 'all')!;
    const flowUv = water.getAttribute('aFlowUv');
    let minS = Infinity;
    let maxS = -Infinity;
    for (let i = 0; i < flowUv.count; i += 1) {
      minS = Math.min(minS, flowUv.getX(i));
      maxS = Math.max(maxS, flowUv.getX(i));
    }
    expect(minS).toBeLessThanOrEqual(0.01);
    expect(maxS).toBeGreaterThanOrEqual(path.length - 0.01);
    for (const fp of profile.fallPositions) {
      let before = false;
      let after = false;
      for (let i = 0; i < flowUv.count; i += 1) {
        const s = flowUv.getX(i);
        if (s >= fp - profile.fallWidth && s <= fp - profile.fallWidth * 0.25) before = true;
        if (s >= fp + profile.fallWidth * 0.25 && s <= fp + profile.fallWidth) after = true;
      }
      expect(before).toBe(true);
      expect(after).toBe(true);
    }
    const foot = water.getAttribute('aFallFoot');
    expect(foot.count).toBe(water.getAttribute('position').count);
    expect(Math.max(...(foot.array as Float32Array))).toBeGreaterThan(0.95);
    expect(RIVER_WATER_FRAGMENT_SHADER).toContain('float footWave = vFallFoot');
  });

  it('平滑水线与岸线遮罩连续，水面 / 河床 / 冲积滩共享水线渐隐', () => {
    const river = makeRiver({ drop: 3.6, steps: 3 });
    const carved = applyRiverExcavation(flatHeights(), [river]);
    const field = terrainFieldFromHeights(carved);
    const path = riverPathOf(river);
    const profile = buildRiverProfile(river, path, terrainFieldFromHeights(flatHeights()));
    const wl = buildRiverWaterline(river, path, profile, field);
    expect(wl.stations).toHaveLength(path.stations.length);
    for (let i = 1; i < wl.stations.length; i += 1) {
      expect(Math.abs(wl.left[i]! - wl.left[i - 1]!)).toBeLessThan(0.45);
      expect(Math.abs(wl.right[i]! - wl.right[i - 1]!)).toBeLessThan(0.45);
      expect(wl.left[i]!).toBeGreaterThan(0.3);
      expect(wl.right[i]!).toBeGreaterThan(0.3);
    }
    expect(sampleRiverWaterline(wl, path.length * 0.5, 1)).toBeGreaterThan(0.3);
    const water = buildRiverSurfaceGeometry(river, path, profile, field, 'all')!;
    const bed = buildRiverBedGeometry(river, path, profile, field);
    const alluvial = buildPascalRiver(river, field)!.group.getObjectByName('river-alluvial') as THREE.Mesh;
    expect(water.getAttribute('aShore').count).toBe(water.getAttribute('position').count);
    expect(bed.getAttribute('aShore').count).toBe(bed.getAttribute('position').count);
    expect(alluvial.geometry.getAttribute('aShore').count)
      .toBe(alluvial.geometry.getAttribute('position').count);
    expect(RIVER_WATER_FRAGMENT_SHADER).toContain('float edgeFade = smoothstep(0.0, fade, vShore)');
    const mask = buildRiverBankMask([river]);
    const st = path.stations[Math.floor(path.stations.length / 2)]!;
    const col = Math.round((st.x + 100) / 200 * RIVER_BANK_MASK_SIZE);
    const row = Math.round((0.5 - st.z / 200) * RIVER_BANK_MASK_SIZE);
    expect(mask[row * RIVER_BANK_MASK_SIZE + col]).toBe(255);
    expect(mask[0]).toBe(0);
    expect(buildRiverBankMask([]).every((v) => v === 0)).toBe(true);
  });

  it('河岸曲率与河宽随机由种子确定性驱动，改变种子得到不同岸线', () => {
    const straight = riverPathOf({ ...makeRiver(), curvature: 0, widthVariation: 0, randomSeed: 1 });
    const a = riverPathOf(makeRiver({ randomSeed: 111 }));
    const b = riverPathOf(makeRiver({ randomSeed: 111 }));
    const c = riverPathOf(makeRiver({ randomSeed: 222 }));
    expect(straight.stations.every((st) => Math.abs(st.width - 4.2) < 1e-6)).toBe(true);
    expect(a.stations.map((st) => [st.x, st.z])).toEqual(b.stations.map((st) => [st.x, st.z]));
    expect(a.stations.some((st, i) => Math.hypot(st.x - c.stations[i]!.x, st.z - c.stations[i]!.z) > 0.5)).toBe(true);
    const widthsA = a.stations.map((st) => st.width);
    expect(Math.max(...widthsA) - Math.min(...widthsA)).toBeGreaterThan(0.3);
    expect(Math.max(...widthsA)).toBeLessThan(4.2 * 1.6);
    // 两端包络为 0：起点终点与用户中心线一致
    expect(a.stations[0]!.x).toBeCloseTo(straight.stations[0]!.x, 5);
    expect(a.stations[a.stations.length - 1]!.z).toBeCloseTo(straight.stations[straight.stations.length - 1]!.z, 5);
    // 弯曲河道开挖依然幂等
    const river = makeRiver({ randomSeed: 111 });
    const base = flatHeights();
    const once = applyRiverExcavation(base, [river]);
    const twice = applyRiverExcavation(once, [river]);
    for (let i = 0; i < once.length; i += 1) expect(twice[i]).toBeCloseTo(once[i]!, 4);
  });

  it('短河道高曲率下中心线与岸线依然顺滑，不出现折线尖角', () => {
    const turns = (pts: readonly Point2[]): number[] => {
      const out: number[] = [];
      for (let i = 1; i < pts.length - 1; i += 1) {
        const ax = pts[i]![0] - pts[i - 1]![0];
        const az = pts[i]![1] - pts[i - 1]![1];
        const bx = pts[i + 1]![0] - pts[i]![0];
        const bz = pts[i + 1]![1] - pts[i]![1];
        const denom = Math.hypot(ax, az) * Math.hypot(bx, bz);
        if (denom > 1e-8) {
          out.push(Math.acos(Math.max(-1, Math.min(1, (ax * bx + az * bz) / denom))) * 180 / Math.PI);
        }
      }
      return out;
    };
    // 模拟用户按住拖拽得到的密集近直线控制点（约 22m 短河道）
    const dragged: Point2[] = Array.from({ length: 26 }, (_, i) => [-15 + i * 0.84, -4.5 + i * 0.17]);
    const river = makeRiver({
      centerline: dragged,
      curvature: 0.85,
      widthVariation: 0.6,
      randomSeed: 285501,
    });
    const path = riverPathOf(river);
    expect(path.stations.length).toBeGreaterThan(20);
    expect(Math.max(...turns(path.stations.map((st) => [st.x, st.z])))).toBeLessThan(6);
    for (const seed of [111, 222, 333]) {
      const p = riverPathOf(makeRiver({ curvature: 1, randomSeed: seed }));
      expect(Math.max(...turns(p.stations.map((st) => [st.x, st.z])))).toBeLessThan(6);
    }
    // 平滑解析水线同样不得出现折返尖角
    const carved = applyRiverExcavation(flatHeights(), [river]);
    const field = terrainFieldFromHeights(carved);
    const profile = buildRiverProfile(river, path, field);
    const wl = buildRiverWaterline(river, path, profile, field);
    const left = wl.stations.map((_, i) => {
      const st = path.stations[i]!;
      return [st.x + st.nx * wl.left[i]!, st.z + st.nz * wl.left[i]!] as Point2;
    });
    const right = wl.stations.map((_, i) => {
      const st = path.stations[i]!;
      return [st.x - st.nx * wl.right[i]!, st.z - st.nz * wl.right[i]!] as Point2;
    });
    expect(Math.max(...turns(left))).toBeLessThan(15);
    expect(Math.max(...turns(right))).toBeLessThan(15);
  });
});

describe('Pascal 河流：装配、折射通道与存档', () => {
  let scene: THREE.Scene;
  beforeEach(() => {
    scene = new THREE.Scene();
    useWaterStore.getState().detach();
    useWaterStore.getState().attach(scene);
    useWaterStore.getState().setTerrainHeights(flatHeights());
  });

  it('构建干净河道并只隐藏连续水面参与折射', () => {
    const river = makeRiver();
    const carved = applyRiverExcavation(flatHeights(), [river]);
    const built = buildPascalRiver(river, terrainFieldFromHeights(carved));
    expect(built).not.toBeNull();
    scene.getObjectByName('pascal-water')!.add(built!.group);
    expect(built!.group.name).toBe('river-assembly');
    expect(built!.group.userData.waterKind).toBe('river');
    expect(built!.group.getObjectByName('river-bed')).not.toBeNull();
    expect(built!.group.getObjectByName('river-alluvial')).not.toBeNull();
    expect(built!.group.getObjectByName('river-water-0')).not.toBeNull();
    // 连续纵坡水面贯穿全河，不生成白色覆层、石头、水草、漂浮物与水花
    expect(built!.group.getObjectByName('river-water-1')).toBeUndefined();
    expect(built!.group.getObjectByName('river-fall-0')).toBeUndefined();
    expect(built!.group.getObjectByName('river-rocks')).toBeUndefined();
    expect(built!.group.getObjectByName('river-grass')).toBeUndefined();
    expect(built!.group.getObjectByName('river-floaters')).toBeUndefined();
    expect(built!.group.getObjectByName('river-splash')).toBeUndefined();

    setPascalWaterSurfaceVisible(scene, false);
    expect(built!.group.getObjectByName('river-water-0')!.visible).toBe(false);
    expect(built!.group.getObjectByName('river-bed')!.visible).toBe(true);
    expect(built!.group.getObjectByName('river-alluvial')!.visible).toBe(true);
    setPascalWaterSurfaceVisible(scene, true);
    expect(built!.group.getObjectByName('river-water-0')!.visible).toBe(true);
    expect(() => tickPascalWater(0.016)).not.toThrow();
  });

  it('store 创建 / 更新 / 选中 / 删除河流（真实河谷，无地形 discard 硬边）', () => {
    const id = useWaterStore.getState().addRiver(LINE, { drop: 2.8, steps: 3 });
    expect(id).not.toBeNull();
    expect(useWaterStore.getState().selected).toEqual({ kind: 'river', id });
    expect(useWaterStore.getState().rivers).toHaveLength(1);
    expect(terrainPoolCutoutUniforms.uPoolCutoutCounts.value[0]).toBe(0);
    const group = scene.getObjectByName('pascal-water')?.getObjectByName('river-assembly');
    expect(group?.getObjectByName('river-fall-0')).toBeUndefined();
    expect(group?.getObjectByName('river-fall-1')).toBeUndefined();
    useWaterStore.getState().updateRiver(id!, { drop: 4.2, splashStrength: 1.1 });
    expect(useWaterStore.getState().rivers[0]?.drop).toBe(4.2);
    useWaterStore.getState().removeWater(id!);
    expect(useWaterStore.getState().rivers).toHaveLength(0);
    expect(useWaterStore.getState().selected).toBeNull();
    expect(terrainPoolCutoutUniforms.uPoolCutoutCounts.value[0]).toBe(0);
  });

  it('写实河流：水线零抬升贴合地形、无白色补丁 / 漂浮物 / 水草 / 石头', () => {
    const river = makeRiver({ rockDensity: 0.95 });
    const carved = applyRiverExcavation(flatHeights(), [river]);
    const field = terrainFieldFromHeights(carved);
    const built = buildPascalRiver(river, field);
    expect(built).not.toBeNull();
    const group = built!.group;
    expect(group.getObjectByName('river-alluvial')).not.toBeNull();
    expect(group.getObjectByName('river-fall-0')).toBeUndefined();
    expect(group.getObjectByName('river-grass')).toBeUndefined();
    expect(group.getObjectByName('river-rocks')).toBeUndefined();
    expect(group.getObjectByName('river-floaters')).toBeUndefined();
    expect(group.getObjectByName('river-splash')).toBeUndefined();

    const water = group.getObjectByName('river-water-0') as THREE.Mesh;
    const mat = water.material as THREE.ShaderMaterial;
    expect(mat.uniforms.uRockWakeCount.value).toBe(0);
    expect(mat.uniforms.uRiverImpactCount.value).toBe(0);
    expect(RIVER_WATER_FRAGMENT_SHADER).toContain('float fresnel = 0.02 + 0.98 * pow');
    expect(RIVER_WATER_FRAGMENT_SHADER).toContain('float shoreFoam');
    // 水面水线按真实地形三角插值裁剪，不再加 4cm 河床抬升，避免岸线内缩留缝
    const pos = water.geometry.getAttribute('position');
    const depth = water.geometry.getAttribute('waterDepth');
    const heights = riverHeightsFromField(field);
    for (let i = 0; i < Math.min(80, pos.count); i += 1) {
      const terrainY = terrainTriangleHeightAt(pos.getX(i), pos.getZ(i), heights);
      // 水线裁剪交点按 1mm 正深度落地，不允许 4cm 人为抬升
      expect(Math.abs(depth.getX(i) - (pos.getY(i) - terrainY))).toBeLessThan(0.002);
    }

    // 折射 Pass 隐藏水面，保留岸滩 / 河床
    scene.getObjectByName('pascal-water')!.add(group);
    setPascalWaterSurfaceVisible(scene, false);
    expect(group.getObjectByName('river-water-0')!.visible).toBe(false);
    expect(group.getObjectByName('river-alluvial')!.visible).toBe(true);
    setPascalWaterSurfaceVisible(scene, true);
    expect(() => tickPascalWater(0.1)).not.toThrow();
  });

  it('pascalRivers 可随场景序列化并规范化往返', () => {
    const river = makeRiver({ id: 'river-1' });
    const data = { ...createEmptyScene(), pascalRivers: [river] };
    const serialized = serializeScene(data);
    expect(serialized.pascalRivers).toEqual([river]);
    const loaded = loadScene(serialized);
    expect(loaded.pascalRivers).toEqual([river]);
    const broken = {
      ...createEmptyScene(),
      pascalRivers: [{ ...river, centerline: [[0, 0]] }],
    } as unknown as Parameters<typeof serializeScene>[0];
    expect(serializeScene(broken).pascalRivers).toEqual([]);
    const withBank = { ...createEmptyScene(), pascalRivers: [{ ...river, bankFadeWidth: 99, wetBankWidth: -3 }] };
    const loadedBank = loadScene(serializeScene(withBank)).pascalRivers?.[0];
    expect(loadedBank?.bankFadeWidth).toBeCloseTo(1.4, 3);
    expect(loadedBank?.wetBankWidth).toBeCloseTo(0.2, 3);
    const zeroBank = { ...createEmptyScene(), pascalRivers: [{ ...river, bankFadeWidth: -1 }] };
    expect(loadScene(serializeScene(zeroBank)).pascalRivers?.[0]?.bankFadeWidth).toBe(0);
  });

  it('岸边渐隐宽度与湿岸带宽度可调并限幅，且与平滑水线内收联动', () => {
    const river = makeRiver({ bankFadeWidth: 1.1, wetBankWidth: 2.2 });
    const field = terrainFieldFromHeights(applyRiverExcavation(flatHeights(), [river]));
    const built = buildPascalRiver(river, field)!;
    expect(riverBankUniforms.uBankFadeWidth.value).toBeCloseTo(1.1, 3);
    expect(riverBankUniforms.uWetBankWidth.value).toBeCloseTo(2.2, 3);
    const waterMat = (built.group.getObjectByName('river-water-0') as THREE.Mesh).material as THREE.ShaderMaterial;
    expect(waterMat.uniforms.uBankFadeWidth).toBe(riverBankUniforms.uBankFadeWidth);
    expect(RIVER_WATER_FRAGMENT_SHADER).toContain('uniform float uBankFadeWidth;');
    expect(RIVER_WATER_FRAGMENT_SHADER).toContain('float edgeFade = smoothstep(0.0, fade, vShore)');

    setRiverBankUniforms({ bankFadeWidth: 99, wetBankWidth: -5 });
    expect(riverBankUniforms.uBankFadeWidth.value).toBeCloseTo(1.4, 3);
    expect(riverBankUniforms.uWetBankWidth.value).toBeCloseTo(0.2, 3);
    setRiverBankUniforms({ bankFadeWidth: -2, wetBankWidth: 1 });
    expect(riverBankUniforms.uBankFadeWidth.value).toBe(0);
    setRiverBankUniforms();
    expect(riverBankUniforms.uBankFadeWidth.value).toBeCloseTo(0.62, 3);
    expect(riverBankUniforms.uWetBankWidth.value).toBeCloseTo(1.35, 3);

    const path = riverPathOf(river);
    const profile = buildRiverProfile(river, path, field);
    const none = buildRiverWaterline({ ...river, bankFadeWidth: 0 }, path, profile, field);
    const narrow = buildRiverWaterline({ ...river, bankFadeWidth: 0.2 }, path, profile, field);
    const wide = buildRiverWaterline({ ...river, bankFadeWidth: 1.3 }, path, profile, field);
    const mid = Math.floor(path.stations.length / 2);
    expect(none.left[mid]!).toBeGreaterThan(narrow.left[mid]!);
    expect(none.right[mid]!).toBeGreaterThan(narrow.right[mid]!);
    expect(wide.left[mid]!).toBeLessThan(narrow.left[mid]!);
    expect(wide.right[mid]!).toBeLessThan(narrow.right[mid]!);
  });

  it('总落差为 0 时平缓河道仍有连续水面，不因空跌坎列表产生 NaN', () => {
    const river = makeRiver({ drop: 0, steps: 3 });
    const base = flatHeights();
    const carved = applyRiverExcavation(base, [river]);
    for (let i = 0; i < carved.length; i += 1) {
      expect(Number.isFinite(carved[i]!)).toBe(true);
    }
    const path = riverPathOf(river);
    const profile = buildRiverProfile(river, path, terrainFieldFromHeights(base));
    expect(profile.fallPositions).toEqual([]);
    expect(profile.levels.every((v) => Number.isFinite(v) && v === profile.levels[0])).toBe(true);
    const built = buildPascalRiver(river, terrainFieldFromHeights(carved));
    expect(built).not.toBeNull();
    const water = built!.group.getObjectByName('river-water-0') as THREE.Mesh;
    const pos = water.geometry.getAttribute('position');
    expect(pos.count).toBeGreaterThan(1000);
    for (let i = 0; i < pos.count; i += 7) {
      expect(Number.isFinite(pos.getY(i))).toBe(true);
    }
  });
});

/** 手工挖出的单调下降河槽（中段含一处明显陡坎），用于验证「只放流动水」模式 */
function preCarvedBedHeights(): Float32Array {
  const h = flatHeights();
  const half = TERRAIN_SIZE / 2;
  for (let r = 0; r < TERRAIN_COLS; r += 1) {
    const z = -half + r * TERRAIN_SPACING;
    for (let c = 0; c < TERRAIN_COLS; c += 1) {
      const x = -half + c * TERRAIN_SPACING;
      const slope = z < 0 ? -z * 0.04 : 0;
      const fall = z > 4 ? -1.2 : 0;
      const bed = 0.6 + slope + fall;
      const t = Math.max(0, Math.min(1, (Math.abs(x) - 2.5) / 4));
      h[r * TERRAIN_COLS + c]! = bed * (1 - t) + (bed + 1.8) * t;
    }
  }
  return h;
}

describe('Pascal 河流：注入已挖河床（只放流动水）', () => {
  const centerline: Point2[] = [[0, -16], [0, 0], [0, 16]];
  const injected = (patch: Partial<PascalRiver> = {}): PascalRiver => makeRiver({
    centerline,
    width: 4.2,
    curvature: 0,
    widthVariation: 0,
    useExistingBed: true,
    waterLevelOffset: 0.35,
    ...patch,
  });

  it('不修改事先挖好的地形，水位严格跟随槽底单调下降并自动检测跌坎', () => {
    const bed = preCarvedBedHeights();
    const river = injected();
    const carvedAgain = applyRiverExcavation(bed, [river]);
    expect(carvedAgain).toEqual(bed);

    const field = terrainFieldFromHeights(bed);
    const path = riverPathOf(river);
    expect(path.stations.length).toBeGreaterThan(20);
    const profile = buildRiverProfile(river, path, field);
    for (let i = 1; i < path.stations.length; i += 1) {
      expect(profile.surfaceAt(path.stations[i]!.s))
        .toBeLessThanOrEqual(profile.surfaceAt(path.stations[i - 1]!.s) + 1e-6);
    }
    // 起点槽底约 1.24m，抬高 0.35m → 水面约 1.59m
    expect(profile.surfaceAt(0)).toBeCloseTo(1.59, 1);
    expect(profile.fallPositions.length).toBeGreaterThanOrEqual(1);
    expect(profile.surfaceAt(path.length)).toBeLessThan(profile.surfaceAt(0) - 1.0);

    const higher = buildRiverProfile({ ...river, waterLevelOffset: 0.95 }, path, field);
    expect(higher.surfaceAt(0) - profile.surfaceAt(0)).toBeCloseTo(0.6, 1);
  });

  it('流动水面严格按已挖河床真实地形裁剪，不穿地也不越出河槽', () => {
    const bed = preCarvedBedHeights();
    const river = injected();
    const field = terrainFieldFromHeights(bed);
    const built = buildPascalRiver(river, field);
    expect(built).not.toBeNull();
    const water = built!.group.getObjectByName('river-water-0') as THREE.Mesh;
    expect(water).toBeDefined();
    const pos = water.geometry.getAttribute('position');
    expect(pos.count).toBeGreaterThan(500);
    for (let i = 0; i < pos.count; i += 3) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      expect(Number.isFinite(y)).toBe(true);
      expect(Math.abs(x)).toBeLessThan(8);
      expect(y).toBeGreaterThanOrEqual(terrainTriangleHeightAt(x, z, bed) - 0.01);
    }
    expect(built!.group.getObjectByName('river-bed')).toBeDefined();
    expect(built!.group.getObjectByName('river-alluvial')).toBeDefined();
  });
});
