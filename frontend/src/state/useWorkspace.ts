/** 工作区的那张"图"：图表挂在哪、下次打开还在不在。
 *
 * 为什么工作台也要有一张 doc：表服务发布完总得有个地方待着。
 * 它不依附图层、也不依附底图——doc 可以只有 charts、layers 空着，
 * 这就是"什么都没有也能发一张表"的那条路。
 *
 * 用 localStorage 记住这一张，就不必先做完整的多地图管理。
 * 这也不是"临时方案"：等以后换成工程化（多张图切换），换掉的只是这里的
 * "记住哪一个 id"，读写 doc 的那一套不用动。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '../contract/api'
import type { ChartDto, ChartSlotDto, ChartSpecDto, MapDto } from '../contract/types'

const KEY = 'mgis.workspaceMap'
const NAME = '工作区大屏'

interface Workspace {
  doc: MapDto | null
  /** 还在建/在读，界面先别急着画"空的" */
  loading: boolean
  error: string | null
  /** 没有 doc 就建一张空的（不挂图层，只用来放图） */
  ensure: () => Promise<MapDto>
  attach: (service: string, spec: ChartSpecDto, slot: ChartSlotDto) => Promise<void>
  detach: (chartId: string) => Promise<void>
  /** 图换了个位置：只改 slot，spec 原样 */
  move: (chartId: string, slot: ChartSlotDto) => Promise<void>
  refresh: () => Promise<void>
}

function readKey(): string | null {
  try {
    return localStorage.getItem(KEY)
  } catch {
    return null      // 隐私模式里 localStorage 会抛，那就当没记住
  }
}

export function useWorkspace(): Workspace {
  const [doc, setDoc] = useState<MapDto | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  /** 载体化：ensure 可能被并发调用（发布时连点两下），只建一张 */
  const pending = useRef<Promise<MapDto> | null>(null)

  const remember = (id: string) => {
    try {
      localStorage.setItem(KEY, id)
    } catch {
      // 记不住就记不住，本次会话仍然能用
    }
  }

  const drop = () => {
    try {
      localStorage.removeItem(KEY)
    } catch {
      // 同上
    }
  }

  const refresh = useCallback(async () => {
    const id = readKey()
    if (!id) {
      setDoc(null)
      setLoading(false)
      return
    }
    try {
      /* 没有"按 id 取一张"的路由，就从列表里挑。
         列表本来就要读一遍，多认一个 id 不费什么。 */
      const { maps } = await api.maps()
      const found = maps.find((item) => item.id === id) ?? null
      if (!found) drop()
      setDoc(found)
      setError(null)
    } catch {
      // 后端没起来 / 列表拉不动：先当没有，别把界面卡在 loading 上
      setDoc(null)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { void refresh() }, [refresh])

  const ensure = useCallback(async (): Promise<MapDto> => {
    if (doc) return doc
    if (pending.current) return pending.current
    const job = (async () => {
      const made = await api.mapCreate({ name: NAME, layers: [], charts: [] })
      remember(made.id)
      setDoc(made)
      return made
    })()
    pending.current = job
    try {
      return await job
    } finally {
      pending.current = null
    }
  }, [doc])

  const write = useCallback(async (charts: ChartDto[]) => {
    const target = await ensure()
    const next = await api.mapUpdate(target.id, { charts })
    setDoc(next)
    setError(null)
  }, [ensure])

  const attach = useCallback(async (service: string, spec: ChartSpecDto, slot: ChartSlotDto) => {
    const target = await ensure()
    const id = Math.random().toString(36).slice(2, 10)
    await write([...(target.charts ?? []), { id, service, spec, slot }])
  }, [ensure, write])

  const detach = useCallback(async (chartId: string) => {
    const target = await ensure()
    await write((target.charts ?? []).filter((chart) => chart.id !== chartId))
  }, [ensure, write])

  const move = useCallback(async (chartId: string, slot: ChartSlotDto) => {
    const target = await ensure()
    await write((target.charts ?? []).map((chart) => (
      chart.id === chartId ? { ...chart, slot } : chart)))
  }, [ensure, write])

  return { doc, loading, error, ensure, attach, detach, move, refresh }
}
