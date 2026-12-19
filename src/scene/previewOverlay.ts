/**
 * 编辑辅助覆盖层（PreviewOverlay）：光标附近的网格十字点阵 + 绘制预览线与长度标签。
 *
 * 与原版一致的视觉约定：
 * - 网格点阵：以光标地面落点为中心、固定半径（默认 12m，窄屏 < 900px 时 8m）内，
 *   每 1m 一个白色十字点，逐顶点透明度按距离 smoothstep 渐隐；点高 = 地面高 + 0.02；
 * - 预览折线：橙色实线（#f59e0b，透明度 0.95），点高 = 地面高 + 0.06；
 * - 预览落点：橙色小球（半径 0.12），高 = 地面高 + 0.08；
 * - 圆弧弦：橙色虚线（dash 0.2 / gap 0.12，透明度 0.4），高 = 地面高 + 0.05；
 * - 长度标签：跟随世界点投影到画布的 DOM 标签（stage 内绝对定位）。
 *
 * 生命周期由 SceneManager 持有（mount 创建、dispose 释放）；
 * 工具通过 ToolContext.overlay 调用，不直接访问 DOM / Three 对象。
 */
import * as THREE from 'three';
import type { Point2D } from '../types';

/** 网格点阵覆盖半径（米）：宽屏 / 窄屏（原版 window.innerWidth < 900 ? 8 : 12） */
export const DOT_RADIUS_WIDE = 12;
export const DOT_RADIUS_NARROW = 8;
export const DOT_RADIUS_NARROW_WIDTH = 900;
/** 点间距（米），与 1m 次网格对齐 */
export const DOT_SPACING = 1;
/** 顶点数组容量上限 */
export const DOT_MAX = 3000;

export const PREVIEW_COLOR = 0xf59e0b;
/** 点 / 线 / 弦相对地面的抬高（避免与地面 z-fighting） */
export const DOT_Y_OFFSET = 0.02;
export const PREVIEW_LINE_Y_OFFSET = 0.06;
export const PREVIEW_DOT_Y_OFFSET = 0.08;
export const CHORD_LINE_Y_OFFSET = 0.05;

/** 屏幕宽度 → 点阵半径（与原版一致） */
export function dotRadiusForWidth(viewportWidth: number): number {
  return viewportWidth < DOT_RADIUS_NARROW_WIDTH ? DOT_RADIUS_NARROW : DOT_RADIUS_WIDE;
}

/** 读取当前窗口宽度决定点阵半径（无 window 的测试环境回退宽屏 12m） */
export function dotRadiusForWindow(): number {
  const width = typeof window !== 'undefined' ? window.innerWidth : 1280;
  return dotRadiusForWidth(width);
}

/** 边缘渐隐透明度：t = 距离 / 半径 ∈ [0,1]，x01 = 1 - t 做 smoothstep */
export function dotEdgeAlpha(distance: number, radius: number): number {
  if (radius <= 0) return 0;
  const t = distance / radius;
  const x01 = Math.max(0, Math.min(1, 1 - t));
  return x01 * x01 * (3 - 2 * x01);
}

export type GroundSampler = (x: number, z: number) => number;

/** 生成 64×64 白色十字纹理（无 DOM / WebGL 环境返回 null） */
function createCrossTexture(): THREE.Texture | null {
  if (typeof document === 'undefined' || typeof WebGLRenderingContext === 'undefined') return null;
  const size = 64;
  const cvs = document.createElement('canvas');
  cvs.width = size;
  cvs.height = size;
  const ctx = cvs.getContext('2d');
  if (!ctx) return null;
  const c = size / 2;
  const arm = size * 0.28;
  // 外层柔光
  ctx.strokeStyle = 'rgba(255,255,255,0.35)';
  ctx.lineWidth = 12;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(c - arm, c);
  ctx.lineTo(c + arm, c);
  ctx.moveTo(c, c - arm);
  ctx.lineTo(c, c + arm);
  ctx.stroke();
  // 核心白十字
  ctx.strokeStyle = 'rgba(255,255,255,1)';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(c - arm, c);
  ctx.lineTo(c + arm, c);
  ctx.moveTo(c, c - arm);
  ctx.lineTo(c, c + arm);
  ctx.stroke();
  const tex = new THREE.CanvasTexture(cvs);
  tex.needsUpdate = true;
  return tex;
}

