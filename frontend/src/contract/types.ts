/** 这些类型是 gisserver 的 DTO 形状（见 minigis/catalog/model.py 的 to_dict）。
 *  字段名就是契约：改这里必须同时改 Python 侧和测试。
 *  `scripts/check_contract.py`（pytest 的 test_wire_contract.py 也会跑）会对照
 *  后端 to_dict 的字面量键与这里的接口字段，字段名漂移会直接报错。 */

/** 五种资源：table 不是地理数据——没有范围、不进地图，只当属性表与图表的源；
 *  map 是工程文件（`*.mapjson`）——它是"一张图"的落盘形态，不是一个数据集，
 *  能打开、不能发布。 */
export type ResourceKind = 'raster' | 'vector' | 'mosaic' | 'table' | 'map' | 'terrain'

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
  mosaic: number
  table: number
  map: number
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
  /** 级联删掉的服务 id（真源没了，服务也就没了） */
  services_removed?: string[]
}

/** 一份 .mosjson：不是像素，是"哪个瓦片找哪几个文件"的索引。
 *  tiles 是索引键的个数（有文件的 quadkey），不是瓦片总数。 */
export interface MosaicDto {
  path: string
  name: string
  sources: string[]
  count: number
  minzoom: number
  maxzoom: number
  bounds: [number, number, number, number] | null
  tiles: number
  created: boolean
}

/** 波段表达式算出来的"渲染参数"：公式的 p2/p98 已经写进 config 的 rescale，
 *  preview 是一张现成的整幅预览图（服务端用同一份 config 出的，不是前端再猜一遍）。 */
export interface ExpressionDto {
  path: string
  formula: string
  bands: number
  span: ([number, number] | null)[]
  render_helper: 'recommend' | 'none'
  config: Record<string, unknown>
  query: Record<string, string>
  legend: LegendDto
  preview: string
}

