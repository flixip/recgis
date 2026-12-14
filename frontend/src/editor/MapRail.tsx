/** 地图侧栏：装"这张图"，以及切到别的图。
 *
 * 工作台原来没有"图"这个东西——层堆在画布上、图只有一个隐式的当前图。
 * 多地图的第一步不是画列表，而是让"当前这一张"成为能存、能换的东西，所以这一栏里
 * 只有三件事：**当前这张的名字与保存状态**、**保存**、**别的图**。
 *
 * 新建出来的是一张草稿（不写盘），存下来才进列表——空图在列表里没有意义。
 */
import { useState } from 'react'
import { XIcon } from '../view/icons'
import type { MapDoc } from './state/useMapDoc'

export function MapRail({ doc, onClose }: { doc: MapDoc; onClose: () => void }) {
  const [confirming, setConfirming] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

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
        <span className="mgis-rail-title">地图</span>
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
        <div className="mgis-rail-actions">
          <button className="mgis-btn mgis-btn-primary" disabled={!doc.dirty || busy}
                  title={doc.dirty ? '把这张图写回磁盘' : '没有改动'}
                  onClick={() => { void save() }}>
            {busy ? '保存中…' : doc.id === null ? '保存为新地图' : '保存'}
          </button>
          {doc.id !== null && (
            <button className="mgis-btn" disabled={busy}
                    title="按当前内容另存成一张新地图"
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
        <div className="mgis-rail-label">全部地图 <em>{doc.maps.length}</em></div>
        {doc.loading && <div className="mgis-rail-empty">正在读取…</div>}
        {!doc.loading && doc.maps.length === 0 && (
          <div className="mgis-rail-empty">还没有存过地图。加几层、按保存。</div>
        )}
        {doc.maps.map((item) => {
          const current = item.id === doc.id
          return (
            <div key={item.id} className={`mgis-rail-item${current ? ' is-current' : ''}`}>
              <button className="mgis-rail-open" title={item.name}
                      onClick={() => { void doc.open(item.id) }}>
                <span className="mgis-rail-dot" aria-hidden />
                <span className="mgis-rail-item-name">{item.name}</span>
                <em>{item.layers.length} 层{(item.charts ?? []).length > 0
                  ? ` · ${(item.charts ?? []).length} 图` : ''}</em>
              </button>
              {confirming === item.id ? (
                <span className="mgis-rail-confirm">
                  <button className="mgis-link is-danger"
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
                <button className="mgis-icon-btn" title="删除这张图（挂出去的链接一起失效）"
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
        <div className="mgis-rail-hint">改完按保存才写盘 · 分享：<code>mgis share</code></div>
      </footer>
    </aside>
  )
}