import { describe, expect, it } from 'vitest';
import { SceneManager } from './SceneManager';

type Callback = (dt: number) => void;
type Internals = { frameCallbacks: Map<string, Callback> };

function slots(manager: SceneManager): Map<string, Callback> {
  return (manager as unknown as Internals).frameCallbacks;
}

describe('SceneManager.setFrameCallback（多订阅槽）', () => {
  it('默认槽与具名槽并存，互不覆盖；清 null 只删指定槽', () => {
    const manager = SceneManager.getInstance();
    const app: Callback = () => undefined;
    const effects: Callback = () => undefined;
    const policy: Callback = () => undefined;

    manager.setFrameCallback(app); // 历史调用方（App.tsx）不传 key
    manager.setFrameCallback(effects, 'building-effects');
    manager.setFrameCallback(policy, 'building-policy');
    expect(slots(manager).size).toBe(3);
    expect(slots(manager).get('app')).toBe(app);
    expect(slots(manager).get('building-effects')).toBe(effects);

    manager.setFrameCallback(null, 'building-effects');
    expect(slots(manager).has('building-effects')).toBe(false);
    expect(slots(manager).get('building-policy')).toBe(policy);
    expect(slots(manager).get('app')).toBe(app);

    // App 卸载时只清自己那一路，古建效果槽保持注册
    manager.setFrameCallback(null);
    expect(slots(manager).size).toBe(1);
    expect(slots(manager).get('building-policy')).toBe(policy);
    manager.setFrameCallback(null, 'building-policy');
    expect(slots(manager).size).toBe(0);
  });

  it('同一 key 重复注册覆盖旧回调（React 重挂载幂等）', () => {
    const manager = SceneManager.getInstance();
    const first: Callback = () => undefined;
    const second: Callback = () => undefined;
    manager.setFrameCallback(first, 'slot');
    manager.setFrameCallback(second, 'slot');
    expect(slots(manager).size).toBe(1);
    expect(slots(manager).get('slot')).toBe(second);
    manager.setFrameCallback(null, 'slot');
  });
});
