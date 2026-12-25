import { describe, expect, it } from 'vitest';
import {
  SOLAR_NOON_ELEVATION,
  compassDirectionLabel,
  compassSunDirection,
  formatSolarHour,
  hourFromAzimuth,
  normalizeCompassAngle,
  solarAnglesAtHour,
} from './solarPath';

describe('罗盘方位与世界太阳方向', () => {
  it('0°=北(+Z)、90°=东(+X)、180°=南(-Z)、270°=西(-X)', () => {
    const north = compassSunDirection(0, 0);
    const east = compassSunDirection(0, 90);
    const south = compassSunDirection(0, 180);
    const west = compassSunDirection(0, 270);
    expect(north.x).toBeCloseTo(0, 6);
    expect(north.z).toBeCloseTo(1, 6);
    expect(east.x).toBeCloseTo(1, 6);
    expect(east.z).toBeCloseTo(0, 6);
    expect(south.x).toBeCloseTo(0, 6);
    expect(south.z).toBeCloseTo(-1, 6);
    expect(west.x).toBeCloseTo(-1, 6);
    expect(west.z).toBeCloseTo(0, 6);
  });

  it('仰角决定 y 分量且保持单位向量', () => {
    const up = compassSunDirection(45, 90);
    expect(up.y).toBeCloseTo(Math.SQRT1_2, 6);
    expect(up.x).toBeCloseTo(Math.SQRT1_2, 6);
    expect(up.length()).toBeCloseTo(1, 6);
    const below = compassSunDirection(-30, 270);
    expect(below.y).toBeCloseTo(-0.5, 6);
    expect(below.x).toBeCloseTo(-Math.sqrt(3) / 2, 6);
  });
});

describe('24 小时 / 360° 太阳轨迹', () => {
  it('06:00 东升、12:00 南中、18:00 西落、00:00 北夜，方位角一圈 360°', () => {
    const dawn = solarAnglesAtHour(6);
    const noon = solarAnglesAtHour(12);
    const dusk = solarAnglesAtHour(18);
    const midnight = solarAnglesAtHour(0);

    expect(dawn).toEqual({ elevation: 0, azimuth: 90 });
    expect(noon).toEqual({ elevation: SOLAR_NOON_ELEVATION, azimuth: 180 });
    expect(dusk).toEqual({ elevation: 0, azimuth: 270 });
    expect(midnight).toEqual({ elevation: -SOLAR_NOON_ELEVATION, azimuth: 0 });

    // 日出后太阳确实在东半球（+X），日落前在西半球（-X）
    expect(compassSunDirection(solarAnglesAtHour(7).elevation, solarAnglesAtHour(7).azimuth).x).toBeGreaterThan(0);
    expect(compassSunDirection(solarAnglesAtHour(17).elevation, solarAnglesAtHour(17).azimuth).x).toBeLessThan(0);
    // 正午太阳在南侧（-Z）
    expect(compassSunDirection(noon.elevation, noon.azimuth).z).toBeLessThan(0);
  });

  it('每小时推进 15°，24 小时刚好 360° 且时刻回绕', () => {
    for (let hour = 0; hour < 24; hour += 1) {
      expect(solarAnglesAtHour(hour).azimuth).toBe(hour * 15);
    }
    expect(solarAnglesAtHour(24)).toEqual(solarAnglesAtHour(0));
    expect(solarAnglesAtHour(25).azimuth).toBe(15);
    expect(hourFromAzimuth(90)).toBe(6);
    expect(hourFromAzimuth(180)).toBe(12);
    expect(hourFromAzimuth(360)).toBe(0);
    expect(normalizeCompassAngle(-90)).toBe(270);
  });

  it('时刻与中文方位格式化', () => {
    expect(formatSolarHour(6)).toBe('06:00');
    expect(formatSolarHour(12.5)).toBe('12:30');
    expect(formatSolarHour(24)).toBe('00:00');
    expect(compassDirectionLabel(90)).toBe('东');
    expect(compassDirectionLabel(180)).toBe('南');
    expect(compassDirectionLabel(270)).toBe('西');
    expect(compassDirectionLabel(0)).toBe('北');
  });
});
