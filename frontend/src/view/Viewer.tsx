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
import { MapCanvas, type CanvasLayer } from './MapCanvas'
import { ZoomPad } from './ZoomPad'
import { ChartCard } from './chart/ChartCard'
import { SIDE_MIN_ASPECT } from './Showcase'
import { Legend } from './legend/Legend'
import { EyeIcon, EyeOffIcon, RasterIcon, StackIcon, VectorIcon, XIcon } from './icons'
import type {
  ChartSlotDto, FeatureCollection, ShareChartDto, ShareLayerDto, ShareViewDto,
} from '../contract/types'

/** 一行 = 投影里的一层 + 观看者本地改的两个开关 */
interface Row {
  dto: ShareLayerDto
  visible: boolean
  opacity: number
  color: string
}

/** 表不会出现在分享页的图层里（后端发布时就算 missing），补键只为类型闭合 */
const KIND_LABEL: Record<ShareLayerDto['kind'], string> = { raster: '栅', vector: '矢', mosaic: '镶', table: '表' }

interface Props {
  view: ShareViewDto
  /** 顶上那条栏：壳自己写（分享页写标题+badge，插件页写得更少） */
  header?: ReactNode
  /** 图层这块一进来是不是收着（插件页地方小，可以从收起态起） */
  collapsedLayers?: boolean
  /** 要不要排图表列。分享页要；插件右栏默认不要——那一栏是"看地图"的地方，
      图由宿主自己当插件挂上去（`?charts=1` 才跟着排）。 */
  charts?: boolean
}

