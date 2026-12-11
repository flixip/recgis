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

/** 地图上的一层。数组顺序 = 叠放顺序（0 在最下），与 dsh-vrms 的 MapState 同口径。
 *
 * 归一化口径：不管从目录来的还是手填的，一层就是"一张瓦片模板（或一份要素）
 * + 一组显示参数"，这样图层管理器才只需管同一件事。
 */
export interface Layer {
  id: string
  path: string | null           // 目录图层：服务端路径；URL 图层为 null
  name: string
  kind: ResourceKind            // URL 图层是栅格（瓦片）
  source: 'catalog' | 'url'
  visible: boolean
  opacity: number               // 0–1
  color: string                 // 列表小方块 / 矢量描边色
  spec: SpecDto | null          // 栅格：渲染三元组
  feature: FeatureCollection | null  // 矢量：WGS84 GeoJSON
  url: string | null            // 外部 XYZ 模板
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

/* ---------------------------------------------------------------- 属性面板 */
/* 形状与 minigis/catalog/model.py 的 RasterInfo / VectorInfo / AttributePage 对位。
   统计一律是**抽样**：sample_factor / sample_pixels 必须如实展示给用户。 */

export interface BandStatDto {
  band: number
  min: number | null
  max: number | null
  mean: number | null
  std: number | null
  p2: number | null
  p50: number | null
  p98: number | null
  unique: number | null
  valid: number
  total: number
  valid_percent: number | null
}

export interface ClassBucketDto {
  value: number
  count: number
  percent: number
  color: string | null
}

export interface RasterInfoDto {
  path: string
  name: string
  size: number
  mtime: number
  shape: [number, number]
  bands: number
  dtypes: string[]
  crs: string | null
  nodata: number | null
  res: [number, number]
  res_unit: 'metre' | 'degree'
  driver: string | null
  compression: string | null
  block_size: [number, number] | null
  tiled: boolean
  layout: string | null
  interleave: string | null
  palette: boolean
  ovrs: number[]
  is_cog: boolean
  band_names: (string | null)[]
  bounds: [number, number, number, number] | null
  bounds_wgs84: [number, number, number, number] | null
  sample_factor: number
  sample_pixels: number
  stats: BandStatDto[]
  classes: ClassBucketDto[]
}

export interface FieldSpecDto {
  name: string
  dtype: string
  kind: 'number' | 'text' | 'time' | 'bool'
}

export interface GeometryCountDto {
  point: number
  line: number
  polygon: number
  other: number
  scanned: number
  truncated: boolean
}

export interface VectorInfoDto {
  path: string
  name: string
  size: number
  mtime: number
  driver: string | null
  layer: string | null
  layers: VectorLayerDto[]
  geometry: string | null
  crs: string | null
  features: number
  fields: FieldSpecDto[]
  counts: GeometryCountDto
  bounds: [number, number, number, number] | null
  bounds_wgs84: [number, number, number, number] | null
  multi_layer: boolean
}

/** GET /api/vector/table 的一页：rows 里不含几何，值已按列序摊平 */
export interface TableDto {
  layer: string | null
  columns: FieldSpecDto[]
  rows: (string | number | boolean | null)[][]
  offset: number
  limit: number
  total: number
  truncated: boolean
}
