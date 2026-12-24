/**
 * 项目库展示 / 命名纯函数（第 7 步 · 5）单元测试：
 * 相对时间、体积、统计、卡片 meta 行、同名序号、保存时间文案。
 */
import { describe, expect, it } from 'vitest';
import {
  computeProjectStats,
  formatProjectMeta,
  formatProjectSize,
  formatRelTime,
  formatSavedAt,
  uniqueProjectName,
} from './projectFormat';
import { createEmptyScene } from '../serializer/serializer';

describe('formatRelTime（相对时间）', () => {
  const now = new Date('2026-03-15T15:30:00').getTime();

  it('刚刚 / N 分钟前', () => {
    expect(formatRelTime(now - 5_000, now)).toBe('刚刚');
    expect(formatRelTime(now, now)).toBe('刚刚');
    expect(formatRelTime(now - 60_000, now)).toBe('1 分钟前');
    expect(formatRelTime(now - 59 * 60_000, now)).toBe('59 分钟前');
  });

  it('今天 / 昨天带 HH:MM', () => {
    const today = new Date('2026-03-15T09:05:00').getTime();
    expect(formatRelTime(today, now)).toBe('今天 09:05');
    const yesterday = new Date('2026-03-14T23:59:00').getTime();
    expect(formatRelTime(yesterday, now)).toBe('昨天 23:59');
  });

  it('今年更早显示 M 月 D 日，跨年显示 YYYY-MM-DD', () => {
    expect(formatRelTime(new Date('2026-03-13T08:00:00').getTime(), now)).toBe('3 月 13 日');
    expect(formatRelTime(new Date('2026-01-02T08:00:00').getTime(), now)).toBe('1 月 2 日');
    expect(formatRelTime(new Date('2025-12-31T08:00:00').getTime(), now)).toBe('2025-12-31');
  });

  it('非法 / 0 时间戳显示占位符', () => {
    expect(formatRelTime(0, now)).toBe('—');
    expect(formatRelTime(Number.NaN, now)).toBe('—');
  });
});

describe('formatProjectSize / formatSavedAt', () => {
  it('体积按 B / KB / MB 分级', () => {
    expect(formatProjectSize(0)).toBe('');
    expect(formatProjectSize(512)).toBe('512 B');
    expect(formatProjectSize(2048)).toBe('2 KB');
    expect(formatProjectSize(1.5 * 1024 * 1024)).toBe('1.5 MB');
    expect(formatProjectSize(Number.NaN)).toBe('');
  });

  it('保存时间显示「已保存 HH:MM」，缺失时退回「已保存」', () => {
    expect(formatSavedAt(new Date('2026-03-15T09:07:00').getTime())).toBe('已保存 09:07');
    expect(formatSavedAt(null)).toBe('已保存');
  });
});

describe('computeProjectStats / formatProjectMeta', () => {
  it('统计墙段 / 楼板（房间）/ 楼层 / 对象（家具 + 树）', () => {
    const data = createEmptyScene('统计');
    data.levels = [
      { id: 1, name: '1 层' },
      { id: 2, name: '2 层' },
    ];
    data.walls = [
      {
        level: 1,
        a: { x: 0, z: 0 },
        b: { x: 4, z: 0 },
        color: 0xdedbd3,
        materialId: 'plaster',
        innerMaterialId: 'plaster',
        innerNrm: null,
        innerUserSet: false,
        windows: [],
        doors: [],
      },
    ];
    data.slabs = [
      {
        level: 1,
        polygonPts: [
          { x: 0, z: 0 },
          { x: 4, z: 0 },
          { x: 4, z: 4 },
          { x: 0, z: 4 },
        ],
        color: 0xffffff,
        materialId: 'wood',
        ceilExists: true,
        ceilColor: null,
        ceilMaterialId: null,
      },
    ];
    data.trees = [{ level: 1, x: 1, z: 1, fileName: '默认小树' }];
    data.items = [
      { level: 1, x: 2, z: 2, ry: 0, y: 0, scale: 1, fileName: '家具' },
      { level: 1, x: 3, z: 2, ry: 0, y: 0, scale: 1, fileName: '家具' },
    ];
    expect(computeProjectStats(data)).toEqual({ walls: 1, rooms: 1, floors: 2, placed: 3 });
  });

  it('卡片 meta：相对时间 · N 层 · N 段墙 · N 个对象 · 大小（空项省略）', () => {
    const now = Date.now();
    expect(
      formatProjectMeta({
        updatedAt: now - 5_000,
        stats: { floors: 2, walls: 5, placed: 3, rooms: 1 },
        size: 2048,
      }),
    ).toBe('刚刚 · 2 层 · 5 段墙 · 3 个对象 · 2 KB');
    // 空项目只有时间
    expect(
      formatProjectMeta({
        updatedAt: now - 5_000,
        stats: { floors: 1, walls: 0, placed: 0, rooms: 0 },
        size: 0,
      }),
    ).toBe('刚刚 · 1 层');
    expect(formatProjectMeta({ updatedAt: now - 5_000 })).toBe('刚刚');
  });
});

describe('uniqueProjectName（同名加序号）', () => {
  it('不重名原样返回；重名从 2 开始递增', () => {
    expect(uniqueProjectName('未命名项目', [])).toBe('未命名项目');
    expect(uniqueProjectName('未命名项目', ['未命名项目'])).toBe('未命名项目 2');
    expect(uniqueProjectName('未命名项目', ['未命名项目', '未命名项目 2'])).toBe('未命名项目 3');
    expect(uniqueProjectName('未命名项目', ['未命名项目', '未命名项目 3'])).toBe('未命名项目 2');
    expect(uniqueProjectName('  ', [])).toBe('未命名项目');
    expect(uniqueProjectName(' 小屋 ', [])).toBe('小屋');
  });
});
