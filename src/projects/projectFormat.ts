/**
 * 项目库展示与命名的纯函数（不依赖 React / store）：
 * - computeProjectStats：卡片上的 层数 / 墙数 / 房间数 / 对象数统计；
 * - formatRelTime：刚刚 / N 分钟前 / 今天 HH:MM / 昨天 HH:MM / M 月 D 日 / YYYY-MM-DD；
 * - formatProjectSize：保存体积（B / KB / MB）；
 * - uniqueProjectName：新建 / 导入时同名自动加序号（未命名项目 2、未命名项目 3 …）。
 */
import type { SceneData } from '../types';

export interface ProjectStats {
  walls: number;
  rooms: number;
  floors: number;
  placed: number;
}

/** 与存档 / 场景 store 字段一一对应：墙段数、楼板（房间）数、楼层数、已摆放对象数（家具 + 树） */
export function computeProjectStats(data: SceneData): ProjectStats {
  return {
    walls: data.walls.length,
    rooms: data.slabs.length,
    floors: data.levels.length,
    placed: data.items.length + data.trees.length,
  };
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

/** 项目更新时间 → 相对时间文案（now 可注入便于测试） */
export function formatRelTime(timestamp: number, now: number = Date.now()): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return '—';
  const diff = now - timestamp;
  if (diff < 60e3) return '刚刚';
  if (diff < 3600e3) return `${Math.floor(diff / 60e3)} 分钟前`;

  const date = new Date(timestamp);
  const hm = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const todayStart = today.getTime();
  if (timestamp >= todayStart) return `今天 ${hm}`;
  if (timestamp >= todayStart - 864e5) return `昨天 ${hm}`;
  if (date.getFullYear() === new Date(now).getFullYear()) {
    return `${date.getMonth() + 1} 月 ${date.getDate()} 日`;
  }
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

/** 字节数 → 可读体积（不足 1KB 显示 B，不足 1MB 显示整数 KB，否则 1 位小数 MB） */
export function formatProjectSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** 卡片 meta 行：相对时间 · N 层 · N 段墙 · N 个对象 · 大小（空项自动省略） */
export function formatProjectMeta(meta: {
  updatedAt: number;
  stats?: ProjectStats;
  size?: number;
}): string {
  const parts: string[] = [formatRelTime(meta.updatedAt)];
  if (meta.stats) {
    if (meta.stats.floors > 0) parts.push(`${meta.stats.floors} 层`);
    if (meta.stats.walls > 0) parts.push(`${meta.stats.walls} 段墙`);
    if (meta.stats.placed > 0) parts.push(`${meta.stats.placed} 个对象`);
  }
  if (meta.size && meta.size > 0) parts.push(formatProjectSize(meta.size));
  return parts.join(' · ');
}

/** 同名项目自动加序号：base → base 2 → base 3 …（existing 为已占用名字列表） */
export function uniqueProjectName(base: string, existing: readonly string[]): string {
  const trimmed = base.trim() || '未命名项目';
  const names = new Set(existing);
  if (!names.has(trimmed)) return trimmed;
  let index = 2;
  while (names.has(`${trimmed} ${index}`)) index += 1;
  return `${trimmed} ${index}`;
}

/** 保存状态时间文案：已保存 HH:MM */
export function formatSavedAt(timestamp: number | null): string {
  if (timestamp === null || !Number.isFinite(timestamp)) return '已保存';
  const d = new Date(timestamp);
  return `已保存 ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}
