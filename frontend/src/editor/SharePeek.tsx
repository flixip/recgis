/** 共享页：在工作台里就地看这张图"发出去是什么样"。
 *
 * 为什么就地看不新开标签页：编辑时最常问的一句是"我这版改完，人家点开看到的是啥"，
 * 来回切窗口比就地看一眼贵得多；真要发给别人，那条链接就在这条栏上。
 *
 * 看的是**快照**，不是工作区此刻这一版——所以栏上明写"几时拍下的"，
 * 想让它跟上就按"重拍快照"（后端同一个 token 重拍，链接不漂移）。
 */
import { useEffect, useState } from 'react'
import { api } from '../contract/api'
import type { ShareViewDto } from '../contract/types'
import { Viewer } from '../view/Viewer'
import { ChevronLeftIcon, GlobeIcon, PublishIcon, RefreshIcon, TrashIcon } from '../view/icons'
import type { Notice } from './state/notice'

const stamp = (seconds?: number) => {
  if (!seconds) return ''
  const at = new Date(seconds * 1000)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(at.getHours())}:${pad(at.getMinutes())}`
}

export function SharePeek({ mapId, dirty, onClose, notify }: {
  mapId: string
  /** 工作区还有没写回磁盘的改动：快照按磁盘那份拍，得提前说清楚 */
  dirty: boolean
  onClose: () => void
  notify: (notice: Notice) => void
}) {
  const [token, setToken] = useState<string | null>(null)
  const [view, setView] = useState<ShareViewDto | null>(null)
  const [busy, setBusy] = useState<null | 'load' | 'publish'>(null)

  /** 读一版快照。token 为空 = 这张图还没挂出去，这时候必须把 busy 收掉，
   *  否则空态永远被"正在读快照…"顶着 */
  const read = async (next: string | null) => {
    setToken(next)
    if (!next) { setView(null); setBusy(null); return }
    setBusy('load')
    try {
      setView(await api.shareView(next))
    } catch {
      // token 是记录里的旧值、快照被清过：当作没分享，让人重新发一次
      setView(null)
      setToken(null)
    } finally {
      setBusy(null)
    }
  }

  // 进来先问"这张图挂出去过没有"：有 token 就直接读那版快照
  useEffect(() => {
    let alive = true
    setBusy('load')
    void (async () => {
      let found: string | null = null
      try {
        const { maps } = await api.maps()
        found = maps.find((item) => item.id === mapId)?.shares?.[0] ?? null
      } catch {
        // 读不到列表就当没挂出去：还有"发布"这条路
      }
      if (alive) await read(found)
    })()
    return () => { alive = false }
    // read 是每次渲染重建的普通函数，列进依赖只会让它反复跑
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapId])

  const publish = async () => {
    setBusy('publish')
    try {
      const share = await api.mapShare(mapId)
      const first = !token
      await read(share.token)
      notify({ kind: 'ok', text: first ? '已发布共享页' : '快照重拍好了，链接没变' })
    } catch (error) {
      notify({ kind: 'error', text: error instanceof Error ? error.message : '发布失败' })
    } finally {
      setBusy(null)
    }
  }

  const revoke = async () => {
    if (!token) return
    try {
      await api.shareRevoke(token)
      setToken(null)
      setView(null)
      notify({ kind: 'ok', text: '分享已取消，链接立刻失效' })
    } catch (error) {
      notify({ kind: 'error', text: error instanceof Error ? error.message : '取消失败' })
    }
  }

  return (
    <div className="mgis-sharepeek">
      <header className="mgis-sharepeek-bar">
        <button className="mgis-icon-btn mgis-icon-btn--lg" title="回到主图" onClick={onClose}>
          <ChevronLeftIcon />
        </button>
        <b className="mgis-sharepeek-name">{view?.map.name ?? '共享页'}</b>
        <span className="mgis-sharepeek-badge">只读快照</span>
        {view?.took_at ? <span className="mgis-sharepeek-at">拍于 {stamp(view.took_at)}</span> : null}
        {view?.missing ? (
          <span className="mgis-sharepeek-warn">{view.missing} 层没冻进去</span>
        ) : null}
        <span className="mgis-spacer" />

        {dirty && token ? <span className="mgis-sharepeek-at">磁盘那份才是快照</span> : null}
        {token && (
          <>
            <button className="mgis-btn" disabled={busy === 'publish'} onClick={() => void publish()}>
              <RefreshIcon />
              <span>重拍快照</span>
            </button>
            <button className="mgis-btn" title="在新标签页里打开这条链接"
                    onClick={() => window.open(api.shareUrl(token), '_blank', 'noopener')}>
              <GlobeIcon size={13} />
              <span>打开链接</span>
            </button>
            <button className="mgis-btn mgis-btn--danger" onClick={() => void revoke()}>
              <TrashIcon />
              <span>取消分享</span>
            </button>
          </>
        )}
      </header>

      <div className="mgis-sharepeek-body">
        {busy === 'load' && !view && <p className="mgis-sharepeek-hint">正在读快照…</p>}

        {!view && busy !== 'load' && (
          <div className="mgis-sharepeek-empty">
            <h3>这张图还没挂出去</h3>
            <p>
              发布后会得到一条只读链接：观众能开关图层、调透明度、看图表，
              但看不到数据属性，也改不了渲染。快照按磁盘上保存的那一版拍，
              所以先把改动存一下再发。
            </p>
            <button className="mgis-btn mgis-btn-primary" disabled={busy === 'publish'}
                    onClick={() => void publish()}>
              <PublishIcon />
              <span>{busy === 'publish' ? '发布中…' : '发布共享页'}</span>
            </button>
          </div>
        )}

        {view && <Viewer view={view} charts="columns" />}
      </div>
    </div>
  )
}