interface DotShaderUniforms {
  [uniform: string]: { value: unknown };
  uMap: { value: THREE.Texture | null };
  uSize: { value: number };
  uPixelRatio: { value: number };
}

const DOT_VERT = `
  attribute float aAlpha;
  varying float vAlpha;
  uniform float uSize;
  uniform float uPixelRatio;
  void main() {
    vAlpha = aAlpha;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = uSize * uPixelRatio;
    gl_Position = projectionMatrix * mv;
  }`;

const DOT_FRAG = `
  uniform sampler2D uMap;
  varying float vAlpha;
  void main() {
    vec4 tex = texture2D(uMap, gl_PointCoord);
    float a = tex.a * vAlpha;
    if (a < 0.02) discard;
    gl_FragColor = vec4(tex.rgb, a);
  }`;

/** 释放几何 / 材质（仅供覆盖层内部清理） */
function disposeGeometry(geometry: THREE.BufferGeometry): void {
  geometry.dispose();
}

function disposeMaterial(material: THREE.Material | THREE.Material[]): void {
  if (Array.isArray(material)) {
    for (const m of material) m.dispose();
  } else {
    material.dispose();
  }
}

export class PreviewOverlay {
  readonly gridDots: THREE.Points;
  readonly previewLine: THREE.Line;
  readonly previewDot: THREE.Mesh;
  readonly chordLine: THREE.Line;
  /** 长度标签 DOM（宿主未提供 / 非浏览器环境为 null） */
  readonly measureLabel: HTMLDivElement | null;

  private readonly scene: THREE.Scene;
  private readonly dotGeo: THREE.BufferGeometry;
  private readonly dotMat: THREE.ShaderMaterial;
  private readonly dotPositions: Float32Array;
  private readonly dotAlphas: Float32Array;
  private readonly previewLineMat: THREE.LineBasicMaterial;
  private readonly previewDotGeo: THREE.SphereGeometry;
  private readonly previewDotMat: THREE.MeshBasicMaterial;
  private readonly chordMat: THREE.LineDashedMaterial;
  private readonly dotTexture: THREE.Texture | null;
  private measureText: string | null = null;
  private disposed = false;

