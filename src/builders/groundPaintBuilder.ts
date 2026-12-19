/**
 * 地面绘制（铺路 / 挖河 / 擦除）—— 原版「地面绘制」遮罩逻辑的纯数据迁移。
 *
 * 原版用一张 512² 离屏 canvas 当数据贴图：R 通道 = 道路，B 通道 = 河流；
 * 画的时候用 'lighter' 叠加，两个通道互不覆盖；擦除用 source-over 画黑。
 * 本文件不碰 DOM / canvas：
 * - 遮罩用 Uint8ClampedArray（RGBA，512×512×4）表示，默认全黑不透明；
 * - 单个笔刷点用纯像素循环模拟径向渐变（半径按「米」换算：r = R / 200 * 512）；
 * - 画布像素与世界坐标的对应（地形 geo 先 rotateX(-π/2)，贴图默认 flipY）：
 *     画布 x = (x / 200 + 0.5) * 512，画布 y = (z / 200 + 0.5) * 512
 *   着色器里推回 uv：u = 0.5 + x/200，v = 0.5 - z/200。
 * - 笔刷光圈（光标环）仍由 groundBrushRing() 返回 Object3D，供上层挂到场景。
 */
import * as THREE from 'three';
import { TERRAIN_SIZE } from './terrainBuilder';

export const MASK_SIZE = 512;
/** 笔刷半径（米），面板滑杆可调 */
export const GROUND_BRUSH_R = 3.2;

export type GroundPaintMode = 'road' | 'river' | 'erase';

/** 笔刷光圈配色：擦除红 / 挖河蓝 / 铺路黄 */
export const GROUND_BRUSH_COLORS = {
  path: 0xffd27f,
  river: 0x6fd3ff,
  erase: 0xff6b6b,
} as const;

export interface GroundPaintState {
  /** 上一笔的遮罩像素坐标（用来在两次事件之间补点，避免画成虚线） */
  lastDab: [number, number] | null;
  /** 遮罩内容修订号（上层在内容变化时自增，用于 PNG 缓存失效） */
  rev: number;
}

export interface GroundPaintOptions {
  brushR?: number;
}

export interface GroundPaintResult {
  /** 本次调用实际落下的笔刷点数（含补点） */
  dabs: number;
  radiusPx: number;
}

export interface MaskPngCacheState {
  rev: number;
  pngRev: number;
  cached: string | null;
}

/** 新建遮罩数据：全黑不透明（RGBA 512×512） */
export function createMaskData(size: number = MASK_SIZE): Uint8ClampedArray {
  const data = new Uint8ClampedArray(size * size * 4);
  resetMaskData(data, size);
  return data;
}

/** 清空遮罩为全黑不透明 */
export function resetMaskData(data: Uint8ClampedArray, size: number = MASK_SIZE): void {
  const n = size * size * 4;
  for (let i = 0; i < n; i += 4) {
    data[i] = 0;
    data[i + 1] = 0;
    data[i + 2] = 0;
    data[i + 3] = 255;
  }
}

export function createGroundPaintState(): GroundPaintState {
  return { lastDab: null, rev: 0 };
}

/** 世界坐标 (x, z) → 遮罩像素坐标 */
export function worldToMaskPixel(x: number, z: number, size: number = MASK_SIZE): [number, number] {
  return [(x / TERRAIN_SIZE + 0.5) * size, (z / TERRAIN_SIZE + 0.5) * size];
}

/** 遮罩像素坐标 → 世界坐标 (x, z) */
export function maskPixelToWorld(
  mx: number,
  my: number,
  size: number = MASK_SIZE,
): { x: number; z: number } {
  return {
    x: (mx / size - 0.5) * TERRAIN_SIZE,
    z: (my / size - 0.5) * TERRAIN_SIZE,
  };
}

/** 世界坐标 → 着色器采样 uv（u = 0.5 + x/200，v = 0.5 - z/200） */
export function maskUvFromWorld(x: number, z: number): [number, number] {
  return [0.5 + x / TERRAIN_SIZE, 0.5 - z / TERRAIN_SIZE];
}

/** 笔刷半径（米）→ 遮罩像素半径（至少 1.2px） */
export function brushRadiusPx(brushR: number = GROUND_BRUSH_R, size: number = MASK_SIZE): number {
  return Math.max(1.2, (brushR / TERRAIN_SIZE) * size);
}

/** 径向渐变的 alpha 曲线（t = d / r，0..1） */
function gradientAlpha(mode: GroundPaintMode, t: number): number {
  if (mode === 'erase') {
    // rgba(0,0,0,1) → rgba(0,0,0,0.85) @0.65 → rgba(0,0,0,0) @1
    if (t <= 0.65) return 1 - (0.15 * t) / 0.65;
    return 0.85 * (1 - (t - 0.65) / 0.35);
  }
  // rgba(255/0/0,1) → 0.6 @0.7 → 0 @1
  if (t <= 0.7) return 1 - (0.4 * t) / 0.7;
  return 0.6 * (1 - (t - 0.7) / 0.3);
}

/* 单个笔刷点（遮罩像素坐标）：
   - road：'lighter' 叠加 → R 通道 += 255 * alpha；
   - river：'lighter' 叠加 → B 通道 += 255 * alpha；
   - erase：source-over 黑色 → 所有通道 *= (1 - alpha)。
   像素采样点在像素中心 (+0.5)，与原版 canvas 一致。 */
