/** 地图画布：只有一个命令式 Leaflet 实例，React 只负责"同步图层列表"。
 *
 * 契约：图层 = (path | url, kind, spec | feature, visible, opacity)，数组顺序 = 叠放顺序。
 * 瓦片 URL 由 api 生成、要素由服务端转好 WGS84——画布不认识服务地址，也不转坐标系。
 *
 * 叠放靠**每层一个 pane**：Leaflet 的 tilePane(200) / overlayPane(400) 是写死的
 * 两个桶，栅格和矢量天生分家，没法统一排序。给每层建一个 pane、按数组下标写
 * zIndex，两种图层才排得进同一条队（底图留在 tilePane，永远垫在最下面）。
 *
 * leaflet.css 由本文件自己带进来：它属于 Leaflet 而不是某个入口。以前靠"两个入口
 * 共用一个 css 文件"顺带拿到，插件页单独构建时就露馅了——瓦片尺寸与定位全乱。
 */
import 'leaflet/dist/leaflet.css'
import { useEffect, useRef } from 'react'
import L from 'leaflet'
import { api } from '../contract/api'
import type { BaseMap } from '../domain/basemap'
import type { FeatureCollection, ResourceKind } from '../contract/types'

/** 画布眼里的"一层"：工作台的 Layer 与分享页的只读层都满足这个形状。
 *
 * 这里刻意只要这么点：画布只关心"画什么、盖在哪、多透明"，服务的渲染参数、
 * 属性、路径都归别的组件。窄接口让只读页能直接把投影喂进来，不必先伪造一个 Layer。
 */
export interface CanvasLayer {
  id: string
  kind: ResourceKind | 'mosaic'
  visible: boolean
  opacity: number
  /** Leaflet 的瓦片模板（含 {z}/{x}/{y}）；矢量层不看这个 */
  tiles?: string
  /** 数据自己的经纬度范围：视野外那几格不发请求 */
  bounds?: [[number, number], [number, number]] | null
  /** 矢量描边色 */
  color: string
  feature: FeatureCollection | null
  /** 名字与来源：只用于归属标注和一个朝向数据的快捷缩放 */
  service: { name: string; source: string; path?: string | null }
}
interface Props {
  layers: CanvasLayer[]
  fit?: { id: string; key: number } | null
  /** 底图也是服务（BASEMAPS 里的一张），单选、只切哪张，不进图层数组 */
  base: BaseMap | null
  /** 地图建好 / 拆掉时把实例交给外面：缩放按钮自己画，得能调到 zoomIn/zoomOut */
  onMap?: (map: L.Map | null) => void
  /** 建图时落在哪：工作台用默认位置，分享页按地图自己的相机。只在首帧读一次 */
  view?: { center: [number, number]; zoom: number } | null
  /** 相机"跳"过去：打开一张存过的地图时用。`key` 每变一次跳一次——
   *  同一台相机也可能要再跳（又从列表点开同一张），靠它区分 */
  jump?: { center: [number, number]; zoom: number; key: number } | null
  /** 视野变了（拖完 / 缩完）：文档里的相机要跟着改。上层存进草稿，不在这里写盘 */
  onView?: (view: { center: [number, number]; zoom: number }) => void
}

/** 图层 pane 的起点：底图在 200，Leaflet 的 popup 在 700，中间这段归图层用。 */
const PANE_BASE = 300

/** 要素上挂个名字，鼠标移上去能认出是谁（属性里没有就用要素 id）。 */
const LABEL_FIELDS = ['name', 'NAME', 'Name', 'title', 'label', '名称', '省', '市']

function labelOf(properties: Record<string, unknown> | null, fallback: string): string {
  if (!properties) return fallback
  for (const field of LABEL_FIELDS) {
    const value = properties[field]
    if (typeof value === 'string' && value.trim()) return value
  }
  const firstString = Object.values(properties).find((value) => typeof value === 'string')
  return typeof firstString === 'string' && firstString.trim() ? firstString : fallback
}

/** 一层的 pane 名：id 是路径，得先洗成合法的 CSS/JS 标识符片段。 */
const paneNameOf = (id: string) => `mgis-pane-${id.replace(/[^\w-]+/g, '_')}`

