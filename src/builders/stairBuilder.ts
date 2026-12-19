/**
 * 楼梯几何（原版「楼梯（直跑 / L 型）」段迁移）。
 *
 * 约定：
 * - from / to 为平面点 {x, z}（x = 世界 x，z = 世界 z），楼梯沿 from → to 上行；
 * - 直跑：from → to 一跑直达层高；L 型：from → 拐点（平台）→ to，两跑按长度比例分配级数；
 * - 楼板顶面 = 层基准 + 0.02，楼梯再抬高 1mm（+0.021）避免与零厚度楼板共面闪烁；
 * - 踏步拆成「梯身 + 顶面踏步板」两块：踏步板顶替梯身最上面 treadT 那层，顶面精确等于
 *   baseY + rise*(i+1)，两块不共面（不 z-fighting）；
 * - 扶手沿踏步前缘（nose）连线布置，栏杆立柱随坡度升高；接近天花板时按 STAIR_RAIL_MIN_H 收掉；
 * - 返回的 Group 位于世界坐标（子网格已按 from/to 摆好），层高默认从 editor store 读取。
 */
import * as THREE from 'three';
import type { ColorValue, Point2D, StairStyle } from '../types';
import { STAIR_DEFAULTS } from '../serializer/defaults';
import { levelBaseY, normalizeLevel, resolveWallHeight, toColor } from './shared';

export const STAIR_STEPS_DEFAULT = STAIR_DEFAULTS.steps;
export const STAIR_WIDTH_DEFAULT = STAIR_DEFAULTS.width;

// 楼梯栏杆（立柱 + 斜扶手，颜色与梯身独立）
export const STAIR_RAIL_POST_SPACING = 0.15; // 立柱间距（米）
export const STAIR_RAIL_POST_T = 0.02; // 立柱截面尺寸
export const STAIR_RAIL_TOP_H = 0.9; // 扶手离踏步顶面高度
export const STAIR_RAIL_MIN_H = 0.22; // 接近天花板时，矮到这个高度就整段收掉（不留矮桩）
export const STAIR_RAIL_TOP_T = 0.04; // 扶手截面尺寸
export const STAIR_RAIL_INSET = 0.02; // 栏杆离梯边的内缩（避免贴在台阶外侧悬空）

const FLOOR_LIFT = 0.021; // 楼板顶面 (+0.02) + 1mm 防共面
const CEIL_GAP = 0.06; // 扶手中心距天花板的最小净距（半根方料 + 余量）
const H_TERM = 0.3; // 顶端收头末端高度

const BODY_COLOR = 0xa8a09a;
const TREAD_COLOR = 0xc9c6be;
const RAIL_COLOR = 0x4b4b4b;

export interface BuildStairParams {
  from: Point2D;
  to: Point2D;
  /** L 型拐点（{x, z}）；负值 / 缺省时按「先走长轴」自动取轴对齐拐点 */
  corner?: Point2D | null;
  /** 'straight' 直跑（默认）| 'L' L 型 */
  style?: StairStyle;
  /** 梯宽（米），默认 1.0 */
  width?: number;
  /** 总踏步数，默认 13 */
  steps?: number;
  /** 是否带栏杆，默认 true */
  railing?: boolean;
  bodyColor?: ColorValue | null;
  treadColor?: ColorValue | null;
  railingColor?: ColorValue | null;
  /** 所在楼层，默认 1 */
  level?: number;
  /** 覆盖层高；缺省从 editor store 读取 */
  wallHeight?: number;
  /** 直接指定楼板顶面基准（米）；缺省 = 层基准 + 0.021 */
  floorY?: number;
  id?: number;
}

/** L 型拐点与两跑分配结果 */
export interface StairSplit {
  corner: Point2D;
  d1: number;
  d2: number;
  steps1: number;
  steps2: number;
}

export interface LStairInput {
  from: Point2D;
  to: Point2D;
  corner?: Point2D | null;
  steps: number;
}

/** 扶手折线端点（供平台栏杆判断某个角上有没有更高的扶手收头） */
export interface RailAnchor {
  x: number;
  y: number;
  z: number;
}

