import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

/**
 * 一份源码、三种装配形态，用**入口**分开，不用运行期的 `if (mode)`：
 *
 * - 默认（工作台）：index.html + share.html → `minigis/webui/dist`，由 gisserver 托管
 *   （`/` 是工作台，`/s/<token>` 是只读页）；
 * - `--mode dsh`（插件产物）：embed.html + plugin.html → `frontend/dist-dsh`，再把整份
 *   产物拷进 dsh 插件的 `web-dist`。这一份编译期就到不了 editor/，所以"工程控制界面
 *   隐藏"不是 CSS 遮出来的。
 *
 * 两个 dsh 入口的分工：
 * - `embed`：一屏只读地图（最小壳，给"嵌到别人页面里看一张图"）；
 * - `plugin`：削弱版工作台（catalog / 地图 / 属性面板），dsh 右栏用这个。
 *
 * 插件页必须 `base: './'`：宿主把页面挂在 `/api/minigis/plugin`，产物按原路径挂在
 * `/api/minigis/assets/...`；绝对路径 `/assets/...` 会 404。入口 chunk 之间也靠这个
 * 相对基址找兄弟文件（`import "./Viewer-x.js"`），宿主不必改写 HTML 或 JS。
 */
export default defineConfig(({ mode }) => {
  const dsh = mode === 'dsh'
  const input: Record<string, string> = dsh
    ? { embed: 'embed.html', plugin: 'plugin.html' }
    : { start: 'start.html', main: 'index.html', share: 'share.html' }

  return {
    plugins: [react()],
    base: dsh ? './' : '/',
    build: {
      outDir: dsh ? 'dist-dsh' : '../minigis/webui/dist',
      emptyOutDir: true,
      // 三个入口共用 styles.css：按入口切 CSS 会把它判给其中一个 chunk，
      // 别的入口就只剩自己的那点皮、基础样式全丢。合成一份，谁引谁拿全。
      cssCodeSplit: false,
      rollupOptions: { input },
    },
    server: {
      port: 5173,
      proxy: { '/api': 'http://127.0.0.1:8001' },
    },
  }
})