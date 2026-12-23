/** 草稿：地图页里"正在改、还没存下来"的那一张图。
 *
 * 为什么要有它：工作台的编辑是**即改即写**（一次 PATCH 一层），因为它是完整的编辑器；
 * 右栏只有三分之一宽、外加一个"返回"按钮，边改边写就意味着**没法反悔**——点错了、
 * 或者只是翻一下别人的图，文档就已经被改了。所以这一页改成：打开是只读，
 * 按「编辑」进编辑态，改动只落在这一份草稿里，按「保存」才写回服务。
 *
 * 草稿没有服务端文档，所以"它在图上长什么样"得在这里现拼：形状与
 * `gisserver._project_layer` / `_live_tiles` / `_live_features` 完全对齐，
 * 字段名不许在两处分叉。已存的地图打开时先从 `/api/maps/{id}/view` 拿到**真的**
 * 投影（带色标、范围、图表），这里只为"新加进来的层"补一份模板。
 */
import type {
  LegendDto, MapDimension, MapDto, MapViewDto, ServiceDto, ShareChartDto, ShareLayerDto, ShareViewDto,
} from '../../contract/types'

/** 新草稿落在哪：与 `minigis/catalog/maps.py` 的 DEFAULT_CENTER / DEFAULT_ZOOM 同一份 */
export const DRAFT_CENTER: [number, number] = [34.8, 113.9]
export const DRAFT_ZOOM = 6

export interface DraftLayer {
  service: string
  visible: boolean
  opacity: number
}

/** 文档里真的会被存下来的那几项（id / 图表不在这里：id 是服务端的，图表这一页还不管） */
export interface Draft {
  name: string
  /** 创建时定下的地图维度：插件这边不改它，只原样带着走 */
  dimension: MapDimension
  layers: DraftLayer[]
  view: MapViewDto
  basemap: string | null
}

/** 新草稿：空图层、默认相机、高德影像（工作台新建也是这一份起点） */
export function emptyDraft(): Draft {
  return {
    name: '',
    dimension: '2d',
    layers: [],
    view: { center: [DRAFT_CENTER[0], DRAFT_CENTER[1]], zoom: DRAFT_ZOOM },
    basemap: 'amap-img',
  }
}

/** 打开一张已存的地图：字段从文档本身读——投影会把失效的层滤掉，
 *  拿投影当草稿就等于"保存一次顺手删掉一层"，那是另一件事。 */
export function draftFromMap(map: MapDto): Draft {
  return {
    name: map.name,
    dimension: map.dimension === '3d' ? '3d' : '2d',
    layers: map.layers.map((layer) => ({
      service: layer.service, visible: layer.visible, opacity: layer.opacity,
    })),
    view: { center: [map.view.center[0], map.view.center[1]], zoom: map.view.zoom },
    basemap: map.basemap,
  }
}

/** 兜底：列表里已经没有这张图了（别处删掉了），只能拿实时投影还原一份 */
export function draftFromProjection(view: ShareViewDto): Draft {
  return {
    name: view.map.name,
    dimension: view.map.dimension === '3d' ? '3d' : '2d',
    layers: view.layers.map((layer) => ({
      service: layer.service, visible: layer.visible, opacity: layer.opacity,
    })),
    view: { center: [view.map.view.center[0], view.map.view.center[1]], zoom: view.map.view.zoom },
    basemap: view.map.basemap,
  }
}

/** 有没有"没保存的改动"。相机也算——一张图存下来的就是相机 + 图层，
 *  在编辑态里挪了视野当然要问一句。浮点数按人眼精度比，不做逐位相等。 */
export function sameDraft(left: Draft, right: Draft): boolean {
  if (left.name !== right.name) return false
  if (left.dimension !== right.dimension) return false
  if ((left.basemap ?? '') !== (right.basemap ?? '')) return false
  if (Math.abs(left.view.zoom - right.view.zoom) > 1e-3) return false
  if (Math.abs(left.view.center[0] - right.view.center[0]) > 1e-5) return false
  if (Math.abs(left.view.center[1] - right.view.center[1]) > 1e-5) return false
  if (left.layers.length !== right.layers.length) return false
  return left.layers.every((layer, index) => {
    const other = right.layers[index]
    return other !== undefined
      && other.service === layer.service
      && other.visible === layer.visible
      && Math.abs(other.opacity - layer.opacity) < 1e-3
  })
}

/** 这一层的模板：真源 + 渲染 + 地址，和实时投影里的一层同形。
 *  只有在"这张图没有服务端投影可参考"（新草稿、或刚加进来的层）时才现拼。 */
export function layerTemplate(service: ServiceDto, legend: LegendDto | null): ShareLayerDto | null {
  if (service.stale || service.kind === 'table') return null
  const local = service.source === 'local'
  return {
    service: service.id,
    sublayer: null,
    name: service.name,
    kind: service.kind,
    source: service.source,
    mode: service.mode,
    rev: service.rev,
    visible: true,
    opacity: 1,
    legend: service.legend,
    legend_spec: legend,
    vector_style: service.vector_style ?? null,
    // 范围只用来"视野外那几格不发请求"，算不出来就别拦着出图（和实时投影一致）
    bounds: null,
    tiles: service.kind === 'vector'
      ? null
      : local || !service.url
        ? `/api/services/${service.id}/tiles/{z}/{x}/{y}.png?rev=${service.rev}`
        : service.url,
    features: service.kind !== 'vector'
      ? null
      : local || !service.url
        ? `/api/services/${service.id}/features`
        : service.url,
  }
}

/** 草稿 → 图上的一份投影：层按草稿的顺序、显隐与透明度走草稿，
 *  其余（瓦片地址、色标、要素地址）走模板。模板缺失 = 这一层失效，记一笔 missing。 */
export function projectDraft(
  draft: Draft,
  templates: Map<string, ShareLayerDto>,
  charts: ShareChartDto[],
): { view: ShareViewDto; missing: number } {
  const layers: ShareLayerDto[] = []
  let missing = 0
  for (const item of draft.layers) {
    const template = templates.get(item.service)
    if (!template) {
      missing += 1
      continue
    }
    layers.push({ ...template, visible: item.visible, opacity: item.opacity })
  }
  return {
    missing,
    view: {
      live: true,
      map: { id: '', name: draft.name, view: draft.view, basemap: draft.basemap, dimension: draft.dimension },
      layers,
      charts,
      missing,
      allow: { toggle: true, opacity: true },
      created_at: 0,
    },
  }
}

/** 草稿的层 + 用户在图上改的显隐/透明度 → 要写进文档的那一份 */
export function draftLayers(
  draft: Draft,
  override: Record<string, { visible?: boolean; opacity?: number }>,
): DraftLayer[] {
  return draft.layers.map((layer) => {
    const patch = override[layer.service]
    return patch ? { ...layer, ...patch } : { ...layer }
  })
}

