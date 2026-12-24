/** 工作台的"当前这张地图"：文档 + 草稿 + 保存。
 *
 * 这一步是工程化的前提：以前工作台只有一个隐式的当前图（localStorage 里记个 id），
 * 图层压根不在文档里，也没有"先改后存"。现在按插件的做法统一：
 *
 * - **打开**一张图 = 把文档铺到工作台上（层、相机、底图、图），此后改动只落在草稿里；
 * - **新建** = 一张空草稿，不建文档——存下来才该在列表里占一行；
 * - **保存**是唯一的写入口，一次把名字、层、相机、底图、图、排版写进去。
 *
 * 工程化第二步之后，"当前这张"还有了**地址**：`/map/{id}`（草稿是 `/map/draft`）。
 * 地址是这一页的真源——刷新回来还是那张图，粘给别人也还是那张图；localStorage 只
 * 用来记"上次离开时看的是哪张"，作为没有地址时的兜底。
 *
 * 这份 hook 只管"哪个 id、叫什么、有哪些图、存没存过"；层与相机是工作台自己的状态
 * （画布、图层管理器都在用），由外面传进来算指纹——两边各管一半，谁也不复制谁。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../../contract/api'
import type { ChartDto, Layer, MapDimension, MapDto, MapViewDto } from '../../contract/types'
import {
  ALL_BASEMAPS, defaultMapName, emptyDraft, fingerprint, NEW_NAME, refsOf, shareOf, type Draft,
} from './mapdoc'

const KEY = 'mgis.currentMap'
/** 老版本"工作区大屏"只记了一个 id，换到这一套时接着用它 */
const LEGACY_KEY = 'mgis.workspaceMap'
/** 地址里的"草稿"：一张还没存过的图也有自己的地址，刷新不会变成空白的新图 */
const DRAFT_ID = 'draft'
const IN_MAP_PAGE = /^\/map(\/|$)/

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

/** 地址里的那张图：`/map/abc` → 'abc'，`/map/draft` → 'draft'，别的页面 → null */
function fromUrl(): string | null {
  if (!IN_MAP_PAGE.test(window.location.pathname)) return null
  const rest = window.location.pathname.replace(/^\/map\/?/, '').split('/')[0]
  return rest ? decodeURIComponent(rest) : ''
}

/** 新草稿地址上带的维度：`/map/draft?dim=3d` → 3d，其余（含已保存的图）按 2d 起步 */
function draftDimensionFromUrl(): MapDimension {
  if (fromUrl() !== DRAFT_ID) return '2d'
  return new URLSearchParams(window.location.search).get('dim') === '3d' ? '3d' : '2d'
}

/** 换地址但不刷新：切换地图是页面内的事，不该整页重载 */
function toUrl(id: string | null, dimension: MapDimension = '2d') {
  if (!IN_MAP_PAGE.test(window.location.pathname)) return    // 插件页/分享页不掺和
  const want = id ? `/map/${id}` : (dimension === '3d' ? `/map/${DRAFT_ID}?dim=3d` : `/map/${DRAFT_ID}`)
  if (window.location.pathname + window.location.search === want) return
  window.history.replaceState(null, '', want)
}

interface Input {
  /** 图上现在的层（顺序 = 叠放顺序） */
  layers: Layer[]
  /** 相机：画布拖到哪儿就是哪儿 */
  view: MapViewDto
  /** 三维地图绑定的地形服务（本地单波段 DEM）；null = 不启用 */
  terrain: string | null
  basemap: string | null
  /** 挂在这张图上的底图（一组引用；`basemap` 是其中正在显示的那一张） */
  basemaps: string[]
  /** 这张图自己的分享排版（控件开关与角位）。工作区窗格/侧栏是界面偏好，不在这里 */
  layout: Draft['layout']
  /** 把一份文档铺到工作台上；返回的 Promise 完成前不算"有改动" */
  onOpen: (doc: MapDto) => Promise<void> | void
  /** 新草稿：清空层、回到默认相机。维度决定默认名与初始视野 */
  onNew: (dimension: MapDimension) => void
}

