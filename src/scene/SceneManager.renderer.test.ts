import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { configureRenderer, MAX_PIXEL_RATIO } from './SceneManager';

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
