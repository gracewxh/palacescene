/**
 * 涂刷材质 spec 解析（Paint 工具）：预设 / 纯色 / 自定义贴图。
 *
 * spec 约定（与存档 materialId 字段一致）：
 * - 预设 id：'brick' / 'plaster' / 'concrete' / 'wood' / 'stone' / 'tile'；
 * - 纯色：'color:#rrggbb'（取色器 / 颜色输入框）；
 * - 自定义贴图：'custom:<id>'（引用场景 customTextures 数组里的记录）。
 */
import type { CustomTexture } from '../types';

export const PAINT_COLOR_PREFIX = 'color:';
export const PAINT_CUSTOM_PREFIX = 'custom:';

export interface PaintPreset {
  id: string;
  label: string;
  color: number;
}

/** 内置材质预设（纯色近似；贴图由后续材质库接入后替换为纹理） */
export const PAINT_PRESETS: readonly PaintPreset[] = [
  { id: 'brick', label: '红砖', color: 0xa65e4a },
  { id: 'plaster', label: '白灰', color: 0xdedbd3 },
  { id: 'concrete', label: '混凝土', color: 0x9c9c98 },
  { id: 'wood', label: '木饰面', color: 0x8a6a46 },
  { id: 'stone', label: '石材', color: 0x9a978f },
  { id: 'tile', label: '灰瓦', color: 0x4a5054 },
];

/** 自定义贴图未加载像素时的占位底色 */
export const CUSTOM_TEX_FALLBACK_COLOR = 0xd8d3c8;

export function paintPresetById(id: string): PaintPreset | undefined {
  return PAINT_PRESETS.find((p) => p.id === id);
}

/** 把 0xRRGGBB / '#rrggbb' / 'rrggbb' 规范成 'color:#rrggbb'；非法返回 null */
export function formatColorSpec(hexOrCss: number | string): string | null {
  if (typeof hexOrCss === 'number' && Number.isFinite(hexOrCss)) {
    const hex = Math.max(0, Math.min(0xffffff, Math.round(hexOrCss)));
    return `${PAINT_COLOR_PREFIX}#${hex.toString(16).padStart(6, '0')}`;
  }
  if (typeof hexOrCss === 'string') {
    const m = /^#?([0-9a-fA-F]{6})$/.exec(hexOrCss.trim());
    if (m) return `${PAINT_COLOR_PREFIX}#${m[1].toLowerCase()}`;
  }
  return null;
}

/** 解析 'color:#rrggbb' 为数字颜色；非法返回 null */
export function parseColorSpec(spec: string): number | null {
  if (!spec.startsWith(PAINT_COLOR_PREFIX)) return null;
  const m = /^#?([0-9a-fA-F]{6})$/.exec(spec.slice(PAINT_COLOR_PREFIX.length).trim());
  return m ? parseInt(m[1], 16) : null;
}

export interface ParsedPaintSpec {
  spec: string;
  color: number;
  /** preset / color / custom */
  kind: 'preset' | 'color' | 'custom';
}

/**
 * 校验并解析笔刷 spec：
 * - 预设 → 预设色；纯色 → 解析色；自定义贴图 → 校验 id 存在，颜色用占位底色；
 * - 非法 spec 返回 null（调用方保持旧笔刷并提示）。
 */
export function parsePaintSpec(
  spec: string,
  customTextures: readonly CustomTexture[] = [],
): ParsedPaintSpec | null {
  if (typeof spec !== 'string') return null;
  const trimmed = spec.trim();
  if (trimmed.length === 0) return null;

  const preset = paintPresetById(trimmed);
  if (preset) return { spec: trimmed, color: preset.color, kind: 'preset' };

  const color = parseColorSpec(trimmed);
  if (color !== null)
    return {
      spec: `${PAINT_COLOR_PREFIX}#${color.toString(16).padStart(6, '0')}`,
      color,
      kind: 'color',
    };

  if (trimmed.startsWith(PAINT_CUSTOM_PREFIX)) {
    const id = trimmed.slice(PAINT_CUSTOM_PREFIX.length);
    if (id.length > 0 && customTextures.some((t) => t.id === id)) {
      return { spec: `custom:${id}`, color: CUSTOM_TEX_FALLBACK_COLOR, kind: 'custom' };
    }
  }
  return null;
}

/** 自定义贴图 id 生成（Paint 面板导入本地图片时使用；不依赖 DOM） */
export function makeCustomTextureId(seq: number): string {
  return `tex${Math.max(1, Math.round(seq))}`;
}
