/**
 * 编辑辅助覆盖层单元测试（Node 环境，真实 THREE.Scene，不依赖 WebGL）：
 * - 点阵半径 / 边缘渐隐公式；
 * - 网格十字点阵：范围、贴地高度、逐点透明度、数量与 drawRange、null 落点隐藏；
 * - 预览折线 / 落点球 / 圆弧弦：贴地偏移与显隐；
 * - resetAll / dispose 清理。
 */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  CHORD_LINE_Y_OFFSET,
  DOT_MAX,
  DOT_RADIUS_NARROW,
  DOT_RADIUS_NARROW_WIDTH,
  DOT_RADIUS_WIDE,
  DOT_Y_OFFSET,
  PreviewOverlay,
  PREVIEW_DOT_Y_OFFSET,
  PREVIEW_LINE_Y_OFFSET,
  dotEdgeAlpha,
  dotRadiusForWidth,
} from './previewOverlay';

describe('PreviewOverlay 网格点阵', () => {
  it('点阵半径：窄屏（< 900）8m，否则 12m；边缘透明度按 smoothstep 渐隐', () => {
    expect(dotRadiusForWidth(DOT_RADIUS_NARROW_WIDTH - 1)).toBe(DOT_RADIUS_NARROW);
    expect(dotRadiusForWidth(DOT_RADIUS_NARROW_WIDTH)).toBe(DOT_RADIUS_WIDE);
    expect(dotRadiusForWidth(1920)).toBe(12);

    // 中心 t=0 → x01=1 → 1；边缘 t=1 → 0；t=0.5 → x01=0.5 → 0.5^2*(3-1)=0.5
    expect(dotEdgeAlpha(0, 12)).toBeCloseTo(1, 6);
    expect(dotEdgeAlpha(12, 12)).toBeCloseTo(0, 6);
    expect(dotEdgeAlpha(6, 12)).toBeCloseTo(0.5, 6);
    expect(dotEdgeAlpha(1, 0)).toBe(0);
  });

  it('以落点为中心生成半径内的 1m 网格十字点，贴地 +0.02 并写入逐点 alpha', () => {
    const scene = new THREE.Scene();
    const overlay = new PreviewOverlay(scene, null);
    expect(overlay.gridDots.visible).toBe(false);
    expect(scene.children).toContain(overlay.gridDots);

    // 半径 1.5、落点 (0.02, 0.02)：3×3 共 9 个 1m 格点（对角点距离 ≈1.386 ≤ 1.5）
    overlay.updateGridDots(0.02, 0.02, 1.5, () => 2);
    const geo = overlay.gridDots.geometry;
    expect(overlay.gridDots.visible).toBe(true);
    expect(geo.drawRange.count).toBe(9);
    const pos = geo.getAttribute('position') as THREE.BufferAttribute;
    const alpha = geo.getAttribute('aAlpha') as THREE.BufferAttribute;
    const pts: Array<{ x: number; y: number; z: number }> = [];
    for (let i = 0; i < geo.drawRange.count; i += 1) {
      pts.push({ x: pos.getX(i), y: pos.getY(i), z: pos.getZ(i) });
      expect(alpha.getX(i)).toBeGreaterThanOrEqual(0);
      expect(alpha.getX(i)).toBeLessThanOrEqual(1);
    }
    // 所有点贴地：groundY=2 → y = 2.02
    for (const p of pts) expect(p.y).toBeCloseTo(2 + DOT_Y_OFFSET, 6);
    // 中心点 (0,0) 距落点 (0.02,0.02) ≈ 0.028m，alpha 接近 1（按同一渐隐公式）
    const centerIdx = pts.findIndex((p) => Math.abs(p.x) < 1e-6 && Math.abs(p.z) < 1e-6);
    expect(centerIdx).toBeGreaterThanOrEqual(0);
    expect(alpha.getX(centerIdx)).toBeCloseTo(dotEdgeAlpha(Math.hypot(0.02, 0.02), 1.5), 6);
    expect(alpha.getX(centerIdx)).toBeGreaterThan(0.99);
    // 边界附近（距离 > 1）的点 alpha 小于 1
    for (let i = 0; i < pts.length; i += 1) {
      if (i === centerIdx) continue;
      expect(alpha.getX(i)).toBeLessThan(1);
    }

    // 容量上限：极大半径也不会超过 DOT_MAX 个顶点
    overlay.updateGridDots(0, 0, 200, () => 0);
    expect(geo.drawRange.count).toBeLessThanOrEqual(DOT_MAX);
    expect(geo.drawRange.count).toBeGreaterThan(100);

    // 落点为空 / 手动隐藏
    overlay.updateGridDotsFromPointer(null, () => 0, 12);
    expect(overlay.gridDots.visible).toBe(false);
    overlay.updateGridDots(0, 0, 1, () => 0);
    expect(overlay.gridDots.visible).toBe(true);
    overlay.hideGridDots();
    expect(overlay.gridDots.visible).toBe(false);

    overlay.dispose();
  });
});

