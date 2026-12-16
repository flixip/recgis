/** 图上数据（原「图层」窗格 / 图层管理器）：管"这张图上挂着什么"。
 *
 * 契约照 dsh-vrms 的 MapState：**数组顺序就是叠放顺序，0 在最下**
 * （见 map-service/host/map-state.js 的 checkLayer）。所以这一栏里显示的是
 * 反过来的——列表最上面那行 = 盖在最上面的图层，和人在画图软件里的直觉一致。
 *
 * 分块，因为几种东西的"有几个"本来就不一样：
 *  - 底图 **单选**（radio）：同一时刻只有一张，换一张就是换一张，不是多叠一张；
 *  - 叠加图层 **多选**（checkbox）：想同时开几个就开几个，行尾 × 只移出地图；
 *  - 表 **只看属性**：表没有范围、画不成一层，**不进图层**；点行 = 打开属性表；
 *  - 图表：图上的图（左区/右区/图表区各几张），行尾 × 只把图从图上撤掉。
 *
 * 后两块（表 / 图表）**只在窗格形态里列**：图层管理器控件（贴角浮层、分享页那个
 * 常驻方块 + 面板）只管显隐与叠放，不同步「图表」这一区。
 *
 * 暂不落盘：刷新就没了，纯粹是这一屏的视图状态。
 */
import { useState } from 'react'
import { BASEMAPS, baseMapUrl } from '../domain/basemap'
import {
  ArrowDownIcon, ArrowUpIcon, ChartIcon, ChevronIcon, EyeIcon, EyeOffIcon, LocateIcon, MoreIcon,
  RasterIcon, StackIcon, TableIcon, VectorIcon, XIcon,
} from '../view/icons'
import type { ChartDto, Layer, ServiceDto } from '../contract/types'
import { PaneResizer } from './PaneResizer'
import type { Corner } from './state/prefs'
import { MAP_DATA_TITLE } from './state/mapdoc'

/** 图上的图表落在哪一格：和分享页/展示区同一套叫法 */
const SLOT_LABEL: Record<ChartDto['slot'], string> = {
  left: '左区', right: '右区', dock: '图表区',
}

