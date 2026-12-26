/** 环境层 HDR 渲染目标：MSAA + 物理分辨率，保证建筑边缘锐利且深度可被云 / 雨雪复用 */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { CoastEnvironment, HDR_MSAA_SAMPLES } from './CoastEnvironment';

function fakeRenderer(dpr: number): THREE.WebGLRenderer {
  return {
    getPixelRatio: () => dpr,
    getClearColor: (c: THREE.Color) => c.setHex(0x000000),
    getClearAlpha: () => 1,
    setClearColor: () => {},
    setRenderTarget: () => {},
    setScissorTest: () => {},
  } as unknown as THREE.WebGLRenderer;
}

interface CoastInternals {
  hdrRT: THREE.WebGLRenderTarget;
  refractionRT: THREE.WebGLRenderTarget;
  post: { sceneRT: THREE.WebGLRenderTarget };
}

describe('CoastEnvironment HDR 画质', () => {
  it('HDR 主缓冲开 4x MSAA 且解析深度；折射背景保持 0 samples 省性能', () => {
    const coast = new CoastEnvironment(
      new THREE.Scene(),
      fakeRenderer(2),
      new THREE.PerspectiveCamera(55, 1, 0.1, 8000),
      { width: 800, height: 600, seaEnabled: false },
    );
    const c = coast as unknown as CoastInternals;
    expect(HDR_MSAA_SAMPLES).toBe(4);
    expect(c.hdrRT.samples).toBe(4);
    expect(c.hdrRT.resolveDepthBuffer).toBe(true);
    expect(c.hdrRT.depthTexture).not.toBeNull();
    expect(c.refractionRT.samples).toBe(0);
    coast.dispose();
  });

  it('渲染目标按渲染器物理像素建立，高 DPI 屏上不降采样', () => {
    const coast = new CoastEnvironment(
      new THREE.Scene(),
      fakeRenderer(2),
      new THREE.PerspectiveCamera(55, 1, 0.1, 8000),
      { width: 800, height: 600, seaEnabled: false },
    );
    const c = coast as unknown as CoastInternals;
    expect([c.hdrRT.width, c.hdrRT.height]).toEqual([1600, 1200]);
    expect([c.post.sceneRT.width, c.post.sceneRT.height]).toEqual([1600, 1200]);

    coast.setSize(1000, 500);
    expect([c.hdrRT.width, c.hdrRT.height]).toEqual([2000, 1000]);
    expect([c.post.sceneRT.width, c.post.sceneRT.height]).toEqual([2000, 1000]);
    coast.dispose();
  });
});
