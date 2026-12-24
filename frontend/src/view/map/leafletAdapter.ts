/** Leaflet 版地图适配器：把原先 MapCanvas 里的 Leaflet 逻辑原样收进来，另加编辑态。
 *
 * 契约没变：图层数组顺序 = 叠放顺序（每层一个 pane）；栅格走 XYZ，矢量走 GeoJSON；
 * 底图永远垫在最下面的 tilePane。编辑能力（点/线/面绘制、顶点/边捕捉、选择、
 * 空间查询拾取框）都在这一层落地，且只通过 EditorState / EditorCallbacks 与上层说话。
 */
import 'leaflet/dist/leaflet.css'
import L from 'leaflet'
import type { BaseMap } from '../../domain/basemap'
import { DASH_ARRAY, styleOfLayer } from '../../domain/vectorStyle'
import type { FeatureCollection, VectorStyle } from '../../contract/types'
import type {
  CanvasLayer, EditTool, EditorCallbacks, EditorState, GeoJsonFeature, GeoJsonGeometry,
  MapAdapter, MapBounds, MapViewport, TileEvent,
} from './types'
import { BASE_TILE_ID } from './types'

/** 图层 pane 的起点：底图在 200，Leaflet 的 popup 在 700，中间这段归图层用。 */
const PANE_BASE = 300
const DRAFT_LAYER_ID = '__draft__'
const SNAP_PX = 12
const HIGHLIGHT = '#f59e0b'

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

interface ShapeItem {
  item: L.Layer
  index: number
  feature: GeoJsonFeature
}

interface ShapeEntry {
  shape: L.GeoJSON
  styleKey: string
  feature: FeatureCollection | null
  items: ShapeItem[]
}

interface RawVertex {
  latlng: L.LatLng
  label: string
}

interface RawEdge {
  a: L.LatLng
  b: L.LatLng
  label: string
}

interface SnapVertex extends RawVertex {
  point: L.Point
}

interface SnapEdge extends RawEdge {
  pa: L.Point
  pb: L.Point
}

interface SnapCache {
  vertices: SnapVertex[]
  edges: SnapEdge[]
}

const isTypingTarget = (target: EventTarget | null) => {
  const node = target as HTMLElement | null
  if (!node || !node.tagName) return false
  const tag = node.tagName.toLowerCase()
  return tag === 'input' || tag === 'textarea' || tag === 'select' || node.isContentEditable
}

const geometryClassOf = (geometry: GeoJsonGeometry | null | undefined): 'point' | 'line' | 'polygon' | 'other' => {
  const type = geometry?.type ?? ''
  if (type.includes('Point')) return 'point'
  if (type.includes('Line')) return 'line'
  if (type.includes('Polygon')) return 'polygon'
  return 'other'
}

