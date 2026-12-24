/** 地图适配层的公共类型：这里只谈画布语义，不暴露 Leaflet / Cesium 对象。 */
import type { BaseMap } from '../../domain/basemap'
import type { FeatureCollection, ResourceKind, VectorStyle } from '../../contract/types'

export type GeoJsonFeature = FeatureCollection['features'][number]
export type GeoJsonGeometry = NonNullable<GeoJsonFeature['geometry']>

/** 编辑工具：漫游 / 选择 / 画点线面 / 空间查询拾取点、框 */
export type EditTool =
  | 'pan' | 'select' | 'point' | 'line' | 'polygon' | 'query-point' | 'query-box'

/** 前端的两种地图引擎：默认 2D Leaflet，3D 走 Cesium。 */
export type MapEngine = 'leaflet' | 'cesium'

/** 画布眼里的"一层"：工作台的 Layer 与分享页的只读层都满足这个形状。
 *
 * 这里刻意只要这么点：画布只关心"画什么、盖在哪、多透明"，服务的渲染参数、
 * 属性、路径都归别的组件。窄接口让只读页能直接把投影喂进来，不必先伪造一个 Layer。
 */
export interface CanvasLayer {
  id: string
  kind: ResourceKind | 'mosaic'
  visible: boolean
  opacity: number
  /** XYZ 瓦片模板（含 {z}/{x}/{y}）；矢量层不看这个 */
  tiles?: string
  /** 数据自己的经纬度范围 `[[south, west], [north, east]]` */
  bounds?: [[number, number], [number, number]] | null
  /** 矢量描边色（图层未自定义符号化时作为默认色） */
  color: string
  /** 矢量符号化覆盖：点形/线宽虚线/面填充都在这里 */
  vectorStyle?: VectorStyle
  feature: FeatureCollection | null
  /** 名字与来源：只用于归属标注和一个朝向数据的快捷缩放 */
  service: { name: string; source: string; path?: string | null }
  /** GEE 输出图层名：捕捉/提示里用来区分同一服务的多个子图层 */
  sublayerName?: string
}

/** 二维视角，也是当前 MapDoc 里 `MapViewDto` 的形状（`center` 为 `[lat, lng]`）。 */
export interface MapViewport {
  center: [number, number]
  zoom: number
}

/** `[[south, west], [north, east]]`，与现有 `/api/bounds` 契约一致。 */
export type MapBounds = [[number, number], [number, number]]

/** 选中的要素：草稿用 draftId，已发布图层用 layerId + 要素下标 */
export interface FeatureRef {
  layerId: string
  index: number
  draftId?: string
}

export interface SelectedFeature extends FeatureRef {
  properties: Record<string, unknown>
  geometry: GeoJsonGeometry
}

/** 地图上的编辑态：适配器只读这些值来决定画什么、点击归谁 */
export interface EditorState {
  tool: EditTool
  /** 未保存草稿（点/线/面混在一个草稿层里） */
  draft: FeatureCollection
  selected: FeatureRef | null
  snap: boolean
  draftStyle: VectorStyle
  /** 空间查询的拾取结果，任务完成后留在地图上给个视觉锚点 */
  queryPoint?: [number, number] | null   // [lat, lng]
  queryRect?: MapBounds | null
  /** 空间查询命中的要素：在查询面板/结果关闭后仍可在地图上高亮 */
  highlight?: FeatureCollection | null
}

export interface EditorCallbacks {
  /** 一次绘制完成（点单击 / 线、面双击或 Enter） */
  onDraw: (geometry: GeoJsonGeometry) => void
  /** 选择工具点中要素；点空白为 null */
  onSelect: (pick: SelectedFeature | null) => void
  onQueryPoint: (latlng: [number, number]) => void
  onQueryBox: (bounds: MapBounds) => void
  /** 画到一半或无草图时按 Esc：让上层决定切回漫游 */
  onEscape: () => void
}

/** 给外壳用的最小控制句柄：缩放按钮只依赖这两个动作，编辑面板另用 getBounds */
export interface MapHandle {
  in: () => void
  out: () => void
  getBounds?: () => MapBounds | null
}

/** 底图瓦片在探活事件里的保留 id（底图不进 layers 数组，单独用一个不会撞的键）。 */
export const BASE_TILE_ID = '__base__'
/** 三维地形瓦片在探活事件里的保留 id（地形是独立于图层的 DEM 服务）。 */
export const TERRAIN_TILE_ID = '__terrain__'

/** 三维地形来源：layer.json 地址 + 给人看的名字（探活提示/重试按它解释）。 */
export interface TerrainSource {
  name: string
  url: string
}

/** 单个瓦片加载失败 / 成功：适配器只报"哪一层、哪张图出了事"，原因由外壳再确认。 */
export interface TileEvent {
  id: string
  status: 'error' | 'ok' | 'reset'
  /** 失败的瓦片地址（已展开 z/x/y），用来回查后端错误说明 */
  url?: string
}

/** 地图外壳展示的一层瓦片故障：列表行标 + 顶部提示条共用。 */
export interface TileIssue {
  id: string
  name: string
  message: string
  /** 正在回查 HTTP 状态 / 后端的 detail，暂用兜底文案 */
  pending?: boolean
}

/**
 * 地图引擎适配器。所有方法都讲画布语义；具体引擎的实例、图层集合、事件
 * 都封在实现里，不往 shell 漏。
 */
export interface MapAdapter {
  mount(host: HTMLElement, opts?: { view?: MapViewport | null }): void | Promise<void>
  destroy(): void
  setBase(base: BaseMap | null): void
  setLayers(layers: CanvasLayer[]): void
  setView(view: MapViewport, opts?: { animate?: boolean }): void
  getView(): MapViewport
  fitBounds(bounds: MapBounds, opts?: { padding?: number }): void
  /** 当前视野范围 `[[south, west], [north, east]]`；3D 没有 2D 等价范围时返回 null */
  getBounds(): MapBounds | null
  zoomBy(delta: 1 | -1): void
  resize(): void
  onView(cb: (view: MapViewport) => void): () => void
  /** 瓦片探活：tileerror / tileload（Cesium 只有 errorEvent）往上报，外壳据此提示 */
  onTileEvent(cb: (event: TileEvent) => void): () => void
  /** 让指定层（或全部层）的瓦片重新请求一遍：服务恢复后不用刷新整页 */
  retryTiles?(id?: string): void
  /** 三维地形：传 layer.json 地址启用，null 回到椭球默认地形。2D 不实现 */
  setTerrain?(url: string | null): void
  /** 编辑态同步：2D Leaflet 实现；3D Cesium 没有这一路。传 null 退出编辑态 */
  setEditor?(state: EditorState | null, cb?: EditorCallbacks): void
}