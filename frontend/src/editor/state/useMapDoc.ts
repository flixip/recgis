/** 工作台的"当前这张地图"：文档 + 草稿 + 保存。
 *
 * 这一步是工程化的前提：以前工作台只有一个隐式的当前图（localStorage 里记个 id），
 * 图层压根不在文档里，也没有"先改后存"。现在按插件的做法统一：
 *
 * - **打开**一张图 = 把文档铺到工作台上（层、相机、底图、图），此后改动只落在草稿里；
 * - **新建** = 一张空草稿，不建文档——存下来才该在列表里占一行；
 * - **保存**是唯一的写入口，一次把名字、层、相机、底图、图、排版写进去。
 *
 * 这份 hook 只管"哪个 id、叫什么、有哪些图、存没存过"；层与相机是工作台自己的状态
 * （画布、图层管理器都在用），由外面传进来算指纹——两边各管一半，谁也不复制谁。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../../contract/api'
import type { ChartDto, Layer, MapDto, MapViewDto } from '../../contract/types'
import {
  emptyDraft, fingerprint, NEW_NAME, refsOf, type Draft,
} from './mapdoc'

const KEY = 'mgis.currentMap'
/** 老版本"工作区大屏"只记了一个 id，换到这一套时接着用它 */
const LEGACY_KEY = 'mgis.workspaceMap'

function readKey(): string | null {
  try {
    return localStorage.getItem(KEY) ?? localStorage.getItem(LEGACY_KEY)
  } catch {
    return null      // 隐私模式里 localStorage 会抛，那就当没记住
  }
}

function remember(id: string | null) {
  try {
    if (id) localStorage.setItem(KEY, id)
    else localStorage.removeItem(KEY)
  } catch {
    // 记不住就记不住，本次会话仍然能用
  }
}

interface Input {
  /** 图上现在的层（顺序 = 叠放顺序） */
  layers: Layer[]
  /** 相机：画布拖到哪儿就是哪儿 */
  view: MapViewDto
  basemap: string | null
  /** 排版跟着界面偏好走，随保存一起写进去（分享页照这一份排） */
  layout: Draft['layout']
  /** 把一份文档铺到工作台上；返回的 Promise 完成前不算"有改动" */
  onOpen: (doc: MapDto) => Promise<void> | void
  /** 新草稿：清空层、回到默认相机 */
  onNew: () => void
}

export interface MapDoc {
  maps: MapDto[]
  /** null = 还没存过的新草稿 */
  id: string | null
  name: string
  charts: ChartDto[]
  draft: Draft
  dirty: boolean
  loading: boolean
  saving: boolean
  error: string | null
  setName: (name: string) => void
  setCharts: (next: ChartDto[] | ((current: ChartDto[]) => ChartDto[])) => void
  open: (id: string) => Promise<void>
  newDraft: () => void
  save: (name?: string) => Promise<MapDto | null>
  remove: (id: string) => Promise<void>
  reload: () => Promise<MapDto[]>
}

export function useMapDoc(input: Input): MapDoc {
  const { layers, view, basemap, layout } = input
  const [maps, setMaps] = useState<MapDto[]>([])
  const [id, setId] = useState<string | null>(null)
  const [name, setName] = useState(NEW_NAME)
  const [charts, setChartsState] = useState<ChartDto[]>([])
  const [base, setBase] = useState<string | null>(null)
  const [switching, setSwitching] = useState(false)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  /** onOpen 每渲染都是新的：读 ref，不让它变成依赖 */
  const openRef = useRef(input.onOpen)
  openRef.current = input.onOpen
  const newRef = useRef(input.onNew)
  newRef.current = input.onNew

  const draft = useMemo<Draft>(() => ({
    name, layers: refsOf(layers), view, basemap, charts, layout,
  }), [name, layers, view, basemap, charts, layout])

  /** 有改动：还没存过的草稿只要"有内容"就算；存过的跟上次保存那一下比 */
  const live = fingerprint(draft)
  const seeded = id === null && layers.length === 0 && charts.length === 0 && name === NEW_NAME
  const dirty = !switching && (base === null ? !seeded : live !== base)

  const reload = useCallback(async () => {
    try {
      const { maps: list } = await api.maps()
      setMaps(list)
      setError(null)
      return list
    } catch (err) {
      setError((err as Error).message)
      return []
    } finally {
      setLoading(false)
    }
  }, [])

  /** 打开一张：先认列表里的文档，再把它铺到工作台（层是异步取的，等它铺完再算干净） */
  const open = useCallback(async (target: string) => {
    const list = maps.length ? maps : await reload()
    const doc = list.find((item) => item.id === target)
    if (!doc) {
      remember(null)
      return
    }
    setSwitching(true)
    setError(null)
    setId(doc.id)
    setName(doc.name)
    setChartsState(doc.charts ?? [])
    // 指纹按文档自己算：铺到工作台上的结果应当与它逐字相同
    setBase(fingerprint({
      name: doc.name,
      layers: doc.layers,
      view: doc.view,
      basemap: doc.basemap,
      charts: doc.charts ?? [],
      layout: doc.layout ?? layout,
    }))
    remember(doc.id)
    try {
      await openRef.current(doc)
    } finally {
      setSwitching(false)
    }
    // layout 故意不进依赖：换偏好不该把"有没有改动"翻一遍
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [maps, reload])

  const newDraft = useCallback(() => {
    setId(null)
    setName(NEW_NAME)
    setChartsState([])
    setBase(null)
    remember(null)
    newRef.current()
  }, [])

  /** 第一次进来：接着上次那张；没记住/被删了就留一张空草稿 */
  const booted = useRef(false)
  useEffect(() => {
    if (booted.current) return
    booted.current = true
    const key = readKey()
    void reload().then((list) => {
      if (key && list.some((item) => item.id === key)) void open(key)
      else { remember(null); newRef.current() }
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const save = useCallback(async (nextName?: string): Promise<MapDto | null> => {
    const name2 = (nextName ?? name).trim() || NEW_NAME
    setSaving(true)
    setError(null)
    try {
      const body = {
        name: name2,
        layers: refsOf(layers),
        view,
        basemap,
        charts,
        layout,
      }
      const doc = id ? await api.mapUpdate(id, body) : await api.mapCreate(body)
      setId(doc.id)
      setName(doc.name)
      remember(doc.id)
      // 存下来那一刻的样子：用发出去的那一份算，不用回包——回包可能补了默认值
      setBase(fingerprint({ ...body, name: doc.name, charts: doc.charts ?? charts }))
      setMaps((current) => {
        const rest = current.filter((item) => item.id !== doc.id)
        return [doc, ...rest]
      })
      return doc
    } catch (err) {
      setError((err as Error).message)
      return null
    } finally {
      setSaving(false)
    }
  }, [basemap, charts, id, layout, layers, name, view])

  const remove = useCallback(async (target: string) => {
    await api.mapDelete(target)
    setMaps((current) => current.filter((item) => item.id !== target))
    if (target === id) newDraft()
  }, [id, newDraft])

  const setCharts = useCallback((next: ChartDto[] | ((current: ChartDto[]) => ChartDto[])) => {
    setChartsState((current) => (typeof next === 'function' ? next(current) : next))
  }, [])

  return {
    maps, id, name, charts, draft, dirty, loading, saving, error,
    setName, setCharts, open, newDraft, save, remove, reload,
  }
}

/** 新草稿的起点：调用方拿它决定"新建时画布落到哪" */
export { emptyDraft, NEW_NAME }