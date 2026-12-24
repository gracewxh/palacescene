import { fileURLToPath, URL } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  // 相对路径产物：dist 可直接部署到任意站点根路径或子目录
  base: './',
  plugins: [react()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    port: 5173,
    strictPort: false,
  },
  build: {
    target: 'es2022',
    // 关闭 sourcemap：每次构建约 7.2MB，且旧产物未清空时会不断堆积
    sourcemap: false,
  },
});