describe('PreviewOverlay 预览线与标签', () => {
  it('预览折线 / 落点球 / 圆弧弦贴地偏移正确，传空即隐藏', () => {
    const scene = new THREE.Scene();
    const overlay = new PreviewOverlay(scene, null);
    const ground = (x: number, z: number): number => x + z;

    overlay.setPreviewPoints(
      [
        { x: 0, z: 0 },
        { x: 2, z: 1 },
      ],
      ground,
    );
    expect(overlay.previewLine.visible).toBe(true);
    const linePos = overlay.previewLine.geometry.getAttribute('position') as THREE.BufferAttribute;
    expect(linePos.count).toBe(2);
    expect(linePos.getY(0)).toBeCloseTo(0 + PREVIEW_LINE_Y_OFFSET, 6);
    expect(linePos.getX(1)).toBeCloseTo(2, 6);
    expect(linePos.getY(1)).toBeCloseTo(3 + PREVIEW_LINE_Y_OFFSET, 6);
    expect(linePos.getZ(1)).toBeCloseTo(1, 6);

    overlay.setPreviewDot({ x: 1, z: 2 }, ground);
    expect(overlay.previewDot.visible).toBe(true);
    expect(overlay.previewDot.position.x).toBeCloseTo(1, 6);
    expect(overlay.previewDot.position.y).toBeCloseTo(3 + PREVIEW_DOT_Y_OFFSET, 6);
    expect(overlay.previewDot.position.z).toBeCloseTo(2, 6);

    overlay.setChordPoints({ x: 0, z: 0 }, { x: 4, z: 0 }, ground);
    expect(overlay.chordLine.visible).toBe(true);
    const chordPos = overlay.chordLine.geometry.getAttribute('position') as THREE.BufferAttribute;
    expect(chordPos.count).toBe(2);
    expect(chordPos.getY(0)).toBeCloseTo(0 + CHORD_LINE_Y_OFFSET, 6);
    expect(chordPos.getX(1)).toBeCloseTo(4, 6);

    // 无 DOM 宿主时标签文本仍记录在覆盖层里（供测试 / 调试读取）
    overlay.showMeasure('4.00 m', 100, 50);
    expect(overlay.getMeasureText()).toBe('4.00 m');
    overlay.hideMeasure();
    expect(overlay.getMeasureText()).toBeNull();

    // 传空隐藏
    overlay.setPreviewPoints([], ground);
    overlay.setPreviewDot(null);
    overlay.setChordPoints(null, { x: 1, z: 1 }, ground);
    expect(overlay.previewLine.visible).toBe(false);
    expect(overlay.previewDot.visible).toBe(false);
    expect(overlay.chordLine.visible).toBe(false);

    // resetAll 同步收起点阵与全部预览
    overlay.updateGridDots(0, 0, 3, ground);
    overlay.setPreviewPoints([{ x: 0, z: 0 }], ground);
    overlay.setPreviewDot({ x: 0, z: 0 }, ground);
    overlay.showMeasure('x', 0, 0);
    overlay.resetAll();
    expect(overlay.gridDots.visible).toBe(false);
    expect(overlay.previewLine.visible).toBe(false);
    expect(overlay.previewDot.visible).toBe(false);
    expect(overlay.chordLine.visible).toBe(false);
    expect(overlay.getMeasureText()).toBeNull();

    overlay.dispose();
  });

  it('dispose 从场景移除覆盖层对象且可重复调用', () => {
    const scene = new THREE.Scene();
    const overlay = new PreviewOverlay(scene, null);
    const names = ['grid-dots', 'preview-line', 'preview-dot', 'chord-line'];
    for (const name of names) {
      expect(scene.children.some((o) => o.name === name)).toBe(true);
    }
    overlay.dispose();
    for (const name of names) {
      expect(scene.children.some((o) => o.name === name)).toBe(false);
    }
    expect(() => overlay.dispose()).not.toThrow();
    // dispose 后的 update 调用是安全的 no-op
    overlay.updateGridDots(0, 0, 2, () => 0);
    expect(overlay.gridDots.visible).toBe(false);
  });
});
