/**
 * 分类浮层：Build / Items / Nature / Paint 四类内容。
 * - Build：10 个建造 / 地形工具；
 * - Items：家具放置 + 导入本地 .glb 模型 + 已导入模型列表；
 * - Nature：树 / 花 / 草 + 各自导入 .glb + 当前模型名；
 * - Paint：颜色色块 / 材质预设 / 取色器 / 本地图片贴图 / 已导入贴图列表 / 当前笔刷。
 */
import { useRef, useState, type ChangeEvent } from 'react';
import styles from './CategoryPanel.module.css';
import {
  BUILD_TOOL_ITEMS,
  NATURE_TOOL_ITEMS,
  PAINT_COLOR_SWATCHES,
  numberToHex,
  type CategoryToolItem,
} from './labels';
import { TREE_WIND_MAX, TREE_WIND_MIN, useEditorStore } from '../store/useEditorStore';
import { useSceneStore } from '../scene/sceneStore';
import { useUiStore, type ModelLibKind } from './uiStore';
import { BUILTIN_TREE_LABELS, BUILTIN_TREE_MODELS } from '../serializer/defaults';
import { pushHistory } from '../history/historyStore';
import { loadGlbObject } from '../scene/glbIO';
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

/** 导入模型的目标种类（item 家具 / 树 / 草 / 花） */
type ImportKind = 'item' | 'tree' | 'grass' | 'flower';

const NATURE_KINDS: ReadonlyArray<{ kind: 'tree' | 'grass' | 'flower'; label: string }> = [
  { kind: 'tree', label: '树' },
  { kind: 'grass', label: '草' },
  { kind: 'flower', label: '花' },
];

const NATURE_DEFAULT_NAMES: Record<'tree' | 'grass' | 'flower', string> = {
  tree: '默认小树',
  grass: '内置草丛',
  flower: '内置花朵',
};

