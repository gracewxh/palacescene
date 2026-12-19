/**
 * 墙体几何构建（原版「墙体几何（斜接） / 墙的内外两面」迁移）。
 *
 * 输出约定：
 * - 单个墙段返回一个 Mesh（几何按世界坐标生成，对象本身位于原点）；
 * - 传入折线 points 时返回 Group，每段墙一个 Mesh，端点在拐角处按角平分线斜接；
 * - 材质槽 0 = 外墙面（墙顶 / 墙底 / 端头 / 洞口侧壁 / 斜接），槽 1 = 朝房间一侧的长边面；
 * - 不访问 DOM、不增删 scene、不读写历史；层高 WALL_H 默认从 editor store 读取。
 */
import * as THREE from 'three';
import type { ColorValue, Point2D } from '../types';
import { DEFAULT_WALL_COLOR } from '../serializer/defaults';
import { levelBaseY, normalizeLevel, resolveWallHeight, toColor } from './shared';

/** 墙厚（米） */
export const WALL_T = 0.1;
/** 重心判据：长边面中心离墙中心线半个墙厚，阈值取它的一半（WALL_T * 0.3），两侧都有余量 */
export const WALL_FACE_EPS = WALL_T * 0.3;

/** 斜接计算用墙段：dir 为单位方向，nrm 为左法线（.x = 世界 x，.y = 世界 z） */
export interface MiterSegment {
  a: THREE.Vector2;
  b: THREE.Vector2;
  dir: THREE.Vector2;
  nrm: THREE.Vector2;
  len: number;
}

/** 一段墙的斜接四边形：quad = [aL, aR, bR, bL]（L = 前进方向左侧，R = 右侧） */
export interface MiteredQuad {
  seg: MiterSegment;
  quad: [THREE.Vector2, THREE.Vector2, THREE.Vector2, THREE.Vector2];
  /** 该四边形对应的段下标（折线第 i 段 → points[i] 起；用于把斜接结果映射回墙记录） */
  segIndex: number;
}

/** 墙体端点视为重合的容差（自动串联 / 斜接成链共用） */
export const WALL_MERGE_EPS = 0.05;

interface WallCommonParams {
  /** 所在楼层（默认 1） */
  level?: number;
  /** 覆盖层高；缺省从 editor store 的 wallHeight 读取 */
  wallH?: number;
  /** 墙脚标高；默认：1 层 -0.25（平地填坑），2 层及以上 层基准 + 0.02 */
  baseY?: number;
  /** 墙顶标高；默认：层基准 + 层高 */
  topY?: number;
  /** 墙厚；默认 WALL_T */
  thickness?: number;
  outerColor?: ColorValue | null;
  innerColor?: ColorValue | null;
  /** 附带一条默认隐藏的橙色选中轮廓线（EdgesGeometry） */
  withOutline?: boolean;
}

export interface SingleWallParams extends WallCommonParams {
  a: Point2D;
  b: Point2D;
  /** 内墙一侧法线（世界 x,z 方向，指向房间）；缺省取墙段左法线 */
  inward?: Point2D | null;
  /** 由墙体连通链预算好的斜接四边形（场景重建用，保证拐角处自动闭合斜接） */
  quad?: readonly THREE.Vector2[] | null;
  points?: undefined;
  closed?: undefined;
}

export interface WallChainParams extends WallCommonParams {
  /** 折线点集（≥2 个点） */
  points: readonly Point2D[];
  /** 是否闭合环（闭合环按有向面积自动判定内侧，拐角全部斜接） */
  closed?: boolean;
  a?: undefined;
  b?: undefined;
  inward?: undefined;
}

export type BuildWallParams = SingleWallParams | WallChainParams;

/** 闭合环的内侧朝向：逆时针（有向面积 > 0）时每段左法线指向环内，返回 +1；否则 -1 */
export function chainInnerSign(points: readonly Point2D[], closed: boolean): 1 | -1 {
  if (!closed || points.length < 3) return 1;
  let area = 0;
  for (let i = 0; i < points.length; i += 1) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    area += a.x * b.z - b.x * a.z;
  }
  return area >= 0 ? 1 : -1;
}

