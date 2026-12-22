import { useState } from 'react'
import type { Layer } from '../../contract/types'
import {
  keepLayers, moveLayer, reorderLayers, upsertLayer,
} from '../../domain/layers'

/**
 * 图层列表 + 当前选中层。所有改动都过 domain 的纯函数，这里只包状态。
 *
 * 图层没有自己的名字：名字在服务上，所以改名走服务接口（在 App 里串）。
 */
export function useLayers() {
  const [layers, setLayers] = useState<Layer[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)

  const add = (layer: Layer) => {
    setLayers((current) => upsertLayer(current, layer))
    setActiveId(layer.id)
  }

  const toggle = (id: string) => setLayers((current) =>
    current.map((item) => (item.id === id ? { ...item, visible: !item.visible } : item)))

  const setOpacity = (id: string, opacity: number) => setLayers((current) =>
    current.map((item) => (item.id === id ? { ...item, opacity } : item)))

  const move = (id: string, delta: number) => setLayers((current) => moveLayer(current, id, delta))

  const reorder = (idsTopFirst: string[]) => setLayers((current) =>
    reorderLayers(current, idsTopFirst))

  /** 服务表变了之后收口：只留还活着的层，选中态若指着被删的层就清空 */
  const keep = (aliveIds: Iterable<string>) => {
    const alive = new Set(aliveIds)
    const aliveLayerIds = new Set(
      layers.filter((layer) => alive.has(layer.service.id)).map((layer) => layer.id))
    setLayers((current) => keepLayers(current, alive))
    setActiveId((current) => (current && !aliveLayerIds.has(current) ? null : current))
  }

  const remove = (id: string) => {
    setLayers((current) => current.filter((item) => item.id !== id))
    setActiveId((current) => (current === id ? null : current))
  }

  /** 删服务时把它名下的图层一起摘掉（GEE 服务可能占多个子图层） */
  const removeByService = (serviceId: string) => {
    setLayers((current) => current.filter((item) => item.service.id !== serviceId))
    setActiveId((current) => (
      current && (current === serviceId || current.startsWith(`${serviceId}:`)) ? null : current))
  }

  const clear = () => {
    setLayers([])
    setActiveId(null)
  }

  /** 服务表更新后，把图上的那一层换成新对象（瓦片地址、图例都跟着换） */
  const patch = (id: string, change: (layer: Layer) => Layer) => setLayers((current) =>
    current.map((item) => (item.id === id ? change(item) : item)))

  return {
    layers, setLayers, activeId, setActiveId,
    add, toggle, setOpacity, move, reorder, keep, remove, removeByService, clear, patch,
  }
}