interface RailingOptions {
  /** 从起点裁掉多长（L 型时让出平台那一段，避免两跑在拐角重叠） */
  trimStart?: number;
  /** 从终点裁掉多长 */
  trimEnd?: number;
  /** 天花板高度：给了就让扶手始终压在天花板下方 */
  ceilY?: number;
  /** 顶端收头长度：在最后这么长里把扶手从 0.9 收到 0.3 */
  termLen?: number;
}

type PlanPoint = { x: number; z: number };

/** L 型拐点：先走长轴、再走短轴（轴对齐的直角转弯） */
export function computeLCorner(stair: Pick<LStairInput, 'from' | 'to'>): Point2D {
  const f = stair.from;
  const t = stair.to;
  const dx = Math.abs(t.x - f.x);
  const dz = Math.abs(t.z - f.z);
  if (dx >= dz) return { x: t.x, z: f.z }; // 先 X 后 Z
  return { x: f.x, z: t.z }; // 先 Z 后 X
}

/**
 * L 型两跑长度 + 台阶分配：按长度比例分总级数，每跑至少 2 级。
 * 任一段退化（< 0.1m）时返回 null，由调用方按直跑 / 空处理。
 */
export function splitLStair(stair: LStairInput): StairSplit | null {
  const c = stair.corner || computeLCorner(stair);
  const d1 = Math.hypot(c.x - stair.from.x, c.z - stair.from.z);
  const d2 = Math.hypot(stair.to.x - c.x, stair.to.z - c.z);
  if (d1 < 0.1 || d2 < 0.1) return null; // 退化成一点，当直跑处理
  let steps1 = Math.round((stair.steps * d1) / (d1 + d2));
  steps1 = Math.max(2, Math.min(stair.steps - 2, steps1));
  return { corner: c, d1, d2, steps1, steps2: stair.steps - steps1 };
}

/**
 * 生成一跑台阶。
 * 每级：梯身占 [stepBottom, stepTop - treadT]，踏步板占 [stepTop - treadT, stepTop]，
 * 所以顶面严格等于 baseY + rise*(i+1)，与碰撞 / 行走高度函数一致。
 */
function buildStairRun(
  g: THREE.Object3D,
  bodyMat: THREE.Material,
  treadMat: THREE.Material,
  from: PlanPoint,
  to: PlanPoint,
  baseY: number,
  topY: number,
  steps: number,
  width: number,
): void {
  const dx = to.x - from.x;
  const dz = to.z - from.z;
  const L = Math.hypot(dx, dz);
  if (L < 0.1 || steps < 1) return;
  const dirx = dx / L;
  const dirz = dz / L;
  const rise = (topY - baseY) / steps;
  const run = L / steps;
  const rotY = Math.atan2(-dirz, dirx); // Box 本地 +X 对齐走向（angle-to -Z）
  const treadT = Math.min(0.02, rise * 0.4); // 踏步板厚度（矮台阶按比例缩，避免梯身被吃光）

  for (let i = 0; i < steps; i += 1) {
    const dist = run * (i + 0.5);
    const cx = from.x + dirx * dist;
    const cz = from.z + dirz * dist;
    const stepBottom = baseY + rise * i;
    const stepTop = stepBottom + rise;

    // ---- 梯身：从台阶底一直到踏步板底面 ----
    const bodyH = rise - treadT;
    const body = new THREE.Mesh(new THREE.BoxGeometry(run, bodyH, width), bodyMat);
    body.position.set(cx, stepBottom + bodyH / 2, cz);
    body.rotation.y = rotY;
    body.castShadow = true;
    body.receiveShadow = true;
    g.add(body);

    // ---- 踏步板：占最上面 treadT 那层，顶面就是台阶顶面 ----
    const tread = new THREE.Mesh(new THREE.BoxGeometry(run, treadT, width), treadMat);
    tread.position.set(cx, stepTop - treadT / 2, cz);
    tread.rotation.y = rotY;
    tread.castShadow = true;
    tread.receiveShadow = true;
    g.add(tread);
  }
}

