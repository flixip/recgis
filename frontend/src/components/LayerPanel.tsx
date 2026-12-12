/** 图层管理器：右栏浮在地图上，管"当前地图上有哪些层"。
 *
 * 契约照 dsh-vrms 的 MapState：**数组顺序就是叠放顺序，0 在最下**
 * （见 map-service/host/map-state.js 的 checkLayer）。所以这一栏里显示的是
 * 反过来的——列表最上面那行 = 盖在最上面的图层，和人在画图软件里的直觉一致。
 *
 * 分两块，因为两种东西的"有几个"本来就不一样：
 *  - 底图 **单选**（radio）：同一时刻只有一张，换一张就是换一张，不是多叠一张；
 *  - 叠加图层 **多选**（checkbox）：想同时开几个就开几个，行尾 × 只移出地图。
 *
 * 暂不落盘：刷新就没了，纯粹是这一屏的视图状态。
 */
import { useState } from 'react'
import { BASEMAPS, baseMapUrl } from '../basemap'
import {
  ArrowDownIcon, ArrowUpIcon, ChevronIcon, EyeIcon, EyeOffIcon, LocateIcon, MoreIcon,
  RasterIcon, VectorIcon, XIcon,
} from '../icons'
import type { Layer, ServiceDto } from '../types'
import type { Corner } from '../prefs'

interface Props {
  layers: Layer[]                       // 底 → 顶
  activeId: string | null
  /** 摆在哪个角（界面偏好里定），默认右上 */
  corner: Corner
  /** 当前底图的 id，null = 不要底图 */
  baseId: string | null
  onBase: (id: string | null) => void
  onActive: (id: string) => void
  onToggle: (id: string) => void
  onOpacity: (id: string, value: number) => void
  onMove: (id: string, delta: number) => void   // delta 按叠放顺序：+1 往上盖
  onReorder: (idsTopFirst: string[]) => void
  onRename: (id: string, name: string) => void
  onLocate: (id: string) => void
  onOpen: (service: ServiceDto) => void
  onRemove: (id: string) => void
  onClear: () => void
}

const KIND_LABEL: Record<Layer['kind'], string> = { raster: '栅', vector: '矢' }