/** 自定义点符号（方块/三角/菱形）的 SVG：Leaflet 原生只有圆点，其余用 divIcon */
function pointSvg(style: VectorStyle['point'], opacity: number, selected: boolean): string {
  const size = Math.max(5, Math.min(28, Math.round(style.size)))
  const stroke = selected ? HIGHLIGHT : style.color
  const sw = selected ? 2.6 : 1.4
  const pad = sw
  const fillOpacity = Math.max(0, Math.min(1, style.opacity * opacity))
  const strokeOpacity = Math.max(0, Math.min(1, opacity))
  const common = `fill="${style.fill}" fill-opacity="${fillOpacity}" stroke="${stroke}" stroke-opacity="${strokeOpacity}" stroke-width="${sw}" stroke-linejoin="round"`
  let body = ''
  if (style.shape === 'square') {
    body = `<rect x="${pad}" y="${pad}" width="${size - pad * 2}" height="${size - pad * 2}" rx="1.4" ${common}/>`
  } else if (style.shape === 'triangle') {
    body = `<polygon points="${size / 2},${pad} ${size - pad},${size - pad} ${pad},${size - pad}" ${common}/>`
  } else if (style.shape === 'diamond') {
    body = `<polygon points="${size / 2},${pad} ${size - pad},${size / 2} ${size / 2},${size - pad} ${pad},${size / 2}" ${common}/>`
  } else {
    body = `<circle cx="${size / 2}" cy="${size / 2}" r="${(size - pad * 2) / 2}" ${common}/>`
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" style="display:block;overflow:visible">${body}</svg>`
}

function collectGeometry(
  geometry: GeoJsonGeometry | null | undefined,
  label: string,
  vertices: RawVertex[],
  edges: RawEdge[],
) {
  if (!geometry) return
  const coords = geometry.coordinates as unknown
  const pushLine = (points: unknown[]): L.LatLng[] => {
    const line: L.LatLng[] = []
    for (const raw of points) {
      if (!Array.isArray(raw) || raw.length < 2) continue
      const lng = Number(raw[0])
      const lat = Number(raw[1])
      if (!Number.isFinite(lng) || !Number.isFinite(lat)) continue
      const ll = L.latLng(lat, lng)
      vertices.push({ latlng: ll, label })
      line.push(ll)
    }
    for (let i = 1; i < line.length; i += 1) {
      edges.push({ a: line[i - 1], b: line[i], label })
    }
    return line
  }
  if (geometry.type === 'Point') {
    if (Array.isArray(coords) && coords.length >= 2) {
      const lng = Number(coords[0]); const lat = Number(coords[1])
      if (Number.isFinite(lng) && Number.isFinite(lat)) vertices.push({ latlng: L.latLng(lat, lng), label })
    }
  } else if (geometry.type === 'MultiPoint') {
    if (Array.isArray(coords)) for (const pt of coords) {
      if (!Array.isArray(pt) || pt.length < 2) continue
      const lng = Number(pt[0]); const lat = Number(pt[1])
      if (Number.isFinite(lng) && Number.isFinite(lat)) vertices.push({ latlng: L.latLng(lat, lng), label })
    }
  } else if (geometry.type === 'LineString') {
    if (Array.isArray(coords)) pushLine(coords)
  } else if (geometry.type === 'MultiLineString') {
    if (Array.isArray(coords)) for (const line of coords) if (Array.isArray(line)) pushLine(line)
  } else if (geometry.type === 'Polygon') {
    if (Array.isArray(coords)) for (const ring of coords) if (Array.isArray(ring)) pushLine(ring)
  } else if (geometry.type === 'MultiPolygon') {
    if (Array.isArray(coords)) for (const polygon of coords) {
      if (!Array.isArray(polygon)) continue
      for (const ring of polygon) if (Array.isArray(ring)) pushLine(ring)
    }
  } else if (geometry.type === 'GeometryCollection') {
    const geometries = (geometry as unknown as { geometries?: GeoJsonGeometry[] }).geometries ?? []
    for (const child of geometries) collectGeometry(child, label, vertices, edges)
  }
}

export function createLeafletAdapter(): MapAdapter {
  let map: L.Map | null = null
  const tiles = new Map<string, L.TileLayer>()
  const urls = new Map<string, string>()
  const boundsKeys = new Map<string, string>()
  const shapes = new Map<string, ShapeEntry>()
  let baseRef: { id: string; tiles: L.TileLayer[] } = { id: '', tiles: [] }
  let base: BaseMap | null = null
  let layers: CanvasLayer[] = []
  let viewCb: ((view: MapViewport) => void) | null = null
  let tileCb: ((event: TileEvent) => void) | null = null
  let observer: ResizeObserver | null = null
  let viewport: MapViewport = { center: [...DEFAULT_VIEW.center], zoom: DEFAULT_VIEW.zoom }

  /* ------------------------------------------------------------ 编辑态状态 */
  let editor: EditorState | null = null
  let editorCb: EditorCallbacks | null = null
  let draftGroup: L.LayerGroup | null = null
  let sketchGroup: L.LayerGroup | null = null
  let queryGroup: L.LayerGroup | null = null
  let snapLayer: L.CircleMarker | null = null
  let draftKey = ''
  let queryPointRef: [number, number] | null | undefined
  let queryRectRef: MapBounds | null | undefined
  let queryHighlightRef: FeatureCollection | null | undefined
  let lastFeatureClick = 0
  const sketchPts: L.LatLng[] = []
  let sketchCursor: L.LatLng | null = null
  let boxStart: L.LatLng | null = null
  let boxTemp: L.Rectangle | null = null
  let rawVertices: RawVertex[] = []
  let rawEdges: RawEdge[] = []
  let snapDirty = true
  let snapCache: SnapCache | null = null

  const emitView = () => {
    if (!map || !viewCb) return
    const center = map.getCenter()
    viewCb({ center: [center.lat, center.lng], zoom: map.getZoom() })
  }

  const ensurePane = (name: string, zIndex: number) => {
    if (!map) return name
    const pane = map.getPane(name) ?? map.createPane(name)
    pane.style.zIndex = String(zIndex)
    return name
  }

  /** 取（没有就建）这一层的 pane，并把 zIndex 摆到它现在的叠放位置 */
  const paneFor = (layer: CanvasLayer, index: number) => {
    const target = map as L.Map
    const name = paneNameOf(layer.id)
    const pane = target.getPane(name) ?? target.createPane(name)
    pane.style.zIndex = String(PANE_BASE + index)
    return name
  }

  /* ------------------------------------------------------------ 栅格与底图 */

  const reportTile = (event: TileEvent) => tileCb?.(event)

  /** 瓦片探活：error 报给外壳去回查原因，load 用来把已恢复的层清回正常 */
  const bindTileHealth = (tile: L.TileLayer, id: string, fallbackUrl: () => string) => {
    tile.on('tileerror', (event) => {
      const tileEl = (event as L.TileErrorEvent).tile
      const src = (tileEl as HTMLImageElement | undefined)?.src || fallbackUrl()
      reportTile({ id, status: 'error', url: src })
    })
    tile.on('tileload', (event) => {
      const tileEl = (event as L.TileEvent).tile as HTMLImageElement | undefined
      reportTile({ id, status: 'ok', url: tileEl?.src || fallbackUrl() })
    })
  }

  /** 栅格：一层瓦片（本地服务走 /api/services 代理，外部服务直接用它的模板） */
  const syncTile = (layer: CanvasLayer, pane: string) => {
    const target = map as L.Map
    const url = layer.tiles
    if (!url) return
    const nextBoundsKey = layer.bounds ? JSON.stringify(layer.bounds) : ''
    let tile = tiles.get(layer.id)
    if (!tile) {
      tile = L.tileLayer(url, {
        pane,
        bounds: layer.bounds ? L.latLngBounds(layer.bounds) : undefined,
        maxZoom: 22,
        maxNativeZoom: 22,
        opacity: layer.opacity,
        attribution: layer.service.source === 'external' ? layer.service.name : '',
      })
      bindTileHealth(tile, layer.id, () => urls.get(layer.id) ?? url)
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
        urls.set(layer.id, url)
        reportTile({ id: layer.id, status: 'reset' })
        tile.setUrl(url)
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

  /* ------------------------------------------------------------ 矢量样式 */

  const selectedIndexOf = (layerId: string): number[] => {
    const ref = editor?.selected
    if (!ref || ref.layerId !== layerId) return []
    return [ref.index]
  }

  const applyFeatureStyle = (
    item: L.Layer,
    feature: GeoJsonFeature,
    layerId: string,
    baseStyle: VectorStyle,
    layerOpacity: number,
    selected: boolean,
  ) => {
    const geomClass = geometryClassOf(feature.geometry)
    if (item instanceof L.CircleMarker) {
      const p = baseStyle.point
      const opacity = Math.max(0, Math.min(1, layerOpacity))
      item.setStyle({
        radius: Math.max(2, p.size / 2),
        color: selected ? HIGHLIGHT : p.color,
        weight: selected ? 3 : 1.4,
        opacity,
        fillColor: p.fill,
        fillOpacity: Math.max(0, Math.min(1, p.opacity * opacity)),
      })
      return
    }
    if (item instanceof L.Path) {
      const opacity = Math.max(0, Math.min(1, layerOpacity))
      if (geomClass === 'polygon') {
        const p = baseStyle.polygon
        item.setStyle({
          color: selected ? HIGHLIGHT : p.color,
          weight: selected ? p.width + 1.8 : p.width,
          opacity: Math.max(0, Math.min(1, p.opacity * opacity)),
          fillColor: p.fill,
          fillOpacity: Math.max(0, Math.min(1, p.fillOpacity * opacity)),
          dashArray: undefined,
        })
      } else {
        const l = baseStyle.line
        item.setStyle({
          color: selected ? HIGHLIGHT : l.color,
          weight: selected ? l.width + 1.6 : l.width,
          opacity: Math.max(0, Math.min(1, l.opacity * opacity)),
          dashArray: DASH_ARRAY[l.dash],
          fill: false,
        })
      }
      return
    }
    // 自定义 divIcon 点：选中态靠 CSS 描边/投影 + class
    const el = (item as L.Marker).getElement?.()
    if (el) {
      el.classList.toggle('is-mgis-selected', selected)
      el.dataset.mgisLayer = layerId
    }
  }

  const pointToLayer = (
    baseStyle: VectorStyle,
    layerOpacity: number,
    pane: string,
    selected: boolean,
  ) => (feature: GeoJSON.Feature, latlng: L.LatLngExpression) => {
    const p = baseStyle.point
    const ll = L.latLng(latlng)
    if (p.shape === 'circle') {
      return L.circleMarker(ll, {
        pane,
        radius: Math.max(2, p.size / 2),
        color: selected ? HIGHLIGHT : p.color,
        weight: selected ? 3 : 1.4,
        opacity: Math.max(0, Math.min(1, layerOpacity)),
        fillColor: p.fill,
        fillOpacity: Math.max(0, Math.min(1, p.opacity * layerOpacity)),
      })
    }
    const size = Math.max(5, Math.min(28, Math.round(p.size)))
    return L.marker(ll, {
      pane,
      keyboard: false,
      icon: L.divIcon({
        className: `mgis-pt-icon${selected ? ' is-mgis-selected' : ''}`,
        html: pointSvg(p, layerOpacity, selected),
        iconSize: [size, size],
        iconAnchor: [size / 2, size / 2],
      }),
    }) as unknown as L.Layer
  }

  const styleKeyOf = (layer: CanvasLayer, style: VectorStyle) =>
    JSON.stringify([style, layer.opacity])

  /** 矢量：一层 GeoJSON；点/线/面按 vectorStyle 符号化，选中态描边高亮 */
  const syncShape = (layer: CanvasLayer, pane: string) => {
    const target = map as L.Map
    const baseStyle = styleOfLayer(layer)
    const key = styleKeyOf(layer, baseStyle)
    let entry = shapes.get(layer.id)
    const needsBuild = !entry || entry.styleKey !== key || entry.feature !== layer.feature
    if (needsBuild && layer.feature) {
      if (entry && target.hasLayer(entry.shape)) target.removeLayer(entry.shape)
      const sourceFeatures = layer.feature.features
      const selectedIndex = selectedIndexOf(layer.id)[0]
      const items: ShapeItem[] = []
      let cursor = 0
      const shape = L.geoJSON(layer.feature as unknown as GeoJSON.GeoJsonObject, {
        pane,
        style: (feature) => {
          const geomClass = geometryClassOf(feature?.geometry as GeoJsonGeometry | null)
          const selected = feature ? sourceFeatures.indexOf(feature as unknown as GeoJsonFeature) === selectedIndex : false
          if (geomClass === 'polygon') {
            const p = baseStyle.polygon
            return {
              color: selected ? HIGHLIGHT : p.color,
              weight: selected ? p.width + 1.8 : p.width,
              opacity: Math.max(0, Math.min(1, p.opacity * layer.opacity)),
              fillColor: p.fill,
              fillOpacity: Math.max(0, Math.min(1, p.fillOpacity * layer.opacity)),
            }
          }
          const l = baseStyle.line
          return {
            color: selected ? HIGHLIGHT : l.color,
            weight: selected ? l.width + 1.6 : l.width,
            opacity: Math.max(0, Math.min(1, l.opacity * layer.opacity)),
            dashArray: DASH_ARRAY[l.dash],
          }
        },
        pointToLayer: (feature, latlng) => {
          const idx = sourceFeatures.indexOf(feature as unknown as GeoJsonFeature)
          return pointToLayer(baseStyle, layer.opacity, pane, idx === selectedIndex)(feature, latlng)
        },
        onEachFeature: (feature, item) => {
          const typed = feature as unknown as GeoJsonFeature
          let index = sourceFeatures.indexOf(typed)
          if (index < 0) index = cursor
          cursor += 1
          items.push({ item, index, feature: typed })
          const props = (feature.properties ?? null) as Record<string, unknown> | null
          item.bindTooltip(labelOf(props, String(feature.id ?? layer.service.name)),
            { sticky: true, direction: 'top' })
          item.on('click', (event: L.LeafletMouseEvent) => {
            if (!editor || editor.tool !== 'select') return
            lastFeatureClick = performance.now()
            L.DomEvent.stopPropagation(event.originalEvent)
            editorCb?.onSelect({
              layerId: layer.id,
              index,
              properties: props ?? {},
              geometry: typed.geometry as GeoJsonGeometry,
            })
          })
        },
      })
      entry = { shape, styleKey: key, feature: layer.feature, items }
      shapes.set(layer.id, entry)
    }
    if (!entry) return
    // 选择/取消选择时只改样式，不重建 GeoJSON
    const selectedIndex = selectedIndexOf(layer.id)[0]
    const selectedDraftIndex = editor?.selected?.layerId === layer.id ? selectedIndex : -1
    for (const { item, index, feature } of entry.items) {
      applyFeatureStyle(item, feature, layer.id, baseStyle, layer.opacity, index === selectedDraftIndex)
    }
    if (layer.visible) {
      if (!target.hasLayer(entry.shape)) entry.shape.addTo(target)
    } else if (target.hasLayer(entry.shape)) {
      target.removeLayer(entry.shape)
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
        reportTile({ id, status: 'reset' })
        map.removeLayer(tile)
        tiles.delete(id)
        urls.delete(id)
        boundsKeys.delete(id)
        map.getPane(paneNameOf(id))?.remove()
      }
    }
    for (const [id, entry] of shapes) {
      if (!alive.has(id)) {
        map.removeLayer(entry.shape)
        shapes.delete(id)
        map.getPane(paneNameOf(id))?.remove()
      }
    }
    snapDirty = true
    snapCache = null
  }

  /** 底图换张 = 把旧的几张瓦片撤掉、按新底图的顺序重挂（永远垫在最下面） */
  const syncBase = () => {
    if (!map) return
    const id = base?.id ?? ''
    if (baseRef.id === id) return
    reportTile({ id: BASE_TILE_ID, status: 'reset' })
    for (const tile of baseRef.tiles) map.removeLayer(tile)
    const baseTiles = (base?.layers ?? []).map((url) => {
      const tile = L.tileLayer(url, {
        subdomains: base?.subdomains ?? [],
        maxZoom: 19,
        maxNativeZoom: base?.maxNativeZoom ?? 18,
        attribution: base?.attribution ?? '',
      })
      bindTileHealth(tile, BASE_TILE_ID, () => url)
      return tile
    })
    for (const tile of baseTiles) tile.addTo(map)
    baseRef = { id, tiles: baseTiles }
  }

  /* ------------------------------------------------------------ 编辑覆盖层 */

  const ensureEditorGroups = () => {
    if (!map) return
    const draftPane = ensurePane('mgis-pane-editor', 640)
    const queryPane = ensurePane('mgis-pane-query', 645)
    const snapPane = ensurePane('mgis-pane-snap', 646)
    void draftPane; void queryPane; void snapPane
    if (!draftGroup) draftGroup = L.layerGroup().addTo(map)
    if (!sketchGroup) sketchGroup = L.layerGroup().addTo(map)
    if (!queryGroup) queryGroup = L.layerGroup().addTo(map)
  }

  const clearSnap = () => {
    if (snapLayer && map) map.removeLayer(snapLayer)
    snapLayer = null
  }

  const setSnapMarker = (ll: L.LatLng | null) => {
    if (!map) return
    if (!ll) {
      clearSnap()
      return
    }
    if (!snapLayer) {
      snapLayer = L.circleMarker(ll, {
        pane: 'mgis-pane-snap', radius: 6, color: HIGHLIGHT, weight: 2,
        fillColor: '#ffffff', fillOpacity: 0.9, interactive: false,
      }).addTo(map)
    } else {
      snapLayer.setLatLng(ll)
    }
  }

  /** 从当前可见矢量层 + 草稿收集捕捉候选（顶点与线段） */
  const collectSnapRaw = () => {
    const vertices: RawVertex[] = []
    const edges: RawEdge[] = []
    for (const layer of layers) {
      if (!layer.visible || layer.kind !== 'vector' || !layer.feature) continue
      const name = layer.sublayerName ? `${layer.service.name} · ${layer.sublayerName}` : layer.service.name
      for (const feature of layer.feature.features) {
        collectGeometry(feature.geometry, name, vertices, edges)
      }
    }
    if (editor?.draft) {
      for (const feature of editor.draft.features) {
        collectGeometry(feature.geometry, '绘图草稿', vertices, edges)
      }
    }
    rawVertices = vertices
    rawEdges = edges
    snapDirty = false
    snapCache = null
  }

  const ensureSnapCache = (): SnapCache => {
    if (!map) return { vertices: [], edges: [] }
    if (snapDirty) collectSnapRaw()
    if (snapCache) return snapCache
    const vertices = rawVertices.map((item) => ({
      ...item, point: map!.latLngToContainerPoint(item.latlng),
    }))
    const edges = rawEdges.map((item) => ({
      ...item,
      pa: map!.latLngToContainerPoint(item.a),
      pb: map!.latLngToContainerPoint(item.b),
    }))
    snapCache = { vertices, edges }
    return snapCache
  }

  const snapAt = (latlng: L.LatLng): { latlng: L.LatLng; label: string | null } => {
    if (!map || !editor?.snap) return { latlng, label: null }
    const cache = ensureSnapCache()
    if (cache.vertices.length === 0 && cache.edges.length === 0) return { latlng, label: null }
    const cursor = map.latLngToContainerPoint(latlng)
    let best = SNAP_PX
    let hit: { latlng: L.LatLng; label: string } | null = null
    for (const item of cache.vertices) {
      const distance = cursor.distanceTo(item.point)
      if (distance <= best) {
        best = distance
        hit = { latlng: item.latlng, label: `顶点 · ${item.label}` }
      }
    }
    if (!hit) {
      best = SNAP_PX
      for (const edge of cache.edges) {
        const px = edge.pb.x - edge.pa.x
        const py = edge.pb.y - edge.pa.y
        const length2 = px * px + py * py
        if (length2 < 0.01) continue
        const t = Math.max(0, Math.min(1, ((cursor.x - edge.pa.x) * px + (cursor.y - edge.pa.y) * py) / length2))
        const proj = L.point(edge.pa.x + px * t, edge.pa.y + py * t)
        const distance = cursor.distanceTo(proj)
        if (distance <= best) {
          best = distance
          hit = {
            latlng: map.containerPointToLatLng(proj),
            label: `边 · ${edge.label}`,
          }
        }
      }
    }
    return hit ?? { latlng, label: null }
  }

  const applyDraftFeatureStyle = (entry: ShapeItem, style: VectorStyle, selected: boolean) => {
    applyFeatureStyle(entry.item, entry.feature, DRAFT_LAYER_ID, style, 1, selected)
  }

  const syncDraft = () => {
    if (!map || !draftGroup) return
    const state = editor
    const draft = state?.draft
    const style = state?.draftStyle
    const selectedDraftId = state?.selected?.draftId ?? ''
    const key = draft && style
      ? JSON.stringify([draft.features.map((f) => [f.id, f.geometry]), style, selectedDraftId])
      : ''
    if (key === draftKey) return
    draftKey = key
    draftGroup.clearLayers()
    if (!draft || !style) return
    if (draft.features.length === 0) return
    const items: ShapeItem[] = []
    const geo = L.geoJSON(draft as unknown as GeoJSON.GeoJsonObject, {
      pane: 'mgis-pane-editor',
      style: (feature) => {
        const selected = String(feature?.id ?? '') === selectedDraftId
        const geomClass = geometryClassOf(feature?.geometry as GeoJsonGeometry | null)
        if (geomClass === 'polygon') {
          const p = style.polygon
          return {
            color: selected ? HIGHLIGHT : p.color,
            weight: selected ? p.width + 1.8 : p.width,
            opacity: p.opacity,
            fillColor: p.fill,
            fillOpacity: p.fillOpacity,
          }
        }
        const l = style.line
        return {
          color: selected ? HIGHLIGHT : l.color,
          weight: selected ? l.width + 1.6 : l.width,
          opacity: l.opacity,
          dashArray: DASH_ARRAY[l.dash],
        }
      },
      pointToLayer: (feature, latlng) => {
        const selected = String(feature.id ?? '') === selectedDraftId
        return pointToLayer(style, 1, 'mgis-pane-editor', selected)(feature, latlng)
      },
      onEachFeature: (feature, item) => {
        const typed = feature as unknown as GeoJsonFeature
        const draftId = String(feature.id ?? '')
        const props = (feature.properties ?? {}) as Record<string, unknown>
        item.bindTooltip(labelOf(props, draftId ? `草稿 ${draftId}` : '草稿要素'),
          { sticky: true, direction: 'top' })
        item.on('click', (event: L.LeafletMouseEvent) => {
          if (!editor || editor.tool !== 'select') return
          lastFeatureClick = performance.now()
          L.DomEvent.stopPropagation(event.originalEvent)
          editorCb?.onSelect({
            layerId: DRAFT_LAYER_ID,
            index: items.findIndex((entry) => entry.item === item),
            draftId,
            properties: props,
            geometry: typed.geometry as GeoJsonGeometry,
          })
        })
        items.push({ item, index: items.length, feature: typed })
      },
    })
    geo.addTo(draftGroup)
    for (const entry of items) {
      applyDraftFeatureStyle(entry, style, String(entry.feature.id ?? '') === selectedDraftId)
    }
  }

  const syncQueryOverlay = () => {
    if (!map || !queryGroup) return
    const point = editor?.queryPoint ?? null
    const rect = editor?.queryRect ?? null
    const highlight = editor?.highlight ?? null
    if (point === queryPointRef && rect === queryRectRef && highlight === queryHighlightRef) return
    queryPointRef = point
    queryRectRef = rect
    queryHighlightRef = highlight
    queryGroup.clearLayers()
    if (rect) {
      const [[south, west], [north, east]] = rect
      L.rectangle([[south, west], [north, east]], {
        pane: 'mgis-pane-query',
        color: '#2f6fed', weight: 1.8, dashArray: '7 5',
        fillColor: '#2f6fed', fillOpacity: 0.06, interactive: false,
      }).addTo(queryGroup)
    }
    if (point) {
      L.circleMarker(point, {
        pane: 'mgis-pane-query', radius: 5, color: HIGHLIGHT, weight: 2.2,
        fillColor: '#ffffff', fillOpacity: 0.95, interactive: false,
      }).addTo(queryGroup)
    }
    if (highlight && highlight.features.length > 0) {
      L.geoJSON(highlight as unknown as GeoJSON.GeoJsonObject, {
        pane: 'mgis-pane-query',
        interactive: false,
        style: () => ({
          color: HIGHLIGHT, weight: 2.4, dashArray: '5 4', opacity: 0.95,
          fillColor: HIGHLIGHT, fillOpacity: 0.14,
        }),
        pointToLayer: (_feature, latlng) => L.circleMarker(latlng, {
          pane: 'mgis-pane-query', radius: 5.5, color: HIGHLIGHT, weight: 2.2,
          fillColor: HIGHLIGHT, fillOpacity: 0.25, interactive: false,
        }),
      }).addTo(queryGroup)
    }
  }

  const sketchPolyline = (): L.Layer | null => {
    if (sketchPts.length === 0) return null
    const points = sketchCursor ? [...sketchPts, sketchCursor] : [...sketchPts]
    if (points.length < 2) return null
    if (editor?.tool === 'polygon') {
      return L.polygon(points, {
        pane: 'mgis-pane-editor', color: '#2f6fed', weight: 2, dashArray: '6 5',
        fillColor: '#2f6fed', fillOpacity: 0.12, interactive: false,
      })
    }
    return L.polyline(points, {
      pane: 'mgis-pane-editor', color: '#2f6fed', weight: 2, dashArray: '6 5',
      interactive: false,
    })
  }

  const redrawSketch = () => {
    if (!sketchGroup) return
    sketchGroup.clearLayers()
    if (!editor || (editor.tool !== 'line' && editor.tool !== 'polygon')) return
    const preview = sketchPolyline()
    if (preview) preview.addTo(sketchGroup)
    for (const pt of sketchPts) {
      L.circleMarker(pt, {
        pane: 'mgis-pane-editor', radius: 4, color: '#2f6fed', weight: 2,
        fillColor: '#ffffff', fillOpacity: 1, interactive: false,
      }).addTo(sketchGroup)
    }
  }

  const clearSketch = () => {
    sketchPts.length = 0
    sketchCursor = null
    sketchGroup?.clearLayers()
  }

  const cancelBox = () => {
    boxStart = null
    if (boxTemp) {
      boxTemp.remove()
      boxTemp = null
    }
  }

  const finishSketch = () => {
    if (!editor || !editorCb) return
    const tool = editor.tool
    if (tool !== 'line' && tool !== 'polygon') return
    const pts = sketchPts.slice()
    // 双击时第一下 click 已经压进最后一个点，第二下被 detail>1 挡掉；这里只做几何门槛检查
    if (tool === 'line') {
      if (pts.length < 2) return
      const coords = pts.map((pt) => [Number(pt.lng.toFixed(7)), Number(pt.lat.toFixed(7))])
      const geometry: GeoJsonGeometry = { type: 'LineString', coordinates: coords }
      clearSketch()
      clearSnap()
      editorCb.onDraw(geometry)
    } else {
      if (pts.length < 3) return
      const coords = pts.map((pt) => [Number(pt.lng.toFixed(7)), Number(pt.lat.toFixed(7))])
      coords.push([...coords[0]])
      const geometry: GeoJsonGeometry = { type: 'Polygon', coordinates: [coords] }
      clearSketch()
      clearSnap()
      editorCb.onDraw(geometry)
    }
  }

  const updateSnapUi = (snapped: { latlng: L.LatLng; label: string | null }) => {
    setSnapMarker(snapped.label ? snapped.latlng : null)
  }

  /* ------------------------------------------------------------ 地图事件 */

  const handleMouseMove = (event: L.LeafletMouseEvent) => {
    if (!editor) return
    const tool = editor.tool
    if (tool === 'line' || tool === 'polygon') {
      const snapped = snapAt(event.latlng)
      updateSnapUi(snapped)
      sketchCursor = snapped.latlng
      redrawSketch()
      return
    }
    if (tool === 'point') {
      const snapped = snapAt(event.latlng)
      updateSnapUi(snapped)
      return
    }
    if (tool === 'query-box' && boxStart && map) {
      const bounds = L.latLngBounds(boxStart, event.latlng)
      if (!boxTemp) {
        boxTemp = L.rectangle(bounds, {
          pane: 'mgis-pane-query', color: '#2f6fed', weight: 1.8, dashArray: '6 5',
          fillColor: '#2f6fed', fillOpacity: 0.08, interactive: false,
        }).addTo(map)
      } else {
        boxTemp.setBounds(bounds)
      }
      return
    }
    if (snapLayer) clearSnap()
  }

  const handleMapClick = (event: L.LeafletMouseEvent) => {
    if (!editor || !editorCb) return
    const tool = editor.tool
    const detail = (event.originalEvent as MouseEvent | undefined)?.detail ?? 1
    if (tool === 'select') {
      if (performance.now() - lastFeatureClick < 80) return
      editorCb.onSelect(null)
      return
    }
    if (tool === 'point') {
      if (detail > 1) return
      const snapped = snapAt(event.latlng)
      updateSnapUi(snapped)
      editorCb.onDraw({
        type: 'Point',
        coordinates: [Number(snapped.latlng.lng.toFixed(7)), Number(snapped.latlng.lat.toFixed(7))],
      })
      return
    }
    if (tool === 'line' || tool === 'polygon') {
      if (detail > 1) return
      const snapped = snapAt(event.latlng)
      updateSnapUi(snapped)
      const pt = snapped.latlng
      const last = sketchPts[sketchPts.length - 1]
      if (last && map) {
        const a = map.latLngToContainerPoint(last)
        const b = map.latLngToContainerPoint(pt)
        if (a.distanceTo(b) < 1.5) return
      }
      sketchPts.push(pt)
      sketchCursor = pt
      redrawSketch()
      return
    }
    if (tool === 'query-point') {
      clearSnap()
      editorCb.onQueryPoint([event.latlng.lat, event.latlng.lng])
    }
  }

  const handleDblClick = (event: L.LeafletMouseEvent) => {
    if (!editor) return
    if (editor.tool === 'line' || editor.tool === 'polygon') {
      event.originalEvent?.preventDefault?.()
      finishSketch()
    }
  }

  const handleMouseDown = (event: L.LeafletMouseEvent) => {
    if (!editor || editor.tool !== 'query-box') return
    if ((event.originalEvent?.button ?? 0) !== 0) return
    cancelBox()
    boxStart = event.latlng
    event.originalEvent?.preventDefault?.()
  }

  const handleMouseUp = (event: L.LeafletMouseEvent) => {
    if (!editor || editor.tool !== 'query-box' || !boxStart || !map) return
    const start = boxStart
    boxStart = null
    if (boxTemp) {
      boxTemp.remove()
      boxTemp = null
    }
    const a = map.latLngToContainerPoint(start)
    const b = map.latLngToContainerPoint(event.latlng)
    if (a.distanceTo(b) < 6) return
    const bounds = L.latLngBounds(start, event.latlng)
    const south = Math.min(bounds.getSouth(), bounds.getNorth())
    const north = Math.max(bounds.getSouth(), bounds.getNorth())
    const west = Math.min(bounds.getWest(), bounds.getEast())
    const east = Math.max(bounds.getWest(), bounds.getEast())
    editorCb?.onQueryBox([[south, west], [north, east]])
  }

  const handleKeyDown = (event: KeyboardEvent) => {
    if (!editor || isTypingTarget(event.target)) return
    const tool = editor.tool
    if (event.key === 'Escape') {
      if (sketchPts.length > 0 || boxStart) {
        event.preventDefault()
        clearSketch()
        cancelBox()
        clearSnap()
        return
      }
      if (tool !== 'pan') {
        event.preventDefault()
        editorCb?.onEscape()
      }
      return
    }
    if (event.key === 'Enter' && (tool === 'line' || tool === 'polygon') && sketchPts.length > 0) {
      event.preventDefault()
      finishSketch()
      return
    }
    if (event.key === 'Backspace' && (tool === 'line' || tool === 'polygon') && sketchPts.length > 0) {
      event.preventDefault()
      sketchPts.pop()
      sketchCursor = sketchPts[sketchPts.length - 1] ?? null
      redrawSketch()
    }
  }

  const invalidateSnap = () => {
    snapCache = null
    snapDirty = true
  }

  const applyToolMode = () => {
    if (!map) return
    const container = map.getContainer()
    const allTools: EditTool[] = ['pan', 'select', 'point', 'line', 'polygon', 'query-point', 'query-box']
    for (const tool of allTools) container.classList.remove(`mgis-tool-${tool}`)
    const tool: EditTool = editor?.tool ?? 'pan'
    container.classList.add(`mgis-tool-${tool}`)
    const isDrawing = tool === 'point' || tool === 'line' || tool === 'polygon'
    const disableDrag = tool === 'line' || tool === 'polygon' || tool === 'query-box'
    if (disableDrag) map.dragging.disable()
    else map.dragging.enable()
    if (tool === 'line' || tool === 'polygon') map.doubleClickZoom.disable()
    else map.doubleClickZoom.enable()
    if (!isDrawing && tool !== 'query-box') {
      clearSketch()
      cancelBox()
      clearSnap()
    }
  }

  const teardownEditor = () => {
    clearSketch()
    cancelBox()
    clearSnap()
    draftGroup?.clearLayers()
    sketchGroup?.clearLayers()
    queryGroup?.clearLayers()
    draftKey = ''
    queryPointRef = undefined
    queryRectRef = undefined
    queryHighlightRef = undefined
  }

  const applyEditorState = (state: EditorState | null, cb?: EditorCallbacks) => {
    if (!map) {
      editor = state
      if (cb) editorCb = cb
      return
    }
    const prevTool = editor?.tool
    const prevDraft = editor?.draft
    const prevStyle = editor?.draftStyle
    editor = state
    if (cb) editorCb = cb
    if (!state) {
      teardownEditor()
      applyToolMode()
      return
    }
    ensureEditorGroups()
    if (prevTool !== state.tool) {
      clearSketch()
      cancelBox()
      clearSnap()
    }
    if (prevDraft !== state.draft || prevStyle !== state.draftStyle) invalidateSnap()
    syncDraft()
    syncQueryOverlay()
    // 选择态变了：刷新现有矢量层与草稿高亮
    for (const [id, entry] of shapes) {
      const layer = layers.find((item) => item.id === id)
      if (!layer) continue
      const baseStyle = styleOfLayer(layer)
      const selected = editor?.selected?.layerId === id ? editor.selected.index : -1
      for (const { item, index, feature } of entry.items) {
        applyFeatureStyle(item, feature, id, baseStyle, layer.opacity, index === selected)
      }
    }
    applyToolMode()
  }

  return {
    mount(host, opts) {
      if (map) return
      const initial = opts?.view ?? viewport
      viewport = { center: [...initial.center], zoom: initial.zoom }
      const next = L.map(host, { zoomControl: false, attributionControl: true })
      next.attributionControl.setPrefix(false)
      next.setView(viewport.center, viewport.zoom)
      map = next
      next.on('moveend', emitView)
      next.on('moveend', invalidateSnap)
      next.on('zoomend', invalidateSnap)
      next.on('mousemove', handleMouseMove)
      next.on('click', handleMapClick)
      next.on('dblclick', handleDblClick)
      next.on('mousedown', handleMouseDown)
      next.on('mouseup', handleMouseUp)
      window.addEventListener('keydown', handleKeyDown)
      observer = new ResizeObserver(() => next.invalidateSize())
      observer.observe(host)
      syncBase()
      syncLayers()
      applyToolMode()
      if (editor) applyEditorState(editor, editorCb ?? undefined)
    },
    destroy() {
      observer?.disconnect()
      observer = null
      if (map) {
        map.off('moveend', emitView)
        map.off('moveend', invalidateSnap)
        map.off('zoomend', invalidateSnap)
        map.off('mousemove', handleMouseMove)
        map.off('click', handleMapClick)
        map.off('dblclick', handleDblClick)
        map.off('mousedown', handleMouseDown)
        map.off('mouseup', handleMouseUp)
        map.remove()
      }
      window.removeEventListener('keydown', handleKeyDown)
      map = null
      tiles.clear()
      urls.clear()
      boundsKeys.clear()
      shapes.clear()
      baseRef = { id: '', tiles: [] }
      draftGroup = null
      sketchGroup = null
      queryGroup = null
      snapLayer = null
      editor = null
      editorCb = null
      tileCb = null
      draftKey = ''
      queryPointRef = undefined
      queryRectRef = undefined
      queryHighlightRef = undefined
      sketchPts.length = 0
      sketchCursor = null
      boxStart = null
      boxTemp = null
      rawVertices = []
      rawEdges = []
      snapCache = null
      snapDirty = true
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
    getBounds() {
      if (!map) return null
      const bounds = map.getBounds()
      return [
        [bounds.getSouth(), bounds.getWest()],
        [bounds.getNorth(), bounds.getEast()],
      ]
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
    onTileEvent(cb) {
      tileCb = cb
      return () => { if (tileCb === cb) tileCb = null }
    },
    retryTiles(id) {
      const retryOne = (tile: L.TileLayer | undefined) => {
        if (!tile || !map?.hasLayer(tile)) return
        tile.redraw()
      }
      if (!id || id === BASE_TILE_ID) for (const tile of baseRef.tiles) retryOne(tile)
      if (id) retryOne(tiles.get(id))
      else for (const tile of tiles.values()) retryOne(tile)
    },
    setEditor(state, cb) {
      applyEditorState(state, cb)
    },
  }
}