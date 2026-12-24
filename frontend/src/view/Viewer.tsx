/** Viewer：只读地图的内核。吃一份投影，画一屏。
 *
 * 这一层**不认识**服务表、目录、属性接口，也不画工具条/设置/主题开关——
 * 它只认识 `GET /api/share/{token}` 那份投影（以及以后形状相同的别处投影）。
 * 图层允许做的只有两件：显隐、透明度（用户拍板的边界），其余全部跟着发布者。
 *
 * 壳（分享页 / 插件页 / 以后的工程预览）负责：去哪取投影、错误与加载态、
 * 顶上那条栏里写什么、图之外还挂什么。壳只准 import 本层与 contract/domain，
 * 反过来本层永不 import editor/——这条线由 scripts/check-layers.mjs 守着。
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import './viewer.css'
import { api } from '../contract/api'
import { BASEMAPS } from '../domain/basemap'
import { LAYER_COLORS } from '../domain/layers'
import { MapCanvas } from './MapCanvas'
import { mapEngineOf } from './map/engine'
import type { CanvasLayer, TileIssue } from './map/types'
import { ZoomPad } from './ZoomPad'
import { ChartCard } from './chart/ChartCard'
import { SIDE_MIN_ASPECT } from './Showcase'
import { Legend } from './legend/Legend'
import { LegendCard } from './legend/LegendCard'
import {
  ArrowDownIcon, ArrowUpIcon, ChevronRightIcon, EyeIcon, EyeOffIcon, FolderIcon, LocateIcon, MoreIcon,
  RasterIcon, StackIcon, TableIcon, VectorIcon, XIcon,
} from './icons'
import type {
  FeatureCollection, MapLayoutDto, MapViewDto, ShareChartDto, ShareLayerDto, ShareViewDto,
} from '../contract/types'

/** 一行 = 投影里的一层 + 观看者本地改的两个开关 */
interface Row {
  dto: ShareLayerDto
  visible: boolean
  opacity: number
  color: string
}

/** 图层在 Viewer 里的唯一键：普通层 = 服务 id；GEE 服务 = `服务id:sublayer` */
const rowKey = (dto: ShareLayerDto) => (dto.sublayer ? `${dto.service}:${dto.sublayer}` : dto.service)

/** 表不会出现在分享页的图层里（后端发布时就算 missing），补键只为类型闭合 */
const KIND_LABEL: Record<ShareLayerDto['kind'], string> = {
  raster: '栅', vector: '矢', mosaic: '镶', table: '表', map: '图', terrain: '地',
}

interface Props {
  view: ShareViewDto
  /** 顶上那条栏：壳自己写（分享页写标题+badge，插件页写得更少） */
  header?: ReactNode
  /** 图层这块一进来是不是收着（插件页地方小，可以从收起态起） */
  collapsedLayers?: boolean
  /** 图表怎么摆——三种形态，不是三个开关：
   *  - `columns`：左右两列排（分享页/大屏，一屏看六张）；
   *  - `dock`：角落一个小按钮，点开一个 dock，**只放一张**（插件右栏：三分之一宽，
   *    两列摆不下，showcase 那套在这里根本不成立）；
   *  - `none`：不排（`?charts=0`）。
   */
  charts?: ChartsMode
  /** 壳在图层管理器头里加的动作（插件页放"＋ 添加图层"）；只读页不传 */
  layerActions?: ReactNode
  /** 图层管理器用**控件**那一版皮肤（抬头「图层管理」+ 可折叠的「业务图层」分组）：
   *  插件页要，分享页不要。和 `layerActions` 分开，是因为插件页的浏览态没有 ＋、
   *  但面板还是同一种形态——不能在"按一下编辑"的时候整块换个样子。
   *  不传时按 `layerActions` 推论（老用法）。 */
  control?: boolean
  /** 图层管理器旁边的停靠卡（插件页那个「从数据服务添加」）；不传就不存在 */
  layerDock?: ReactNode
  /** 图层管理器的行尾动作：移出 / 调整叠放顺序（插件页给，只读页不给） */
  onLayerRemove?: (service: string) => void
  /** delta=+1 上移一层（往叠放顺序的上方），-1 下移 */
  onLayerMove?: (service: string, delta: 1 | -1) => void
  /** 行尾那个 ⋯：跳到"服务详情与渲染参数"（工作台 LayerPanel 是同一个入口） */
  onLayerMore?: (service: string) => void
  /** 编辑态的壳：显隐 / 透明度除了在本层生效，也报给外面（草稿要把它存进文档）。
   *  分享页不传——观看者的开关是本地偏好，不该写回作者的文档。 */
  onLayerState?: (service: string, patch: { visible?: boolean; opacity?: number }) => void
  /** 取景变了（拖完/缩完）：相机也是文档的一部分，编辑态要记进草稿 */
  onCamera?: (view: MapViewDto) => void
}

