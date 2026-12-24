/**
 * 门几何（原版「门（7 种类型 / 6 种样式）」段迁移）。
 *
 * 局部坐标：原点 = 洞口中心（墙中心线处），x 沿墙方向，y 向上，z 垂直墙面；
 * 门扇内容约定 x∈[0, w]、y∈[-h/2, h/2]，板厚中心在 z=0（buildDoorLeaf）。
 *
 * 类型：hinged 单开 / double 双开 / french 法式双开（强制玻璃扇）/ sliding 推拉 /
 *       pocket 隐藏推拉 / barn 谷仓外挂滑门（带滑轨）/ folding 折叠门。
 * 开向：flip=false → A 面（swing=+1），flip=true → B 面（swing=-1）；门把手与谷仓轨道同步翻面。
 * 返回的 Group 已按 open 摆好姿态；动画调用 applyDoorOpen(group, open)。
 */
import * as THREE from 'three';
import type { ColorValue, DoorStyle, DoorType } from '../types';
import { DOOR_STYLES, DOOR_TYPES } from '../types';
import { WALL_T } from './wallBuilder';
import { toColor } from './shared';

const DOOR_WIDTH_DEFAULT = 0.9;
const DOOR_HEIGHT_DEFAULT = 2.1;
const BAR_T = 0.06;
const FRAME_COLOR = 0x4b4b4b;
const PANEL_COLOR = 0x8a7f6a;
const HANDLE_COLOR = 0x3a3a3a;
const PANEL_GLASS_COLOR = 0xcfe8ff;

/** 门扇厚 */
export const DOOR_T = 0.04;

export interface DoorMaterials {
  frame: THREE.MeshStandardMaterial;
  panel: THREE.MeshStandardMaterial;
  handle: THREE.MeshStandardMaterial;
  panelGlass: THREE.MeshPhysicalMaterial;
}

/** 可驱动的门扇枢轴：旋转 / 沿墙平移 / 折叠（第一扇带子扇） */
export type DoorPivot =
  | { obj: THREE.Object3D; axis: 'rot-y'; sign: number }
  | { obj: THREE.Object3D; axis: 'slide-x-door'; dir: number; range: number }
  | { obj: THREE.Object3D; axis: 'fold'; sub: THREE.Object3D; sign: number };

export interface BuildDoorParams {
  /** 洞口宽（米），默认 0.9 */
  width?: number;
  /** 洞口高（米），默认 2.1 */
  height?: number;
  /** 门型，默认 'hinged' */
  type?: DoorType;
  /** 门板样式，默认 'panel'；type='french' 时强制 'glass' */
  style?: DoorStyle;
  /** 开向：false = A 面，true = B 面 */
  flip?: boolean;
  /** 开合进度 0..1，默认 0 */
  open?: number;
  panelColor?: ColorValue | null;
  id?: number;
}

type LeafSide = 'right' | 'left' | 'none';

function makeDoorMaterials(params: BuildDoorParams): DoorMaterials {
  return {
    frame: new THREE.MeshStandardMaterial({ color: FRAME_COLOR, roughness: 0.5, metalness: 0.55 }),
    panel: new THREE.MeshStandardMaterial({
      color: toColor(params.panelColor, PANEL_COLOR),
      roughness: 0.7,
      metalness: 0.05,
    }),
    handle: new THREE.MeshStandardMaterial({ color: HANDLE_COLOR, roughness: 0.4, metalness: 0.7 }),
    panelGlass: new THREE.MeshPhysicalMaterial({
      color: PANEL_GLASS_COLOR,
      transparent: true,
      opacity: 0.3,
      roughness: 0.1,
      metalness: 0,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
  };
}

/**
 * 门扇表面装饰（只对实体门板生效；glass 样式本身是边梃 + 玻璃，不走这里）。
 * 嵌板贴在 +z 面外侧 6mm，厚度 12~18mm；half-louvered 的百叶随 X 轴倾斜。
 */
function applyDoorStyle(
  leaf: THREE.Object3D,
  w: number,
  h: number,
  mats: DoorMaterials,
  style: DoorStyle,
): void {
  if (style === 'panel' || style === 'glass') return;
  const z = DOOR_T / 2 + 0.006;
  const slab = (sx: number, sy: number, px: number, py: number, d = 0.018): THREE.Mesh => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, d), mats.panel);
    m.position.set(px, py, z);
    leaf.add(m);
    return m;
  };

  if (style === 'six-panel') {
    // 2 列 × 3 行微凸嵌板
    for (let i = 0; i < 2; i += 1) {
      for (let j = 0; j < 3; j += 1) {
        slab(w * 0.32, h * 0.21, w / 2 + (i ? 1 : -1) * w * 0.19, (j - 1) * h * 0.26);
      }
    }
  } else if (style === 'shaker') {
    // 中心一块大平嵌板（四周留边）
    slab(w * 0.64, h * 0.7, w / 2, 0, 0.014);
  } else if (style === 'half-louvered') {
    // 上半百叶，下半实心嵌板
    const count = 8;
    const zone = h * 0.42;
    const slotH = zone / count;
    for (let i = 0; i < count; i += 1) {
      const blade = new THREE.Mesh(new THREE.BoxGeometry(w * 0.66, slotH * 0.8, 0.012), mats.panel);
      blade.position.set(w / 2, h / 2 - 0.1 - (i + 0.5) * slotH, z);
      blade.rotation.x = -Math.PI / 7;
      leaf.add(blade);
    }
    slab(w * 0.66, h * 0.38, w / 2, -h * 0.26, 0.016);
  } else if (style === 'modern') {
    // 一道横向深色把手槽 + 两条竖向分缝
    const slot = new THREE.Mesh(new THREE.BoxGeometry(w * 0.58, 0.035, 0.022), mats.handle);
    slot.position.set(w / 2, 0, z);
    leaf.add(slot);
    const seam = (px: number): void => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(0.012, h * 0.8, 0.014), mats.panel);
      m.position.set(px, 0, z);
      leaf.add(m);
    };
    seam(w * 0.16);
    seam(w * 0.84);
  }
}

