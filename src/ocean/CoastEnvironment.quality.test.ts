/** 环境层 HDR 渲染目标：MSAA + 物理分辨率，保证建筑边缘锐利且深度可被云 / 雨雪复用 */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { CoastEnvironment, HDR_MSAA_SAMPLES } from './CoastEnvironment';
import { Post } from './Post';

function fakeRenderer(dpr: number): THREE.WebGLRenderer {
  return {
    getPixelRatio: () => dpr,
    getClearColor: (c: THREE.Color) => c.setHex(0x000000),
    getClearAlpha: () => 1,
    setClearColor: () => {},
    setRenderTarget: () => {},
    setScissorTest: () => {},
    render: () => {},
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

  it('水下时先合成体积云再做水体吸收，保证云位于水下画面之后', () => {
    const renderer = fakeRenderer(1);
    const post = new Post(renderer, 64, 64, new THREE.Vector3(0, 1, 0), new THREE.Color(0x0a2a3a));
    const calls: string[] = [];
    const origDraw = post._draw.bind(post);
    post._draw = (mat: THREE.ShaderMaterial, target: THREE.WebGLRenderTarget | null) => {
      calls.push(mat === post.cloudCompositeMat ? 'cloud' : mat === post.underwaterMat ? 'underwater' : 'other');
      origDraw(mat, target);
    };
    const hdrRT = new THREE.WebGLRenderTarget(64, 64);
    post.render(hdrRT, {
      invProjView: new THREE.Matrix4(),
      cameraPos: new THREE.Vector3(),
      camera: new THREE.PerspectiveCamera(),
      overlayParticles: [],
      sunDir: new THREE.Vector3(0, 1, 0),
      time: 0,
      underwater: true,
      surfaceY: -0.2,
      cloudTexture: new THREE.Texture(),
    });
    expect(calls.indexOf('cloud')).toBeGreaterThanOrEqual(0);
    expect(calls.indexOf('underwater')).toBeGreaterThan(calls.indexOf('cloud'));
    hdrRT.dispose();
  });

  it('水下天空像素按视线穿过水面的厚度吸收，不把整片天空压成纯蓝', () => {
    const post = new Post(
      fakeRenderer(1),
      64,
      64,
      new THREE.Vector3(0, 1, 0),
      new THREE.Color(0x0a2a3a),
    );
    const frag = post.underwaterMat.fragmentShader as string;
    expect(frag).toContain('bool skyPixel = d >= 0.9999');
    expect(frag).toContain('(uSurfaceY - uCameraPos.y) / rd.y');
    expect(frag).toContain('skyPixel');
    // 有深度的树 / 地形仍按真实视距吸收
    expect(frag).toContain('min(viewDist, uMaxDist * 3.0)');
  });

  it('湖面水下时也刷新无水面折射副本，避免仰视读到入水前的旧帧', () => {
    const targets: unknown[] = [];
    const renderer = {
      ...fakeRenderer(1),
      setViewport: () => {},
      getRenderTarget: () => null,
      setRenderTarget: (rt: unknown) => targets.push(rt),
    } as unknown as THREE.WebGLRenderer;
    const scene = new THREE.Scene();
    const waterRoot = new THREE.Group();
    waterRoot.name = 'pascal-water';
    waterRoot.add(new THREE.Object3D());
    scene.add(waterRoot);
    const camera = new THREE.PerspectiveCamera(55, 1, 0.1, 8000);
    const coast = new CoastEnvironment(scene, renderer, camera, {
      width: 800,
      height: 600,
      seaEnabled: false,
    });
    const c = coast as unknown as {
      refractionRT: THREE.WebGLRenderTarget;
      hdrRT: THREE.WebGLRenderTarget;
    };
    targets.length = 0;
    coast.render(renderer, scene, camera, undefined, { surfaceY: -0.3 });
    expect(targets.some((t) => t === c.refractionRT)).toBe(true);
    expect(targets.some((t) => t === c.hdrRT)).toBe(true);
    coast.dispose();
  });
});
