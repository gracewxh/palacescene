/**
 * 楼层面板：全局层高（开建后锁定）、楼层列表、添加楼层、复制当前层到上一层。
 */
import type { Level, SceneData } from '../types';
import common from './panels.module.css';
import styles from './LevelPanel.module.css';
import PanelHead from './PanelHead';
import { pushHistory } from '../history/historyStore';
import { applyLevelVisibility } from '../scene/levelVisibility';
import { countLevelEntities, deleteLevelFromSceneData } from '../scene/levelDelete';
import { SceneManager } from '../scene/SceneManager';
import { useSceneStore } from '../scene/sceneStore';
import { useEditorStore } from '../store/useEditorStore';
import { useProjectStore } from '../projects/projectStore';
import { useUiStore } from './uiStore';

const WALL_HEIGHT_OPTIONS = [2.5, 3.0, 3.5, 4.0, 4.5] as const;

/** 场景里是否已开建（有任意实体）——层高锁定条件 */
function hasBuiltContent(state: ReturnType<typeof useSceneStore.getState>): boolean {
  return (
    state.meta.projectStarted ||
    state.walls.length > 0 ||
    state.slabs.length > 0 ||
    state.roofs.length > 0 ||
    state.trusses.length > 0 ||
    state.stairs.length > 0 ||
    state.railings.length > 0 ||
    state.pillars.length > 0 ||
    state.trees.length > 0 ||
    state.items.length > 0 ||
    state.flora.length > 0
  );
}

function nextLevelId(levels: readonly Level[]): number {
  return levels.reduce((max, level) => Math.max(max, level.id), 0) + 1;
}

function withLevelName(level: Level): Level {
  return { id: level.id, name: level.name.length > 0 ? level.name : `${level.id} 层` };
}

