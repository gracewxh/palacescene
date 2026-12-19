import { defineConfig, devices } from '@playwright/test';

/**
 * Playwright E2E 配置：
 * - 启动 Vite 开发服务器（固定端口，避免与本地 5173 冲突）；
 * - 使用本机 Edge（channel: 'msedge'）无头运行，无需额外下载浏览器内核；
 * - 只跑 e2e/ 目录下的 *.spec.ts。
 */
const PORT = 5188;
/** 设置 E2E_BASE_URL 可对已启动的服务（例如 vite preview 的 dist 产物）跑同一套用例 */
const EXTERNAL_URL = process.env.E2E_BASE_URL;
const BASE_URL = EXTERNAL_URL ?? `http://127.0.0.1:${PORT}`;

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.spec.ts',
  fullyParallel: false,
  workers: 1,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: [['list']],
  use: {
    baseURL: BASE_URL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    viewport: { width: 1280, height: 720 },
  },
  projects: [
    {
      name: 'edge',
      use: { ...devices['Desktop Edge'], channel: 'msedge' },
    },
  ],
  webServer: EXTERNAL_URL
    ? undefined
    : {
        command: `npm run dev -- --host 127.0.0.1 --port ${PORT} --strictPort`,
        url: BASE_URL,
        reuseExistingServer: true,
        timeout: 120_000,
      },
});
