/** 只读地图：一屏"只能看"的地图。
 *
 * 三道闸的前端那一半就在这里：这一页**不认识**服务表、目录、属性接口，
 * 也不画工具条/设置/主题开关——它只有 `GET /api/share/{token}` 这一份投影。
 * 图层允许做的只有两件：显隐、透明度（用户拍板的边界），其余全部跟着发布者。
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../contract/api'
import { BASEMAPS } from '../domain/basemap'
import { LAYER_COLORS } from '../domain/layers'
import { MapCanvas, type CanvasLayer } from '../components/MapCanvas'
import { ZoomPad } from '../components/ZoomPad'
import { ChartCard } from '../components/chart/ChartCard'
import { SIDE_MIN_ASPECT } from '../components/Showcase'
import { Legend } from '../components/legend/Legend'
import { EyeIcon, EyeOffIcon, RasterIcon, StackIcon, VectorIcon, XIcon } from '../icons'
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

/** 快照时刻：本地时区的一句话，只挂在 badge 的 tooltip 上，不占版面 */
function stamp(seconds: number): string {
  const at = new Date(seconds * 1000)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `快照 · ${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`
    + ` ${pad(at.getHours())}:${pad(at.getMinutes())}`
}

export function SharedMap({ token }: { token: string }) {
  const [doc, setDoc] = useState<ShareViewDto | null>(null)
  const [rows, setRows] = useState<Row[]>([])
  /** 展开着透明度的那一层：点开/再点收起，和工作台同一个语义（只是这里不涉及属性） */
  const [selected, setSelected] = useState<string | null>(null)
  /** 图层这块本身也能收：图看整屏时，一列图层行是纯占地方 */
  const [panelOpen, setPanelOpen] = useState(true)
  const [features, setFeatures] = useState<Record<string, FeatureCollection>>({})
  const [error, setError] = useState<string | null>(null)
  /** 缩放按钮要摸到地图实例（Leaflet 自带控件关掉了，和 工作台同一条路） */
  const zoomApi = useRef<{ in: () => void; out: () => void } | null>(null)

  useEffect(() => {
    let alive = true
    api.shareView(token)
      .then((view) => {
        if (!alive) return
        setDoc(view)
        setRows(view.layers.map((dto, index) => ({
          dto,
          visible: dto.visible,
          opacity: dto.opacity,
          color: LAYER_COLORS[index % LAYER_COLORS.length],
        })))
      })
      .catch((err) => { if (alive) setError((err as Error).message) })
    return () => { alive = false }
  }, [token])

  /** 矢量层要单独取要素（投影里给的是地址，不是几何）：一层读不到不影响别的层。
      端点回的是 FeaturePage（layer/returned/truncated/geojson），不是裸的 FeatureCollection
      ——直接把整个包丢给 L.geoJSON 会炸 "Invalid GeoJSON object"，整页白掉。 */
  useEffect(() => {
    if (!doc) return
    let alive = true
    for (const dto of doc.layers) {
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
  }, [doc])

  const base = useMemo(
    () => BASEMAPS.find((item) => item.id === doc?.map.basemap) ?? null, [doc])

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

  if (error) {
    return (
      <div className="mgis-share-msg">
        这张地图打不开：{error}
        <em>链接可能已撤销，或者服务端正在重启。</em>
      </div>
    )
  }
  if (!doc) return <div className="mgis-share-msg">正在打开地图…</div>

  const flip = (service: string) => setRows((current) =>
    current.map((row) => (row.dto.service === service ? { ...row, visible: !row.visible } : row)))

  const dim = (service: string, opacity: number) => setRows((current) =>
    current.map((row) => (row.dto.service === service ? { ...row, opacity } : row)))

  /** 显示顺序上 → 下（叠放顺序是 0 在最下，和图层管理器同一套口径） */
  const topFirst = [...rows].reverse()

  /** 四角的图：同一格位可以挂多张，按文档里的顺序往下排 */
  const chartsAt = (slot: ChartSlotDto) =>
    doc.charts.filter((chart) => chart.slot === slot)

  /* 排版照发布者那一版来：图层管理器浮着（float）还是排进右列（showcase）。
     缺省按 float——老文档没有这一段，工作台的默认也是浮着。
     分享页不再自己发明一套，控件主题以后统一安排，这里先不搞特例。 */
  const layout = doc.map.layout ?? { layers: 'float', catalog: 'sidebar' }
  const layersInColumn = layout.layers === 'showcase'

  /** 图层这块：皮肤直接吃工作台那份 .mgis-layer-panel，分享页只多两句位置说明 */
  const layerBlock = panelOpen ? (
    <section className={`mgis-layer-panel mgis-share-layers${layersInColumn ? ' is-in-column' : ''}`}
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
    <div className="mgis-share">
      <header className="mgis-share-bar">
        <b className="mgis-share-title">{doc.map.name}</b>
        {/* 这一页是快照，不是活引用：说清楚"定格在哪一刻"，省得观看者以为作者刚改完 */}
        <span className="mgis-share-badge" title={doc.took_at ? stamp(doc.took_at) : undefined}>
          只读
        </span>
        {doc.missing > 0 && (
          <span className="mgis-share-warn">{doc.missing} 个图层当时已失效</span>
        )}
        <span className="mgis-spacer" />
        <span className="mgis-share-brand">minigis</span>
      </header>

      <div className="mgis-share-stage">
        <MapCanvas
          layers={canvasLayers}
          base={base}
          view={{ center: doc.map.view.center, zoom: doc.map.view.zoom }}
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
            整列 pointer-events 关掉，只有卡片自己接鼠标，中间的空隙还能拖地图。 */}
        <aside className="mgis-share-side is-left" aria-label="左列">
          {chartsAt('left').map(chartCard)}
        </aside>

        <aside className="mgis-share-side is-right" aria-label="右列">
          {chartsAt('right').map(chartCard)}
          {/* 发布者把图层管理器排进列（工作台 layersForm=showcase）时，它就在这儿，
              和图一起顺排——和展示区那块是同一个位置 */}
          {layersInColumn && layerBlock}
          {/* 落点选了 dock 的图：分享页本来就是一列浮层，跟着右列排到底就行，
              不另开一层，免得右下角三样东西抢同一块地 */}
          {chartsAt('dock').map(chartCard)}
        </aside>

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
            这块就不在这儿，跟着右列顺排——现在还多这一段判断，是因为它本来就是两种形态 */}
        {!layersInColumn && (
          <div className="mgis-share-tray is-right-top">{layerBlock}</div>
        )}
      </div>
    </div>
  )
}