/** 把一根方料 Box 的长轴（本地 +X）对齐到 a→b 两点；斜扶手 / 平扶手 / 横杆共用 */
function addRailBar(
  g: THREE.Object3D,
  railMat: THREE.Material,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  t: number,
): THREE.Mesh | null {
  const dx = bx - ax;
  const dy = by - ay;
  const dz = bz - az;
  const len = Math.hypot(dx, dy, dz);
  if (len < 1e-4) return null;
  const bar = new THREE.Mesh(new THREE.BoxGeometry(len, t, t), railMat);
  bar.position.set((ax + bx) / 2, (ay + by) / 2, (az + bz) / 2);
  bar.quaternion.setFromUnitVectors(
    new THREE.Vector3(1, 0, 0),
    new THREE.Vector3(dx, dy, dz).normalize(),
  );
  bar.castShadow = true;
  g.add(bar);
  return bar;
}

/**
 * 把一串点连成折线方料：共线点先合并（夹角 < 0.6° 视为同一直线），
 * 只剩真正的拐点才断开；这样每侧通常只剩 1~3 段扶手，而不是每根柱一小截。
 */
function addRailPolyline(
  g: THREE.Object3D,
  railMat: THREE.Material,
  pts: readonly RailAnchor[],
  t: number,
): RailAnchor[] {
  const out: RailAnchor[] = [];
  for (const p of pts) {
    if (out.length >= 2) {
      const a = out[out.length - 2];
      const b = out[out.length - 1];
      const v1x = b.x - a.x;
      const v1y = b.y - a.y;
      const v1z = b.z - a.z;
      const v2x = p.x - b.x;
      const v2y = p.y - b.y;
      const v2z = p.z - b.z;
      const l1 = Math.hypot(v1x, v1y, v1z);
      const l2 = Math.hypot(v2x, v2y, v2z);
      if (l1 > 1e-9 && l2 > 1e-9 && (v1x * v2x + v1y * v2y + v1z * v2z) / (l1 * l2) > 0.99995) {
        out[out.length - 1] = p; // 夹角 < 0.6° → 并成一段
        continue;
      }
    }
    out.push(p);
  }
  for (let i = 0; i + 1 < out.length; i += 1) {
    const a = out[i];
    const b = out[i + 1];
    addRailBar(g, railMat, a.x, a.y, a.z, b.x, b.y, b.z, t);
  }
  return out;
}

/**
 * 给一跑台阶加两侧栏杆：立柱阵列 + 顶部扶手。
 *
 * 扶手高度以「踏步前缘（nose）连线」为基准：
 * - 常态 0.9m；靠近天花板（ceilY）时压低；设了 termLen 时在顶端一段从 0.9 收到 0.3；
 * - 立柱顶严格落在扶手上（柱顶 = 扶手折线顶点），扶手由柱顶点连线生成，所以只有真拐点处有接缝；
 * - 返回两侧扶手端点（每侧首尾各一），供平台栏杆对接决定角柱是否加高。
 */
