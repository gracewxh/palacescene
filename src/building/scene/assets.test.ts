// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BoxGeometry,
  DoubleSide,
  FrontSide,
  Group,
  Mesh,
  MeshStandardMaterial,
  SRGBColorSpace,
  Texture,
  TextureLoader,
} from 'three';

const hoisted = vi.hoisted(() => ({ loadAsync: vi.fn() }));

vi.mock('three/addons/loaders/GLTFLoader.js', () => ({
  GLTFLoader: class {
    loadAsync(url: string): Promise<unknown> {
      return hoisted.loadAsync(url) as Promise<unknown>;
    }
  },
}));

import {
  clearStageAssetCache,
  getStageAsset,
  getStageTexture,
  loadStageAsset,
  loadStageTexture,
  preloadStageAsset,
  preloadStageTexture,
  prepareStageAsset,
  stageAssetError,
  stageTexAnisotropy,
  stageTextureError,
} from './assets';

function fakeGltf(): { scene: Group } {
  return { scene: new Group() };
}

describe('古建资产加载器（scene/assets）', () => {
  beforeEach(() => {
    clearStageAssetCache();
    hoisted.loadAsync.mockReset();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('loadStageAsset 加载成功后写入缓存，重复调用不再请求', async () => {
    const gltf = fakeGltf();
    hoisted.loadAsync.mockResolvedValue(gltf);
    expect(getStageAsset('a.glb')).toBeNull();

    const scene = await loadStageAsset('a.glb');
    expect(scene).toBe(gltf.scene);
    expect(getStageAsset('a.glb')).toBe(gltf.scene);
    expect(hoisted.loadAsync).toHaveBeenCalledTimes(1);
    expect(hoisted.loadAsync).toHaveBeenCalledWith('a.glb');

    const again = await loadStageAsset('a.glb');
    expect(again).toBe(gltf.scene);
    expect(hoisted.loadAsync).toHaveBeenCalledTimes(1);
    expect(stageAssetError('a.glb')).toBeUndefined();
  });

  it('同一 URL 并发加载去重（只请求一次）', async () => {
    let resolve!: (value: unknown) => void;
    hoisted.loadAsync.mockReturnValue(
      new Promise((res) => {
        resolve = res;
      }),
    );
    const p1 = loadStageAsset('b.glb');
    const p2 = loadStageAsset('b.glb');
    expect(hoisted.loadAsync).toHaveBeenCalledTimes(1);
    const gltf = fakeGltf();
    resolve(gltf);
    const [s1, s2] = await Promise.all([p1, p2]);
    expect(s1).toBe(gltf.scene);
    expect(s2).toBe(gltf.scene);
    expect(getStageAsset('b.glb')).toBe(gltf.scene);
  });

  it('加载失败返回 null 并记录错误，不抛错；之后可重试', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    hoisted.loadAsync.mockRejectedValueOnce(new Error('404'));
    const scene = await loadStageAsset('bad.glb');
    expect(scene).toBeNull();
    expect(getStageAsset('bad.glb')).toBeNull();
    expect(stageAssetError('bad.glb')).toBeInstanceOf(Error);
    expect(warn).toHaveBeenCalledTimes(1);

    const gltf = fakeGltf();
    hoisted.loadAsync.mockResolvedValueOnce(gltf);
    const retry = await loadStageAsset('bad.glb');
    expect(retry).toBe(gltf.scene);
    expect(stageAssetError('bad.glb')).toBeUndefined();
  });

  it('node 环境 preloadStageAsset 不发起请求；clearStageAssetCache 清空缓存', async () => {
    expect(await preloadStageAsset('c.glb')).toBeNull();
    expect(hoisted.loadAsync).not.toHaveBeenCalled();

    const gltf = fakeGltf();
    hoisted.loadAsync.mockResolvedValue(gltf);
    await loadStageAsset('c.glb');
    expect(getStageAsset('c.glb')).toBe(gltf.scene);

    clearStageAssetCache();
    expect(getStageAsset('c.glb')).toBeNull();
    await loadStageAsset('c.glb');
    expect(hoisted.loadAsync).toHaveBeenCalledTimes(2);
  });

  it('prepareStageAsset：网格开阴影、材质统一 FrontSide；非网格节点忽略', () => {
    const matA = new MeshStandardMaterial({ side: DoubleSide });
    const matB = new MeshStandardMaterial({ side: DoubleSide });
    const meshA = new Mesh(new BoxGeometry(), matA);
    const meshB = new Mesh(new BoxGeometry(), [matA, matB]);
    const group = new Group();
    group.add(meshA, meshB);

    prepareStageAsset(group);

    expect(meshA.castShadow).toBe(true);
    expect(meshA.receiveShadow).toBe(true);
    expect(meshB.castShadow).toBe(true);
    expect(meshB.receiveShadow).toBe(true);
    expect(matA.side).toBe(FrontSide);
    expect(matB.side).toBe(FrontSide);
  });
});

describe('古建贴图加载器（scene/assets 贴图缓存）', () => {
  beforeEach(() => {
    clearStageAssetCache();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function mockTextureLoad() {
    return vi.spyOn(TextureLoader.prototype, 'load').mockImplementation(((
      _url: string,
      onLoad?: (tex: Texture) => void,
    ) => {
      const tex = new Texture();
      onLoad?.(tex);
      return tex;
    }) as never);
  }

  it('loadStageTexture 成功后写缓存并设 sRGB / 各向异性 / needsUpdate；重复调用不再请求', async () => {
    const spy = mockTextureLoad();
    expect(getStageTexture('t.png')).toBeNull();
    const tex = await loadStageTexture('t.png');
    expect(tex).toBeInstanceOf(Texture);
    expect(tex?.colorSpace).toBe(SRGBColorSpace);
    expect(tex?.anisotropy).toBe(stageTexAnisotropy());
    // Texture.needsUpdate 是只写访问器（置 true 会递增 version）
    expect(tex?.version).toBe(1);
    expect(getStageTexture('t.png')).toBe(tex);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(await loadStageTexture('t.png')).toBe(tex);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(stageTextureError('t.png')).toBeUndefined();
  });

  it('同 URL 并发加载去重；失败返回 null 记录原因且可重试', async () => {
    let reject!: (err: unknown) => void;
    const spy = vi.spyOn(TextureLoader.prototype, 'load').mockImplementation(((
      _url: string,
      onLoad?: (tex: Texture) => void,
      _onProgress?: unknown,
      onError?: (err: unknown) => void,
    ) => {
      void onLoad;
      void onError;
      return undefined as never;
    }) as never);
    // 直接用可控 Promise 模拟：loadAsync 内部走 this.load，这里覆盖 loadAsync 更直接
    const loadAsyncSpy = vi
      .spyOn(
        TextureLoader.prototype as unknown as { loadAsync: () => Promise<Texture> },
        'loadAsync',
      )
      .mockImplementation(
        () =>
          new Promise<Texture>((_resolve, rej) => {
            reject = rej;
          }),
      );
    const p1 = loadStageTexture('slow.png');
    const p2 = loadStageTexture('slow.png');
    expect(loadAsyncSpy).toHaveBeenCalledTimes(1);
    reject(new Error('404'));
    expect(await p1).toBeNull();
    expect(await p2).toBeNull();
    expect(stageTextureError('slow.png')).toBeInstanceOf(Error);
    expect(getStageTexture('slow.png')).toBeNull();
    expect(spy).not.toHaveBeenCalled();

    const tex = new Texture();
    loadAsyncSpy.mockResolvedValueOnce(tex);
    expect(await loadStageTexture('slow.png')).toBe(tex);
    expect(getStageTexture('slow.png')).toBe(tex);
    expect(stageTextureError('slow.png')).toBeUndefined();
  });

  it('node 环境 preloadStageTexture 不发起请求；clearStageAssetCache 同时清空贴图缓存', async () => {
    const spy = mockTextureLoad();
    expect(await preloadStageTexture('n.png')).toBeNull();
    expect(spy).not.toHaveBeenCalled();

    const tex = await loadStageTexture('n.png');
    expect(getStageTexture('n.png')).toBe(tex);
    clearStageAssetCache();
    expect(getStageTexture('n.png')).toBeNull();
  });
});
