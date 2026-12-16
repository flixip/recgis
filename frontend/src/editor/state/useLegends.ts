import { useState } from 'react'
import type { Layer } from '../../contract/types'

interface Input {
  /** 改一层的屏幕状态（草稿），不落盘 */
  patch: (id: string, change: (layer: Layer) => Layer) => void
  notify: (notice: { kind: 'ok' | 'error'; text: string }) => void
}

/**
 * 图例区：哪些层出图例、空着时那张 + 的浮层开关。
 *
 * 图例显隐是「这张图上的这一层」的选择，只改草稿里的层（layer.legendVisible）——
 * 不动服务配置、不升 rev、不写别的图；保存时随 layers 一起落进文档。
 */
export function useLegends({ patch, notify }: Input) {
  const [pickOpen, setPickOpen] = useState(false)

  const add = (layer: Layer) => {
    patch(layer.id, (item) => ({ ...item, legendVisible: true }))
    setPickOpen(false)
    notify({ kind: 'ok', text: `已把「${layer.service.name}」的图例加进图例区` })
  }

  const remove = (layer: Layer) => {
    patch(layer.id, (item) => ({ ...item, legendVisible: false }))
    notify({ kind: 'ok', text: `已把「${layer.service.name}」的图例从图例区撤掉` })
  }

  return { pickOpen, setPickOpen, add, remove }
}