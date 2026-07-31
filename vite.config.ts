import { defineConfig } from 'vite';

export default defineConfig({
  server: {
    proxy: {
      // OMR 辅助导入服务（npm run omr 单独起）
      '/api': 'http://127.0.0.1:8017',
    },
  },
});