function buildStairRailing(
  g: THREE.Object3D,
  railMat: THREE.Material,
  from: PlanPoint,
  to: PlanPoint,
  baseY: number,
  topY: number,
  steps: number,
  width: number,
  opt: RailingOptions = {},
): RailAnchor[] {
  const H = STAIR_RAIL_TOP_H;
  const H_MIN = STAIR_RAIL_MIN_H;

  const dx = to.x - from.x;
  const dz = to.z - from.z;
  const L = Math.hypot(dx, dz);
  if (L < 0.1 || steps < 1) return [];
  const dirx = dx / L;
  const dirz = dz / L;
  const perpx = -dirz;
  const perpz = dirx; // 垂直走向（沿梯宽方向）
  const rotY = Math.atan2(-dirz, dirx); // 与台阶 Box 同一朝法
  const halfW = width / 2 - STAIR_RAIL_INSET; // 栏杆到中线的水平距离
  if (halfW < 0.05) return [];
  const rise = (topY - baseY) / steps;
  const run = L / steps;

  // 有效区间 [a0, a1]（a 是沿梯距离，0 → L）
  const a0 = Math.max(0, opt.trimStart || 0);
  const a1 = Math.min(L, L - (opt.trimEnd || 0));
  if (a1 - a0 < 0.1) return []; // 裁完太短，这跑不放栏杆

  // 踏步前缘（nose）连线：a = 0 处位于第 1 级顶面，每前进 run 抬升 rise
  const noseY = (a: number): number => baseY + rise + (rise / run) * a;

  const ceilLimit = opt.ceilY !== undefined ? opt.ceilY - CEIL_GAP : Infinity;
  const termLen = Math.min(opt.termLen || 0, (a1 - a0) * 0.6);

  // 扶手相对「踏步前缘连线」的高度：0.9 为常态，接近天花板或被收头时压低
  const railHAt = (a: number): number => {
    let h = H;
    if (ceilLimit !== Infinity) h = Math.min(h, ceilLimit - noseY(a));
    if (termLen > 0 && a > a1 - termLen) {
      h = Math.min(h, H + ((H_TERM - H) * (a - (a1 - termLen))) / termLen);
    }
    return h;
  };

  const postCount = Math.max(2, Math.ceil((a1 - a0) / STAIR_RAIL_POST_SPACING));
  const ends: RailAnchor[] = [];
  for (const side of [1, -1]) {
    const ox = perpx * halfW * side;
    const oz = perpz * halfW * side;
    const tops: RailAnchor[] = []; // 本侧扶手折线顶点（= 每根柱顶）

    for (let i = 0; i <= postCount; i += 1) {
      const a = a0 + (i / postCount) * (a1 - a0);
      const h = railHAt(a);
      if (h < H_MIN) continue; // 太低 → 这一段栏杆已经收掉
      const stepIdx = Math.min(steps - 1, Math.floor(a / run));
      const stepTopY = baseY + rise * (stepIdx + 1);
      const topPostY = noseY(a) + h;
      const postH = topPostY - stepTopY;
      if (postH < 0.06) continue;
      const cx = from.x + dirx * a + ox;
      const cz = from.z + dirz * a + oz;
      const post = new THREE.Mesh(
        new THREE.BoxGeometry(STAIR_RAIL_POST_T, postH, STAIR_RAIL_POST_T),
        railMat,
      );
      post.position.set(cx, stepTopY + postH / 2, cz);
      post.rotation.y = rotY;
      post.castShadow = true;
      g.add(post);
      tops.push({ x: cx, y: topPostY, z: cz });
    }

    if (tops.length < 2) continue; // 一根柱子立不起来就不放扶手
    addRailPolyline(g, railMat, tops, STAIR_RAIL_TOP_T);
    ends.push(tops[0], tops[tops.length - 1]);
  }
  return ends;
}

/**
 * 给 L 型平台加四面栏杆：四个角柱（略粗）+ 四条平扶手。
 *
 * - dirIn / dirOut：从平台中心指向「第一跑起点」「第二跑终点」的单位向量；
 *   正对它们的边被楼梯占用（BLOCK_DOT = 0.7 判定），只做剩下两条边（L 型 → C 型栏杆）；
 *   都不传时退回四面闭合方框；
 * - anchors：两跑栏杆返回的端点，某角上有更高的扶手收头时，把角柱顶到它；
 * - ceilY：天花板高度，平台贴天花板时自动压低，低于 STAIR_RAIL_MIN_H 整体不放。
 */
