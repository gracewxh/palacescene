/**
 * 自然工具下一级浮动菜单（与地形 / 地面绘制 / 建墙子面板同构）：
 * 在 Nature 分类中选中「树 / 花 / 草」后，右侧浮出对应工具的参数：
 *   · 导入本地 .glb、已导入模型库、当前模型名；
 *   · 树额外提供真实树森林（树种 / 棵数 / 半径 / 种子 / 风强 / 一键种林）。
 */
import { useRef, useState, type ChangeEvent } from 'react';
import cat from './CategoryPanel.module.css';
import common from './panels.module.css';
import styles from './SubPanels.module.css';
import { TREE_WIND_MAX, TREE_WIND_MIN, useEditorStore } from '../store/useEditorStore';
import { useUiStore } from './uiStore';
import { BUILTIN_TREE_LABELS, BUILTIN_TREE_MODELS } from '../serializer/defaults';
import { pushHistory } from '../history/historyStore';
import { useSceneStore } from '../scene/sceneStore';
import { applyModelName, importGlbModel } from './modelImport';

type NatureKind = 'tree' | 'grass' | 'flower';

const NATURE_META: Record<NatureKind, { label: string; defaultName: string; tip: string }> = {
  tree: { label: '树', defaultName: '默认小树', tip: '点地面种树 · R 旋转 · Del 删除' },
  grass: { label: '草', defaultName: '内置草丛', tip: '点地面种草 · R 旋转 · Del 删除' },
  flower: { label: '花', defaultName: '内置花朵', tip: '点地面种花 · R 旋转 · Del 删除' },
};

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export default function NaturePanel(): JSX.Element | null {
  const tool = useEditorStore((state) => state.tool);
  const options = useEditorStore((state) => state.toolOptions);
  const treeWindStrength = useEditorStore((state) => state.treeWindStrength);
  const importedModels = useUiStore((state) => state.importedModels);
  const activeCategory = useUiStore((state) => state.activeCategory);
  const showToast = useUiStore((state) => state.showToast);
  const collapsed = useUiStore((state) => state.collapsed.nature);
  const toggleCollapsed = useUiStore((state) => state.toggleCollapsed);

  const fileRef = useRef<HTMLInputElement>(null);
  const [forestSpecies, setForestSpecies] = useState<string>('mixed');
  const [forestCount, setForestCount] = useState(28);
  const [forestRadius, setForestRadius] = useState(42);
  const [forestSeed, setForestSeed] = useState(1);

  if (activeCategory !== 'nature') return null;
  if (tool !== 'tree' && tool !== 'grass' && tool !== 'flower') return null;

  const kind: NatureKind = tool;
  const meta = NATURE_META[kind];
  const currentName = options.natureModels[kind] || meta.defaultName;
  const modelList = importedModels[kind];

  const handleModelFile = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      await importGlbModel(file, kind);
      showToast(`已导入模型「${file.name}」`);
    } catch (error) {
      showToast(`模型导入失败：${errorMessage(error)}`);
    }
  };

  /** 按当前参数批量种一片真实树森林（自动避让古建与指南针，单步撤销） */
  const handlePlantForest = (): void => {
    const models =
      forestSpecies === 'mixed' ? [...BUILTIN_TREE_MODELS] : [forestSpecies];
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

  return (
    <div
      className={`${common.panel} ${styles.subPanel} ${styles.natureWide}`}
      data-panel={`nature-${kind}`}
      data-nature-subpanel={kind}
      aria-label={`${meta.label}选项面板`}
    >
      <button
        type="button"
        className={common.subHead}
        aria-expanded={!collapsed}
        onClick={() => toggleCollapsed('nature')}
      >
        <span>{meta.label}选项</span>
        <span className={`${common.chev} ${collapsed ? common.chevCollapsed : ''}`}>⌄</span>
      </button>
      {!collapsed && (
        <div>
          <button
            type="button"
            className={cat.uploadBtn}
            title={`为「${meta.label}」导入本地 .glb 模型`}
            onClick={() => fileRef.current?.click()}
          >
            ⬆ 导入{meta.label} <small>.glb</small>
          </button>
          <div className={cat.modelName} title="当前使用的模型">
            当前：{currentName}
          </div>
          {modelList.length > 0 && (
            <div className={cat.chipList} aria-label="已导入模型">
              {modelList.map((name) => (
                <button
                  key={name}
                  type="button"
                  className={`${cat.chip} ${currentName === name ? cat.chipActive : ''}`}
                  title={`使用「${name}」`}
                  onClick={() => {
                    applyModelName(kind, name);
                    useEditorStore.getState().setTool(kind);
                  }}
                >
                  {name}
                </button>
              ))}
            </div>
          )}
          {kind === 'tree' ? (
            <div className={`${cat.forestBlock} ${styles.natureForest}`} data-forest-panel="true">
              <div className={cat.miniTitle}>真实树森林</div>
              <div className={cat.forestRow}>
                <span>树种</span>
                <select
                  aria-label="森林树种"
                  value={forestSpecies}
                  onChange={(event) => setForestSpecies(event.target.value)}
                >
                  <option value="mixed">混合（{BUILTIN_TREE_MODELS.length} 种真实树）</option>
                  {BUILTIN_TREE_MODELS.map((name) => (
                    <option key={name} value={name}>
                      {BUILTIN_TREE_LABELS[name]}
                    </option>
                  ))}
                </select>
              </div>
              <div className={cat.forestRow}>
                <span>棵数</span>
                <input
                  type="number"
                  aria-label="森林棵数"
                  min={1}
                  max={300}
                  value={forestCount}
                  onChange={(event) => setForestCount(Number(event.target.value))}
                />
                <span>半径 m</span>
                <input
                  type="number"
                  aria-label="森林半径"
                  min={5}
                  max={160}
                  value={forestRadius}
                  onChange={(event) => setForestRadius(Number(event.target.value))}
                />
              </div>
              <div className={cat.forestRow}>
                <span>种子</span>
                <input
                  type="number"
                  aria-label="森林随机种子"
                  min={1}
                  value={forestSeed}
                  onChange={(event) => setForestSeed(Number(event.target.value))}
                />
              </div>
              <div className={cat.forestRow}>
                <span>风强</span>
                <input
                  type="range"
                  data-tree-wind
                  aria-label="树叶风强"
                  min={TREE_WIND_MIN}
                  max={TREE_WIND_MAX}
                  step={0.05}
                  value={treeWindStrength}
                  onChange={(event) =>
                    useEditorStore.getState().setTreeWindStrength(Number(event.target.value))
                  }
                />
                <b className={cat.forestWindValue}>{treeWindStrength.toFixed(2)}</b>
              </div>
              <button
                type="button"
                className={`${cat.uploadBtn} ${cat.forestBtn}`}
                onClick={handlePlantForest}
              >
                ⬆ 种一片森林
              </button>
              <div className={cat.itemTip}>
                叶片随风摆动 · 开启环境后随风速 / 雨雪联动 · 自动避让古建与指南针
              </div>
            </div>
          ) : (
            <div className={cat.itemTip}>{meta.tip}</div>
          )}
        </div>
      )}
      <input
        ref={fileRef}
        type="file"
        accept=".glb,model/gltf-binary"
        className={styles.hiddenInput}
        aria-label="导入模型文件"
        onChange={(event) => void handleModelFile(event)}
      />
    </div>
  );
}
