/**
 * 命令式构件（阶段 2 方案 B）的 GLB 资产异步加载器
 * ---------------------------------------------------------------------------
 * R3F 对照分支用 `useGLTF(url)`（内部走 Suspense）；命令式 builder 不依赖 React，
 * 需要一套独立的「URL → 已加载 gltf.scene」缓存 + 订阅式 hook：
 *
 *   · `getStageAsset(url)`      同步取已加载的 scene（未加载 / 失败返回 null）
 *   · `loadStageAsset(url)`     发起加载（同一 URL 并发去重），失败返回 null 不抛错
 *   · `preloadStageAsset(url)`  模块级预取（无 DOM 环境直接跳过）
 *   · `useStageAsset(url)`      React hook：未加载时返回 null 并触发加载，加载完
 *                               自动重渲染 —— 对应 R3F 的 Suspense fallback 行为
 *   · `clearStageAssetCache()`  仅测试用：清空缓存（含进行中的 Promise）
 *
 * 贴图（阶段 2 批 3 起：额枋 8 档彩画）走同一套缓存语义：
 *   · `getStageTexture / loadStageTexture / preloadStageTexture`
 *   · `useStageTexture(url)` / `useStageTextures(urls)`（全部就绪才返回数组）
 *   加载后统一设 sRGB + 设备各向异性（对应 Stage.tsx `useFangTextures` 的口径）。
 *
 * 加载失败时回退到程序化占位（柱础 / 柱身），不阻断叠加层渲染；
 * 失败原因记录在 `stageAssetError(url)` 供诊断。
 */
import { useEffect, useState } from 'react';
import { FrontSide, SRGBColorSpace, TextureLoader, type Object3D, type Texture } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const loaded = new Map<string, Object3D>();
const pending = new Map<string, Promise<Object3D | null>>();
const errors = new Map<string, unknown>();

const texLoaded = new Map<string, Texture>();
const texPending = new Map<string, Promise<Texture | null>>();
const texErrors = new Map<string, unknown>();

/** 同步取已加载的资产根（未加载 / 加载失败返回 null） */
export function getStageAsset(url: string): Object3D | null {
  return loaded.get(url) ?? null;
}

/** 加载 GLB 资产（同一 URL 并发去重；失败记录原因并返回 null） */
export function loadStageAsset(url: string): Promise<Object3D | null> {
  const hit = loaded.get(url);
  if (hit !== undefined) return Promise.resolve(hit);
  const inflight = pending.get(url);
  if (inflight !== undefined) return inflight;

  const task = new GLTFLoader()
    .loadAsync(url)
    .then((gltf) => {
      loaded.set(url, gltf.scene);
      errors.delete(url);
      pending.delete(url);
      return gltf.scene;
    })
    .catch((error: unknown) => {
      errors.set(url, error);
      pending.delete(url);
      console.warn(`[building] 古建资产加载失败，回退程序化占位：${url}`, error);
      return null;
    });
  pending.set(url, task);
  return task;
}

/** 预取（无 DOM 环境不发起请求，避免 SSR / node 测试误触网络） */
export function preloadStageAsset(url: string): Promise<Object3D | null> {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return Promise.resolve(null);
  }
  return loadStageAsset(url);
}

/** 最近一次加载失败的原因（成功 / 未加载为 undefined） */
export function stageAssetError(url: string): unknown {
  return errors.get(url);
}

/** 清空缓存（测试用；真实页面不需要） */
export function clearStageAssetCache(): void {
  loaded.clear();
  pending.clear();
  errors.clear();
  texLoaded.clear();
  texPending.clear();
  texErrors.clear();
}

/* ---------------------------------------------------------------------------
 * 贴图加载（额枋彩画等）
 * ------------------------------------------------------------------------- */

/** 贴图各向异性：与 Stage.tsx `TEX_ANISOTROPY` 同口径（低端机 1，其余 8） */
export function stageTexAnisotropy(): number {
  return typeof navigator !== 'undefined' && (navigator.hardwareConcurrency ?? 2) <= 4 ? 1 : 8;
}

/** 同步取已加载的贴图（未加载 / 失败返回 null） */
export function getStageTexture(url: string): Texture | null {
  return texLoaded.get(url) ?? null;
}

/** 加载贴图（同一 URL 并发去重；失败记录原因并返回 null） */
export function loadStageTexture(url: string): Promise<Texture | null> {
  const hit = texLoaded.get(url);
  if (hit !== undefined) return Promise.resolve(hit);
  const inflight = texPending.get(url);
  if (inflight !== undefined) return inflight;

  const task = new TextureLoader()
    .loadAsync(url)
    .then((tex) => {
      tex.colorSpace = SRGBColorSpace;
      tex.anisotropy = stageTexAnisotropy();
      tex.needsUpdate = true;
      texLoaded.set(url, tex);
      texErrors.delete(url);
      texPending.delete(url);
      return tex;
    })
    .catch((error: unknown) => {
      texErrors.set(url, error);
      texPending.delete(url);
      console.warn(`[building] 古建贴图加载失败：${url}`, error);
      return null;
    });
  texPending.set(url, task);
  return task;
}

