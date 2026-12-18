import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

/** 后端本地地址：`vite dev` 把 /api 与 /uploads 代理过去；线上由 Nginx 同域反代，无需区分 */
const API_TARGET = process.env.VITE_API_TARGET ?? 'http://127.0.0.1:3100';

export default defineConfig({
  base: '/kitchen/',
  plugins: [react()],
  server: {
    port: 5173,
    host: '127.0.0.1',
    proxy: {
      '/api': { target: API_TARGET, changeOrigin: false },
      '/uploads': { target: API_TARGET, changeOrigin: false },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
    target: 'es2020',
  },
});