/** 某段墙的内法线（单位向量，.x = 世界 x，.y = 世界 z） */
export function inwardFor(seg: MiterSegment, sign: 1 | -1): THREE.Vector2 {
  return new THREE.Vector2(seg.nrm.x * sign, seg.nrm.y * sign);
}

/**
 * 计算每段墙两端沿角平分线的偏移四边形。
 * 相邻两段法线相加得到角平分线方向；偏移距离 = half / dot(角平分线, 本段法线)，
 * 极锐角时 dot 过小会退化，直接按直切半墙厚处理并限幅，避免生成尖锐到自交的角。
 */
export function miteredQuads(
  points: readonly Point2D[],
  closed: boolean,
  thickness: number = WALL_T,
): MiteredQuad[] {
  const n = points.length;
  const segCount = closed ? n : n - 1;
  if (n < 2 || segCount < 1) return [];

  const segs: Array<MiterSegment | null> = [];
  for (let i = 0; i < segCount; i += 1) {
    const a = points[i];
    const b = points[(i + 1) % n];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const len = Math.hypot(dx, dz);
    if (len < 1e-4) {
      segs.push(null);
      continue;
    }
    const dir = new THREE.Vector2(dx / len, dz / len);
    const nrm = new THREE.Vector2(-dir.y, dir.x); // 左法线
    segs.push({ a: new THREE.Vector2(a.x, a.z), b: new THREE.Vector2(b.x, b.z), dir, nrm, len });
  }

  const half = thickness / 2;
  const offsetAt = (
    seg: MiterSegment,
    normalOther: THREE.Vector2 | null,
  ): { m: THREE.Vector2; s: number } => {
    if (!normalOther) return { m: seg.nrm.clone(), s: half };
    const m = new THREE.Vector2(seg.nrm.x + normalOther.x, seg.nrm.y + normalOther.y);
    if (m.lengthSq() < 1e-8) return { m: seg.nrm.clone(), s: half };
    m.normalize();
    const dot = m.dot(seg.nrm);
    const s = Math.abs(dot) < 0.15 ? half : half / dot; // 极锐角时退化为直切
    return { m, s: THREE.MathUtils.clamp(s, -half * 6, half * 6) };
  };

  const result: MiteredQuad[] = [];
  for (let i = 0; i < segs.length; i += 1) {
    const seg = segs[i];
    if (!seg) continue;
    const prevRaw = closed ? segs[(i - 1 + segs.length) % segs.length] : i > 0 ? segs[i - 1] : null;
    const nextRaw = closed ? segs[(i + 1) % segs.length] : i < segs.length - 1 ? segs[i + 1] : null;
    const prev = prevRaw && prevRaw.len > 0 ? prevRaw.nrm : null;
    const next = nextRaw && nextRaw.len > 0 ? nextRaw.nrm : null;

    const sM = offsetAt(seg, prev);
    const eM = offsetAt(seg, next);

    const aL = seg.a.clone().addScaledVector(sM.m, sM.s);
    const aR = seg.a.clone().addScaledVector(sM.m, -sM.s);
    const bR = seg.b.clone().addScaledVector(eM.m, -eM.s);
    const bL = seg.b.clone().addScaledVector(eM.m, eM.s);

    result.push({ seg, quad: [aL, aR, bR, bL], segIndex: i });
  }
  return result;
}

/** 参与斜接成链的墙段最小信息（sceneStore 的 WallRec 天然满足） */
export interface WallMiterSource {
  id: number;
  level: number;
  a: Point2D;
  b: Point2D;
}

/** 一条端点连通链：pts[i] → pts[i+1] 对应 ids[i]（closed 时末段回到 pts[0]） */
export interface WallMiterChain {
  pts: Point2D[];
  closed: boolean;
  ids: number[];
  /** flips[i] = true 表示该墙在链内走向与源墙 a→b 相反 */
  flips: boolean[];
}

