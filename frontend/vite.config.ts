import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

/**
 * 一份源码、三种装配形态，用**入口**分开，不用运行期的 `if (mode)`：
 *
 * - 默认（工作台）：index.html + share.html → `minigis/webui/dist`，由 gisserver 托管
 *   （`/` 是工作台，`/s/<token>` 是只读页）；
 * - `--mode dsh`（插件页）：只有 embed.html → `frontend/dist-embed`，再把产物拷进
 *   dsh 插件的 `web-dist`。这一份编译期就到不了 editor/，所以"工程控制界面隐藏"
 *   不是 CSS 遮出来的。
 *
 * 插件页必须 `base: './'`：宿主把页面挂在 `api/xxx/asset?name=` 这类前缀下，
 * 绝对路径 `/assets/...` 会 404——这也是 dsh-vrms 那边非得改写 html 的原因，
 * 相对路径省掉这一步。
 */
export default defineConfig(({ mode }) => {
  const embed = mode === 'dsh'
  const input: Record<string, string> = embed
    ? { embed: 'embed.html' }
    : { main: 'index.html', share: 'share.html' }

  return {
    plugins: [react()],
    base: embed ? './' : '/',
    build: {
      outDir: embed ? 'dist-embed' : '../minigis/webui/dist',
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