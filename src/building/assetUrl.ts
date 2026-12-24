/**
 * 古建资产 URL 解析（阶段 1 叠加层）
 * ---------------------------------------------------------------------------
 * building-main 是站点根部署（vite base 默认 '/'），Stage.tsx 里资产路径全部写死
 * `/models/...`、`/textures/...`。当前编辑器 vite 配置是 base: './'（产物可部署到
 * 任意子目录），根绝对路径在子路径部署下会 404，所以统一走 assetUrl()：
 *   - 开发（BASE_URL = '/'）      → '/models/pillar.glb'
 *   - 构建（BASE_URL = './'）     → './models/pillar.glb'（相对页面地址，支持子目录）
 *   - 显式 base（BASE_URL = '/x/'）→ '/x/models/pillar.glb'
 *
 * 只做字符串拼接，不碰 DOM / fetch；切页或改 base 后无需清缓存。
 */

/** 归一化 BASE_URL 为以 `/` 结尾的前缀（空值按根处理） */
function basePrefix(): string {
  const raw = (import.meta.env.BASE_URL as string | undefined) ?? '/';
  if (raw === './') return './';
  if (raw === '') return '/';
  return raw.endsWith('/') ? raw : `${raw}/`;
}

/**
 * 把资产相对路径（`models/pillar.glb` 或 `/models/pillar.glb`）解析为可请求 URL。
 * 保持 GLB 内部贴图的相对层级不变——调用方传入的路径必须仍以 models/、textures/ 开头。
 */
export function assetUrl(path: string): string {
  const clean = path.replace(/^\.?\/+/, '');
  return `${basePrefix()}${clean}`;
}