function wallPointKey(p: Point2D): string {
  return `${p.x.toFixed(3)},${p.z.toFixed(3)}`;
}

/**
 * 把一组墙按「同层 + 端点连通性」串成折线 / 闭合环（对应原版 groupWallChains）。
 *
 * 这是拐角自动闭合的关键：只有把 A→B、B→C 这类分次建出的墙串成同一条链，
 * 才能整体重算每段两端的角平分线斜接，B 点才不会出现平头缺口。
 */
export function groupWallChains(walls: readonly WallMiterSource[]): WallMiterChain[] {
  const chains: WallMiterChain[] = [];
  const byLevel = new Map<number, WallMiterSource[]>();
  for (const w of walls) {
    const list = byLevel.get(w.level);
    if (list) list.push(w);
    else byLevel.set(w.level, [w]);
  }

  for (const list of byLevel.values()) {
    const remaining = new Set(list);
    while (remaining.size > 0) {
      const first = remaining.values().next().value as WallMiterSource;
      remaining.delete(first);
      const chainWalls: WallMiterSource[] = [first];
      const flips: boolean[] = [false];
      const pts: Point2D[] = [
        { x: first.a.x, z: first.a.z },
        { x: first.b.x, z: first.b.z },
      ];

      // 向尾部延伸：找以当前尾点为端点的墙
      let grew = true;
      while (grew) {
        grew = false;
        const tailKey = wallPointKey(pts[pts.length - 1]);
        for (const w of remaining) {
          if (wallPointKey(w.a) === tailKey) {
            remaining.delete(w);
            chainWalls.push(w);
            flips.push(false);
            pts.push({ x: w.b.x, z: w.b.z });
            grew = true;
            break;
          }
          if (wallPointKey(w.b) === tailKey) {
            remaining.delete(w);
            chainWalls.push(w);
            flips.push(true);
            pts.push({ x: w.a.x, z: w.a.z });
            grew = true;
            break;
          }
        }
      }

      // 向头部延伸：找以当前头点为端点的墙
      grew = true;
      while (grew) {
        grew = false;
        const headKey = wallPointKey(pts[0]);
        for (const w of remaining) {
          if (wallPointKey(w.b) === headKey) {
            remaining.delete(w);
            chainWalls.unshift(w);
            flips.unshift(false);
            pts.unshift({ x: w.a.x, z: w.a.z });
            grew = true;
            break;
          }
          if (wallPointKey(w.a) === headKey) {
            remaining.delete(w);
            chainWalls.unshift(w);
            flips.unshift(true);
            pts.unshift({ x: w.b.x, z: w.b.z });
            grew = true;
            break;
          }
        }
      }

      let closed = false;
      if (pts.length > 2 && wallPointKey(pts[0]) === wallPointKey(pts[pts.length - 1])) {
        closed = true;
        pts.pop(); // 闭合环去掉重复的收尾点
      }
      chains.push({ pts, closed, ids: chainWalls.map((w) => w.id), flips });
    }
  }
  return chains;
}

/**
 * 计算整个场景每面墙的斜接四边形（world x,z 坐标）：
 * 先按端点连通性成链 / 成环，再整链跑 miteredQuads，最后按段下标映射回墙 id。
 */
export function computeWallQuadMap(
  walls: readonly WallMiterSource[],
  thickness: number = WALL_T,
): Map<number, THREE.Vector2[]> {
  const map = new Map<number, THREE.Vector2[]>();
  for (const chain of groupWallChains(walls)) {
    const items = miteredQuads(chain.pts, chain.closed, thickness);
    for (const item of items) {
      const id = chain.ids[item.segIndex];
      if (id !== undefined) map.set(id, item.quad);
    }
  }
  return map;
}

/**
 * 墙体世界坐标 UV：竖直面取 (水平方向, y)，水平面取 (x, z)，1 UV = 1 米。
 * 这样相邻墙、门窗洞口 CSG 前后砖缝相位一致，不会在墙角错位。
 */
