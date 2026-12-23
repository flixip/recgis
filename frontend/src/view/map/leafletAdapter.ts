/** Leaflet 版地图适配器：把原先 MapCanvas 里的 Leaflet 逻辑原样收进来。
 *
 * 契约没变：图层数组顺序 = 叠放顺序（每层一个 pane）；栅格走 XYZ，矢量走 GeoJSON；
 * 底图永远垫在最下面的 tilePane。对外只暴露 MapAdapter 的语义方法。
 */
import 'leaflet/dist/leaflet.css'
import L from 'leaflet'
import type { BaseMap } from '../../domain/basemap'
import type { CanvasLayer, MapAdapter, MapBounds, MapViewport } from './types'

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

const DEFAULT_VIEW: MapViewport = { center: [34.8, 113.9], zoom: 6 }

export function createLeafletAdapter(): MapAdapter {
  let map: L.Map | null = null
  const tiles = new Map<string, L.TileLayer>()
  const urls = new Map<string, string>()
  const boundsKeys = new Map<string, string>()
  const shapes = new Map<string, L.GeoJSON>()
  let baseRef: { id: string; tiles: L.TileLayer[] } = { id: '', tiles: [] }
  let base: BaseMap | null = null
  let layers: CanvasLayer[] = []
  let viewCb: ((view: MapViewport) => void) | null = null
  let observer: ResizeObserver | null = null
  let viewport: MapViewport = { center: [...DEFAULT_VIEW.center], zoom: DEFAULT_VIEW.zoom }

  const emitView = () => {
    if (!map || !viewCb) return
    const center = map.getCenter()
    viewCb({ center: [center.lat, center.lng], zoom: map.getZoom() })
  }

  /** 取（没有就建）这一层的 pane，并把 zIndex 摆到它现在的叠放位置 */
  const paneFor = (layer: CanvasLayer, index: number) => {
    const target = map as L.Map
    const name = paneNameOf(layer.id)
    const pane = target.getPane(name) ?? target.createPane(name)
    pane.style.zIndex = String(PANE_BASE + index)
    return name
  }

  /** 栅格：一层瓦片（本地服务走 /api/services 代理，外部服务直接用它的模板） */
  const syncTile = (layer: CanvasLayer, pane: string) => {
    const target = map as L.Map
    const url = layer.tiles
    if (!url) return
    // 数据范围也参与对比：GEE 重新发布后输出影像的 footprint 可能搬了地方，
    // 老 TileLayer 的 bounds 还卡在旧范围上会把新视野里的瓦片全挡掉
    const nextBoundsKey = layer.bounds ? JSON.stringify(layer.bounds) : ''
    let tile = tiles.get(layer.id)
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
      tiles.set(layer.id, tile)
      urls.set(layer.id, url)
      boundsKeys.set(layer.id, nextBoundsKey)
    } else {
      const boundsChanged = boundsKeys.get(layer.id) !== nextBoundsKey
      if (boundsChanged) {
        tile.options.bounds = layer.bounds ? L.latLngBounds(layer.bounds) : undefined
        boundsKeys.set(layer.id, nextBoundsKey)
      }
      if (urls.get(layer.id) !== url) {
        // 服务的 rev 变了（渲染改了）→ 模板变了 → 只重载这一层的瓦片
        tile.setUrl(url)
        urls.set(layer.id, url)
      } else if (boundsChanged) {
        tile.redraw()
      }
    }
    if (layer.visible) {
      if (!target.hasLayer(tile)) tile.addTo(target)
      tile.setOpacity(layer.opacity)
    } else if (target.hasLayer(tile)) {
      target.removeLayer(tile)
    }
  }

  /** 矢量：一层 GeoJSON，颜色按图层定，点到要素看名字 */
  const syncShape = (layer: CanvasLayer, pane: string) => {
    const target = map as L.Map
    let shape = shapes.get(layer.id)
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
        onEachFeature: (feature, item) => {
          const props = (feature.properties ?? null) as Record<string, unknown> | null
          item.bindTooltip(labelOf(props, String(feature.id ?? layer.service.name)),
            { sticky: true, direction: 'top' })
        },
      })
      shapes.set(layer.id, shape)
    }
    if (!shape) return
    // 透明度改了就顺手刷一遍子要素：面 0.22、点 0.7 是各自的底，乘同一个 alpha
    shape.eachLayer((child) => {
      const baseAlpha = child instanceof L.CircleMarker ? 0.7 : 0.22
      ;(child as L.Path).setStyle({ opacity: layer.opacity, fillOpacity: baseAlpha * layer.opacity })
    })
    if (layer.visible) {
      if (!target.hasLayer(shape)) shape.addTo(target)
    } else if (target.hasLayer(shape)) {
      target.removeLayer(shape)
    }
  }

  const syncLayers = () => {
    if (!map) return
    const alive = new Set(layers.map((layer) => layer.id))

    layers.forEach((layer, index) => {
      const pane = paneFor(layer, index)
      if (layer.kind === 'vector') syncShape(layer, pane)
      else syncTile(layer, pane)
    })

    for (const [id, tile] of tiles) {
      if (!alive.has(id)) {
        map.removeLayer(tile)
        tiles.delete(id)
        urls.delete(id)
        boundsKeys.delete(id)
        map.getPane(paneNameOf(id))?.remove()
      }
    }
    for (const [id, shape] of shapes) {
      if (!alive.has(id)) {
        map.removeLayer(shape)
        shapes.delete(id)
        map.getPane(paneNameOf(id))?.remove()
      }
    }
  }

  /** 底图换张 = 把旧的几张瓦片撤掉、按新底图的顺序重挂（永远垫在最下面） */
  const syncBase = () => {
    if (!map) return
    const id = base?.id ?? ''
    if (baseRef.id === id) return
    for (const tile of baseRef.tiles) map.removeLayer(tile)
    const baseTiles = (base?.layers ?? []).map((url) => L.tileLayer(url, {
      subdomains: base?.subdomains ?? [],
      maxZoom: 19,
      maxNativeZoom: base?.maxNativeZoom ?? 18,
      attribution: base?.attribution ?? '',
    }))
    for (const tile of baseTiles) tile.addTo(map)
    baseRef = { id, tiles: baseTiles }
  }

  return {
    mount(host, opts) {
      if (map) return
      const initial = opts?.view ?? viewport
      viewport = { center: [...initial.center], zoom: initial.zoom }
      const next = L.map(host, { zoomControl: false, attributionControl: true })
      /** 版权条里只留底图那一句（© 高德地图）：Leaflet 那个前缀标和自家的 tiler 标
       *  都没必要占这一角，留着像水印 */
      next.attributionControl.setPrefix(false)
      next.setView(viewport.center, viewport.zoom)
      map = next
      /** 相机报出去：拖完/缩完才算一次，`move` 期间每帧都报太吵 */
      next.on('moveend', emitView)
      // 侧栏收起/展开会让画布整块变宽，Leaflet 不知道容器变了会留着旧瓦片、右下角露白
      observer = new ResizeObserver(() => next.invalidateSize())
      observer.observe(host)
      syncBase()
      syncLayers()
    },
    destroy() {
      observer?.disconnect()
      observer = null
      if (map) {
        map.off('moveend', emitView)
        map.remove()
      }
      map = null
      tiles.clear()
      urls.clear()
      boundsKeys.clear()
      shapes.clear()
      baseRef = { id: '', tiles: [] }
    },
    setBase(next) {
      base = next
      syncBase()
    },
    setLayers(next) {
      layers = next
      syncLayers()
    },
    setView(next, opts) {
      viewport = { center: [...next.center], zoom: next.zoom }
      map?.setView(next.center, next.zoom, { animate: opts?.animate ?? false })
    },
    getView() {
      if (!map) return { center: [...viewport.center], zoom: viewport.zoom }
      const center = map.getCenter()
      return { center: [center.lat, center.lng], zoom: map.getZoom() }
    },
    fitBounds(bounds, opts) {
      if (!map) return
      const padding = opts?.padding ?? 0
      map.fitBounds(bounds as L.LatLngBoundsExpression, { padding: [padding, padding] })
    },
    zoomBy(delta) {
      if (!map) return
      if (delta > 0) map.zoomIn()
      else map.zoomOut()
    },
    resize() {
      map?.invalidateSize()
    },
    onView(cb) {
      viewCb = cb
      return () => { if (viewCb === cb) viewCb = null }
    },
  }
}