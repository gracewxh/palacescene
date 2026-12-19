/**
 * builders 最小单测：每个 builder 至少覆盖一条主路径 + 一个关键约束。
 * Node 环境（无 DOM / WebGL）：只构造几何与材质对象，不创建 renderer / texture / canvas。
 */
import { afterEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import type { Point2D } from '../types';
import { DOOR_STYLES, DOOR_TYPES, ROOF_TYPES, STAIR_STYLES, WINDOW_TYPES } from '../types';
import { useEditorStore } from '../store/useEditorStore';
import { WALL_H_DEFAULT } from '../serializer/defaults';
import { chainInnerSign, computeWallQuadMap, miteredQuads, WALL_T, buildWall } from './wallBuilder';
import { applyWindowOpen, buildWindow, getWindowPivots } from './windowBuilder';
import { applyDoorOpen, buildDoor, DOOR_T, getDoorPivots } from './doorBuilder';
import {
  buildStair,
  computeLCorner,
  splitLStair,
  STAIR_RAIL_POST_SPACING,
  STAIR_STEPS_DEFAULT,
  STAIR_WIDTH_DEFAULT,
} from './stairBuilder';
import { buildPillar, PILLAR_SIZE_DEFAULT, pillarBaseY, pillarTopY } from './pillarBuilder';
import {
  buildRailing,
  getRailingCollider,
  RAILING_HEIGHT_DEFAULT,
  RAILING_POST_SPACING_DEFAULT,
} from './railingBuilder';
import {
  buildRoof,
  makeFinial,
  makeRidgeBar,
  polyNormal,
  prismFromPolygon,
  roofBaseY,
  roofMetrics,
  roofShell,
  roofYaw,
  ROOF_WALL_RISE,
} from './roofBuilder';
import {
  beamFrameGeos,
  buildTruss,
  polyContainsXZ,
  polyLineSpans,
  roundTimberGeo,
  roofSurfaceY,
  slopeFrame,
  squareTimberGeo,
  TRUSS_BEAM_H,
  TRUSS_PURLIN_R,
  trussTimbers,
} from './trussBuilder';
import {
  applyTerrainColors,
  applyTerrainHeights,
  BRUSH_R,
  BRUSH_STRENGTH,
  buildTerrain,
  createTerrainGeometry,
  createTerrainHeights,
  groundYAt,
  heightAt,
  heightsChanged,
  sculptTerrain,
  snapshotHeights,
  TERRAIN_COLS,
  TERRAIN_SEG,
  TERRAIN_SIZE,
  TERRAIN_SPACING,
  TERRAIN_VERTEX_COUNT,
  terrainSplatMaterial,
} from './terrainBuilder';
import {
  brushRadiusPx,
  createMaskData,
  createMaskPngCache,
  getMaskPng,
  GROUND_BRUSH_COLORS,
  GROUND_BRUSH_R,
  groundBrushColor,
  groundBrushRing,
  MASK_SIZE,
  maskDab,
  maskPixelToWorld,
  maskUvFromWorld,
  paintGroundAt,
  createGroundPaintState,
  updateGroundBrushRing,
  worldToMaskPixel,
  writeMaskFromImageData,
} from './groundPaintBuilder';
import type { BuildTrussParams } from './trussBuilder';

afterEach(() => {
  useEditorStore.getState().setWallHeight(WALL_H_DEFAULT);
});

/** 取几何顶点包围盒（不依赖 matrixWorld） */
function geometryBox(geo: THREE.BufferGeometry): THREE.Box3 {
  const pos = geo.attributes.position;
  const box = new THREE.Box3();
  box.setFromBufferAttribute(pos as THREE.BufferAttribute);
  return box;
}

function findMeshes(root: THREE.Object3D): THREE.Mesh[] {
  const out: THREE.Mesh[] = [];
  root.traverse((o) => {
    if (o instanceof THREE.Mesh) out.push(o);
  });
  return out;
}

/* =========================================================
   wallBuilder
   ========================================================= */
describe('wallBuilder', () => {
  it('单段墙：从 store 读层高，几何尺寸 / 墙脚 / 双材质正确', () => {
    useEditorStore.getState().setWallHeight(3);
    const obj = buildWall({ a: { x: 0, z: 0 }, b: { x: 4, z: 0 }, level: 1 });
    expect(obj).toBeInstanceOf(THREE.Mesh);
    const mesh = obj as THREE.Mesh;
    const seg = mesh.userData.wallSegment as { level: number; baseY: number; topY: number };
    expect(seg.level).toBe(1);
    expect(seg.baseY).toBeCloseTo(-0.25, 6);
    expect(seg.topY).toBeCloseTo(3, 6);
    expect(Array.isArray(mesh.material)).toBe(true);
    expect((mesh.material as THREE.Material[]).length).toBe(2);
    const box = geometryBox(mesh.geometry);
    expect(box.min.x).toBeCloseTo(0, 5);
    expect(box.max.x).toBeCloseTo(4, 5);
    expect(box.min.z).toBeCloseTo(-WALL_T / 2, 5);
    expect(box.max.z).toBeCloseTo(WALL_T / 2, 5);
    expect(box.min.y).toBeCloseTo(-0.25, 5);
    expect(box.max.y).toBeCloseTo(3, 5);
  });

  it('闭合折线墙：斜接 / 内侧判定 / 每段一个 Mesh', () => {
    const ring: Point2D[] = [
      { x: 0, z: 0 },
      { x: 4, z: 0 },
      { x: 4, z: 3 },
      { x: 0, z: 3 },
    ];
    expect(chainInnerSign(ring, true)).toBe(1);
    expect(chainInnerSign([...ring].reverse(), true)).toBe(-1);
    const quads = miteredQuads(ring, true, WALL_T);
    expect(quads.length).toBe(4);
    const group = buildWall({ points: ring, closed: true, wallH: 2.8 });
    expect(group).toBeInstanceOf(THREE.Group);
    expect(group.userData.wallCount).toBe(4);
    expect(group.userData.closed).toBe(true);
    const box = geometryBox((group.children[0] as THREE.Mesh).geometry);
    // 第一个角 (0,0) 外角斜接到 (-0.05,-0.05) 一带（向外扩出半墙厚）
    expect(Math.min(box.min.x, box.min.z)).toBeLessThanOrEqual(0);
  });

  it('computeWallQuadMap：两面分次建的墙（含反向存储）在共享端点斜接闭合', () => {
    const hasPoint = (quad: THREE.Vector2[] | undefined, x: number, z: number): boolean =>
      !!quad?.some((p) => Math.abs(p.x - x) < 1e-6 && Math.abs(p.y - z) < 1e-6);
    const map = computeWallQuadMap(
      [
        { id: 1, level: 1, a: { x: 0, z: 0 }, b: { x: 4, z: 0 } },
        // 第二面墙反向存储（a 在远端、b 在拐角）也要按链内走向正确斜接
        { id: 2, level: 1, a: { x: 4, z: 3 }, b: { x: 4, z: 0 } },
      ],
      WALL_T,
    );
    expect(map.get(1)?.length).toBe(4);
    expect(map.get(2)?.length).toBe(4);
    // 拐角 (4,0) 的外角 (4.05,-0.05) 与内角 (3.95,0.05) 两面墙共用 → 无缺口
    for (const id of [1, 2]) {
      expect(hasPoint(map.get(id), 4.05, -0.05)).toBe(true);
      expect(hasPoint(map.get(id), 3.95, 0.05)).toBe(true);
    }
    // 不共享端点的两端保持平头（垂直墙远端 z=3 不向外延伸）
    expect(map.get(2)?.every((p) => p.y <= 3 + 1e-6)).toBe(true);
  });

  it('computeWallQuadMap：四段墙围成的闭合环任意顺序都能拼成环并四角斜接', () => {
    const ring = [
      { id: 10, level: 1, a: { x: 0, z: 0 }, b: { x: 4, z: 0 } },
      { id: 13, level: 1, a: { x: 0, z: 3 }, b: { x: 0, z: 0 } },
      { id: 11, level: 1, a: { x: 4, z: 3 }, b: { x: 4, z: 0 } },
      { id: 12, level: 1, a: { x: 0, z: 3 }, b: { x: 4, z: 3 } },
    ];
    const map = computeWallQuadMap(ring, WALL_T);
    expect(map.size).toBe(4);
    const has = (id: number, x: number, z: number): boolean =>
      !!map.get(id)?.some((p) => Math.abs(p.x - x) < 1e-6 && Math.abs(p.y - z) < 1e-6);
    const outer: Array<[number, number]> = [
      [-0.05, -0.05],
      [4.05, -0.05],
      [4.05, 3.05],
      [-0.05, 3.05],
    ];
    const inner: Array<[number, number]> = [
      [0.05, 0.05],
      [3.95, 0.05],
      [3.95, 2.95],
      [0.05, 2.95],
    ];
    // 每个角点的外角 / 内角都恰好被相邻两面墙的斜接四边形共用 → 四角闭合无缺口
    for (const [x, z] of [...outer, ...inner]) {
      const count = [10, 11, 12, 13].filter((id) => has(id, x, z)).length;
      expect(count).toBe(2);
    }
  });
});

/* =========================================================
   windowBuilder
   ========================================================= */
describe('windowBuilder', () => {
  it('8 种窗型都能建出 Group，固定 / 升降 / 推拉类型按约定生成枢轴', () => {
    for (const type of WINDOW_TYPES) {
      const obj = buildWindow({ type, width: 1.5, height: 1.5, open: 0.5, id: 7 });
      expect(obj).toBeInstanceOf(THREE.Group);
      expect(obj.name).toBe('window');
      expect(obj.userData.windowId).toBe(7);
      const pivots = getWindowPivots(obj);
      // 固定 / 内开 / 百叶没有可动枢轴
      if (type === 'fixed' || type === 'opening' || type === 'louvered') {
        expect(pivots.length).toBe(0);
      } else if (type === 'double-hung') expect(pivots.length).toBe(2);
      else expect(pivots.length).toBe(1);
      const glass = obj.userData.glass as THREE.Mesh;
      expect(glass.visible).toBe(type === 'fixed' || type === 'opening');
    }
  });

  it('5 种分格（仅 fixed / opening）+ 开合角度 + A/B 开向', () => {
    for (const style of ['single', 'grid', 'transom', 'bands', 'tall-grid'] as const) {
      const fixed = buildWindow({ type: 'fixed', style });
      expect(fixed.children.length).toBeGreaterThan(0);
    }
    const casement = buildWindow({ type: 'casement', flip: false, open: 1 });
    const pA = getWindowPivots(casement)[0];
    expect(pA.axis).toBe('rot-y');
    if (pA.axis === 'rot-y') {
      expect(pA.sign).toBe(1);
      expect(pA.obj.rotation.y).toBeCloseTo(Math.PI / 2, 5);
    }
    const flipped = buildWindow({ type: 'casement', flip: true, open: 1 });
    const pB = getWindowPivots(flipped)[0];
    if (pB.axis === 'rot-y') {
      expect(pB.sign).toBe(-1);
      expect(pB.obj.rotation.y).toBeCloseTo(-Math.PI / 2, 5);
    }
    const sliding = buildWindow({ type: 'sliding', open: 1 });
    const pS = getWindowPivots(sliding)[0];
    if (pS.axis === 'slide-x') {
      expect(pS.obj.position.x).toBeCloseTo(pS.baseX - pS.range, 5);
    }
    const updated = buildWindow({ type: 'awning', open: 0.25 });
    applyWindowOpen(updated, 0.5);
    const pW = getWindowPivots(updated)[0];
    if (pW.axis === 'rot-x') {
      expect(pW.obj.rotation.x).toBeCloseTo(-(0.5 * Math.PI) / 3, 5);
    }
  });
});

/* =========================================================
   doorBuilder
   ========================================================= */
describe('doorBuilder', () => {
  it('7 种门型 × 6 种样式都能建出 Group，french 强制玻璃样式', () => {
    for (const type of DOOR_TYPES) {
      for (const style of DOOR_STYLES) {
        const obj = buildDoor({ type, style, width: 0.9, height: 2.1, id: 3 });
        expect(obj).toBeInstanceOf(THREE.Group);
        expect(obj.name).toBe('door');
        expect(obj.userData.doorId).toBe(3);
        expect(obj.userData.type).toBe(type);
        expect(obj.userData.style).toBe(type === 'french' ? 'glass' : style);
        expect(getDoorPivots(obj).length).toBeGreaterThan(0);
        expect(DOOR_T).toBeGreaterThan(0);
      }
    }
  });

  it('开合：平开 90° / 推拉平移 / 折叠双扇反向', () => {
    const hinged = buildDoor({ type: 'hinged', flip: false, open: 1 });
    const pH = getDoorPivots(hinged)[0];
    if (pH.axis === 'rot-y') {
      expect(pH.sign).toBe(1);
      expect(pH.obj.rotation.y).toBeCloseTo(Math.PI / 2, 5);
    }
    const flipped = buildDoor({ type: 'hinged', flip: true, open: 0.5 });
    const pF = getDoorPivots(flipped)[0];
    if (pF.axis === 'rot-y') {
      expect(pF.obj.rotation.y).toBeCloseTo(-Math.PI / 4, 5);
    }
    const barn = buildDoor({ type: 'barn', open: 1 });
    const pB = getDoorPivots(barn)[0];
    if (pB.axis === 'slide-x-door') {
      expect(pB.dir).toBe(-1);
      expect(pB.obj.position.x).toBeCloseTo(-pB.range, 5);
    }
    const folding = buildDoor({ type: 'folding', open: 1 });
    const pFold = getDoorPivots(folding)[0];
    if (pFold.axis === 'fold') {
      expect(pFold.obj.rotation.y).toBeCloseTo(Math.PI * 0.47, 5);
      expect(pFold.sub.rotation.y).toBeCloseTo(-Math.PI * 0.94, 5);
    }
    const updated = buildDoor({ type: 'pocket', open: 0 });
    applyDoorOpen(updated, 0.5);
    const pP = getDoorPivots(updated)[0];
    if (pP.axis === 'slide-x-door') {
      expect(pP.obj.position.x).toBeCloseTo(-0.5 * pP.range, 5);
    }
  });
});

/* =========================================================
   stairBuilder
   ========================================================= */
describe('stairBuilder', () => {
  it('直跑楼梯：默认常量 / 踏步网格 / 栏杆与层高', () => {
    expect(STAIR_STEPS_DEFAULT).toBe(13);
    expect(STAIR_WIDTH_DEFAULT).toBe(1);
    expect(STAIR_RAIL_POST_SPACING).toBeGreaterThan(0);
    const stair = buildStair({
      from: { x: 0, z: 0 },
      to: { x: 0, z: 3.25 },
      style: 'straight',
      wallHeight: 2.8,
      floorY: 0,
      id: 11,
    });
    expect(stair).toBeInstanceOf(THREE.Group);
    expect(stair.name).toBe('stair');
    expect(stair.userData.style).toBe('straight');
    expect(stair.userData.steps).toBe(13);
    expect(stair.userData.floorY).toBe(0);
    expect(stair.userData.stairId).toBe(11);
    const meshes = findMeshes(stair);
    // 13 级 × (梯身 + 踏步板) + 栏杆构件
    expect(meshes.length).toBeGreaterThan(26);
    const box = new THREE.Box3();
    for (const m of meshes) {
      if (!(m.geometry instanceof THREE.BoxGeometry)) continue;
      m.updateMatrixWorld(true);
      const b = geometryBox(m.geometry).clone().applyMatrix4(m.matrix);
      box.union(b);
    }
    expect(box.max.y).toBeGreaterThan(2.78);
    expect(box.max.y).toBeLessThan(2.8 + 1.2);
  });

  it('L 型：拐点 / 两跑分配 / 平台与栏杆', () => {
    const from = { x: 0, z: 0 };
    const to = { x: 4, z: 3 };
    expect(computeLCorner({ from, to })).toEqual({ x: 4, z: 0 });
    const split = splitLStair({ from, to, steps: 13 });
    expect(split).not.toBeNull();
    if (split) {
      expect(split.corner).toEqual({ x: 4, z: 0 });
      expect(split.steps1 + split.steps2).toBe(13);
      expect(split.steps1).toBeGreaterThanOrEqual(2);
      expect(split.steps2).toBeGreaterThanOrEqual(2);
    }
    expect(splitLStair({ from, to: { x: 0, z: 0 }, steps: 13 })).toBeNull();
    for (const style of STAIR_STYLES) {
      const stair = buildStair({ from, to, style, steps: 13, wallHeight: 2.8, floorY: 0 });
      expect(stair).toBeInstanceOf(THREE.Group);
      expect(stair.userData.style).toBe(style);
      expect(findMeshes(stair).length).toBeGreaterThan(20);
    }
  });
});

/* =========================================================
   railingBuilder
   ========================================================= */
describe('railingBuilder', () => {
  it('rail / glass / slat 三种样式 + 立柱数量 + 隐形碰撞板', () => {
    expect(RAILING_HEIGHT_DEFAULT).toBe(1.1);
    expect(RAILING_POST_SPACING_DEFAULT).toBe(1.2);
    const rail = buildRailing({ from: { x: 0, z: 0 }, to: { x: 4, z: 0 }, id: 5 });
    expect(rail).toBeInstanceOf(THREE.Group);
    expect(rail.name).toBe('railing');
    expect(rail.userData.railingId).toBe(5);
    const collider = getRailingCollider(rail);
    expect(collider).not.toBeNull();
    if (collider) {
      expect((collider.material as THREE.MeshBasicMaterial).visible).toBe(false);
      // 不可枚举属性：不进 userData，避免序列化循环引用
      expect(Object.keys(rail).includes('railingCollider')).toBe(false);
      expect(rail.children.includes(collider)).toBe(true);
    }
    // 4m / 1.2m → ceil(3.33)+1 = 5 根柱；加扶手、4 段中栏、碰撞板
    expect(rail.children.length).toBe(5 + 1 + 4 + 1);
    const handRail = rail.children.find(
      (c): c is THREE.Mesh =>
        c instanceof THREE.Mesh && (c.geometry as THREE.BoxGeometry).parameters?.width === 4,
    );
    expect(handRail).toBeDefined();
    if (handRail) expect(handRail.position.y).toBeCloseTo(1.1, 5);

    const glass = buildRailing({ from: { x: 0, z: 0 }, to: { x: 4, z: 0 }, style: 'glass' });
    const glassMesh = findMeshes(glass).find(
      (m) =>
        m.geometry instanceof THREE.BufferGeometry && !(m.geometry instanceof THREE.BoxGeometry),
    );
    expect(glassMesh).toBeDefined();
    if (glassMesh) {
      expect(glassMesh.geometry.index?.count).toBe(6);
      expect(glassMesh.geometry.attributes.position.count).toBe(4);
    }

    const slat = buildRailing({ from: { x: 0, z: 0 }, to: { x: 4, z: 0 }, style: 'slat' });
    expect(slat.children.length).toBeGreaterThan(rail.children.length);
  });

  it('坡地：扶手水平取最高地面；过短时返回空组', () => {
    const sloped = buildRailing({
      from: { x: 0, z: 0 },
      to: { x: 4, z: 0 },
      groundAt: (x) => x * 0.1,
      height: 1.1,
    });
    const hand = findMeshes(sloped)[0];
    const handRail = sloped.children.find(
      (c) =>
        c instanceof THREE.Mesh &&
        (c.geometry as THREE.BoxGeometry).parameters?.width === 4 &&
        Math.abs((c.geometry as THREE.BoxGeometry).parameters.depth - 0.06) < 1e-6,
    );
    expect(hand).toBeDefined();
    expect(handRail).toBeDefined();
    if (handRail) expect(handRail.position.y).toBeCloseTo(1.5, 5);

    const tiny = buildRailing({ from: { x: 0, z: 0 }, to: { x: 0.05, z: 0 }, id: 9 });
    expect(tiny.children.length).toBe(0);
    expect(tiny.userData.railingId).toBe(9);
  });
});

/* =========================================================
   pillarBuilder
   ========================================================= */
describe('pillarBuilder', () => {
  it('方柱 / 圆柱：落地面与柱顶标高正确', () => {
    expect(PILLAR_SIZE_DEFAULT).toBe(0.2);
    expect(pillarBaseY(1, 0, 0, 2.5, () => 0.5)).toBe(0.5);
    expect(pillarBaseY(2, 0, 0, 2.5)).toBe(2.52);
    expect(pillarTopY(1, 2.5)).toBeCloseTo(2.47, 6);

    const square = buildPillar({
      x: 1,
      z: 2,
      level: 1,
      type: 'square',
      groundAt: () => 0.5,
      wallHeight: 2.5,
      id: 2,
    });
    expect(square).toBeInstanceOf(THREE.Group);
    expect(square.userData.pillarId).toBe(2);
    const mesh = square.children[0] as THREE.Mesh;
    expect(mesh.geometry).toBeInstanceOf(THREE.BoxGeometry);
    const h = 2.47 - 0.5;
    const box = geometryBox(mesh.geometry);
    expect(box.max.x - box.min.x).toBeCloseTo(0.2, 6);
    expect(box.max.y - box.min.y).toBeCloseTo(h, 6);
    expect(mesh.position.x).toBe(1);
    expect(mesh.position.z).toBe(2);
    expect(mesh.position.y).toBeCloseTo(0.5 + h / 2, 6);

    const round = buildPillar({ x: 0, z: 0, type: 'round', level: 2, wallHeight: 2.5 });
    const roundMesh = round.children[0] as THREE.Mesh;
    expect(roundMesh.geometry).toBeInstanceOf(THREE.CylinderGeometry);
    const rh = 2.5 + 2.5 - 0.03 - 2.52;
    expect(
      geometryBox(roundMesh.geometry).max.y - geometryBox(roundMesh.geometry).min.y,
    ).toBeCloseTo(rh, 5);
  });

  it('地形高过天花板时返回空组（不画负高盒子）', () => {
    const high = buildPillar({ x: 0, z: 0, level: 1, groundAt: () => 10, wallHeight: 2.5, id: 4 });
    expect(high.children.length).toBe(0);
    expect(high.userData.pillarId).toBe(4);
  });
});

/* =========================================================
   roofBuilder
   ========================================================= */
describe('roofBuilder', () => {
  it('roofMetrics：屋脊顺长边 / 出檐与檐口标高 / swap 旋转', () => {
    const mm = roofMetrics({ w: 4, d: 3, overhang: 0.5, endStyle: 'flush', pitch: 30 });
    expect(mm.swap).toBe(false);
    expect(mm.spanW).toBeCloseTo(4, 6);
    expect(mm.spanD).toBeCloseTo(4, 6);
    expect(mm.foD).toBeCloseTo(3, 6);
    expect(mm.hw).toBeCloseTo(2, 6);
    expect(mm.hd).toBeCloseTo(2, 6);
    expect(mm.rise).toBeCloseTo(2 * Math.tan(Math.PI / 6), 6);
    expect(mm.yE).toBeCloseTo(ROOF_WALL_RISE - 0.5 * Math.tan(Math.PI / 6), 6);
    expect(mm.wallLocal).toBeCloseTo(-mm.yE, 6);

    const span = roofMetrics({ w: 4, d: 3, overhang: 0.5, endStyle: 'span', pitch: 30 });
    expect(span.spanW).toBeCloseTo(5, 6);
    expect(span.endOv).toBeCloseTo(0.5, 6);
    expect(span.spanD).toBeCloseTo(4, 6);

    const swapped = roofMetrics({ w: 3, d: 6, overhang: 0.5, endStyle: 'flush', pitch: 30 });
    expect(swapped.swap).toBe(true);
    expect(swapped.spanW).toBeCloseTo(6, 6);
    expect(swapped.spanD).toBeCloseTo(4, 6);
    expect(swapped.foD).toBeCloseTo(3, 6);
    expect(roofBaseY({ w: 4, d: 3, overhang: 0.5, pitch: 30, eaveY: 3 })).toBeCloseTo(
      3 + ROOF_WALL_RISE - 0.5 * Math.tan(Math.PI / 6),
      6,
    );
    expect(roofYaw({ w: 3, d: 6, rot: 0.2 })).toBeCloseTo(0.2 + Math.PI / 2, 6);
  });

  it('roofShell：五种形式的瓦面 / 封山墙 / 屋脊数量', () => {
    const base = { w: 4, d: 3, overhang: 0.5, pitch: 30, thick: 0.12, ridge: true };
    const mm = roofMetrics(base);
    const gable = roofShell({ ...base, type: 'gable', gableFill: true }, mm);
    expect(gable.surfRings.length).toBe(2);
    expect(gable.fillRings.length).toBe(2);
    expect(gable.bars.length).toBe(5);
    expect(gable.finialY).toBeNull();

    const shed = roofShell({ ...base, type: 'shed', gableFill: true }, mm);
    expect(shed.surfRings.length).toBe(1);
    expect(shed.fillRings.length).toBe(3);
    expect(shed.bars.length).toBe(1);

    const hip = roofShell({ ...base, type: 'hip' }, mm);
    expect(hip.surfRings.length).toBe(4);
    expect(hip.bars.length).toBe(5);

    // 歇山只在面宽明显大于进深时成立；接近正方形（hw - hd < 0.04）退化为四坡
    const wide = { w: 6, d: 3, overhang: 0.5, pitch: 30, thick: 0.12, ridge: true };
    const wideMm = roofMetrics(wide);
    const gableHip = roofShell({ ...wide, type: 'gable_hip', gableFill: true }, wideMm);
    expect(gableHip.surfRings.length).toBe(4);
    expect(gableHip.fillRings.length).toBe(2);
    expect(gableHip.bars.length).toBe(9);
    const squareHip = roofShell({ ...base, type: 'gable_hip', gableFill: true }, mm);
    expect(squareHip.fillRings.length).toBe(0);

    const pyramid = roofShell({ ...base, type: 'pyramid' }, mm);
    expect(pyramid.surfRings.length).toBe(4);
    expect(pyramid.bars.length).toBe(4);
    expect(pyramid.finialY).toBeCloseTo(mm.rise, 6);

    const noRidge = roofShell({ ...base, type: 'gable', ridge: false }, mm);
    expect(noRidge.bars.length).toBe(0);
  });

  it('buildRoof：5 种形式都能建出网格并按 (cx, roofBaseY, cz) + roofYaw 就位', () => {
    for (const type of ROOF_TYPES) {
      const params = { w: 4, d: 3, type, pitch: 30, eaveY: 3, cx: 1, cz: 2, id: 6 };
      const roof = buildRoof(params);
      expect(roof).toBeInstanceOf(THREE.Group);
      expect(roof.name).toBe('roof');
      expect(roof.userData.roofId).toBe(6);
      const meshes = findMeshes(roof);
      expect(meshes.length).toBeGreaterThan(0);
      const surface = meshes.find((m) => m.userData.roofSurface === true);
      expect(surface).toBeDefined();
      expect(surface?.geometry.attributes.position.count ?? 0).toBeGreaterThan(0);
      expect(roof.position.x).toBe(1);
      expect(roof.position.z).toBe(2);
      expect(roof.position.y).toBeCloseTo(roofBaseY(params), 6);
      expect(roof.rotation.y).toBeCloseTo(roofYaw(params), 6);
    }
  });

  it('polyNormal / prismFromPolygon / makeRidgeBar / makeFinial', () => {
    const ring = [
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(2, 0, 0),
      new THREE.Vector3(2, 0, 2),
      new THREE.Vector3(0, 0, 2),
    ];
    const n = polyNormal(ring);
    expect(Math.abs(n.y)).toBeCloseTo(1, 6);
    const prism = prismFromPolygon(ring, new THREE.Vector3(0, -0.1, 0), (p) => [p.x, p.z]);
    expect(prism.attributes.position.count).toBeGreaterThan(0);
    expect(prism.index?.count ?? 0).toBeGreaterThan(0);
    const mat = new THREE.MeshStandardMaterial();
    expect(
      makeRidgeBar(new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, 0.01), 0.2, 0.1, mat),
    ).toBeNull();
    const bar = makeRidgeBar(
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(2, 0, 0),
      0.26,
      0.18,
      mat,
    );
    expect(bar).not.toBeNull();
    const finial = makeFinial(1, mat);
    expect(finial.children.length).toBe(3);
  });
});

