/**
 * 相机回到岸边的共用操作：
 * - 海岸面板「站在海边（进入漫游）」；
 * - 水下退出漫游时把相机送回岸边（避免编辑模式卡在海底）。
 */
import { EYE_H } from '../builders/shared';
import { TERRAIN_VERTEX_COUNT, readTerrainHeights } from '../builders/terrainBuilder';
import { pickShoreViewpoint } from './coastGround';
import { SceneManager } from './SceneManager';
import { useSceneStore } from './sceneStore';

/**
 * 把透视相机与轨道目标放到面向大海的岸边落脚点。
 * 相机不可用时返回 false，不做任何改动。
 */
export function moveCameraToShore(): boolean {
  const st = useSceneStore.getState();
  const heights = st.terrainMesh
    ? readTerrainHeights(st.terrainMesh.geometry)
    : new Float32Array(TERRAIN_VERTEX_COUNT);
  const spot = pickShoreViewpoint(heights);
  const manager = SceneManager.getInstance();
  const camera = manager.getPerspectiveCamera?.() ?? null;
  const controls = manager.getControls?.() ?? null;
  if (camera === null || controls === null) return false;
  camera.position.set(spot.x, spot.groundY + EYE_H, spot.z);
  controls.target.set(spot.x + spot.lookX * 8, spot.groundY + EYE_H - 0.4, spot.z + spot.lookZ * 8);
  controls.update();
  return true;
}