function buildPlatformRailing(
  g: THREE.Object3D,
  railMat: THREE.Material,
  cx: number,
  cz: number,
  platformY: number,
  width: number,
  anchors: readonly RailAnchor[],
  ceilY: number | undefined,
  dirIn?: PlanPoint,
  dirOut?: PlanPoint,
): void {
  const hw = width / 2 - STAIR_RAIL_INSET;
  if (hw < 0.05) return;
  let h: number = STAIR_RAIL_TOP_H;
  if (ceilY !== undefined) h = Math.min(h, ceilY - CEIL_GAP - platformY);
  if (h < STAIR_RAIL_MIN_H) return; // 平台离天花板太近，栏杆整体收掉
  const railY = platformY + h;

  // 四角：0=NW 1=NE 2=SE 3=SW；四条边 i 连接 corner[i] → corner[i+1]
  const corners = [
    { x: cx - hw, z: cz - hw },
    { x: cx + hw, z: cz - hw },
    { x: cx + hw, z: cz + hw },
    { x: cx - hw, z: cz + hw },
  ];
  const edgeNormals = [
    // 边中点相对平台中心的方向
    { x: 0, z: -1 },
    { x: 1, z: 0 },
    { x: 0, z: 1 },
    { x: -1, z: 0 },
  ];
  const BLOCK_DOT = 0.7; // 与楼梯走向夹角 < ±45° 视为被这跑占用
  const blocked = edgeNormals.map((n) => {
    if (!dirIn && !dirOut) return false;
    const di = dirIn ? n.x * dirIn.x + n.z * dirIn.z : -2;
    const dout = dirOut ? n.x * dirOut.x + n.z * dirOut.z : -2;
    return di > BLOCK_DOT || dout > BLOCK_DOT;
  });

  // 该角上有没有某跑的斜扶手收头，以及最高收到哪儿
  const anchorTopAt = (p: { x: number; z: number }): number | null => {
    let top: number | null = null;
    for (const a of anchors) {
      if (Math.hypot(a.x - p.x, a.z - p.z) < 1e-4) {
        top = Math.max(top === null ? -1e9 : top, a.y);
      }
    }
    return top;
  };

  // ---- 角柱：与至少一条保留边相连的角必建；两侧都被楼梯占用的死角，只在有扶手收头时立一根收头柱 ----
  const t = STAIR_RAIL_POST_T * 1.5; // 角柱比普通立柱粗一档
  for (let i = 0; i < 4; i += 1) {
    const retained = (blocked[(i + 3) % 4] ? 0 : 1) + (blocked[i] ? 0 : 1);
    const aTop = anchorTopAt(corners[i]);
    if (retained === 0 && aTop === null) continue; // 死角且没有扶手进来 → 不立
    let topY = retained > 0 ? railY : platformY;
    if (aTop !== null) topY = Math.max(topY, aTop);
    const ph = topY - platformY;
    if (ph < 0.05) continue;
    const post = new THREE.Mesh(new THREE.BoxGeometry(t, ph, t), railMat);
    post.position.set(corners[i].x, platformY + ph / 2, corners[i].z);
    post.castShadow = true;
    g.add(post);
  }

  // ---- 平扶手 + 扶手下的密集立柱：只做没被楼梯占用的边 ----
  for (let i = 0; i < 4; i += 1) {
    if (blocked[i]) continue;
    const a = corners[i];
    const b = corners[(i + 1) % 4];
    addRailBar(g, railMat, a.x, railY, a.z, b.x, railY, b.z, STAIR_RAIL_TOP_T);

    // 沿这条边等分插柱，间距与斜坡栏杆一致；两端让给角柱，避免重叠
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const len = Math.hypot(dx, dz);
    const n = Math.max(1, Math.ceil(len / STAIR_RAIL_POST_SPACING));
    for (let j = 1; j < n; j += 1) {
      const tt = j / n;
      const post = new THREE.Mesh(
        new THREE.BoxGeometry(STAIR_RAIL_POST_T, h, STAIR_RAIL_POST_T),
        railMat,
      );
      // 高度用 h（= railY - platformY），天花板压低平台扶手时柱子跟着变矮
      post.position.set(a.x + dx * tt, platformY + h / 2, a.z + dz * tt);
      post.castShadow = true;
      g.add(post);
    }
  }
}

/**
 * 构建楼梯：直跑（from → to）或 L 型（from → 平台 → to）。
 * 返回的 Group 在世界坐标内（level 基准 + 0.021 起，墙高来自 store 或 wallHeight）。
 */
