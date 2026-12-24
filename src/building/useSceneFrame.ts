/**
 * 古建场景效果的帧驱动（阶段 2 批 7）
 * ---------------------------------------------------------------------------
 * 旧实现把 StaticShadow / ShadowFit / ClayMode / 拼接裁剪 / 材质策略挂在 R3F 的
 * `useFrame`（叠加层自己的渲染循环）里。编辑器只有一个主渲染循环（SceneManager），
 * 叠加层是 `frameloop="demand"` 的从属渲染，因此这些「场景效果」统一改为订阅
 * `SceneManager.setFrameCallback(dt, key)`：
 *
 *   · 主循环每帧先跑这些回调，再由 afterRender 回调 invalidate 叠加层 →
 *     叠加层下一帧渲染时拿到的已是最新阴影 / 裁剪 / 材质状态；
 *   · 每个订阅者一个 key（自动分配），互不覆盖 App 的漫游 / 门窗回调；
 *   · 回调用 ref 读最新版，改参数不用反复注册 / 注销。
 *
 * 本 hook 只负责接入帧循环，不含任何古建逻辑（纯函数实现见 scene/builders/effects.ts）。
 */
import { useEffect, useRef } from 'react';
import { SceneManager } from '../scene/SceneManager';

let hookSeq = 0;

/**
 * 把 callback 注册为编辑器主循环的每帧回调；卸载时清掉自己那一路。
 * 不传 key 时每次挂载分配独立 key（StrictMode 双调用复用同一次挂载的 id）。
 */
export function useSceneFrame(callback: () => void, key?: string): void {
  const latest = useRef(callback);
  latest.current = callback;
  const slot = useRef<string | null>(null);
  if (slot.current === null) {
    hookSeq += 1;
    slot.current = key ?? `building-frame-${hookSeq}`;
  }

  useEffect(() => {
    // slot 在首次 render 已赋值；不能传 undefined —— 那会落回默认 'app' 槽覆盖宿主回调
    const id = slot.current as string;
    const manager = SceneManager.getInstance();
    // 可选调用：jsdom 的 UI 测试桩只实现场景相关的访问器（与 App.tsx 同口径），
    // 没有帧循环时直接跳过注册，不影响界面装配。
    manager.setFrameCallback?.(() => latest.current(), id);
    return () => {
      manager.setFrameCallback?.(null, id);
    };
  }, []);
}
