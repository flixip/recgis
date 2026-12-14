/** 插件页入口：`plugin.html?base=http://127.0.0.1:8001&map=<id>`。
 *
 * 与 embed 的区别：embed 只是"一屏只读地图"，这一页是**削弱版工作台**——
 * 数据（catalog）、地图（doc）、显示（图例）三件事都在，但深度编辑（波段/分级/
 * 大屏排版）不在：这些仍然只属于工作台和 CLI。
 *
 * 这一页也不含 editor/：靠 `scripts/check-layers.mjs` 从入口扫依赖闭包守。
 */
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '../../styles.css'
import './plugin.css'
import { setBase } from '../../contract/api'
import { PluginApp } from './PluginApp'

const params = new URLSearchParams(window.location.search)

const base = params.get('base')
if (base) setBase(base)

document.documentElement.dataset.theme = 'dark'
document.body.dataset.surface = 'plugin'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <PluginApp />
  </StrictMode>,
)