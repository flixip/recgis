/** 地图维度 → 渲染引擎：2d 走 Leaflet，3d 走 Cesium。
 *
 * 维度是工程创建时选定的文档属性，不在项目内切换；画布只认引擎。
 */
import type { MapDimension } from '../../contract/types'
import type { MapEngine } from './types'

export function mapEngineOf(dimension?: MapDimension | null): MapEngine {
  return dimension === '3d' ? 'cesium' : 'leaflet'
}