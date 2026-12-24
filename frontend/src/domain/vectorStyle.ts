/** 矢量符号化的默认样式与颜色工具：图层只存一份可选覆盖，没设就按图层颜色生成。 */
import type { VectorStyle } from '../contract/types'

export const DEFAULT_DRAFT_COLOR = '#2f6fed'

export function defaultVectorStyle(color: string): VectorStyle {
  return {
    point: { shape: 'circle', size: 8, color, fill: color, opacity: 0.95 },
    line: { color, width: 2, dash: 'solid', opacity: 1, raised3d: false },
    polygon: { color, fill: color, width: 1.6, opacity: 1, fillOpacity: 0.25 },
  }
}

/** 兼容旧服务/旧地图里存的样式：缺 raised3d 的按贴地线算，不让新字段变成 undefined。 */
export function styleOfLayer(layer: { color: string; vectorStyle?: VectorStyle }): VectorStyle {
  const base = defaultVectorStyle(layer.color)
  if (!layer.vectorStyle) return base
  return {
    point: { ...base.point, ...layer.vectorStyle.point },
    line: { ...base.line, ...layer.vectorStyle.line, raised3d: layer.vectorStyle.line?.raised3d === true },
    polygon: { ...base.polygon, ...layer.vectorStyle.polygon },
  }
}

export const POINT_SHAPES: { id: VectorStyle['point']['shape']; label: string }[] = [
  { id: 'circle', label: '圆点' },
  { id: 'square', label: '方块' },
  { id: 'triangle', label: '三角' },
  { id: 'diamond', label: '菱形' },
]

export const LINE_DASHES: { id: VectorStyle['line']['dash']; label: string }[] = [
  { id: 'solid', label: '实线' },
  { id: 'dashed', label: '虚线' },
  { id: 'dotted', label: '点线' },
]

export const DASH_ARRAY: Record<VectorStyle['line']['dash'], string | undefined> = {
  solid: undefined,
  dashed: '8 6',
  dotted: '2 6',
}