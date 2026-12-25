/**
 * 北纬 45° · 12 月太阳轨迹（真太阳时，天文球面三角计算）。
 *
 * 世界轴（与古建台阶 step.ts 一致：-Z = 南、+Z = 北，且满足面向北左西右东、
 * 面向南左东右西的罗盘关系）：
 *   +Z = 北，-Z = 南，-X = 东，+X = 西。
 * `sunAzimuth` 采用标准罗盘方位角（0°=北、90°=东、180°=南、270°=西，0~360° 一圈），
 * 对应世界水平方向 (-sin(az), 0, cos(az))；`sunElevation` 为相对地平线仰角，
 * 负值表示太阳落到地平线以下（由夜间分支自动接管暮光、星空与月光）。
 *
 * 计算口径（ENU 东-北-天坐标，φ = 45°N，δ = 12 月太阳赤纬，H = 15°(t - 12)）：
 *   E = -cos(δ) sin(H)
 *   N =  cos(φ) sin(δ) - sin(φ) cos(δ) cos(H)
 *   U =  sin(φ) sin(δ) + cos(φ) cos(δ) cos(H)
 *   elevation = asin(U)，azimuth = atan2(E, N) 归一化到 [0, 360)
 *
 * 以 12 月 21 日（冬至，δ ≈ -23.44°）为例：
 *   07:43 东南升起（方位 ≈ 124°），12:00 正南最高（21.6°），16:17 西南落下（236°），
 *   00:00 位于正北方地平线下（-68.4°）。方位角全天仍走满 360°，但不是匀速 15°/小时。
 */
import * as THREE from 'three';

/** 观测纬度：北纬 45° */
export const SOLAR_LATITUDE_DEG = 45;
/** 观测月份：12 月 */
export const SOLAR_MONTH = 12;
/** 默认日期：冬至 12 月 21 日 */
export const DEFAULT_SOLAR_DAY = 21;
export const SOLAR_DAY_MIN = 1;
export const SOLAR_DAY_MAX = 31;
/** 地球自转轴倾角（度） */
const EARTH_OBLIQUITY_DEG = 23.44;

/** 冬至（12/21）正午太阳高度角 ≈ 21.56°，保留兼容导出 */
export const SOLAR_NOON_ELEVATION = Math.round(
  (90 - SOLAR_LATITUDE_DEG - EARTH_OBLIQUITY_DEG) * 10,
) / 10;

/** 罗盘方位角 → 世界太阳方向（单位向量） */
export function compassSunDirection(
  elevationDeg: number,
  azimuthDeg: number,
): THREE.Vector3 {
  const el = THREE.MathUtils.degToRad(elevationDeg);
  const az = THREE.MathUtils.degToRad(azimuthDeg);
  const h = Math.cos(el);
  // ENU 的东 = -X、北 = +Z，故罗盘方位对应 (-sin(az), 0, cos(az))
  return new THREE.Vector3(-Math.sin(az) * h, Math.sin(el), Math.cos(az) * h).normalize();
}

/** 把罗盘方位角归一化到 [0, 360) */
export function normalizeCompassAngle(azimuthDeg: number): number {
  return ((azimuthDeg % 360) + 360) % 360;
}

/** 把任意小时归一化到 [0, 24) */
export function normalizeSolarHour(hour: number): number {
  return ((hour % 24) + 24) % 24;
}

/** 12 月太阳赤纬（度，Cooper 公式；δ ≈ -22.1° ~ -23.44°，冬至最负） */
export function solarDeclination(dayOfDecember: number): number {
  const day = THREE.MathUtils.clamp(Math.round(dayOfDecember), SOLAR_DAY_MIN, SOLAR_DAY_MAX);
  const dayOfYear = 334 + day;
  return EARTH_OBLIQUITY_DEG * Math.sin(THREE.MathUtils.degToRad((360 * (284 + dayOfYear)) / 365));
}

export interface SolarAngles {
  /** 相对地平线的仰角（度，负值为地平线下） */
  elevation: number;
  /** 罗盘方位角（度，0=北、90=东、180=南、270=西） */
  azimuth: number;
}

/** 北纬 45° 指定日期、真太阳时 → 太阳高度 / 方位（精度 0.1°） */
function solarAnglesRaw(hour: number, dayOfDecember = DEFAULT_SOLAR_DAY): SolarAngles {
  const t = normalizeSolarHour(hour);
  const phi = THREE.MathUtils.degToRad(SOLAR_LATITUDE_DEG);
  const delta = THREE.MathUtils.degToRad(solarDeclination(dayOfDecember));
  const H = THREE.MathUtils.degToRad(15 * (t - 12));
  const e = -Math.cos(delta) * Math.sin(H);
  const n = Math.cos(phi) * Math.sin(delta) - Math.sin(phi) * Math.cos(delta) * Math.cos(H);
  const u = Math.sin(phi) * Math.sin(delta) + Math.cos(phi) * Math.cos(delta) * Math.cos(H);
  return {
    elevation: THREE.MathUtils.radToDeg(Math.asin(THREE.MathUtils.clamp(u, -1, 1))),
    azimuth: normalizeCompassAngle(THREE.MathUtils.radToDeg(Math.atan2(e, n))),
  };
}

