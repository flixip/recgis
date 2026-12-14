/** 地图页：这张 doc 我有哪些、看哪一张。
 *
 * 两种"看"必须分清楚：
 * - 实时（↗）：在侧栏里用 iframe 那套 Viewer 画，看的是工作区此刻这一版；
 * - 快照（🔗）：挂出去的链接，**开新标签页**——它是"别人看到的那一版"，
 *   塞进三分之一宽的栏里没有意义，也没法拿去转给别人。
 */
import { useState } from 'react'
import { api } from '../../contract/api'
import type { MapDto } from '../../contract/types'
import { ChevronRightIcon, GlobeIcon, PlusIcon, RasterIcon } from '../../view/icons'
import { Btn, Empty, Row } from './ui'

export function MapDocTab({ maps, onOpen, onChanged }: {
  maps: MapDto[]
  onOpen: (id: string) => void
  onChanged: () => void
}) {
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | null>(null)

  async function create() {
    const title = name.trim() || '未命名地图'
    setBusy(true)
    setNote(null)
    try {
      const made = await api.mapCreate({ name: title })
      setName('')
      onChanged()
      onOpen(made.id)
    } catch (err) {
      setNote((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  /** 快照：没有 token 就先挂一份（等于重拍），然后开新标签页 */
  async function openSnapshot(map: MapDto) {
    setNote(null)
    try {
      const share = await api.mapShare(map.id)
      window.open(share.url, '_blank', 'noopener')
      onChanged()
    } catch (err) {
      setNote((err as Error).message)
    }
  }

  return (
    <div className="mgis-pl-page is-tab">
      <div className="mgis-pl-newbar">
        <input
          className="mgis-pl-input"
          value={name}
          placeholder="新建一张地图…"
          onChange={(event) => setName(event.target.value)}
          onKeyDown={(event) => { if (event.key === 'Enter') create() }}
        />
        <Btn tone="primary" onClick={create} disabled={busy}><PlusIcon size={11} /> 新建</Btn>
      </div>
      {note && <p className="mgis-pl-note is-warn is-inset">{note}</p>}
      <div className="mgis-pl-list is-grow">
        {maps.length === 0 && (
          <Empty>还没有地图。建一张，再从"服务"里把手上的服务加进去（加层在下一版）。</Empty>
        )}
        {maps.map((map) => {
          const token = map.shares?.[0]
          return (
            <Row
              key={map.id}
              icon={<RasterIcon size={13} />}
              name={map.name}
              badge={token
                ? <span className="mgis-pl-kind is-live">已挂出</span>
                : <span className="mgis-pl-kind is-muted">未挂出</span>}
              meta={`${map.layers.length} 层 · ${map.charts.length} 图 · ${map.id}`}
              onClick={() => onOpen(map.id)}
              actions={(
                <>
                  <span
                    role="button"
                    tabIndex={0}
                    className="mgis-pl-iconbtn"
                    title="看这份快照（新标签页）"
                    onClick={(event) => { event.stopPropagation(); openSnapshot(map) }}
                    onKeyDown={(event) => { if (event.key === 'Enter') { event.stopPropagation(); openSnapshot(map) } }}
                  ><GlobeIcon size={12} /></span>
                  <span
                    role="button"
                    tabIndex={0}
                    className="mgis-pl-iconbtn"
                    title="打开（实时）"
                    onClick={(event) => { event.stopPropagation(); onOpen(map.id) }}
                    onKeyDown={(event) => { if (event.key === 'Enter') { event.stopPropagation(); onOpen(map.id) } }}
                  ><ChevronRightIcon size={12} /></span>
                </>
              )}
            />
          )
        })}
      </div>
      <p className="mgis-pl-foot-hint">
        ↗ 打开 = 侧栏里看实时这份；🔗 = 挂出去的那份快照，开浏览器标签页看。
      </p>
    </div>
  )
}