export function maskDab(
  data: Uint8ClampedArray,
  mx: number,
  my: number,
  radiusPx: number,
  mode: GroundPaintMode,
  size: number = MASK_SIZE,
): void {
  const r = Math.max(1.2, radiusPx);
  const x0 = Math.max(0, Math.floor(mx - r));
  const x1 = Math.min(size - 1, Math.ceil(mx + r));
  const y0 = Math.max(0, Math.floor(my - r));
  const y1 = Math.min(size - 1, Math.ceil(my + r));
  for (let py = y0; py <= y1; py += 1) {
    const dy = py + 0.5 - my;
    for (let px = x0; px <= x1; px += 1) {
      const dx = px + 0.5 - mx;
      const d = Math.hypot(dx, dy);
      if (d > r) continue;
      const a = gradientAlpha(mode, Math.min(1, d / r));
      if (a <= 0) continue;
      const i = (py * size + px) * 4;
      if (mode === 'erase') {
        const k = 1 - a;
        data[i] = Math.round(data[i] * k);
        data[i + 1] = Math.round(data[i + 1] * k);
        data[i + 2] = Math.round(data[i + 2] * k);
      } else if (mode === 'river') {
        data[i + 2] = Math.min(255, Math.round(data[i + 2] + 255 * a));
      } else {
        data[i] = Math.min(255, Math.round(data[i] + 255 * a));
      }
    }
  }
}

/* 涂到世界坐标 (x, z)。两次 pointermove 可能跨了好几米，沿途插值才不会画成一串虚线：
   间距 step = max(1, r * 0.5)，用 ceil 分段（按 floor 分的话每段可能比 step 长一截）。 */
export function paintGroundAt(
  data: Uint8ClampedArray,
  state: GroundPaintState,
  x: number,
  z: number,
  mode: GroundPaintMode,
  opts?: GroundPaintOptions,
): GroundPaintResult {
  const r = brushRadiusPx(opts?.brushR ?? GROUND_BRUSH_R);
  const [mx, my] = worldToMaskPixel(x, z);
  let dabs = 0;
  if (state.lastDab) {
    const dx = mx - state.lastDab[0];
    const dy = my - state.lastDab[1];
    const d = Math.hypot(dx, dy);
    const step = Math.max(1, r * 0.5);
    if (d > step) {
      const n = Math.ceil(d / step);
      for (let i = 1; i < n; i += 1) {
        maskDab(data, state.lastDab[0] + (dx * i) / n, state.lastDab[1] + (dy * i) / n, r, mode);
        dabs += 1;
      }
    }
  }
  maskDab(data, mx, my, r, mode);
  dabs += 1;
  state.lastDab = [mx, my];
  state.rev += 1;
  return { dabs, radiusPx: r };
}

/** 抬笔 / 换笔：清掉上一笔落点，下一笔重新起头 */
export function resetGroundPaintStroke(state: GroundPaintState): void {
  state.lastDab = null;
}

/** 笔刷光圈颜色：擦除优先，其次挖河蓝 / 铺路黄 */
export function groundBrushColor(mode: 'path' | 'river', erase: boolean): number {
  if (erase) return GROUND_BRUSH_COLORS.erase;
  return mode === 'river' ? GROUND_BRUSH_COLORS.river : GROUND_BRUSH_COLORS.path;
}

/** 笔刷光圈：贴在落点的圆环，关掉 depthTest 当光标用（地形起伏时不会切进山体） */
export function groundBrushRing(color: number = GROUND_BRUSH_COLORS.path): THREE.Mesh {
  const ring = new THREE.Mesh(
    new THREE.RingGeometry(0.93, 1.0, 64).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0.75,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
    }),
  );
  ring.name = 'groundBrushRing';
  ring.renderOrder = 999;
  ring.frustumCulled = false;
  ring.visible = false;
  ring.userData.isHelper = true; // 素模切换时别把它也换成纯色替身
  return ring;
}

/** 更新笔刷光圈：贴到落点上方 6cm，按笔刷半径缩放并显示 */
export function updateGroundBrushRing(
  ring: THREE.Mesh,
  point: { x: number; y: number; z: number },
  color: number,
  brushR: number = GROUND_BRUSH_R,
): void {
  const mat = ring.material;
  if (mat instanceof THREE.MeshBasicMaterial) mat.color.setHex(color);
  ring.position.set(point.x, point.y + 0.06, point.z);
  ring.scale.setScalar(brushR);
  ring.visible = true;
}

/* ---- 遮罩 PNG 缓存（原版 maskPNG：maskRev 变了才重新编码） ---- */
export function createMaskPngCache(): MaskPngCacheState {
  return { rev: 0, pngRev: -1, cached: null };
}

/** 取遮罩 PNG：内容没变（rev 相同）时直接复用缓存；encode 由上层提供（canvas.toDataURL） */
export function getMaskPng(cache: MaskPngCacheState, rev: number, encode: () => string): string {
  if (cache.pngRev !== rev || cache.cached === null) {
    cache.cached = encode();
    cache.pngRev = rev;
    cache.rev = rev;
  }
  return cache.cached;
}

/** 读档解码后的图片像素（RGBA）写回遮罩：先铺黑再 source-over 叠图（带透明度的图压黑） */
export function writeMaskFromImageData(
  data: Uint8ClampedArray,
  rgba: Uint8ClampedArray | Uint8Array | number[],
  size: number = MASK_SIZE,
): void {
  resetMaskData(data, size);
  const n = Math.min(data.length, rgba.length);
  for (let i = 0; i + 3 < n; i += 4) {
    const a = rgba[i + 3] / 255;
    data[i] = Math.round(rgba[i] * a);
    data[i + 1] = Math.round(rgba[i + 1] * a);
    data[i + 2] = Math.round(rgba[i + 2] * a);
    data[i + 3] = 255;
  }
}
