/** 这些类型是 gisserver 的 DTO 形状（见 minigis/catalog/model.py 的 to_dict）。
 *  字段名就是契约：改这里必须同时改 Python 侧和测试。 */

export type ResourceKind = 'raster' | 'vector'

export interface SidecarDto {
  path: string
  name: string
  role: 'aux' | 'overview' | 'world' | 'projection' | 'style' | 'metadata' | 'part'
}

export interface ResourceDto {
  path: string
  name: string
  kind: ResourceKind
  folder: string
  size: number
  mtime: number
  sidecars: SidecarDto[]
  has_external_overview: boolean
}

export interface SkippedDto {
  path: string
  name: string
  reason: 'hidden' | 'junk' | 'sidecar' | 'unrecognized' | 'directory'
}

export interface Counts {
  raster: number
  vector: number
  resources: number
  skipped: number
}

export interface ViewDto {
  roots: string[]
  resources: ResourceDto[]
  skipped: SkippedDto[]
  counts: Counts
}

export interface CogStateDto {
  path: string
  ready: boolean
  is_cog: boolean
  source: 'internal' | 'external' | 'none'
  overviews: number[]
  shape: [number, number]
  bands: number
  driver: string | null
  needs_overviews: boolean
  advice: string | null
}

export interface ConversionDto {
  source: string
  target: string
  mode: 'auto' | 'external' | 'internal' | 'cog'
  factors: number[]
  resampling: string
  created: boolean
  side_by_side: boolean
}

export interface DeletionDto {
  path: string
  removed: string[]
  sidecars: string[]
  freed_bytes: number
}

/** 服务端 /api/spec 的图例载荷：图例形态由渲染形态唯一决定。 */
export interface LegendDto {
  kind: 'ramp' | 'blocks' | 'entries' | 'none'
  colors?: string[]
  colormap?: string
  labels?: (string | number)[]
  breaks?: number[]
  palette?: string
  rescale?: string
  entries?: { value: number; color: string }[]
}

export interface SpecDto {
  path: string
  render_helper: 'recommend' | 'none'
  config: Record<string, unknown>
  query: Record<string, string>
  legend: LegendDto
  meta: {
    bands: number
    dtype: string
    shape: [number, number]
    epsg: number | null
    nodata: number | null
    palette: boolean
    ovrs: number[]
    is_cog: boolean
  }
}

export interface Layer {
  id: string
  path: string
  name: string
  kind: ResourceKind
  visible: boolean
  color: string
  spec: SpecDto | null          // 栅格：渲染三元组
  feature: FeatureCollection | null  // 矢量：WGS84 GeoJSON
}

/** GeoJSON 的最小形状：前端只用 Leaflet 关心的那点结构。 */
export interface FeatureCollection {
  type: 'FeatureCollection'
  features: {
    type: 'Feature'
    id?: string | number
    geometry: { type: string; coordinates: unknown } | null
    properties: Record<string, unknown> | null
  }[]
}

export interface VectorLayerDto {
  name: string
  geometry: string | null
}

/** GET /api/vector/state：入图前的矢量详情（不读几何） */
export interface VectorStateDto {
  path: string
  name: string
  driver: string | null
  crs: string | null
  fields: string[]
  layers: VectorLayerDto[]
  layer: string | null
  features: number
  geometry: string | null
  multi_layer: boolean
}

/** GET /api/vector：状态 + 要素页（要素已转 WGS84） */
export interface VectorDto {
  path: string
  state: VectorStateDto
  features: {
    layer: string | null
    returned: number
    truncated: boolean
    geojson: FeatureCollection
  }
}

/** GET /api/catalog/browse 的返回：选文件夹用的目录树 */
export interface BrowseEntry {
  name: string
  path: string
  type: 'dir'
  mounted: boolean
}

export interface BrowseDto {
  path: string | null
  parent: string | null
  entries: BrowseEntry[]
  roots: string[]
  files: number
  truncated: boolean
}
