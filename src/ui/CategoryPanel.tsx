/**
 * 分类浮层：Build / Items / Nature / Paint 四类内容。
 * - Build：10 个建造 / 地形工具；
 * - Items：家具放置 + 导入本地 .glb 模型 + 已导入模型列表；
 * - Nature：树 / 花 / 草工具入口（选项在右侧下一级浮动菜单 NaturePanel 中）；
 * - Paint：颜色色块 / 材质预设 / 取色器 / 本地图片贴图 / 已导入贴图列表 / 当前笔刷。
 */
import { useRef, useState, type ChangeEvent } from 'react';
import styles from './CategoryPanel.module.css';
import {
  BUILD_STYLE_OPTIONS,
  BUILD_STYLE_TOOLS,
  NATURE_TOOL_ITEMS,
  PAINT_COLOR_SWATCHES,
  numberToHex,
  type CategoryToolItem,
} from './labels';
import { useEditorStore } from '../store/useEditorStore';
import { useSceneStore } from '../scene/sceneStore';
import { useUiStore } from './uiStore';
import { importGlbModel } from './modelImport';
import { readImageDataUrl } from './files';
import {
  PAINT_CUSTOM_PREFIX,
  PAINT_PRESETS,
  formatColorSpec,
  makeCustomTextureId,
  paintPresetById,
  parseColorSpec,
  parsePaintSpec,
} from '../tools/paintSpecs';
import type { ToolName } from '../types';
import { useRiverSculptStore } from '../river/sculptSession';

