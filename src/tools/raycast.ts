/**
 * 工具层射线辅助：屏幕坐标 → 世界落点 / 墙面命中 / 实体拾取。
 *
 * - 地面落点：1 层打地形网格（起伏跟随），其余层与「本层楼板水平面 y = levelBaseY」求交；
 * - 墙面命中：仅当前层墙体网格（已 CSG 挖洞的几何），返回墙 id 与沿墙偏移 u；
 * - 实体拾取：按与相机的距离取最近可选中对象，沿父链读取 userData 里的 id 标记。
 *
 * 所有射线都基于 ToolContext 里的 camera / canvas；不访问全局 DOM 查询。
 */
import * as THREE from 'three';
import type { Selection } from '../types';
import type { ToolContext, ToolPointerEvent } from './types';
import { useEditorStore } from '../store/useEditorStore';
import { useSceneStore } from '../scene/sceneStore';
import { levelBaseY, resolveWallHeight } from '../builders/shared';
import { heightAt, readTerrainHeights } from '../builders/terrainBuilder';
import { buildingStageRegistry } from '../building/buildingStageRegistry';
import { cullRootsByRay } from '../building/raycastCull';
import type { PointerViewport } from '../scene/viewCamera';

/**
 * 事件坐标 → 所在渲染视口的标准化设备坐标；矩形宽高非法时返回 null。
 * 分屏时视口是左 / 右半屏，必须按视口局部坐标换算，不能按整幅画布。
 */
export function pointerToNdc(
  canvas: HTMLCanvasElement,
  event: ToolPointerEvent,
  viewport?: PointerViewport | null,
): THREE.Vector2 | null {
  const rect = canvas.getBoundingClientRect();
  if (!rect || rect.width <= 0 || rect.height <= 0) return null;
  const vp = viewport ?? { x: 0, y: 0, width: rect.width, height: rect.height };
  if (vp.width <= 0 || vp.height <= 0) return null;
  const x = ((event.clientX - rect.left - vp.x) / vp.width) * 2 - 1;
  const y = -((event.clientY - rect.top - vp.y) / vp.height) * 2 + 1;
  return new THREE.Vector2(x, y);
}

/** 由事件构造射线；相机矩阵用当前 matrixWorld（调用方负责在移动相机后更新） */
export function raycasterFromEvent(
  ctx: ToolContext,
  event: ToolPointerEvent,
): THREE.Raycaster | null {
  const ndc = pointerToNdc(ctx.canvas, event, ctx.viewport);
  if (!ndc) return null;
  ctx.camera.updateMatrixWorld();
  const raycaster = new THREE.Raycaster();
  raycaster.setFromCamera(ndc, ctx.camera);
  return raycaster;
}

/** 地面落点（世界坐标，y 为地形 / 楼板面高度） */
export function raycastGroundPoint(
  ctx: ToolContext,
  event: ToolPointerEvent,
): THREE.Vector3 | null {
  const raycaster = raycasterFromEvent(ctx, event);
  if (!raycaster) return null;
  const ed = useEditorStore.getState();
  const store = useSceneStore.getState();

  if (ed.level === 1 && store.terrainMesh) {
    store.terrainMesh.updateMatrixWorld(true);
    const hits = raycaster.intersectObject(store.terrainMesh, false);
    return hits.length > 0 ? hits[0].point.clone() : null;
  }

  const planeY = levelBaseY(ed.level, resolveWallHeight(ed.wallHeight));
  const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -planeY);
  const out = new THREE.Vector3();
  return raycaster.ray.intersectPlane(plane, out) ? out.clone() : null;
}

/**
 * 当前层地面高度采样器（对应原版 groundYAt）：
 * - 1 层跟随地形高度图（双线性插值），无地形时按 0；
 * - 2 层及以上固定为 levelBaseY(level)。
 * 一次性读好地形高度数组并闭包返回，供网格点阵 / 预览线批量采样（避免每点重复读几何）。
 */
