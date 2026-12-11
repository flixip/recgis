/** 地图画布：只有一个命令式 Leaflet 实例，React 只负责"同步图层列表"。
 *
 * 契约：图层 = (path, kind, spec | feature)。瓦片 URL 由 api 生成、要素由服务端
 * 转好 WGS84——画布不认识服务地址，也不转坐标系。
 *
 * 栅格和矢量在 Leaflet 里是两种对象，但对外是同一份 layers：画布内部按 kind
 * 分桶，谁进来谁出去都用 id 认，不靠顺序。
 */
import { useEffect, useRef } from 'react'
import L from 'leaflet'
import { api } from '../api'
import type { Layer } from '../types'

interface Props {
  layers: Layer[]
  fit?: { path: string; key: number } | null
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

export function MapCanvas({ layers, fit }: Props) {
  const hostRef = useRef<HTMLDivElement>(null)
  const mapRef = useRef<L.Map | null>(null)
  const tilesRef = useRef<Map<string, L.TileLayer>>(new Map())
  const shapesRef = useRef<Map<string, L.GeoJSON>>(new Map())

  useEffect(() => {
    if (!hostRef.current || mapRef.current) return
    const map = L.map(hostRef.current, { zoomControl: true, attributionControl: true })
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; OpenStreetMap',
      opacity: 0.45,
    }).addTo(map)
    map.setView([34.8, 113.9], 6)
    mapRef.current = map
    return () => {
      map.remove()
      mapRef.current = null
      tilesRef.current.clear()
      shapesRef.current.clear()
    }
  }, [])

  /** 栅格：一层瓦片 */
  const syncTile = (map: L.Map, layer: Layer) => {
    let tile = tilesRef.current.get(layer.id)
    if (!tile) {
      tile = L.tileLayer(api.tileUrl(layer.path), {
        maxZoom: 22,
        maxNativeZoom: 22,
        opacity: 1,
        attribution: 'minigis · titiler',
      })
      tile.addTo(map)
      tilesRef.current.set(layer.id, tile)
      // 第一层进来时把视野落上去，否则用户看不到东西
      api.bounds(layer.path).then(({ bounds }) => {
        if (tilesRef.current.has(layer.id)) map.fitBounds(bounds, { padding: [24, 24] })
      }).catch(() => { /* 视野失败不该拦住出图 */ })
    }
    if (layer.visible) {
      if (!map.hasLayer(tile)) tile.addTo(map)
      tile.setOpacity(1)
    } else if (map.hasLayer(tile)) {
      map.removeLayer(tile)
    }
  }

  /** 矢量：一层 GeoJSON，颜色按图层定，点到要素弹名字 */
  const syncShape = (map: L.Map, layer: Layer) => {
    let shape = shapesRef.current.get(layer.id)
    if (!shape && layer.feature) {
      shape = L.geoJSON(layer.feature as unknown as GeoJSON.GeoJsonObject, {
        style: () => ({ color: layer.color, weight: 1.6, fillOpacity: 0.22 }),
        pointToLayer: (_feature, latlng) =>
          L.circleMarker(latlng, { radius: 4, color: layer.color, fillOpacity: 0.7 }),
        onEachFeature: (feature, target) => {
          const props = (feature.properties ?? null) as Record<string, unknown> | null
          target.bindTooltip(labelOf(props, String(feature.id ?? layer.name)),
            { sticky: true, direction: 'top' })
        },
      })
      shape.addTo(map)
      shapesRef.current.set(layer.id, shape)
      const bounds = shape.getBounds()
      if (bounds.isValid()) map.fitBounds(bounds, { padding: [24, 24] })
    }
    if (!shape) return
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

    for (const layer of layers) {
      if (layer.kind === 'vector') syncShape(map, layer)
      else syncTile(map, layer)
    }

    for (const [id, tile] of tilesRef.current) {
      if (!alive.has(id)) {
        map.removeLayer(tile)
        tilesRef.current.delete(id)
      }
    }
    for (const [id, shape] of shapesRef.current) {
      if (!alive.has(id)) {
        map.removeLayer(shape)
        shapesRef.current.delete(id)
      }
    }
  }, [layers])

  useEffect(() => {
    const map = mapRef.current
    if (!map || !fit) return
    const layer = layers.find((item) => item.path === fit.path)
    if (layer?.kind === 'vector') {
      const shape = shapesRef.current.get(layer.id)
      const bounds = shape?.getBounds()
      if (bounds?.isValid()) map.fitBounds(bounds, { padding: [24, 24] })
      return
    }
    api.bounds(fit.path)
      .then(({ bounds }) => map.fitBounds(bounds as L.LatLngBoundsExpression, { padding: [24, 24] }))
      .catch(() => { /* 同上 */ })
  }, [fit, layers])

  return <div className="mgis-map" ref={hostRef} />
}
