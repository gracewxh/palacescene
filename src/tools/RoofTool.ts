/**
 * 屋顶工具（RoofTool）：按房间 / 自定范围放置屋顶，参数来自 editor store 的 toolOptions.roof，
 * 与同一骨架上的屋架自动对齐几何参数。悬停时除橙色轮廓线外还给出半透明 3D 屋顶幽灵。
 */
import type * as THREE from 'three';
import { FrameTool, geomPatchFrom } from './FrameTool';
import type { RoofRec, TrussRec } from '../scene/sceneStore';
import { useEditorStore } from '../store/useEditorStore';
import { useSceneStore } from '../scene/sceneStore';
import { buildRoof } from '../builders/roofBuilder';

export class RoofTool extends FrameTool {
  readonly id = 'roof' as const;
  protected readonly kind = 'roof' as const;
  protected readonly frameName = '屋顶';
  protected readonly hintText =
    '屋顶：房间内点一下按房间生成；空地拖两点自定义范围 · 左侧面板选形式 / 坡度 / 出檐 · ESC 回到选择工具';

  protected place(
    cx: number,
    cz: number,
    w: number,
    d: number,
    level: number,
    eaveY: number,
    mate: RoofRec | TrussRec | null,
  ): RoofRec {
    const opts = useEditorStore.getState().toolOptions.roof;
    const patch = geomPatchFrom(mate);
    return useSceneStore.getState().addRoof({
      cx,
      cz,
      w,
      d,
      level,
      eaveY,
      type: patch.type ?? opts.type,
      pitch: patch.pitch ?? opts.pitch,
      overhang: patch.overhang ?? opts.overhang,
      thick: patch.thick ?? opts.thick,
      endStyle: patch.endStyle ?? opts.endStyle,
      ridge: opts.ridge,
      gableFill: opts.gableFill,
      materialId: opts.materialId,
    });
  }

  protected makePreview(
    cx: number,
    cz: number,
    w: number,
    d: number,
    level: number,
    eaveY: number,
    mate: RoofRec | TrussRec | null,
  ): THREE.Object3D {
    const opts = useEditorStore.getState().toolOptions.roof;
    const patch = geomPatchFrom(mate);
    return buildRoof({
      cx,
      cz,
      w,
      d,
      level,
      eaveY,
      type: patch.type ?? opts.type,
      pitch: patch.pitch ?? opts.pitch,
      overhang: patch.overhang ?? opts.overhang,
      thick: patch.thick ?? opts.thick,
      endStyle: patch.endStyle ?? opts.endStyle,
      ridge: opts.ridge,
      gableFill: opts.gableFill,
      materialId: opts.materialId,
    });
  }
}
