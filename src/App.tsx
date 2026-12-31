import { useEffect, useRef, useState } from 'react';
import type * as THREE from 'three';
import styles from './App.module.css';
import { BuildingOverlay } from './building/BuildingOverlay';
import { bindHistoryScene, useHistoryShortcuts } from './history/useHistory';
import { SceneManager } from './scene/SceneManager';
import { loadBuiltinTreeModels } from './scene/builtinTrees';
import { applyLevelVisibility } from './scene/levelVisibility';
import { applyRailingHighlight, SelectionBoxOverlay } from './scene/selectionHighlight';
import { createSceneHistoryAdapter, setSeaFloorY, useSceneStore } from './scene/sceneStore';
import { WalkController, WALK_COAST_HINT, WALK_HINT } from './scene/WalkController';
import { lakeUnderwaterAt, useWaterStore } from './pascalWater/waterStore';
import { useRiverSculptStore } from './river/sculptSession';
import { moveCameraToShore } from './scene/shoreView';
import {
  animateBuildingOpenings,
  getBuildingOpeningOpenTarget,
  setBuildingOpeningTarget,
} from './building/buildingOpenings';
import { useProjectStore } from './projects/projectStore';
import { useEditorStore } from './store/useEditorStore';
import { ToolManager, createDefaultTools } from './tools';
import type { ToolContext } from './tools';
import { pickEntityAt } from './tools/raycast';
import { useUiStore } from './ui/uiStore';
import { buildEntityContextMenu } from './ui/entityActions';
import Navbar from './ui/Navbar';
import ViewBar from './ui/ViewBar';
import LevelPanel from './ui/LevelPanel';
import Inspector from './ui/Inspector';
import ToolDock from './ui/ToolDock';
import CategoryPanel from './ui/CategoryPanel';
import NaturePanel from './ui/NaturePanel';
import WallPanel from './ui/WallPanel';
import TerrainPanel from './ui/TerrainPanel';
import GroundPaintPanel from './ui/GroundPaintPanel';
import RoofPanel from './ui/RoofPanel';
import CityPanel from './ui/CityPanel';
import HintBar from './ui/HintBar';
import Toast from './ui/Toast';
import ContextMenu from './ui/ContextMenu';
import ConfirmDialog from './ui/ConfirmDialog';
import ProjectLibrary from './ui/ProjectLibrary';
import MissingFilesPrompt from './ui/MissingFilesPrompt';
import EnvironmentPanel from './ui/EnvironmentPanel';
import { WeatherController } from './weather/WeatherController';
import { DEFAULT_WEATHER_STATE, type WeatherParamKey, type WeatherState } from './weather/params';
import { ENV_PARAMS } from './ocean/environmentParams';
import type { OceanParamValues } from './ocean/oceanParams';

/** 从统一环境参数快照还原雨雪叠加参数（后处理与光照不在天气侧单独设定） */
function weatherStateFromParams(params: OceanParamValues): WeatherState {
  const state: WeatherState = { ...DEFAULT_WEATHER_STATE };
  for (const spec of ENV_PARAMS) {
    if (spec.origin !== 'weather' || params[spec.id] === undefined) continue;
    state[spec.target as WeatherParamKey] = params[spec.id] as never;
  }
  return state;
}

/** 键盘事件是否来自文本输入（F 进入漫游不能打断改名 / 输入框） */
function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

/**
 * 根组件：全屏舞台 + 全部界面浮层的装配处，并串联生命周期：
 *   SceneManager 挂载 → 场景 store attach → 历史适配器绑定
 *   → ToolManager 接管画布指针事件（含右键实体菜单）+ 全局键盘
 *   → WalkController 漫游（指针锁定 / WASD / 楼梯 / E 开合门窗）
 *   → 初始化灯光 / 材质 / 视图 / 楼层可见性 → 项目库 boot（恢复上次项目）
 *   → 各 store 订阅（工具切换、切层、昼夜、材质、视图、模式、自动保存）。
 *
 * 预览模式（mode === 'preview'）下 body 带 preview-mode class，不渲染任何编辑 UI，
 * 只保留画布与退出提示；ESC 回到编辑模式。
 * 漫游模式（mode === 'walk'）下显示准星 / 未锁定提示 / 门窗交互提示。
 * 环境层开关（environmentEnabled）关闭时为默认编辑器；开启后显示可拖动的环境属性面板，
 * 面板内「海洋 / 雨 / 雪」三项可组合（雨与雪互斥，海洋可与雨 / 雪共存）。
 * 面板显隐（collapsed.env）与环境层已解耦：「✕」仅收面板保留环境效果，
 * 「退出」才关闭环境层；视图栏「环境」负责开启环境层及展开 / 收起面板。
 */
