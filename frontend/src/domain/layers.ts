import type { Layer } from '../contract/types'

/**
 * 图层叠放规则：颜色轮转、插入位、重排、挪位。
 *
 * 全是纯函数，不碰 React 也不碰网络——App 只负责把结果塞回状态。
 */

/** 图层配色：按加入顺序轮转，同一层重画还是同一个颜色。 */
export const LAYER_COLORS = ['#17a06d', '#e8590c', '#7048e8', '#c2255c', '#0c8599', '#a16207']

/** 新层一律排在最后（最上方）；同一服务再加 = 原位置刷新，显隐/透明度/颜色都留着。 */
export function upsertLayer(current: Layer[], layer: Layer): Layer[] {
  const index = current.findIndex((item) => item.id === layer.id)
  if (index < 0) {
    const used = new Set(current.map((item) => item.color))
    const color = LAYER_COLORS.find((item) => !used.has(item))
      ?? LAYER_COLORS[current.length % LAYER_COLORS.length]
    return [...current, { ...layer, color }]
  }
  const next = current.slice()
  next[index] = {
    ...layer,
    color: current[index].color,
    visible: current[index].visible,
    opacity: current[index].opacity,
    legendVisible: current[index].legendVisible,
  }
  return next
}

/** 这一层在这张图上出不出图例：图层上单独开/关过听图层的，没写过才继承服务默认 */
export function legendVisibleOf(layer: Layer): boolean {
  return layer.legendVisible ?? !!layer.service.legend?.visible
}

/** 拖拽结果是"上层在前"的 id 表，这里翻回叠放顺序（0 在最下）。 */
export function reorderLayers(current: Layer[], idsTopFirst: string[]): Layer[] {
  const byId = new Map(current.map((item) => [item.id, item]))
  const next = idsTopFirst
    .map((id) => byId.get(id))
    .filter((item): item is Layer => Boolean(item))
    .reverse()
  return next.length === current.length ? next : current
}

/** 上移/下移一格：越界就原样返回。 */
export function moveLayer(current: Layer[], id: string, delta: number): Layer[] {
  const from = current.findIndex((item) => item.id === id)
  const to = from + delta
  if (from < 0 || to < 0 || to >= current.length) return current
  const next = current.slice()
  const [moving] = next.splice(from, 1)
  next.splice(to, 0, moving)
  return next
}

/** 图层在列表里的显示名：普通层就是服务名；GEE 多图层服务是「服务名 · 输出图层名」 */
export function layerTitle(layer: Layer): string {
  return layer.sublayerName && layer.sublayerName !== layer.service.name
    ? `${layer.service.name} · ${layer.sublayerName}`
    : layer.service.name
}

/** 服务被删后，只留下还活着的图层（按服务 id 判定，GEE 的多个子图层一起算）。 */
export function keepLayers(current: Layer[], alive: Set<string>): Layer[] {
  return current.filter((layer) => alive.has(layer.service.id))
}

/** 外部瓦片层叫什么：域名就够认人了，认不出就退回原串。 */
export function labelOfUrl(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '') || '外部瓦片'
  } catch {
    return url.replace(/^https?:\/\//, '').slice(0, 24) || '外部瓦片'
  }
}