function toolNameOf(kind: ImportKind): ToolName {
  return kind === 'item' ? 'item' : kind;
}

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
  const showToast = useUiStore((state) => state.showToast);
  const importedModels = useUiStore((state) => state.importedModels);
  const tool = useEditorStore((state) => state.tool);
  const options = useEditorStore((state) => state.toolOptions);
  const treeWindStrength = useEditorStore((state) => state.treeWindStrength);
  const customTextures = useSceneStore((state) => state.meta.customTextures);

  const modelInputRef = useRef<HTMLInputElement>(null);
  const importKindRef = useRef<ImportKind>('item');
  const paintInputRef = useRef<HTMLInputElement>(null);
  const [forestSpecies, setForestSpecies] = useState<string>('mixed');
  const [forestCount, setForestCount] = useState(28);
  const [forestRadius, setForestRadius] = useState(42);
  const [forestSeed, setForestSeed] = useState(1);

  if (activeCategory === null) return null;

  const pickTool = (id: ToolName): void => {
    useEditorStore.getState().setTool(id);
  };

  const handleModelImportClick = (kind: ImportKind): void => {
    importKindRef.current = kind;
    modelInputRef.current?.click();
  };

  /** 把模型文件名写入对应种类的当前笔刷（natureModels 三个字段必填，按种类合并） */
  const applyModelName = (kind: ImportKind, fileName: string): void => {
    const ed = useEditorStore.getState();
    if (kind === 'item') {
      ed.setToolOptions({ itemModel: fileName });
      return;
    }
    const base = ed.toolOptions.natureModels;
    if (kind === 'tree') ed.setToolOptions({ natureModels: { ...base, tree: fileName } });
    else if (kind === 'grass') ed.setToolOptions({ natureModels: { ...base, grass: fileName } });
    else ed.setToolOptions({ natureModels: { ...base, flower: fileName } });
  };

  const handleModelFile = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    const kind = importKindRef.current;
    try {
      const object = await loadGlbObject(file);
      const scene = useSceneStore.getState();
      scene.registerModel(file.name, object);
      useUiStore.getState().addImportedModel(kind as ModelLibKind, file.name);
      applyModelName(kind, file.name);
      useEditorStore.getState().setTool(toolNameOf(kind));
      showToast(`已导入模型「${file.name}」`);
    } catch (error) {
      showToast(`模型导入失败：${errorMessage(error)}`);
    }
  };

  const handlePickModel = (kind: ImportKind, fileName: string): void => {
    applyModelName(kind, fileName);
    useEditorStore.getState().setTool(toolNameOf(kind));
  };

  /** 按当前参数批量种一片真实树森林（自动避让古建与指南针，单步撤销） */
  const handlePlantForest = (): void => {
    const models =
      forestSpecies === 'mixed'
        ? [...BUILTIN_TREE_MODELS]
        : [forestSpecies];
    const planted = useSceneStore.getState().plantForest({
      models,
      count: forestCount,
      radius: forestRadius,
      seed: forestSeed,
    });
    if (planted.length === 0) {
      showToast('未找到可种植位置，试试增大范围或减小棵数');
      return;
    }
    pushHistory('种一片森林');
    showToast(`已种下 ${planted.length} 棵真实树`, 4000);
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
    tool === id ? `${extra} ${styles.toolItemActive}` : extra;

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

  const renderToolList = (items: readonly CategoryToolItem[]): JSX.Element => (
    <div className={styles.modeList}>
      {items.map((item) => (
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

  const renderModelChips = (kind: ImportKind): JSX.Element | null => {
    const list = importedModels[kind as ModelLibKind];
    if (list.length === 0) return null;
    const current =
      kind === 'item'
        ? options.itemModel
        : options.natureModels[kind as 'tree' | 'grass' | 'flower'];
    return (
      <div className={styles.chipList} aria-label="已导入模型">
        {list.map((name) => (
          <button
            key={name}
            type="button"
            className={`${styles.chip} ${current === name ? styles.chipActive : ''}`}
            title={`使用「${name}」`}
            onClick={() => handlePickModel(kind, name)}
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
      {activeCategory === 'build' && (
        <div data-cat="build">
          <div className={styles.miniTitle}>Build</div>
          {renderToolList(BUILD_TOOL_ITEMS)}
        </div>
      )}

      {activeCategory === 'items' && (
        <div data-cat="items">
          <div className={styles.miniTitle}>Items</div>
          {renderToolList([
            { tool: 'item', label: '放置家具', en: 'Place', title: '选中后点地面放置家具' },
          ])}
          <div className={styles.sourceBlock}>
            <button
              type="button"
              className={styles.uploadBtn}
              title="导入本地 .glb 家具模型"
              onClick={() => handleModelImportClick('item')}
            >
              ⬆ 导入家具 <small>.glb</small>
            </button>
            {renderModelChips('item')}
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
          <div className={styles.miniTitle}>Nature</div>
          {renderToolList(NATURE_TOOL_ITEMS)}
          <div className={styles.sourceBlock}>
            {NATURE_KINDS.map(({ kind, label }) => {
              const currentName = options.natureModels[kind] || NATURE_DEFAULT_NAMES[kind];
              return (
                <div key={kind}>
                  <div
                    className={`${styles.natureRow} ${tool === kind ? styles.natureRowActive : ''}`}
                    data-nature-row={kind}
                  >
                    <button
                      type="button"
                      className={styles.uploadBtn}
                      title={`为「${label}」导入本地 .glb 模型`}
                      onClick={() => handleModelImportClick(kind)}
                    >
                      {label} <small>.glb</small>
                    </button>
                    <div className={styles.modelName} title="当前使用的模型">
                      {currentName}
                    </div>
                  </div>
                  {renderModelChips(kind)}
                </div>
              );
            })}
          </div>
          <div className={styles.forestBlock} data-forest-panel="true">
            <div className={styles.miniTitle}>真实树森林</div>
            <div className={styles.forestRow}>
              <span>树种</span>
              <select
                aria-label="森林树种"
                value={forestSpecies}
                onChange={(e) => setForestSpecies(e.target.value)}
              >
                <option value="mixed">混合（{BUILTIN_TREE_MODELS.length} 种真实树）</option>
                {BUILTIN_TREE_MODELS.map((name) => (
                  <option key={name} value={name}>
                    {BUILTIN_TREE_LABELS[name]}
                  </option>
                ))}
              </select>
            </div>
            <div className={styles.forestRow}>
              <span>棵数</span>
              <input
                type="number"
                aria-label="森林棵数"
                min={1}
                max={300}
                value={forestCount}
                onChange={(e) => setForestCount(Number(e.target.value))}
              />
              <span>半径 m</span>
              <input
                type="number"
                aria-label="森林半径"
                min={5}
                max={160}
                value={forestRadius}
                onChange={(e) => setForestRadius(Number(e.target.value))}
              />
            </div>
            <div className={styles.forestRow}>
              <span>种子</span>
              <input
                type="number"
                aria-label="森林随机种子"
                min={1}
                value={forestSeed}
                onChange={(e) => setForestSeed(Number(e.target.value))}
              />
            </div>
            <div className={styles.forestRow}>
              <span>风强</span>
              <input
                type="range"
                data-tree-wind
                aria-label="树叶风强"
                min={TREE_WIND_MIN}
                max={TREE_WIND_MAX}
                step={0.05}
                value={treeWindStrength}
                onChange={(e) => useEditorStore.getState().setTreeWindStrength(Number(e.target.value))}
              />
              <b className={styles.forestWindValue}>{treeWindStrength.toFixed(2)}</b>
            </div>
            <button
              type="button"
              className={`${styles.uploadBtn} ${styles.forestBtn}`}
              onClick={handlePlantForest}
            >
              ⬆ 种一片森林
            </button>
            <div className={styles.itemTip}>
              叶片随风摆动 · 开启环境后随风速 / 雨雪联动 · 自动避让古建与指南针
            </div>
          </div>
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
