/** 分享页壳：只管"去哪取这份投影、取不到怎么说、顶栏写什么"。
 *
 * 三道闸的前端那一半在这里：这一页**不认识**服务表、目录、属性接口，
 * 也不画工具条/设置/主题开关——它只有 `GET /api/share/{token}` 这一份投影。
 * 画的部分全在 view/Viewer，插件页（entries/embed）用的是同一个内核。
 */
import { useEffect, useState } from 'react'
import { api } from '../../contract/api'
import { Viewer } from '../../view/Viewer'
import type { ShareViewDto } from '../../contract/types'

/** 快照时刻：本地时区的一句话，只挂在 badge 的 tooltip 上，不占版面 */
function stamp(seconds: number): string {
  const at = new Date(seconds * 1000)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `快照 · ${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`
    + ` ${pad(at.getHours())}:${pad(at.getMinutes())}`
}

export function SharedMap({ token }: { token: string }) {
  const [doc, setDoc] = useState<ShareViewDto | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    api.shareView(token)
      .then((view) => { if (alive) setDoc(view) })
      .catch((err) => { if (alive) setError((err as Error).message) })
    return () => { alive = false }
  }, [token])

  if (error) {
    return (
      <div className="mgis-share-msg">
        这张地图打不开：{error}
        <em>链接可能已撤销，或者服务端正在重启。</em>
      </div>
    )
  }
  if (!doc) return <div className="mgis-share-msg">正在打开地图…</div>

  return (
    <Viewer
      view={doc}
      header={
        <header className="mgis-share-bar">
          <b className="mgis-share-title">{doc.map.name}</b>
          {/* 这一页是快照，不是活引用：说清楚"定格在哪一刻"，省得观看者以为作者刚改完 */}
          <span className="mgis-share-badge" title={doc.took_at ? stamp(doc.took_at) : undefined}>
            只读
          </span>
          {doc.missing > 0 && (
            <span className="mgis-share-warn">{doc.missing} 个图层当时已失效</span>
          )}
          <span className="mgis-spacer" />
          <span className="mgis-share-brand">minigis</span>
        </header>
      }
    />
  )
}