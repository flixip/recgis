/** 地图页：这张 doc 我有哪些、看哪一张。
 *
 * 两种"看"必须分清楚：
 * - 实时（↗）：在侧栏里用 iframe 那套 Viewer 画，看的是工作区此刻这一版；
 * - 快照（🔗）：挂出去的链接，**开新标签页**——它是"别人看到的那一版"，
 *   塞进三分之一宽的栏里没有意义，也没法拿去转给别人。
 *
 * 「新建」不再当场建一张文档：先给一张空草稿（在地图页里画层、起名字、保存），
 * 存下来才占这个列表的一行。空图在列表里没有意义，而且改到一半就写盘也没法反悔。
 */
import { useState } from 'react'
import { api } from '../../contract/api'
import type { MapDto } from '../../contract/types'
import { GlobeIcon, MapIcon, PlusIcon, TrashIcon } from '../../view/icons'
import { Btn, Empty, IconBtn, Row } from './ui'

export function MapDocTab({ maps, onOpen, onCreate, onChanged, onDelete }: {
  maps: MapDto[]
  onOpen: (id: string) => void
  /** 新建 = 进一张空草稿，不建文档 */
  onCreate: () => void
  onChanged: () => void
  onDelete: (map: MapDto) => void
}) {
  const [note, setNote] = useState<string | null>(null)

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
        <Btn tone="primary" onClick={onCreate}><PlusIcon size={11} /> 新建地图</Btn>
      </div>
      {note && <p className="mgis-pl-note is-warn is-inset">{note}</p>}
      <div className="mgis-pl-list is-grow">
        {maps.length === 0 && (
          <Empty>
            还没有地图。新建一张草稿，从图层面板的 ＋ 里挑服务加层，保存后才出现在这里。
          </Empty>
        )}
        {maps.map((map) => {
          const token = map.shares?.[0]
          return (
            <Row
              key={map.id}
              icon={<MapIcon size={13} />}
              name={map.name}
              badge={token
                ? <span className="mgis-pl-kind is-live">已挂出</span>
                : <span className="mgis-pl-kind is-muted">未挂出</span>}
              meta={`${map.layers.length} 层 · ${map.charts.length} 图 · ${map.id}`}
              onClick={() => onOpen(map.id)}
              actions={(
                <>
                  <IconBtn title="看快照（新标签页）" onClick={() => openSnapshot(map)}>
                    <GlobeIcon size={12} />
                  </IconBtn>
                  <IconBtn title="删除地图" danger onClick={() => onDelete(map)}>
                    <TrashIcon size={12} />
                  </IconBtn>
                </>
              )}
            />
          )
        })}
      </div>
      <p className="mgis-pl-foot-hint">
        点一行打开实时版；🔗 是挂出去的快照，开浏览器标签页看，和实时版互不影响。
      </p>
    </div>
  )
}