export function createGroundHeightSampler(): (x: number, z: number) => number {
  const ed = useEditorStore.getState();
  const store = useSceneStore.getState();
  const wallH = resolveWallHeight(ed.wallHeight);
  if (ed.level === 1) {
    const terrain = store.terrainMesh;
    if (!terrain) return () => 0;
    const heights = readTerrainHeights(terrain.geometry);
    return (x, z) => heightAt(x, z, heights);
  }
  const baseY = levelBaseY(ed.level, wallH);
  return () => baseY;
}

/** 单点地面高度（取一次采样器） */
export function groundHeightAt(x: number, z: number): number {
  return createGroundHeightSampler()(x, z);
}

export interface ScreenPoint {
  x: number;
  y: number;
}

/** 世界点 → 画布像素坐标（对应原版 projectToScreen；相机背后 / 超出远裁剪返回 null） */
export function projectToScreen(
  ctx: ToolContext,
  x: number,
  y: number,
  z: number,
): ScreenPoint | null {
  const rect = ctx.canvas.getBoundingClientRect();
  if (!rect || rect.width <= 0 || rect.height <= 0) return null;
  ctx.camera.updateMatrixWorld();
  const vp = ctx.viewport ?? { x: 0, y: 0, width: rect.width, height: rect.height };
  if (vp.width <= 0 || vp.height <= 0) return null;
  const v = new THREE.Vector3(x, y, z).project(ctx.camera);
  if (v.z > 1) return null;
  return {
    x: vp.x + (v.x * 0.5 + 0.5) * vp.width,
    y: vp.y + (-v.y * 0.5 + 0.5) * vp.height,
  };
}

export interface WallHit {
  wallId: number;
  /** 命中点沿墙方向（a → b）的偏移（米） */
  u: number;
  point: THREE.Vector3;
}

/** 命中当前层的墙面（带门窗洞口的墙体网格） */
export function raycastWallAt(ctx: ToolContext, event: ToolPointerEvent): WallHit | null {
  const raycaster = raycasterFromEvent(ctx, event);
  if (!raycaster) return null;
  const ed = useEditorStore.getState();
  const store = useSceneStore.getState();
  const meshes: THREE.Mesh[] = [];
  for (const wall of store.walls) {
    if (wall.level === ed.level && wall.mesh) meshes.push(wall.mesh);
  }
  if (meshes.length === 0) return null;

  ctx.scene.updateMatrixWorld(true);
  const hits = raycaster.intersectObjects(meshes, false);
  if (hits.length === 0) return null;
  const hit = hits[0];
  const wallId = (hit.object.userData as Record<string, unknown>).wallId;
  if (typeof wallId !== 'number') return null;
  const wall = store.walls.find((w) => w.id === wallId);
  if (!wall) return null;
  const dx = wall.b.x - wall.a.x;
  const dz = wall.b.z - wall.a.z;
  const len = Math.hypot(dx, dz);
  if (len < 1e-6) return null;
  const u = ((hit.point.x - wall.a.x) * dx + (hit.point.z - wall.a.z) * dz) / len;
  return { wallId, u, point: hit.point.clone() };
}

const PICK_KEYS: ReadonlyArray<readonly [string, Selection['kind']]> = [
  ['windowId', 'window'],
  ['doorId', 'door'],
  ['stairId', 'stair'],
  ['railingId', 'railing'],
  ['pillarId', 'pillar'],
  ['roofId', 'roof'],
  ['trussId', 'truss'],
  ['treeId', 'tree'],
  ['itemId', 'item'],
  ['wallId', 'wall'],
  ['slabId', 'slab'],
  ['buildingId', 'building'],
];

/** 从命中的对象沿父链解析可选中实体（子网格也能回溯到组上的 id） */
export function selectionFromObject(object: THREE.Object3D): Selection | null {
  let current: THREE.Object3D | null = object;
  while (current) {
    const data = current.userData as Record<string, unknown>;
    for (const [key, kind] of PICK_KEYS) {
      const id = data[key];
      if (typeof id === 'number') return { kind, id };
    }
    current = current.parent;
  }
  return null;
}