export function solarAnglesAtHour(
  hour: number,
  dayOfDecember = DEFAULT_SOLAR_DAY,
): SolarAngles {
  const raw = solarAnglesRaw(hour, dayOfDecember);
  return {
    elevation: Math.round(raw.elevation * 10) / 10,
    azimuth: Math.round(raw.azimuth * 10) / 10,
  };
}

/** 北纬 45° 指定日期、真太阳时 → 世界空间太阳单位方向 */
export function solarDirectionAtHour(
  hour: number,
  dayOfDecember = DEFAULT_SOLAR_DAY,
): THREE.Vector3 {
  const { elevation, azimuth } = solarAnglesAtHour(hour, dayOfDecember);
  return compassSunDirection(elevation, azimuth);
}

/**
 * 由太阳高度 / 方位反推真太阳时（0~24，精度 0.01h ≈ 36 秒）：
 * 在轨道上做最小角距离搜索，避免冬季方位角非 15°/h 线性带来的误差。
 */
export function solarHourFromAngles(
  elevationDeg: number,
  azimuthDeg: number,
  dayOfDecember = DEFAULT_SOLAR_DAY,
): number {
  const target = compassSunDirection(elevationDeg, azimuthDeg);
  let bestHour = 0;
  let bestScore = -Infinity;
  for (let step = 0; step < 24 * 100; step += 1) {
    const hour = step / 100;
    const dir = solarDirectionAtHour(hour, dayOfDecember);
    const score = target.dot(dir);
    if (score > bestScore) {
      bestScore = score;
      bestHour = hour;
    }
  }
  return normalizeSolarHour(Math.round(bestHour * 100) / 100);
}

/** 兼容旧调用名：仅由方位角按当天轨迹反推近似时刻（同方位角白天优先） */
export function hourFromAzimuth(
  azimuthDeg: number,
  dayOfDecember = DEFAULT_SOLAR_DAY,
): number {
  const target = normalizeCompassAngle(azimuthDeg);
  let bestHour = 0;
  let bestDiff = Infinity;
  for (let step = 0; step < 24 * 100; step += 1) {
    const hour = step / 100;
    const az = solarAnglesAtHour(hour, dayOfDecember).azimuth;
    const diff = Math.abs(((az - target + 540) % 360) - 180);
    if (diff < bestDiff - 1e-6) {
      bestDiff = diff;
      bestHour = hour;
    }
  }
  return normalizeSolarHour(Math.round(bestHour * 100) / 100);
}

export interface SolarDayInfo {
  day: number;
  /** 太阳赤纬（度） */
  declination: number;
  /** 日出真太阳时（小时） */
  sunrise: number;
  /** 日落真太阳时（小时） */
  sunset: number;
  /** 昼长（小时） */
  daylightHours: number;
  /** 正午最高高度角（度） */
  noonElevation: number;
  /** 日出方位角（度） */
  sunriseAzimuth: number;
  /** 日落方位角（度） */
  sunsetAzimuth: number;
  /** 午夜太阳高度角（度） */
  midnightElevation: number;
}

/** 12 月指定日的日照概况（日出 / 日落 / 正午高度 / 方位） */
export function solarDayInfo(dayOfDecember = DEFAULT_SOLAR_DAY): SolarDayInfo {
  const day = THREE.MathUtils.clamp(Math.round(dayOfDecember), SOLAR_DAY_MIN, SOLAR_DAY_MAX);
  const phi = THREE.MathUtils.degToRad(SOLAR_LATITUDE_DEG);
  const delta = THREE.MathUtils.degToRad(solarDeclination(day));
  const cosH0 = THREE.MathUtils.clamp(-Math.tan(phi) * Math.tan(delta), -1, 1);
  const h0 = THREE.MathUtils.radToDeg(Math.acos(cosH0)) / 15;
  const sunrise = 12 - h0;
  const sunset = 12 + h0;
  const noon = solarAnglesAtHour(12, day);
  const midnight = solarAnglesAtHour(0, day);
  return {
    day,
    declination: Math.round(solarDeclination(day) * 100) / 100,
    sunrise: Math.round(sunrise * 100) / 100,
    sunset: Math.round(sunset * 100) / 100,
    daylightHours: Math.round(2 * h0 * 100) / 100,
    noonElevation: noon.elevation,
    sunriseAzimuth: solarAnglesAtHour(sunrise, day).azimuth,
    sunsetAzimuth: solarAnglesAtHour(sunset, day).azimuth,
    midnightElevation: midnight.elevation,
  };
}

/** 把小时格式化为 HH:MM */
export function formatSolarHour(hour: number): string {
  const normalized = normalizeSolarHour(hour);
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

/** 是否为 12 月默认冬至日 */
export function isWinterSolstice(dayOfDecember = DEFAULT_SOLAR_DAY): boolean {
  return Math.round(dayOfDecember) === DEFAULT_SOLAR_DAY;
}
