/** 图层管理器：右栏浮在地图上，管"当前地图上有哪些层"。
 *
 * 契约照 dsh-vrms 的 MapState：**数组顺序就是叠放顺序，0 在最下**
 * （见 map-service/host/map-state.js 的 checkLayer）。所以这一栏里显示的是
 * 反过来的——列表最上面那行 = 盖在最上面的图层，和人在画图软件里的直觉一致。
 *
 * 暂不落盘：刷新就没了，纯粹是这一屏的视图状态。
 * 这一版只管三件真事：显隐、透明度、叠放顺序；外加"粘模板加一层瓦片"，
 * 因为把所有层都归一成"一个 URL + 一组显示参数"之后，管理起来才是一个东西。
 */
import { useState } from 'react'
import type { Layer } from '../types'

interface Props {
  layers: Layer[]                       // 底 → 顶
  activeId: string | null
  onActive: (id: string) => void
  onToggle: (id: string) => void
  onOpacity: (id: string, value: number) => void
  onMove: (id: string, delta: number) => void   // delta 按叠放顺序：+1 往上盖
  onReorder: (idsTopFirst: string[]) => void
  onRename: (id: string, name: string) => void
  onLocate: (id: string) => void
  onRemove: (id: string) => void
  onAddUrl: (url: string) => void
  onClear: () => void
}

const KIND_LABEL: Record<Layer['kind'], string> = { raster: '栅', vector: '矢' }

export function LayerPanel(props: Props) {
  const { layers, activeId } = props
  const [collapsed, setCollapsed] = useState(false)
  const [dragId, setDragId] = useState<string | null>(null)
  const [dropId, setDropId] = useState<string | null>(null)
  const [editing, setEditing] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [url, setUrl] = useState('')
  const [error, setError] = useState<string | null>(null)

  /** 显示顺序：上 → 下 */
  const rows = [...layers].reverse()

  const submitUrl = () => {
    const text = url.trim()
    if (!text) {
      setError('先粘一个瓦片模板')
      return
    }
    const missing = ['{z}', '{x}', '{y}'].filter((token) => !text.includes(token))
    if (missing.length > 0) {
      setError(`模板里缺 ${missing.join(' / ')}（形如 …/{z}/{x}/{y}.png）`)
      return
    }
    setError(null)
    setUrl('')
    props.onAddUrl(text)
  }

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
    <section className="mgis-layer-panel" aria-label="图层管理器">
      <header className="mgis-layer-head">
        <button className="mgis-icon-btn" title={collapsed ? '展开图层' : '收起图层'}
                aria-expanded={!collapsed}
                onClick={() => setCollapsed((value) => !value)}>
          {collapsed ? '▸' : '▾'}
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
            {rows.length === 0 && (
              <div className="mgis-layer-empty">左侧选中文件，点“加入地图”</div>
            )}
            {rows.map((layer) => {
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
                            onClick={(event) => { event.stopPropagation(); props.onToggle(layer.id) }}>
                      {layer.visible ? '◉' : '○'}
                    </button>
                    <i className="mgis-layer-swatch" style={{ background: layer.color }} />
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
                            title={`${layer.path ?? layer.url ?? layer.name}　双击改名`}
                            onDoubleClick={() => { setEditing(layer.id); setDraft(layer.name) }}>
                        {layer.name}
                      </span>
                    )}
                    {layer.source === 'url' && <span className="mgis-layer-tag">URL</span>}
                    <span className={`mgis-layer-kind mgis-kind--${layer.kind}`}>{KIND_LABEL[layer.kind]}</span>
                    <span className="mgis-layer-ops">
                      <button className="mgis-icon-btn" title="上移一层"
                              onClick={(event) => { event.stopPropagation(); props.onMove(layer.id, 1) }}>↑</button>
                      <button className="mgis-icon-btn" title="下移一层"
                              onClick={(event) => { event.stopPropagation(); props.onMove(layer.id, -1) }}>↓</button>
                      <button className="mgis-icon-btn" title="缩放到这一层"
                              onClick={(event) => { event.stopPropagation(); props.onLocate(layer.id) }}>⌖</button>
                      <button className="mgis-icon-btn is-danger" title="移出地图"
                              onClick={(event) => { event.stopPropagation(); props.onRemove(layer.id) }}>×</button>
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
            <div className="mgis-layer-foot-row">
              <input className="mgis-input" placeholder="…/{z}/{x}/{y}.png"
                     value={url}
                     onChange={(event) => { setUrl(event.target.value); setError(null) }}
                     onKeyDown={(event) => { if (event.key === 'Enter') submitUrl() }} />
              <button className="mgis-btn mgis-btn-sm" onClick={submitUrl}>加 URL</button>
            </div>
            {error
              ? <div className="mgis-layer-error">{error}</div>
              : <div className="mgis-layer-hint">拖拽换叠放顺序 · 暂不落盘</div>}
          </div>
        </>
      )}
    </section>
  )
}
