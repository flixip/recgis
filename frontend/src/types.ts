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
  spec: SpecDto
  visible: boolean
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
