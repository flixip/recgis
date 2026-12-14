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
import { api } from '../../contract/api'
import type { ChartDto, ChartSlotDto, ChartSpecDto, MapDto, MapLayoutDto } from '../../contract/types'

const KEY = 'mgis.workspaceMap'
const NAME = '工作区大屏'

/** 布局偏好：跟着文档走，不只是一个屏幕的记性。
 *  分享页没有自己的排版口令，它照这一份排——发布者排成什么样，观看者就看到什么样。 */
const LAYOUT_DEFAULT: MapLayoutDto = { layers: 'float', catalog: 'sidebar' }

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

export function useWorkspace(layout: MapLayoutDto = LAYOUT_DEFAULT): Workspace {
  const [doc, setDoc] = useState<MapDto | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  /** 载体化：ensure 可能被并发调用（发布时连点两下），只建一张 */
  const pending = useRef<Promise<MapDto> | null>(null)
  /** 建文档那一刻要用的布局：读 ref，不用闭包里的旧值 */
  const layoutRef = useRef(layout)
  layoutRef.current = layout
  const layoutKey = `${layout.layers}/${layout.catalog}`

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

  /* 布局跟着文档走：偏好改了、文档还是老的那一版，就补一次 PATCH。
     分享出去看到的排版，就是这里写进去的这一份——分享页没有自己的默认。 */
  useEffect(() => {
    if (!doc) return
    const saved = doc.layout ?? LAYOUT_DEFAULT
    if (saved.layers === layout.layers && saved.catalog === layout.catalog) return
    let alive = true
    void api.mapUpdate(doc.id, { layout: layoutRef.current })
      .then((next) => { if (alive) setDoc(next) })
      .catch(() => { /* 存不上就先按内存里的排，下次有写操作会再带上 */ })
    return () => { alive = false }
    // doc 与 layout 变一次就够了；写成功之后两边相等，这个 effect 不会再跑
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layoutKey, doc])

  const ensure = useCallback(async (): Promise<MapDto> => {
    if (doc) return doc
    if (pending.current) return pending.current
    const job = (async () => {
      const made = await api.mapCreate({
        name: NAME, layers: [], charts: [], layout: layoutRef.current,
      })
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
    const next = await api.mapUpdate(target.id, { charts, layout: layoutRef.current })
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
