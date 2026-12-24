/** 侧栏里"点开一个东西"的统一描述。
 *
 * 三屏（catalog / 属性面板 / 地图）共用一个栈：任何详情都糊满整块侧栏，
 * 左上角一个返回。窄栏里不叠浮层——叠两层就没有退路了。
 */
import type { ResourceDto, ResourceKind } from '../../contract/types'

export type Target =
  | { kind: 'root'; path: string }
  | { kind: 'file'; resource: ResourceDto }
  | { kind: 'service'; id: string }

export const KIND_LABEL: Record<ResourceKind, string> = {
  raster: '栅', vector: '矢', mosaic: '镶', table: '表', map: '工程', terrain: '地形',
}

/** 小标签的颜色分档：五种资源各一档，别让它们长得一样 */
export const KIND_TONE: Record<ResourceKind, string> = {
  raster: 'raster', vector: 'vector', mosaic: 'mosaic', table: 'table', map: 'map', terrain: 'terrain',
}

/** 属性面板的三个页签：栅格没有属性表，就别给它一个空页签 */
export type PropTab = 'general' | 'attrs' | 'visual'

export function tabsFor(kind: ResourceKind | 'root'): PropTab[] {
  if (kind === 'root') return ['general']
  if (kind === 'raster' || kind === 'mosaic') return ['general', 'visual']
  return ['general', 'attrs', 'visual']
}

export const TAB_LABEL: Record<PropTab, string> = {
  general: 'general', attrs: '属性表', visual: '可视化',
}

/** 服务名字里带 kind（'mosaic' 也在 ResourceKind 里），拿不到就当 muted */
export function toneOf(kind: string): string {
  return KIND_TONE[kind as ResourceKind] ?? 'muted'
}