export function Viewer({ view, header, collapsedLayers = false, charts = true }: Props) {
  const [rows, setRows] = useState<Row[]>([])
  /** 展开着透明度的那一层：点开/再点收起，和工作台同一个语义（只是这里不涉及属性） */
  const [selected, setSelected] = useState<string | null>(null)
  /** 图层这块本身也能收：图看整屏时，一列图层行是纯占地方 */
  const [panelOpen, setPanelOpen] = useState(!collapsedLayers)
  const [features, setFeatures] = useState<Record<string, FeatureCollection>>({})
  /** 缩放按钮要摸到地图实例（Leaflet 自带控件关掉了，和工作台同一条路） */
  const zoomApi = useRef<{ in: () => void; out: () => void } | null>(null)
  /** 窄栏（插件右栏 / 手机）：两列 210 摆不下，改成单列 + 角落件不往中间让。
   *  这一条不是"缩小版"，是同一份投影换一种取景：宽的一屏看六张，窄的一列往下滚。 */
  const [narrow, setNarrow] = useState(() => window.innerWidth <= 720)

  useEffect(() => {
    const onResize = () => setNarrow(window.innerWidth <= 720)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  /** 投影换了就重置本地开关：分享页只会换 token，插件页会跟着宿主切图 */
  useEffect(() => {
    setRows(view.layers.map((dto, index) => ({
      dto,
      visible: dto.visible,
      opacity: dto.opacity,
      color: LAYER_COLORS[index % LAYER_COLORS.length],
    })))
    setSelected(null)
    setFeatures({})
  }, [view])

  /** 矢量层要单独取要素（投影里给的是地址，不是几何）：一层读不到不影响别的层。
      端点回的是 FeaturePage（layer/returned/truncated/geojson），不是裸的 FeatureCollection
      ——直接把整个包丢给 L.geoJSON 会炸 "Invalid GeoJSON object"，整页白掉。 */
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
            setFeatures((current) => ({ ...current, [dto.service]: page.geojson }))
          }
        })
        .catch(() => { /* 这一层没要素就画不出，不拦整张图 */ })
    }
    return () => { alive = false }
  }, [view])

  const base = useMemo(
    () => BASEMAPS.find((item) => item.id === view.map.basemap) ?? null, [view])

  const canvasLayers: CanvasLayer[] = useMemo(() => rows.map((row) => ({
    id: row.dto.service,
    kind: row.dto.kind,
    visible: row.visible,
    opacity: row.opacity,
    tiles: row.dto.tiles ? api.absolute(row.dto.tiles) : undefined,
    bounds: row.dto.bounds,
    color: row.color,
    feature: features[row.dto.service] ?? null,
    service: { name: row.dto.name, source: row.dto.source },
  })), [rows, features])

  const flip = (service: string) => setRows((current) =>
    current.map((row) => (row.dto.service === service ? { ...row, visible: !row.visible } : row)))

  const dim = (service: string, opacity: number) => setRows((current) =>
    current.map((row) => (row.dto.service === service ? { ...row, opacity } : row)))

  /** 显示顺序上 → 下（叠放顺序是 0 在最下，和图层管理器同一套口径） */
  const topFirst = [...rows].reverse()

  /** 四角的图：同一格位可以挂多张，按文档里的顺序往下排 */
  const chartsAt = (slot: ChartSlotDto) => view.charts.filter((chart) => chart.slot === slot)

  /* 排版照发布者那一版来：图层管理器浮着（float）还是排进右列（showcase）。
     缺省按 float——老文档没有这一段，工作台的默认也是浮着。
     这里不自己发明一套，控件主题以后统一安排，先不搞特例。 */
  const layout = view.map.layout ?? { layers: 'float', catalog: 'sidebar' }
  const layersInColumn = layout.layers === 'showcase'
  /** 有没有图要排：没有图的时候两列本身就不存在，控件贴真角落、暗带不画 */
  const hasCharts = charts && view.charts.length > 0
  /** 图层这块进不进列：窄栏有图时进（不然和第一张图抢右上），否则按发布者的排版 */
  const layerInAside = hasCharts && (narrow || layersInColumn)

  /** 图层这块：皮肤直接吃工作台那份 .mgis-layer-panel，这里只多两句位置说明 */
  const layerBlock = panelOpen ? (
    <section className={`mgis-layer-panel mgis-share-layers${layerInAside ? ' is-in-column' : ''}`}
             aria-label="图层">
      <header className="mgis-layer-head">
        <b>图层</b>
        <span className="mgis-layer-count">{rows.length}</span>
        <span className="mgis-spacer" />
        <button className="mgis-icon-btn" title="收起图层" aria-label="收起图层"
                onClick={() => setPanelOpen(false)}>
          <XIcon size={12} />
        </button>
      </header>
      <div className="mgis-share-list">
        {topFirst.length === 0 && <div className="mgis-layer-empty">这张图还没有图层</div>}
        {topFirst.map((row) => {
          const open = selected === row.dto.service
          return (
            <div className={`mgis-layer-item${open ? ' is-active' : ''}`} key={row.dto.service}>
              <div className="mgis-layer-row"
                   title={open ? '收起透明度' : '调这一层的不透明度'}
                   onClick={() => setSelected(open ? null : row.dto.service)}>
                <button className={`mgis-eye${row.visible ? ' is-on' : ''}`}
                        title={row.visible ? '隐藏' : '显示'}
                        aria-pressed={row.visible}
                        onClick={(event) => {
                          event.stopPropagation()    // 点眼睛只切显隐，别顺带把行展开
                          flip(row.dto.service)
                        }}>
                  {row.visible ? <EyeIcon /> : <EyeOffIcon />}
                </button>
                <span className="mgis-layer-glyph" style={{ color: row.color }}>
                  {row.dto.kind === 'vector' ? <VectorIcon size={13} /> : <RasterIcon size={13} />}
                </span>
                <span className="mgis-layer-name" title={row.dto.name}>{row.dto.name}</span>
                <span className={`mgis-layer-kind mgis-kind--${row.dto.kind}`}>
                  {KIND_LABEL[row.dto.kind]}
                </span>
              </div>
              {open && (
                <div className="mgis-layer-op">
                  <span>不透明度</span>
                  <input type="range" min={0} max={100} value={Math.round(row.opacity * 100)}
                         onChange={(event) => dim(row.dto.service, Number(event.target.value) / 100)} />
                  <em>{Math.round(row.opacity * 100)}%</em>
                </div>
              )}
            </div>
          )
        })}
      </div>
      <footer className="mgis-layer-foot">
        <div className="mgis-layer-hint">
          点一层调透明度 · 底图 {base ? base.name : '无'}
        </div>
      </footer>
    </section>
  ) : (
    <button className="mgis-cube mgis-share-layers-cube" title="展开图层" aria-label="展开图层"
            onClick={() => setPanelOpen(true)}>
      <StackIcon size={16} />
    </button>
  )

  /** 一张图卡片：标题优先用图自己的标题，没有就用表服务名。
   *  宽高比跟工作台展示区同一个夹法——这一列也是"一屏放几张"的取景框，
   *  作者按 4:3 排的图在这儿一张就吃掉半屏，观看者一眼只能看一张。 */
  const chartCard = (chart: ShareChartDto) => (
    <ChartCard key={chart.id}
               title={chart.spec.title || chart.name || chart.spec.by}
               data={chart.data}
               aspect={Math.max(chart.spec.aspect ?? 4 / 3, SIDE_MIN_ASPECT)} />
  )

  return (
    <div className={`mgis-share${narrow ? ' is-narrow' : ''}${hasCharts ? '' : ' is-bare'}`}>
      {header}

      <div className="mgis-share-stage">
        <MapCanvas
          layers={canvasLayers}
          base={base}
          view={{ center: view.map.view.center, zoom: view.map.view.zoom }}
          onMap={(map) => {
            zoomApi.current = map
              ? { in: () => map.zoomIn(), out: () => map.zoomOut() }
              : null
          }}
        />

        {/* 左右两列只排图：这两条就是工作台的展示区，列里装"作品"，不装控件。
            控件（缩放、图层、图例）是被这两列"推出来"的角落件——工作台那一套
            --mgis-tray-l/r 的同一口径：列一摆上去，控件就从屏幕角往中间让
            栏宽 + 间距，而不是压进暗带里贴着边。以前它们挂在列里顺排，
            结果缩放贴着屏幕最左、图层面板在暗带正中间，跟工作台完全两种语言。
            整列 pointer-events 关掉，只有卡片自己接鼠标，中间的空隙还能拖地图。

            窄栏只有一列：左右两侧的图按 左 → 右 → 右下 的顺序并进右列往下滚，
            一张都不丢——丢图比挤一点难解释。 */}
        {hasCharts && (narrow ? (
          <aside className="mgis-share-side is-right" aria-label="图与图层">
            {/* 窄栏里图层这块进列：它要是还浮在右上，就和第一张图抢同一块地 */}
            {!layersInColumn && layerBlock}
            {[...chartsAt('left'), ...chartsAt('right')].map(chartCard)}
            {layersInColumn && layerBlock}
            {chartsAt('dock').map(chartCard)}
          </aside>
        ) : (
          <>
            <aside className="mgis-share-side is-left" aria-label="左列">
              {chartsAt('left').map(chartCard)}
            </aside>
            <aside className="mgis-share-side is-right" aria-label="右列">
              {chartsAt('right').map(chartCard)}
              {/* 发布者把图层管理器排进列（工作台 layersForm=showcase）时，它就在这儿，
                  和图一起顺排——和展示区那块是同一个位置 */}
              {layersInColumn && layerBlock}
              {/* 落点选了 dock 的图：这一页本来就是浮层，跟着右列排到底就行，
                  不另开一层，免得右下角三样东西抢同一块地 */}
              {chartsAt('dock').map(chartCard)}
            </aside>
          </>
        ))}

        {/* 被左列推出来的角落件：缩放贴左上（工作台 zoom 的默认角），图例垫左下 */}
        <div className="mgis-share-tray is-left-top">
          <ZoomPad onZoom={(delta) => {
            if (delta > 0) zoomApi.current?.in()
            else zoomApi.current?.out()
          }} />
        </div>
        <div className="mgis-share-tray is-left-bottom">
          <div className="mgis-share-legends">
            {rows.filter((row) => row.visible && row.dto.legend?.visible).map((row) => (
              <div className="mgis-legend-box" key={`legend-${row.dto.service}`}>
                <div className="mgis-legend-head">
                  {row.dto.legend.title || row.dto.name}
                  <em>{row.dto.kind === 'vector' ? '矢量'
                    : row.dto.source === 'external' ? '外部服务' : '服务渲染'}</em>
                </div>
                {row.dto.legend_spec
                  ? <Legend legend={row.dto.legend_spec} config={row.dto.legend} />
                  : <div className="mgis-legend-meta">这一层没有色标</div>}
              </div>
            ))}
          </div>
        </div>

        {/* 被右列推出来的图层管理器：贴右上。发布者把它排进列时（layersForm=showcase）
            这块就不在这儿，跟着右列顺排——现在还多这一段判断，是因为它本来就是两种形态。
            窄栏有图时它已经进列了（见上），只有"没有图"或宽屏浮着两种在这里 */}
        {!layerInAside && (
          <div className="mgis-share-tray is-right-top">{layerBlock}</div>
        )}
      </div>
    </div>
  )
}