/** 地图适配层的公共类型：这里只谈画布语义，不暴露 Leaflet / Cesium 对象。 */
import type { BaseMap } from '../../domain/basemap'
import type { FeatureCollection, ResourceKind } from '../../contract/types'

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
  /** 矢量描边色 */
  color: string
  feature: FeatureCollection | null
  /** 名字与来源：只用于归属标注和一个朝向数据的快捷缩放 */
  service: { name: string; source: string; path?: string | null }
}

/** 二维视角，也是当前 MapDoc 里 `MapViewDto` 的形状（`center` 为 `[lat, lng]`）。 */
export interface MapViewport {
  center: [number, number]
  zoom: number
}

/** `[[south, west], [north, east]]`，与现有 `/api/bounds` 契约一致。 */
export type MapBounds = [[number, number], [number, number]]

/** 给外壳用的最小控制句柄：缩放按钮只依赖这两个动作。 */
export interface MapHandle {
  in: () => void
  out: () => void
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
  zoomBy(delta: 1 | -1): void
  resize(): void
  onView(cb: (view: MapViewport) => void): () => void
}