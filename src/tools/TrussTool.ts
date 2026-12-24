/**
 * 屋架工具（TrussTool）：按房间 / 自定范围放置抬梁式屋架，参数来自 editor store 的 toolOptions.truss，
 * 与同一骨架上的屋顶自动对齐几何参数。悬停时除橙色轮廓线外还给出半透明 3D 屋架幽灵。
 */
import type * as THREE from 'three';
import { FrameTool, geomPatchFrom } from './FrameTool';
import type { RoofRec, TrussRec } from '../scene/sceneStore';
import { useEditorStore } from '../store/useEditorStore';
import { useSceneStore } from '../scene/sceneStore';
import { buildTruss } from '../builders/trussBuilder';

export class TrussTool extends FrameTool {
  readonly id = 'truss' as const;
  protected readonly kind = 'truss' as const;
  protected readonly frameName = '屋架';
  protected readonly hintText =
    '屋架（椽 / 檩 / 梁）：房间内点一下按房间立起来；空地拖两点自定义范围 · 立好后换「屋顶」工具同房间点一下盖瓦 · ESC 回到选择工具';

  protected place(
    cx: number,
    cz: number,
    w: number,
    d: number,
    level: number,
    eaveY: number,
    mate: RoofRec | TrussRec | null,
  ): TrussRec {
    const opts = useEditorStore.getState().toolOptions.truss;
    const patch = geomPatchFrom(mate);
    return useSceneStore.getState().addTruss({
      cx,
      cz,
      w,
      d,
      level,
      eaveY,
      type: patch.type ?? opts.type,
      pitch: patch.pitch ?? opts.pitch,
      overhang: patch.overhang ?? opts.overhang,
      endStyle: patch.endStyle ?? opts.endStyle,
      rafterGap: patch.rafterGap ?? opts.rafterGap,
      beams: opts.beams,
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
    const opts = useEditorStore.getState().toolOptions.truss;
    const patch = geomPatchFrom(mate);
    return buildTruss({
      cx,
      cz,
      w,
      d,
      level,
      eaveY,
      type: patch.type ?? opts.type,
      pitch: patch.pitch ?? opts.pitch,
      overhang: patch.overhang ?? opts.overhang,
      endStyle: patch.endStyle ?? opts.endStyle,
      rafterGap: patch.rafterGap ?? opts.rafterGap,
      beams: opts.beams,
    });
  }
}
