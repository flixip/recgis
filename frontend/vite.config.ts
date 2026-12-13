import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

/**
 * 开发期：/api 代理到本地 gisserver（8001），前端只用相对路径。
 * 构建期：产物直接落进 minigis/webui/dist，由 gisserver 的 `/` 托管。
 *
 * 一份构建两个入口：index.html 是工作台，share.html 是只读分享页。
 * 共享 src/，不维护两套前端——分享页只是"哪几个口子开着"不一样。
 */
export default defineConfig({
  plugins: [react()],
  build: {
    outDir: '../minigis/webui/dist',
    emptyOutDir: true,
    // 两个入口共用 styles.css：按入口切 CSS 会把它判给工作台那个 chunk，
    // 分享页就只剩自己的那点皮、基础样式全丢。合成一份，谁引谁拿全
    cssCodeSplit: false,
    rollupOptions: {
      input: {
        main: 'index.html',
        share: 'share.html',
      },
    },
  },
  server: {
    port: 5173,
    proxy: { '/api': 'http://127.0.0.1:8001' },
  },
})