  constructor(scene: THREE.Scene, host: HTMLElement | null = null) {
    this.scene = scene;

    // ---- 网格十字点阵（自定义着色器支持逐顶点透明度） ----
    this.dotPositions = new Float32Array(DOT_MAX * 3);
    this.dotAlphas = new Float32Array(DOT_MAX);
    this.dotGeo = new THREE.BufferGeometry();
    const posAttr = new THREE.BufferAttribute(this.dotPositions, 3);
    posAttr.setUsage(THREE.DynamicDrawUsage);
    const alphaAttr = new THREE.BufferAttribute(this.dotAlphas, 1);
    alphaAttr.setUsage(THREE.DynamicDrawUsage);
    this.dotGeo.setAttribute('position', posAttr);
    this.dotGeo.setAttribute('aAlpha', alphaAttr);
    this.dotGeo.setDrawRange(0, 0);

    this.dotTexture = createCrossTexture();
    const pixelRatio =
      typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2) : 1;
    const dotUniforms: DotShaderUniforms = {
      uMap: { value: this.dotTexture },
      uSize: { value: 10 },
      uPixelRatio: { value: pixelRatio },
    };
    this.dotMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: dotUniforms,
      vertexShader: DOT_VERT,
      fragmentShader: DOT_FRAG,
    });
    this.gridDots = new THREE.Points(this.dotGeo, this.dotMat);
    this.gridDots.name = 'grid-dots';
    this.gridDots.frustumCulled = false;
    this.gridDots.renderOrder = 1;
    this.gridDots.visible = false;
    scene.add(this.gridDots);

    // ---- 橙色预览折线 ----
    this.previewLineMat = new THREE.LineBasicMaterial({
      color: PREVIEW_COLOR,
      transparent: true,
      opacity: 0.95,
    });
    this.previewLine = new THREE.Line(new THREE.BufferGeometry(), this.previewLineMat);
    this.previewLine.name = 'preview-line';
    this.previewLine.frustumCulled = false;
    this.previewLine.visible = false;
    scene.add(this.previewLine);

    // ---- 橙色预览落点球 ----
    this.previewDotGeo = new THREE.SphereGeometry(0.12, 12, 12);
    this.previewDotMat = new THREE.MeshBasicMaterial({ color: PREVIEW_COLOR });
    this.previewDot = new THREE.Mesh(this.previewDotGeo, this.previewDotMat);
    this.previewDot.name = 'preview-dot';
    this.previewDot.visible = false;
    scene.add(this.previewDot);

    // ---- 圆弧弦虚线 ----
    this.chordMat = new THREE.LineDashedMaterial({
      color: PREVIEW_COLOR,
      transparent: true,
      opacity: 0.4,
      dashSize: 0.2,
      gapSize: 0.12,
    });
    this.chordLine = new THREE.Line(new THREE.BufferGeometry(), this.chordMat);
    this.chordLine.name = 'chord-line';
    this.chordLine.frustumCulled = false;
    this.chordLine.visible = false;
    scene.add(this.chordLine);

    // ---- 长度标签（stage 内绝对定位，与原版 #measure 样式一致） ----
    if (host !== null && typeof document !== 'undefined') {
      const el = document.createElement('div');
      el.setAttribute('data-measure-label', '');
      el.style.position = 'absolute';
      el.style.transform = 'translate(-50%, -140%)';
      el.style.padding = '2px 7px';
      el.style.background = '#111';
      el.style.border = '1px solid #3d3d3d';
      el.style.borderRadius = '4px';
      el.style.fontSize = '11px';
      el.style.color = '#f0f0f0';
      el.style.pointerEvents = 'none';
      el.style.zIndex = '26';
      el.style.whiteSpace = 'nowrap';
      el.style.fontVariantNumeric = 'tabular-nums';
      el.style.boxShadow = '0 2px 8px rgba(0,0,0,.5)';
      el.style.display = 'none';
      host.appendChild(el);
      this.measureLabel = el;
    } else {
      this.measureLabel = null;
    }
  }

  /** 当前长度标签文本（未显示为 null；供测试 / 调试读取） */
  getMeasureText(): string | null {
    return this.measureText;
  }

  /**
   * 在 (cx, cz) 周围 radius 米内生成网格十字点。
   * 顶点位置写入复用缓冲区，只上传实际使用的顶点区间。
   */
  updateGridDots(cx: number, cz: number, radius: number, groundY: GroundSampler): void {
    if (this.disposed) return;
    if (!(radius > 0) || !Number.isFinite(cx) || !Number.isFinite(cz)) {
      this.hideGridDots();
      return;
    }
    const r2 = radius * radius;
    const minX = Math.floor((cx - radius) / DOT_SPACING) * DOT_SPACING;
    const maxX = Math.ceil((cx + radius) / DOT_SPACING) * DOT_SPACING;
    const minZ = Math.floor((cz - radius) / DOT_SPACING) * DOT_SPACING;
    const maxZ = Math.ceil((cz + radius) / DOT_SPACING) * DOT_SPACING;
    let count = 0;
    outer: for (let x = minX; x <= maxX + 1e-6; x += DOT_SPACING) {
      for (let z = minZ; z <= maxZ + 1e-6; z += DOT_SPACING) {
        if (count >= DOT_MAX) break outer;
        const dx = x - cx;
        const dz = z - cz;
        const d2 = dx * dx + dz * dz;
        if (d2 > r2) continue;
        this.dotPositions[count * 3] = x;
        this.dotPositions[count * 3 + 1] = groundY(x, z) + DOT_Y_OFFSET;
        this.dotPositions[count * 3 + 2] = z;
        this.dotAlphas[count] = dotEdgeAlpha(Math.sqrt(d2), radius);
        count += 1;
      }
    }
    this.dotGeo.setDrawRange(0, count);
    const posAttr = this.dotGeo.getAttribute('position') as THREE.BufferAttribute;
    posAttr.clearUpdateRanges();
    if (count > 0) posAttr.addUpdateRange(0, count * 3);
    posAttr.needsUpdate = true;
    const alphaAttr = this.dotGeo.getAttribute('aAlpha') as THREE.BufferAttribute;
    alphaAttr.clearUpdateRanges();
    if (count > 0) alphaAttr.addUpdateRange(0, count);
    alphaAttr.needsUpdate = true;
    this.gridDots.visible = count > 0;
  }

  /** 光标地面落点 → 刷新点阵；落点为空时隐藏 */
  updateGridDotsFromPointer(
    hit: { x: number; z: number } | null,
    groundY: GroundSampler,
    radius: number,
  ): void {
    if (!hit) {
      this.hideGridDots();
      return;
    }
    this.updateGridDots(hit.x, hit.z, radius, groundY);
  }

  hideGridDots(): void {
    this.gridDots.visible = false;
  }

  /** 设置绘制预览折线：空数组隐藏；每个点贴合当前地面并抬高 0.06m */
  setPreviewPoints(points: readonly Point2D[], groundY: GroundSampler): void {
    if (this.disposed) return;
    if (points.length === 0) {
      this.previewLine.visible = false;
      return;
    }
    const arr = points.map(
      (p) => new THREE.Vector3(p.x, groundY(p.x, p.z) + PREVIEW_LINE_Y_OFFSET, p.z),
    );
    const next = new THREE.BufferGeometry().setFromPoints(arr);
    const old = this.previewLine.geometry;
    this.previewLine.geometry = next;
    this.previewLine.visible = true;
    if (old !== next) disposeGeometry(old);
  }

  /** 设置橙色落点球；null 隐藏 */
  setPreviewDot(pos: Point2D | null, groundY?: GroundSampler): void {
    if (this.disposed) return;
    if (!pos || !groundY) {
      this.previewDot.visible = false;
      return;
    }
    this.previewDot.position.set(pos.x, groundY(pos.x, pos.z) + PREVIEW_DOT_Y_OFFSET, pos.z);
    this.previewDot.visible = true;
  }

  /** 设置圆弧弦虚线；任一抛点或为空时隐藏 */
  setChordPoints(a: Point2D | null, b: Point2D | null, groundY?: GroundSampler): void {
    if (this.disposed) return;
    if (!a || !b || !groundY) {
      this.chordLine.visible = false;
      return;
    }
    const arr = [
      new THREE.Vector3(a.x, groundY(a.x, a.z) + CHORD_LINE_Y_OFFSET, a.z),
      new THREE.Vector3(b.x, groundY(b.x, b.z) + CHORD_LINE_Y_OFFSET, b.z),
    ];
    const next = new THREE.BufferGeometry().setFromPoints(arr);
    const old = this.chordLine.geometry;
    this.chordLine.geometry = next;
    this.chordLine.computeLineDistances();
    this.chordLine.visible = true;
    if (old !== next) disposeGeometry(old);
  }

  /** 显示长度标签（屏幕坐标 px，相对 stage / canvas 左上角） */
  showMeasure(text: string, x: number, y: number): void {
    this.measureText = text;
    const el = this.measureLabel;
    if (!el) return;
    el.textContent = text;
    el.style.left = `${x}px`;
    el.style.top = `${y}px`;
    el.style.display = 'block';
  }

  hideMeasure(): void {
    this.measureText = null;
    const el = this.measureLabel;
    if (el) el.style.display = 'none';
  }

  /** 清理预览折线 / 落点 / 弦 / 长度标签（保留网格点阵） */
  resetPreviews(): void {
    this.setPreviewPoints([], () => 0);
    this.setPreviewDot(null);
    this.setChordPoints(null, null);
    this.hideMeasure();
  }

  /** 清理全部编辑辅助（切工具 / 进预览 / 进漫游 / 切层时调用） */
  resetAll(): void {
    this.resetPreviews();
    this.hideGridDots();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.scene.remove(this.gridDots, this.previewLine, this.previewDot, this.chordLine);
    disposeGeometry(this.dotGeo);
    disposeMaterial(this.dotMat);
    disposeMaterial(this.previewLineMat);
    disposeGeometry(this.previewDotGeo);
    disposeMaterial(this.previewDotMat);
    disposeGeometry(this.chordLine.geometry);
    disposeMaterial(this.chordMat);
    this.dotTexture?.dispose();
    if (this.measureLabel?.parentNode) {
      this.measureLabel.parentNode.removeChild(this.measureLabel);
    }
    this.measureText = null;
  }
}