export default function LevelPanel(): JSX.Element {
  const levels = useEditorStore((state) => state.levels);
  const currentLevel = useEditorStore((state) => state.level);
  const wallHeight = useEditorStore((state) => state.wallHeight);
  const collapsed = useUiStore((state) => state.collapsed.levels);
  const toggleCollapsed = useUiStore((state) => state.toggleCollapsed);
  const showToast = useUiStore((state) => state.showToast);
  const locked = useSceneStore(hasBuiltContent);

  /** 相机与轨道中心随标高平移 */
  const shiftCameraY = (dy: number): void => {
    if (dy === 0) return;
    const manager = SceneManager.getInstance();
    const camera = manager.getCamera();
    const controls = manager.getControls();
    if (camera && controls) {
      camera.position.y += dy;
      controls.target.y += dy;
      controls.update();
    }
  };

  /** 切换楼层：清选择 / 测量，平移相机随层高走，刷新可见性 */
  const switchLevel = (id: number): void => {
    const ed = useEditorStore.getState();
    if (id === ed.level) return;
    const dy = (id - ed.level) * ed.wallHeight;
    ed.setSelection(null);
    ed.setMeasure(null);
    ed.setLevel(id);
    applyLevelVisibility();
    shiftCameraY(dy);
  };

  const handleWallHeightChange = (value: string): void => {
    const ed = useEditorStore.getState();
    if (hasBuiltContent(useSceneStore.getState())) {
      showToast(`项目已开建，层高锁定为 ${ed.wallHeight.toFixed(1)}m`);
      return;
    }
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return;
    ed.setWallHeight(parsed);
    useProjectStore.getState().markDirty();
    showToast(`层高已设为 ${parsed.toFixed(1)}m，开始建墙后锁定`);
  };

  const handleAddLevel = (): void => {
    const ed = useEditorStore.getState();
    const id = nextLevelId(ed.levels);
    const nextLevels: Level[] = [...ed.levels.map(withLevelName), { id, name: `${id} 层` }];
    ed.setLevels(nextLevels);
    switchLevel(id);
    pushHistory('添加楼层');
    useProjectStore.getState().markDirty();
    showToast(`已添加 ${id} 层`);
  };

  /**
   * 删除当前楼层：移除该层全部实体，更高楼层顺次下移一级并更新楼层号。
   * 有实体时先确认，避免误删；整场景快照重建，可直接撤销。
   */
  const handleDeleteLevel = (): void => {
    const ed = useEditorStore.getState();
    if (ed.levels.length <= 1) {
      showToast('至少保留一层');
      return;
    }
    const target = ed.level;
    const entityCount = countLevelEntities(useSceneStore.getState().captureSceneData(), target);

    const performDelete = (): void => {
      const next = deleteLevelFromSceneData(useSceneStore.getState().captureSceneData(), target);
      if (!next) return;
      useSceneStore.getState().restoreFromData(next);
      ed.clearSelection();
      ed.setMeasure(null);
      applyLevelVisibility();
      shiftCameraY((useEditorStore.getState().level - target) * ed.wallHeight);
      pushHistory('删除楼层');
      useProjectStore.getState().markDirty();
      showToast(`已删除 ${target} 层${entityCount > 0 ? `及 ${entityCount} 个对象` : ''}`);
    };

    if (entityCount > 0) {
      void useUiStore
        .getState()
        .requestConfirm({
          title: '删除楼层',
          message: `确定删除 ${target} 层吗？该层的 ${entityCount} 个对象将一并删除（可用撤销恢复）。`,
          confirmLabel: '删除',
          danger: true,
        })
        .then((ok) => {
          if (ok) performDelete();
        });
    } else {
      performDelete();
    }
  };

  /**
   * 复制当前层到上一层：只复制墙（含门窗）与楼板，按目标层标高重建。
   * 通过整场景快照 restoreFromData 重建，复制作为一步历史提交。
   */
  const handleCloneToAbove = (): void => {
    const ed = useEditorStore.getState();
    const src = ed.level;
    const dst = src + 1;
    const data = useSceneStore.getState().captureSceneData();
    const srcWalls = data.walls.filter((wall) => wall.level === src);
    const srcSlabs = data.slabs.filter((slab) => slab.level === src);
    if (srcWalls.length === 0 && srcSlabs.length === 0) {
      showToast('当前层没有可复制的内容');
      return;
    }

    const clonedWalls = srcWalls.map((wall) => ({
      ...wall,
      level: dst,
      a: { ...wall.a },
      b: { ...wall.b },
      innerNrm: wall.innerNrm ? { ...wall.innerNrm } : null,
      windows: wall.windows.map((win) => ({ ...win })),
      doors: wall.doors.map((door) => ({ ...door })),
    }));
    const clonedSlabs = srcSlabs.map((slab) => ({
      ...slab,
      level: dst,
      polygonPts: slab.polygonPts.map((p) => ({ ...p })),
    }));

    const hasDst = ed.levels.some((level) => level.id === dst);
    const nextLevels: Level[] = hasDst
      ? ed.levels.map(withLevelName)
      : [...ed.levels.map(withLevelName), { id: dst, name: `${dst} 层` }];
    const next: SceneData = {
      ...data,
      projectStarted: data.projectStarted || srcWalls.length > 0 || srcSlabs.length > 0,
      levels: nextLevels,
      state: { ...data.state, level: dst },
      walls: [...data.walls, ...clonedWalls],
      slabs: [...data.slabs, ...clonedSlabs],
    };

    const scene = useSceneStore.getState();
    scene.restoreFromData(next);
    ed.clearSelection();
    ed.setMeasure(null);
    applyLevelVisibility();
    pushHistory('复制楼层');
    useProjectStore.getState().markDirty();
    showToast(`已复制到 ${dst} 层（${clonedWalls.length} 段墙，${clonedSlabs.length} 个房间）`);
  };

  return (
    <aside className={`${common.panel} ${styles.levels}`} data-panel="levels" aria-label="楼层">
      <PanelHead
        panel="levels"
        title="楼层"
        collapsed={collapsed}
        onToggle={() => toggleCollapsed('levels')}
      />
      {!collapsed && (
        <div className={common.body}>
          <div
            className={`${styles.wallHeightSetup} ${locked ? styles.locked : ''}`}
            title={locked ? `项目已开建，层高锁定为 ${wallHeight.toFixed(1)}m` : '全局层高'}
          >
            <span className={styles.whLabel}>层高</span>
            <select
              className={styles.heightSelect}
              aria-label="全局层高"
              value={wallHeight.toFixed(1)}
              disabled={locked}
              onChange={(event) => handleWallHeightChange(event.target.value)}
            >
              {WALL_HEIGHT_OPTIONS.map((option) => (
                <option key={option} value={option.toFixed(1)}>
                  {option.toFixed(1)}m
                </option>
              ))}
            </select>
          </div>
          {levels.map((level) => (
            <button
              key={level.id}
              type="button"
              className={`${styles.levelItem} ${level.id === currentLevel ? styles.levelActive : ''}`}
              data-level={level.id}
              aria-pressed={level.id === currentLevel}
              onClick={() => switchLevel(level.id)}
            >
              <i className={styles.dot} />
              {level.name}
            </button>
          ))}
          <button type="button" className={styles.levelAdd} onClick={handleAddLevel}>
            + 添加楼层
          </button>
          <button
            type="button"
            className={`${styles.levelAdd} ${styles.levelDelete}`}
            data-action="delete-level"
            title={levels.length <= 1 ? '至少保留一层' : '删除当前层及其全部对象，更高层顺次下移'}
            disabled={levels.length <= 1}
            onClick={handleDeleteLevel}
          >
            − 删除楼层
          </button>
          <button
            type="button"
            className={styles.levelAdd}
            title="把当前层的墙 / 门窗 / 楼板复制到上一层"
            onClick={handleCloneToAbove}
          >
            ⎘ 复制到上一层
          </button>
        </div>
      )}
    </aside>
  );
}
