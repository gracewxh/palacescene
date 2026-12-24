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
  /** 编辑器基础环境光 / 补光 / 环境反射强度（夜间随月光同步衰减） */
  ambientIntensity: number;
  ambientColor: THREE.Color;
  fillIntensity: number;
  fillColor: THREE.Color;
  envIntensity: number;
}

/** 编辑器固定基础光照（applyFixedLighting 的 golden hour 口径） */
const BASE_AMBIENT_COLOR = 0xffe0c2;
const BASE_FILL_COLOR = 0x8fb4e8;
const BASE_AMBIENT_INTENSITY = 0.3;
const BASE_FILL_INTENSITY = 0.45;
const BASE_ENV_INTENSITY = 0.38;
const NIGHT_AMBIENT_COLOR = 0x27406e;
const NIGHT_FILL_COLOR = 0x2b4d8a;

/** 与 GLSL oceanMoonDir 同口径：太阳的反方向，始终留在地平线以上 */
export function oceanMoonDirection(sunDir: THREE.Vector3): THREE.Vector3 {
  return new THREE.Vector3(-sunDir.x, Math.max(-sunDir.y, 0.24), -sunDir.z).normalize();
}

/** 0 = 地平线，1 = -18°（天文暮光结束） */
export function oceanNightFactor(sunDir: THREE.Vector3): number {
  return THREE.MathUtils.smoothstep(-sunDir.y, 0, 0.31);
}

/** 由海洋太阳方向计算编辑器场景光照；distance 取编辑器原主光距离以保住阴影相机 near/far */
export function editorSunFromOceanSun(sunDir: THREE.Vector3, distance: number): CoastEditorSun {
  const el = Math.max(sunDir.y, 0);
  if (sunDir.y < 0) {
    // 太阳落到地平线以下：余晖快速退去，月光从反方向缓慢升起；色温由落日暖橙过渡到冷蓝。
    const night = oceanNightFactor(sunDir);
    const twilightFade = 1 - THREE.MathUtils.smoothstep(-sunDir.y, 0, 0.18);
    const moonRise = THREE.MathUtils.smoothstep(-sunDir.y, 0, 0.31);
    return {
      position: oceanMoonDirection(sunDir).multiplyScalar(distance),
      intensity: 0.6 * twilightFade + 0.10 * moonRise,
      color: new THREE.Color().setRGB(
        1.0 - 0.65 * night,
        0.55 - 0.07 * night,
        0.32 + 0.46 * night,
      ),
      hemiIntensity: 0.15 * twilightFade + 0.045 * moonRise,
      ambientIntensity: BASE_AMBIENT_INTENSITY * twilightFade + 0.045 * moonRise,
      ambientColor: new THREE.Color(BASE_AMBIENT_COLOR).lerp(new THREE.Color(NIGHT_AMBIENT_COLOR), night),
      fillIntensity: BASE_FILL_INTENSITY * twilightFade + 0.07 * moonRise,
      fillColor: new THREE.Color(BASE_FILL_COLOR).lerp(new THREE.Color(NIGHT_FILL_COLOR), night),
      envIntensity: BASE_ENV_INTENSITY * twilightFade + 0.06 * moonRise,
    };
  }
  return {
    position: sunDir.clone().normalize().multiplyScalar(distance),
    intensity: 0.6 + 3.0 * el,
    color: new THREE.Color().setRGB(1.0, 0.55 + 0.4 * el, 0.32 + 0.6 * el),
    hemiIntensity: 0.15 + 0.35 * el,
    ambientIntensity: BASE_AMBIENT_INTENSITY,
    ambientColor: new THREE.Color(BASE_AMBIENT_COLOR),
    fillIntensity: BASE_FILL_INTENSITY,
    fillColor: new THREE.Color(BASE_FILL_COLOR),
    envIntensity: BASE_ENV_INTENSITY,
  };
}

/** 与 CoastEnvironment / OceanScene 一致的 sunDir 计算（仰角 / 方位角，单位度） */
export function oceanSunDirection(elevationDeg: number, azimuthDeg: number): THREE.Vector3 {
  const el = THREE.MathUtils.degToRad(elevationDeg);
  const az = THREE.MathUtils.degToRad(azimuthDeg);
  const h = Math.cos(el);
  return new THREE.Vector3(Math.cos(az) * h, Math.sin(el), Math.sin(az) * h).normalize();
}
