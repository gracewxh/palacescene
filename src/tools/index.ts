/**
 * tools 层统一出口：创建默认工具集 + 重导出管理器 / 类型。
 */
import type { Tool } from './types';
import { SelectTool } from './SelectTool';
import { TerrainTool } from './TerrainTool';
import { GroundPaintTool } from './GroundPaintTool';
import { WallTool } from './WallTool';
import { WindowTool } from './WindowTool';
import { DoorTool } from './DoorTool';
import { StairTool } from './StairTool';
import { RailingTool } from './RailingTool';
import { PillarTool } from './PillarTool';
import { RoofTool } from './RoofTool';
import { TrussTool } from './TrussTool';
import { NatureTool } from './NatureTool';
import { ItemTool } from './ItemTool';
import { PaintTool } from './PaintTool';
import { MeasureTool } from './MeasureTool';
import { BuildingTool } from './BuildingTool';
import { BuildingDecorTool } from './BuildingDecorTool';
import { BuildingStepTool } from './BuildingStepTool';
import { PondTool } from './PondTool';
import { PoolTool } from './PoolTool';
import { RiverTool } from './RiverTool';

export { ToolManager } from './ToolManager';
export type { ToolManagerOptions } from './ToolManager';
export { BaseTool } from './BaseTool';
export * from './types';
export { SelectTool } from './SelectTool';
export { TerrainTool } from './TerrainTool';
export { GroundPaintTool } from './GroundPaintTool';
export { WallTool, computeArcPoints, ARC_SEGS } from './WallTool';
export { WindowTool } from './WindowTool';
export { DoorTool } from './DoorTool';
export { StairTool } from './StairTool';
export { RailingTool } from './RailingTool';
export { PillarTool } from './PillarTool';
export { FrameTool, pointInPolygon } from './FrameTool';
export { RoofTool } from './RoofTool';
export { TrussTool } from './TrussTool';
export { NatureTool } from './NatureTool';
export type { NatureKind } from './NatureTool';
export { ItemTool } from './ItemTool';
export { PaintTool } from './PaintTool';
export { MeasureTool } from './MeasureTool';
export { BuildingTool } from './BuildingTool';
export { BuildingDecorTool } from './BuildingDecorTool';
export { BuildingStepTool } from './BuildingStepTool';
export { PondTool } from './PondTool';
export { PoolTool } from './PoolTool';
export { RiverTool } from './RiverTool';
export type { BuildingPick } from './raycast';
export { snapPoint, collectSnapRefs, SNAP_SIZE, SNAP_REF_DIST, SNAP_ANGLE_STEP } from './snap';
export {
  PAINT_PRESETS,
  PAINT_COLOR_PREFIX,
  PAINT_CUSTOM_PREFIX,
  parsePaintSpec,
  parseColorSpec,
  formatColorSpec,
  makeCustomTextureId,
} from './paintSpecs';
export type { PaintPreset, ParsedPaintSpec } from './paintSpecs';

/** 默认工具集：每个工具名一个实例（walk 漫游模式暂不在本步范围，未注册时会回退 select） */
export function createDefaultTools(): Tool[] {
  return [
    new SelectTool(),
    new TerrainTool(),
    new GroundPaintTool(),
    new WallTool(),
    new WindowTool(),
    new DoorTool(),
    new StairTool(),
    new RailingTool(),
    new PillarTool(),
    new RoofTool(),
    new TrussTool(),
    new NatureTool('tree'),
    new NatureTool('grass'),
    new NatureTool('flower'),
    new ItemTool(),
    new PaintTool(),
    new MeasureTool(),
    new BuildingTool(),
    new BuildingDecorTool(),
    new BuildingStepTool(),
    new PondTool(),
    new PoolTool(),
    new RiverTool(),
  ];
}
