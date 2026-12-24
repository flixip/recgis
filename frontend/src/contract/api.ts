/** MapClient：前端唯一知道"服务在哪"的地方。
 *
 * baseURL 必须可注入（桌面壳 / DSH 插件都用这个口子），代码里不写死端口。
 * 注入方式：`window.__MGIS_BASE__ = 'http://127.0.0.1:端口'`，或构建期 VITE_MGIS_BASE。
 */
import type {
  BrowseDto, ChartDataDto, ChartSpecDto, ChartSuggestionDto, ClassifyDto, CogStateDto,
  ConversionDto, Counts, DeletionDto, ExpressionDto, GeeAssetDto, GeeAssetsDto,
  GeeAuthJobDto, GeeConnectivityDto,
  GeeCredentialDto, GeeDatasetIndexDto, GeeDatasetSearchDto, GeeDatasetType,
  GeeDownloadJobDto, GeeLayerBandsDto, GeeServiceConfigDto, GeeServiceInfoDto, GeeRunResultDto, GeeSessionDto,
  LegendConfigDto, LegendDto, MapDimension, MapDto, MapLayoutDto, MapsDto, MosaicDto, RampDto, RasterInfoDto,
  ServiceDto, ShareViewDto, SpaceDto, SpatialAnalysisDto, SpatialAnalysisOp, SpatialIndexDto,
  SpatialQueryDto, SpatialSourceDto, SpecDto, TableDto, TablePageDto, TableStateDto, ToolCheckDto,
  ToolInfoDto,
  ToolJobDto, VectorDto, VectorInfoDto, VectorSaveDto, VectorStateDto, VectorStyleDto, ViewDto,
} from './types'

/** 服务地址：构建期定的默认值，运行期还能被 setBase 改（插件页从 ?base= 拿）。 */
let BASE: string =
  (globalThis as unknown as { __MGIS_BASE__?: string }).__MGIS_BASE__ ??
  (import.meta.env.VITE_MGIS_BASE as string | undefined) ??
  ''

/** 运行期改服务地址。插件页挂在宿主源下，相对路径打不到 8001，只能外面告诉它。 */
export function setBase(url: string): void {
  BASE = url.replace(/\/+$/, '')
}

export class HttpError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
    this.name = 'HttpError'
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(BASE + path, init)
  if (!response.ok) {
    let detail = `HTTP ${response.status}`
    try {
      const body = await response.json()
      detail = typeof body?.detail === 'string' ? body.detail : JSON.stringify(body)
    } catch {
      /* 非 JSON 的错误体就用状态码 */
    }
    throw new HttpError(response.status, detail)
  }
  return (await response.json()) as T
}

const json = (payload: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(payload),
})

