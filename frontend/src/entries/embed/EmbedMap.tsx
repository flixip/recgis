/** 插件页壳（embed）：给 dsh 右栏那张只读地图用。
 *
 * 与分享页同一个内核（view/Viewer），差别只有三件：
 * 1. 服务地址来自 `?base=`——这一页挂在宿主源下，相对路径打不到 8001；
 * 2. 顶上那条栏更薄，而且可以关（`?bar=0`，宿主自己已经有 tab 标题）；
 * 3. 画完给父窗口发一条 message，宿主据此收起自己的转圈，不用轮询猜测。
 *
 * 这一页**没有**编辑入口，除非宿主显式给一个 `?edit=<url>`——minigis 不猜宿主的
 * 路由长什么样，也不自己拼"回到工作台"的地址。
 */
import { useEffect, useState } from 'react'
import { api } from '../../contract/api'
import { Viewer } from '../../view/Viewer'
import type { ShareViewDto } from '../../contract/types'

interface Props {
  token: string
  /** 宿主给的"在工作台打开"地址；不给就不画这个入口 */
  editUrl?: string | null
  /** 顶上那条栏：宿主窄小可以关掉 */
  bar?: boolean
  /** 图层面板一进来收着（窄栏里通常要收） */
  collapsedLayers?: boolean
  /** 图表插件：`dock`（默认，一个方块点开只看一张）或 `none`。
   *  这一栏只有三分之一屏宽，没有 showcase 那套两列的位置。 */
  charts?: 'dock' | 'none'
}

/** 告诉父窗口"画完了"。宿主不是同源也能收到，所以不校验 origin——里面没有秘密 */
function announce(token: string, view: ShareViewDto | null, error: string | null) {
  if (window.parent === window) return
  window.parent.postMessage({
    type: 'minigis:viewer',
    token,
    ok: !error,
    error,
    map: view ? { id: view.map.id, name: view.map.name } : null,
  }, '*')
}

export function EmbedMap({ token, editUrl, bar = true, collapsedLayers = false, charts = 'dock' }: Props) {
  const [doc, setDoc] = useState<ShareViewDto | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    api.shareView(token)
      .then((view) => { if (alive) setDoc(view) })
      .catch((err) => {
        if (alive) {
          const message = (err as Error).message
          setError(message)
          announce(token, null, message)
        }
      })
    return () => { alive = false }
  }, [token])

  useEffect(() => {
    if (doc) announce(token, doc, null)
  }, [doc, token])

  if (error) {
    return (
      <div className="mgis-share-msg">
        这张地图打不开：{error}
        <em>插件连不上 minigis 服务：先 `mgis serve start`，再刷新这一栏。</em>
      </div>
    )
  }
  if (!doc) return <div className="mgis-share-msg">正在打开地图…</div>

  return (
    <Viewer
      view={doc}
      charts={charts}
      collapsedLayers={collapsedLayers}
      header={bar ? (
        <header className="mgis-share-bar">
          <b className="mgis-share-title">{doc.map.name}</b>
          <span className="mgis-share-badge">只读</span>
          <span className="mgis-spacer" />
          {editUrl && (
            <a className="mgis-share-brand" href={editUrl} target="_blank" rel="noreferrer">
              在工作台打开
            </a>
          )}
        </header>
      ) : undefined}
    />
  )
}