/* =========================================================
   trussBuilder
   ========================================================= */
describe('trussBuilder', () => {
  it('木构件几何：圆木 / 方木按长度生成，过短返回 null', () => {
    expect(
      roundTimberGeo(new THREE.Vector3(0, 0, 0), new THREE.Vector3(0.01, 0, 0), 0.05),
    ).toBeNull();
    const round = roundTimberGeo(new THREE.Vector3(0, 0, 0), new THREE.Vector3(1, 0, 0), 0.075);
    expect(round).not.toBeNull();
    if (round) {
      expect(round.attributes.position.count).toBeGreaterThan(0);
      expect(round.attributes.uv.count).toBe(round.attributes.position.count);
    }
    const square = squareTimberGeo(
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0, 1, 0),
      0.15,
      0.24,
    );
    expect(square).not.toBeNull();
    if (square) {
      expect(square.attributes.uv.count).toBe(square.attributes.position.count);
    }
  });

  it('坡面工具：polyLineSpans / polyContainsXZ / slopeFrame / roofSurfaceY', () => {
    const square: Array<[number, number]> = [
      [0, 0],
      [2, 0],
      [2, 2],
      [0, 2],
    ];
    expect(polyLineSpans(square, 1, 1)).toEqual([[0, 2]]);
    expect(polyLineSpans(square, 1, 3)).toEqual([]);
    const ring = [
      new THREE.Vector3(-1, 0, -1),
      new THREE.Vector3(1, 0, -1),
      new THREE.Vector3(1, 2, 0),
      new THREE.Vector3(-1, 2, 0),
    ];
    expect(polyContainsXZ(ring, 0, -0.5)).toBe(true);
    expect(polyContainsXZ(ring, 0, 0.9)).toBe(false);
    const fr = slopeFrame(ring, new THREE.Vector3(0, 1, -1));
    expect(fr.n.y).toBeGreaterThan(0);
    const p = fr.at(0, 0, 0);
    expect(Number.isFinite(p.x)).toBe(true);
    const mm = roofMetrics({ w: 4, d: 3, pitch: 30, overhang: 0.5, endStyle: 'flush' });
    const shell = roofShell(
      { w: 4, d: 3, pitch: 30, overhang: 0.5, endStyle: 'flush', type: 'gable' },
      mm,
    );
    // 正脊线处屋面高度 = rise
    expect(roofSurfaceY(shell, 0, 0)).toBeCloseTo(mm.rise, 4);
  });

  it('5 种形式屋架：梁架开关影响构件数量，返回 Group + 合并 Mesh', () => {
    const base: BuildTrussParams = { w: 4, d: 3, pitch: 30, overhang: 0.5, eaveY: 3, id: 8 };
    for (const type of ROOF_TYPES) {
      const truss = buildTruss({ ...base, type, beams: true });
      expect(truss).toBeInstanceOf(THREE.Group);
      expect(truss.name).toBe('truss');
      expect(truss.userData.trussId).toBe(8);
      const meshes = findMeshes(truss);
      expect(meshes.length).toBe(1);
      const mesh = meshes[0];
      expect(mesh.userData.trussFrame).toBe(true);
      expect(mesh.userData.timbers as number).toBeGreaterThan(0);
      expect(truss.userData.timbers as number).toBe(mesh.userData.timbers as number);
      expect(truss.position.y).toBeCloseTo(roofBaseY(base), 6);
    }
    const withBeams = buildTruss({ ...base, type: 'gable', beams: true });
    const noBeams = buildTruss({ ...base, type: 'gable', beams: false });
    expect(withBeams.userData.timbers as number).toBeGreaterThan(
      noBeams.userData.timbers as number,
    );
    expect(TRUSS_BEAM_H).toBeGreaterThan(0);
    expect(TRUSS_PURLIN_R).toBeGreaterThan(0);
  });

  it('trussTimbers / beamFrameGeos 可直接调用', () => {
    const params: BuildTrussParams = { w: 5, d: 4, pitch: 28, overhang: 0.5, type: 'hip' };
    const mm = roofMetrics(params);
    const shell = roofShell({ ...params, gableFill: false, ridge: true }, mm);
    const geos = trussTimbers(params, mm, shell);
    expect(geos.length).toBeGreaterThan(0);
    const pushed: THREE.BufferGeometry[] = [];
    beamFrameGeos(
      mm,
      shell,
      (g) => {
        if (g) pushed.push(g);
      },
      0.1,
      0.2,
      null,
      [],
    );
    expect(pushed.length).toBeGreaterThan(0);
  });
});

