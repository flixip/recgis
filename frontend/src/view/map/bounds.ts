/** GeoJSON 范围的纯计算：两个引擎的 fitBounds 共用，不再向 Leaflet 要素伸手要 bounds。 */
import type { FeatureCollection } from '../../contract/types'
import type { MapBounds } from './types'

interface Box {
  south: number
  west: number
  north: number
  east: number
}

function visitCoordinates(value: unknown, box: Box): void {
  if (!Array.isArray(value) || value.length === 0) return
  if (typeof value[0] === 'number' && typeof value[1] === 'number') {
    const [lng, lat] = value as [number, number]
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) return
    box.west = Math.min(box.west, lng)
    box.east = Math.max(box.east, lng)
    box.south = Math.min(box.south, lat)
    box.north = Math.max(box.north, lat)
    return
  }
  for (const item of value) visitCoordinates(item, box)
}

function visitGeometry(geometry: unknown, box: Box): void {
  if (!geometry || typeof geometry !== 'object') return
  const node = geometry as { coordinates?: unknown; geometries?: unknown[] }
  if (node.coordinates !== undefined) visitCoordinates(node.coordinates, box)
  if (Array.isArray(node.geometries)) {
    for (const child of node.geometries) visitGeometry(child, box)
  }
}

/** FeatureCollection → WGS84 包围盒；没有可用坐标时返回 null。 */
export function boundsOfFeatureCollection(feature: FeatureCollection | null): MapBounds | null {
  if (!feature || !Array.isArray(feature.features) || feature.features.length === 0) return null
  const box: Box = { south: Infinity, west: Infinity, north: -Infinity, east: -Infinity }
  for (const item of feature.features) visitGeometry(item.geometry, box)
  if (![box.south, box.west, box.north, box.east].every(Number.isFinite)) return null
  return [[box.south, box.west], [box.north, box.east]]
}

/** `[[south, west], [north, east]]` → 归一化后的四至（给 Cesium 的 Rectangle）。 */
export function normalizeBounds(bounds: MapBounds): { west: number; south: number; east: number; north: number } {
  const [[aSouth, aWest], [bNorth, bEast]] = bounds
  return {
    west: Math.min(aWest, bEast),
    east: Math.max(aWest, bEast),
    south: Math.min(aSouth, bNorth),
    north: Math.max(aSouth, bNorth),
  }
}