/** 贴图预取（无 DOM 环境不发起请求） */
export function preloadStageTexture(url: string): Promise<Texture | null> {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return Promise.resolve(null);
  }
  return loadStageTexture(url);
}

/** 最近一次贴图加载失败的原因（成功 / 未加载为 undefined） */
export function stageTextureError(url: string): unknown {
  return texErrors.get(url);
}

/** 同步读取一组贴图：全部就绪才返回数组，否则 null */
function readStageTextures(urls: readonly string[]): Texture[] | null {
  const out: Texture[] = [];
  for (const url of urls) {
    const hit = texLoaded.get(url);
    if (hit === undefined) return null;
    out.push(hit);
  }
  return out;
}

/**
 * React hook：返回已加载的 scene（未加载返回 null 并触发加载）。
 * 加载完成后 bump 状态触发重渲染并重建为资产版本。
 * 直接按当前 url 读缓存（不把 scene 存进 state）：url 变化（如换斗栱档位）的
 * 同一帧就返回新资产的缓存 / null，而不是先闪一帧上一个 url 的旧场景。
 */
export function useStageAsset(url: string): Object3D | null {
  const [, setVersion] = useState(0);

  useEffect(() => {
    if (getStageAsset(url) !== null) return undefined;
    let alive = true;
    void preloadStageAsset(url).then((asset) => {
      if (alive && asset !== null) setVersion((v) => v + 1);
    });
    return () => {
      alive = false;
    };
  }, [url]);

  return getStageAsset(url);
}

/** React hook：返回单张贴图（未加载返回 null 并触发加载） */
export function useStageTexture(url: string): Texture | null {
  const [texture, setTexture] = useState<Texture | null>(() => getStageTexture(url));

  useEffect(() => {
    const ready = getStageTexture(url);
    if (ready !== null) {
      setTexture((prev) => (prev === ready ? prev : ready));
      return undefined;
    }
    let alive = true;
    void preloadStageTexture(url).then((tex) => {
      if (alive && tex !== null) setTexture(tex);
    });
    return () => {
      alive = false;
    };
  }, [url]);

  return texture;
}

/**
 * React hook：订阅一组 GLB，全部 settle 后返回 `url → scene`（失败 / 未加载为 null）。
 * 与 `useStageTextures` 同口径：`urls` 用拼接 key 比较，避免引用抖动；
 * 供批 8 的主场景宿主一次性拿到全部资产（含按斗栱档位动态变化的模板 URL）。
 */
export function useStageAssets(
  urls: readonly string[],
): ReadonlyMap<string, Object3D | null> | null {
  const key = urls.join('\u0001');
  const [assets, setAssets] = useState<ReadonlyMap<string, Object3D | null> | null>(() => {
    if (urls.every((u) => getStageAsset(u) !== null)) {
      return new Map(urls.map((u) => [u, getStageAsset(u)]));
    }
    return null;
  });

  useEffect(() => {
    let alive = true;
    void Promise.all(urls.map((u) => preloadStageAsset(u))).then(() => {
      if (!alive) return;
      setAssets(new Map(urls.map((u) => [u, getStageAsset(u)])));
    });
    return () => {
      alive = false;
    };
    // urls 以 key 代表内容：斗栱模板随 b.dg_style 变化才重新订阅
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  return assets;
}

/**
 * React hook：等一组贴图全部就绪后返回同序数组（否则 null 并触发加载）。
 * `urls` 应是模块级常量数组（依赖用拼接 key 比较，避免引用抖动）。
 */
export function useStageTextures(urls: readonly string[]): Texture[] | null {
  const key = urls.join('\u0001');
  const [textures, setTextures] = useState<Texture[] | null>(() => readStageTextures(urls));

  useEffect(() => {
    const ready = readStageTextures(urls);
    if (ready !== null) {
      setTextures((prev) => (prev === ready ? prev : ready));
      return undefined;
    }
    let alive = true;
    void Promise.all(urls.map((u) => preloadStageTexture(u))).then((list) => {
      if (!alive) return;
      if (list.every((t) => t !== null)) setTextures(list as Texture[]);
    });
    return () => {
      alive = false;
    };
    // urls 为模块级常量数组：用 key 代表其内容，避免数组引用变化导致重复加载
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  return textures;
}

/**
 * 资产渲染准备（与 Stage.tsx 原 `prepareAsset` 逐项一致）：
 *   · 所有 mesh 开 castShadow / receiveShadow；
 *   · 材质 side 统一 FrontSide（资产里双面材质在编辑器光照下会出现背面透光）。
 */
export function prepareStageAsset(obj: Object3D): void {
  obj.traverse((o) => {
    const m = o as unknown as {
      isMesh?: boolean;
      castShadow?: boolean;
      receiveShadow?: boolean;
      material?: { side?: number } | { side?: number }[];
    };
    if (m.isMesh !== true) return;
    m.castShadow = true;
    m.receiveShadow = true;
    const mats = Array.isArray(m.material) ? m.material : m.material ? [m.material] : [];
    for (const mat of mats) mat.side = FrontSide;
  });
}
