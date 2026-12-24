/**
 * 材质涂刷工具（PaintTool）：按住左键在墙面 / 楼板上拖拽涂刷；一笔只落一步历史。
 *
 * - 笔刷 spec 保存在 editor store 的 toolOptions.paintSpec：
 *   预设 id（brick / plaster / concrete / wood / stone / tile）· 'color:#rrggbb' 取色器 · 'custom:<id>' 自定义贴图；
 * - 取色模式（toolOptions.paintPickMode = true）：下一次点击取样命中对象的 materialId 作为新笔刷，
 *   不产生涂刷 / 历史（再次点击取消取色）。
 * - 自定义贴图导入由 UI 调 addCustomTextureToStore / registerCustomTexture 完成。
 */
import { BaseTool } from './BaseTool';
import type { ToolPointerEvent } from './types';
import { pickPaintTargetAt } from './raycast';
import { useEditorStore } from '../store/useEditorStore';
import { useSceneStore } from '../scene/sceneStore';
import { formatColorSpec, parsePaintSpec, type ParsedPaintSpec } from './paintSpecs';
import { pushHistory } from '../history/historyStore';

export class PaintTool extends BaseTool {
  readonly id = 'paint' as const;
  protected readonly cursor = 'crosshair';
  protected readonly hintText =
    '涂刷：按住左键在墙 / 地板 / 天花板上拖拽 · Paint 面板换笔刷 / 自定义贴图 / 取色器 · ESC 回到选择工具';

  private painting = false;
  private painted = false;

  protected override onDeactivate(): void {
    this.endStroke(true);
    this.endPointer();
  }

  /* ---- 笔刷面板 API（供 UI 调用） ---- */

  /** 设置预设 id / 自定义贴图 spec / 'color:#rrggbb'；非法返回 false */
  setSpec(spec: string): boolean {
    const store = useSceneStore.getState();
    const parsed = parsePaintSpec(spec, store.meta.customTextures);
    if (!parsed) return false;
    useEditorStore.getState().setToolOptions({ paintSpec: parsed.spec, paintPickMode: false });
    return true;
  }

  /** 取色器选色：接受 0xRRGGBB 或 '#rrggbb' */
  setColor(hexOrCss: number | string): boolean {
    const spec = formatColorSpec(hexOrCss);
    if (!spec) return false;
    useEditorStore.getState().setToolOptions({ paintSpec: spec, paintPickMode: false });
    return true;
  }

  /** 开启 / 关闭取色模式（开启后下一次点击取样对象材质） */
  setPickMode(enabled: boolean): void {
    useEditorStore.getState().setToolOptions({ paintPickMode: enabled });
  }

  /** 登记自定义贴图（本地图片 dataURL），登记成功后自动切到此笔刷 */
  registerCustomTexture(id: string, name: string, data: string): boolean {
    const trimmed = id.trim();
    if (trimmed.length === 0 || typeof data !== 'string' || data.length === 0) return false;
    useSceneStore.getState().addCustomTexture({ id: trimmed, name: name || trimmed, data });
    return this.setSpec(`custom:${trimmed}`);
  }

  /** 当前 store 里的笔刷解析结果（无效 spec 返回 null） */
  currentSpec(): ParsedPaintSpec | null {
    const ed = useEditorStore.getState();
    return parsePaintSpec(ed.toolOptions.paintSpec, useSceneStore.getState().meta.customTextures);
  }

  /* ---- 指针事件 ---- */

  onPointerDown(event: ToolPointerEvent): void {
    if (event.button !== undefined && event.button !== 0) return;
    this.beginPointer(event);
    if (!this.ctx) return;
    this.painting = true;
    this.painted = false;
    this.applyAt(event);
  }

  onPointerMove(event: ToolPointerEvent): void {
    if (!this.ctx || !this.painting) return;
    this.applyAt(event);
  }

  onPointerUp(event: ToolPointerEvent): void {
    if (event.button !== undefined && event.button !== 0) return;
    this.endStroke(true);
    this.endPointer();
  }

  override onPointerLeave(): void {
    this.endStroke(true);
  }

  private endStroke(commit: boolean): void {
    if (!this.painting) return;
    this.painting = false;
    if (commit && this.painted) pushHistory('材质涂刷');
    this.painted = false;
  }

  /** 单次落笔：取色模式取样；否则按当前 spec 涂刷命中对象 */
  private applyAt(event: ToolPointerEvent): void {
    if (!this.ctx) return;
    const target = pickPaintTargetAt(this.ctx, event);
    if (!target) return;
    const ed = useEditorStore.getState();
    const store = useSceneStore.getState();

    if (ed.toolOptions.paintPickMode) {
      const sampled = this.sampleMaterialSpec(target);
      this.painting = false;
      if (sampled) ed.setToolOptions({ paintSpec: sampled, paintPickMode: false });
      return;
    }

    const parsed = parsePaintSpec(ed.toolOptions.paintSpec, store.meta.customTextures);
    if (!parsed) return;
    if (store.applyPaint(target, parsed.spec, parsed.color)) this.painted = true;
  }

  /** 取样命中对象当前的 materialId（wall / slab） */
  private sampleMaterialSpec(target: { kind: string; id: number }): string | null {
    const store = useSceneStore.getState();
    if (target.kind === 'wall') {
      const wall = store.walls.find((w) => w.id === target.id);
      return wall ? wall.materialId : null;
    }
    if (target.kind === 'slab') {
      const slab = store.slabs.find((s) => s.id === target.id);
      return slab ? slab.materialId : null;
    }
    return null;
  }
}