const CATEGORY_TITLES = {
  build: 'Build',
  items: 'Items',
  nature: 'Nature',
  paint: 'Paint',
} as const;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function nextTextureSeq(ids: readonly string[]): number {
  let max = 0;
  for (const id of ids) {
    const m = /^tex(\d+)$/.exec(id);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return max + 1;
}

export default function CategoryPanel(): JSX.Element | null {
  const activeCategory = useUiStore((state) => state.activeCategory);
  const setActiveCategory = useUiStore((state) => state.setActiveCategory);
  const buildStyle = useUiStore((state) => state.buildStyle);
  const setBuildStyle = useUiStore((state) => state.setBuildStyle);
  const showToast = useUiStore((state) => state.showToast);
  const importedModels = useUiStore((state) => state.importedModels);
  const tool = useEditorStore((state) => state.tool);
  const options = useEditorStore((state) => state.toolOptions);
  const customTextures = useSceneStore((state) => state.meta.customTextures);
  const sculptActive = useRiverSculptStore((state) => state.active);
  const sculptKind = useRiverSculptStore((state) => state.kind);

  const modelInputRef = useRef<HTMLInputElement>(null);
  const paintInputRef = useRef<HTMLInputElement>(null);
  const [toolQuery, setToolQuery] = useState('');

  if (activeCategory === null) return null;

  const pickTool = (id: ToolName): void => {
    if (id === 'river' || id === 'pool') {
      // 河流 / 人工湖入口都自动切到地形下压笔刷，由用户雕出真实高度场后再铺岸带与水面
      const ed = useEditorStore.getState();
      ed.setToolOptions({
        terrainMode: 'lower',
        terrainRadius: id === 'pool' ? 8 : 6,
        terrainStrength: 0.35,
      });
      ed.setTool('terrain');
      useRiverSculptStore.getState().start(undefined, id);
      showToast(id === 'pool'
        ? '已进入湖泊雕刻：按住左键下压挖出湖盆，完成后点右侧「完成湖泊」'
        : '已进入河流雕刻：按住左键下压挖出河道，完成后点右侧「完成河流」');
      return;
    }
    useEditorStore.getState().setTool(id);
  };

  const handleModelFile = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      await importGlbModel(file, 'item');
      showToast(`已导入模型「${file.name}」`);
    } catch (error) {
      showToast(`模型导入失败：${errorMessage(error)}`);
    }
  };

  const handlePickModel = (fileName: string): void => {
    useEditorStore.getState().setToolOptions({ itemModel: fileName });
    useEditorStore.getState().setTool('item');
  };

  const handlePaintImage = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      const data = await readImageDataUrl(file);
      const textures = useSceneStore.getState().meta.customTextures;
      const id = makeCustomTextureId(nextTextureSeq(textures.map((t) => t.id)));
      useSceneStore.getState().addCustomTexture({ id, name: file.name, data });
      const ed = useEditorStore.getState();
      ed.setToolOptions({ paintSpec: `${PAINT_CUSTOM_PREFIX}${id}` });
      ed.setTool('paint');
      showToast(`已导入贴图「${file.name}」`);
    } catch (error) {
      showToast(`贴图导入失败：${errorMessage(error)}`);
    }
  };

  const setPaintSpec = (spec: string): void => {
    const ed = useEditorStore.getState();
    ed.setToolOptions({ paintSpec: spec });
    ed.setTool('paint');
  };

  const handleTogglePick = (): void => {
    const ed = useEditorStore.getState();
    const next = !ed.toolOptions.paintPickMode;
    ed.setToolOptions({ paintSpec: ed.toolOptions.paintSpec, paintPickMode: next });
    ed.setTool('paint');
    showToast(next ? '取色器：点击场景中已上色的墙面 / 地面取样' : '已退出取色器');
  };

  const handleDeleteTexture = (id: string): void => {
    const scene = useSceneStore.getState();
    scene.removeCustomTexture(id);
    const ed = useEditorStore.getState();
    if (ed.toolOptions.paintSpec === `${PAINT_CUSTOM_PREFIX}${id}`) {
      ed.setToolOptions({ paintSpec: 'plaster' });
    }
    showToast('已删除贴图');
  };

  const toolItemClass = (id: ToolName, extra: string): string =>
    tool === id || (sculptActive && sculptKind === id)
      ? `${extra} ${styles.toolItemActive}` : extra;

  /* ---------- 当前笔刷显示 ---------- */
  const parsed = parsePaintSpec(options.paintSpec, customTextures);
  const customId = options.paintSpec.startsWith(PAINT_CUSTOM_PREFIX)
    ? options.paintSpec.slice(PAINT_CUSTOM_PREFIX.length)
    : null;
  const currentCustom = customId
    ? (customTextures.find((tex) => tex.id === customId) ?? null)
    : null;
  let brushName = '红砖';
  if (parsed?.kind === 'custom') brushName = currentCustom?.name ?? '自定义贴图';
  else if (parsed?.kind === 'preset')
    brushName = paintPresetById(parsed.spec)?.label ?? parsed.spec;
  else if (parsed?.kind === 'color') brushName = parsed.spec.toUpperCase();
  else brushName = '未选择';

  const colorValue = numberToHex(parseColorSpec(options.paintSpec) ?? 0xdedbd3) ?? '#dedbd3';
  const isColorSpec = (hex: string): boolean => options.paintSpec === formatColorSpec(hex);

  const renderToolList = (items: readonly CategoryToolItem[]): JSX.Element => {
    const query = toolQuery.trim().toLowerCase();
    const matched = query
      ? items.filter((item) =>
          `${item.label} ${item.en} ${item.title}`.toLowerCase().includes(query),
        )
      : items;
    if (matched.length === 0) return <div className={styles.emptyHint}>没有匹配的工具</div>;
    return (
      <div className={styles.modeList}>
        {matched.map((item) => (
          <button
            key={item.tool}
            type="button"
            className={toolItemClass(item.tool, styles.toolItem)}
            data-tool={item.tool}
            title={item.title}
            aria-pressed={tool === item.tool}
            onClick={() => pickTool(item.tool)}
          >
            {item.label} <small>{item.en}</small>
          </button>
        ))}
      </div>
    );
  };

  const renderModelChips = (): JSX.Element | null => {
    const list = importedModels.item;
    if (list.length === 0) return null;
    return (
      <div className={styles.chipList} aria-label="已导入模型">
        {list.map((name) => (
          <button
            key={name}
            type="button"
            className={`${styles.chip} ${options.itemModel === name ? styles.chipActive : ''}`}
            title={`使用「${name}」`}
            onClick={() => handlePickModel(name)}
          >
            {name}
          </button>
        ))}
      </div>
    );
  };

  return (
    <div
      className={styles.categoryPanel}
      data-category-panel={activeCategory}
      aria-label="分类面板"
    >
      <div className={styles.panelHeader}>
        <span className={styles.panelTitle}>{CATEGORY_TITLES[activeCategory]}</span>
        <button
          type="button"
          className={styles.closeBtn}
          aria-label="关闭分类面板"
          title="关闭分类面板"
          onClick={() => setActiveCategory(null)}
        >
          ✕
        </button>
      </div>
      <div className={styles.searchWrap}>
        <input
          type="search"
          className={styles.searchInput}
          aria-label="搜索工具"
          placeholder="搜索工具…"
          value={toolQuery}
          onChange={(event) => setToolQuery(event.target.value)}
        />
      </div>
      <div className={styles.panelBody}>
      {activeCategory === 'build' && (
        <div data-cat="build">
          <div className={styles.segmented} role="group" aria-label="建筑体系" data-build-style={buildStyle}>
            {BUILD_STYLE_OPTIONS.map((option) => {
              const selected = buildStyle === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  className={`${styles.segmentBtn} ${selected ? styles.segmentBtnActive : ''}`}
                  data-build-style-option={option.value}
                  title={option.title}
                  aria-pressed={selected}
                  onClick={() => setBuildStyle(option.value)}
                >
                  {option.value === 'modern' ? (
                    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true">
                      <path d="M2.5 14V3.5h7V14M9.5 7h4v7M2 14h12" />
                      <path d="M4.5 5.5h1M4.5 8h1M4.5 10.5h1M7 5.5h1M7 8h1M7 10.5h1M11 9h1M11 11h1" />
                    </svg>
                  ) : (
                    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true">
                      <path d="M1.5 7.5L8 3l6.5 4.5M3 7.5v6.5h10V7.5M1 7.5h14" />
                      <path d="M6.5 14V9.5h3V14" />
                    </svg>
                  )}
                  <span>{option.label}</span>
                </button>
              );
            })}
          </div>
          <div className={styles.miniTitle}>
            {buildStyle === 'modern' ? '现代建造工具' : '古代建造工具'}
          </div>
          {renderToolList(BUILD_STYLE_TOOLS[buildStyle])}
        </div>
      )}

      {activeCategory === 'items' && (
        <div data-cat="items">
          <div className={styles.miniTitle}>家具工具</div>
          {renderToolList([
            { tool: 'item', label: '放置家具', en: 'Place', title: '选中后点地面放置家具' },
          ])}
          <div className={styles.sourceBlock}>
            <button
              type="button"
              className={styles.uploadBtn}
              title="导入本地 .glb 家具模型"
              onClick={() => modelInputRef.current?.click()}
            >
              ⬆ 导入家具 <small>.glb</small>
            </button>
            {renderModelChips()}
            <div className={styles.itemTip}>
              选中后点地面放置 · <b>R</b> 旋转 · Del 删除
            </div>
            <div className={styles.modelName} title="当前使用的家具模型">
              当前模型：{options.itemModel}
            </div>
          </div>
        </div>
      )}

      {activeCategory === 'nature' && (
        <div data-cat="nature">
          <div className={styles.miniTitle}>自然工具</div>
          {renderToolList(NATURE_TOOL_ITEMS)}
          <div className={styles.itemTip}>选中「树 / 花 / 草」后，在右侧浮动菜单设置模型与参数</div>
        </div>
      )}

      {activeCategory === 'paint' && (
        <div data-cat="paint">
          <div className={styles.miniTitle}>Paint</div>
          <div className={styles.paintNote}>选好笔刷后，在墙 / 地板 / 天花板上按住左键涂抹</div>
          <div className={styles.swatches}>
            {PAINT_COLOR_SWATCHES.map((hex) => (
              <button
                key={hex}
                type="button"
                className={`${styles.swatch} ${isColorSpec(hex) ? styles.swatchActive : ''}`}
                style={{ background: hex }}
                title={`纯色 ${hex}`}
                aria-label={`纯色 ${hex}`}
                onClick={() => setPaintSpec(formatColorSpec(hex) ?? hex)}
              />
            ))}
          </div>
          <div className={styles.paintGrid}>
            {PAINT_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                className={`${styles.paintChip} ${options.paintSpec === preset.id ? styles.paintChipActive : ''}`}
                title={`${preset.label}（预设材质）`}
                aria-pressed={options.paintSpec === preset.id}
                onClick={() => setPaintSpec(preset.id)}
              >
                {preset.label}
              </button>
            ))}
          </div>
          <div className={styles.colorRow}>
            <input
              type="color"
              className={styles.colorInput}
              aria-label="自定义颜色"
              title="自定义颜色"
              value={colorValue}
              onChange={(event) => {
                const spec = formatColorSpec(event.target.value);
                if (spec) setPaintSpec(spec);
              }}
            />
            <span>自定义颜色</span>
          </div>
          <div className={styles.pickRow}>
            <button
              type="button"
              className={`${styles.pickBtn} ${options.paintPickMode ? styles.pickBtnActive : ''}`}
              aria-pressed={options.paintPickMode}
              title="点击场景中已上色的墙面 / 地面取色"
              onClick={handleTogglePick}
            >
              {options.paintPickMode ? '取色器中…（点击场景）' : '取色器'}
            </button>
          </div>
          <button
            type="button"
            className={styles.uploadPaint}
            title="导入本地图片作为贴图"
            onClick={() => paintInputRef.current?.click()}
          >
            ⬆ 导入本地图片
          </button>
          {customTextures.length > 0 && (
            <div className={styles.customBlock}>
              <div className={styles.customTitle}>已导入贴图（点击换笔刷）</div>
              <div className={styles.customList}>
                {customTextures.map((texture) => {
                  const spec = `${PAINT_CUSTOM_PREFIX}${texture.id}`;
                  return (
                    <div key={texture.id} className={styles.customCell}>
                      <button
                        type="button"
                        className={`${styles.customItem} ${options.paintSpec === spec ? styles.customItemActive : ''}`}
                        style={{ backgroundImage: `url(${texture.data})` }}
                        title={texture.name}
                        aria-label={`使用贴图 ${texture.name}`}
                        onClick={() => setPaintSpec(spec)}
                      />
                      <button
                        type="button"
                        className={styles.customDel}
                        title={`删除贴图 ${texture.name}`}
                        aria-label={`删除贴图 ${texture.name}`}
                        onClick={() => handleDeleteTexture(texture.id)}
                      >
                        ×
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
          <div className={styles.brushRow}>
            {currentCustom && (
              <img
                className={styles.brushThumb}
                src={currentCustom.data}
                alt=""
                title="当前笔刷用的贴图"
              />
            )}
            <span>
              当前笔刷：<b>{brushName}</b>
            </span>
          </div>
        </div>
      )}

      </div>
      <input
        ref={modelInputRef}
        type="file"
        accept=".glb,model/gltf-binary"
        className={styles.hiddenInput}
        aria-label="导入模型文件"
        onChange={(event) => void handleModelFile(event)}
      />
      <input
        ref={paintInputRef}
        type="file"
        accept="image/*"
        className={styles.hiddenInput}
        aria-label="导入贴图图片"
        onChange={(event) => void handlePaintImage(event)}
      />
    </div>
  );
}
