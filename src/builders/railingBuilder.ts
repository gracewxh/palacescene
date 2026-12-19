/**
 * 阳台 / 天台栏杆（原版「栏杆」段迁移）。
 *
 * 约定：
 * - from / to 为平面点 {x, z}（第二分量是世界 z，不是高度）；
 * - 立柱沿线路等距布置、逐柱落地（柱长随地面起伏自适应）；顶部扶手始终水平，标高 = 最高地面 + height；
 * - 样式：rail 中间一道横杆（跟着扶手走，避免坡地上相邻段高低接不上）/ glass 贴地梯形玻璃 /
 *   slat 密集细竖条；
 * - 附带隐形碰撞挡板（不可见 Box，不渲染只挡漫游射线），以不可枚举属性 railingCollider 挂在组上，
 *   不放进 userData（避免 GLB 导出 / JSON 克隆循环引用）。
 * - 地面高度：优先 baseY；否则 1 层用 groundAt(x,z)（平地默认 0），2 层及以上 = 层基准 + 0.02。
 */
import * as THREE from 'three';
import type { ColorValue, Point2D, RailingStyle } from '../types';
import { RAILING_STYLES } from '../types';
import { RAILING_DEFAULTS } from '../serializer/defaults';
import { levelBaseY, normalizeLevel, resolveWallHeight, toColor } from './shared';

export const RAILING_HEIGHT_DEFAULT = RAILING_DEFAULTS.height;
export const RAILING_POST_SPACING_DEFAULT = RAILING_DEFAULTS.spacing;

const POST_T = 0.05; // 立柱截面
const HANDRAIL_T = 0.06; // 顶部扶手截面
const MIDRAIL_T = 0.04; // 中间横杆截面
const COLLIDER_T = 0.1; // 隐形碰撞板厚度
const RAILING_COLOR = 0x4b4b4b;
const GLASS_COLOR = 0xcfe8ff;

export interface BuildRailingParams {
  from: Point2D;
  to: Point2D;
  /** 扶手到最高地面的高度（米），默认 1.1 */
  height?: number;
  /** 样式，默认 'rail' */
  style?: RailingStyle;
  /** 立柱间距（米），默认 1.2 */
  spacing?: number;
  color?: ColorValue | null;
  /** 所在楼层，默认 1 */
  level?: number;
  /** 覆盖层高；缺省从 editor store 读取 */
  wallHeight?: number;
  /** 强制统一地面标高（忽略 groundAt / 楼层规则） */
  baseY?: number;
  /** 1 层地面采样（如地形 heightAt）；缺省平地 0 */
  groundAt?: (x: number, z: number) => number;
  /** 折线相邻段共用拐角柱：跳过本段首柱 */
  skipFirstPost?: boolean;
  /** 闭合段跳过末柱 */
  skipLastPost?: boolean;
  visible?: boolean;
  id?: number;
}

interface RailingPoint {
  x: number;
  z: number;
  groundY: number;
}

/** 读取栏杆附带的隐形碰撞挡板（无则返回 null） */
export function getRailingCollider(object: THREE.Object3D): THREE.Mesh | null {
  const collider = (object as THREE.Object3D & { railingCollider?: unknown }).railingCollider;
  return collider instanceof THREE.Mesh ? collider : null;
}

