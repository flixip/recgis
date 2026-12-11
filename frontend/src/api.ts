/** MapClient：前端唯一知道"服务在哪"的地方。
 *
 * baseURL 必须可注入（桌面壳 / DSH 插件都用这个口子），代码里不写死端口。
 * 注入方式：`window.__MGIS_BASE__ = 'http://127.0.0.1:端口'`，或构建期 VITE_MGIS_BASE。
 */
import type {
  BrowseDto, CogStateDto, ConversionDto, Counts, DeletionDto, RasterInfoDto, SpecDto,
  TableDto, VectorDto, VectorInfoDto, VectorStateDto, ViewDto,
} from './types'

const BASE: string =
  (globalThis as unknown as { __MGIS_BASE__?: string }).__MGIS_BASE__ ??
  (import.meta.env.VITE_MGIS_BASE as string | undefined) ??
  ''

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

  /** 目录树：path 留空 = 此电脑（盘符/根） */
  browse: (path?: string | null) =>
    request<BrowseDto>(`/api/catalog/browse${path ? `?path=${encodeURIComponent(path)}` : ''}`),

  view: (root?: string) =>
    request<ViewDto>(`/api/catalog/view${root ? `?root=${encodeURIComponent(root)}` : ''}`),

  mount: (path: string) => request<{ roots: string[] }>('/api/catalog/mount', json({ path })),

  unmount: (path: string) => request<{ roots: string[] }>('/api/catalog/unmount', json({ path })),

  inspect: (path: string) => request<CogStateDto>('/api/catalog/inspect', json({ path })),

  convert: (path: string, mode: ConversionDto['mode'], overwrite = false) =>
    request<ConversionDto>('/api/catalog/convert', json({ path, mode, overwrite })),

  remove: (path: string) => request<DeletionDto>('/api/catalog/delete', json({ path })),

  /** 默认档：服务端按 RenderHelper 规则选，最省事 */
  spec: (path: string) => request<SpecDto>(`/api/spec?path=${encodeURIComponent(path)}`),

  bounds: (path: string) =>
    request<{ bounds: [[number, number], [number, number]] }>(
      `/api/bounds?path=${encodeURIComponent(path)}`,
    ),

  /** 瓦片模板：Leaflet 自己填 {z}/{x}/{y}，其余参数原样带走 */
  tileUrl: (path: string) =>
    `${BASE}/api/tiles/{z}/{x}/{y}.png?path=${encodeURIComponent(path)}`,

  /** 矢量详情：不读几何，面板选中时用 */
  vectorState: (path: string, layer?: string | null) =>
    request<VectorStateDto>(`/api/vector/state?path=${encodeURIComponent(path)}`
      + (layer ? `&layer=${encodeURIComponent(layer)}` : '')),

  /** 矢量入图：状态 + 要素页（服务端已转 WGS84） */
  vector: (path: string, layer?: string | null) =>
    request<VectorDto>(`/api/vector?path=${encodeURIComponent(path)}`
      + (layer ? `&layer=${encodeURIComponent(layer)}` : '')),

  /** 栅格属性：结构 + 抽样统计 + 取值画像 */
  rasterInfo: (path: string) =>
    request<RasterInfoDto>(`/api/raster/info?path=${encodeURIComponent(path)}`),

  /** 矢量属性：基本信息 + 点/线/面构成 + 字段表 */
  vectorInfo: (path: string, layer?: string | null) =>
    request<VectorInfoDto>(`/api/vector/info?path=${encodeURIComponent(path)}`
      + (layer ? `&layer=${encodeURIComponent(layer)}` : '')),

  /** 属性表一页：不含几何，offset/limit 分页 */
  vectorTable: (path: string, layer: string | null | undefined, offset: number, limit: number) =>
    request<TableDto>(`/api/vector/table?path=${encodeURIComponent(path)}&offset=${offset}&limit=${limit}`
      + (layer ? `&layer=${encodeURIComponent(layer)}` : '')),
}
