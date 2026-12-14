/** 工作台入口：唯一会加载 editor/ 的那一页。leaflet.css 归 view/MapCanvas 自己带。 */
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '../../styles.css'
import { App } from '../../editor/App'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