export function LayerPanel(props: Props) {
  const { layers, activeId } = props
  const [collapsed, setCollapsed] = useState(false)
  /** 两个块各自能收：图层一多，底图那三行就是纯占地方 */
  const [openBase, setOpenBase] = useState(true)
  const [openLayers, setOpenLayers] = useState(true)
  const [dragId, setDragId] = useState<string | null>(null)
  const [dropId, setDropId] = useState<string | null>(null)
  const [editing, setEditing] = useState<string | null>(null)
  const [draft, setDraft] = useState('')

  /** 显示顺序：上 → 下 */
  const rows = [...layers].reverse()

  /** 拖到某一行的位置 = 放到那一行上面（显示顺序），再换算回叠放顺序 */
  const drop = (targetId: string) => {
    const moving = dragId
    setDragId(null)
    setDropId(null)
    if (!moving || moving === targetId) return
    const ids = rows.map((layer) => layer.id).filter((id) => id !== moving)
    const at = ids.indexOf(targetId)
    ids.splice(at < 0 ? ids.length : at, 0, moving)
    props.onReorder(ids)
  }

  const commitRename = (id: string) => {
    const name = draft.trim()
    setEditing(null)
    if (name) props.onRename(id, name)
  }

  return (
    <section className={`mgis-layer-panel mgis-layer-panel--${props.corner}`} aria-label="图层管理器">
      <header className="mgis-layer-head">
        <button className="mgis-icon-btn mgis-caret" title={collapsed ? '展开' : '收起'}
                aria-expanded={!collapsed}
                onClick={() => setCollapsed((value) => !value)}>
          <ChevronIcon />
        </button>
        <b>图层</b>
        <span className="mgis-layer-count">{layers.length}</span>
        <span className="mgis-spacer" />
        {layers.length > 0 && (
          <button className="mgis-link" onClick={props.onClear}>清空</button>
        )}
      </header>

      {!collapsed && (
        <>
          <div className="mgis-layer-body">
            <button className="mgis-layer-group" aria-expanded={openBase}
                    onClick={() => setOpenBase((value) => !value)}>
              <ChevronIcon className={`mgis-caret${openBase ? ' is-open' : ''}`} />
              <span>底图</span>
              <em>{props.baseId ? '单选' : '无'}</em>
            </button>
            {openBase && (
              <div className="mgis-bm-list" role="radiogroup" aria-label="底图">
                {BASEMAPS.map((base) => (
                  <div key={base.id} role="radio" aria-checked={props.baseId === base.id}
                       className={`mgis-bm-item${props.baseId === base.id ? ' is-on' : ''}`}
                       title={`${baseMapUrl(base)}\n单选：同一时刻只有一张底图`}
                       onClick={() => props.onBase(base.id)}>
                    <span className="mgis-radio" />
                    <span className="mgis-layer-name">{base.name}</span>
                  </div>
                ))}
                <div role="radio" aria-checked={props.baseId === null}
                     className={`mgis-bm-item${props.baseId === null ? ' is-on' : ''}`}
                     title="不挂底图，只看自己的数据"
                     onClick={() => props.onBase(null)}>
                  <span className="mgis-radio" />
                  <span className="mgis-layer-name">无底图</span>
                </div>
              </div>
            )}

            <button className="mgis-layer-group" aria-expanded={openLayers}
                    onClick={() => setOpenLayers((value) => !value)}>
              <ChevronIcon className={`mgis-caret${openLayers ? ' is-open' : ''}`} />
              <span>叠加图层</span>
              <em>{layers.length}</em>
            </button>

            {openLayers && rows.length === 0 && (
              <div className="mgis-layer-empty">左侧「服务」里点一个，就能加到地图</div>
            )}
            {openLayers && rows.map((layer) => {
              const active = layer.id === activeId
              const classes = [
                'mgis-layer-item',
                active ? 'is-active' : '',
                dragId === layer.id ? 'is-dragging' : '',
                dropId === layer.id ? 'is-drop' : '',
              ].filter(Boolean).join(' ')
              return (
                <div className={classes} key={layer.id} data-layer-id={layer.id}>
                  <div className="mgis-layer-row"
                       draggable
                       onClick={() => props.onActive(layer.id)}
                       onDragStart={(event) => {
                         setDragId(layer.id)
                         event.dataTransfer.effectAllowed = 'move'
                         event.dataTransfer.setData('text/plain', layer.id)
                       }}
                       onDragOver={(event) => {
                         if (!dragId) return
                         event.preventDefault()
                         if (dragId !== layer.id) setDropId(layer.id)
                       }}
                       onDragLeave={() => setDropId((current) => (current === layer.id ? null : current))}
                       onDrop={(event) => { event.preventDefault(); drop(layer.id) }}
                       onDragEnd={() => { setDragId(null); setDropId(null) }}>
                    <button className={`mgis-eye${layer.visible ? ' is-on' : ''}`}
                            title={layer.visible ? '隐藏' : '显示'}
                            aria-pressed={layer.visible}
                            onClick={(event) => { event.stopPropagation(); props.onToggle(layer.id) }}>
                      {layer.visible ? <EyeIcon /> : <EyeOffIcon />}
                    </button>
                    {/* 形状说类型（栅格/矢量），颜色说这一层是谁——两层都是同一套线宽 */}
                    <span className="mgis-layer-glyph" style={{ color: layer.color }}>
                      {layer.kind === 'vector' ? <VectorIcon size={13} /> : <RasterIcon size={13} />}
                    </span>
                    {editing === layer.id ? (
                      <input className="mgis-layer-rename" autoFocus value={draft}
                             onChange={(event) => setDraft(event.target.value)}
                             onBlur={() => commitRename(layer.id)}
                             onClick={(event) => event.stopPropagation()}
                             onKeyDown={(event) => {
                               if (event.key === 'Enter') commitRename(layer.id)
                               if (event.key === 'Escape') setEditing(null)
                             }} />
                    ) : (
                      <span className="mgis-layer-name"
                            title={`${layer.service.path ?? layer.service.url ?? layer.service.name}　双击改名`}
                            onDoubleClick={() => { setEditing(layer.id); setDraft(layer.service.name) }}>
                        {layer.service.name}
                      </span>
                    )}
                    {layer.service.source === 'external' && <span className="mgis-layer-tag">外部</span>}
                    {layer.service.stale && <span className="mgis-layer-tag is-warn">失效</span>}
                    <span className={`mgis-layer-kind mgis-kind--${layer.kind}`}>{KIND_LABEL[layer.kind]}</span>
                    <span className="mgis-layer-ops">
                      <button className="mgis-icon-btn" title="上移一层"
                              onClick={(event) => { event.stopPropagation(); props.onMove(layer.id, 1) }}>
                        <ArrowUpIcon />
                      </button>
                      <button className="mgis-icon-btn" title="下移一层"
                              onClick={(event) => { event.stopPropagation(); props.onMove(layer.id, -1) }}>
                        <ArrowDownIcon />
                      </button>
                      <button className="mgis-icon-btn" title="缩放到这一层"
                              onClick={(event) => { event.stopPropagation(); props.onLocate(layer.id) }}>
                        <LocateIcon />
                      </button>
                      <button className="mgis-icon-btn" title="服务详情与渲染参数"
                              onClick={(event) => { event.stopPropagation(); props.onOpen(layer.service) }}>
                        <MoreIcon />
                      </button>
                      <button className="mgis-icon-btn is-danger" title="移出地图"
                              onClick={(event) => { event.stopPropagation(); props.onRemove(layer.id) }}>
                        <XIcon />
                      </button>
                    </span>
                  </div>

                  {active && (
                    <div className="mgis-layer-op">
                      <span>不透明度</span>
                      <input type="range" min={0} max={100} value={Math.round(layer.opacity * 100)}
                             onChange={(event) => props.onOpacity(layer.id, Number(event.target.value) / 100)} />
                      <em>{Math.round(layer.opacity * 100)}%</em>
                    </div>
                  )}
                </div>
              )
            })}
          </div>

          <div className="mgis-layer-foot">
            <div className="mgis-layer-hint">
              拖拽换叠放顺序 · × 只移出地图，服务还在左侧「服务」里
            </div>
          </div>
        </>
      )}
    </section>
  )
}



