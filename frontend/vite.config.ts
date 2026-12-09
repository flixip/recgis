import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

/**
 * 开发期：/api 代理到本地 gisserver（8001），前端只用相对路径。
 * 构建期：产物直接落进 minigis/webui/dist，由 gisserver 的 `/` 托管。
 */
export default defineConfig({
  plugins: [react()],
  build: { outDir: '../minigis/webui/dist', emptyOutDir: true },
  server: {
    port: 5173,
    proxy: { '/api': 'http://127.0.0.1:8001' },
  },
})