/**
 * 单扇门板：内容占 x∈[0, w]、y∈[-h/2, h/2]，板厚中心 z=0。
 * side 决定把手贴哪一侧边梃（right / left / none）；zSign 决定把手装 +z 还是 -z 面
 * （开门方向翻面时，把手跟着换到被推的那一面）。
 */
export function buildDoorLeaf(
  w: number,
  h: number,
  mats: DoorMaterials,
  style: DoorStyle,
  side: LeafSide,
  zSign = 1,
): THREE.Group {
  const leaf = new THREE.Group();
  const part = (sx: number, sy: number, px: number, py: number): THREE.Mesh => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, DOOR_T), mats.panel);
    m.position.set(px, py, 0);
    m.castShadow = true;
    leaf.add(m);
    return m;
  };

  if (style === 'glass') {
    // 玻璃门：左右边梃 + 上下横档围出真实通透的玻璃洞
    const st = Math.min(0.11, w * 0.24);
    const rt = Math.min(0.15, h * 0.13);
    const rb = Math.min(0.2, h * 0.18);
    part(st, h, st / 2, 0);
    part(st, h, w - st / 2, 0);
    part(w - st * 2, rt, w / 2, h / 2 - rt / 2);
    part(w - st * 2, rb, w / 2, -h / 2 + rb / 2);
    const glass = new THREE.Mesh(new THREE.PlaneGeometry(w - st * 2, h - rt - rb), mats.panelGlass);
    glass.position.set(w / 2, (rb - rt) / 2, 0);
    glass.renderOrder = 2;
    leaf.add(glass);
  } else {
    part(w, h, w / 2, 0);
    applyDoorStyle(leaf, w, h, mats, style);
  }

  // 把手：距门底 1.0m（小门按 h-0.25 限幅），贴自由边；小圆柱当把手座 + 横向手柄
  if (side !== 'none') {
    const hx = side === 'right' ? w - 0.1 : 0.1;
    const hy = -h / 2 + Math.min(1.0, h - 0.25);
    const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.05, 10), mats.handle);
    stem.rotation.x = Math.PI / 2;
    stem.position.set(hx, hy, zSign * (DOOR_T / 2 + 0.02));
    leaf.add(stem);
    const grip = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.014, 0.12, 10), mats.handle);
    grip.rotation.z = Math.PI / 2;
    grip.position.set(hx + (side === 'right' ? -0.05 : 0.05), hy, zSign * (DOOR_T / 2 + 0.05));
    leaf.add(grip);
  }
  return leaf;
}

/**
 * 谷仓门滑轨：静态横轨 + 随门移动的吊轮架。
 * 滑轨长度覆盖「门板关闭位 → 全开位」整个行程，中点随行程左移，门滑到底时吊架仍在轨上。
 */
function addBarnRail(
  g: THREE.Object3D,
  leafW: number,
  range: number,
  height: number,
  depth: number,
  mats: DoorMaterials,
  zSign = 1,
): void {
  const railZ = zSign * (depth / 2 + 0.035);
  const rail = new THREE.Mesh(
    new THREE.BoxGeometry(leafW + range + 0.16, 0.045, 0.03),
    mats.handle,
  );
  rail.position.set(-range / 2, height / 2 + 0.05, railZ);
  rail.castShadow = true;
  g.add(rail);

  const bracket = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.045, 10), mats.handle);
  bracket.rotation.z = Math.PI / 2;
  bracket.position.set(-range / 2, height / 2 + 0.01, railZ);
  g.add(bracket);
}

