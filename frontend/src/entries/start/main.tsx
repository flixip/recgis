/** 开始页入口：先选一张图（或先看一眼某个服务），再进工作台。
 *
 * 这一页刻意不加载 editor/——它只是"一个大窗口里摆一个目录 + 一块预览"，
 * 拿的是 catalog / maps / services 与只读投影这几条端点。
 */
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { applyTheme, initialTheme } from '../../theme'
import '../../styles.css'
import './start.css'
import { StartPage } from './StartPage'

// 开始页也是独立入口：进 React 之前先把上次选的主题挂到 <html>，避免先闪一下浅色
applyTheme(initialTheme())

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <StartPage />
  </StrictMode>,
)