export function applyWallUV(geo: THREE.BufferGeometry): void {
  const pos = geo.attributes.position;
  const nrm = geo.attributes.normal;
  if (!pos) return;
  const count = pos.count;
  const uv = new Float32Array(count * 2);
  for (let i = 0; i < count; i += 1) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const ax = nrm ? Math.abs(nrm.getX(i)) : 0;
    const ay = nrm ? Math.abs(nrm.getY(i)) : 0;
    const az = nrm ? Math.abs(nrm.getZ(i)) : 0;
    let u: number;
    let v: number;
    if (ay >= ax && ay >= az) {
      u = x;
      v = z; // 墙顶 / 墙底
    } else if (ax >= az) {
      u = z;
      v = y; // 朝 ±X 的墙面
    } else {
      u = x;
      v = y; // 朝 ±Z 的墙面
    }
    uv[i * 2] = u;
    uv[i * 2 + 1] = v;
  }
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
}

/**
 * 按「内外」把三角形分进两个材质组（0 外 / 1 内）。
 *
 * 判据不是顶点法线（斜接会把法线转 45°，容易误判），而是：
 * 1. 三角形面法线大致横着朝向室内（与 inward 对齐度 > 0.3；墙顶 / 墙底 / 洞口侧壁自然落选）；
 * 2. 三角形重心到墙中心线的有向距离 > 半墙厚 × 0.6（长边面正好在 ±WALL_T/2 上）。
 * 分组后重建索引（先外后内），两条 group 才是连续区间。
 *
 * @param inward 指向房间一侧的单位法线（.x 世界 x，.y 世界 z）；null 表示不分内外
 * @param from 墙段起点（世界坐标），用于计算重心到中心线的有向距离
 */
export function applyWallFaceGroups(
  geo: THREE.BufferGeometry,
  inward: THREE.Vector2 | null,
  from: Point2D,
  thickness: number = WALL_T,
): void {
  const pos = geo.attributes.position;
  if (!pos) return;
  const eps = thickness * 0.3;
  const srcIdx = geo.index;
  const triCount = Math.floor((srcIdx ? srcIdx.count : pos.count) / 3);
  const va = new THREE.Vector3();
  const vb = new THREE.Vector3();
  const vc = new THREE.Vector3();
  const e1 = new THREE.Vector3();
  const e2 = new THREE.Vector3();
  const nrm = new THREE.Vector3();
  const ix = inward ? inward.x : 0;
  const iz = inward ? inward.y : 0;
  const outerTris: number[] = [];
  const innerTris: number[] = [];

  for (let t = 0; t < triCount; t += 1) {
    const a = srcIdx ? srcIdx.getX(t * 3) : t * 3;
    const b = srcIdx ? srcIdx.getX(t * 3 + 1) : t * 3 + 1;
    const c = srcIdx ? srcIdx.getX(t * 3 + 2) : t * 3 + 2;
    let toInner = false;

    if (inward) {
      va.fromBufferAttribute(pos, a);
      vb.fromBufferAttribute(pos, b);
      vc.fromBufferAttribute(pos, c);
      e1.subVectors(vb, va);
      e2.subVectors(vc, va);
      nrm.crossVectors(e1, e2);
      const len = nrm.length();
      // 墙顶 / 墙底（法线接近竖直）一律算外墙面
      if (len > 1e-9 && Math.abs(nrm.y) < 0.7 * len) {
        const horiz = Math.hypot(nrm.x, nrm.z);
        // 法线得大致横着朝内（洞口侧壁的法线沿墙长方向，这里会被挡掉）
        const align = horiz > 1e-9 ? Math.abs(nrm.x * ix + nrm.z * iz) / horiz : 0;
        if (align > 0.3) {
          const cx = (va.x + vb.x + vc.x) / 3;
          const cz = (va.z + vb.z + vc.z) / 3;
          const off = (cx - from.x) * ix + (cz - from.z) * iz;
          toInner = off > eps;
        }
      }
    }
    if (toInner) innerTris.push(a, b, c);
    else outerTris.push(a, b, c);
  }

  geo.setIndex(outerTris.concat(innerTris));
  geo.clearGroups();
  if (outerTris.length) geo.addGroup(0, outerTris.length, 0);
  if (innerTris.length) geo.addGroup(outerTris.length, innerTris.length, 1);
}