/* =========================================================
   terrainBuilder
   ========================================================= */
describe('terrainBuilder', () => {
  it('常量与几何：200m / 128 段 / 129 列，高度图读写', () => {
    expect(TERRAIN_SIZE).toBe(200);
    expect(TERRAIN_SEG).toBe(128);
    expect(TERRAIN_COLS).toBe(129);
    expect(TERRAIN_VERTEX_COUNT).toBe(129 * 129);
    expect(TERRAIN_SPACING).toBeCloseTo(200 / 128, 9);

    const geo = createTerrainGeometry();
    expect(geo.attributes.position.count).toBe(TERRAIN_VERTEX_COUNT);
    expect(geometryBox(geo).max.y).toBeCloseTo(0, 6);

    const heights = createTerrainHeights();
    expect(heights.length).toBe(TERRAIN_VERTEX_COUNT);
    const mid = 64 * TERRAIN_COLS + 64; // 网格节点 (x=0, z=0)
    heights[mid] = 4;
    expect(heightAt(0, 0, heights)).toBeCloseTo(4, 5);
    expect(heightAt(TERRAIN_SPACING / 2, 0, heights)).toBeCloseTo(2, 5);
    expect(heightAt(TERRAIN_SPACING, 0, heights)).toBeCloseTo(0, 5);
    expect(groundYAt(1, 0, 0, heights, 2.5)).toBeCloseTo(4, 5);
    expect(groundYAt(2, 0, 0, heights, 2.5)).toBeCloseTo(2.5, 5);

    const mesh = buildTerrain({ heights });
    expect(mesh).toBeInstanceOf(THREE.Mesh);
    expect(mesh.name).toBe('terrain');
    expect(mesh.receiveShadow).toBe(true);
    expect((mesh as THREE.Mesh).geometry.attributes.position.getY(mid)).toBeCloseTo(4, 5);

    const geo2 = createTerrainGeometry();
    applyTerrainHeights(geo2, heights);
    expect(geo2.attributes.position.getY(mid)).toBeCloseTo(4, 5);
  });

  it('默认地形顶点色随高度分层，建筑与地面不再同为白色', () => {
    const flat = createTerrainGeometry();
    applyTerrainColors(flat);
    const color = flat.getAttribute('color');
    expect(color.count).toBe(TERRAIN_VERTEX_COUNT);
    const mid = 64 * TERRAIN_COLS + 64;
    const flatG = color.getY(mid);
    const flatR = color.getX(mid);

    const low = createTerrainGeometry();
    const lowHeights = createTerrainHeights();
    lowHeights[mid] = -3;
    applyTerrainHeights(low, lowHeights);
    applyTerrainColors(low);
    expect(low.getAttribute('color').getY(mid)).toBeLessThan(flatG);

    const high = createTerrainGeometry();
    const highHeights = createTerrainHeights();
    for (const dz of [-1, 0, 1]) {
      for (const dx of [-1, 0, 1]) {
        highHeights[(64 + dz) * TERRAIN_COLS + (64 + dx)] = 6;
      }
    }
    applyTerrainHeights(high, highHeights);
    applyTerrainColors(high);
    expect(high.getAttribute('color').getX(mid)).toBeGreaterThan(flatR);

    const mesh = buildTerrain({ heights: highHeights }) as THREE.Mesh;
    const mat = mesh.material as THREE.MeshStandardMaterial;
    expect(mat.vertexColors).toBe(true);
    expect(mesh.geometry.getAttribute('color').count).toBe(TERRAIN_VERTEX_COUNT);
  });

  it('雕刻：raise / lower / flatten / smooth 与快照比较', () => {
    const geo = createTerrainGeometry();
    const snap = snapshotHeights(geo);
    expect(heightsChanged(geo, snap)).toBe(false);
    expect(sculptTerrain(geo, { x: 0, z: 0 }, 'raise')).toBe(true);
    expect(heightsChanged(geo, snap)).toBe(true);
    const mid = 64 * TERRAIN_COLS + 64;
    expect(geo.attributes.position.getY(mid)).toBeCloseTo(BRUSH_STRENGTH, 5);
    expect(sculptTerrain(geo, { x: 50, z: 50 }, 'lower')).toBe(true);
    // 笔刷半径外不动
    expect(geo.attributes.position.getY(0)).toBeCloseTo(0, 6);

    expect(sculptTerrain(geo, { x: 0, z: 0 }, 'lower')).toBe(true);
    expect(geo.attributes.position.getY(mid)).toBeCloseTo(0, 5);

    sculptTerrain(geo, { x: 0, z: 0 }, 'raise');
    sculptTerrain(geo, { x: 0, z: 0 }, 'flatten', { radius: BRUSH_R, strength: 1 });
    expect(Math.abs(geo.attributes.position.getY(mid) - BRUSH_STRENGTH)).toBeLessThan(0.05);
    sculptTerrain(geo, { x: 0, z: 0 }, 'smooth', { strength: 0.5 });
    expect(Number.isFinite(geo.attributes.position.getY(mid))).toBe(true);
  });

  it('splat 材质：onBeforeCompile 注入贴图与 uniforms', () => {
    const tex = (): THREE.Texture => new THREE.Texture();
    const mat = terrainSplatMaterial({
      textures: {
        grass: tex(),
        rock: tex(),
        sand: tex(),
        road: tex(),
        water: tex(),
        mask: tex(),
      },
      waterCustom: true,
    });
    expect(mat).toBeInstanceOf(THREE.MeshStandardMaterial);
    const shader = {
      uniforms: {},
      vertexShader: '#include <common>\n#include <begin_vertex>',
      fragmentShader: '#include <common>\n#include <map_fragment>',
    } as unknown as Parameters<typeof mat.onBeforeCompile>[0];
    mat.onBeforeCompile(shader, {} as THREE.WebGLRenderer);
    expect(shader.uniforms.texGrass).toBeDefined();
    expect(shader.uniforms.texMask).toBeDefined();
    expect((shader.uniforms.uTerrainSize as { value: number }).value).toBe(TERRAIN_SIZE);
    expect((shader.uniforms.uWaterCustom as { value: number }).value).toBe(1);
    expect(shader.vertexShader).toContain('vTerrainH');
    expect(shader.fragmentShader).toContain('texMask');
  });
});

