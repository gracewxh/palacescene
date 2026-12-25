import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SOLAR_DAY,
  SOLAR_LATITUDE_DEG,
  SOLAR_MONTH,
  SOLAR_NOON_ELEVATION,
  compassDirectionLabel,
  compassSunDirection,
  formatSolarHour,
  hourFromAzimuth,
  normalizeCompassAngle,
  solarAnglesAtHour,
  solarDayInfo,
  solarDeclination,
  solarDirectionAtHour,
  solarHourFromAngles,
} from './solarPath';

describe('罗盘方位与世界太阳方向', () => {
  it('0°=北(+Z)、90°=东(-X)、180°=南(-Z)、270°=西(+X)：面向北左西右东，与台阶 -Z=南 一致', () => {
    const north = compassSunDirection(0, 0);
    const east = compassSunDirection(0, 90);
    const south = compassSunDirection(0, 180);
    const west = compassSunDirection(0, 270);
    expect(north.x).toBeCloseTo(0, 6);
    expect(north.z).toBeCloseTo(1, 6);
    expect(east.x).toBeCloseTo(-1, 6);
    expect(east.z).toBeCloseTo(0, 6);
    expect(south.x).toBeCloseTo(0, 6);
    expect(south.z).toBeCloseTo(-1, 6);
    expect(west.x).toBeCloseTo(1, 6);
    expect(west.z).toBeCloseTo(0, 6);
  });

  it('仰角决定 y 分量且保持单位向量', () => {
    const up = compassSunDirection(45, 90);
    expect(up.y).toBeCloseTo(Math.SQRT1_2, 6);
    expect(up.x).toBeCloseTo(-Math.SQRT1_2, 6);
    expect(up.length()).toBeCloseTo(1, 6);
    const below = compassSunDirection(-30, 270);
    expect(below.y).toBeCloseTo(-0.5, 6);
    expect(below.x).toBeCloseTo(Math.sqrt(3) / 2, 6);
  });
});

describe('北纬 45° · 12 月太阳轨迹（天文计算）', () => {
  it('纬度 45°N、12 月冬至赤纬 ≈ -23.44°', () => {
    expect(SOLAR_LATITUDE_DEG).toBe(45);
    expect(SOLAR_MONTH).toBe(12);
    expect(DEFAULT_SOLAR_DAY).toBe(21);
    expect(solarDeclination(21)).toBeCloseTo(-23.44, 1);
    expect(solarDeclination(1)).toBeGreaterThan(solarDeclination(21));
    expect(solarDeclination(31)).toBeGreaterThan(solarDeclination(21));
  });

  it('冬至日 07:43 东南升、12:00 正南 21.6°、16:17 西南落、00:00 正北地下', () => {
    const info = solarDayInfo(21);
    expect(info.sunrise).toBeCloseTo(7.71, 1);
    expect(info.sunset).toBeCloseTo(16.29, 1);
    expect(info.daylightHours).toBeCloseTo(8.58, 1);
    expect(info.noonElevation).toBeCloseTo(21.6, 1);
    expect(info.sunriseAzimuth).toBeCloseTo(124.2, 0);
    expect(info.sunsetAzimuth).toBeCloseTo(235.8, 0);
    expect(info.midnightElevation).toBeCloseTo(-68.4, 0);
    expect(SOLAR_NOON_ELEVATION).toBeCloseTo(21.6, 1);

    const noon = solarAnglesAtHour(12, 21);
    expect(noon.azimuth).toBe(180);
    expect(noon.elevation).toBeCloseTo(21.6, 1);
    expect(solarDirectionAtHour(12, 21).z).toBeLessThan(0); // 正午在正南(-Z)

    const midnight = solarAnglesAtHour(0, 21);
    expect(midnight.azimuth).toBe(0);
    expect(midnight.elevation).toBeCloseTo(-68.4, 0);
    expect(solarDirectionAtHour(0, 21).z).toBeGreaterThan(0); // 午夜太阳在正北(+Z)地下
  });

  it('日出前 / 日落后在地平线下，白天位于南天且方位从东南经南转向西南', () => {
    const sunrise = solarDayInfo(21).sunrise;
    const sunset = solarDayInfo(21).sunset;
    expect(solarAnglesAtHour(sunrise - 0.5).elevation).toBeLessThan(0);
    expect(solarAnglesAtHour(sunset + 0.5).elevation).toBeLessThan(0);
    expect(solarAnglesAtHour(10).elevation).toBeGreaterThan(0);
    expect(solarAnglesAtHour(14).elevation).toBeGreaterThan(0);

    const morning = solarAnglesAtHour(9);
    const afternoon = solarAnglesAtHour(15);
    expect(morning.azimuth).toBeGreaterThan(90);
    expect(morning.azimuth).toBeLessThan(180);
    expect(afternoon.azimuth).toBeGreaterThan(180);
    expect(afternoon.azimuth).toBeLessThan(270);
    expect(morning.elevation).toBeCloseTo(afternoon.elevation, 0);
    expect(morning.azimuth + afternoon.azimuth).toBeCloseTo(360, 0);
  });

  it('全天方位角走满 360° 且高度 / 方位可反推时刻', () => {
    let directionTurn = 0;
    let prevAz = solarAnglesAtHour(0).azimuth;
    for (let step = 1; step <= 24 * 20; step += 1) {
      const az = solarAnglesAtHour(step / 20).azimuth;
      const delta = ((az - prevAz + 540) % 360) - 180;
      directionTurn += delta;
      prevAz = az;
    }
    expect(Math.abs(directionTurn)).toBeCloseTo(360, 0);

    for (const hour of [0, 3, 7.71, 9, 12, 14.5, 16.29, 20, 23.5]) {
      const { elevation, azimuth } = solarAnglesAtHour(hour);
      const recovered = solarHourFromAngles(elevation, azimuth);
      expect(Math.abs(recovered - hour)).toBeLessThan(0.1);
    }
    expect(solarAnglesAtHour(24)).toEqual(solarAnglesAtHour(0));
    expect(solarAnglesAtHour(25)).toEqual(solarAnglesAtHour(1));
  });

  it('时刻与中文方位格式化，以及旧接口兼容', () => {
    expect(formatSolarHour(7.71)).toBe('07:43');
    expect(formatSolarHour(12.5)).toBe('12:30');
    expect(formatSolarHour(24)).toBe('00:00');
    expect(compassDirectionLabel(90)).toBe('东');
    expect(compassDirectionLabel(180)).toBe('南');
    expect(compassDirectionLabel(270)).toBe('西');
    expect(compassDirectionLabel(0)).toBe('北');
    expect(normalizeCompassAngle(-90)).toBe(270);
    expect(hourFromAzimuth(180)).toBeCloseTo(12, 1);
    expect(compassDirectionLabel(solarAnglesAtHour(hourFromAzimuth(180)).azimuth)).toBe('南');
  });
});