/** 安全读取 userData.pivots */
export function getDoorPivots(object: THREE.Object3D): DoorPivot[] {
  const pivots = (object.userData as { pivots?: unknown }).pivots;
  return Array.isArray(pivots) ? (pivots as DoorPivot[]) : [];
}

/**
 * 按 open（0..1）把开合状态写到门扇几何上（重建后 / 每帧动画都走这里）。
 *
 * - rot-y：绕竖轴 open × 90°（sign 区分 A/B 面或左右扇）；
 * - slide-x-door：整扇沿墙平移 dir × open × range；
 * - fold：全开时第一扇转 84.6°、第二扇相对反折 168.8°（两扇收拢成窄 V，留约 11° 防共面闪烁）。
 */
export function applyDoorOpen(object: THREE.Object3D, open: number): void {
  const value = THREE.MathUtils.clamp(Number.isFinite(open) ? open : 0, 0, 1);
  for (const p of getDoorPivots(object)) {
    if (p.axis === 'rot-y') {
      p.obj.rotation.y = value * Math.PI * 0.5 * p.sign;
    } else if (p.axis === 'slide-x-door') {
      p.obj.position.x = p.dir * value * p.range;
    } else {
      p.obj.rotation.y = value * Math.PI * 0.47 * p.sign;
      p.sub.rotation.y = -value * Math.PI * 0.94 * p.sign;
    }
  }
}

