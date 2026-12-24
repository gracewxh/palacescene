import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // 逻辑与构建器测试在 node 环境运行；UI 挂载测试在文件顶部用
    // `// @vitest-environment jsdom` 单独切到 jsdom，不需要全局开启
    environment: 'node',
    include: ['src/**/*.test.{ts,tsx}'],
  },
});