export function MapCanvas({ layers, fit, base, onMap, view, jump, onView }: Props) {
  const hostRef = useRef<HTMLDivElement>(null)
  const mapRef = useRef<L.Map | null>(null)
  const tilesRef = useRef<Map<string, L.TileLayer>>(new Map())
  const urlsRef = useRef<Map<string, string>>(new Map())
  const shapesRef = useRef<Map<string, L.GeoJSON>>(new Map())
  const baseRef = useRef<{ id: string; tiles: L.TileLayer[] }>({ id: '', tiles: [] })
  /** 回调每渲染都是新的，存 ref 里，免得因为它重挂地图 */
  const onMapRef = useRef(onMap)
  onMapRef.current = onMap
  /** 视野回调同理：moveend 的监听只在建图时挂一次 */
  const onViewRef = useRef(onView)
  onViewRef.current = onView
  /** 首帧的相机：建图时读它，之后地图自己管视野（用户拖到哪儿就是哪儿） */
  const viewRef = useRef(view)
  viewRef.current = view

  useEffect(() => {
    if (!hostRef.current || mapRef.current) return
    const host = hostRef.current
    const map = L.map(host, { zoomControl: false, attributionControl: true })
    /** 版权条里只留底图那一句（© 高德地图）：Leaflet 那个前缀标和自家的 tiler 标
     *  都没必要占这一角，留着像水印 */
    map.attributionControl.setPrefix(false)
    const home = viewRef.current
    map.setView(home ? home.center : [34.8, 113.9], home ? home.zoom : 6)
    mapRef.current = map
    onMapRef.current?.(map)
    /** 相机报出去：拖完/缩完才算一次，`move` 期间每帧都报太吵 */
    map.on('moveend', () => {
      const center = map.getCenter()
      onViewRef.current?.({ center: [center.lat, center.lng], zoom: map.getZoom() })
    })
    // 侧栏收起/展开会让画布整块变宽，Leaflet 不知道容器变了会留着旧瓦片、右下角露白
    const observer = new ResizeObserver(() => map.invalidateSize())
    observer.observe(host)
    return () => {
      observer.disconnect()
      onMapRef.current?.(null)
      map.remove()
      mapRef.current = null
      tilesRef.current.clear()
      urlsRef.current.clear()
      shapesRef.current.clear()
      baseRef.current = { id: '', tiles: [] }
    }
  }, [])

  useEffect(() => {
    const map = mapRef.current
    if (!map || !jump) return
    // 打开一张存过的图：落到它自己的相机上。map 自己会再发一次 moveend，
    // 那次报回来的就是这同一台相机，不会把草稿改成"未保存"
    map.setView(jump.center, jump.zoom, { animate: false })
  }, [jump])

  /** 底图换张 = 把旧的几张瓦片撤掉、按新底图的顺序重挂（永远垫在最下面的 tilePane） */
  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    const id = base?.id ?? ''
    if (baseRef.current.id === id) return
    for (const tile of baseRef.current.tiles) map.removeLayer(tile)
    const tiles = (base?.layers ?? []).map((url) => L.tileLayer(url, {
      subdomains: base?.subdomains ?? [],
      maxZoom: 19,
      maxNativeZoom: base?.maxNativeZoom ?? 18,
      attribution: base?.attribution ?? '',
    }))
    for (const tile of tiles) tile.addTo(map)
    baseRef.current = { id, tiles }
  }, [base])

  /** 取（没有就建）这一层的 pane，并把 zIndex 摆到它现在的叠放位置 */
  const paneFor = (map: L.Map, layer: CanvasLayer, index: number) => {
    const name = paneNameOf(layer.id)
    const pane = map.getPane(name) ?? map.createPane(name)
    pane.style.zIndex = String(PANE_BASE + index)
    return name
  }

  /** 栅格：一层瓦片（本地服务走 /api/services 代理，外部服务直接用它的模板） */
  const syncTile = (map: L.Map, layer: CanvasLayer, pane: string) => {
    const url = layer.tiles
    if (!url) return
    let tile = tilesRef.current.get(layer.id)
    if (!tile) {
      tile = L.tileLayer(url, {
        pane,
        // 数据自己的范围：视野内没有数据的那几格不发请求（镶嵌边界瓦片不必往返问一次 404）
        bounds: layer.bounds ? L.latLngBounds(layer.bounds) : undefined,
        maxZoom: 22,
        maxNativeZoom: 22,
        opacity: layer.opacity,
        attribution: layer.service.source === 'external' ? layer.service.name : '',
      })
      tilesRef.current.set(layer.id, tile)
      urlsRef.current.set(layer.id, url)
    } else if (urlsRef.current.get(layer.id) !== url) {
      // 服务的 rev 变了（渲染改了）→ 模板变了 → 只重载这一层的瓦片
      tile.setUrl(url)
      urlsRef.current.set(layer.id, url)
    }
    if (layer.visible) {
      if (!map.hasLayer(tile)) tile.addTo(map)
      tile.setOpacity(layer.opacity)
    } else if (map.hasLayer(tile)) {
      map.removeLayer(tile)
    }
  }

  /** 矢量：一层 GeoJSON，颜色按图层定，点到要素看名字 */
  const syncShape = (map: L.Map, layer: CanvasLayer, pane: string) => {
    let shape = shapesRef.current.get(layer.id)
    if (!shape && layer.feature) {
      const alpha = layer.opacity
      shape = L.geoJSON(layer.feature as unknown as GeoJSON.GeoJsonObject, {
        pane,
        style: () => ({
          color: layer.color, weight: 1.6, opacity: alpha, fillOpacity: 0.22 * alpha,
        }),
        pointToLayer: (_feature, latlng) =>
          L.circleMarker(latlng, {
            pane, radius: 4, color: layer.color, opacity: alpha, fillOpacity: 0.7 * alpha,
          }),
        onEachFeature: (feature, target) => {
          const props = (feature.properties ?? null) as Record<string, unknown> | null
          target.bindTooltip(labelOf(props, String(feature.id ?? layer.service.name)),
            { sticky: true, direction: 'top' })
        },
      })
      shapesRef.current.set(layer.id, shape)
    }
    if (!shape) return
    // 透明度改了就顺手刷一遍子要素：面 0.22、点 0.7 是各自的底，乘同一个 alpha
    shape.eachLayer((child) => {
      const base = child instanceof L.CircleMarker ? 0.7 : 0.22
      ;(child as L.Path).setStyle({ opacity: layer.opacity, fillOpacity: base * layer.opacity })
    })
    if (layer.visible) {
      if (!map.hasLayer(shape)) shape.addTo(map)
    } else if (map.hasLayer(shape)) {
      map.removeLayer(shape)
    }
  }

  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    const alive = new Set(layers.map((layer) => layer.id))

    layers.forEach((layer, index) => {
      const pane = paneFor(map, layer, index)
      if (layer.kind === 'vector') syncShape(map, layer, pane)
      else syncTile(map, layer, pane)
    })

    for (const [id, tile] of tilesRef.current) {
      if (!alive.has(id)) {
        map.removeLayer(tile)
        tilesRef.current.delete(id)
        map.getPane(paneNameOf(id))?.remove()
      }
    }
    for (const [id, shape] of shapesRef.current) {
      if (!alive.has(id)) {
        map.removeLayer(shape)
        shapesRef.current.delete(id)
        map.getPane(paneNameOf(id))?.remove()
      }
    }
  }, [layers])

  useEffect(() => {
    const map = mapRef.current
    if (!map || !fit) return
    const layer = layers.find((item) => item.id === fit.id)
    if (!layer) return
    if (layer.kind === 'vector') {
      const shape = shapesRef.current.get(layer.id)
      const bounds = shape?.getBounds()
      if (bounds?.isValid()) map.fitBounds(bounds, { padding: [24, 24] })
      return
    }
    if (!layer.service.path) return
    api.bounds(layer.service.path)
      .then(({ bounds }) => map.fitBounds(bounds as L.LatLngBoundsExpression, { padding: [24, 24] }))
      .catch(() => { /* 视野失败不该拦住出图 */ })
  }, [fit, layers])

  return <div className="mgis-map" ref={hostRef} />
}