/** 拾取当前层可选中对象（窗 / 门优先于墙：射线距离更近的先命中） */
export function pickEntityAt(ctx: ToolContext, event: ToolPointerEvent): Selection | null {
  const raycaster = raycasterFromEvent(ctx, event);
  if (!raycaster) return null;
  const ed = useEditorStore.getState();
  const store = useSceneStore.getState();
  const level = ed.level;

  const targets: THREE.Object3D[] = [];
  for (const w of store.walls) {
    if (w.level !== level) continue;
    if (w.mesh) targets.push(w.mesh);
    for (const win of w.windows) if (win.object) targets.push(win.object);
    for (const d of w.doors) if (d.object) targets.push(d.object);
  }
  for (const s of store.slabs) {
    if (s.level !== level) continue;
    if (s.floorMesh) targets.push(s.floorMesh);
    if (s.ceilMesh) targets.push(s.ceilMesh);
  }
  for (const r of store.roofs) if (r.level === level && r.object) targets.push(r.object);
  for (const t of store.trusses) if (t.level === level && t.object) targets.push(t.object);
  for (const s of store.stairs) if (s.level === level && s.object) targets.push(s.object);
  for (const r of store.railings) if (r.level === level && r.object) targets.push(r.object);
  for (const p of store.pillars) if (p.level === level && p.object) targets.push(p.object);
  for (const t of store.trees) if (t.level === level && t.object) targets.push(t.object);
  for (const it of store.items) if (it.level === level && it.object) targets.push(it.object);

  ctx.scene.updateMatrixWorld(true);
  const candidates: { selection: Selection; distance: number }[] = [];
  if (targets.length > 0) {
    const hits = raycaster.intersectObjects(targets, true);
    for (const hit of hits) {
      const sel = selectionFromObject(hit.object);
      if (sel) {
        candidates.push({ selection: sel, distance: hit.distance });
        break;
      }
    }
  }

  // 古建根已挂进编辑器主场景（批 8）：单独求交后与其他实体命中按距离取近。
  // 楼层可见性 / 当前层过滤沿用 rec.level：只拾取当前层的古建根。
  const allRoots: THREE.Object3D[] = [];
  for (const rec of store.buildings) {
    if (rec.level !== level) continue;
    const root = buildingStageRegistry.getRoot(rec.id);
    if (root === null || !root.visible) continue;
    allRoots.push(root);
  }
  // 按栋 AABB 粗筛：只让射线穿过的栋进入精确求交（结果不变，少栋场景省去大量递归）
  const roots = cullRootsByRay(allRoots, raycaster.ray);
  if (roots.length > 0) {
    const hits = raycaster.intersectObjects(roots, true);
    for (const hit of hits) {
      const sel = selectionFromObject(hit.object);
      if (sel) {
        candidates.push({ selection: sel, distance: hit.distance });
        break;
      }
    }
  }

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => a.distance - b.distance);
  return candidates[0].selection;
}

/* ---------------------------------------------------------------------------
 * 古建装修拾取
 * ------------------------------------------------------------------------- */

export interface BuildingPick {
  buildingId: number;
  /** 柱身 / 额枋 / 已放装修 */
  kind: 'pillar' | 'fang' | 'decor';
  /** 柱位 ID（`i/j`）/ 额枋 fangID（`i/j#i'/j'`）/ 装修 id */
  id: string;
  /** 装修或额枋所属开间 */
  bayId?: string;
  /** 组合建筑里的子实例 id */
  instanceId?: string;
  point: THREE.Vector3;
  distance: number;
}