/**
 * 把斜接四边形沿 +Y 挤出成有厚度的墙棱柱（世界坐标，底部在 baseY，顶部在 baseY + height）。
 * Shape 空间用 (x, -z)，绕 X 轴 -90° 后挤出方向正好变成世界 +Y；保证 CCW 避免法线朝内。
 */
export function buildWallPrism(
  quad: readonly THREE.Vector2[],
  baseY: number,
  height: number,
): THREE.BufferGeometry {
  // shape 空间: (x, -z)，绕 X 轴 -90° 后 extrude 方向变为世界 +Y
  const pts = quad.map((p) => new THREE.Vector2(p.x, -p.y));
  let area = 0;
  for (let i = 0; i < pts.length; i += 1) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    area += a.x * b.y - b.x * a.y;
  }
  if (area < 0) pts.reverse();

  const shape = new THREE.Shape(pts);
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: height,
    bevelEnabled: false,
    steps: 1,
    curveSegments: 1,
  });
  geo.rotateX(-Math.PI / 2);
  geo.translate(0, baseY, 0);
  geo.computeVertexNormals();
  applyWallUV(geo);
  return geo;
}

interface WallVerticalBasis {
  level: number;
  baseY: number;
  topY: number;
}

function resolveWallVertical(params: WallCommonParams): WallVerticalBasis {
  const level = normalizeLevel(params.level);
  const wallH = resolveWallHeight(params.wallH);
  const levelBase = levelBaseY(level, wallH);
  // 层 1：墙脚贴地形最低处（平地默认 -0.25 填坑）；
  // 层 2+：站在楼板顶面（层基准 + 0.02），墙顶严格水平在 层基准 + 层高。
  const baseY = params.baseY ?? (level === 1 ? -0.25 : levelBase + 0.02);
  const topY = params.topY ?? levelBase + wallH;
  return { level, baseY, topY };
}

interface WallSegmentOptions {
  level: number;
  baseY: number;
  topY: number;
  thickness: number;
  outerColor: ColorValue | null | undefined;
  innerColor: ColorValue | null | undefined;
  withOutline: boolean;
}

/** 由一份斜接四边形生成单段墙 Mesh（双材质槽 + 可选轮廓线） */
function buildWallSegment(
  item: MiteredQuad,
  inward: THREE.Vector2 | null,
  opt: WallSegmentOptions,
): THREE.Mesh | null {
  const height = opt.topY - opt.baseY;
  if (height <= 1e-4) return null;

  const { seg, quad } = item;
  const geo = buildWallPrism(quad, opt.baseY, height);
  if (!geo.attributes.normal) geo.computeVertexNormals();
  applyWallUV(geo);
  applyWallFaceGroups(geo, inward, { x: seg.a.x, z: seg.a.y }, opt.thickness);

  // 双面渲染：门窗洞口 / 薄墙在掠射角下不被背面剔除；内外两套材质各自独立才能一面墙一面砖
  const outerMat = new THREE.MeshStandardMaterial({
    color: toColor(opt.outerColor, DEFAULT_WALL_COLOR),
    roughness: 0.9,
    metalness: 0,
    side: THREE.DoubleSide,
  });
  const innerMat = new THREE.MeshStandardMaterial({
    color: toColor(opt.innerColor, DEFAULT_WALL_COLOR),
    roughness: 0.9,
    metalness: 0,
    side: THREE.DoubleSide,
  });

  const mesh = new THREE.Mesh(geo, [outerMat, innerMat]);
  mesh.name = 'wall';
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.userData.wallSegment = {
    level: opt.level,
    a: { x: seg.a.x, z: seg.a.y },
    b: { x: seg.b.x, z: seg.b.y },
    baseY: opt.baseY,
    topY: opt.topY,
    thickness: opt.thickness,
    inward: inward ? { x: inward.x, z: inward.y } : null,
  };

  if (opt.withOutline) {
    const outline = new THREE.LineSegments(
      new THREE.EdgesGeometry(geo),
      new THREE.LineBasicMaterial({
        color: 0xf59e0b,
        transparent: true,
        opacity: 0.95,
        depthTest: false,
      }),
    );
    outline.name = 'wallOutline';
    outline.visible = false;
    outline.renderOrder = 3;
    outline.frustumCulled = false;
    mesh.add(outline);
  }
  return mesh;
}