/* =========================================================
   groundPaintBuilder
   ========================================================= */
describe('groundPaintBuilder', () => {
  it('坐标换算 / 笔刷半径 / 初始遮罩', () => {
    expect(MASK_SIZE).toBe(512);
    expect(GROUND_BRUSH_R).toBe(3.2);
    expect(worldToMaskPixel(0, 0)).toEqual([256, 256]);
    expect(worldToMaskPixel(-100, 100)).toEqual([0, 512]);
    expect(maskPixelToWorld(256, 256)).toEqual({ x: 0, z: 0 });
    expect(maskUvFromWorld(0, 0)).toEqual([0.5, 0.5]);
    expect(maskUvFromWorld(100, 100)).toEqual([1, 0]);
    expect(brushRadiusPx(GROUND_BRUSH_R)).toBeCloseTo((3.2 / 200) * 512, 6);
    expect(brushRadiusPx(0.001)).toBe(1.2);

    const data = createMaskData();
    expect(data.length).toBe(MASK_SIZE * MASK_SIZE * 4);
    expect(data[0]).toBe(0);
    expect(data[3]).toBe(255);
  });

  it('遮罩笔刷：road 只加 R / river 只加 B / erase 清零', () => {
    const data = createMaskData();
    const i = (256 * MASK_SIZE + 256) * 4;
    maskDab(data, 256, 256, 8, 'road');
    expect(data[i]).toBeGreaterThan(240);
    expect(data[i + 2]).toBe(0);
    maskDab(data, 256, 256, 8, 'river');
    expect(data[i + 2]).toBeGreaterThan(240);
    expect(data[i]).toBeGreaterThan(240);
    maskDab(data, 256, 256, 8, 'erase');
    // 擦除覆盖：中心 alpha ≈ 1，R/B 基本被清回 0
    expect(data[i]).toBeLessThan(8);
    expect(data[i + 2]).toBeLessThan(8);
    // 半径之外不动
    const far = (0 * MASK_SIZE + 0) * 4;
    expect(data[far]).toBe(0);
  });

  it('连续笔画：两次落点之间自动补点，清笔后重新起头', () => {
    const data = createMaskData();
    const state = createGroundPaintState();
    const r1 = paintGroundAt(data, state, -10, 0, 'road');
    expect(r1.dabs).toBe(1);
    const r2 = paintGroundAt(data, state, 10, 0, 'road');
    expect(r2.dabs).toBeGreaterThan(2);
    expect(state.lastDab).not.toBeNull();
    const mid = (256 * MASK_SIZE + 256) * 4;
    expect(data[mid]).toBeGreaterThan(0);
    // 两端中间被补点刷到了，河道通道仍为 0
    expect(data[mid + 2]).toBe(0);
    // 换河道重新起笔再描一遍：B 通道上来了
    state.lastDab = null;
    paintGroundAt(data, state, -10, 0, 'river');
    paintGroundAt(data, state, 10, 0, 'river');
    expect(data[mid + 2]).toBeGreaterThan(0);
    // 擦除（Alt）落在中点：两个通道一起清掉
    state.lastDab = null;
    const r3 = paintGroundAt(data, state, 0, 0, 'erase');
    expect(r3.dabs).toBe(1);
    expect(data[mid]).toBeLessThan(8);
    expect(data[mid + 2]).toBeLessThan(8);
  });

  it('笔刷光圈：颜色 / 圆环 / 更新位置与缩放', () => {
    expect(groundBrushColor('path', false)).toBe(GROUND_BRUSH_COLORS.path);
    expect(groundBrushColor('river', false)).toBe(GROUND_BRUSH_COLORS.river);
    expect(groundBrushColor('river', true)).toBe(GROUND_BRUSH_COLORS.erase);

    const ring = groundBrushRing();
    expect(ring).toBeInstanceOf(THREE.Mesh);
    expect(ring.geometry).toBeInstanceOf(THREE.RingGeometry);
    expect(ring.renderOrder).toBe(999);
    expect(ring.userData.isHelper).toBe(true);
    expect(ring.visible).toBe(false);
    const mat = ring.material as THREE.MeshBasicMaterial;
    expect(mat.depthTest).toBe(false);
    expect(mat.transparent).toBe(true);
    expect(mat.opacity).toBeCloseTo(0.75, 6);

    updateGroundBrushRing(ring, { x: 1, y: 2, z: 3 }, GROUND_BRUSH_COLORS.river, 4);
    expect(ring.visible).toBe(true);
    expect(ring.position.toArray()).toEqual([1, 2.06, 3]);
    expect(ring.scale.x).toBe(4);
    expect(mat.color.getHex()).toBe(GROUND_BRUSH_COLORS.river);
  });

  it('PNG 缓存：rev 不变时复用，变了才重新编码；图片写回遮罩', () => {
    const cache = createMaskPngCache();
    let calls = 0;
    const encode = (): string => {
      calls += 1;
      return `png-${calls}`;
    };
    expect(getMaskPng(cache, 1, encode)).toBe('png-1');
    expect(getMaskPng(cache, 1, encode)).toBe('png-1');
    expect(calls).toBe(1);
    expect(getMaskPng(cache, 2, encode)).toBe('png-2');
    expect(calls).toBe(2);

    const data = createMaskData();
    const rgba = new Uint8ClampedArray(MASK_SIZE * MASK_SIZE * 4);
    rgba[0] = 255;
    rgba[1] = 200;
    rgba[2] = 100;
    rgba[3] = 255;
    writeMaskFromImageData(data, rgba);
    expect(data[0]).toBe(255);
    expect(data[1]).toBe(200);
    expect(data[2]).toBe(100);
    expect(data[3]).toBe(255);
  });
});
