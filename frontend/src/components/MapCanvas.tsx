/** 地图画布：只有一个命令式 Leaflet 实例，React 只负责"同步图层列表"。
 *
 * 契约：图层 = (path, spec)。瓦片 URL 由 MapClient 生成，画布不认识服务地址。
 */
import { useEffect, useRef } from 'react'
import L from 'leaflet'
import { api } from '../api'
import type { Layer } from '../types'

interface Props {
  layers: Layer[]
  fit?: { path: string; key: number } | null
}

export function MapCanvas({ layers, fit }: Props) {
  const hostRef = useRef<HTMLDivElement>(null)
  const mapRef = useRef<L.Map | null>(null)
  const tilesRef = useRef<Map<string, L.TileLayer>>(new Map())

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
    }
  }, [])

  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    const alive = new Set(layers.map((layer) => layer.id))

    for (const layer of layers) {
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

    for (const [id, tile] of tilesRef.current) {
      if (!alive.has(id)) {
        map.removeLayer(tile)
        tilesRef.current.delete(id)
      }
    }
  }, [layers])

  useEffect(() => {
    const map = mapRef.current
    if (!map || !fit) return
    api.bounds(fit.path)
      .then(({ bounds }) => map.fitBounds(bounds, { padding: [24, 24] }))
      .catch(() => { /* 同上 */ })
  }, [fit])

  return <div className="mgis-map" ref={hostRef} />
}
