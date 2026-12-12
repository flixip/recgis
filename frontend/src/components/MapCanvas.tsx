/** 地图画布：只有一个命令式 Leaflet 实例，React 只负责"同步图层列表"。
 *
 * 契约：图层 = (path | url, kind, spec | feature, visible, opacity)，数组顺序 = 叠放顺序。
 * 瓦片 URL 由 api 生成、要素由服务端转好 WGS84——画布不认识服务地址，也不转坐标系。
 *
 * 叠放靠**每层一个 pane**：Leaflet 的 tilePane(200) / overlayPane(400) 是写死的
 * 两个桶，栅格和矢量天生分家，没法统一排序。给每层建一个 pane、按数组下标写
 * zIndex，两种图层才排得进同一条队（底图留在 tilePane，永远垫在最下面）。
 */
import { useEffect, useRef } from 'react'
import L from 'leaflet'
import { api } from '../api'
import type { BaseMap } from '../basemap'
import type { Corner } from '../prefs'
import type { Layer } from '../types'

interface Props {
  layers: Layer[]
  fit?: { id: string; key: number } | null
  /** 底图也是服务（BASEMAPS 里的一张），单选、只切哪张，不进图层数组 */
  base: BaseMap | null
  /** 缩放控件在哪个角（界面偏好里定） */
  zoom: Corner
  /** 关掉就不画控件；滚轮缩放不受影响 */
  zoomVisible: boolean
}

/** 图层 pane 的起点：底图在 200，Leaflet 的 popup 在 700，中间这段归图层用。 */
const PANE_BASE = 300

/** 偏好里的四角缩写就是 Leaflet 的角名缩写，只差个前缀 */
const ZOOM_CORNER: Record<Corner, L.ControlPosition> = {
  tl: 'topleft', tr: 'topright', bl: 'bottomleft', br: 'bottomright',
}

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

export function MapCanvas({ layers, fit, base, zoom, zoomVisible }: Props) {
  const hostRef = useRef<HTMLDivElement>(null)
  const mapRef = useRef<L.Map | null>(null)
  const tilesRef = useRef<Map<string, L.TileLayer>>(new Map())
  const urlsRef = useRef<Map<string, string>>(new Map())
  const shapesRef = useRef<Map<string, L.GeoJSON>>(new Map())
  const baseRef = useRef<{ id: string; tiles: L.TileLayer[] }>({ id: '', tiles: [] })

  useEffect(() => {
    if (!hostRef.current || mapRef.current) return
    const host = hostRef.current
    const map = L.map(host, { zoomControl: false, attributionControl: true })
    map.setView([34.8, 113.9], 6)
    mapRef.current = map
    // 侧栏收起/展开会让画布整块变宽，Leaflet 不知道容器变了会留着旧瓦片、右下角露白
    const observer = new ResizeObserver(() => map.invalidateSize())
    observer.observe(host)
    return () => {
      observer.disconnect()
      map.remove()
      mapRef.current = null
      tilesRef.current.clear()
      urlsRef.current.clear()
      shapesRef.current.clear()
      baseRef.current = { id: '', tiles: [] }
    }
  }, [])

  /** 缩放按钮换角：Leaflet 的 position 建的时候就写死了，只能拆了重建一个 */
  useEffect(() => {
    const map = mapRef.current
    if (!map || !zoomVisible) return
    const control = L.control.zoom({ position: ZOOM_CORNER[zoom] })
    control.addTo(map)
    return () => { control.remove() }
  }, [zoom, zoomVisible])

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
  const paneFor = (map: L.Map, layer: Layer, index: number) => {
    const name = paneNameOf(layer.id)
    const pane = map.getPane(name) ?? map.createPane(name)
    pane.style.zIndex = String(PANE_BASE + index)
    return name
  }

  /** 栅格：一层瓦片（本地服务走 /api/services 代理，外部服务直接用它的模板） */
  const syncTile = (map: L.Map, layer: Layer, pane: string) => {
    let tile = tilesRef.current.get(layer.id)
    if (!tile) {
      tile = L.tileLayer(layer.tiles, {
        pane,
        maxZoom: 22,
        maxNativeZoom: 22,
        opacity: layer.opacity,
        attribution: layer.service.source === 'external' ? layer.service.name : 'minigis · titiler',
      })
      tilesRef.current.set(layer.id, tile)
      urlsRef.current.set(layer.id, layer.tiles)
    } else if (urlsRef.current.get(layer.id) !== layer.tiles) {
      // 服务的 rev 变了（渲染改了）→ 模板变了 → 只重载这一层的瓦片
      tile.setUrl(layer.tiles)
      urlsRef.current.set(layer.id, layer.tiles)
    }
    if (layer.visible) {
      if (!map.hasLayer(tile)) tile.addTo(map)
      tile.setOpacity(layer.opacity)
    } else if (map.hasLayer(tile)) {
      map.removeLayer(tile)
    }
  }

  /** 矢量：一层 GeoJSON，颜色按图层定，点到要素看名字 */
  const syncShape = (map: L.Map, layer: Layer, pane: string) => {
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