export function buildRailing(params: BuildRailingParams): THREE.Object3D {
  const g = new THREE.Group();
  g.name = 'railing';

  const style: RailingStyle =
    params.style !== undefined && (RAILING_STYLES as readonly string[]).includes(params.style)
      ? params.style
      : 'rail';
  const height =
    typeof params.height === 'number' && Number.isFinite(params.height) && params.height > 0
      ? params.height
      : RAILING_HEIGHT_DEFAULT;
  const spacing =
    typeof params.spacing === 'number' && Number.isFinite(params.spacing) && params.spacing > 0
      ? params.spacing
      : RAILING_POST_SPACING_DEFAULT;
  const level = normalizeLevel(params.level);
  const wallHeight = resolveWallHeight(params.wallHeight);

  const mat = new THREE.MeshStandardMaterial({
    color: toColor(params.color, RAILING_COLOR),
    roughness: 0.6,
    metalness: 0.4,
  });
  const glassMat = new THREE.MeshPhysicalMaterial({
    color: GLASS_COLOR,
    transparent: true,
    opacity: 0.3,
    roughness: 0.1,
    metalness: 0,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  const dx = params.to.x - params.from.x;
  const dz = params.to.z - params.from.z;
  const totalLen = Math.hypot(dx, dz);
  if (totalLen < 0.1) {
    g.userData.railingId = params.id;
    return g;
  }

  // 逐点取地面高：baseY 强制统一；1 层跟地形采样；2 层及以上踩在楼板面（+0.02）
  const fixedBaseY =
    typeof params.baseY === 'number' && Number.isFinite(params.baseY) ? params.baseY : null;
  const groundAt = params.groundAt;
  const getGroundY = (x: number, z: number): number => {
    if (fixedBaseY !== null) return fixedBaseY;
    if (level === 1) return groundAt ? groundAt(x, z) : 0;
    return levelBaseY(level, wallHeight) + 0.02;
  };

  // 1) 沿途立柱节点，顺便找整段最高的地面点
  const postCount = Math.max(2, Math.ceil(totalLen / spacing) + 1);
  const points: RailingPoint[] = [];
  let maxGroundY = -Infinity;
  for (let i = 0; i < postCount; i += 1) {
    const t = i / (postCount - 1);
    const px = params.from.x + dx * t;
    const pz = params.from.z + dz * t;
    const gy = getGroundY(px, pz);
    points.push({ x: px, z: pz, groundY: gy });
    if (gy > maxGroundY) maxGroundY = gy;
  }

  // 顶面绝对水平：最高地面 + 栏杆高度
  const topY = maxGroundY + height;

  // 2) 立柱：逐柱落地，长度自适应（柱脚随地面、柱顶齐平）
  const skipFirst = params.skipFirstPost === true;
  const skipLast = params.skipLastPost === true;
  for (let i = 0; i < points.length; i += 1) {
    if (skipFirst && i === 0) continue;
    if (skipLast && i === points.length - 1) continue;
    const pt = points[i];
    const postH = topY - pt.groundY;
    if (postH < 0.05) continue; // 地形突变时防止柱子反向
    const post = new THREE.Mesh(new THREE.BoxGeometry(POST_T, postH, POST_T), mat);
    post.position.set(pt.x, pt.groundY + postH / 2, pt.z);
    post.castShadow = true;
    post.receiveShadow = true;
    g.add(post);
  }

  // 3) 顶部扶手：一整根水平杆，两端正好落在首末柱顶（中心线在 topY）
  const handRail = new THREE.Mesh(new THREE.BoxGeometry(totalLen, HANDRAIL_T, HANDRAIL_T), mat);
  handRail.position.set((params.from.x + params.to.x) / 2, topY, (params.from.z + params.to.z) / 2);
  handRail.rotation.y = Math.atan2(-dz / totalLen, dx / totalLen);
  handRail.castShadow = true;
  handRail.receiveShadow = true;
  g.add(handRail);

  // 4) 填充：逐段生成，段内再按地形取高
  for (let i = 0; i < points.length - 1; i += 1) {
    const p1 = points[i];
    const p2 = points[i + 1];
    const segDx = p2.x - p1.x;
    const segDz = p2.z - p1.z;
    const segLen = Math.hypot(segDx, segDz);
    if (segLen < 0.01) continue;
    const segRotY = Math.atan2(-segDz, segDx);
    const midX = (p1.x + p2.x) / 2;
    const midZ = (p1.z + p2.z) / 2;

    if (style === 'glass') {
      // 贴地梯形玻璃：底边两点各取各的地面高，顶边统一到 topY
      const geo = new THREE.BufferGeometry();
      const vertices = new Float32Array([
        p1.x,
        p1.groundY,
        p1.z, // 左下
        p2.x,
        p2.groundY,
        p2.z, // 右下
        p2.x,
        topY,
        p2.z, // 右上
        p1.x,
        topY,
        p1.z, // 左上
      ]);
      geo.setAttribute('position', new THREE.BufferAttribute(vertices, 3));
      geo.setIndex(new THREE.BufferAttribute(new Uint16Array([0, 1, 2, 0, 2, 3]), 1));
      geo.computeVertexNormals();
      g.add(new THREE.Mesh(geo, glassMat));
    } else if (style === 'slat') {
      const slatCount = Math.max(2, Math.floor(segLen / 0.15));
      for (let j = 1; j < slatCount; j += 1) {
        const t = j / slatCount;
        const px = p1.x + segDx * t;
        const pz = p1.z + segDz * t;
        const py = getGroundY(px, pz);
        const slatH = topY - py;
        if (slatH < 0.05) continue;
        const slat = new THREE.Mesh(new THREE.BoxGeometry(0.02, slatH, 0.02), mat);
        slat.position.set(px, py + slatH / 2, pz);
        slat.castShadow = true;
        g.add(slat);
      }
    } else {
      // 中间横杆跟着扶手走（高度 = topY - height/2），不跟着地形起伏 ——
      // 否则坡地上相邻两段的横杆会一高一低接不上
      const midRail = new THREE.Mesh(new THREE.BoxGeometry(segLen, MIDRAIL_T, MIDRAIL_T), mat);
      midRail.position.set(midX, topY - height * 0.5, midZ);
      midRail.rotation.y = segRotY;
      midRail.castShadow = true;
      g.add(midRail);
    }
  }

  // 5) 隐形碰撞板：漫游时挡人。材质 visible=false → 不渲染、不投影，但仍参与射线检测
  let minGroundY = Infinity;
  for (const pt of points) if (pt.groundY < minGroundY) minGroundY = pt.groundY;
  const colliderH = topY - minGroundY;
  if (colliderH > 0.1) {
    const collider = new THREE.Mesh(
      new THREE.BoxGeometry(totalLen, colliderH, COLLIDER_T),
      new THREE.MeshBasicMaterial({ visible: false, side: THREE.DoubleSide }),
    );
    collider.position.set(
      (params.from.x + params.to.x) / 2,
      minGroundY + colliderH / 2,
      (params.from.z + params.to.z) / 2,
    );
    collider.rotation.y = Math.atan2(-dz / totalLen, dx / totalLen);
    collider.castShadow = false;
    collider.receiveShadow = false;
    // 不可枚举属性：userData 会被 Object3D.clone 里的 JSON.stringify 序列化，
    // 而 collider.parent 指回 g，塞进 userData 就是循环引用（GLB 导出时直接抛错）
    Object.defineProperty(g, 'railingCollider', {
      value: collider,
      enumerable: false,
      configurable: true,
    });
    g.add(collider);
  }

  g.userData.railingId = params.id;
  g.visible = params.visible !== false;
  return g;
}
