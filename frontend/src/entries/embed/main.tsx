/** 插件页入口：`embed.html?token=…&base=http://127.0.0.1:8001`。
 *
 * 这一页的产物不带 editor/（编译期就到不了），所以"工程控制界面隐藏"不是靠
 * CSS 遮出来的——那一半代码根本不在包里。
 */
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '../../styles.css'
import { setBase } from '../../contract/api'
import { EmbedMap } from './EmbedMap'

const params = new URLSearchParams(window.location.search)

/** 宿主源和 minigis 服务不同源：地址必须外面给，不能靠相对路径 */
const base = params.get('base')
if (base) setBase(base)

/** 和分享页同一个口径：给别人看的图固定暗色 */
document.documentElement.dataset.theme = 'dark'

const token = params.get('token')

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {token
      ? (
        <EmbedMap
          token={token}
          editUrl={params.get('edit')}
          bar={params.get('bar') !== '0'}
          collapsedLayers={params.get('layers') === 'closed'}
          charts={params.get('charts') === '0' ? 'none' : 'dock'}
        />
      )
      : <div className="mgis-share-msg">这一栏没拿到地图（缺 token）。</div>}
  </StrictMode>,
)