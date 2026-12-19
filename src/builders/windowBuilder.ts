/**
 * 窗户几何（原版「窗户」段迁移）：8 种窗型 + 5 种分格样式 + A/B 开向 + 开合角度。
 *
 * 局部坐标：原点 = 洞口中心（墙中心线处），x 沿墙方向，y 向上，z 垂直墙面。
 * 返回的 Group 已按 open（0..1）摆好窗扇姿态；之后动画只需调用 applyWindowOpen(group, open)。
 * 不访问 DOM / scene；外框、窗扇、玻璃使用独立的纯色 PBR 材质。
 */
import * as THREE from 'three';
import type { ColorValue, WindowStyle, WindowType } from '../types';
import { WINDOW_STYLES, WINDOW_TYPES } from '../types';
import { WALL_T } from './wallBuilder';
import { toColor } from './shared';

const WINDOW_WIDTH_DEFAULT = 1.5;
const WINDOW_HEIGHT_DEFAULT = 1.5;
const WINDOW_BAR_T = 0.06;
const SASH_T = 0.03;
const OVERLAP = 0.02; // 两扇搭接量（中缝处互相压住 2cm，不透光）

const FRAME_COLOR = 0x4b4b4b;
const SASH_COLOR = 0x6a6a6a;
const GLASS_COLOR = 0xcfe8ff;

export interface WindowMaterials {
  frame: THREE.MeshStandardMaterial;
  sash: THREE.MeshStandardMaterial;
  glass: THREE.MeshPhysicalMaterial;
}

/** 可驱动的窗扇枢轴：不同窗型各自绕轴旋转或平移 */
export type WindowPivot =
  | { obj: THREE.Object3D; axis: 'rot-y'; sign: number }
  | { obj: THREE.Object3D; axis: 'rot-x'; sign: number }
  | { obj: THREE.Object3D; axis: 'slide-x'; baseX: number; range: number }
  | { obj: THREE.Object3D; axis: 'slide-y'; baseY: number; range: number }
  | { obj: THREE.Object3D; axis: 'slide-y-rev'; baseY: number; range: number };

export interface BuildWindowParams {
  /** 洞口宽（米），默认 1.5 */
  width?: number;
  /** 洞口高（米），默认 1.5 */
  height?: number;
  /** 窗型，默认 'casement'（与原版放置默认一致） */
  type?: WindowType;
  /** 分格样式（仅 fixed / opening 生效），默认 'single' */
  style?: WindowStyle;
  /** 开向：false = A 面（默认），true = B 面（镜像） */
  flip?: boolean;
  /** 开合进度 0..1，默认 0（关闭） */
  open?: number;
  frameColor?: ColorValue | null;
  sashColor?: ColorValue | null;
  id?: number;
}

type FrameBarFn = (
  sx: number,
  sy: number,
  sz: number,
  px: number,
  py: number,
  pz?: number,
  matKey?: 'frame' | 'sash',
) => THREE.Mesh;

function makeWindowMaterials(params: BuildWindowParams): WindowMaterials {
  return {
    frame: new THREE.MeshStandardMaterial({
      color: toColor(params.frameColor, FRAME_COLOR),
      roughness: 0.5,
      metalness: 0.55,
    }),
    sash: new THREE.MeshStandardMaterial({
      color: toColor(params.sashColor, SASH_COLOR),
      roughness: 0.55,
      metalness: 0.45,
    }),
    glass: new THREE.MeshPhysicalMaterial({
      color: GLASS_COLOR,
      transparent: true,
      opacity: 0.25,
      roughness: 0.1,
      metalness: 0,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
  };
}

/**
 * 把一扇窗扇（外框条 + 玻璃）挂到 parent 里，扇子始终以「parent 原点 + (offsetX, offsetY)」为中心：
 * - offsetY：顶部铰链（上悬窗）时扇子挂在 pivot 下方；滑动扇居中时也靠它定位；
 * - offsetX：侧边铰链（平开窗）时扇子挂在 pivot 侧边，再整体挪回洞口正中。
 */
function buildSashInto(
  parent: THREE.Object3D,
  w: number,
  h: number,
  mats: WindowMaterials,
  depth: number,
  withGlass: boolean,
  offsetY = 0,
  offsetX = 0,
): void {
  const addBar = (sx: number, sy: number, px: number, py: number): void => {
    const bar = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, depth * 0.7), mats.sash);
    bar.position.set(px + offsetX, py, 0);
    bar.castShadow = true;
    parent.add(bar);
  };
  addBar(SASH_T, h, -w / 2 + SASH_T / 2, offsetY);
  addBar(SASH_T, h, w / 2 - SASH_T / 2, offsetY);
  addBar(w, SASH_T, 0, offsetY + h / 2 - SASH_T / 2);
  addBar(w, SASH_T, 0, offsetY - h / 2 + SASH_T / 2);

  if (withGlass) {
    const glass = new THREE.Mesh(
      new THREE.PlaneGeometry(w - SASH_T * 2, h - SASH_T * 2),
      mats.glass,
    );
    glass.position.set(offsetX, offsetY, 0);
    glass.renderOrder = 2;
    glass.userData.windowGlass = true;
    parent.add(glass);
  }
}

