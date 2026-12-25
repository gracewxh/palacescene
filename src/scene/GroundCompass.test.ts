import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SOLAR_DAY,
  compassSunDirection,
  solarAnglesAtHour,
  solarDayInfo,
} from '../ocean/solarPath';
import { GroundCompass } from './GroundCompass';

describe('地面指南针与 12 月太阳轨迹弧线', () => {
  it('构造时挂到场景，dispose 时完整移除', () => {
    const scene = new THREE.Scene();
    const compass = new GroundCompass(scene, { x: 2, z: 5, groundY: 1.5 });
    expect(scene.getObjectByName('ground-compass')).toBe(compass.root);
    expect(compass.root.position.toArray()).toEqual([2, 1.5, 5]);
    expect(compass.getDay()).toBe(DEFAULT_SOLAR_DAY);
    expect(scene.getObjectByName('compass-solar-arc')).toBeDefined();
    expect(scene.getObjectByName('compass-day-arc')).toBeDefined();
    expect(scene.getObjectByName('compass-horizon-ring')).toBeDefined();
    expect(scene.getObjectByName('compass-sun-needle')).toBeDefined();

    compass.dispose();
    expect(scene.getObjectByName('ground-compass')).toBeUndefined();
  });

  it('太阳指针朝向与罗盘方位角一致，夜间隐藏太阳球', () => {
    const scene = new THREE.Scene();
    const compass = new GroundCompass(scene);
    const needle = compass.root.getObjectByName('compass-sun-needle') as THREE.Mesh;
    const marker = compass.root.getObjectByName('compass-sun-marker') as THREE.Group;

    const noon = solarAnglesAtHour(12);
    compass.update(compassSunDirection(noon.elevation, noon.azimuth));
    expect(Math.abs(needle.rotation.y)).toBeCloseTo(Math.PI, 5); // 正午指向正南(-Z)
    expect(marker.visible).toBe(true);
    const shadowTip = compass.root.getObjectByName('compass-shadow-tip') as THREE.Group;
    expect(shadowTip.visible).toBe(true);
    expect(shadowTip.position.x).toBeCloseTo(0, 2);
    expect(shadowTip.position.z).toBeGreaterThan(2.5); // 冬至正午长影朝正北(+Z)

    const morning = solarAnglesAtHour(9);
    compass.update(compassSunDirection(morning.elevation, morning.azimuth));
    expect(needle.rotation.y).toBeCloseTo(-THREE.MathUtils.degToRad(morning.azimuth), 5);

    const midnight = solarAnglesAtHour(0);
    compass.update(compassSunDirection(midnight.elevation, midnight.azimuth));
    expect(marker.visible).toBe(false);
    expect(needle.rotation.y).toBeCloseTo(0, 5); // 午夜指向正北(+Z)

    compass.dispose();
  });

  it('白天弧线覆盖冬至日出到日落，正午标记指向正南上空', () => {
    const scene = new THREE.Scene();
    const compass = new GroundCompass(scene, { arcRadius: 20 });
    const arc = compass.root.getObjectByName('compass-day-arc') as THREE.Line;
    const pos = arc.geometry.getAttribute('position');
    expect(pos.count).toBeGreaterThan(100);

    const info = solarDayInfo(DEFAULT_SOLAR_DAY);
    const first = new THREE.Vector3().fromBufferAttribute(pos, 0);
    const last = new THREE.Vector3().fromBufferAttribute(pos, pos.count - 1);
    expect(Math.abs(first.length() - 20)).toBeLessThan(0.01);
    expect(Math.abs(last.length() - 20)).toBeLessThan(0.01);
    expect(Math.abs(first.y)).toBeLessThan(0.05);
    expect(Math.abs(last.y)).toBeLessThan(0.05);
    expect(first.x).toBeLessThan(0); // 东南升起（东 = -X）
    expect(first.z).toBeLessThan(0); // 南 = -Z
    expect(last.x).toBeGreaterThan(0); // 西南落下（西 = +X）
    expect(last.z).toBeLessThan(0); // 南 = -Z

    const noonAngles = solarAnglesAtHour(12);
    const noonDir = compassSunDirection(noonAngles.elevation, noonAngles.azimuth);
    const marks = compass.root.children
      .find((c) => c.name === 'compass-solar-arc')
      ?.children.filter((c) => typeof c.userData.hour === 'string') ?? [];
    expect(marks).toHaveLength(3);
    const noonMark = marks.find((c) => c.userData.hour === '12:00');
    expect(noonMark).toBeDefined();
    expect(noonMark?.position.x).toBeCloseTo(noonDir.x * 20, 2);
    expect(noonMark?.position.y).toBeCloseTo(noonDir.y * 20, 2);
    expect(noonMark?.position.z).toBeCloseTo(noonDir.z * 20, 2);
    expect(info.noonElevation).toBeGreaterThan(20);

    compass.setArcVisible(false);
    expect(arc.parent?.visible).toBe(false);
    compass.dispose();
  });

  it('切换 12 月日期重建弧线并夹紧日期范围', () => {
    const scene = new THREE.Scene();
    const compass = new GroundCompass(scene);
    compass.setDay(1);
    expect(compass.getDay()).toBe(1);
    compass.setDay(40);
    expect(compass.getDay()).toBe(31);
    compass.dispose();
  });
});
