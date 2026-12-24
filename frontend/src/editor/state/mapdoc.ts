/** 一张地图"存下来的是哪些东西"，以及两份状态算不算一样。
 *
 * 工作台以前只有一个隐式的"当前图"（localStorage 记一个 id），图层根本不在文档里：
 * 图是图、层是层，谁也没法回答"这一张图有哪些层"。这一份把口径定死——
 * **文档 = 名字 + 层（引用服务 id）+ 相机 + 底图 + 图 + 排版**，前端只在保存时写一次。
 *
 * 纯函数，不碰 React、不碰网络：hook 只负责什么时候读写。
 */
import type {
  ChartDto, Layer, MapDimension, MapLayerDto, MapViewDto, ShareLayoutDto,
} from '../../contract/types'
import { BASEMAPS } from '../../domain/basemap'

/** 图上数据的名字：原「图层」窗格升级后的抬头——底图、图层、表、图表都在这张图上。
 *  起个短名，页签、窗格头、按钮提示共用一个常数，别在三处各写各的 */
export const MAP_DATA_TITLE = '图上数据'

/** 分享页上贴角的控件：开不开 + 贴哪个角（tl/tr/bl/br 两字母） */
export interface ShareWidget {
  on: boolean
  corner: string
}

/** 分享页上占列的控件：只有开关（左区贴左、右区贴右，位置天生定死） */
export interface ShareColumn {
  on: boolean
}

/** 分享页摆什么（观众那一屏）：一切皆控件——
 *  六件贴角的（缩放、图层管理器、目录、图例区、图表区、底图署名）+
 *  两条展示区（左右各一列，只放图） */
export type ShareWidgetKey = 'zoom' | 'layers' | 'catalog' | 'legend' | 'chart' | 'attributor'
export type ShareColumnKey = 'boardLeft' | 'boardRight'

/** 贴角控件的固定清单：顺序就是页签里一排按钮的顺序，也是同一个角里从上往下的堆叠顺序 */
export const SHARE_WIDGET_KEYS: { key: ShareWidgetKey; label: string }[] = [
  { key: 'zoom', label: '缩放' },
  { key: 'layers', label: '图层' },
  { key: 'catalog', label: '目录' },
  { key: 'legend', label: '图例' },
  { key: 'chart', label: '图表' },
  { key: 'attributor', label: '署名' },
]

export const SHARE_COLUMN_KEYS: { key: ShareColumnKey; label: string }[] = [
  { key: 'boardLeft', label: '左区' },
  { key: 'boardRight', label: '右区' },
]

export interface ShareView {
  zoom: ShareWidget
  layers: ShareWidget
  catalog: ShareWidget
  legend: ShareWidget
  chart: ShareWidget
  attributor: ShareWidget
  boardLeft: ShareColumn
  boardRight: ShareColumn
}

/** 缺省摆法：缩放左上；图层管理器、目录叠在右上；图例区左下；图表区、署名叠在右下；
 *  左右展示区都开着（有图才有列）。老文档缺项就按这一份补 */
export const DEFAULT_SHARE: ShareView = {
  zoom: { on: true, corner: 'tl' },
  layers: { on: true, corner: 'tr' },
  catalog: { on: true, corner: 'tr' },
  legend: { on: true, corner: 'bl' },
  chart: { on: true, corner: 'br' },
  attributor: { on: true, corner: 'br' },
  boardLeft: { on: true },
  boardRight: { on: true },
}

export function isShareCorner(value?: string | null): boolean {
  return value === 'tl' || value === 'tr' || value === 'bl' || value === 'br'
}

/** 文档里那一小段 → 界面用的形状：缺项按缺省补，角位不认识的回缺省，
 *  别让一个写错的字母把整张分享页摆烂 */
export function shareOf(raw?: ShareLayoutDto | null): ShareView {
  const pick = (key: ShareWidgetKey): ShareWidget => {
    const spec = raw?.[key]
    return {
      on: spec?.on ?? DEFAULT_SHARE[key].on,
      corner: isShareCorner(spec?.corner) ? (spec?.corner as string) : DEFAULT_SHARE[key].corner,
    }
  }
  const col = (key: ShareColumnKey): ShareColumn => ({
    on: raw?.[key]?.on ?? DEFAULT_SHARE[key].on,
  })
  return {
    zoom: pick('zoom'),
    layers: pick('layers'),
    catalog: pick('catalog'),
    legend: pick('legend'),
    chart: pick('chart'),
    attributor: pick('attributor'),
    boardLeft: col('boardLeft'),
    boardRight: col('boardRight'),
  }
}