export function buildDoor(params: BuildDoorParams = {}): THREE.Object3D {
  const g = new THREE.Group();
  g.name = 'door';

  const width =
    typeof params.width === 'number' && Number.isFinite(params.width) && params.width > 0.1
      ? params.width
      : DOOR_WIDTH_DEFAULT;
  const height =
    typeof params.height === 'number' && Number.isFinite(params.height) && params.height > 0.1
      ? params.height
      : DOOR_HEIGHT_DEFAULT;
  const type: DoorType =
    params.type !== undefined && (DOOR_TYPES as readonly string[]).includes(params.type)
      ? params.type
      : 'hinged';
  // 法式门强制玻璃扇（双扇玻璃）；其余按传入样式，非法值回退 panel
  const style: DoorStyle =
    type === 'french'
      ? 'glass'
      : params.style !== undefined && (DOOR_STYLES as readonly string[]).includes(params.style)
        ? params.style
        : 'panel';
  const flip = params.flip === true;
  const open = THREE.MathUtils.clamp(
    typeof params.open === 'number' && Number.isFinite(params.open) ? params.open : 0,
    0,
    1,
  );

  const mats = makeDoorMaterials(params);
  const barT = BAR_T;
  const depth = WALL_T + 0.04; // 门框比墙厚，两侧各凸 2cm

  const frameMeshes: THREE.Mesh[] = [];
  const frameBar = (sx: number, sy: number, px: number, py: number): THREE.Mesh => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, depth), mats.frame);
    mesh.position.set(px, py, 0);
    mesh.castShadow = true;
    g.add(mesh);
    frameMeshes.push(mesh);
    return mesh;
  };

  // ---- 外框 ----
  // 四周统一「压边」over：框外沿各超出洞口 over，把框与墙的交界压住，任何角度都不露缝。
  // 压边只做「左右 + 上」三边，下沿严格与门底（= 楼板顶面）齐平，避免门框伸到楼板下面去。
  const over = 0.022;
  const sideW = barT + over;
  const sideX = width / 2 - barT / 2 + over / 2;
  const sideH = height + over;
  const sideY = over / 2;
  const topW = width + over * 2;
  const topY = height / 2 - barT / 2 + over / 2;
  const botY = -height / 2 + (barT + over) / 2;
  frameBar(sideW, sideH, -sideX, sideY);
  frameBar(sideW, sideH, sideX, sideY);
  frameBar(topW, barT + over, 0, topY);
  frameBar(topW, barT + over, 0, botY);

  const pivots: DoorPivot[] = [];
  /** 每扇门板一个不可见代理盒（碰撞 + 准星交互） */
  const panels: THREE.Mesh[] = [];
  const innerW = width - barT * 2;
  const innerH = height - barT * 2;

  // 整洞口的不可见碰撞代理：双扇 / 折叠门的两扇门板在 x=0 严格对接，
  // 单靠门板代理盒会中缝漏射线；关门时由它兜住整个洞口，开门时随 doorPanel 一起放行。
  const holeProxyMat = new THREE.MeshBasicMaterial();
  holeProxyMat.visible = false;
  const holeProxy = new THREE.Mesh(new THREE.BoxGeometry(innerW, innerH, 0.06), holeProxyMat);
  holeProxy.userData.doorPanel = true;
  g.add(holeProxy);
  panels.push(holeProxy);

  // 开向：swing 决定门扇往墙哪一面转，zSign 决定把手 / 谷仓轨挂在哪一面，两者必须同步翻
  const swing = flip ? -1 : 1;
  const zSign = flip ? -1 : 1;

  // 往 parent 上挂一扇门板：内容占 x∈[0, leafW]，代理盒同步
  const attachLeaf = (parent: THREE.Object3D, leafW: number, side: LeafSide): THREE.Group => {
    const leaf = buildDoorLeaf(leafW, innerH, mats, style, side, zSign);
    const proxyMat = new THREE.MeshBasicMaterial();
    proxyMat.visible = false; // 不渲染，只参与碰撞 / 射线（玻璃门也能挡住人）
    const proxy = new THREE.Mesh(new THREE.BoxGeometry(leafW, innerH, 0.06), proxyMat);
    proxy.position.set(leafW / 2, 0, 0);
    proxy.userData.doorPanel = true;
    leaf.add(proxy);
    panels.push(proxy);
    parent.add(leaf);
    return leaf;
  };

  // 单扇门扇比框内空略宽一点，边缘吃进框侧 4mm：门扇与框共边时不会露 1px 亮缝
  const tuck = 0.004;

  if (type === 'hinged') {
    // 单开：左侧铰链，绕竖轴旋转（flip 时改为向另一面转）
    const pivot = new THREE.Group();
    pivot.position.set(-width / 2 + barT, 0, 0);
    attachLeaf(pivot, innerW + tuck, 'right');
    g.add(pivot);
    pivots.push({ obj: pivot, axis: 'rot-y', sign: swing });
  } else if (type === 'double' || type === 'french') {
    // 双开：左右各一扇，各绕外铰链向同侧打开；两扇严格对接（leafW = innerW / 2），中缝不外露
    const leafW = innerW / 2;
    const pL = new THREE.Group();
    pL.position.set(-width / 2 + barT, 0, 0);
    attachLeaf(pL, leafW, 'right');
    g.add(pL);
    pivots.push({ obj: pL, axis: 'rot-y', sign: swing });

    const pR = new THREE.Group();
    pR.position.set(width / 2 - barT, 0, 0);
    const leafR = attachLeaf(pR, leafW, 'left');
    leafR.position.x = -leafW; // 内容左移，铰链落在右侧立边
    g.add(pR);
    pivots.push({ obj: pR, axis: 'rot-y', sign: -swing });
  } else if (type === 'sliding' || type === 'pocket' || type === 'barn') {
    // 整扇沿墙方向平移；barn 是外挂门，门板比洞口宽一圈盖住门套
    const slide = new THREE.Group();
    const leafW = type === 'barn' ? width + 0.08 : innerW + tuck;
    const leaf = attachLeaf(slide, leafW, type === 'barn' ? 'left' : 'right');
    leaf.position.x = -leafW / 2; // 居中到洞口

    // 行程：门板右端恰好退到洞口左边缘，洞口完全让开
    //   barn 门板比洞口宽 (leafW - width)，所以要多滑这么多的一半；
    //   pocket 再往前一个框宽，整块没入墙体；sliding 留一点搭接，看得出门还在
    let range: number;
    if (type === 'barn') range = (width + leafW) / 2 + 0.02;
    else if (type === 'pocket') range = width + 0.02;
    else range = innerW * 0.88;

    if (type === 'barn') {
      slide.position.z = zSign * (depth / 2 + 0.045); // 外挂到墙外（flip 时挂到另一面）
      addBarnRail(g, leafW, range, height, depth, mats, zSign);
      // 吊轮架随门走
      for (const sx of [-leafW / 2 + 0.1, leafW / 2 - 0.1]) {
        const strap = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.12, 0.02), mats.handle);
        strap.position.set(sx, innerH / 2 + 0.06, 0);
        slide.add(strap);
      }
    }
    g.add(slide);
    pivots.push({ obj: slide, axis: 'slide-x-door', dir: -1, range });
  } else if (type === 'folding') {
    // 折叠门：两扇对接，第一扇绕左侧铰链转，第二扇挂在第一扇末端并相对反折
    const leafW = innerW / 2;
    const p1 = new THREE.Group();
    p1.position.set(-width / 2 + barT, 0, 0);
    attachLeaf(p1, leafW, 'none');
    g.add(p1);

    const p2 = new THREE.Group();
    p2.position.set(leafW, 0, 0); // 挂在第一扇末端
    attachLeaf(p2, leafW, 'none');
    p1.add(p2);

    pivots.push({ obj: p1, axis: 'fold', sub: p2, sign: swing });
  }

  g.userData = {
    doorId: params.id,
    frameMeshes,
    mats,
    pivots,
    panels,
    type,
    style,
  };

  applyDoorOpen(g, open);
  return g;
}
