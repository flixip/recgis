/** 地图侧栏：装"这一张"，以及切到别的。
 *
 * 工程化之后这一栏的口径变了：**图是文件**（`*.map.json`），列表只是"最近打开过谁"。
 * 所以它回答三件事，顺序也是这个顺序：
 *
 *  1. 现在这张叫什么、存没存过、落在哪个文件上（路径就在名字底下，能看、不占版面）；
 *  2. 保存（唯一写入口）与另存为（按当前内容另起一份文件）；
 *  3. 最近工程——点一条就换过去；打开别处的工程走「打开工程…」（任意目录里挑一份）。
 *
 * 新建出来的仍是一张草稿（不写盘）：空图在列表里没有意义，存下来才占一行。
 */
import { useState } from 'react'
import { FolderOpenIcon, MapIcon, XIcon } from '../view/icons'
import { FolderPicker } from './FolderPicker'
import type { MapDoc } from './state/useMapDoc'

/** 路径只看尾巴：右边两段够认这个文件，全路径留给 tooltip */
function tail(path: string, keep = 2): string {
  const parts = path.split(/[\\/]/).filter(Boolean)
  return parts.length <= keep ? path : `…\\${parts.slice(-keep).join('\\')}`
}

export function MapRail({ doc, roots, onClose }: {
  doc: MapDoc
  roots: string[]
  onClose: () => void
}) {
  const [confirming, setConfirming] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [opening, setOpening] = useState(false)

  /** 当前这张落在哪个文件上：列表里那份就是它（草稿还没落盘，没有路径） */
  const current = doc.maps.find((item) => item.id === doc.id) ?? null

  const status = doc.id === null
    ? <span className="mgis-rail-badge is-draft">草稿</span>
    : doc.dirty
      ? <span className="mgis-rail-badge is-dirty">未保存</span>
      : <span className="mgis-rail-badge is-saved">已保存</span>

  const save = async () => {
    setBusy(true)
    try { await doc.save() } finally { setBusy(false) }
  }

  return (
    <aside className="mgis-rail">
      <header className="mgis-rail-head">
        <span className="mgis-rail-title">最近工程</span>
        <span className="mgis-spacer" />
        <button className="mgis-link" title="新建一张空地图（先不保存）"
                onClick={() => doc.newDraft()}>
          ＋ 新建
        </button>
        <button className="mgis-icon-btn" title="收起地图侧栏" aria-label="收起地图侧栏"
                onClick={onClose}>
          <XIcon />
        </button>
      </header>

      <div className="mgis-rail-current">
        <div className="mgis-rail-row">
          <input
            className="mgis-rail-name"
            value={doc.name}
            aria-label="地图名字"
            onChange={(event) => doc.setName(event.target.value)}
            onKeyDown={(event) => { if (event.key === 'Enter') void save() }}
          />
          {status}
        </div>
        {/* 落在哪个文件上：这是"图是文件"这条口径唯一天天要看的地方 */}
        <div className="mgis-rail-file" title={current?.path ?? '还没落盘：保存后写进默认空间'}>
          <MapIcon size={11} />
          <span>{current?.path ? tail(current.path) : '还没落盘 · 保存后写进默认空间'}</span>
        </div>
        <div className="mgis-rail-actions">
          <button className="mgis-btn mgis-btn-primary" disabled={!doc.dirty || busy}
                  title={doc.dirty ? '把这张图写回磁盘' : '没有改动'}
                  onClick={() => { void save() }}>
            {busy ? '保存中…' : doc.id === null ? '保存为新地图' : '保存'}
          </button>
          {doc.id !== null && (
            <button className="mgis-btn" disabled={busy}
                    title="按当前内容另存成一份新的工程文件"
                    onClick={() => { void doc.save(`${doc.name} 副本`) }}>
              另存为
            </button>
          )}
        </div>
        {doc.error && <div className="mgis-rail-error">{doc.error}</div>}
        <div className="mgis-rail-meta">
          {doc.draft.layers.length} 层 · {doc.draft.charts.length} 图
          {doc.id === null && ' · 还没存过'}
        </div>
      </div>

      <div className="mgis-rail-list">
        <div className="mgis-rail-label">最近打开 <em>{doc.maps.length}</em></div>
        {doc.loading && <div className="mgis-rail-empty">正在读取…</div>}
        {!doc.loading && doc.maps.length === 0 && (
          <div className="mgis-rail-empty">还没有工程。加几层、按保存；或者「打开工程…」挑一份现成的。</div>
        )}
        {doc.maps.map((item) => {
          const here = item.id === doc.id
          return (
            <div key={item.id} className={`mgis-rail-item${here ? ' is-current' : ''}`}>
              <button className="mgis-rail-open"
                      title={`${item.path ?? ''}\n点击打开`}
                      onClick={() => { void doc.open(item.id) }}>
                <span className="mgis-rail-dot" aria-hidden />
                <span className="mgis-rail-item-name">{item.name}</span>
                <em>{item.layers.length} 层{(item.charts ?? []).length > 0
                  ? ` · ${(item.charts ?? []).length} 图` : ''}</em>
                {item.path && <span className="mgis-rail-item-path">{tail(item.path, 1)}</span>}
              </button>
              {confirming === item.id ? (
                <span className="mgis-rail-confirm">
                  <button className="mgis-link is-danger"
                          title="删这张图（工程文件一起删）"
                          onClick={() => {
                            setBusy(true)
                            void doc.remove(item.id).finally(() => {
                              setBusy(false)
                              setConfirming(null)
                            })
                          }}>
                    删除
                  </button>
                  <button className="mgis-link" onClick={() => setConfirming(null)}>取消</button>
                </span>
              ) : (
                <button className="mgis-icon-btn" title="删除这张图（工程文件一起删；挂出去的链接一起失效）"
                        aria-label="删除地图" disabled={busy}
                        onClick={() => setConfirming(item.id)}>
                  <XIcon />
                </button>
              )}
            </div>
          )
        })}
      </div>

      <footer className="mgis-rail-foot">
        <button className="mgis-btn mgis-btn-flex" onClick={() => setOpening(true)}
                title="到任意目录里挑一份 *.map.json 打开">
          <FolderOpenIcon size={12} /><span>打开工程…</span>
        </button>
        <div className="mgis-rail-hint">
          图是文件：工程文件在哪儿，谁都能打开它 · 分享：<code>mgis share</code>
        </div>
      </footer>

      {opening && (
        <FolderPicker roots={roots} mode="map"
                      onClose={() => setOpening(false)}
                      onPick={(path) => {
                        setOpening(false)
                        void doc.openPath(path)
                      }} />
      )}
    </aside>
  )
}