interface Props {
  /** 浮在哪个角：面板开着时贴在按钮旁边（差 56px 让开那个方块） */
  corner?: Corner
  /** float = 贴角浮层（带自己的标题条与底栏提示）——图层管理器控件；
   *  pane = 停靠窗格（图上数据），标题条由外面那层窗格头承担，身子占满整列 */
  variant?: 'float' | 'pane'
  layers: Layer[]                       // 底 → 顶
  /** 图上数据里的「表」（表服务）：只在 pane 里列。表不进图层，点行只看属性 */
  tables?: ServiceDto[]
  /** 图上的图表：只在 pane 里列；浮层控件不同步这一块 */
  charts?: ChartDto[]
  /** 点一行表 = 查看属性 */
  onOpenTable?: (service: ServiceDto) => void
  /** 从图上移出一张图表（只去掉图，表还在） */
  onRemoveChart?: (id: string) => void
  activeId: string | null
  /** 当前底图的 id，null = 不要底图 */
  baseId: string | null
  onBase: (id: string | null) => void
  /** 这张图上挂着的底图 id（0..8 张）。不传 = 三张候选全挂着（插件页那种只读场景） */
  bases?: string[]
  /** 叉掉一张底图：只是从这张图的底图组里去掉，服务本身不删 */
  onRemoveBase?: (id: string) => void
  /** 点行 = 选中（露出透明度与行尾按钮）；再点一次 = 收起。
      选中态能取消，是因为它不是"这层属于谁"，只是"现在在调哪层"。 */
  onActive: (id: string | null) => void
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

/** 表进不了图层面板：这里的映射只为了类型闭合，不会真的渲染出"表" */
const KIND_LABEL: Record<Layer['kind'], string> = {
  raster: '栅', vector: '矢', mosaic: '镶', table: '表', map: '工程',
}

export function LayerPanel(props: Props) {
  const { layers, activeId } = props
  /** 表与图表只在窗格（图上数据）里列：浮层那个控件 dock 不同步这两块 */
  const isPane = props.variant === 'pane'
  const tables = isPane ? (props.tables ?? []) : []
  const charts = isPane ? (props.charts ?? []) : []
  /** 挂着的底图：叉掉的那张就不在这张图上了（服务还在「目录 → 服务」里，点一下能挂回来） */
  const baseRows = BASEMAPS.filter((base) => !props.bases || props.bases.includes(base.id))
  /** 各块各自能收：图层一多，底图那几行就是纯占地方 */
  const [openBase, setOpenBase] = useState(true)
  const [openLayers, setOpenLayers] = useState(true)
  const [openTables, setOpenTables] = useState(true)
  const [openCharts, setOpenCharts] = useState(true)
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
    <section className={`mgis-layer-panel${props.variant === 'pane'
      ? ' mgis-layer-panel--pane' : ` mgis-layer-panel--${props.corner}`}`}
             aria-label="图层管理器">
      <header className="mgis-layer-head">
        <b>{isPane ? MAP_DATA_TITLE : '图层'}</b>
        <span className="mgis-layer-count">{layers.length}</span>
        <span className="mgis-spacer" />
        {layers.length > 0 && (
          <button className="mgis-link" onClick={props.onClear}>清空</button>
        )}
      </header>

      <div className="mgis-layer-body">
        {/* 底图是"一张只读服务"，所以它的行和叠加图层一个语言：
            行尾 × = 从这张图上撤掉那一张（不是删服务，服务还在「目录 → 服务」里，
            点一下就能挂回来）。撤掉之后这一行就没了，剩下几张还在 */}
        <button className="mgis-layer-group" aria-expanded={openBase}
                onClick={() => setOpenBase((value) => !value)}>
          <ChevronIcon className={`mgis-caret${openBase ? ' is-open' : ''}`} />
          <span>底图</span>
          <em>{props.baseId ? '单选' : '无'}</em>
        </button>
        {openBase && (
          <div className="mgis-bm-list" role="radiogroup" aria-label="底图">
            {baseRows.length === 0 && (
              <div className="mgis-layer-empty">还没有底图：从「数据 → 底图」里点一张加进来</div>
            )}
            {baseRows.map((base) => {
              const on = props.baseId === base.id
              return (
                <div key={base.id} role="radio" aria-checked={on}
                     className={`mgis-bm-item${on ? ' is-on' : ''}`}
                     title={`${baseMapUrl(base)}\n单选：同一时刻只有一张底图`}
                     onClick={() => props.onBase(base.id)}>
                  <span className="mgis-radio" />
                  <span className="mgis-layer-name">{base.name}</span>
                  {on && props.onRemoveBase && (
                    <button className="mgis-bm-x" aria-label={`撤掉底图：${base.name}`}
                            title="从这张图上撤掉：它只是一张只读服务，服务本身不删"
                            onClick={(event) => {
                              event.stopPropagation()
                              props.onRemoveBase?.(base.id)
                            }}>
                      <XIcon size={11} />
                    </button>
                  )}
                </div>
              )
            })}
          </div>
        )}

        <button className="mgis-layer-group" aria-expanded={openLayers}
                onClick={() => setOpenLayers((value) => !value)}>
          <ChevronIcon className={`mgis-caret${openLayers ? ' is-open' : ''}`} />
          <span>叠加图层</span>
          <em>{layers.length}</em>
        </button>

        {openLayers && rows.length === 0 && (
          <div className="mgis-layer-empty">在「目录 → 服务」里点一个，就能加到地图</div>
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
                   onClick={() => props.onActive(active ? null : layer.id)}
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

        {/* 表：挂在图上但不进图层——没有范围、没有瓦片，画不成一层。
            所以这里没有眼睛、没有透明度、不能拖动叠放，只有"查看属性"一条路 */}
        {isPane && (
          <>
            <button className="mgis-layer-group" aria-expanded={openTables}
                    onClick={() => setOpenTables((value) => !value)}>
              <ChevronIcon className={`mgis-caret${openTables ? ' is-open' : ''}`} />
              <span>表</span>
              <em>{tables.length}</em>
            </button>
            {openTables && tables.length === 0 && (
              <div className="mgis-layer-empty">还没有表：把表服务「加入图上数据」，或在「可视化」里放一张图</div>
            )}
            {openTables && tables.map((service) => (
              <div className="mgis-layer-item mgis-layer-item--data" key={service.id} data-table-id={service.id}>
                <button className="mgis-layer-row mgis-layer-row--data"
                        title="表不进图层：点开只看属性"
                        onClick={() => props.onOpenTable?.(service)}>
                  <span className="mgis-layer-glyph"><TableIcon size={13} /></span>
                  <span className="mgis-layer-name">{service.name}</span>
                  {service.stale && <span className="mgis-layer-tag is-warn">失效</span>}
                  <span className="mgis-layer-kind">表</span>
                  <span className="mgis-data-act">查看属性</span>
                </button>
              </div>
            ))}
          </>
        )}

        {/* 图表：这张图上挂着的图（左区 / 右区 / 图表区），和表一样属于"图上数据" */}
        {isPane && (
          <>
            <button className="mgis-layer-group" aria-expanded={openCharts}
                    onClick={() => setOpenCharts((value) => !value)}>
              <ChevronIcon className={`mgis-caret${openCharts ? ' is-open' : ''}`} />
              <span>图表</span>
              <em>{charts.length}</em>
            </button>
            {openCharts && charts.length === 0 && (
              <div className="mgis-layer-empty">还没有图表：把表服务的图放上来，或在分享页的展示区点 +</div>
            )}
            {openCharts && charts.map((chart) => {
              const source = tables.find((item) => item.id === chart.service)
              const title = chart.spec.title?.trim() || source?.name || '图表'
              return (
                <div className="mgis-layer-item mgis-layer-item--data" key={chart.id} data-chart-id={chart.id}>
                  <div className="mgis-layer-row mgis-layer-row--data mgis-layer-row--chart"
                       title={`${title}（${SLOT_LABEL[chart.slot]}）`}>
                    <span className="mgis-layer-glyph"><ChartIcon size={13} /></span>
                    <span className="mgis-layer-name">{title}</span>
                    <span className="mgis-layer-tag">{SLOT_LABEL[chart.slot]}</span>
                    {props.onRemoveChart && (
                      <button className="mgis-icon-btn is-danger" title="从图上移出这张图表"
                              aria-label="从图上移出这张图表"
                              onClick={() => props.onRemoveChart?.(chart.id)}>
                        <XIcon size={11} />
                      </button>
                    )}
                  </div>
                </div>
              )
            })}
          </>
        )}
      </div>

      <div className="mgis-layer-foot">
        <div className="mgis-layer-hint">
          拖拽换叠放顺序 · × 只移出地图，服务还在「目录 → 服务」里
        </div>
      </div>
    </section>
  )
}

/** 图上数据窗格：照 ArcGIS Pro 的「内容」窗格——一条抬头（图标 + 名字 + 数量 + 清空 + 收起），
 * 底下整列都是列表（底图、叠加图层、表、图表），地图跟着让出一列宽度而不是被盖住。
 *
 * 为什么不复用浮层那块：浮层是"点开看一下就收掉"的东西，带自己的抬头和脚注，只管显隐与叠放；
 * 窗格是"一直在那儿"的东西，抬头得能收起、也得能说清这是哪一列——所以表、图表只在这边列。
 * 内容还是同一个 LayerPanel，只是换了个不带自己抬头的版本（variant=pane）。 */
export function LayerPane(props: Props & {
  side: 'left' | 'right'
  /** 这一列有多宽（偏好里存着，拖动时是临时值） */
  width?: number
  onResize?: (width: number) => void
  onResizeDone?: (width: number) => void
  /** 收起：等于把图上数据窗格整体关掉，回头从「视图」页签或界面偏好再叫出来 */
  onClose: () => void
}) {
  const { layers } = props
  const total = layers.length + (props.tables?.length ?? 0) + (props.charts?.length ?? 0)
  return (
    <aside className={`mgis-pane mgis-pane--${props.side}`} aria-label={`${MAP_DATA_TITLE}窗格`}
           style={props.width ? { width: `${props.width}px` } : undefined}>
      <PaneResizer side={props.side} width={props.width ?? 264} min={180} max={560}
                   onDrag={(width) => props.onResize?.(width)}
                   onDone={(width) => props.onResizeDone?.(width)} />
      <header className="mgis-pane-head">
        <StackIcon size={13} />
        <span className="mgis-pane-title">{MAP_DATA_TITLE}</span>
        <span className="mgis-layer-count">{total}</span>
        <span className="mgis-spacer" />
        {layers.length > 0 && (
          <button className="mgis-link" onClick={props.onClear}>清空</button>
        )}
        <button className="mgis-icon-btn" title={`收起${MAP_DATA_TITLE}窗格`}
                aria-label={`收起${MAP_DATA_TITLE}窗格`}
                onClick={props.onClose}>
          <XIcon />
        </button>
      </header>
      <LayerPanel variant="pane"
                  layers={layers}
                  tables={props.tables}
                  charts={props.charts}
                  onOpenTable={props.onOpenTable}
                  onRemoveChart={props.onRemoveChart}
                  activeId={props.activeId}
                  baseId={props.baseId}
                  bases={props.bases}
                  onBase={props.onBase}
                  onRemoveBase={props.onRemoveBase}
                  onActive={props.onActive}
                  onToggle={props.onToggle}
                  onOpacity={props.onOpacity}
                  onMove={props.onMove}
                  onReorder={props.onReorder}
                  onRename={props.onRename}
                  onLocate={props.onLocate}
                  onOpen={props.onOpen}
                  onRemove={props.onRemove}
                  onClear={props.onClear} />
    </aside>
  )
}