/** 从命中的子网格沿父链解析古建构件 */
function buildingPickOf(object: THREE.Object3D): Omit<BuildingPick, 'point' | 'distance'> | null {
  let current: THREE.Object3D | null = object;
  let buildingId = -1;
  let instanceId: string | undefined;
  let decorId: string | undefined;
  let bayId: string | undefined;
  let piece: { kind: 'pillar' | 'fang'; id: string } | null = null;
  // 先走完整条父链：buildingId 挂在根上，构件 id 挂在子网格 / 柱身组上，
  // 提前 return 会让 buildingId 还是 -1 而被上层调用方丢弃。
  while (current) {
    const data = current.userData as Record<string, unknown>;
    if (typeof data.buildingId === 'number') buildingId = data.buildingId;
    if (typeof data.instanceId === 'string' && instanceId === undefined)
      instanceId = data.instanceId;
    if (typeof data.decorId === 'string' && decorId === undefined) {
      decorId = data.decorId;
      if (typeof data.bayId === 'string') bayId = data.bayId;
    }
    if (piece === null && current.name.startsWith('fang.')) {
      const fangId = current.name.slice(current.name.indexOf('.', 5) + 1);
      if (fangId.includes('#')) piece = { kind: 'fang', id: fangId };
    }
    if (piece === null && current.name.startsWith('pillar.') && data.acaPick === true) {
      const pillarId = current.name.slice('pillar.'.length);
      if (pillarId.includes('/')) piece = { kind: 'pillar', id: pillarId };
    }
    current = current.parent;
  }
  if (decorId !== undefined) {
    return { buildingId, kind: 'decor', id: decorId, bayId, instanceId };
  }
  if (piece !== null) {
    return {
      buildingId,
      kind: piece.kind,
      id: piece.id,
      bayId: piece.kind === 'fang' ? piece.id : undefined,
      instanceId,
    };
  }
  return null;
}

/** 拾取当前层古建的柱 / 额枋 / 已放装修（按射线距离取最近） */
export function pickBuildingNodeAt(ctx: ToolContext, event: ToolPointerEvent): BuildingPick | null {
  const raycaster = raycasterFromEvent(ctx, event);
  if (!raycaster) return null;
  const level = useEditorStore.getState().level;
  const store = useSceneStore.getState();
  const allRoots: THREE.Object3D[] = [];
  for (const rec of store.buildings) {
    if (rec.level !== level) continue;
    const root = buildingStageRegistry.getRoot(rec.id);
    if (root === null || !root.visible) continue;
    allRoots.push(root);
  }
  // 按栋 AABB 粗筛：只让射线穿过的栋进入精确求交
  const roots = cullRootsByRay(allRoots, raycaster.ray);
  if (roots.length === 0) return null;
  ctx.scene.updateMatrixWorld(true);
  const hits = raycaster.intersectObjects(roots, true);
  for (const hit of hits) {
    const pick = buildingPickOf(hit.object);
    if (pick === null || pick.buildingId < 0) continue;
    return { ...pick, point: hit.point.clone(), distance: hit.distance };
  }
  return null;
}

/** 涂刷拾取：只打当前层的墙面与楼板（忽略门窗等小件，命中墙面即可上色） */
export function pickPaintTargetAt(ctx: ToolContext, event: ToolPointerEvent): Selection | null {
  const raycaster = raycasterFromEvent(ctx, event);
  if (!raycaster) return null;
  const ed = useEditorStore.getState();
  const store = useSceneStore.getState();
  const targets: THREE.Object3D[] = [];
  for (const w of store.walls) if (w.level === ed.level && w.mesh) targets.push(w.mesh);
  for (const s of store.slabs) {
    if (s.level !== ed.level) continue;
    if (s.floorMesh) targets.push(s.floorMesh);
    if (s.ceilMesh) targets.push(s.ceilMesh);
  }
  if (targets.length === 0) return null;
  ctx.scene.updateMatrixWorld(true);
  const hits = raycaster.intersectObjects(targets, false);
  for (const hit of hits) {
    const sel = selectionFromObject(hit.object);
    if (sel && (sel.kind === 'wall' || sel.kind === 'slab')) return sel;
  }
  return null;
}