/**
 * 构建墙体。
 *
 * - 单段：buildWall({ a, b, level?, ... }) → Mesh（world 坐标几何，对象在原点）
 * - 折线 / 闭合房间：buildWall({ points, closed?, ... }) → Group（每段一个 Mesh，拐角斜接）
 *
 * 层高 WALL_H 默认读取 editor store；也可用 wallH 显式覆盖（单测 / 导出场景）。
 */
export function buildWall(params: BuildWallParams): THREE.Object3D {
  const level = normalizeLevel(params.level);
  const wallH = resolveWallHeight(params.wallH);
  const thickness =
    typeof params.thickness === 'number' && params.thickness > 0 ? params.thickness : WALL_T;
  const { baseY, topY } = {
    ...resolveWallVertical({ ...params, level, wallH }),
  };
  const opt: WallSegmentOptions = {
    level,
    baseY,
    topY,
    thickness,
    outerColor: params.outerColor,
    innerColor: params.innerColor,
    withOutline: params.withOutline === true,
  };

  const isChain = params.points !== undefined;
  if (!isChain) {
    let items: MiteredQuad[];
    if (params.quad && params.quad.length === 4) {
      const dx = params.b.x - params.a.x;
      const dz = params.b.z - params.a.z;
      const len = Math.hypot(dx, dz);
      if (len < 1e-4) {
        const empty = new THREE.Group();
        empty.name = 'wall';
        return empty;
      }
      const dir = new THREE.Vector2(dx / len, dz / len);
      const nrm = new THREE.Vector2(-dir.y, dir.x);
      const seg: MiterSegment = {
        a: new THREE.Vector2(params.a.x, params.a.z),
        b: new THREE.Vector2(params.b.x, params.b.z),
        dir,
        nrm,
        len,
      };
      const q = params.quad;
      items = [
        {
          seg,
          quad: [q[0].clone(), q[1].clone(), q[2].clone(), q[3].clone()],
          segIndex: 0,
        },
      ];
    } else {
      items = miteredQuads([params.a, params.b], false, thickness);
    }
    if (items.length === 0) {
      const empty = new THREE.Group();
      empty.name = 'wall';
      return empty;
    }
    const item = items[0];
    let inward: THREE.Vector2;
    if (params.inward) {
      const custom = new THREE.Vector2(params.inward.x, params.inward.z);
      inward = custom.lengthSq() > 1e-8 ? custom.normalize() : item.seg.nrm.clone();
    } else {
      inward = item.seg.nrm.clone(); // 开口折线默认左法线朝内（与原版 addWalls 一致）
    }
    const mesh = buildWallSegment(item, inward, opt);
    if (mesh) return mesh;
    const empty = new THREE.Group();
    empty.name = 'wall';
    return empty;
  }

  const group = new THREE.Group();
  group.name = 'walls';
  const points = params.points ?? [];
  const closed = params.closed === true;
  const items = miteredQuads(points, closed, thickness);
  const innerSign = chainInnerSign(points, closed);
  const meshes: THREE.Mesh[] = [];
  for (const item of items) {
    const inward = inwardFor(item.seg, innerSign);
    const mesh = buildWallSegment(item, inward, opt);
    if (mesh) {
      group.add(mesh);
      meshes.push(mesh);
    }
  }
  group.userData.wallCount = meshes.length;
  group.userData.closed = closed;
  return group;
}