/**
 * 应用窗户分格样式（仅对 fixed / opening 生效）。
 * 横竖棂条宽度 = barT * 0.6，深度略小于外框，贴在洞口内不超出框面。
 */
function applyWindowStyle(
  frameBar: FrameBarFn,
  width: number,
  height: number,
  barT: number,
  depth: number,
  style: WindowStyle,
): void {
  const innerW = width - barT * 2;
  const innerH = height - barT * 2;
  const t = barT * 0.6;
  if (style === 'grid') {
    frameBar(innerW, t, depth * 0.9, 0, 0, 0); // 一横一竖：田字格
    frameBar(t, innerH, depth * 0.9, 0, 0, 0);
  } else if (style === 'transom') {
    frameBar(innerW, t, depth * 0.9, 0, height / 6, 0); // 一条高窗横档
  } else if (style === 'bands') {
    // 两条横档把窗分成三条横向通带
    for (let i = 1; i < 3; i += 1) {
      frameBar(innerW, barT * 0.5, depth * 0.9, 0, -height / 2 + i * (height / 3), 0);
    }
  } else if (style === 'tall-grid') {
    // 田字 + 下半部两道竖棂，形成上大下密的高窗格
    frameBar(innerW, t, depth * 0.9, 0, 0, 0);
    frameBar(t, innerH, depth * 0.9, 0, 0, 0);
    frameBar(t * 0.8, innerH / 2 - barT, depth * 0.9, 0, innerH / 4, 0);
    frameBar(t * 0.8, innerH / 2 - barT, depth * 0.9, 0, -innerH / 4, 0);
  }
}

/** 安全读取 userData.pivots（避免把 userData 的宽泛类型漏成 any） */
export function getWindowPivots(object: THREE.Object3D): WindowPivot[] {
  const pivots = (object.userData as { pivots?: unknown }).pivots;
  return Array.isArray(pivots) ? (pivots as WindowPivot[]) : [];
}

/**
 * 把 open（0..1）写到窗扇几何上（重建后 / 每帧动画都走这里）。
 *
 * - rot-y：平开窗绕竖轴转 open × 90°（sign 区分 A/B 开向与左右铰链）；
 * - rot-x：上悬窗绕顶部横轴向外推 open × 60°；
 * - slide-x：推拉窗右扇左移；
 * - slide-y / slide-y-rev：单悬下扇上移 / 双悬上下扇相向移动。
 */
export function applyWindowOpen(object: THREE.Object3D, open: number): void {
  const value = THREE.MathUtils.clamp(Number.isFinite(open) ? open : 0, 0, 1);
  for (const p of getWindowPivots(object)) {
    if (p.axis === 'rot-y') {
      p.obj.rotation.y = value * Math.PI * 0.5 * p.sign;
    } else if (p.axis === 'rot-x') {
      p.obj.rotation.x = ((-value * Math.PI) / 3) * p.sign;
    } else if (p.axis === 'slide-x') {
      p.obj.position.x = p.baseX - value * p.range;
    } else if (p.axis === 'slide-y') {
      p.obj.position.y = p.baseY + value * p.range;
    } else {
      p.obj.position.y = p.baseY - value * p.range;
    }
  }

  // 整窗玻璃只在 fixed / opening 显示（其余类型的玻璃在各自窗扇里）
  const glass = (object.userData as { glass?: THREE.Mesh }).glass;
  const type = (object.userData as { type?: WindowType }).type;
  if (glass) glass.visible = type === 'fixed' || type === 'opening';
}

