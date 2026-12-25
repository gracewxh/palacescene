/**
 * 24 小时太阳轨迹（罗盘方位口径）：
 *
 * 本项目世界轴与古建 `step.ts` 的方位一致：
 *   +X = 东，+Z = 北，-Z = 南，-X = 西。
 *
 * 因此 `sunAzimuth` 采用标准罗盘方位角（0°=北、90°=东、180°=南、270°=西，
 * 0~360° 一圈），对应世界水平方向：
 *   (sin(az), 0, cos(az))
 * 太阳高度角 `sunElevation` 为相对地平线的仰角，负值表示太阳落到地平线以下
 * （由夜间分支自动接管暮光、星空与月光）。
 *
 * 时间 → 太阳：24 小时对应方位角 360°（15°/小时），
 *   00:00  北 / 午夜（地平线下）
 *   06:00  东 / 日出（0°）
 *   12:00  南 / 正午（最高点）
 *   18:00  西 / 日落（0°）
 *   24:00  回到北 / 午夜
 * 由 hour 直接得到 azimuth = hour * 15°，仰角按正弦弧线在 ±SOLAR_NOON_ELEVATION 间变化。
 */
import * as THREE from 'three';

/** 正午最高太阳高度角（夏季晴朗日照，午夜对称落在地下） */
export const SOLAR_NOON_ELEVATION = 62;

/** 罗盘方位角 → 世界太阳方向（单位向量） */
export function compassSunDirection(
  elevationDeg: number,
  azimuthDeg: number,
): THREE.Vector3 {
  const el = THREE.MathUtils.degToRad(elevationDeg);
  const az = THREE.MathUtils.degToRad(azimuthDeg);
  const h = Math.cos(el);
  return new THREE.Vector3(Math.sin(az) * h, Math.sin(el), Math.cos(az) * h).normalize();
}

/** 把罗盘方位角归一化到 [0, 360) */
export function normalizeCompassAngle(azimuthDeg: number): number {
  return ((azimuthDeg % 360) + 360) % 360;
}

/** 24 小时时刻 → 太阳高度角 / 方位角 */
export function solarAnglesAtHour(hour: number): { elevation: number; azimuth: number } {
  const h = normalizeCompassAngle(hour * 15) / 15; // [0, 24)
  const elevation = SOLAR_NOON_ELEVATION * Math.sin(((h - 6) * Math.PI) / 12);
  return { elevation: Math.round(elevation * 100) / 100, azimuth: h * 15 };
}

/** 方位角反推时刻（0~24 小时，15°/小时） */
export function hourFromAzimuth(azimuthDeg: number): number {
  return normalizeCompassAngle(azimuthDeg) / 15;
}

/** 把小时格式化为 HH:MM */
export function formatSolarHour(hour: number): string {
  const normalized = normalizeCompassAngle(hour * 15) / 15;
  const totalMinutes = Math.round(normalized * 60) % (24 * 60);
  const hh = Math.floor(totalMinutes / 60);
  const mm = totalMinutes % 60;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

/** 方位角对应的中文方位（用于面板提示） */
export function compassDirectionLabel(azimuthDeg: number): string {
  const dirs = ['北', '东北', '东', '东南', '南', '西南', '西', '西北'];
  const index = Math.round(normalizeCompassAngle(azimuthDeg) / 45) % 8;
  return dirs[index];
}
