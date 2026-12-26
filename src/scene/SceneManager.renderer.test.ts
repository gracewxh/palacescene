import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { configureRenderer, MAX_PIXEL_RATIO, SHADOW_QUALITY, snapShadowCenter } from './SceneManager';

/** 只保留 configureRenderer 触碰的字段，避免 node 环境构造真实 WebGL 上下文 */
interface FakeRenderer {
  setPixelRatio: ReturnType<typeof vi.fn>;
  outputColorSpace: THREE.ColorSpace;
  toneMapping: THREE.ToneMapping;
  toneMappingExposure: number;
  shadowMap: { enabled: boolean; type: THREE.ShadowMapType };
  localClippingEnabled: boolean;
}

function fakeRenderer(): FakeRenderer {
  return {
    setPixelRatio: vi.fn(),
    outputColorSpace: THREE.NoColorSpace,
    toneMapping: THREE.NoToneMapping,
    toneMappingExposure: 0,
    shadowMap: { enabled: false, type: THREE.BasicShadowMap },
    localClippingEnabled: false,
  };
}

describe('SceneManager.configureRenderer', () => {
  it('开启材质级裁剪面，保证多体建筑拼接裁剪（union / clippingPlanes）生效', () => {
    const r = fakeRenderer();
    configureRenderer(r as unknown as THREE.WebGLRenderer, 1);
    expect(r.localClippingEnabled).toBe(true);
  });

  it('保持原有渲染配置不变（像素比上限 / 色彩空间 / 色调映射 / 阴影）', () => {
    const r = fakeRenderer();
    configureRenderer(r as unknown as THREE.WebGLRenderer, 3);
    expect(r.setPixelRatio).toHaveBeenCalledWith(MAX_PIXEL_RATIO);
    expect(r.outputColorSpace).toBe(THREE.SRGBColorSpace);
    expect(r.toneMapping).toBe(THREE.ACESFilmicToneMapping);
    expect(r.toneMappingExposure).toBe(1.05);
    expect(r.shadowMap.enabled).toBe(true);
    expect(r.shadowMap.type).toBe(THREE.PCFShadowMap);
  });
});

describe('建筑阴影质量与视点跟随', () => {
  it('阴影贴图与相机范围提供高于 80 texel/m 的精度，且法线偏移不会造成墙脚脱离', () => {
    expect(SHADOW_QUALITY.mapSize).toBe(4096);
    expect(SHADOW_QUALITY.cameraHalf).toBe(25);
    expect(SHADOW_QUALITY.mapSize / (SHADOW_QUALITY.cameraHalf * 2)).toBeGreaterThan(80);
    expect(SHADOW_QUALITY.normalBias).toBeLessThanOrEqual(0.03);
    expect(SHADOW_QUALITY.bias).toBeGreaterThan(-0.0003);
  });

  it('阴影中心按 8m 网格对齐，避免平移时阴影边缘逐帧抖动', () => {
    expect(snapShadowCenter(new THREE.Vector3(3.9, 1, -2.1)).toArray()).toEqual([0, 0, 0]);
    expect(snapShadowCenter(new THREE.Vector3(4.1, 1, -11)).toArray()).toEqual([8, 0, -8]);
    expect(snapShadowCenter(new THREE.Vector3(37, 1, 20)).toArray()).toEqual([40, 0, 24]);
  });
});
