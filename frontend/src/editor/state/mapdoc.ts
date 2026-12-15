/** 一张地图"存下来的是哪些东西"，以及两份状态算不算一样。
 *
 * 工作台以前只有一个隐式的"当前图"（localStorage 记一个 id），图层根本不在文档里：
 * 图是图、层是层，谁也没法回答"这一张图有哪些层"。这一份把口径定死——
 * **文档 = 名字 + 层（引用服务 id）+ 相机 + 底图 + 图 + 排版**，前端只在保存时写一次。
 *
 * 纯函数，不碰 React、不碰网络：hook 只负责什么时候读写。
 */
import type {
  ChartDto, Layer, MapDto, MapLayerDto, MapViewDto, ShareLayoutDto,
} from '../../contract/types'
import { BASEMAPS } from '../../domain/basemap'

/** 分享页控件的一项：开关 + 贴哪个角 */
export interface ShareWidget {
  on: boolean
  corner: string
}

/** 分享页窗格的一项：开关 + 贴哪边（图层/目录） */
export interface SharePane {
  on: boolean
  side: 'left' | 'right'
}

/** 分享页摆什么（观众那一屏）：控件两件（缩放、图例）+ 窗格两列（图层、目录） */
export interface ShareView {
  zoom: ShareWidget
  legend: ShareWidget
  layers: SharePane
  catalog: SharePane
}

/** 缺省摆法：缩放左上、图例左下；图层窗格在左、目录窗格在右，都开着——
 *  和工作区那套默认（图层左、目录右）对得上 */
export const DEFAULT_SHARE: ShareView = {
  zoom: { on: true, corner: 'tl' },
  legend: { on: true, corner: 'bl' },
  layers: { on: true, side: 'left' },
  catalog: { on: true, side: 'right' },
}

/** 文档里那一小段 → 界面用的形状：缺项按缺省补，别让老文档把控件/窗格全丢了 */
export function shareOf(raw?: ShareLayoutDto | null): ShareView {
  const pick = (key: 'zoom' | 'legend'): ShareWidget => {
    const spec = raw?.[key]
    return {
      on: spec?.on ?? DEFAULT_SHARE[key].on,
      corner: spec?.corner || DEFAULT_SHARE[key].corner,
    }
  }
  const pane = (key: 'layers' | 'catalog'): SharePane => {
    const spec = raw?.[key]
    return {
      on: spec?.on ?? DEFAULT_SHARE[key].on,
      side: spec?.side === 'left' || spec?.side === 'right'
        ? spec.side : DEFAULT_SHARE[key].side,
    }
  }
  return {
    zoom: pick('zoom'),
    legend: pick('legend'),
    layers: pane('layers'),
    catalog: pane('catalog'),
  }
}

/** 内置底图服务的 id 全组（目前两张）：老文档没记 basemaps 时按这一组开局，
 *  这样"没记过"和"用户把底图全撤了（[]）"能分开 */
export const ALL_BASEMAPS: string[] = BASEMAPS.map((item) => item.id)

/** 新图落在哪：与 `minigis/catalog/maps.py` 的默认相机同一份 */
export const HOME: MapViewDto = { center: [34.8, 113.9], zoom: 6 }

export const NEW_NAME = '未命名地图'

/** 草稿的完整形状（还没写盘的那一张）：和 MapDto 的差别只是没有 id 与时间戳 */
export interface Draft {
  name: string
  layers: MapLayerDto[]
  view: MapViewDto
  basemap: string | null
  /** 挂在这张图上的底图（一组引用）。撤掉只是从这一组里去掉，服务本身还在 */
  basemaps: string[]
  charts: ChartDto[]
  /** 工作区自己的摆法 + 分享页的控件摆法（后者观众看得见） */
  layout: {
    layers: 'float' | 'showcase'
    catalog: 'sidebar' | 'dock' | 'showcase'
    share: ShareView
  }
}

/** 工作台上的图层 → 文档里的层（只留引用，渲染参数归服务） */
export function refsOf(layers: Layer[]): MapLayerDto[] {
  return layers.map((layer) => ({
    service: layer.id,
    visible: layer.visible,
    opacity: layer.opacity,
  }))
}

/** 一份草稿的"指纹"：只用来判断有没有改动，不用于存储。
 *  浮点按人眼精度取整——拖一下地图差 1e-7 度不算改过。 */
export function fingerprint(draft: Draft): string {
  return JSON.stringify([
    draft.name,
    draft.layers.map((item) => [item.service, item.visible, Math.round(item.opacity * 1000)]),
    [Number(draft.view.center[0].toFixed(5)), Number(draft.view.center[1].toFixed(5)),
      Number(draft.view.zoom.toFixed(3))],
    draft.basemap,
    draft.basemaps,
    draft.charts.map((item) => [item.id, item.service, item.slot, item.spec]),
    [draft.layout.layers, draft.layout.catalog],
    [draft.layout.share.zoom, draft.layout.share.legend],
    // 窗格（图层/目录的开与左右）也是分享页布局：改了得算"有改动"，否则点发布不会先存
    [draft.layout.share.layers, draft.layout.share.catalog],
  ])
}

/** 一张空草稿：新图从这里开始，没有层、默认相机、没有图 */
export function emptyDraft(basemap: string | null, layout: Draft['layout']): Draft {
  return {
    name: NEW_NAME,
    layers: [],
    view: { center: [...HOME.center] as [number, number], zoom: HOME.zoom },
    basemap,
    // 新图不预挂底图：要哪张从「数据 → 底图」里点，点哪张挂哪张
    basemaps: [],
    charts: [],
    layout,
  }
}

/** 已存的文档 → 草稿。相机深拷一份：下面会就地改它，别改到列表里那一份 */
export function draftOf(doc: MapDto, layout: Draft['layout']): Draft {
  return {
    name: doc.name,
    layers: doc.layers.map((item) => ({
      service: item.service, visible: item.visible, opacity: item.opacity,
    })),
    view: { center: [doc.view.center[0], doc.view.center[1]], zoom: doc.view.zoom },
    basemap: doc.basemap,
    basemaps: doc.basemaps ?? [...ALL_BASEMAPS],
    charts: (doc.charts ?? []).map((chart) => ({ ...chart })),
    // 老文档可能没有 layout、也没有 share：按传进来那份补齐，share 走缺省
    layout: {
      layers: doc.layout?.layers ?? layout.layers,
      catalog: doc.layout?.catalog ?? layout.catalog,
      share: shareOf(doc.layout?.share ?? layout.share),
    },
  }
}

/** 图上的层 → 草稿的层：顺序、显隐、透明度都跟着当前屏幕走 */
export function withLiveLayers(draft: Draft, layers: Layer[]): Draft {
  return { ...draft, layers: refsOf(layers) }
}