/** 服务端 /api/spec 的图例载荷：图例形态由渲染形态唯一决定。 */
export interface LegendDto {
  kind: 'ramp' | 'blocks' | 'entries' | 'none'
  colors?: string[]
  colormap?: string
  /** 分级：与 breaks 平行的段名；唯一值：{值: 别名}（别名也可以挂在 entries[].label 上） */
  labels?: (string | number)[] | Record<string, string>
  breaks?: number[]
  palette?: string
  rescale?: string
  entries?: { value: number; color: string; label?: string }[]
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

/** 渲染形态：与 minigis/core/render.py 的 MODES 一一对应，改一处必须改另一处。 */
export type RenderMode = 'rgb' | 'continuous' | 'unique' | 'classes'

/** 色带清单里的一项：名字 + 几个色标（服务端从 rio-tiler 表里解析）。 */
export interface RampDto {
  name: string
  colors: string[]
}

/** 分级断点：服务端从抽样像元算出来的，k+1 个严格递增的值。 */
export interface ClassifyDto {
  path: string
  band: number
  method: 'jenks' | 'equal' | 'quantile'
  classes: number
  breaks: number[]
  sampled: number
}

/** 图例配置：服务自己的展示参数，和渲染参数分家（改它不升 rev、不重画瓦片）。
 *
 * 字段照 VRMS 的白名单：title/direction/columns/numbers 是图例长什么样；
 * visible 只剩"默认值"含义——图上的层没单独设 legendVisible 时才继承它，
 * 每张图上哪层出图例归图层引用（MapLayerDto.legend_visible）。
 */
export interface LegendConfigDto {
  visible: boolean
  title: string                       // 空 = 用服务名
  position: 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right'
  direction: 'horizontal' | 'vertical'  // 色带朝向 / 条目排布方向
  columns: number                     // 1–3：条目网格列数
  numbers: boolean                    // 是否把数值写出来
}

/** GEE 图层范围的来源：现有图层范围 / 输出影像 footprint / AOI 兜底 / 无 */
export type GeeBoundsSource = 'layer' | 'image' | 'aoi' | 'none'

/** 服务来源：local = 目录真源发布出来的；external = 粘进来的 XYZ 模板（只读）；
 *  gee = GEE 数据集 ID + 算子链的只读影像服务（配置在 `gee` 字段）。
 * 服务是入图的唯一入口——图层不持有文件路径，只持有 serviceId。
 * rev 只随渲染变（改名不动），瓦片 URL 带 rev 只为破浏览器缓存。
 */
export interface GeeServiceLayerDto {
  id: string
  name: string
  kind: 'visualize' | 'autovisualize' | 'vector'
  /** 归一化后的波段 / 调色板（只给面板展示，真正参数在算子链里） */
  bands?: string[]
  palette?: string[]
  /** visualize 的显式可视化参数；autovisualize 没有，运行时采样计算 */
  vis_params?: Record<string, unknown>
  /** 该输出影像自身的 WGS84 四至；老服务没有时退回 config.bounds */
  bounds?: [[number, number], [number, number]] | null
  /** bounds 的来源；发布前补算成功时会写回 image */
  bounds_source?: GeeBoundsSource
}

export interface GeeServiceConfigDto {
  dataset_id: string
  /** table 仅用于项目矢量资产发布出来的本地快照服务 */
  dataset_type: 'image_collection' | 'image' | 'table'
  operators: Array<{ name: string; params: Record<string, unknown> }>
  layers: GeeServiceLayerDto[]
  /** filterBounds / clip 几何快照的 AOI 四至；出图层自身范围缺失时的兜底 */
  bounds: [[number, number], [number, number]] | null
  /** 从项目资产直接发布时，记录资产 ID 与类型 */
  asset?: {
    id: string
    type: string
    update_time?: string | null
    size_bytes?: number | null
  }
}

/** 发布时冻结的运行记录摘要（完整 getInfo / 波段记录存在服务端，经 info 与 bands 接口取用） */
export interface GeeRunSummaryDto {
  frozen_at: number
  result_type: 'Image' | 'ImageCollection' | 'FeatureCollection'
  layer_count: number
  /** 各出图层的范围来源；老冻结记录没有标记时为 unknown */
  bounds_sources: Record<string, GeeBoundsSource | 'unknown'>
}

export interface ServiceDto {
  id: string
  name: string
  source: 'local' | 'external' | 'gee'
  kind: ResourceKind | 'mosaic' | 'terrain'   // raster = 瓦片服务；vector = 要素服务；mosaic = 虚拟栅格；terrain = DEM 转地形生成的独立地形服务（只作三维地形，不进图层）
  path: string | null
  url: string | null
  render: Record<string, unknown> | null
  /** 只有 source === 'gee' 才有 */
  gee: GeeServiceConfigDto | null
  /** GEE 发布时冻结的运行记录摘要；后续查看 getInfo、下载选波段/范围复用 */
  gee_run: GeeRunSummaryDto | null
  legend: LegendConfigDto
  /** 矢量服务保存过的点/线/面符号化；缺省/老服务为 null，按图层默认样式画 */
  vector_style?: VectorStyleDto | null
  mode: RenderMode | null
  rev: number
  created_at: number
  updated_at: number
  stale: boolean
}

export interface GeeServiceInfoDto {
  service: ServiceDto
  dataset_id: string
  result_type: 'Image' | 'ImageCollection' | 'FeatureCollection'
  /** 最终 ee 对象的 getInfo() JSON，前端按 eerepr 对象树契约渲染 */
  info: unknown
}

/** GEE 项目资产列表项（kind 是推导出来的：folder / table / image / image_collection / other） */
export interface GeeAssetDto {
  id: string
  name: string
  type: string
  kind: 'folder' | 'table' | 'image' | 'image_collection' | 'other'
  is_folder: boolean
  update_time: string | null
  size_bytes: number | null
}

export interface GeeAssetsDto {
  project: string
  root: string
  parent: string
  assets: GeeAssetDto[]
  truncated: boolean
}

export interface GeeRunLayerDto {
  id: string
  name: string
  kind: 'visualize' | 'autovisualize'
  bands: string[]
  palette: string[]
  /** GEE 缩略图转成的 data URL，发布前运行直接预览 */
  preview: string
  /** 预览取景范围来源；aoi 表示影像自身范围取不到，退回 AOI 兜底 */
  bounds_source: GeeBoundsSource
  /** 取不到影像自身范围时的原因（成功时为 null） */
  bounds_error: string | null
}

export interface GeeRunResultDto {
  dataset_id: string
  result_type: 'Image' | 'ImageCollection'
  /** 出图层预览；没有出图层时为空数组，改看 info */
  layers: GeeRunLayerDto[]
  /** 没有出图层时的最终对象 getInfo() JSON；有出图层时为 null */
  info: unknown
}

/** GEE 出图层对应多波段源影像的波段清单 + 地图当前显示波段 */
export interface GeeLayerBandsDto {
  layer_id: string
  /** 源影像的全部波段名（下载弹窗默认全选） */
  bands: string[]
  /** 地图可视化实际使用的波段（只影响显示，不影响下载） */
  display_bands: string[]
}

export type GeeDownloadStatus =
  | 'queued'
  | 'preparing'
  | 'downloading'
  | 'finalizing'
  | 'done'
  | 'error'

/** GEE 影像下载作业：后端单活动作业，前端靠轮询 GET /api/gee/downloads/current 拿进度 */
export interface GeeDownloadJobDto {
  id: string
  service_id: string
  service_name: string
  layer_id: string
  layer_name: string
  filename: string
  path: string
  scale: number
  crs: string
  /** 下载的波段；空数组 = 源影像全部波段 */
  bands: string[]
  status: GeeDownloadStatus
  /** 0–100 整数；准备 / 瓦片 / 收尾分阶段推进 */
  progress: number
  tiles_done: number
  tiles_total: number
  bytes: number
  error: string | null
  created_at: number
  updated_at: number
  finished_at: number | null
}

/** 矢量符号化：点/线/面各自一套样式；保存在服务上，入图、分享与详情弹窗共用。 */
export interface VectorStyleDto {
  point: {
    shape: 'circle' | 'square' | 'triangle' | 'diamond'
    size: number
    color: string
    fill: string
    opacity: number
  }
  line: {
    color: string
    width: number
    dash: 'solid' | 'dashed' | 'dotted'
    opacity: number
    /** 三维地图里把线拱起成离开球面的立体曲线；二维地图始终忽略 */
    raised3d: boolean
  }
  polygon: {
    color: string
    fill: string
    width: number
    opacity: number
    fillOpacity: number
  }
}

export type VectorStyle = VectorStyleDto

/** 地图上的一层：一个服务 = 一层（显示参数在这里，不在服务里）。
 *
 * 数组顺序 = 叠放顺序（0 在最下）。tiles 是"服务 + rev"派生出来的快照，
 * 服务改了渲染就重新生成；不要手改它，那是两套真值的开端。
 */
export interface Layer {
  /** 本地/外部/矢量 = service.id；GEE 多图层服务 = `${service.id}:${sublayer}` */
  id: string
  service: ServiceDto
  /** GEE 服务输出图层 id（gee.layers[].id）；其它服务没有 */
  sublayer?: string
  /** GEE 输出图层名（列表里显示成「服务名 · 图层名」） */
  sublayerName?: string
  kind: ResourceKind           // 外部服务一律 raster（瓦片）
  visible: boolean
  opacity: number              // 0–1
  /** 这一层的图例在这张图上出不出。缺省 = 继承服务默认（service.legend.visible）；
   *  true/false = 在这张图上单独开/关过，只归这张图，不动服务配置 */
  legendVisible?: boolean
  color: string                // 列表小方块 / 矢量描边色
  /** 矢量符号化覆盖：没有就用默认按 color 生成的一套 */
  vectorStyle?: VectorStyle
  spec: SpecDto | null         // 栅格：渲染三元组
  feature: FeatureCollection | null  // 矢量：WGS84 GeoJSON
  tiles: string                // Leaflet 用的瓦片模板（含 {z}/{x}/{y}）
  /** 数据自己的经纬度范围：交给 tileLayer 的 bounds，视野外那几格不发请求
      （一屏 40 格里常常只有 9 格有数据，剩下的 404 也是要往返一次的） */
  bounds?: [[number, number], [number, number]] | null
}

/** 地图（视图）：把"会话里的一张图"变成可保存、可分享的引用。
 *
 * 只存服务 id，不复制 render——服务是唯一真相，地图是"看哪些服务、怎么看"。
 * layers 顺序 = 叠放顺序（0 在最下），与服务/图层两处口径一致。
 */
export interface MapLayerDto {
  service: string
  /** GEE 服务输出图层 id；老/普通层不写 */
  sublayer?: string
  visible: boolean
  opacity: number
  /** 图例显隐（按层）：缺省 = 继承服务 legend.visible，老文档没有这个字段就是这个意思 */
  legend_visible?: boolean
}

export interface MapViewDto {
  center: [number, number]      // [纬度, 经度]，与 Leaflet 同序
  zoom: number
}

/** "这张图长什么样"：图层管理器浮着还是排进右列、目录控件摆成哪种形态。
 *  和 prefs 同一套枚举——prefs 记"这一屏我怎么用"，这里记"这张图发布出去长什么样"。 */
export interface MapLayoutDto {
  layers: 'float' | 'showcase'
  catalog: 'sidebar' | 'dock' | 'showcase'
  /** 分享页（观众那一屏）上摆哪些控件、贴哪个角。缺省 = 缩放左上、图例左下，都开着。
   *  键是控件名，值是开关与角位；后端只做白名单，不解释含义 */
  share?: ShareLayoutDto
}

/** 分享页的摆法：分享页上的一切都是控件，贴角的带 corner（两字母 tl/tr/bl/br），
 *  两条展示区是列，只有开关（左区贴左、右区贴右）。缺项按默认补；
 *  老文档里 layers/catalog 的 side（left/right）在后端归一成 corner 再送过来 */
export interface ShareLayoutDto {
  zoom?: { on?: boolean; corner?: string }
  layers?: { on?: boolean; corner?: string }
  catalog?: { on?: boolean; corner?: string }
  legend?: { on?: boolean; corner?: string }
  chart?: { on?: boolean; corner?: string }
  attributor?: { on?: boolean; corner?: string }
  boardLeft?: { on?: boolean }
  boardRight?: { on?: boolean }
}

/** 地图维度：创建时选定，跟着工程文件走，不在项目内切换 */
export type MapDimension = '2d' | '3d'

export interface MapDto {
  id: string
  name: string
  layers: MapLayerDto[]
  /** 挂在图上的表（表服务 id）：不进图层，只作"图上数据"的一部分——看属性、给图表出数。
   *  老文档没有这一段，缺省 = 空数组 */
  tables?: string[]
  /** 图不是图层，但跟着文档走：摆在大屏四角的图表面板 */
  charts: ChartDto[]
  view: MapViewDto
  basemap: string | null
  /** 创建时选定的地图维度（老文档缺省按 2d） */
  dimension: MapDimension
  /** 三维地图绑定的地形服务 id（由「DEM 转地形」发布）；null/缺省 = 不启用地形 */
  terrain?: string | null
  /** 挂在这张图上的底图（0..8 张）。底图也是一份只读服务，所以它是一组引用，
   *  `basemap` 只是其中"正在显示的那一张"。null/缺省 = 老文档没记过，按默认两张开局 */
  basemaps?: string[] | null
  /** 布局偏好（老文档没有这一段，缺省等于 float / sidebar） */
  layout?: MapLayoutDto
  created_at: number
  updated_at: number
  /** 工程文件落在哪儿（`*.mapjson` 的绝对路径）——文件才是真源 */
  path?: string
  /** GET /api/maps 补上的：这张图当前的分享 token（没有就是空数组） */
  shares?: string[]
}

/** GET /api/maps：`space` 是默认空间（没连文件夹时东西放这儿），也是它的存档目录 */
export interface MapsDto {
  maps: MapDto[]
  home: string
  space: string
}

/** GET /api/space */
export interface SpaceDto {
  path: string
  /** 默认空间此刻是不是一个 catalog 根（服务端启动时挂最前） */
  mounted: boolean
}

/** GET /api/share/{token}：一份**快照**（挂出去那一刻拍的），不是活引用。
 *  层已按快照过滤；之后工作区怎么改、服务怎么删，这一份都不动。 */
export interface ShareLayerDto {
  service: string
  /** GEE 输出图层 id；普通层为 null */
  sublayer: string | null
  name: string
  kind: ResourceKind | 'mosaic'
  source: 'local' | 'external' | 'gee'
  mode: RenderMode | null
  rev: number
  visible: boolean
  opacity: number
  /** 已拼好 token 的瓦片模板，前端直接喂 Leaflet——观看者拿不到别的服务 */
  tiles: string | null
  /** 矢量层：要素地址（同一命名空间，已按 token 作用域） */
  features: string | null
  legend: LegendConfigDto
  /** 色标本身（连续/分级/逐值）：与工作台同一份，前端不自己按 colormap 猜 */
  legend_spec: LegendDto | null
  /** 矢量服务保存过的点/线/面符号化；老快照没有就按默认样式画 */
  vector_style?: VectorStyleDto | null
  bounds: [[number, number], [number, number]] | null
}

export interface ShareViewDto {
  /** 只有分享投影才有 token；实时投影（`/api/maps/{id}/view`）没有这条 */
  token?: string
  /** 实时投影的标志：看的是工作区此刻这一版，不是某一份快照 */
  live?: boolean
  /** 单服务预览（`/api/services/{id}/preview`）：现攒的一份投影，不落盘 */
  preview?: boolean
  map: { id: string; name: string; view: MapViewDto; basemap: string | null
         /** 地图维度：决定只读页用 2D 还是 3D 画布；老快照缺省按 2d */
         dimension?: MapDimension
         /** 三维地形 layer.json 地址（已按分享/实时作用域拼好）；没有地形就是 null */
         terrain?: string | null
         /** 发布者当初的布局：观看者看到的就是那一版（缺省按 float / sidebar） */
         layout?: MapLayoutDto }
  layers: ShareLayerDto[]
  /** 图表面板：数据已在服务端聚合好；这一份也跟着快照冻住，表改了它也不变 */
  charts: ShareChartDto[]
  /** 拍快照那一刻就失效、没冻进去的层数（前端据此提示"有图层已失效"） */
  missing: number
  allow: { toggle: boolean; opacity: boolean }
  created_at: number
  /** 快照拍下来的时间（秒）；老 token 第一次被读时会补拍一份 */
  took_at?: number
  /** 实时投影另给：文档最后一次修改时间 */
  updated_at?: number
}

/** 图表的画法：一个维度、一个度量、一种聚合、一种图型。
 *
 * measure 可空，但只在 agg=count 时合法（数行不用度量）。
 * series_by 是第二分组（堆叠/多线），名字带 _by 是为了给"系列数据"让路。
 */
export type ChartKindDto = 'bar' | 'hbar' | 'line' | 'pie' | 'doughnut'
export type ChartAggDto = 'sum' | 'mean' | 'count' | 'min' | 'max'
/** 图摆在哪儿：左右两条展示区，或者像图例那样浮在地图角上。
 *  位置只记"挂在哪一侧"，像素由前端算——文档不该知道屏幕多宽 */
export type ChartSlotDto = 'left' | 'right' | 'dock'

export interface ChartSpecDto {
  by: string
  measure: string | null
  agg: ChartAggDto
  series_by: string | null
  kind: ChartKindDto
  limit: number
  title: string
  /** 宽 / 高。宽度由展示区决定，所以作者能定的只有"多高"；渲染时按容器宽度换算 */
  aspect: number
}

/** 文档里的一块图：引用一个表服务 + 一份画法 + 摆在哪 */
export interface ChartDto {
  id: string
  service: string
  spec: ChartSpecDto
  slot: ChartSlotDto
}

export interface ChartSeriesDto {
  name: string
  values: number[]
}

/** POST /api/table/chart：聚合结果。groups 是截断前的组数，truncated 说明不是全部。 */
export interface ChartDataDto {
  by: string
  measure: string | null
  agg: ChartAggDto
  series_by: string | null
  kind: ChartKindDto
  title: string
  categories: string[]
  series: ChartSeriesDto[]
  groups: number
  truncated: boolean
  rows: number
  dropped: number
}

/** 分享页的一份图：spec + 已经算好的数据（算不出来时 data 里带 error） */
export interface ShareChartDto {
  id: string
  slot: ChartSlotDto
  service: string
  name: string
  spec: ChartSpecDto
  data: (ChartDataDto & { error?: undefined }) | { error: string } | null
}

/** GET /api/table/suggest：这张表能怎么画（起手用的建议，不是约束） */
export interface ChartSuggestionDto {
  by: string | null
  measure: string | null
  agg: ChartAggDto
  series_by: string | null
  kind: ChartKindDto
  limit: number
  dimensions: string[]
  measures: string[]
  reason: string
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

/** 矢量保存（POST /api/vector/save） */
export interface VectorSaveDto {
  path: string
  format: string
  feature_count: number
  geometry_counts: GeometryCountDto
  crs: string
  fields: string[]
  bytes: number
}

/** 空间接口的数据源：本地矢量文件（可挑层）或前端手里的 GeoJSON（草稿/GEE 快照） */
export interface SpatialSourceDto {
  path?: string
  layer?: string | null
  geojson?: FeatureCollection
}

export interface SpatialIndexDto {
  source: string
  index: string
  count: number
  geometry_counts: GeometryCountDto
  bounds: [number, number, number, number] | null
  cached: boolean
  build_ms: number
  created_at: number
}

export interface SpatialQueryDto {
  predicate: 'intersects' | 'within' | 'contains'
  source: string
  source_count: number
  count: number
  returned: number
  truncated: boolean
  matches: FeatureCollection
  elapsed_ms: number
}

export type SpatialAnalysisOp = 'buffer' | 'clip' | 'intersect' | 'union' | 'difference'

export interface SpatialAnalysisDto {
  op: SpatialAnalysisOp
  source_a: string
  source_b: string | null
  input_count: number
  second_count: number | null
  result_count: number
  geometry_counts: GeometryCountDto
  area_m2: number
  length_m: number
  elapsed_ms: number
  geojson: FeatureCollection
}

/** GET /api/catalog/browse 的返回：选文件夹/选数据集的目录树 */
export interface BrowseEntry {
  name: string
  path: string
  type: 'dir' | 'file'
  /** 目录：这个目录已经在 catalog 里了；文件：白名单判出来的种类 */
  mounted?: boolean
  kind?: ResourceKind
  size?: number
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

/* ---------------------------------------------------------------- 表（不是地理数据） */
/* 与 minigis/catalog/model.py 的 ColumnSpec / TableState / TablePage 对位。
   kind 只有五种，**没有时间列以外的日期猜测**：csv 里的 "2020-01" 是 text。 */

export interface ColumnSpecDto {
  name: string
  kind: 'int' | 'float' | 'text' | 'datetime' | 'bool'
  missing: number
  /** null = 去重个数超过上限（"很多"），不是零个 */
  unique: number | null
  min: string | number | null
  max: string | number | null
  mean: number | null
}

/** GET /api/table/state：结构 + 列摘要。没有 geometry / crs / bounds。 */
export interface TableStateDto {
  path: string
  name: string
  format: 'csv' | 'xlsx'
  sheets: string[]
  sheet: string | null
  multi_sheet: boolean
  columns: ColumnSpecDto[]
  rows: number
  size: number
  mtime: number
}

/** GET /api/table/page 的一页：与矢量属性表同形，只是 sheet 代替 layer。 */
export interface TablePageDto {
  sheet: string | null
  columns: ColumnSpecDto[]
  rows: (string | number | boolean | null)[][]
  offset: number
  limit: number
  total: number
  truncated: boolean
}

/* ---------------------------------------------------------------- 工具层 */
/* 形状与 minigis/tools/base.py 的 Issue / Check / Job 对位。
   field 是入参字段名（source / paths / formula…），不是中文标题：
   前端按 slug 把字贴到控件下面，文案本地化留在这边。 */

export type ToolIssueLevel = 'error' | 'warning'

export interface ToolIssueDto {
  field: string
  message: string
  level: ToolIssueLevel
}

export interface ToolCheckDto {
  ok: boolean
  errors: ToolIssueDto[]
  warnings: ToolIssueDto[]
  /** 面板补信息用的：波段清单、目标路径、块数…形状随工具，读的时候自己收窄 */
  detail: Record<string, unknown>
}

export type ToolState = 'queued' | 'running' | 'done' | 'error'

/** 一次执行：percent 来自 GDAL 的进度流，不是前端按时间估的 */
export interface ToolJobDto {
  id: string
  tool: string
  state: ToolState
  step: string
  percent: number
  result: Record<string, unknown> | null
  error: string
  elapsed: number
}

export interface ToolInfoDto {
  id: string
  title: string
  brief: string
}

/* ---------------------------------------------------------------- GEE 凭证 */
/* 与 minigis/gee/credentials.py 的 DTO 对位。后端只输出遮蔽后的凭据摘要，
   refresh_token / client_secret / private_key 不会过接口。 */

export interface GeeConnectivityDto {
  ok: boolean
  reachable: boolean
  status: number | null
  latency_ms: number
  endpoint: string
  proxy: string | null
  proxy_source: 'env' | 'system' | 'none'
  error: string | null
  checked_at: number
}

export type GeeCredentialStatus = 'ok' | 'incomplete' | 'unreadable' | 'missing'

export interface GeeCredentialDto {
  found: boolean
  status: GeeCredentialStatus
  source: string | null
  source_label: string | null
  path: string | null
  updated_at: number
  kind: string | null
  project: string | null
  project_source: string | null
  client_id_masked: string | null
  client_id_note: string | null
  client_email_masked: string | null
  has_refresh_token: boolean
  has_private_key: boolean
  scope_names: string[]
  error: string | null
  checked_paths: string[]
  checked_online: boolean
}

export type GeeAuthState = 'idle' | 'running' | 'done' | 'error' | 'cancelled'

export interface GeeAuthJobDto {
  state: GeeAuthState
  message: string
  detail: string | null
  auth_url: string | null
  started_at: number | null
  elapsed_ms: number
  force: boolean
}

/* 与 minigis/gee/session.py 的 snapshot() 对位：后端进程里保留的 ee 会话。 */
export type GeeSessionState = 'idle' | 'initializing' | 'ready' | 'error'

export interface GeeSessionDto {
  state: GeeSessionState
  message: string
  detail: string | null
  project: string | null
  started_at: number | null
  elapsed_ms: number
  initialized_at: number | null
  ee_version: string | null
  has_session: boolean
}

/* 与 minigis/gee/dataset_index.py 对位：本地数据集目录与离线检索。 */
export type GeeDatasetIndexState = 'missing' | 'downloading' | 'ready' | 'error'

export interface GeeDatasetIndexSourceDto {
  id: string
  label: string
  url: string
  raw_count: number
  count: number
  fetched_at: number
}

export interface GeeDatasetRecommendationDto {
  id: string
  label: string
  query: string
}

export interface GeeDatasetIndexDto {
  state: GeeDatasetIndexState
  message: string
  detail: string | null
  present: boolean
  downloading: boolean
  count: number
  updated_at: number | null
  size_bytes: number
  schema_version: number | null
  path: string
  sources: GeeDatasetIndexSourceDto[]
  started_at: number | null
  elapsed_ms: number
  recommendations: GeeDatasetRecommendationDto[]
}

export type GeeDatasetType = 'image_collection' | 'image' | 'table'

export interface GeeDatasetDto {
  id: string
  title: string
  provider: string
  source: string
  type: GeeDatasetType
  tags: string[]
  start_date: string | null
  end_date: string | null
  thumbnail_url: string | null
  asset_url: string | null
  docs_url: string | null
  sample_code: string | null
  license: string | null
  thematic_group: string | null
  snippet: string
}

export interface GeeDatasetSearchHitDto extends GeeDatasetDto {
  score: number
  match_reasons: string[]
}

export interface GeeDatasetSearchDto {
  query: string
  total: number
  returned: number
  total_indexed: number
  updated_at: number | null
  results: GeeDatasetSearchHitDto[]
}