export default function App(): JSX.Element {
  const stageRef = useRef<HTMLDivElement>(null);
  const buildings = useSceneStore((state) => state.buildings);
  const mode = useEditorStore((state) => state.mode);
  const setMode = useEditorStore((state) => state.setMode);
  const walkLocked = useUiStore((state) => state.walkLocked);
  const interactPrompt = useUiStore((state) => state.interactPrompt);
  const environmentEnabled = useEditorStore((state) => state.environmentEnabled);
  const envCollapsed = useUiStore((state) => state.collapsed.env);
  const oceanEnabled = useEditorStore((state) => state.coastParams.oceanEnabled === true);
  const [underwaterLakeLabel, setUnderwaterLakeLabel] = useState<string | null>(null);
  useHistoryShortcuts(true);

  // 预览模式：body 加 preview-mode class（CSS 兜底隐藏编辑 UI + 光标手势），退出时移除
  useEffect(() => {
    if (typeof document === 'undefined') return undefined;
    document.body.classList.toggle('preview-mode', mode === 'preview');
    return () => {
      document.body.classList.remove('preview-mode');
    };
  }, [mode]);

  useEffect(() => {
    const host = stageRef.current;
    if (!host) return undefined;

    const manager = SceneManager.getInstance();
    manager.mount(host);

    const scene = manager.getScene();
    const perspectiveCamera =
      manager.getPerspectiveCamera?.() ?? (manager.getCamera() as THREE.PerspectiveCamera | null);
    const canvas = manager.getCanvas();
    if (!scene || !perspectiveCamera || !canvas) {
      manager.dispose();
      return undefined;
    }

    const sceneStore = useSceneStore.getState();
    sceneStore.attach(scene);
    bindHistoryScene(createSceneHistoryAdapter());
    // 内置写实树 GLB 异步登记到模型库（失败不阻塞编辑器启动）
    void loadBuiltinTreeModels();

    // 选中实体的橙色包围框（所有可选类型共用，随选中 / 场景 / 楼层变化刷新）
    const selectionBox = new SelectionBoxOverlay();
    selectionBox.attach(scene);

    /* ---------- 雨雪叠加层（天空 / 云 / 太阳 / 后处理统一继承环境层） ---------- */
    let weather: WeatherController | null = null;
    let weatherActive = false;
    const syncWeather = (active: boolean): void => {
      if (active === weatherActive) return;
      if (active) {
        if (weather === null) weather = new WeatherController(scene, perspectiveCamera);
        weatherActive = true;
        weather.attach();
        manager.attachWeather(weather);
        weather.applyState(weatherStateFromParams(useEditorStore.getState().coastParams));
      } else {
        weatherActive = false;
        weather?.detach();
        manager.attachWeather(null);
      }
    };

    const contextProvider = (): ToolContext | null => {
      const s = manager.getScene();
      const c = manager.getCamera();
      const cv = manager.getCanvas();
      if (!s || !c || !cv) return null;
      return {
        scene: s,
        camera: c,
        canvas: cv,
        overlay: manager.getOverlay?.() ?? null,
        viewportForPointer: (clientX) => manager.getViewportAtPointer(clientX),
        setCursor: (cursor) => {
          cv.style.cursor = cursor;
        },
        setOrbitEnabled: (enabled) => manager.setOrbitEnabled(enabled),
      };
    };

    const toolManager = new ToolManager(createDefaultTools(), {
      contextProvider,
      keyTarget: typeof window !== 'undefined' ? window : null,
      onEntityContextMenu: (ctx, event) => {
        const selection = pickEntityAt(ctx, event);
        const ui = useUiStore.getState();
        if (!selection) {
          ui.closeContextMenu();
          return;
        }
        ui.openContextMenu(event.clientX, event.clientY, buildEntityContextMenu(selection));
      },
    });
    manager.setEventSink(toolManager);
    toolManager.attach();
    toolManager.setActiveTool(useEditorStore.getState().tool);

    /* ---------- 漫游控制器（指针锁定 + WASD + 贴地 / 楼梯） ---------- */
    const orbit = manager.getControls?.() ?? null;
    const walk =
      orbit !== null
        ? new WalkController(perspectiveCamera, canvas, orbit, {
            onLock: () => {
              const ui = useUiStore.getState();
              ui.setWalkLocked(true);
              ui.setInteractPrompt(null);
            },
            onUnlock: () => {
              const ui = useUiStore.getState();
              ui.setWalkLocked(false);
              ui.setInteractPrompt(null);
              const ed = useEditorStore.getState();
              if (ed.mode === 'walk') {
                ed.setMode('edit');
                ed.clearSelection();
              }
            },
          })
        : null;

    // 画布左键在漫游模式下请求锁定鼠标（由舞台拦截器消费，不再转发给工具）
    manager.setPointerDownInterceptor?.((event) => {
      if (useEditorStore.getState().mode !== 'walk') return false;
      if (event.button === 0) walk?.lock();
      return true;
    });

    // 每帧业务：漫游移动 + 准星交互提示 + 门窗开合动画
    let promptCache: string | null = null;
    const setPrompt = (next: string | null): void => {
      if (next === promptCache) return;
      promptCache = next;
      useUiStore.getState().setInteractPrompt(next);
    };
    manager.setFrameCallback?.((dt) => {
      if (walk !== null && useEditorStore.getState().mode === 'walk') {
        walk.update(dt);
        const hit = walk.pickInteractable();
        setPrompt(hit === null ? null : `按 E 开/关${hit.kind === 'window' ? '窗' : '门'}`);
      } else if (promptCache !== null) {
        setPrompt(null);
      }
      // 两个动画都必须每帧推进（不能用 || 短路，否则古建动画会被跳过）；
      // 用返回值判断本帧是否真的在动，静止帧跳过包围框整棵子树遍历。
      // 选中 / 场景 / 楼层 / 模式变化已由 subscribe 显式 update，无需每帧兜底。
      const cityOpeningChanged = useSceneStore.getState().animateOpenings(dt);
      useSceneStore.getState().animateTreeAnimations(dt);
      const buildingOpeningChanged = animateBuildingOpenings(dt);
      selectionBox.updateIfAnimating(cityOpeningChanged || buildingOpeningChanged);
      // 人工湖 / 天然湖：相机低于水面时显示对应水下标记（与海洋水下逻辑解耦）
      const lakeUnder = lakeUnderwaterAt(
        perspectiveCamera.position.x,
        perspectiveCamera.position.y,
        perspectiveCamera.position.z,
        useWaterStore.getState(),
      );
      const label = lakeUnder === null ? null
        : lakeUnder.kind === 'pool' ? '人工湖'
        : lakeUnder.kind === 'river' ? '冰川河'
        : '天然湖';
      setUnderwaterLakeLabel((prev) => (prev === label ? prev : label));
      // 水下仰视时收起接地罗盘的太阳轨迹弧线，避免辅助线像实体管一样穿过水面画面
      const solarArc = useSceneStore.getState().attachedScene?.getObjectByName('compass-solar-arc');
      if (solarArc && solarArc.visible === (lakeUnder !== null)) {
        solarArc.visible = lakeUnder === null;
      }
      // 环境「海洋」：轮询相机是否入水，驱动面板的「水下」标记
      if (useEditorStore.getState().coastParams.oceanEnabled === true) {
        const under = manager.isCoastUnderwater?.() ?? false;
        const ui = useUiStore.getState();
        if (ui.coastUnderwater !== under) ui.setCoastUnderwater(under);
      }
      // 天气：仅在环境层启用时推进粒子时间、相机跟随、湿滑材质与雪壳层同步
      if (weatherActive) weather?.update(dt);
    });

    /* ---------- 漫游键盘：E 开合准星指向的门窗；编辑模式 F 进入漫游 ---------- */
    const toggleOpening = (): void => {
      if (walk === null || !walk.isLocked()) return;
      const hit = walk.pickInteractable();
      if (hit === null) return;
      const label = hit.kind === 'window' ? '窗' : '门';
      // 古建门扇 / 窗扇：字符串 id（DecorItem.id）
      if (typeof hit.id === 'string') {
        const target = getBuildingOpeningOpenTarget(hit.id) > 0.5 ? 0 : 1;
        if (setBuildingOpeningTarget(hit.id, target)) {
          useUiStore.getState().showToast(`${target > 0.5 ? '已开' : '已关'}${label}`);
        }
        return;
      }
      const st = useSceneStore.getState();
      let target = 1;
      for (const wall of st.walls) {
        const rec =
          hit.kind === 'window'
            ? wall.windows.find((win) => win.id === hit.id)
            : wall.doors.find((door) => door.id === hit.id);
        if (rec) {
          target = rec.openTarget > 0.5 ? 0 : 1;
          break;
        }
      }
      if (st.setOpeningOpenTarget(hit.kind, hit.id, target)) {
        useUiStore.getState().showToast(`${target > 0.5 ? '已开' : '已关'}${label}`);
      }
    };
    const handleWalkKeys = (event: KeyboardEvent): void => {
      const ed = useEditorStore.getState();
      if (ed.mode === 'walk') {
        if ((event.key === 'e' || event.key === 'E') && event.repeat !== true) toggleOpening();
        return;
      }
      if (
        ed.mode === 'edit' &&
        (event.key === 'f' || event.key === 'F') &&
        event.repeat !== true &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        !isTypingTarget(event.target)
      ) {
        event.preventDefault();
        ed.setMode('walk');
      }
    };
    window.addEventListener('keydown', handleWalkKeys);

    /* ---------- 切后台 / 关页：同步崩溃副本兜底 ---------- */
    const handleVisibilityChange = (): void => {
      if (document.visibilityState !== 'hidden') return;
      void useProjectStore.getState().flushAutosave();
      useProjectStore.getState().writeCrashCopy();
    };
    const handlePageHide = (): void => {
      useProjectStore.getState().writeCrashCopy();
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('pagehide', handlePageHide);

    // 初次同步：楼层可见性 / 材质开关 / 视图模式（光照由环境层或编辑器基础光提供）
    manager.applyMaterialMode(useUiStore.getState().materialsEnabled);
    manager.setViewMode?.(useEditorStore.getState().viewMode);
    manager.setPreviewMode?.(useEditorStore.getState().mode === 'preview');
    // 环境初始同步（挂载前 store 里可能已是开启状态）
    const initialEditor = useEditorStore.getState();
    const initialSeaOn = initialEditor.coastParams.oceanEnabled === true;
    manager.setCoastConfig?.({
      enabled: initialEditor.environmentEnabled,
      seaEnabled: initialSeaOn,
      seaLevel: initialEditor.coastSeaLevel,
      preset: initialEditor.coastPreset,
      params: initialEditor.coastParams,
    });
    setSeaFloorY(initialEditor.environmentEnabled && initialSeaOn ? initialEditor.coastSeaLevel : null);
    syncWeather(initialEditor.environmentEnabled);
    applyLevelVisibility();
    applyRailingHighlight();
    selectionBox.update();

    /* ---------- 编辑器 store 订阅 ---------- */
    const unsubscribeEditor = useEditorStore.subscribe((state, prev) => {
      if (state.tool !== prev.tool) {
        toolManager.setActiveTool(state.tool);
        if (state.tool !== 'terrain' && useRiverSculptStore.getState().active) {
          useRiverSculptStore.getState().cancel();
        }
      }

      // 选中栏杆时材质加暖橙自发光（取消选中 / 改选其它对象时恢复）
      if (state.selection !== prev.selection) applyRailingHighlight();

      if (state.level !== prev.level) {
        applyLevelVisibility();
        toolManager.reapplyActiveTool();
      }
      if (state.levelDisplayMode !== prev.levelDisplayMode) applyLevelVisibility();

      if (state.viewMode !== prev.viewMode) {
        manager.setViewMode?.(state.viewMode);
        toolManager.reapplyActiveTool();
      }

      if (state.mode !== prev.mode) {
        // 预览模式左键改为旋转视角；编辑 / 漫游下左键交还工具 / 准星
        manager.setPreviewMode?.(state.mode === 'preview');
        // 离开编辑模式：收起网格点阵 / 绘制预览线 / 长度标签（对应原版 setPreview / 进漫游清理）
        if (state.mode !== 'edit') manager.getOverlay?.()?.resetAll();
        const ui = useUiStore.getState();
        const seaOn = state.environmentEnabled && state.coastParams.oceanEnabled === true;
        if (state.mode === 'walk') {
          // 漫游是第一人称透视：强制回到 3D 视图，并清掉编辑工具的网格点阵 / 预览线，
          // 避免它们在漫游（尤其水下仰视）画面里残留成白点或斜线
          if (state.viewMode !== '3d') state.setViewMode('3d');
          manager.getOverlay()?.resetAll();
          ui.setWalkLocked(false);
          ui.setInteractPrompt(null);
          promptCache = null;
          walk?.activate();
          state.setHint(seaOn ? WALK_COAST_HINT : WALK_HINT);
        } else {
          walk?.deactivate();
          ui.setWalkLocked(false);
          ui.setInteractPrompt(null);
          promptCache = null;
          if (prev.mode === 'walk') {
            // 环境「海洋」：在水下退出漫游时把相机送回岸边，避免编辑模式卡在海底看不到岛
            if (seaOn && manager.isCoastUnderwater?.() === true) {
              if (moveCameraToShore()) useUiStore.getState().setCoastUnderwater(false);
            }
            state.setHint('');
            toolManager.reapplyActiveTool();
          }
        }
        applyLevelVisibility();
        if (state.mode === 'preview') {
          // 进预览前收起浮动层，避免退出后残留
          ui.closeContextMenu();
          ui.setActiveCategory(null);
          state.clearSelection();
        }
      }

      // 环境开关 / 海面开关 / 海平面 / 预设变化 → 交给 SceneManager 挂载、重建或恢复
      const prevSeaOn = prev.coastParams.oceanEnabled === true;
      const seaOn = state.coastParams.oceanEnabled === true;
      if (
        state.environmentEnabled !== prev.environmentEnabled ||
        seaOn !== prevSeaOn ||
        state.coastSeaLevel !== prev.coastSeaLevel ||
        state.coastPreset !== prev.coastPreset
      ) {
        manager.setCoastConfig?.({
          enabled: state.environmentEnabled,
          seaEnabled: seaOn,
          seaLevel: state.coastSeaLevel,
          preset: state.coastPreset,
          params: state.coastParams,
        });
        setSeaFloorY(state.environmentEnabled && seaOn ? state.coastSeaLevel : null);
        if (!state.environmentEnabled || !seaOn) useUiStore.getState().setCoastUnderwater(false);
        // 环境层关闭（含切 2D / 分屏）后复位面板折叠态，确保下次开启环境时面板一定出现
        if (!state.environmentEnabled && prev.environmentEnabled) {
          useUiStore.getState().setCollapsed('env', false);
        }
        if (state.mode === 'walk' && (state.environmentEnabled !== prev.environmentEnabled || seaOn !== prevSeaOn)) {
          state.setHint(state.environmentEnabled && seaOn ? WALK_COAST_HINT : WALK_HINT);
        }
      }

      // 统一环境参数微调：先整体同步雨雪叠加状态（兼容切预设清空），再逐项写入宿主
      if (state.coastParams !== prev.coastParams) {
        if (weatherActive) weather?.applyState(weatherStateFromParams(state.coastParams));
        for (const [id, value] of Object.entries(state.coastParams)) {
          if (prev.coastParams[id] !== value) manager.setEnvironmentParam?.(id, value);
        }
      }

      // 切换建墙 / 地形 / 地面绘制模式：取消画到一半的预览
      const opts = state.toolOptions;
      const prevOpts = prev.toolOptions;
      if (
        opts.wallMode !== prevOpts.wallMode ||
        opts.terrainMode !== prevOpts.terrainMode ||
        opts.groundMode !== prevOpts.groundMode
      ) {
        toolManager.reapplyActiveTool();
      }

      // 会写入存档的编辑器状态 → 标记未保存（读档期间 markDirty 自动忽略）
      if (
        state.wallHeight !== prev.wallHeight ||
        state.levels !== prev.levels ||
        state.level !== prev.level
      ) {
        useProjectStore.getState().markDirty();
      }

      // 环境整体与 2D / 分屏互斥，仅 3D 单视图挂载雨雪叠加
      const wantWeather = state.environmentEnabled && state.viewMode === '3d';
      if (wantWeather !== weatherActive) syncWeather(wantWeather);

      // 选中目标 / 楼层 / 模式 / 工具状态变化后刷新包围框
      selectionBox.update();
    });

    /* ---------- 界面 store 订阅：材质开关 ---------- */
    const unsubscribeUi = useUiStore.subscribe((state, prev) => {
      if (state.materialsEnabled !== prev.materialsEnabled) {
        manager.applyMaterialMode(state.materialsEnabled);
      }
    });

    /* ---------- 场景 store 订阅：任意场景改动 → 未保存（自动保存由 projectStore 防抖） ---------- */
    const buildingVisibilityKey = (list: readonly { id: number; level: number }[]): string =>
      list.map((b) => `${b.id}:${b.level}`).join(',');
    const unsubscribeScene = useSceneStore.subscribe((state, prev) => {
      useProjectStore.getState().markDirty();
      // 栏杆新增 / 重建 / 删除 / 读档后重新套用选中高亮
      if (state.railings !== prev.railings) applyRailingHighlight();
      // 古建新增 / 删除 / 读档 / 改层（不含改参数）后按楼层刷新显隐与幽灵态
      if (buildingVisibilityKey(state.buildings) !== buildingVisibilityKey(prev.buildings)) {
        applyLevelVisibility();
      }
      // 选中实体被编辑 / 删除 / 重建后重新贴合包围框
      selectionBox.update();
    });

    // 启动项目库：恢复上次项目（含崩溃副本）或为首个项目落盘
    void useProjectStore.getState().boot();

    return () => {
      manager.setFrameCallback?.(null);
      manager.setPointerDownInterceptor?.(null);
      window.removeEventListener('keydown', handleWalkKeys);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('pagehide', handlePageHide);
      walk?.dispose();
      unsubscribeScene();
      unsubscribeUi();
      unsubscribeEditor();
      weather?.dispose();
      weather = null;
      manager.attachWeather(null);
      toolManager.dispose();
      manager.setEventSink(null);
      bindHistoryScene(null);
      useSceneStore.getState().detach();
      selectionBox.dispose();
      manager.dispose();
    };
  }, []);

  const isPreview = mode === 'preview';
  const isWalk = mode === 'walk';

  return (
    <div className={`${styles.app} ${isPreview ? styles.preview : ''}`} data-mode={mode}>
      <div ref={stageRef} className={styles.stage} aria-label="场景视口">
        {/* 古建透明叠加层（阶段 1 方案 C）：buildings 来自 useSceneStore（进历史 / 存档） */}
        <BuildingOverlay buildings={buildings} />
      </div>
      {isPreview && (
        <div className={styles.previewExit} data-preview-exit>
          <span>预览模式 · 按 ESC 退出</span>
          <button type="button" onClick={() => setMode('edit')}>
            退出预览
          </button>
        </div>
      )}
      {isWalk && (
        <div className={styles.walkHud} data-walk-hud>
          <div className={styles.crosshair} data-walk-crosshair />
          {!walkLocked && (
            <div className={styles.walkTip} data-walk-tip>
              点击画布锁定鼠标
              <br />
              WASD 移动 · Shift 加速 · 可沿楼梯上下楼
              {environmentEnabled && oceanEnabled ? ' · 可下海' : ''} · ESC 退出
            </div>
          )}
          {walkLocked && interactPrompt !== null && (
            <div className={styles.interactTip} data-interact-tip>
              {interactPrompt}
            </div>
          )}
          {underwaterLakeLabel !== null && (
            <div className={styles.interactTip} data-pool-underwater>
              水下 · {underwaterLakeLabel}
            </div>
          )}
        </div>
      )}
      {!isPreview && (
        <>
          <Navbar />
          <ViewBar />
          <LevelPanel />
          <ToolDock />
          <CategoryPanel />
          <NaturePanel />
          <WallPanel />
          <TerrainPanel />
          <GroundPaintPanel />
          <RoofPanel />
          <Inspector />
          <CityPanel />
          <HintBar />
          {environmentEnabled && !envCollapsed && <EnvironmentPanel />}
        </>
      )}
      <Toast />
      <ContextMenu />
      <ConfirmDialog />
      <ProjectLibrary />
      <MissingFilesPrompt />
    </div>
  );
}