export interface MapDoc {
  maps: MapDto[]
  /** null = 还没存过的新草稿 */
  id: string | null
  name: string
  /** 创建时选定的地图维度（2d / 3d），打开后只读 */
  dimension: MapDimension
  /** 首次定位完成（读列表 / 打开目标地图 / 建草稿）后才算就绪：
   *  画布等它再挂载，免得打开已存的 3D 图时先闪一下 2D 引擎 */
  ready: boolean
  charts: ChartDto[]
  /** 挂在图上的表（表服务 id，图上数据的「表」） */
  tables: string[]
  draft: Draft
  dirty: boolean
  loading: boolean
  saving: boolean
  error: string | null
  setName: (name: string) => void
  setCharts: (next: ChartDto[] | ((current: ChartDto[]) => ChartDto[])) => void
  setTables: (next: string[] | ((current: string[]) => string[])) => void
  open: (id: string) => Promise<void>
  /** 按文件打开（`*.mapjson`）：认下来之后与 `open(id)` 同一套 */
  openPath: (path: string) => Promise<void>
  newDraft: (dimension?: MapDimension) => void
  save: (name?: string) => Promise<MapDto | null>
  remove: (id: string) => Promise<void>
  reload: () => Promise<MapDto[]>
}

export function useMapDoc(input: Input): MapDoc {
  const { layers, view, terrain, basemap, basemaps, layout } = input
  const share = layout.share
  const [maps, setMaps] = useState<MapDto[]>([])
  const [id, setId] = useState<string | null>(null)
  const [name, setName] = useState(() => defaultMapName(draftDimensionFromUrl()))
  const [dimension, setDimension] = useState<MapDimension>(draftDimensionFromUrl)
  const [charts, setChartsState] = useState<ChartDto[]>([])
  const [tablesState, setTablesState] = useState<string[]>([])
  /** 文档 layout 里除分享排版以外的旧字段（layers/catalog）：打开时照着文档记，
   *  保存时原样带回。它们不是工作区偏好，不该被 prefs 覆盖 */
  const [restLayout, setRestLayout] = useState<{ layers: 'float'; catalog: 'sidebar' | 'dock' }>({
    layers: 'float', catalog: 'sidebar',
  })
  const [base, setBase] = useState<string | null>(null)
  const [switching, setSwitching] = useState(false)
  const [loading, setLoading] = useState(true)
  const [ready, setReady] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  /** onOpen 每渲染都是新的：读 ref，不让它变成依赖 */
  const openRef = useRef(input.onOpen)
  openRef.current = input.onOpen
  const newRef = useRef(input.onNew)
  newRef.current = input.onNew

  const draft = useMemo<Draft>(() => ({
    name, dimension, terrain, layers: refsOf(layers), tables: tablesState, view, basemap, basemaps, charts,
    layout: { share },
  }), [name, dimension, terrain, layers, tablesState, view, basemap, basemaps, charts, share])

  /** 有改动：还没存过的草稿只要"有内容"就算；存过的跟上次保存那一下比 */
  const live = fingerprint(draft)
  const seeded = id === null && layers.length === 0 && tablesState.length === 0
    && charts.length === 0 && terrain === null && name === defaultMapName(dimension)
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

  /** 把一份**已经拿到手**的文档铺到工作台上（打开和"按文件打开"共用这一步） */
  const adopt = useCallback(async (doc: MapDto) => {
    setSwitching(true)
    setError(null)
    setId(doc.id)
    setName(doc.name)
    setDimension(doc.dimension === '3d' ? '3d' : '2d')
    setChartsState(doc.charts ?? [])
    setTablesState(doc.tables ?? [])
    // 老文档里的 showcase 形态（展示区）已经不存在——折回 float / sidebar 收着，保存时原样带回
    setRestLayout({
      layers: 'float',
      catalog: doc.layout?.catalog === 'dock' ? 'dock' : 'sidebar',
    })
    // 指纹按文档自己算：铺到工作台上的结果应当与它逐字相同。
    setBase(fingerprint({
      name: doc.name,
      dimension: doc.dimension === '3d' ? '3d' : '2d',
      terrain: doc.terrain ?? null,
      layers: doc.layers,
      tables: doc.tables ?? [],
      view: doc.view,
      basemap: doc.basemap,
      basemaps: doc.basemaps ?? ALL_BASEMAPS,
      charts: doc.charts ?? [],
      layout: { share: shareOf(doc.layout?.share) },
    }))
    remember(doc.id)
    toUrl(doc.id)
    try {
      await openRef.current(doc)
    } finally {
      setSwitching(false)
    }
    }, [])

  /** 打开一张：先认列表里的文档，再把它铺到工作台（层是异步取的，等它铺完再算干净） */
  const newDraft = useCallback((nextDimension: MapDimension = '2d') => {
    const dim = nextDimension === '3d' ? '3d' : '2d'
    setId(null)
    setName(defaultMapName(dim))
    setDimension(dim)
    setChartsState([])
    setTablesState([])
    setRestLayout({ layers: 'float', catalog: 'sidebar' })
    setBase(null)
    remember(null)
    toUrl(null, dim)
    newRef.current(dim)
  }, [])

  /** 打开一张：先认列表里的文档，再把它铺到工作台（层是异步取的，等它铺完再算干净） */
  const open = useCallback(async (target: string) => {
    const list = maps.length ? maps : await reload()
    const doc = list.find((item) => item.id === target)
    if (!doc) {
      newDraft('2d')
      return
    }
    await adopt(doc)
  }, [adopt, maps, newDraft, reload])

  /** 按文件打开：服务端认下这份工程文件（文件里的 id 为准），再走同一条路。
   *  这样"目录里点开一个 *.mapjson"和"最近工程里点一张"是同一件事。
   *  打不开（文件没了、不是工程文件）只说一声，不把当前这张图换掉。 */
  const openPath = useCallback(async (path: string) => {
    try {
      const doc = await api.mapOpen(path)
      setMaps((current) => [doc, ...current.filter((item) => item.id !== doc.id)])
      await adopt(doc)
    } catch (err) {
      setError((err as Error).message)
    }
  }, [adopt])

  /** 第一次进来：地址里写的是哪张就看哪张；地址只说 `/map`（或没有）才回退到"上次那张" */
  const booted = useRef(false)
  useEffect(() => {
    if (booted.current) return
    booted.current = true
    const wanted = fromUrl()
    const key = wanted === DRAFT_ID ? null : (wanted || readKey())
    void reload().then(async (list) => {
      try {
        if (wanted === DRAFT_ID) {
          newDraft(draftDimensionFromUrl())
          return
        }
        const target = key ? list.find((item) => item.id === key) : undefined
        if (target) await adopt(target)
        else newDraft('2d')
      } finally {
        setReady(true)
      }
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const save = useCallback(async (nextName?: string): Promise<MapDto | null> => {
    const name2 = (nextName ?? name).trim() || defaultMapName(dimension)
    setSaving(true)
    setError(null)
    try {
      const layoutBody = { ...restLayout, share }
      const body = {
        name: name2,
        dimension,
        terrain,
        layers: refsOf(layers),
        tables: tablesState,
        view,
        basemap,
        basemaps,
        charts,
        layout: layoutBody,
      }
      const doc = id ? await api.mapUpdate(id, body) : await api.mapCreate(body)
      setId(doc.id)
      setName(doc.name)
      remember(doc.id)
      toUrl(doc.id)                 // 草稿存下来就有地址了：刷新不会退回一张空的
      // 存下来那一刻的样子：用发出去的那一份算，不用回包——回包可能补了默认值
      setBase(fingerprint({
        ...body, layout: { share }, name: doc.name, charts: doc.charts ?? charts,
      }))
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
  }, [basemap, basemaps, charts, dimension, id, layers, name, restLayout, share, tablesState, terrain, view])

  const remove = useCallback(async (target: string) => {
    await api.mapDelete(target)
    setMaps((current) => current.filter((item) => item.id !== target))
    if (target === id) newDraft()
  }, [id, newDraft])

  const setCharts = useCallback((next: ChartDto[] | ((current: ChartDto[]) => ChartDto[])) => {
    setChartsState((current) => (typeof next === 'function' ? next(current) : next))
  }, [])

  const setTables = useCallback((next: string[] | ((current: string[]) => string[])) => {
    setTablesState((current) => (typeof next === 'function' ? next(current) : next))
  }, [])

  return {
    maps, id, name, dimension, ready, charts, tables: tablesState, draft, dirty, loading, saving, error,
    setName, setCharts, setTables, open, openPath, newDraft, save, remove, reload,
  }
}

/** 新草稿的起点：调用方拿它决定"新建时画布落到哪" */
export { emptyDraft, NEW_NAME }