type ChartsMode = 'columns' | 'dock' | 'none'

export function Viewer({
  view, header, collapsedLayers = false, charts = 'columns', layerActions, control, layerDock,
  onLayerRemove, onLayerMove, onLayerMore, onLayerState, onCamera,
}: Props) {
  const [rows, setRows] = useState<Row[]>([])
  /** 展开着透明度的那一层：点开/再点收起，和工作台同一个语义（只是这里不涉及属性） */
  const [selected, setSelected] = useState<string | null>(null)
  /** 图层这块本身也能收：图看整屏时，一列图层行是纯占地方 */
  const [panelOpen, setPanelOpen] = useState(!collapsedLayers)
  /** 目录这块收没收起：收起后角上留一颗小方块，点它再展开（和图层那块同一个语义） */
  const [catalogOpen, setCatalogOpen] = useState(true)
  /** 控件那一版（插件页）里的「业务图层」分组：和 VRMS 一样能收起来 */
  const [groupOpen, setGroupOpen] = useState(true)
  const [features, setFeatures] = useState<Record<string, FeatureCollection>>({})
  /** 画布报上来的瓦片故障：图层行上给个「瓦片失败」标，悬停看原因 */
  const [tileIssues, setTileIssues] = useState<TileIssue[]>([])
  /** 小图 dock 开着没有（只有 `charts='dock'` 用） */
  const [chartOpen, setChartOpen] = useState(false)
  /** 缩放按钮要摸到中性地图句柄（原生控件关掉了，和工作台同一条路） */
  const zoomApi = useRef<{ in: () => void; out: () => void } | null>(null)
  /** 相机回调每渲染都是新的，存 ref 里：挂到适配器上的监听只挂一次 */
  const cameraRef = useRef(onCamera)
  cameraRef.current = onCamera
  /** 缩放到某一层：交给 MapCanvas 的 fit（矢量按要素、栅格按 api.bounds，
   *  和工作台 LayerPanel 的 ◎ 是同一套实现），key 只是让同一层能再点一次 */
  const [fit, setFit] = useState<{ id: string; key: number } | null>(null)
  /** 窄栏（插件右栏 / 手机）：两列 210 摆不下，改成单列 + 角落件不往中间让。
   *  这一条不是"缩小版"，是同一份投影换一种取景：宽的一屏看六张，窄的一列往下滚。 */
  const [narrow, setNarrow] = useState(() => window.innerWidth <= 720)

  useEffect(() => {
    const onResize = () => setNarrow(window.innerWidth <= 720)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  /** 投影换了就重置本地开关：分享页只会换 token，插件页会跟着宿主切图。
   *  展开着的那一层只要还在就不收起——不然按一下 ↑ 换叠放顺序，行自己就缩回去了
   *  （插件页每改一次草稿都会换一份投影）。 */
  useEffect(() => {
    setRows(view.layers.map((dto, index) => ({
      dto,
      visible: dto.visible,
      opacity: dto.opacity,
      color: dto.vector_style?.line.color ?? LAYER_COLORS[index % LAYER_COLORS.length],
    })))
    setSelected((current) => (current && view.layers.some((layer) => rowKey(layer) === current)
      ? current
      : null))
    setFeatures({})
  }, [view])

  /** 矢量层要单独取要素（投影里给的是地址，不是几何）：一层读不到不影响别的层。
      端点回的是 FeaturePage（layer/returned/truncated/geojson），不是裸的 FeatureCollection
      ——直接把整个包丢给画布会炸 "Invalid GeoJSON object"，整页白掉。 */
  useEffect(() => {
    let alive = true
    for (const dto of view.layers) {
      if (dto.kind !== 'vector' || !dto.features) continue
      fetch(api.absolute(dto.features))
        .then((response) => (response.ok
          ? response.json() as Promise<{ geojson: FeatureCollection }>
          : Promise.reject(new Error(`HTTP ${response.status}`))))
        .then((page) => {
          if (alive && page.geojson) {
            const key = rowKey(dto)
            setFeatures((current) => ({ ...current, [key]: page.geojson }))
          }
        })
        .catch(() => { /* 这一层没要素就画不出，不拦整张图 */ })
    }
    return () => { alive = false }
  }, [view])

  const base = useMemo(
    () => BASEMAPS.find((item) => item.id === view.map.basemap) ?? null, [view])

  const canvasLayers: CanvasLayer[] = useMemo(() => rows.map((row) => ({
    id: rowKey(row.dto),
    kind: row.dto.kind,
    visible: row.visible,
    opacity: row.opacity,
    tiles: row.dto.tiles ? api.absolute(row.dto.tiles) : undefined,
    bounds: row.dto.bounds,
    color: row.color,
    vectorStyle: row.dto.vector_style ?? undefined,
    feature: features[rowKey(row.dto)] ?? null,
    service: { name: row.dto.name, source: row.dto.source },
  })), [rows, features])

  const flip = (key: string) => {
    const row = rows.find((item) => rowKey(item.dto) === key)
    if (!row) return
    const visible = !row.visible
    setRows((current) => current.map(
      (item) => (rowKey(item.dto) === key ? { ...item, visible } : item)))
    onLayerState?.(row.dto.service, { visible })
  }

  const dim = (key: string, opacity: number) => {
    const row = rows.find((item) => rowKey(item.dto) === key)
    if (!row) return
    setRows((current) => current.map(
      (item) => (rowKey(item.dto) === key ? { ...item, opacity } : item)))
    onLayerState?.(row.dto.service, { opacity })
  }

  /** 显示顺序上 → 下（叠放顺序是 0 在最下，和图层管理器同一套口径） */
  const topFirst = [...rows].reverse()

  /* 排版照发布者那一版来：图层管理器浮着（float）还是排进右列（showcase）。
     缺省按 float——老文档没有这一段，工作台的默认也是浮着。
     这里不自己发明一套，控件主题以后统一安排，先不搞特例。 */
  const layout: MapLayoutDto = view.map.layout ?? { layers: 'float', catalog: 'sidebar' }
  /* 分享页签摆的控件：分享页上一切皆控件——六件贴角的（开关 + 角位）和两条展示区（列，只有开关）。
     老快照缺这一段或缺项，按默认补：都开着；缩放左上、图层/目录右上、图例左下、图表/署名右下 */
  const share = layout.share ?? {}
  const cornerClass: Record<string, string> = {
    tl: 'is-left-top', tr: 'is-right-top', bl: 'is-left-bottom', br: 'is-right-bottom',
  }
  const cornerKey = (spec: { corner?: string } | undefined, fallback: string) => (
    spec?.corner && cornerClass[spec.corner] ? spec.corner : fallback)
  const zoomOn = share.zoom?.on ?? true
  const zoomCorner = cornerKey(share.zoom, 'tl')
  const legendOn = share.legend?.on ?? true
  const legendCorner = cornerKey(share.legend, 'bl')
  /* 图层管理器 / 目录 / 图表区 / 底图署名：分享页（columns 形态）上的角控件。
     plugin 的 dock 版（charts !== 'columns'）地方小，仍走自己的老路（图层贴右上、图表是小方块），
     这里只管分享页那一套 */
  const paneMode = charts === 'columns'
  const layersOn = paneMode && (share.layers?.on ?? true)
  const layersCorner = cornerKey(share.layers, 'tr')
  const catalogOn = paneMode && (share.catalog?.on ?? true)
  const catalogCorner = cornerKey(share.catalog, 'tr')
  const chartOn = paneMode && (share.chart?.on ?? true)
  const chartCorner = cornerKey(share.chart, 'br')
  const attribOn = share.attributor?.on ?? true
  const attribCorner = cornerKey(share.attributor, 'br')
  const boardLeftOn = share.boardLeft?.on ?? true
  const boardRightOn = share.boardRight?.on ?? true
  /** 展示区只有有图才成列（空栏是工作区的提示，观众不看） */
  const leftCharts = useMemo(() => view.charts.filter((chart) => chart.slot === 'left'), [view])
  const rightCharts = useMemo(() => view.charts.filter((chart) => chart.slot === 'right'), [view])
  const dockCharts = useMemo(() => view.charts.filter((chart) => chart.slot === 'dock'), [view])
  const hasLeftCol = paneMode && boardLeftOn && leftCharts.length > 0
  const hasRightCol = paneMode && boardRightOn && rightCharts.length > 0
  /** 有没有列要摆：有图的那几条展示区才算。列一摆上去，角落件从屏幕角往里让 */
  const columns = hasLeftCol || hasRightCol
  /** 底图署名：底图自带那句 + 外部服务的名字。分享页把 Leaflet 原生那行藏掉（它只会钉在右下），
     改由「署名」控件按角摆 */
  const attribText = useMemo(() => [
    base?.attribution ?? '',
    ...rows.filter((row) => row.dto.source === 'external').map((row) => row.dto.name),
  ].filter(Boolean).join(' · ').replace(/&copy;/g, '©'), [base, rows])
  /** dock 里放哪一张：作者指定放右下那一张（slot='dock'）优先，其次就第一张。
      固定一张、不做切换——窄栏里"翻图表"比"看地图"还费手，插件只回答一个问题。 */
  const dockChart = useMemo(() => {
    if (!view.charts.length) return null
    return view.charts.find((chart) => chart.slot === 'dock') ?? view.charts[0]
  }, [view])

  /** 图层这块：皮肤直接吃工作台那份 .mgis-layer-panel，这里只多两句位置说明。
 *
 * 插件页（`control`）走"地图控件"那一版：抬头 + 一个可折叠的「业务图层」分组行，
 * `＋` 挂在分组行右边——和 dsh-vrms 右栏那张图层控件同形；
 * 分享页没有 `＋` 这种动作，分组行就不出现。 */
  const isControl = control ?? Boolean(layerActions)
  /** 选中一层后那排动作：只读页一个都没有（那边只有显隐与透明度） */
  const hasTools = Boolean(onLayerRemove || onLayerMove || onLayerMore)
  const layerPanel = (
    <section className={`mgis-layer-panel mgis-share-layers${isControl ? ' is-control' : ''}`}
             aria-label="图层">
      <header className="mgis-layer-head">
        <b>{isControl ? '图层管理' : '图层'}</b>
        <span className="mgis-layer-count">{rows.length}</span>
        <span className="mgis-spacer" />
        {/* 面板里不放 ×：开合只认托盘上那颗常驻方块按钮（控件那版和分享页同一套，
            同一件事两个入口只会打架） */}
      </header>
      {isControl && (
        <div className="mgis-layer-sec">
          <button className="mgis-layer-sec-toggle" aria-expanded={groupOpen}
                  onClick={() => setGroupOpen((value) => !value)}>
            <span className={`mgis-caret${groupOpen ? ' is-open' : ''}`}>
              <ChevronRightIcon size={10} />
            </span>
            <span>业务图层</span>
          </button>
          <span className="mgis-spacer" />
          {layerActions}
        </div>
      )}
      <div className={`mgis-share-list${groupOpen || !isControl ? '' : ' is-folded'}`}>
        {topFirst.length === 0 && <div className="mgis-layer-empty">这张图还没有图层</div>}
        {topFirst.map((row, index) => {
          const key = rowKey(row.dto)
          const open = selected === key
          const tileIssue = tileIssues.find((item) => item.id === key)
          return (
            <div className={`mgis-layer-item${open ? ' is-active' : ''}`} key={key}>
              <div className="mgis-layer-row"
                   title={open ? '收起透明度' : '调这一层的不透明度'}
                   onClick={() => setSelected(open ? null : key)}>
                <button className={`mgis-eye${row.visible ? ' is-on' : ''}`}
                        title={row.visible ? '隐藏' : '显示'}
                        aria-pressed={row.visible}
                        onClick={(event) => {
                          event.stopPropagation()    // 点眼睛只切显隐，别顺带把行展开
                          flip(key)
                        }}>
                  {row.visible ? <EyeIcon /> : <EyeOffIcon />}
                </button>
                <span className="mgis-layer-glyph" style={{ color: row.color }}>
                  {row.dto.kind === 'vector' ? <VectorIcon size={13} /> : <RasterIcon size={13} />}
                </span>
                <span className="mgis-layer-name" title={row.dto.name}>{row.dto.name}</span>
                {tileIssue && (
                  <span className="mgis-layer-tag is-error" title={tileIssue.message}>瓦片失败</span>
                )}
                <span className={`mgis-layer-kind mgis-kind--${row.dto.kind}`}>
                  {KIND_LABEL[row.dto.kind]}
                </span>
                {/* 移出留在行上（原来就在这儿）：它是"这一层不要了"的一步，
                    不该藏到展开里再点一次 */}
                {onLayerRemove && (
                  <button className="mgis-layer-remove" title="移出这张地图" aria-label="移出这张地图"
                          onClick={(event) => {
                            event.stopPropagation()
                            onLayerRemove(row.dto.service)
                          }}>
                    <XIcon size={11} />
                  </button>
                )}
              </div>
              {open && (
                <div className="mgis-layer-more">
                  {hasTools && (
                    <div className="mgis-layer-tools">
                      {onLayerMove && (
                        <>
                          <button className="mgis-layer-btn" title="上移一层" aria-label="上移一层"
                                  disabled={index === 0}
                                  onClick={(event) => {
                                    event.stopPropagation()
                                    onLayerMove(row.dto.service, 1)
                                  }}>
                            <ArrowUpIcon size={11} />
                          </button>
                          <button className="mgis-layer-btn" title="下移一层" aria-label="下移一层"
                                  disabled={index === topFirst.length - 1}
                                  onClick={(event) => {
                                    event.stopPropagation()
                                    onLayerMove(row.dto.service, -1)
                                  }}>
                            <ArrowDownIcon size={11} />
                          </button>
                        </>
                      )}
                      {/* 定位交给 MapCanvas：矢量按已载入的要素、栅格按 api.bounds，
                          没有范围时那边静默跳过，不在这儿自己判一遍 */}
                      <button className="mgis-layer-btn" title="缩放到这一层" aria-label="缩放到这一层"
                              onClick={(event) => {
                                event.stopPropagation()
                                setFit({ id: key, key: Date.now() })
                              }}>
                        <LocateIcon size={11} />
                      </button>
                      {onLayerMore && (
                        <button className="mgis-layer-btn" title="服务详情与渲染参数"
                                aria-label="服务详情与渲染参数"
                                onClick={(event) => {
                                  event.stopPropagation()
                                  onLayerMore(row.dto.service)
                                }}>
                          <MoreIcon size={11} />
                        </button>
                      )}
                    </div>
                  )}
                  <div className="mgis-layer-op">
                    <span>不透明度</span>
                    <input type="range" min={0} max={100} value={Math.round(row.opacity * 100)}
                           onChange={(event) => dim(key, Number(event.target.value) / 100)} />
                    <em>{Math.round(row.opacity * 100)}%</em>
                  </div>
                </div>
              )}
            </div>
          )
        })}
      </div>
      {/* 控件那一版没有脚注：动作都在选中后的那两排里，底下再来一行字就是废话 */}
      {!isControl && (
        <footer className="mgis-layer-foot">
          <div className="mgis-layer-hint">
            点一层调透明度 · 底图 {base ? base.name : '无'}
          </div>
        </footer>
      )}
    </section>
  )

  /** 图层这块：常驻方块按钮 + 面板（按钮管开合，和 vgfs 地图一样）。
      面板自己不带叉——分享页和插件控件版都是这一副：点按钮显/隐面板 */
  const layerBlock = (
    <>
      <button
        className={`mgis-cube mgis-share-layers-cube${panelOpen ? ' is-on' : ''}`}
        title={panelOpen ? '收起图层' : isControl ? '图层管理' : '展开图层'}
        aria-label={panelOpen ? '收起图层' : isControl ? '图层管理' : '展开图层'}
        aria-expanded={panelOpen}
        onClick={() => setPanelOpen((value) => !value)}
      >
        <StackIcon size={16} />
      </button>
      {panelOpen && layerPanel}
    </>
  )

  /** 目录（只读版）：这张图用到的服务清单——图层 + 图表引用的表服务。
      不露本地路径、不给任何操作：观众看得到有哪些数据，改不了。
      同一份服务只列一次（两个图引用同一张表不占两行） */
  const catalogRows: { key: string; name: string; kind: ShareLayerDto['kind'] }[] = []
  const seenServices = new Set<string>()
  for (const row of rows) {
    const key = rowKey(row.dto)
    if (seenServices.has(key)) continue
    seenServices.add(key)
    catalogRows.push({ key: `layer-${key}`, name: row.dto.name, kind: row.dto.kind })
  }
  for (const chart of view.charts) {
    if (seenServices.has(chart.service)) continue
    seenServices.add(chart.service)
    catalogRows.push({ key: `chart-${chart.service}`, name: chart.name || chart.service, kind: 'table' })
  }
  const catalogPanel = (
    <section className="mgis-layer-panel mgis-share-layers mgis-share-catalog" aria-label="目录">
      <header className="mgis-layer-head">
        <b>目录</b>
        <span className="mgis-layer-count">{catalogRows.length}</span>
      </header>
      <div className="mgis-share-list">
        {catalogRows.length === 0 && <div className="mgis-layer-empty">这张图还没有服务</div>}
        {catalogRows.map((item) => (
          <div className="mgis-layer-item" key={item.key}>
            <div className="mgis-layer-row">
              <span className="mgis-layer-glyph">
                {item.kind === 'vector' ? <VectorIcon size={13} />
                  : item.kind === 'table' ? <TableIcon size={13} />
                    : <RasterIcon size={13} />}
              </span>
              <span className="mgis-layer-name" title={item.name}>{item.name}</span>
              <span className={`mgis-layer-kind mgis-kind--${item.kind}`}>
                {KIND_LABEL[item.kind] ?? item.kind}
              </span>
            </div>
          </div>
        ))}
      </div>
      <footer className="mgis-layer-foot">
        <div className="mgis-layer-hint">只读服务清单 · 观众看得到，改不了</div>
      </footer>
    </section>
  )

  /** 一张图的标题：图自己的标题优先，没有就用表服务名 */
  const chartTitle = (chart: ShareChartDto) => chart.spec.title || chart.name || chart.spec.by

  /** 一张图卡片：宽高比跟工作台展示区同一个夹法——这一列也是"一屏放几张"的取景框，
   *  作者按 4:3 排的图在这儿一张就吃掉半屏，观看者一眼只能看一张。 */
  const chartCard = (chart: ShareChartDto) => (
    <ChartCard key={chart.id}
               title={chartTitle(chart)}
               data={chart.data}
               aspect={Math.max(chart.spec.aspect ?? 4 / 3, SIDE_MIN_ASPECT)} />
  )

  /** 四角托盘：同角控件叠成一列（顺序同工作台：缩放、图层、目录、图例、图表、署名）。
   *  托盘贴底时 DOM 里最后一件落在最底下——署名垫底，和原生那行版权条一个位置 */
  const trays: Record<string, ReactNode[]> = { tl: [], tr: [], bl: [], br: [] }
  const pushTray = (corner: string, key: string, node: ReactNode) => {
    trays[corner].push(
      <div className="mgis-share-tray-item" key={key} data-share-widget={key}>{node}</div>,
    )
  }
  if (zoomOn) {
    pushTray(zoomCorner, 'zoom', (
      <ZoomPad onZoom={(delta) => {
        if (delta > 0) zoomApi.current?.in()
        else zoomApi.current?.out()
      }} />
    ))
  }
  if (paneMode && layersOn) pushTray(layersCorner, 'layers', layerBlock)
  if (paneMode && catalogOn) {
    pushTray(catalogCorner, 'catalog', (
      <>
        <button className={`mgis-cube mgis-share-catalog-cube${catalogOpen ? ' is-on' : ''}`}
                title={catalogOpen ? '收起目录' : '展开目录'}
                aria-label={catalogOpen ? '收起目录' : '展开目录'}
                aria-expanded={catalogOpen}
                onClick={() => setCatalogOpen((value) => !value)}>
          <FolderIcon size={16} />
        </button>
        {catalogOpen && catalogPanel}
      </>
    ))
  }
  /** 图例：只摆真开着图例的层；一份都没有时什么都不画（观众的页面不放虚线占位） */
  const shownLegends = rows.filter((row) => row.visible && row.dto.legend?.visible)
  if (legendOn && shownLegends.length > 0) {
    pushTray(legendCorner, 'legend', (
      <div className="mgis-share-legends">
        {shownLegends.map((row) => (
          <LegendCard key={`legend-${rowKey(row.dto)}`}
                      title={row.dto.legend.title || row.dto.name}
                      tag={row.dto.kind === 'vector' ? '矢量'
                        : row.dto.source === 'external' ? '外部服务'
                        : row.dto.source === 'gee' ? 'GEE 服务' : '服务渲染'}>
            {row.dto.legend_spec
              ? <Legend legend={row.dto.legend_spec} config={row.dto.legend} />
              : <div className="mgis-legend-meta">这一层没有色标</div>}
          </LegendCard>
        ))}
      </div>
    ))
  }
  if (paneMode && chartOn && dockCharts.length > 0) {
    pushTray(chartCorner, 'chart', (
      <div className="mgis-share-dockcharts">{dockCharts.map(chartCard)}</div>
    ))
  }
  if (attribOn && attribText) {
    pushTray(attribCorner, 'attributor',
      <div className="mgis-attrib" title="底图与服务署名">{attribText}</div>)
  }

  return (
    <div className={`mgis-share${narrow ? ' is-narrow' : ''}${columns ? '' : ' is-bare'}`
      + `${hasLeftCol ? ' is-col-left' : ''}${hasRightCol ? ' is-col-right' : ''}`}>
      {header}

      <div className="mgis-share-stage">
        <MapCanvas
          layers={canvasLayers}
          fit={fit}
          base={base}
          engine={mapEngineOf(view.map.dimension)}
          terrain={view.map.terrain
            ? { name: view.map.name || 'DEM', url: api.absolute(view.map.terrain) }
            : null}
          view={{ center: view.map.view.center, zoom: view.map.view.zoom }}
          onHandle={(handle) => { zoomApi.current = handle }}
          onTileIssuesChange={setTileIssues}
          // 取景变了就报给壳：编辑态要把相机记进草稿，退出再进来还回到原处
          onView={(next) => cameraRef.current?.(next)}
        />

        {/* 左右两条展示区：只排图（slot 落点 left / right），不装控件——这两条就是工作台的展示区。
            列一摆上去，四角托盘就从屏幕角往里让（--mgis-tray-l/r，栏宽 + 间距）；
            只有真的有图的那一侧才成列，没图的那一侧连暗带都不画。
            整列 pointer-events 关掉，只有卡片自己接鼠标，中间的空隙还能拖地图。
            窄栏只有一列：左右两侧的图并进右列往下滚，一张都不丢 */}
        {columns && (narrow ? (
          <aside className="mgis-share-side is-right" aria-label="图与图表">
            {hasLeftCol && leftCharts.map(chartCard)}
            {hasRightCol && rightCharts.map(chartCard)}
          </aside>
        ) : (
          <>
            {hasLeftCol && (
              <aside className="mgis-share-side is-left" aria-label="左列">
                {leftCharts.map(chartCard)}
              </aside>
            )}
            {hasRightCol && (
              <aside className="mgis-share-side is-right" aria-label="右列">
                {rightCharts.map(chartCard)}
              </aside>
            )}
          </>
        ))}

        {/* 四角托盘：分享页上一切皆控件——缩放、图层管理器、目录、图例区、图表区、底图署名
            各按 share 布局贴角（同角的按清单顺序从上往下摞）。
            没东西的角不画托盘的壳 */}
        {(Object.keys(trays) as string[]).map((corner) => trays[corner].length > 0 && (
          <div className={`mgis-share-tray ${cornerClass[corner]}`} key={corner}>
            {trays[corner]}
          </div>
        ))}

        {/* plugin 的 dock 版（charts !== 'columns'）：地方小，不走分享页那一套——图层块贴右上托盘，
            停靠卡跟在它旁边（绝对定位，不占托盘的地；面板收起时它跟着收起） */}
        {!paneMode && (
          <div className="mgis-share-tray is-right-top">
            {layerBlock}
            {(!layerActions || panelOpen) && layerDock}
          </div>
        )}

        {/* 小图插件：一个方块按钮，点开右下角一个 dock，里面**只有一张**。
            插件右栏只有三分之一屏宽，showcase 那套两列在这里没有位置——能做的
            就是"地图 + 一个随手能看的表"，所以这里不做切换、不做多张。
            皮吃两块现成的：收起态是 .mgis-cube（和图层面板那块同形），
            展开态是 .mgis-layer-panel 的框——这页不开自己的特例。 */}
        {charts === 'dock' && dockChart && (
          <div className="mgis-share-tray is-right-bottom">
            {chartOpen ? (
              <section className="mgis-layer-panel mgis-share-chart" aria-label="图表">
                <header className="mgis-layer-head">
                  <b>{chartTitle(dockChart)}</b>
                  <span className="mgis-spacer" />
                  <button className="mgis-icon-btn" title="收起" aria-label="收起图表"
                          onClick={() => setChartOpen(false)}>
                    <XIcon size={12} />
                  </button>
                </header>
                <div className="mgis-share-chart-body">{chartCard(dockChart)}</div>
              </section>
            ) : (
              <button className="mgis-cube" title={chartTitle(dockChart)}
                      aria-label="看这张表" onClick={() => setChartOpen(true)}>
                <TableIcon size={16} />
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  )
}