export function buildStair(params: BuildStairParams): THREE.Object3D {
  const g = new THREE.Group();
  g.name = 'stair';

  const style: StairStyle = params.style === 'L' ? 'L' : 'straight';
  const width =
    typeof params.width === 'number' && Number.isFinite(params.width) && params.width > 0.2
      ? params.width
      : STAIR_WIDTH_DEFAULT;
  const steps =
    typeof params.steps === 'number' && Number.isFinite(params.steps)
      ? Math.max(1, Math.round(params.steps))
      : STAIR_STEPS_DEFAULT;
  const railing = params.railing !== false;
  const level = normalizeLevel(params.level);
  const wallHeight = resolveWallHeight(params.wallHeight);
  const floorY =
    typeof params.floorY === 'number' && Number.isFinite(params.floorY)
      ? params.floorY
      : levelBaseY(level, wallHeight) + FLOOR_LIFT;

  const bodyMat = new THREE.MeshStandardMaterial({
    color: toColor(params.bodyColor, BODY_COLOR),
    roughness: 0.85,
    metalness: 0,
  });
  const treadMat = new THREE.MeshStandardMaterial({
    color: toColor(params.treadColor, TREAD_COLOR),
    roughness: 0.8,
    metalness: 0,
  });
  const railMat = new THREE.MeshStandardMaterial({
    color: toColor(params.railingColor, RAIL_COLOR),
    roughness: 0.6,
    metalness: 0.4,
  });

  const from: PlanPoint = { x: params.from.x, z: params.from.z };
  const to: PlanPoint = { x: params.to.x, z: params.to.z };

  if (style === 'L') {
    const split = splitLStair({
      from,
      to,
      corner: params.corner ?? null,
      steps,
    });
    g.userData = { stairId: params.id, style, width, steps, railing, floorY };
    if (!split) return g;

    const c = split.corner;
    // 平台顶面高度：第一跑走完 split.steps1 级
    const platformY = floorY + wallHeight * (split.steps1 / steps);
    // 平台半宽（与栏杆内缩一致）：两跑栏杆各让出这么多，正好停在平台四角
    const hw = width / 2 - STAIR_RAIL_INSET;
    const railAnchors: RailAnchor[] = [];

    // ---- 第一跑：from → corner（栏杆让出平台那一段） ----
    buildStairRun(
      g,
      bodyMat,
      treadMat,
      from,
      { x: c.x, z: c.z },
      floorY,
      platformY,
      split.steps1,
      width,
    );
    if (railing) {
      railAnchors.push(
        ...buildStairRailing(
          g,
          railMat,
          from,
          { x: c.x, z: c.z },
          floorY,
          platformY,
          split.steps1,
          width,
          { trimEnd: hw, ceilY: floorY + wallHeight },
        ),
      );
    }

    // ---- 平台：边长 = 楼梯宽，顶面与第一跑末级齐平 ----
    // 同样拆成「梯身 + 顶面踏步板」：梯身顶到踏步板底面，踏步板占最上面 2cm
    const plateT = 0.14;
    const treadT = 0.02;
    const platformBody = new THREE.Mesh(
      new THREE.BoxGeometry(width, plateT - treadT, width),
      bodyMat,
    );
    // 梯身占 [platformY - plateT, platformY - treadT]，顶面正好贴住踏步板底面（不重叠、不共面）
    platformBody.position.set(c.x, platformY - (plateT + treadT) / 2, c.z);
    platformBody.castShadow = true;
    platformBody.receiveShadow = true;
    g.add(platformBody);

    const platformTread = new THREE.Mesh(new THREE.BoxGeometry(width, treadT, width), treadMat);
    platformTread.position.set(c.x, platformY - treadT / 2, c.z);
    platformTread.castShadow = true;
    platformTread.receiveShadow = true;
    g.add(platformTread);

    // ---- 第二跑：corner → to（栏杆从平台边开始，不铺进平台） ----
    buildStairRun(
      g,
      bodyMat,
      treadMat,
      { x: c.x, z: c.z },
      to,
      platformY,
      floorY + wallHeight,
      split.steps2,
      width,
    );
    if (railing) {
      railAnchors.push(
        ...buildStairRailing(
          g,
          railMat,
          { x: c.x, z: c.z },
          to,
          platformY,
          floorY + wallHeight,
          split.steps2,
          width,
          // 第二跑整段在楼梯井洞口里（上方没有楼板），不按天花板压；
          // 只在到达上层前收头，避免一根杆子平白高出楼面
          { trimStart: hw, termLen: 0.7 },
        ),
      );
    }

    // ---- 平台栏杆：让开两跑接入的那两条边，只做剩下两条（L 型），放在两跑之后建 ----
    if (railing) {
      const dirIn = {
        x: (from.x - c.x) / split.d1,
        z: (from.z - c.z) / split.d1,
      };
      const dirOut = {
        x: (to.x - c.x) / split.d2,
        z: (to.z - c.z) / split.d2,
      };
      buildPlatformRailing(
        g,
        railMat,
        c.x,
        c.z,
        platformY,
        width,
        railAnchors,
        floorY + wallHeight,
        dirIn,
        dirOut,
      );
    }
    return g;
  }

  // ---- 直跑 ----
  g.userData = { stairId: params.id, style, width, steps, railing, floorY };
  buildStairRun(g, bodyMat, treadMat, from, to, floorY, floorY + wallHeight, steps, width);
  if (railing) {
    buildStairRailing(g, railMat, from, to, floorY, floorY + wallHeight, steps, width, {
      ceilY: floorY + wallHeight,
    });
  }
  return g;
}