export function buildWindow(params: BuildWindowParams = {}): THREE.Object3D {
  const g = new THREE.Group();
  g.name = 'window';

  const width =
    typeof params.width === 'number' && Number.isFinite(params.width) && params.width > 0.1
      ? params.width
      : WINDOW_WIDTH_DEFAULT;
  const height =
    typeof params.height === 'number' && Number.isFinite(params.height) && params.height > 0.1
      ? params.height
      : WINDOW_HEIGHT_DEFAULT;
  const type: WindowType =
    params.type !== undefined && (WINDOW_TYPES as readonly string[]).includes(params.type)
      ? params.type
      : 'casement';
  const style: WindowStyle =
    params.style !== undefined && (WINDOW_STYLES as readonly string[]).includes(params.style)
      ? params.style
      : 'single';
  const flip = params.flip === true;
  const open = THREE.MathUtils.clamp(
    typeof params.open === 'number' && Number.isFinite(params.open) ? params.open : 0,
    0,
    1,
  );

  const mats = makeWindowMaterials(params);
  const barT = WINDOW_BAR_T;
  const depth = WALL_T + 0.04; // 外凸 0.02

  const frameMeshes: THREE.Mesh[] = [];
  const frameBar: FrameBarFn = (sx, sy, sz, px, py, pz = 0, matKey = 'frame') => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), mats[matKey]);
    mesh.position.set(px, py, pz);
    mesh.castShadow = true;
    g.add(mesh);
    frameMeshes.push(mesh);
    return mesh;
  };

  // ---- 外框（opening 无外框，直接留洞口） ----
  if (type !== 'opening') {
    frameBar(barT, height, depth, -width / 2 + barT / 2, 0, 0);
    frameBar(barT, height, depth, width / 2 - barT / 2, 0, 0);
    frameBar(width - barT * 2, barT, depth, 0, height / 2 - barT / 2, 0);
    frameBar(width - barT * 2, barT, depth, 0, -height / 2 + barT / 2, 0);
  }

  // ---- 整窗玻璃（fixed / opening 显示，其余窗型由窗扇自带玻璃） ----
  const glass = new THREE.Mesh(
    new THREE.PlaneGeometry(width - barT * 2, height - barT * 2),
    mats.glass,
  );
  glass.renderOrder = 2;
  glass.userData.windowGlass = true;
  g.add(glass);

  // ---- 各类型窗扇 ----
  const pivots: WindowPivot[] = [];
  const innerW = width - barT * 2;
  const innerH = height - barT * 2;
  // A 面（flip=false）铰链在左、正向转；B 面（flip=true）整体镜像：铰链换右边 + 旋转方向取反
  const flipSign = flip ? -1 : 1;

  if (type === 'casement') {
    // 平开窗：单扇侧边铰链；pivot 落在铰链侧内边缘，扇子再整体移 innerW/2 落到洞口正中
    const pivot = new THREE.Group();
    pivot.position.set(flipSign > 0 ? -width / 2 + barT : width / 2 - barT, 0, 0);
    buildSashInto(pivot, innerW, innerH, mats, depth, true, 0, (flipSign * innerW) / 2);
    g.add(pivot);
    pivots.push({ obj: pivot, axis: 'rot-y', sign: flipSign });
  } else if (type === 'awning') {
    // 上悬窗：顶部铰链，绕横轴向外推；扇子整体挂在 pivot 下方 innerH/2 处
    const pivot = new THREE.Group();
    pivot.position.set(0, height / 2 - barT, 0);
    buildSashInto(pivot, innerW, innerH, mats, depth, true, -innerH / 2);
    g.add(pivot);
    pivots.push({ obj: pivot, axis: 'rot-x', sign: flipSign });
  } else if (type === 'sliding') {
    // 两扇推拉：左扇固定、右扇沿 x 向左滑。
    // 两扇各占洞口一半，中缝压边 2*overlap；行程 = 两扇中心距，滑到底时两扇完全重合且不越出洞口。
    const halfW = (innerW + OVERLAP * 2) / 2;
    const fixedSash = new THREE.Group();
    fixedSash.position.set(-halfW / 2 + OVERLAP, 0, depth * 0.24);
    buildSashInto(fixedSash, halfW, innerH, mats, depth * 0.6, true);
    g.add(fixedSash);

    const pivot = new THREE.Group();
    pivot.position.set(halfW / 2 - OVERLAP, 0, -depth * 0.24);
    buildSashInto(pivot, halfW, innerH, mats, depth * 0.6, true);
    g.add(pivot);
    pivots.push({
      obj: pivot,
      axis: 'slide-x',
      baseX: halfW / 2 - OVERLAP,
      range: halfW - OVERLAP * 2,
    });
  } else if (type === 'hung') {
    // 单悬：上扇固定、下扇向上滑；两扇各占洞口一半，中缝压边 2*overlap
    const halfH = (innerH + OVERLAP * 2) / 2;
    const upper = new THREE.Group();
    upper.position.set(0, halfH / 2 - OVERLAP, depth * 0.22);
    buildSashInto(upper, innerW, halfH, mats, depth * 0.5, true);
    g.add(upper);

    const baseY = -halfH / 2 + OVERLAP;
    const pivot = new THREE.Group();
    pivot.position.set(0, baseY, -depth * 0.22);
    buildSashInto(pivot, innerW, halfH, mats, depth * 0.5, true);
    g.add(pivot);
    pivots.push({ obj: pivot, axis: 'slide-y', baseY, range: halfH - OVERLAP * 2 });
  } else if (type === 'double-hung') {
    // 双悬：上下扇相向滑动，各滑一半行程后在中线重叠
    const halfH = (innerH + OVERLAP * 2) / 2;
    const upperY = halfH / 2 - OVERLAP;
    const lowerY = -halfH / 2 + OVERLAP;

    const pivotUpper = new THREE.Group();
    pivotUpper.position.set(0, upperY, depth * 0.22);
    buildSashInto(pivotUpper, innerW, halfH, mats, depth * 0.5, true);
    g.add(pivotUpper);

    const pivotLower = new THREE.Group();
    pivotLower.position.set(0, lowerY, -depth * 0.22);
    buildSashInto(pivotLower, innerW, halfH, mats, depth * 0.5, true);
    g.add(pivotLower);

    const travel = halfH / 2 - OVERLAP;
    pivots.push({ obj: pivotLower, axis: 'slide-y', baseY: lowerY, range: travel });
    pivots.push({ obj: pivotUpper, axis: 'slide-y-rev', baseY: upperY, range: travel });
  } else if (type === 'louvered') {
    // 百叶：一排向下倾斜 30° 的斜板，不能打开
    const count = Math.max(4, Math.floor(height / 0.2));
    const slotH = innerH / count;
    for (let i = 0; i < count; i += 1) {
      const blade = new THREE.Mesh(
        new THREE.BoxGeometry(innerW - 0.02, slotH * 0.9, 0.03),
        mats.sash,
      );
      blade.position.set(0, -height / 2 + barT + (i + 0.5) * slotH, 0);
      blade.rotation.x = -Math.PI / 6;
      blade.castShadow = true;
      g.add(blade);
      frameMeshes.push(blade);
    }
  }
  // fixed / opening 没有窗扇，只有外框（opening 无）与整窗玻璃

  // ---- 分格样式（仅 fixed / opening） ----
  if ((type === 'fixed' || type === 'opening') && style !== 'single') {
    applyWindowStyle(frameBar, width, height, barT, depth, style);
  }

  g.userData = {
    windowId: params.id,
    frameMeshes,
    mats,
    pivots,
    glass,
    type,
    style,
  };

  applyWindowOpen(g, open);
  return g;
}