/** 内置底图服务的 id 全组（目前两张）：老文档没记 basemaps 时按这一组开局，
 *  这样"没记过"和"用户把底图全撤了（[]）"能分开 */
export const ALL_BASEMAPS: string[] = BASEMAPS.map((item) => item.id)

/** 新图落在哪：与 `minigis/catalog/maps.py` 的默认相机同一份 */
export const HOME: MapViewDto = { center: [34.8, 113.9], zoom: 6 }
/** 3D 新图默认看整颗地球：2D 的 zoom 6 太近，无底图时会只剩一整屏球面而不是球 */
export const HOME_3D: MapViewDto = { center: [34.8, 113.9], zoom: 2 }

export const NEW_NAME = '未命名地图'
export const NEW_NAME_3D = '未命名3维地图'

/** 不同维度的默认工程名 */
export function defaultMapName(dimension?: MapDimension | null): string {
  return dimension === '3d' ? NEW_NAME_3D : NEW_NAME
}

/** 草稿的完整形状（还没写盘的那一张）：和 MapDto 的差别只是没有 id 与时间戳 */
export interface Draft {
  name: string
  /** 创建时选定的地图维度：跟着工程文件走，不在项目内切换 */
  dimension: MapDimension
  /** 三维地图绑定的地形服务（本地单波段 DEM 服务 id）；null = 不启用地形 */
  terrain: string | null
  layers: MapLayerDto[]
  /** 挂在图上的表（表服务 id）：图上数据里的「表」，不进图层，只看属性 / 给图表出数 */
  tables: string[]
  view: MapViewDto
  basemap: string | null
  /** 挂在这张图上的底图（一组引用）。撤掉只是从这一组里去掉，服务本身还在 */
  basemaps: string[]
  charts: ChartDto[]
  /** 这张图的排版里归文档的那一份：分享页的控件摆法（观众看得见）。
   *  工作区的窗格/侧栏形态是界面偏好（prefs），不进文档，也不参与"有没有改动" */
  layout: {
    share: ShareView
  }
}

/** 工作台上的图层 → 文档里的层（只留引用，渲染参数归服务；图例显隐是这张图的选择） */
export function refsOf(layers: Layer[]): MapLayerDto[] {
  return layers.map((layer) => ({
    service: layer.service.id,
    ...(layer.sublayer ? { sublayer: layer.sublayer } : {}),
    visible: layer.visible,
    opacity: layer.opacity,
    ...(typeof layer.legendVisible === 'boolean' ? { legend_visible: layer.legendVisible } : {}),
  }))
}

/** 「图上数据 → 表」有哪些：挂上来的表（doc.tables）∪ 图表在用的表。
 *  老文档只记了 charts 没记 tables 的也认；重复的 id 只留一个 */
export function mapDataTableIds(tables: string[], charts: ChartDto[]): string[] {
  return [...new Set([...tables, ...charts.map((chart) => chart.service)])]
}

/** 一份草稿的"指纹"：只用来判断有没有改动，不用于存储。
 *  浮点按人眼精度取整——拖一下地图差 1e-7 度不算改过。 */
export function fingerprint(draft: Draft): string {
  return JSON.stringify([
    draft.name,
    draft.dimension,
    draft.terrain,
    draft.layers.map((item) => [
      item.service, item.sublayer ?? null, item.visible, Math.round(item.opacity * 1000),
      item.legend_visible ?? null,
    ]),
    draft.tables,
    [Number(draft.view.center[0].toFixed(5)), Number(draft.view.center[1].toFixed(5)),
      Number(draft.view.zoom.toFixed(3))],
    draft.basemap,
    draft.basemaps,
    draft.charts.map((item) => [item.id, item.service, item.slot, item.spec]),
    // 分享页的控件（开关 + 角位）与展示区也是布局：改了得算"有改动"，否则点发布不会先存
    [draft.layout.share.zoom, draft.layout.share.layers, draft.layout.share.catalog,
      draft.layout.share.legend, draft.layout.share.chart, draft.layout.share.attributor,
      draft.layout.share.boardLeft, draft.layout.share.boardRight],
  ])
}

/** 一张空草稿：新图从这里开始，没有层、默认相机、没有图 */
export function emptyDraft(
  basemap: string | null, layout: Draft['layout'], dimension: MapDimension = '2d',
): Draft {
  return {
    name: defaultMapName(dimension),
    dimension,
    terrain: null,
    layers: [],
    tables: [],
    view: { center: [...HOME.center] as [number, number], zoom: HOME.zoom },
    basemap,
    // 新图不预挂底图：要哪张从「数据 → 底图」里点，点哪张挂哪张
    basemaps: [],
    charts: [],
    layout,
  }
}