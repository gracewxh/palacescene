/**
 * 古建材质策略的帧驱动（阶段 2 批 8）
 * ---------------------------------------------------------------------------
 * 原 `BuildingMaterialPolicy.tsx` 挂在透明叠加层 Canvas 内，用 `useThree` 拿
 * renderer / scene，还负责「素模关叠加层 shadowMap」。批 8 移除叠加层后：
 *
 *   · renderer / scene 直接取 SceneManager 主场景（单一渲染上下文）；
 *   · 光照与 shadowMap 设置由编辑器 `applyFixedLighting` / `applyMaterialMode`
 *     统一驱动（用户确认的布光方案②），本 hook 不再写 shadowMap.enabled，
 *     避免把编辑器自己的阴影配置改回去；
 *   · 古建的楼层显隐 / 幽灵 / 素模仍由 `materialPolicy.ts` 原生处理。
 *
 * 静止时每帧只拼一个短字符串，零 traverse。
 *
 * 签名不用 renderer.info.memory.* / scene.children.length：它们会随场景里任何无关编辑
 * （增删墙、家具、地形网格等）抖动，导致每栋根被无谓 traverse。新网格落地只可能来自
 * 古建根重建 / 资产落地，二者都会走 buildingStageRegistry.registerRoot 递增版本，
 * 已被签名里的 getVersion() 覆盖。
 */
import { useRef } from 'react';
import { SceneManager } from '../scene/SceneManager';
import { useEditorStore } from '../store/useEditorStore';
import { useSceneStore } from '../scene/sceneStore';
import { useUiStore } from '../ui/uiStore';
import { buildingStageRegistry } from './buildingStageRegistry';
import { applyBuildingMaterialPolicy, revisionOf } from './materialPolicy';
import { useSceneFrame } from './useSceneFrame';

/** 与历史 MaterialPolicy 相同的去抖签名（去掉 shadowMap 相关位） */
export function useBuildingMaterialPolicy(): void {
  const sigRef = useRef('');

  useSceneFrame(() => {
    // 就绪门闩仍取渲染器（场景未起时跳过），但不再读它的 info.memory 噪声。
    if (SceneManager.getInstance().getRenderer() === null) return;

    const ed = useEditorStore.getState();
    const ui = useUiStore.getState();
    const buildings = useSceneStore.getState().buildings;
    const materialsEnabled = ui.materialsEnabled;
    const buildingSig = buildings
      .map(
        (r) => `${r.id}:${r.level}:${revisionOf(r.b)}:${r.instances ? revisionOf(r.instances) : 0}`,
      )
      .join(',');
    const s = [
      ed.mode,
      ed.level,
      ed.levelDisplayMode,
      materialsEnabled ? 1 : 0,
      buildingSig,
      buildingStageRegistry.getVersion(),
    ].join('|');
    if (s === sigRef.current) return;
    sigRef.current = s;
    applyBuildingMaterialPolicy();
  });
}
