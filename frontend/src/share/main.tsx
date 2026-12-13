/** 只读分享页的入口：和工作台共用 src/，只是换一个 App 根。
 *
 * 一页两份产物（Vite 多页）：index.html 是工作台，share.html 是这一页。
 * 不另起一套前端——画布、图例、图层行都是同一份组件，差别只在"哪几个口子开着"。
 */
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '../styles.css'
import './share.css'
import { SharedMap } from './SharedMap'

/** token 从地址里取：正经入口是 /s/<token>（gisserver 托管），开发期用 share.html?token= */
function tokenFromLocation(): string | null {
  const matched = /\/s\/([^/?#]+)/.exec(window.location.pathname)
  if (matched) return decodeURIComponent(matched[1])
  return new URLSearchParams(window.location.search).get('token')
}

/** 主题强制黑色：这是给别人看的图，不能因为观看者的系统/历史偏好变样子 */
document.documentElement.dataset.theme = 'dark'

const token = tokenFromLocation()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {token
      ? <SharedMap token={token} />
      : <div className="mgis-share-msg">这个链接里没有地图（缺 token）。链接应该是 /s/xxxxxxxx 这样。</div>}
  </StrictMode>,
)
