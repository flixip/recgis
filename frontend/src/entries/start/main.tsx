/** 开始页入口：先选一张图（或先看一眼某个服务），再进工作台。
 *
 * 这一页刻意不加载 editor/——它只是"一个大窗口里摆一个目录 + 一块预览"，
 * 拿的是 catalog / maps / services 与只读投影这几条端点。
 */
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '../../styles.css'
import './start.css'
import { StartPage } from './StartPage'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <StartPage />
  </StrictMode>,
)