export const api = {
  /** 面板启动：已挂载根 + 计数 */
  catalog: () => request<{ roots: string[]; counts: Counts }>('/api/catalog'),

  /** 目录树：path 留空 = 此电脑（盘符/根）；files=true 连白名单里的栅格/矢量一起列 */
  browse: (path?: string | null, files = false) =>
    request<BrowseDto>(`/api/catalog/browse?files=${files ? 'true' : 'false'}`
      + (path ? `&path=${encodeURIComponent(path)}` : '')),

  view: (root?: string) =>
    request<ViewDto>(`/api/catalog/view${root ? `?root=${encodeURIComponent(root)}` : ''}`),

  mount: (path: string) => request<{ roots: string[] }>('/api/catalog/mount', json({ path })),

  unmount: (path: string) => request<{ roots: string[] }>('/api/catalog/unmount', json({ path })),

  inspect: (path: string) => request<CogStateDto>('/api/catalog/inspect', json({ path })),

  convert: (path: string, mode: ConversionDto['mode'], overwrite = false) =>
    request<ConversionDto>('/api/catalog/convert', json({ path, mode, overwrite })),

  /** 开始页发布前置：原地替换为 COG（异步作业，用 toolJob 轮询进度） */
  inplaceCog: (path: string) =>
    request<{ job: ToolJobDto }>('/api/catalog/cog', json({ path })),

  remove: (path: string) => request<DeletionDto>('/api/catalog/delete', json({ path })),

  /** 镶嵌：一组 COG -> 一份 .mosjson，并当场发布成服务（服务是入图的唯一入口） */
  mosaic: (paths: string[], dest?: string, overwrite = false) =>
    request<{ mosaic: MosaicDto; service: ServiceDto }>(
      '/api/mosaic', json({ paths, dest, overwrite })),

  /** 波段表达式：公式 -> 一份能直接出图的渲染参数 + 预览图（服务端算 p2/p98） */
  expression: (path: string, formula: string, ramp = 'gray') =>
    request<ExpressionDto>('/api/expression', json({ path, formula, ramp })),

  /** 后端给的相对地址（预览图等）拼上 baseURL；已经是绝对地址就原样返回 */
  absolute: (path: string) => (/^https?:/.test(path) ? path : BASE + path),

  /** 默认档：服务端按 RenderHelper 规则选，最省事 */
  spec: (path: string) => request<SpecDto>(`/api/spec?path=${encodeURIComponent(path)}`),

  /** 按一份没保存的 render 算图例：草稿态的预览不再由前端自己猜颜色 */
  legend: (path: string, render: Record<string, unknown>) =>
    request<{ path: string; config: Record<string, unknown>; legend: LegendDto }>(
      `/api/legend?path=${encodeURIComponent(path)}`
      + `&render=${encodeURIComponent(JSON.stringify(render))}`,
    ),

  bounds: (path: string) =>
    request<{ bounds: [[number, number], [number, number]] }>(
      `/api/bounds?path=${encodeURIComponent(path)}`,
    ),

  /** 分级断点：等间距 / 分位数 / 自然间断，从抽样像元上算，不在前端插值 */
  classify: (path: string, band: number, method: string, classes: number) =>
    request<ClassifyDto>(`/api/classify?path=${encodeURIComponent(path)}`
      + `&band=${band}&method=${encodeURIComponent(method)}&classes=${classes}`),

  /** 色带清单：名字 + 色标，给色带选择器画渐变条（别在前端另抄一份表）。
   *  给了 name 就只要这一条、按 steps 均匀取色（分级按段数取色走这条）。 */
  ramps: (steps = 8, name?: string) =>
    request<{ ramps: RampDto[]; steps: number }>(
      `/api/ramps?steps=${steps}${name ? `&name=${encodeURIComponent(name)}` : ''}`,
    ),

  /** 瓦片模板：Leaflet 自己填 {z}/{x}/{y}，服务 id + rev 决定地址 */
  tileUrl: (serviceId: string, rev: number) =>
    `${BASE}/api/services/${encodeURIComponent(serviceId)}/tiles/{z}/{x}/{y}.png?rev=${rev}`,

  /** GEE 服务单个输出图层的瓦片模板（一个服务可产出多个 visualize/autovisualize 图层） */
  geeLayerTileUrl: (serviceId: string, layerId: string, rev: number) =>
    `${BASE}/api/services/${encodeURIComponent(serviceId)}/layers/${encodeURIComponent(layerId)}`
    + `/tiles/{z}/{x}/{y}.png?rev=${rev}`,

  /** 三维地形：CesiumTerrainProvider.fromUrl 吃的地形目录地址（它自己会拼 /layer.json 与相对瓦片模板）。
 *  `rev` 只用来让重新发布后 provider 换地址重拉 layer.json；瓦片模板里的 rev 由 layer.json 自己给 */
  terrainLayerUrl: (serviceId: string, rev: number) =>
    `${BASE}/api/services/${encodeURIComponent(serviceId)}/terrain?rev=${rev}`,

  /** 列出当前 GEE 项目资产目录；parent 缺省为项目资产根 */
  geeAssets: (parent?: string) =>
    request<GeeAssetsDto>(
      `/api/gee/assets${parent ? `?parent=${encodeURIComponent(parent)}` : ''}`),

  /** 把项目资产直接发布成服务（矢量走本地 GeoJSON 快照，单景影像走只读 GEE 影像服务） */
  geeAssetPublish: (body: { asset_id: string; name?: string }) =>
    request<ServiceDto>('/api/gee/assets/publish', json(body)),

  /** 服务级矢量要素：本地矢量服务或 GEE 矢量资产快照服务都读本地快照 */
  serviceFeatures: (serviceId: string, layer?: string | null) =>
    request<VectorDto['features']>(
      `/api/services/${encodeURIComponent(serviceId)}/features`
      + (layer ? `?layer=${encodeURIComponent(layer)}` : '')),

  /** 发布 GEE 只读影像服务：数据集 ID + 算子链；后端校验类型并远程预热 mapid */
  geeServiceCreate: (body: {
    dataset_id: string
    dataset_type: GeeServiceConfigDto['dataset_type']
    operators: Array<{ name: string; params: Record<string, unknown> }>
    name?: string
  }) => request<ServiceDto>('/api/gee/services', json(body)),

  /** 在已发布 GEE 服务上改数据源/算子链并重新发布（同 id，成功才替换并升 rev） */
  geeServiceUpdate: (sid: string, body: {
    dataset_id: string
    dataset_type: GeeServiceConfigDto['dataset_type']
    operators: Array<{ name: string; params: Record<string, unknown> }>
    name?: string
  }) => request<ServiceDto>(`/api/gee/services/${encodeURIComponent(sid)}`, {
    ...json(body), method: 'PUT',
  }),

  /** 发布前运行当前数据源 + 算子链看结果（不落盘服务，可反复运行） */
  geeRun: (body: {
    dataset_id: string
    dataset_type: GeeServiceConfigDto['dataset_type']
    operators: Array<{ name: string; params: Record<string, unknown> }>
  }) => request<GeeRunResultDto>('/api/gee/run', json(body)),

  /** GEE 服务最终 ee 对象的 getInfo() 结果：前端按 eerepr 对象树渲染 */
  geeServiceInfo: (serviceId: string) =>
    request<GeeServiceInfoDto>(`/api/services/${encodeURIComponent(serviceId)}/info`),

  /** GEE 出图层对应多波段源影像的波段清单（下载弹窗默认全选） */
  geeLayerBands: (serviceId: string, layerId: string) =>
    request<GeeLayerBandsDto>(
      `/api/gee/services/${encodeURIComponent(serviceId)}/layers/${encodeURIComponent(layerId)}/bands`),

  /** 从已发布 GEE 服务的输出图层下载 GeoTIFF 到当前目录（后台作业，轮询当前进度） */
  geeDownloadStart: (body: {
    service_id: string
    layer_id?: string
    scale?: number
    crs?: string
    filename?: string
    /** 不传 / 空数组 = 源影像全部波段；传数组 = 只下这些波段 */
    bands?: string[]
  }) => request<GeeDownloadJobDto>('/api/gee/downloads', json(body)),

  /** 当前 / 最近一次 GEE 影像下载作业 */
  geeDownloadCurrent: () =>
    request<{ job: GeeDownloadJobDto | null }>('/api/gee/downloads/current'),

  /* -------------------------------------------------------- 地图与只读分享 */

  maps: () => request<MapsDto>('/api/maps'),

  /** 默认空间：没连文件夹时也能放东西的那个目录（服务端启动就挂成 catalog 根） */
  space: () => request<SpaceDto>('/api/space'),

  mapCreate: (body: {
    name?: string; layers?: unknown[]; tables?: unknown[]; charts?: unknown[]; view?: unknown
    basemap?: string | null; basemaps?: string[]; dimension?: MapDimension
    terrain?: string | null; layout?: MapLayoutDto
    /** 存到哪儿：folder = 目录（文件名按图名起）；path = 就存成这个文件 */
    folder?: string; path?: string
  }) => request<MapDto>('/api/maps', json(body)),

  /** 按文件打开一张图（`*.mapjson`）：内容为准，认下来之后进最近工程 */
  mapOpen: (path: string) => request<MapDto>('/api/maps/open', json({ path })),

  mapUpdate: (id: string, patch: Record<string, unknown>) =>
    request<MapDto>(`/api/maps/${encodeURIComponent(id)}`,
      { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(patch) }),

  mapDelete: (id: string) =>
    request<{ deleted: boolean; id: string; shares: string[] }>(
      `/api/maps/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  /** 挂出去：一张图一个 token，重复调用返回同一个 */
  mapShare: (id: string) =>
    request<{ token: string; map_id: string; url: string; created_at: number }>(
      `/api/maps/${encodeURIComponent(id)}/share`, { method: 'POST' }),

  shareRevoke: (token: string) =>
    request<{ deleted: boolean; token: string }>(`/api/shares/${encodeURIComponent(token)}`,
      { method: 'DELETE' }),

  /** 只读投影：只读页拿这一份就能画出整张图，不需要再问服务表 */
  shareView: (token: string) =>
    request<ShareViewDto>(`/api/share/${encodeURIComponent(token)}`),

  /** 实时只读投影：结构与 `shareView` 一致，但不冻——插件右栏看的是此刻这一版 */
  mapView: (id: string) =>
    request<ShareViewDto>(`/api/maps/${encodeURIComponent(id)}/view`),

  /** 分享地址：宿主只拿来开新标签页，不嵌进侧栏 */
  shareUrl: (token: string) => `${BASE}/s/${encodeURIComponent(token)}`,

  /* -------------------------------------------------------------- 服务层 */

  /** 服务列表：没有真源的（stale）也在里面，前端自己标 */
  services: () => request<{ services: ServiceDto[]; home: string }>('/api/services'),

  /** 从目录发布：render 缺省 = 服务端推荐档 */
  publish: (path: string, render?: Record<string, unknown> | null, name?: string) =>
    request<ServiceDto>('/api/services', json({ path, render, name })),

  /** 外部服务：粘一个含 {z}/{x}/{y} 的模板，只读 */
  publishUrl: (url: string, name?: string) =>
    request<ServiceDto>('/api/services', json({ url, name })),

  /** 改服务：render 传了才 bump rev；legend / vector_style 只动展示参数（不 bump rev）；name 只改名 */
  updateService: (id: string, patch: {
    render?: Record<string, unknown> | null
    legend?: Partial<LegendConfigDto>
    vector_style?: VectorStyleDto | null
    name?: string
  }) =>
    request<ServiceDto>(`/api/services/${encodeURIComponent(id)}`,
      { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(patch) }),

  deleteService: (id: string) =>
    request<{ deleted: boolean; id: string }>(`/api/services/${encodeURIComponent(id)}`,
      { method: 'DELETE' }),

  /** 服务自己的 spec（渲染来自服务，不是调用方） */
  serviceSpec: (id: string) =>
    request<SpecDto & { service: ServiceDto }>(`/api/services/${encodeURIComponent(id)}/spec`),

  /** 单个服务的只读预览：开始页"选一个服务先看一眼"用。
   *  形状与 `mapView` 一致，但是现攒的一份——不落盘、不进最近工程。 */
  servicePreview: (id: string) =>
    request<ShareViewDto>(`/api/services/${encodeURIComponent(id)}/preview`),

  /** 矢量详情：不读几何，面板选中时用 */
  vectorState: (path: string, layer?: string | null) =>
    request<VectorStateDto>(`/api/vector/state?path=${encodeURIComponent(path)}`
      + (layer ? `&layer=${encodeURIComponent(layer)}` : '')),

  /** 矢量入图：状态 + 要素页（服务端已转 WGS84） */
  vector: (path: string, layer?: string | null) =>
    request<VectorDto>(`/api/vector?path=${encodeURIComponent(path)}`
      + (layer ? `&layer=${encodeURIComponent(layer)}` : '')),

  /** 栅格属性：结构 + 抽样统计 + 取值画像。
   *  表达式服务带 expression：波数与统计按公式结果算，不是源文件那几波段。 */
  rasterInfo: (path: string, expression?: string | null) =>
    request<RasterInfoDto>(`/api/raster/info?path=${encodeURIComponent(path)}`
      + (expression ? `&expression=${encodeURIComponent(expression)}` : '')),

  /** 矢量属性：基本信息 + 点/线/面构成 + 字段表 */
  vectorInfo: (path: string, layer?: string | null) =>
    request<VectorInfoDto>(`/api/vector/info?path=${encodeURIComponent(path)}`
      + (layer ? `&layer=${encodeURIComponent(layer)}` : '')),

  /** 属性表一页：不含几何，offset/limit 分页 */
  vectorTable: (path: string, layer: string | null | undefined, offset: number, limit: number) =>
    request<TableDto>(`/api/vector/table?path=${encodeURIComponent(path)}&offset=${offset}&limit=${limit}`
      + (layer ? `&layer=${encodeURIComponent(layer)}` : '')),

  /** 把编辑草稿 / 分析结果写成矢量文件 */
  vectorSave: (body: {
    path: string
    geojson: unknown
    overwrite?: boolean
  }) => request<VectorSaveDto>('/api/vector/save', json(body)),

  /** 空间索引状态 / 重建 */
  spatialIndex: (source: SpatialSourceDto, rebuild = false) =>
    request<SpatialIndexDto>('/api/spatial/index', json({ source, rebuild })),

  /** 空间查询：按 STRtree 索引找满足谓词的要素 */
  spatialQuery: (body: {
    source: SpatialSourceDto
    geometry: unknown
    predicate?: 'intersects' | 'within' | 'contains'
    limit?: number
  }) => request<SpatialQueryDto>('/api/spatial/query', json(body)),

  /** 空间分析：buffer / clip / intersect / union / difference */
  spatialAnalysis: (body: {
    op: SpatialAnalysisOp
    source_a: SpatialSourceDto
    source_b?: SpatialSourceDto | null
    distance?: number
  }) => request<SpatialAnalysisDto>('/api/spatial/analysis', json(body)),

  /* -------------------------------------------------------------- 表（不是地理数据） */
  /* 表不上地图：它只有结构与行，entry 是 /api/table/state，没有 spec / tiles。 */

  tableState: (path: string, sheet?: string | null) =>
    request<TableStateDto>(`/api/table/state?path=${encodeURIComponent(path)}`
      + (sheet ? `&sheet=${encodeURIComponent(sheet)}` : '')),

  tablePage: (path: string, sheet: string | null | undefined, offset: number, limit: number) =>
    request<TablePageDto>(`/api/table/page?path=${encodeURIComponent(path)}&offset=${offset}&limit=${limit}`
      + (sheet ? `&sheet=${encodeURIComponent(sheet)}` : '')),

  /** 这张表能怎么画：默认组合 + 维度/度量候选（起手建议，不是约束） */
  tableSuggest: (path: string, sheet?: string | null) =>
    request<ChartSuggestionDto>(`/api/table/suggest?path=${encodeURIComponent(path)}`
      + (sheet ? `&sheet=${encodeURIComponent(sheet)}` : '')),

  /** 按 spec 聚合出图：聚合在服务端算（pandas），前端只负责画 */
  tableChart: (path: string, sheet: string | null | undefined, spec: Partial<ChartSpecDto>) =>
    request<ChartDataDto>('/api/table/chart', json({ path, sheet: sheet ?? null, spec })),

  /** 按服务出数：展示区手里只有 service 和 spec，不去查 path。
   *  算不出来时 data 里是 {error}，前端照着写原因，不当成请求失败 */
  chartFor: (service: string, spec: Partial<ChartSpecDto>) =>
    request<{ spec: ChartSpecDto; data: ChartDataDto | { error: string } | null }>(
      '/api/chart', json({ service, spec })),

  /* -------------------------------------------------------------- 工具层 */
  /* check 立刻校（errors 阻断、warnings 提醒，按字段回）；run 起作业；
     jobs 轮询阶段与真实百分比。发布服务仍走上面的 publish。 */

  tools: () => request<{ tools: ToolInfoDto[] }>('/api/tools'),

  toolCheck: (id: string, form: Record<string, unknown>) =>
    request<ToolCheckDto>(`/api/tools/${encodeURIComponent(id)}/check`, json(form)),

  toolRun: (id: string, form: Record<string, unknown>) =>
    request<{ job: ToolJobDto }>(`/api/tools/${encodeURIComponent(id)}/run`, json(form)),

  toolJob: (jobId: string) =>
    request<{ job: ToolJobDto }>(`/api/tools/jobs/${encodeURIComponent(jobId)}`),

  /* -------------------------------------------------------------- GEE 凭证 */
  /* 开始页「GEE 凭证」：网络检查 / 凭据发现 / 浏览器授权。 */

  geeConnectivity: () => request<GeeConnectivityDto>('/api/gee/connectivity'),

  geeCredentials: () => request<GeeCredentialDto>('/api/gee/credentials'),

  geeSaveProject: (project: string) =>
    request<GeeCredentialDto>('/api/gee/project', json({ project })),

  geeAuthStatus: () => request<GeeAuthJobDto>('/api/gee/auth'),

  geeAuthStart: (force = false) =>
    request<GeeAuthJobDto>('/api/gee/auth/start', json({ force })),

  geeAuthCancel: () => request<GeeAuthJobDto>('/api/gee/auth/cancel', { method: 'POST' }),

  geeSessionStatus: () => request<GeeSessionDto>('/api/gee/session'),

  geeSessionInit: (force = false) =>
    request<GeeSessionDto>('/api/gee/session/init', json({ force })),

  geeDatasetIndexStatus: () => request<GeeDatasetIndexDto>('/api/gee/dataset-index'),

  geeDatasetIndexDownload: () =>
    request<GeeDatasetIndexDto>('/api/gee/dataset-index/download', { method: 'POST' }),

  geeDatasetSearch: (query: string, type?: GeeDatasetType | '') => {
    const params = new URLSearchParams({ q: query, limit: '20' })
    if (type) params.set('type', type)
    return request<GeeDatasetSearchDto>(`/api/gee/dataset-index/search?${params.toString()}`)
  },

  /* -------------------------------------------------------------- GEE 只读影像服务 */
  /* 算子链配置在弹窗里收集；发布、瓦片、getInfo 都走后端 GEE 会话。 */
}
