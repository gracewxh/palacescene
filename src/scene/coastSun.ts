/**
 * 海岸模式下的「共享一个太阳」：把海洋的太阳方向映射为编辑器场景主光。
 *
 * 海洋侧参数保持上游原值（sunDir 由预设的太阳高度角 / 方位角决定），
 * 这里只做单向同步：海洋 sunDir → 编辑器 DirectionalLight / HemisphereLight。
 * 关闭海岸时 SceneManager.applyFixedLighting() 恢复 COMFORT_LIGHTING 原值。
 *
 * 强度与色温刻意沿用上游口径，使海岸里的建筑和全屏海洋里的漂浮物受光一致：
 * - 强度：OceanScene.applySun() 的 0.6 + 3.0 * max(sunDir.y, 0)
 * - 色温：Clouds.setSun() 的 uSunColor = (1, 0.55 + 0.4 * el, 0.32 + 0.6 * el)
 */
import * as THREE from 'three';

export interface CoastEditorSun {
  /** 编辑器主光位置（与 sunDir 同向，距离保持原阴影相机有效范围） */
  position: THREE.Vector3;
  /** 主光强度 */
  intensity: number;
  /** 主光颜色（线性空间，与 Clouds.uSunColor 一致） */
  color: THREE.Color;
  /** 半球光强度（随太阳高度角降低，避免日落 / 蓝调时刻建筑亮如正午） */
  hemiIntensity: number;
}

/** 由海洋太阳方向计算编辑器场景光照；distance 取编辑器原主光距离以保住阴影相机 near/far */
export function editorSunFromOceanSun(sunDir: THREE.Vector3, distance: number): CoastEditorSun {
  const el = Math.max(sunDir.y, 0);
  return {
    position: sunDir.clone().normalize().multiplyScalar(distance),
    intensity: 0.6 + 3.0 * el,
    color: new THREE.Color().setRGB(1.0, 0.55 + 0.4 * el, 0.32 + 0.6 * el),
    hemiIntensity: 0.15 + 0.35 * el,
  };
}

/** 与 CoastEnvironment / OceanScene 一致的 sunDir 计算（仰角 / 方位角，单位度） */
export function oceanSunDirection(elevationDeg: number, azimuthDeg: number): THREE.Vector3 {
  const el = THREE.MathUtils.degToRad(elevationDeg);
  const az = THREE.MathUtils.degToRad(azimuthDeg);
  const h = Math.cos(el);
  return new THREE.Vector3(Math.cos(az) * h, Math.sin(el), Math.sin(az) * h).normalize();
}
