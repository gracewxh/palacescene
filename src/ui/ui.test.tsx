// @vitest-environment jsdom
/**
 * 第 6 步 UI 验收测试：
 * - uiStore 纯逻辑
 * - jsdom 下真实挂载 <App />：编辑模式全 UI、预览模式隐藏编辑 UI、全部面板可折叠、
 *   分类浮层与工具子面板切换、Toast / 右键菜单 / 确认弹窗 / 项目库 / 城市场景面板。
 *
 * App 挂载时会向 SceneManager 要 WebGL 舞台；jsdom 没有 WebGL，这里用最小桩替换单例，
 * 让 getScene() 返回 null 走到 App 的「无场景」提前返回分支，界面照常渲染、不启动渲染循环。
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../App';
import { bindHistoryScene, pushHistory } from '../history/historyStore';
import { useProjectStore } from '../projects/projectStore';
import { createSceneHistoryAdapter, useSceneStore } from '../scene/sceneStore';
import { useEditorStore } from '../store/useEditorStore';
import { useUiStore } from './uiStore';
import { defaultCityTransform } from '../serializer/defaults';

const { fakeManager, fakeCalls } = vi.hoisted(() => {
  const noop = (): void => {};
  const calls: { viewModes: string[] } = { viewModes: [] };
  const manager = {
    mount: noop,
    dispose: noop,
    getScene: () => null,
    getCamera: () => null,
    getCanvas: () => null,
    getRenderer: () => null,
    getControls: () => null,
    setEventSink: noop,
    setOrbitEnabled: noop,
    applyFixedLighting: noop,
    applyMaterialMode: noop,
    isMaterialsEnabled: () => true,
    setViewMode: (mode: string) => {
      calls.viewModes.push(mode);
    },
    setCompassOptions: noop,
  };
  return { fakeManager: manager, fakeCalls: calls };
});

vi.mock('../scene/SceneManager', () => ({
  MAX_PIXEL_RATIO: 2,
  SceneManager: { getInstance: () => fakeManager },
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const editorInitial = useEditorStore.getState();
const uiInitial = useUiStore.getState();
const projectInitial = useProjectStore.getState();
const sceneInitialMeta = useSceneStore.getState().meta;

function resetStores(): void {
  useEditorStore.setState({
    levels: editorInitial.levels,
    level: editorInitial.level,
    wallHeight: editorInitial.wallHeight,
    tool: 'select',
    mode: 'edit',
    toolOptions: editorInitial.toolOptions,
    hint: '',
    cursor: 'default',
    selection: null,
    measure: null,
    viewMode: '3d',
    levelDisplayMode: 'ghost',
    environmentEnabled: editorInitial.environmentEnabled,
    envHour: 12,
  });
  useUiStore.setState({
    collapsed: { ...uiInitial.collapsed },
    activeCategory: null,
    buildStyle: 'modern',
    toast: null,
    contextMenu: null,
    confirmState: null,
    materialsEnabled: true,
    importedModels: { tree: [], grass: [], flower: [], item: [] },
    walkLocked: false,
    interactPrompt: null,
    envPanelPos: null,
  });
  useProjectStore.setState({
    open: projectInitial.open,
    booted: projectInitial.booted,
    hydrating: projectInitial.hydrating,
    saveState: projectInitial.saveState,
    savedAt: projectInitial.savedAt,
    currentId: projectInitial.currentId,
    projects: projectInitial.projects,
    search: projectInitial.search,
    renamingId: projectInitial.renamingId,
  });
  useSceneStore.setState({
    meta: { ...sceneInitialMeta },
    missingFiles: [],
    missingPromptVisible: false,
  });
}

describe('uiStore', () => {
  beforeEach(() => {
    resetStores();
  });
  afterEach(() => {
    resetStores();
  });

  it('面板折叠状态可独立切换与设置', () => {
    const ui = useUiStore.getState();
    expect(ui.collapsed.inspector).toBe(false);
    ui.toggleCollapsed('inspector');
    expect(useUiStore.getState().collapsed.inspector).toBe(true);
    expect(useUiStore.getState().collapsed.levels).toBe(false);
    ui.setCollapsed('inspector', false);
    expect(useUiStore.getState().collapsed.inspector).toBe(false);
  });

  it('分类浮层同一时间只保留一个，可传 null 收起', () => {
    const ui = useUiStore.getState();
    ui.setActiveCategory('build');
    expect(useUiStore.getState().activeCategory).toBe('build');
    ui.setActiveCategory('paint');
    expect(useUiStore.getState().activeCategory).toBe('paint');
    ui.setActiveCategory(null);
    expect(useUiStore.getState().activeCategory).toBeNull();
  });

  it('toast 自增 id 并只清理当前这一条', () => {
    const ui = useUiStore.getState();
    ui.showToast('第一条', 500);
    const first = useUiStore.getState().toast;
    expect(first).not.toBeNull();
    expect(first?.message).toBe('第一条');
    ui.showToast('第二条', 800);
    const second = useUiStore.getState().toast;
    expect(second?.id).toBe((first?.id ?? 0) + 1);
    ui.clearToast(first?.id ?? 0);
    expect(useUiStore.getState().toast?.message).toBe('第二条');
    ui.clearToast(second?.id ?? 0);
    expect(useUiStore.getState().toast).toBeNull();
  });

  it('右键菜单与确认弹窗 Promise 正常联动', async () => {
    const ui = useUiStore.getState();
    ui.openContextMenu(30, 40, [{ label: '删除', danger: true, onSelect: () => {} }]);
    expect(useUiStore.getState().contextMenu?.items[0].label).toBe('删除');
    ui.closeContextMenu();
    expect(useUiStore.getState().contextMenu).toBeNull();

    const pending = useUiStore.getState().requestConfirm({
      title: '删除项目',
      message: '确定删除吗？',
      confirmLabel: '删除',
      danger: true,
    });
    expect(useUiStore.getState().confirmState?.title).toBe('删除项目');
    useUiStore.getState().resolveConfirm(true);
    await expect(pending).resolves.toBe(true);
    expect(useUiStore.getState().confirmState).toBeNull();

    const cancelled = useUiStore.getState().requestConfirm({ title: 'T', message: 'M' });
    useUiStore.getState().resolveConfirm(false);
    await expect(cancelled).resolves.toBe(false);
  });

  it('材质开关与已导入模型去重', () => {
    const ui = useUiStore.getState();
    ui.setMaterialsEnabled(false);
    expect(useUiStore.getState().materialsEnabled).toBe(false);
    ui.addImportedModel('item', 'sofa.glb');
    ui.addImportedModel('item', 'sofa.glb');
    ui.addImportedModel('item', 'chair.glb');
    expect(useUiStore.getState().importedModels.item).toEqual(['sofa.glb', 'chair.glb']);
    expect(useUiStore.getState().importedModels.tree).toEqual([]);
  });
});

describe('App 界面装配（jsdom 真实挂载）', () => {
  const mounted: Array<{ container: HTMLDivElement; root: Root }> = [];

  function mountApp(): HTMLDivElement {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    act(() => {
      root.render(<App />);
    });
    mounted.push({ container, root });
    return container;
  }

  function click(element: Element | null): void {
    if (!(element instanceof HTMLElement)) throw new Error('要点击的元素不存在');
    act(() => {
      element.click();
    });
  }

  function byPanel(container: HTMLElement, id: string): Element | null {
    return container.querySelector(`[data-panel="${id}"]`);
  }

  beforeEach(() => {
    resetStores();
    fakeCalls.viewModes.length = 0;
    document.body.classList.remove('preview-mode');
    localStorage.clear();
  });

  afterEach(() => {
    while (mounted.length > 0) {
      const entry = mounted.pop();
      if (entry) {
        act(() => {
          entry.root.unmount();
        });
        entry.container.remove();
      }
    }
    bindHistoryScene(null);
    resetStores();
  });

  it('编辑模式渲染全部编辑面板与工具栏', () => {
    const container = mountApp();
    const text = container.textContent ?? '';

    expect(byPanel(container, 'levels')).not.toBeNull();
    expect(byPanel(container, 'inspector')).not.toBeNull();
    expect(container.querySelector('[aria-label="项目库"]')).not.toBeNull();
    expect(container.querySelector('[aria-label="项目名"]')).not.toBeNull();
    expect(container.querySelector('[aria-label="工具"]')).not.toBeNull();
    expect(container.querySelector('[aria-label="视图栏"]')).not.toBeNull();
    expect(container.querySelector('[data-hint]')).not.toBeNull();
    expect(text).toContain('检查器');
    expect(text).toContain('楼层');
    expect(text).toContain('右键拖动旋转视角');
    expect(text).toContain('未选择元素');
    expect(container.querySelector('[data-project-library]')).toBeNull();
    expect(container.querySelector('[data-preview-exit]')).toBeNull();
    expect(document.body.classList.contains('preview-mode')).toBe(false);
  });

  it('预览模式隐藏全部编辑 UI，只保留画布与退出入口', () => {
    const container = mountApp();
    act(() => {
      useEditorStore.setState({ mode: 'preview' });
    });

    expect(container.querySelector('[data-preview-exit]')).not.toBeNull();
    expect(container.querySelector('[aria-label="场景视口"]')).not.toBeNull();
    expect(container.querySelector('[data-mode="preview"]')).not.toBeNull();
    expect(document.body.classList.contains('preview-mode')).toBe(true);
    expect(container.textContent).toContain('预览模式 · 按 ESC 退出');
    expect(container.textContent).toContain('退出预览');

    for (const selector of [
      '[data-panel="levels"]',
      '[data-panel="inspector"]',
      '[aria-label="项目库"]',
      '[aria-label="工具"]',
      '[aria-label="视图栏"]',
      '[data-hint]',
    ]) {
      expect(container.querySelector(selector)).toBeNull();
    }

    // 点击退出按钮回到编辑模式，编辑 UI 恢复
    click(container.querySelector('[data-preview-exit] button'));
    expect(byPanel(container, 'inspector')).not.toBeNull();
    expect(container.querySelector('[data-hint]')).not.toBeNull();
    expect(container.querySelector('[data-preview-exit]')).toBeNull();
  });

  it('楼层 / 检查器面板点击标题可折叠并再次展开', () => {
    const container = mountApp();
    const levelsHead = container.querySelector('[data-panel-head="levels"]');
    const inspectorHead = container.querySelector('[data-panel-head="inspector"]');

    click(levelsHead);
    click(inspectorHead);

    expect(useUiStore.getState().collapsed.levels).toBe(true);
    expect(useUiStore.getState().collapsed.inspector).toBe(true);
    expect(container.textContent).not.toContain('+ 添加楼层');
    expect(container.textContent).not.toContain('未选择元素');
    expect(
      container.querySelector('[data-panel-head="levels"]')?.getAttribute('aria-expanded'),
    ).toBe('false');
    expect(container.querySelector('[aria-label="展开楼层"]')).not.toBeNull();
    expect(container.querySelector('[aria-label="展开检查器"]')).not.toBeNull();

    click(container.querySelector('[data-panel-head="levels"]'));
    click(container.querySelector('[data-panel-head="inspector"]'));
    expect(useUiStore.getState().collapsed.levels).toBe(false);
    expect(container.textContent).toContain('+ 添加楼层');
    expect(container.textContent).toContain('未选择元素');
  });

  it('工具子面板（建墙 / 地形 / 地面绘制 / 屋顶）随工具显示且可折叠', () => {
    const container = mountApp();

    act(() => {
      useEditorStore.setState({ tool: 'wall' });
    });
    expect(byPanel(container, 'wall')).not.toBeNull();
    expect(container.textContent).toContain('两点直墙');
    expect(container.textContent).toContain('吸附 Shift');
    expect(byPanel(container, 'terrain')).toBeNull();

    // 点击子面板标题折叠：内容消失、aria-expanded=false；再点恢复
    click(container.querySelector('[data-panel="wall"] button'));
    expect(useUiStore.getState().collapsed.wall).toBe(true);
    expect(container.textContent).not.toContain('两点直墙');
    expect(
      container.querySelector('[data-panel="wall"] button')?.getAttribute('aria-expanded'),
    ).toBe('false');
    click(container.querySelector('[data-panel="wall"] button'));
    expect(container.textContent).toContain('两点直墙');

    act(() => {
      useEditorStore.setState({ tool: 'terrain' });
    });
    expect(byPanel(container, 'terrain')).not.toBeNull();
    expect(container.textContent).toContain('地形模式');
    expect(container.textContent).toContain('抬高');
    click(container.querySelector('[data-panel="terrain"] button'));
    expect(useUiStore.getState().collapsed.terrain).toBe(true);
    expect(container.textContent).not.toContain('地形笔刷半径');
    expect(container.querySelector('[aria-label="地形笔刷半径"]')).toBeNull();

    act(() => {
      useEditorStore.setState({ tool: 'path_paint' });
    });
    expect(byPanel(container, 'ground')).not.toBeNull();
    expect(container.textContent).toContain('铺路');
    expect(container.textContent).toContain('基础地面贴图');
    expect(container.textContent).toContain('按住 Alt');
    click(container.querySelector('[data-panel="ground"] button'));
    expect(useUiStore.getState().collapsed.ground).toBe(true);
    expect(container.textContent).not.toContain('基础地面贴图');

    act(() => {
      useEditorStore.setState({ tool: 'roof' });
    });
    expect(byPanel(container, 'roof')).not.toBeNull();
    expect(container.textContent).toContain('硬山');
    expect(container.textContent).toContain('瓦面');
    expect(container.textContent).toContain('青瓦');
    click(container.querySelector('[data-panel="roof"] button'));
    expect(useUiStore.getState().collapsed.roof).toBe(true);
    expect(container.textContent).not.toContain('青瓦');
    click(container.querySelector('[data-panel="roof"] button'));
    expect(container.textContent).toContain('青瓦');

    act(() => {
      useEditorStore.setState({ tool: 'truss' });
    });
    expect(byPanel(container, 'roof')).not.toBeNull();
    expect(container.textContent).toContain('椽距');
    expect(container.textContent).toContain('柱梁 · 立柱');
    expect(container.textContent).not.toContain('瓦面');
  });

  it('工具坞点击分类切换分类浮层，再点同一分类收起', () => {
    const container = mountApp();

    click(container.querySelector('[data-category="build"]'));
    expect(useUiStore.getState().activeCategory).toBe('build');
    expect(container.querySelector('[data-category-panel="build"]')).not.toBeNull();
    expect(container.textContent).toContain('建墙');
    expect(container.textContent).toContain('屋架');

    click(container.querySelector('[data-category="items"]'));
    expect(container.querySelector('[data-cat="items"]')).not.toBeNull();
    expect(container.textContent).toContain('导入家具');
    expect(container.textContent).toContain('当前模型：');

    click(container.querySelector('[data-category="nature"]'));
    expect(container.querySelector('[data-cat="nature"]')).not.toBeNull();
    // 树 / 花 / 草的选项位于右侧下一级浮动菜单（与地形 / 建墙同构）
    click(container.querySelector('[data-category-panel="nature"] [data-tool="tree"]'));
    expect(useEditorStore.getState().tool).toBe('tree');
    expect(container.querySelector('[data-panel="nature-tree"]')).not.toBeNull();
    expect(container.textContent).toContain('默认小树');
    click(container.querySelector('[data-category-panel="nature"] [data-tool="grass"]'));
    expect(container.querySelector('[data-panel="nature-grass"]')).not.toBeNull();
    expect(container.textContent).toContain('内置草丛');
    click(container.querySelector('[data-category-panel="nature"] [data-tool="flower"]'));
    expect(container.querySelector('[data-panel="nature-flower"]')).not.toBeNull();
    expect(container.textContent).toContain('内置花朵');

    click(container.querySelector('[data-category="paint"]'));
    expect(container.querySelector('[data-cat="paint"]')).not.toBeNull();
    expect(container.textContent).toContain('当前笔刷：');
    expect(container.textContent).toContain('导入本地图片');
    expect(container.textContent).toContain('取色器');

    // 再次点击同一分类 → 收起浮层
    click(container.querySelector('[data-category="paint"]'));
    expect(useUiStore.getState().activeCategory).toBeNull();
    expect(container.querySelector('[data-category-panel]')).toBeNull();
  });

  it('分类浮层中点工具项会切换当前工具', () => {
    const container = mountApp();
    click(container.querySelector('[data-category="build"]'));
    const wallBtn = container.querySelector('[data-category-panel="build"] [data-tool="wall"]');
    click(wallBtn);
    expect(useEditorStore.getState().tool).toBe('wall');
    expect(byPanel(container, 'wall')).not.toBeNull();
  });

  it('切换分类时复位不属于新分类的工具，旧工具子面板不残留', () => {
    const container = mountApp();
    click(container.querySelector('[data-category="build"]'));
    click(container.querySelector('[data-category-panel="build"] [data-tool="terrain"]'));
    expect(useEditorStore.getState().tool).toBe('terrain');
    expect(byPanel(container, 'terrain')).not.toBeNull();

    // 复现：Build → 地形 → Nature，地形模式浮动菜单应消失
    click(container.querySelector('[data-category="nature"]'));
    expect(useUiStore.getState().activeCategory).toBe('nature');
    expect(useEditorStore.getState().tool).toBe('select');
    expect(byPanel(container, 'terrain')).toBeNull();
    expect(container.querySelector('[data-category-panel="nature"]')).not.toBeNull();

    click(container.querySelector('[data-category-panel="nature"] [data-tool="tree"]'));
    expect(byPanel(container, 'nature-tree')).not.toBeNull();

    // 切回 Build：自然子面板与树工具一并收起
    click(container.querySelector('[data-category="build"]'));
    expect(useEditorStore.getState().tool).toBe('select');
    expect(byPanel(container, 'nature-tree')).toBeNull();

    // Paint 分类仍自动进入涂刷工具
    click(container.querySelector('[data-category="paint"]'));
    expect(useEditorStore.getState().tool).toBe('paint');
  });

  it('Build 浮动菜单的分段控件在现代 / 古代建筑之间切换工具列表', () => {
    const container = mountApp();
    click(container.querySelector('[data-category="build"]'));
    const buildPanel = container.querySelector('[data-category-panel="build"]');
    const segmented = buildPanel?.querySelector('[aria-label="建筑体系"]');
    expect(segmented).not.toBeNull();
    expect(segmented?.getAttribute('data-build-style')).toBe('modern');
    expect(
      segmented?.querySelector('[data-build-style-option="modern"]')?.getAttribute('aria-pressed'),
    ).toBe('true');
    expect(buildPanel?.textContent).toContain('建墙');
    expect(buildPanel?.textContent).not.toContain('古建装修');

    // 选中现代工具后切到古代：工具复位、旧子面板消失，列表切换为古建工具
    click(buildPanel?.querySelector('[data-tool="wall"]') ?? null);
    expect(byPanel(container, 'wall')).not.toBeNull();
    click(segmented?.querySelector('[data-build-style-option="ancient"]') ?? null);
    expect(useUiStore.getState().buildStyle).toBe('ancient');
    expect(useEditorStore.getState().tool).toBe('select');
    expect(byPanel(container, 'wall')).toBeNull();
    expect(buildPanel?.textContent).toContain('古建装修');
    expect(buildPanel?.textContent).toContain('古建踏跺');
    expect(buildPanel?.textContent).not.toContain('建墙');
    // 场地工具两种体系共有
    expect(buildPanel?.textContent).toContain('地形');
    expect(buildPanel?.textContent).toContain('绘制地形');

    click(segmented?.querySelector('[data-build-style-option="modern"]') ?? null);
    expect(useUiStore.getState().buildStyle).toBe('modern');
    expect(buildPanel?.textContent).toContain('建墙');
    expect(buildPanel?.textContent).not.toContain('古建装修');
  });

  it('收起分类浮层（✕ / 再点同分类）不清空当前工具的子面板', () => {
    const container = mountApp();
    click(container.querySelector('[data-category="build"]'));
    click(container.querySelector('[data-category-panel="build"] [data-tool="terrain"]'));
    click(container.querySelector('[aria-label="关闭分类面板"]'));
    expect(useUiStore.getState().activeCategory).toBeNull();
    expect(useEditorStore.getState().tool).toBe('terrain');
    expect(byPanel(container, 'terrain')).not.toBeNull();
  });

  it('楼层面板可添加楼层、切换楼层', () => {
    const container = mountApp();
    const initialLevels = useEditorStore.getState().levels.length;
    const addBtn = Array.from(container.querySelectorAll('[data-panel="levels"] button')).find(
      (b) => (b.textContent ?? '').includes('添加楼层'),
    );
    click(addBtn ?? null);
    expect(useEditorStore.getState().levels.length).toBe(initialLevels + 1);
    const newLevel = useEditorStore.getState().levels[initialLevels];
    expect(useEditorStore.getState().level).toBe(newLevel.id);
    const levelBtn = container.querySelector(`[data-level="${newLevel.id}"]`);
    expect(levelBtn?.getAttribute('aria-pressed')).toBe('true');
  });

  it('楼层面板可删除当前楼层：空层直接删，仅剩一层时按钮禁用', () => {
    const container = mountApp();
    const delBtn = container.querySelector('[data-action="delete-level"]') as HTMLButtonElement;
    expect(delBtn).not.toBeNull();
    expect(delBtn.disabled).toBe(false);
    click(delBtn);
    expect(useEditorStore.getState().levels).toEqual([{ id: 1, name: '1 层' }]);
    expect(useEditorStore.getState().level).toBe(1);
    expect(container.querySelector('[data-action="delete-level"]')?.hasAttribute('disabled')).toBe(
      true,
    );
  });

  it('删除有内容的楼层先确认，再移除该层实体并顺移更高层，且可撤销', async () => {
    const container = mountApp();
    act(() => {
      bindHistoryScene(createSceneHistoryAdapter());
      useEditorStore.getState().setLevels([
        { id: 1, name: '1 层' },
        { id: 2, name: '2 层' },
        { id: 3, name: '3 层' },
      ]);
      useEditorStore.getState().setLevel(2);
      useSceneStore.getState().addWallChain([{ x: 0, z: 0 }, { x: 2, z: 0 }], false);
      useEditorStore.getState().setLevel(3);
      useSceneStore.getState().addWallChain([{ x: 0, z: 0 }, { x: 4, z: 0 }], false);
      useEditorStore.getState().setLevel(2);
      pushHistory('布置楼层');
    });
    expect(useSceneStore.getState().walls.map((w) => w.level)).toEqual([2, 3]);

    click(container.querySelector('[data-action="delete-level"]'));
    expect(container.querySelector('[data-confirm-dialog]')?.textContent).toContain('删除 2 层');
    expect(container.querySelector('[data-confirm-dialog]')?.textContent).toContain('1 个对象');
    // 取消不删除
    click(container.querySelector('[data-confirm="cancel"]'));
    expect(useEditorStore.getState().levels).toHaveLength(3);

    click(container.querySelector('[data-action="delete-level"]'));
    await act(async () => {
      (container.querySelector('[data-confirm="ok"]') as HTMLButtonElement).click();
      await Promise.resolve();
    });

    expect(useEditorStore.getState().levels).toEqual([
      { id: 1, name: '1 层' },
      { id: 2, name: '2 层' },
    ]);
    expect(useEditorStore.getState().level).toBe(1);
    expect(useSceneStore.getState().walls.map((w) => w.level)).toEqual([2]);
    expect(useUiStore.getState().toast?.message).toContain('已删除 2 层');

    // 一步撤销恢复被删楼层与实体
    click(container.querySelector('[aria-label="撤销"]'));
    expect(useEditorStore.getState().levels).toHaveLength(3);
    expect(useSceneStore.getState().walls.map((w) => w.level)).toEqual([2, 3]);
  });

  it('Toast / 右键菜单 / 确认弹窗按 store 状态渲染，点击确定可回传', async () => {
    const container = mountApp();
    act(() => {
      useUiStore.getState().showToast('已保存');
      useUiStore
        .getState()
        .openContextMenu(10, 10, [{ label: '删除墙', danger: true, onSelect: () => {} }]);
    });
    expect(container.textContent).toContain('已保存');
    expect(container.querySelector('[role="menu"][data-context-menu]')).not.toBeNull();
    expect(container.textContent).toContain('删除墙');

    let pending: Promise<boolean> = Promise.resolve(false);
    act(() => {
      pending = useUiStore.getState().requestConfirm({
        title: '删除项目',
        message: '确定删除「测试」吗？',
        confirmLabel: '删除',
        danger: true,
      });
    });
    expect(container.querySelector('[data-confirm-dialog]')).not.toBeNull();
    expect(container.textContent).toContain('确定删除「测试」吗？');

    // 点击取消 → Promise 解析为 false，弹窗消失
    click(container.querySelector('[data-confirm="cancel"]'));
    await expect(pending).resolves.toBe(false);
    expect(container.querySelector('[data-confirm-dialog]')).toBeNull();
  });

  it('城市场景面板仅在导入城市后渲染，可折叠', () => {
    const container = mountApp();
    expect(byPanel(container, 'city')).toBeNull();

    const meta = useSceneStore.getState().meta;
    act(() => {
      useSceneStore.setState({
        meta: {
          ...meta,
          city: { fileName: 'city.glb', transform: defaultCityTransform() },
        },
      });
    });
    expect(byPanel(container, 'city')).not.toBeNull();
    expect(container.textContent).toContain('city.glb');
    expect(container.textContent).toContain('重置变换');
    expect(container.textContent).toContain('移除城市');

    click(container.querySelector('[data-panel-head="city"]'));
    expect(useUiStore.getState().collapsed.city).toBe(true);
    expect(container.querySelector('[aria-label="展开城市场景"]')).not.toBeNull();
    expect(container.textContent).not.toContain('重置变换');
  });

  it('不再渲染 24 小时环境光照面板', () => {
    const container = mountApp();
    expect(container.querySelector('[data-panel="env"]')).toBeNull();
    expect(container.textContent).not.toContain('环境光照');
  });

  it('视图栏点击切换材质开关并提示', () => {
    const container = mountApp();
    const materialBtn = container.querySelector('[data-action="toggle-material"]');
    expect(useUiStore.getState().materialsEnabled).toBe(true);
    click(materialBtn);
    expect(useUiStore.getState().materialsEnabled).toBe(false);
    expect(container.querySelector('[data-action="toggle-material"]')?.textContent).toBe('素模');
    expect(container.textContent).toContain('已切换为素模');
  });

  it('项目库：卡片网格、计数、搜索过滤、打开与关闭', () => {
    const now = Date.now();
    const projects = [
      { id: 'p1', name: '小木屋', createdAt: now, updatedAt: now, thumbnail: null },
      { id: 'p2', name: '厨房改造', createdAt: now, updatedAt: now - 1000, thumbnail: null },
    ];
    const container = mountApp();
    act(() => {
      useProjectStore.setState({ open: true, projects, currentId: 'p1' });
    });

    expect(container.querySelector('[data-project-library]')).not.toBeNull();
    expect(container.querySelector('[data-lib-count]')?.textContent).toBe('共 2 个项目');
    expect(container.querySelectorAll('[data-project-id]').length).toBe(2);
    expect(container.textContent).toContain('当前项目');

    // 搜索过滤
    act(() => {
      useProjectStore.setState({ search: '厨房' });
    });
    expect(container.querySelectorAll('[data-project-id]').length).toBe(1);
    expect(container.querySelector('[data-project-id="p2"]')).not.toBeNull();

    // 无匹配时的空态
    act(() => {
      useProjectStore.setState({ search: '不存在的项目' });
    });
    expect(container.querySelector('[data-lib-empty]')?.textContent).toContain(
      '没有找到匹配「不存在的项目」的项目',
    );

    // 返回编辑器关闭项目库
    act(() => {
      useProjectStore.setState({ search: '' });
    });
    const backBtn = Array.from(container.querySelectorAll('[data-project-library] button')).find(
      (b) => (b.textContent ?? '').trim() === '返回编辑器',
    );
    click(backBtn ?? null);
    expect(useProjectStore.getState().open).toBe(false);
    expect(container.querySelector('[data-project-library]')).toBeNull();
  });

  it('项目库：删除按钮弹出确认弹窗，确认后移除项目', async () => {
    const now = Date.now();
    const projects = [
      { id: 'p1', name: '小木屋', createdAt: now, updatedAt: now, thumbnail: null },
    ];
    const container = mountApp();
    act(() => {
      useProjectStore.setState({ open: true, projects, currentId: null });
    });

    const deleteBtn = container.querySelector('[aria-label="删除 小木屋"]');
    click(deleteBtn);
    expect(container.querySelector('[data-confirm-dialog]')).not.toBeNull();
    expect(container.textContent).toContain('确定删除「小木屋」吗？删除后无法恢复。');

    const okBtn = container.querySelector('[data-confirm="ok"]');
    await act(async () => {
      if (okBtn instanceof HTMLElement) okBtn.click();
      await Promise.resolve();
    });
    await vi.waitFor(() => {
      expect(useProjectStore.getState().projects).toEqual([]);
    });
    expect(container.querySelector('[data-project-id]')).toBeNull();
    expect(container.querySelector('[data-lib-empty]')?.textContent).toContain(
      '还没有项目，点右上角「新建项目」开始',
    );
  });

  it('项目库：重命名按钮进入内联编辑，Esc 取消', () => {
    const now = Date.now();
    const projects = [
      { id: 'p1', name: '小木屋', createdAt: now, updatedAt: now, thumbnail: null },
    ];
    const container = mountApp();
    act(() => {
      useProjectStore.setState({ open: true, projects, currentId: null });
    });

    click(container.querySelector('[aria-label="重命名 小木屋"]'));
    const renameInput = container.querySelector('input[aria-label="新项目名"]');
    expect(renameInput).not.toBeNull();
    expect(renameInput instanceof HTMLInputElement ? renameInput.value : '').toBe('小木屋');

    if (renameInput instanceof HTMLInputElement) {
      act(() => {
        renameInput.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
        );
      });
    }
    expect(useProjectStore.getState().renamingId).toBeNull();
    expect(container.querySelector('input[aria-label="新项目名"]')).toBeNull();
  });

  it('历史提交后撤销按钮变可用并带动作名，撤销后重做可用', () => {
    const container = mountApp();
    expect(container.querySelector('[aria-label="撤销"]')?.hasAttribute('disabled')).toBe(true);
    expect(container.querySelector('[aria-label="重做"]')?.hasAttribute('disabled')).toBe(true);

    // 绑定场景历史适配器 → 改项目名 → 提交一步历史
    act(() => {
      bindHistoryScene(createSceneHistoryAdapter());
    });
    act(() => {
      useSceneStore.getState().setTitle('历史测试项目');
      pushHistory('修改标题');
    });

    const undoBtn = container.querySelector('[aria-label="撤销"]');
    expect(undoBtn?.hasAttribute('disabled')).toBe(false);
    expect(undoBtn?.getAttribute('title')).toContain('修改标题');
    expect(container.querySelector('[aria-label="重做"]')?.hasAttribute('disabled')).toBe(true);

    // 点击撤销：标题回到原值，重做按钮变为可用
    click(undoBtn);
    expect(useSceneStore.getState().meta.title).not.toBe('历史测试项目');
    expect(container.querySelector('[aria-label="撤销"]')?.hasAttribute('disabled')).toBe(true);
    expect(container.querySelector('[aria-label="重做"]')?.hasAttribute('disabled')).toBe(false);
    expect(container.querySelector('[aria-label="重做"]')?.getAttribute('title')).toContain(
      '修改标题',
    );
  });

  it('漫游按钮切到漫游模式：显示准星 / 操作提示，锁定后切换为门窗交互提示；保存时间显示 HH:MM', () => {
    const container = mountApp();
    expect(container.querySelector('[data-walk-hud]')).toBeNull();
    expect(container.querySelector('[data-save-state]')?.textContent).toBe('已保存');

    click(container.querySelector('button[data-mode="walk"]'));
    expect(useEditorStore.getState().mode).toBe('walk');
    expect(container.querySelector('[data-walk-hud]')).not.toBeNull();
    expect(container.querySelector('[data-walk-crosshair]')).not.toBeNull();
    const tip = container.querySelector('[data-walk-tip]');
    expect(tip?.textContent).toContain('点击画布锁定鼠标');
    expect(tip?.textContent).toContain('WASD 移动');
    expect(tip?.textContent).toContain('ESC 退出');
    expect(container.querySelector('[data-interact-tip]')).toBeNull();

    // 鼠标已锁定（walkLocked）+ 准星指向门窗（interactPrompt）
    act(() => {
      useUiStore.getState().setWalkLocked(true);
    });
    expect(container.querySelector('[data-walk-tip]')).toBeNull();
    expect(container.querySelector('[data-interact-tip]')).toBeNull();
    act(() => {
      useUiStore.getState().setInteractPrompt('按 E 开/关窗');
    });
    expect(container.querySelector('[data-interact-tip]')?.textContent).toBe('按 E 开/关窗');

    // 再次点击漫游按钮退出
    click(container.querySelector('button[data-mode="walk"]'));
    expect(useEditorStore.getState().mode).toBe('edit');
    expect(container.querySelector('[data-walk-hud]')).toBeNull();

    // 保存状态：saved 时带具体时分；其它状态显示状态文案
    act(() => {
      useProjectStore.setState({
        saveState: 'saved',
        savedAt: new Date(2026, 2, 15, 9, 7, 0).getTime(),
      });
    });
    expect(container.querySelector('[data-save-state]')?.textContent).toBe('已保存 09:07');
    act(() => {
      useProjectStore.setState({ saveState: 'dirty' });
    });
    expect(container.querySelector('[data-save-state]')?.textContent).toBe('未保存');
  });

  it('视图栏：3D / 2D / 分屏切换并通知场景管理器，楼层显示模式切换', () => {
    const container = mountApp();
    expect(container.querySelector('[data-view="3d"]')?.getAttribute('aria-pressed')).toBe('true');

    click(container.querySelector('[data-view="2d"]'));
    expect(useEditorStore.getState().viewMode).toBe('2d');
    expect(container.querySelector('[data-view="2d"]')?.getAttribute('aria-pressed')).toBe('true');
    expect(fakeCalls.viewModes).toEqual(['2d']);

    click(container.querySelector('[data-view="split"]'));
    expect(useEditorStore.getState().viewMode).toBe('split');
    expect(fakeCalls.viewModes).toEqual(['2d', 'split']);
    expect(container.querySelector('[data-view="split"]')?.getAttribute('title')).toContain(
      '分屏视图',
    );

    click(container.querySelector('[data-view="3d"]'));
    expect(useEditorStore.getState().viewMode).toBe('3d');
    expect(fakeCalls.viewModes).toEqual(['2d', 'split', '3d']);

    click(container.querySelector('[data-level-mode="section"]'));
    expect(useEditorStore.getState().levelDisplayMode).toBe('section');
    click(container.querySelector('[data-level-mode="only"]'));
    expect(useEditorStore.getState().levelDisplayMode).toBe('only');
    click(container.querySelector('[data-level-mode="ghost"]'));
    expect(useEditorStore.getState().levelDisplayMode).toBe('ghost');
  });

  it('缺失本地模型浮层：展示缺失清单，点「暂不恢复」关闭浮层但保留清单', () => {
    const container = mountApp();
    expect(container.querySelector('[data-missing-prompt]')).toBeNull();

    act(() => {
      useSceneStore.setState({ missingFiles: ['松树.glb', '花.glb'], missingPromptVisible: true });
    });
    const prompt = container.querySelector('[data-missing-prompt]');
    expect(prompt).not.toBeNull();
    expect(container.querySelector('[data-missing-text]')?.textContent).toContain(
      '当前场景包含 2 个缺失的本地模型（树 / 草 / 花 / 家具 / 城市）：',
    );
    expect(container.querySelector('[data-missing-text]')?.textContent).toContain('松树.glb');
    expect(container.querySelector('[data-missing-text]')?.textContent).toContain('花.glb');
    expect(container.querySelector('[data-missing-text]')?.textContent).toContain(
      '浏览器无法自动读取它们，请手动选择或暂用占位符。',
    );
    expect(container.querySelector('[data-missing-resolve]')?.textContent).toBe('选择文件恢复');
    const fileInput = container.querySelector('input[aria-label="选择缺失的本地模型文件"]');
    expect(fileInput?.getAttribute('type')).toBe('file');
    expect(fileInput?.hasAttribute('multiple')).toBe(true);

    click(container.querySelector('[data-missing-ignore]'));
    expect(useSceneStore.getState().missingPromptVisible).toBe(false);
    expect(container.querySelector('[data-missing-prompt]')).toBeNull();
    expect(useSceneStore.getState().missingFiles).toEqual(['松树.glb', '花.glb']);
  });

  it('城市场景面板：缺失标记、重置 / 移除提示、漫游与预览时隐藏', () => {
    const container = mountApp();
    const meta = useSceneStore.getState().meta;
    act(() => {
      useSceneStore.setState({
        meta: { ...meta, city: { fileName: 'city.glb', transform: defaultCityTransform() } },
      });
    });
    expect(byPanel(container, 'city')?.textContent).toContain('city.glb（缺失）');

    const findButton = (label: string): Element | null =>
      Array.from(container.querySelectorAll('[data-panel="city"] button')).find(
        (b) => (b.textContent ?? '').trim() === label,
      ) ?? null;

    click(findButton('重置变换'));
    expect(useUiStore.getState().toast?.message).toBe('城市场景已回到导入时的状态');

    // 预览模式隐藏（且 body 带 preview-mode）
    act(() => {
      useEditorStore.setState({ mode: 'preview' });
    });
    expect(byPanel(container, 'city')).toBeNull();
    act(() => {
      useEditorStore.setState({ mode: 'edit' });
    });
    expect(byPanel(container, 'city')).not.toBeNull();

    // 漫游模式隐藏
    act(() => {
      useEditorStore.setState({ mode: 'walk' });
    });
    expect(byPanel(container, 'city')).toBeNull();
    act(() => {
      useEditorStore.setState({ mode: 'edit' });
    });

    click(findButton('移除城市'));
    expect(useUiStore.getState().toast?.message).toBe('城市场景已移除');
    expect(byPanel(container, 'city')).toBeNull();
  });

  it('项目库卡片：meta 显示层 / 墙 / 对象统计与体积，含「复制」操作', () => {
    const now = Date.now();
    const projects = [
      {
        id: 'p1',
        name: '小木屋',
        createdAt: now,
        updatedAt: now,
        thumbnail: null,
        stats: { walls: 4, rooms: 0, floors: 2, placed: 3 },
        size: 2048,
      },
    ];
    const container = mountApp();
    act(() => {
      useProjectStore.setState({ open: true, projects, currentId: null });
    });
    const card = container.querySelector('[data-project-id="p1"]');
    expect(card?.textContent).toContain('刚刚 · 2 层 · 4 段墙 · 3 个对象 · 2 KB');
    const copyBtn = container.querySelector('[aria-label="复制 小木屋"]');
    expect(copyBtn).not.toBeNull();
    expect(copyBtn?.getAttribute('title')).toBe('复制项目（副本）');
    // 卡片操作一排：重命名 / 复制 / 导出 / 删除
    expect(container.querySelector('[aria-label="重命名 小木屋"]')).not.toBeNull();
    expect(container.querySelector('[aria-label="导出 小木屋"]')).not.toBeNull();
    expect(container.querySelector('[aria-label="删除 小木屋"]')).not.toBeNull();
  });

  it('设置菜单列出项目库 / 导出 / 导入 / 导出模型 / 导入城市场景', () => {
    const container = mountApp();
    click(container.querySelector('[aria-label="设置"]'));
    const menu = container.querySelector('[role="menu"][aria-label="设置菜单"]');
    expect(menu).not.toBeNull();
    const labels = Array.from(menu?.querySelectorAll('[role="menuitem"]') ?? []).map((b) =>
      (b.textContent ?? '').trim(),
    );
    expect(labels).toEqual([
      '项目库…',
      '导出项目文件（.json）',
      '从文件导入项目（.json）',
      '导出模型（.glb）',
      '导入城市场景（.glb）',
    ]);
  });

  it('环境面板与环境层解耦：✕ 仅收面板、退出才关环境，视图栏按钮唤回面板', () => {
    const container = mountApp();
    const envToggle = container.querySelector('[data-action="toggle-environment"]');
    click(envToggle);
    expect(useEditorStore.getState().environmentEnabled).toBe(true);
    expect(byPanel(container, 'environment')).not.toBeNull();

    // ✕ 只收起面板，环境层继续生效
    click(container.querySelector('[data-env-close]'));
    expect(byPanel(container, 'environment')).toBeNull();
    expect(useEditorStore.getState().environmentEnabled).toBe(true);

    // 再点视图栏「环境」唤回面板，不会误关环境效果
    click(envToggle);
    expect(byPanel(container, 'environment')).not.toBeNull();
    expect(useEditorStore.getState().environmentEnabled).toBe(true);

    // 面板「退出」才真正关闭环境层
    click(container.querySelector('[data-env-exit]'));
    expect(byPanel(container, 'environment')).toBeNull();
    expect(useEditorStore.getState().environmentEnabled).toBe(false);
    expect(useUiStore.getState().collapsed.env).toBe(false);

    // 视图栏重新开启环境时面板一定展示
    click(envToggle);
    expect(byPanel(container, 'environment')).not.toBeNull();
    expect(useUiStore.getState().collapsed.env).toBe(false);
  });

  it('环境面板标题栏左键拖拽移动并记忆位置，双击复位', () => {
    const container = mountApp();
    click(container.querySelector('[data-action="toggle-environment"]'));
    const head = container.querySelector('[data-env-drag-handle]');
    const panel = byPanel(container, 'environment');
    if (!(head instanceof HTMLElement) || !(panel instanceof HTMLElement)) {
      throw new Error('环境面板标题栏未渲染');
    }
    const pointer = (type: string, target: EventTarget, x: number, y: number): void => {
      const evt = new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        clientX: x,
        clientY: y,
        button: 0,
      });
      Object.defineProperty(evt, 'pointerId', { value: 1 });
      act(() => {
        target.dispatchEvent(evt);
      });
    };
    pointer('pointerdown', head, 100, 120);
    pointer('pointermove', window, 240, 180);
    pointer('pointerup', window, 240, 180);
    expect(useUiStore.getState().envPanelPos).toEqual({ x: 140, y: 60 });
    expect(panel.style.left).toBe('140px');
    expect(panel.style.top).toBe('60px');
    expect(panel.style.right).toBe('auto');
    expect(localStorage.getItem('palacescene.envPanelPos')).toBe('{"x":140,"y":60}');

    // 双击标题栏复位到默认右上角并清除记忆
    act(() => {
      head.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    });
    expect(useUiStore.getState().envPanelPos).toBeNull();
    expect(panel.style.left).toBe('');
    expect(localStorage.getItem('palacescene.envPanelPos')).toBeNull();
  });
});
