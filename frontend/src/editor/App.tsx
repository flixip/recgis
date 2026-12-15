import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { api } from '../contract/api'
import { BASEMAPS } from '../domain/basemap'
import { LAYER_COLORS } from '../domain/layers'
import { TABLE_LIMIT } from '../domain/table'
import { MapCanvas } from '../view/MapCanvas'
import { CornerStack } from './CornerStack'
import { ZoomPad } from '../view/ZoomPad'
import { AddDataDialog } from './AddDataDialog'
import { FolderPicker } from './FolderPicker'
import { LayerPane, LayerPanel } from './LayerPanel'
import { LegendBox } from './legend/LegendBox'
import { OperationDock } from './OperationDock'
import { Sidebar, NavBar, type CatalogTab } from './Sidebar'
import { Backstage } from './Backstage'
import { catalogCounts, FilesPanel, ServicesPanel, type CatalogProps } from './CatalogPanels'
import { CatalogButton } from './CatalogButton'
import { Showcase, ShowcaseBlock, ShowcaseEmpty } from '../view/Showcase'
import { ChartTile, ChartTiles } from './chart/ChartTile'
import { MapIcon, ShareIcon, ToolIcon, StackIcon } from '../view/icons'
import { PreferenceDialog } from './PreferenceDialog'
import { InfoDialog } from './info/InfoDialog'
import { ServiceDialog } from './info/ServiceDialog'
import { applyTheme, initialTheme, type Theme } from './state/theme'
import { useNotice } from './state/notice'
import { useCatalog } from './state/useCatalog'
import { useLayers } from './state/useLayers'
import { useMapDoc } from './state/useMapDoc'
import { ALL_BASEMAPS, HOME } from './state/mapdoc'
import { cornerAllowed, initialPrefs, resolveCorner, savePrefs, type Prefs, type QueueAxis } from './state/prefs'
import type { Corner, LayerForm, SideX } from './state/prefs'
import type {
  ChartSlotDto, ChartSpecDto, CogStateDto, Layer, MapDto, MapViewDto, RasterInfoDto, ResourceDto,
  ServiceDto, TableDto,
  TablePageDto, TableStateDto, VectorInfoDto,
} from '../contract/types'

/** 共享页是"另一套渲染"，只在点进去时才需要：按需拉，不跟工作台抢首屏字节 */
const SharePeek = lazy(() => import('./SharePeek').then((part) => ({ default: part.SharePeek })))

/** 哪个 prefs 字段记着"这件控件落在哪个角"：挪的时候要看它是从哪挪过来的 */
const SLOTS = [
  { slot: 'zoom', key: 'zoom' },
  { slot: 'layers', key: 'layers' },
  { slot: 'legends', key: 'legends' },
  { slot: 'catalog', key: 'catalogCorner' },
  { slot: 'dock', key: 'dockCorner' },
] as const

/** 服务的瓦片地址：外部服务直接用它的模板；本地服务走代理，rev 破缓存 */
const tilesOf = (service: ServiceDto) =>
  service.source === 'external' && service.url
    ? service.url
    : api.tileUrl(service.id, service.rev)

/**
 * 服务 → 一层。**只有这一处**知道"一层要准备什么数据"：入图（`onAddService`）
 * 和打开一张图（`hydrate`）都走它，两条路的层不会慢慢长成两个样子。
 *
 * 表格与失效服务抛错，由调用方决定怎么说——入图时是提示，hydrate 时是跳过。
 */
async function layerOf(service: ServiceDto): Promise<{ layer: Layer; note: string }> {
  if (service.kind === 'table') throw new Error('表不进地图')
  if (service.stale || (!service.path && service.source !== 'external')) {
    throw new Error('这个服务的真源不在了，先重新发布')
  }
  const bare: Layer = {
    id: service.id, service, kind: 'raster', visible: true, opacity: 1,
    spec: null, feature: null, tiles: '', color: LAYER_COLORS[0],
  }

  if (service.source === 'external') {
    return {
      layer: { ...bare, tiles: service.url ?? '' },
      note: `已加入外部服务：${service.name}`,
    }
  }

  if (service.kind === 'vector') {
    const dto = await api.vector(service.path as string)
    const { returned, truncated } = dto.features
    return {
      layer: { ...bare, kind: 'vector', feature: dto.features.geojson },
      note: truncated
        ? `已加入地图：只画了前 ${returned} 个要素（共 ${dto.state.features} 个）`
        : `已加入地图：${returned} 个要素（${dto.state.geometry ?? '未知几何'}）`,
    }
  }

  const spec = await api.serviceSpec(service.id)
  // 数据范围顺手拿一份：tileLayer 的 bounds 靠它挡掉视野里没数据的那几格
  const box = await api.bounds(service.path as string).then((r) => r.bounds).catch(() => null)
  return {
    layer: { ...bare, kind: service.kind, spec, tiles: tilesOf(service), bounds: box },
    note: spec.render_helper === 'recommend'
      ? `已加入服务：${service.name}（服务端推荐渲染）`
      : `已加入服务：${service.name}`,
  }
}

export function App() {
  const { notice, notify, clear: clearNotice } = useNotice()
  const { roots, space, view, services, setServices, refresh, refreshServices } = useCatalog(notify)
  const {
    layers, setLayers, activeId, setActiveId,
    add: addLayer, toggle, setOpacity, move, reorder, keep, remove: removeLayer, clear: clearLayers,
    patch: patchLayer,
  } = useLayers()
  /** 控件摆哪：dock 横竖、图层管理器与缩放按钮在哪个角。落 localStorage */
  const [prefs, setPrefs] = useState<Prefs>(initialPrefs)
  const [prefsOpen, setPrefsOpen] = useState(false)
  /** 相机：画布拖到哪儿就是哪儿，文档里存的就是它 */
  const [camera, setCamera] = useState<MapViewDto>(() => ({ ...HOME }))
  /** 让画布跳一次：打开一张图要落到它自己的相机上（同一台相机也可能要再跳） */
  const [jump, setJump] = useState<{ center: [number, number]; zoom: number; key: number } | null>(null)
  /** 底下那个「主图 | 共享页」：不是两套页面，是同一张图的两个视角。
   *  共享页就地铺满工作台，看的是**快照**（发出去人家看到的那一版） */
  const [mode, setMode] = useState<'map' | 'share'>('map')
  /** 打开工程：从磁盘挑一个 `.mapjson`（和地图侧栏「打开工程…」同一条路） */
  const [pickingMap, setPickingMap] = useState(false)
  /** 文件后台页：盖住整个工作台。地图不卸载（它得留着），只是渐隐在后面 */
  const [backstage, setBackstage] = useState(false)
  /** 底图是单选：null = 不要底图；换一张就换一张。它跟着文档走 */
  const [baseId, setBaseId] = useState<string | null>(null)
  /** 这张图上挂着哪几张底图（0..8）。底图是只读服务，所以它跟图层一样是"一组引用"，
   *  `baseId` 只是其中正在显示的那一张；叉掉一张 = 从这一组里去掉，服务本身还在「目录 → 服务」里 */
  const [basemapIds, setBasemapIds] = useState<string[]>(() => [...ALL_BASEMAPS])

  /** 把一份文档铺到工作台上：层要现取（spec / 要素 / 范围），所以是异步的。
   *  取不到的那一层先不画——服务面板里会显示"真源不在"，改完再打开一次。
   *
   *  直接进 `/map/{id}` 时目录可能还没读完服务表：那就现读一次，不然"图有 2 层、
   *  打开却是空的"——文档没坏，是查不到服务而已。 */
  const hydrate = useCallback(async (doc: MapDto) => {
    let known = new Map(services.map((service) => [service.id, service]))
    if (doc.layers.some((ref) => !known.has(ref.service))) {
      try {
        const { services: fresh } = await api.services()
        setServices(fresh)
        known = new Map(fresh.map((service) => [service.id, service]))
      } catch {
        // 读不到服务表就按手里这份来：能铺几层是几层
      }
    }
    const built: Layer[] = []
    for (const ref of doc.layers) {
      const service = known.get(ref.service)
      if (!service) continue
      try {
        const { layer } = await layerOf(service)
        built.push({
          ...layer,
          visible: ref.visible,
          opacity: ref.opacity,
          color: LAYER_COLORS[built.length % LAYER_COLORS.length],
        })
      } catch {
        // 真源不在了：这一层先空着，别让整张图打不开
      }
    }
    setLayers(built)
    setActiveId(null)
    setBaseId(doc.basemap ?? null)
    setBasemapIds(doc.basemaps ?? [...ALL_BASEMAPS])
    setCamera({ center: [doc.view.center[0], doc.view.center[1]], zoom: doc.view.zoom })
    setJump({
      center: [doc.view.center[0], doc.view.center[1]], zoom: doc.view.zoom, key: Date.now(),
    })
  }, [services])

  /** 新草稿：清空层、回到默认相机 */
  const resetTo = useCallback(() => {
    setLayers([])
    setActiveId(null)
    setBaseId(null)
    setBasemapIds([])
    setCamera({ center: [...HOME.center] as [number, number], zoom: HOME.zoom })
    setJump({ center: [...HOME.center] as [number, number], zoom: HOME.zoom, key: Date.now() })
  }, [])

  /** 当前这张图：文档 + 草稿 + 保存。层与相机是工作台自己的状态，传进去算指纹 */
  const doc = useMapDoc({
    layers,
    view: camera,
    basemap: baseId,
    basemaps: basemapIds,
    // 窗格（pane）是编辑器自己的摆法：分享页只有"展示区块 / 浮层 / 侧栏"几种，
    // 所以这边照最接近的记——图层记浮层、目录记侧栏
    layout: {
      layers: prefs.layersForm === 'showcase' ? 'showcase' : 'float',
      catalog: prefs.catalogForm === 'pane' ? 'sidebar' : prefs.catalogForm,
    },
    onOpen: hydrate,
    onNew: resetTo,
  })
  /** 两条展示区开合。收起时只剩一个小方块，和工作台其它角件一个语言 */
  /* 两条展示区：左边是主展示位（表服务默认落这里），所以默认开着；
     右边是副位，只在屏幕够宽时才占地方——浏览器窗口窄的时候两条一起开，
     中间那张图就没地方了 */
  const [leftOpen, setLeftOpen] = useState(false)
  const [rightOpen, setRightOpen] = useState(false)

  const [selected, setSelected] = useState<ResourceDto | null>(null)
  const [infoOpen, setInfoOpen] = useState(false)
  const [state, setState] = useState<CogStateDto | null>(null)
  const [rasterInfo, setRasterInfo] = useState<RasterInfoDto | null>(null)
  const [vectorInfo, setVectorInfo] = useState<VectorInfoDto | null>(null)
  const [table, setTable] = useState<TableDto | null>(null)
  /** 表资源（csv/xlsx）：结构与摘要 + 一页数据，与矢量属性表分开存——
   *  它们的列定义不是同一种东西（一个讲 dtype，一个讲 int/float/text） */
  const [tableState, setTableState] = useState<TableStateDto | null>(null)
  const [tablePage, setTablePage] = useState<TablePageDto | null>(null)
  const [tableBusy, setTableBusy] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [fit, setFit] = useState<{ id: string; key: number } | null>(null)
  const [picking, setPicking] = useState(false)
  /** 「添加数据」浮层：从这台机器上挑一个文件加进图里（工程走打开，数据走发布并上图） */
  const [addDataOpen, setAddDataOpen] = useState(false)
  /** 外面要「添加服务」那块：每按一次换一个数，功能区收到了就切到数据页并展开 */
  const [wantAddService, setWantAddService] = useState(0)
  const [serviceOpen, setServiceOpen] = useState<ServiceDto | null>(null)
  /** 目录区开着没有：默认开，收起后靠角上的目录把手再打开 */
  const [catalogOpen, setCatalogOpen] = useState(true)
  /** 目录看到哪一栏。提到这里是因为两个外壳（侧栏 / 浮层）和功能区的「数据 → 目录」
   *  都得是同一栏——各自记一份，切个形态就各说各的 */
  const [catalogTab, setCatalogTab] = useState<CatalogTab | null>('files')
  /** 「分析」页签点名要开哪个算子：给工具条一个"打开并选中它"的指令 */
  const [wantOp, setWantOp] = useState<{ op: string; key: number } | null>(null)
  const [theme, setTheme] = useState<Theme>(initialTheme)
  /** 窗格拖着时的临时宽度：拖动中只改渲染，松手才写偏好（每移一像素就落盘会卡） */
  const [dragW, setDragW] = useState<{ key: 'layers' | 'catalog'; width: number } | null>(null)
  /** 自己画的缩放按钮要摸到地图实例（Leaflet 的 zoomControl 关掉了） */
  const zoomApi = useRef<{ in: () => void; out: () => void } | null>(null)
  /** 工具条收起后的方块画在角队列里，展开时借它的矩形做起飞点 */
  const dockCube = useRef<HTMLButtonElement>(null)

  const updatePrefs = (patch: Partial<Prefs>) => setPrefs((current) => {
    let next: Prefs = { ...current, ...patch }
    // 控件换了角，顺手定它在角里顺着哪条线排：同一行左右挪 → 横着排；
    // 同一列上下挪 → 竖着排；斜着挪（对角）没有方向感，保持它原来的走法
    const moved = SLOTS.find(({ key }) => key in patch && patch[key] !== current[key])
    if (moved) {
      const from = current[moved.key]
      const to = next[moved.key]
      const axis: QueueAxis = from[0] === to[0] ? 'h' : from[1] === to[1] ? 'v' : current.queue[moved.slot]
      next = { ...next, queue: { ...next.queue, [moved.slot]: axis } }
    }
    // 轴或贴边变了，原来挑的收起角可能已经不合法，跟着挪到同侧
    if ('dockAxis' in patch || 'dockX' in patch || 'dockY' in patch) {
      next = { ...next, dockCorner: resolveCorner(next) }
    }
    savePrefs(next)
    return next
  })

  useEffect(() => { applyTheme(theme) }, [theme])
  const flipTheme = () => setTheme((value) => (value === 'dark' ? 'light' : 'dark'))

  /** 窗格宽度 + 那一条拖动缝：两个窗格共用这一套，只是 key 不同 */
  const paneSize = (key: 'layers' | 'catalog') => ({
    width: dragW?.key === key ? dragW.width : (key === 'layers' ? prefs.layersW : prefs.catalogW),
    onResize: (width: number) => setDragW({ key, width }),
    onResizeDone: (width: number) => {
      updatePrefs(key === 'layers' ? { layersW: width } : { catalogW: width })
      setDragW(null)
    },
  })

  const run = async (tag: string, action: () => Promise<void>) => {
    setBusy(tag)
    clearNotice()
    try {
      await action()
    } catch (error) {
      notify({ kind: 'error', text: (error as Error).message })
    } finally {
      setBusy(null)
    }
  }

  const onMount = (path: string) => run('mount', async () => {
    await api.mount(path)
    await refresh()
    notify({ kind: 'ok', text: `已连接 ${path}` })
  })

  const onPick = (path: string) => {
    setPicking(false)
    onMount(path)
  }

  const onUnmount = (path: string) => run('unmount', async () => {
    await api.unmount(path)
    await refresh()
  })

  /** 点一行 = 打开详情浮层；数据没回来时浮层自己显示"读取属性…" */
  const onSelect = (resource: ResourceDto) => {
    setInfoOpen(true)
    void run('inspect', async () => {
      setSelected(resource)
      setState(null)
      setRasterInfo(null)
      setVectorInfo(null)
      setTable(null)
      setTableState(null)
      setTablePage(null)
      if (resource.kind === 'table') {
        // 表没有坐标系也没有范围：一次拿结构与第一页，属性表页与它同一条端点
        const [made, page] = await Promise.all([
          api.tableState(resource.path), api.tablePage(resource.path, null, 0, TABLE_LIMIT),
        ])
        setTableState(made)
        setTablePage(page)
        return
      }
      if (resource.kind === 'vector') {
        const info = await api.vectorInfo(resource.path)
        setVectorInfo(info)
        setTable(await api.vectorTable(resource.path, info.layer, 0, TABLE_LIMIT))
        return
      }
      const [cog, info] = await Promise.all([
        api.inspect(resource.path), api.rasterInfo(resource.path),
      ])
      setState(cog)
      setRasterInfo(info)
    })
  }

  const closeInfo = () => setInfoOpen(false)

  /** 属性表翻页：只换表，不动选中态，失败也不清空当前页 */
  const onTablePage = async (offset: number) => {
    if (!selected) return
    setTableBusy(true)
    try {
      if (selected.kind === 'table') {
        setTablePage(await api.tablePage(selected.path, tableState?.sheet, offset, TABLE_LIMIT))
        return
      }
      if (!vectorInfo) return
      setTable(await api.vectorTable(selected.path, vectorInfo.layer, offset, TABLE_LIMIT))
    } catch (error) {
      notify({ kind: 'error', text: (error as Error).message })
    } finally {
      setTableBusy(false)
    }
  }

  /** 服务的瓦片地址：**层怎么造**见 `layerOf`，这里不再另写一份 */

  /** 刚发布出来的服务要立刻进列表：以前得手动刷新目录才看得见自己刚发的东西 */
  const register = (service: ServiceDto) => setServices((current) =>
    current.some((item) => item.id === service.id) ? current : [...current, service])

  /** 服务入图：层怎么准备全交给 `layerOf`，这里只管说一声 */
  const onAddService = (service: ServiceDto) => run('add', async () => {
    register(service)
    if (service.kind === 'table') {
      // 表不是地理数据：没有范围、没有瓦片，加不进地图。它不是失败，
      // 只是走另一条线——图表源，落点在展示区里挑。
      notify({ kind: 'ok', text: '表不进地图，去「可视化」页签里放成图' })
      return
    }
    const { layer, note } = await layerOf(service)
    addLayer(layer)
    setFit({ id: service.id, key: Date.now() })
    notify({ kind: 'ok', text: note })
  })

  /** 图也进草稿：attach / detach / 换落点都只改这一份，保存才写盘——和工作台的层
   *  同一个节奏。以前发布即写文档，等于"翻一眼就把别人的图改了"。 */
  const chartOps = {
    attach: async (service: string, spec: ChartSpecDto, slot: ChartSlotDto) => {
      const id = Math.random().toString(36).slice(2, 10)
      doc.setCharts((current) => [...current, { id, service, spec, slot }])
    },
    detach: async (id: string) => {
      doc.setCharts((current) => current.filter((chart) => chart.id !== id))
    },
    move: async (id: string, slot: ChartSlotDto) => {
      doc.setCharts((current) => current.map((chart) => (
        chart.id === id ? { ...chart, slot } : chart)))
    },
  }

  /** 发布真源为服务：栅格/矢量发布成功就顺手入图，省一次点击；
   *  表发布完直接放一张建议图到左侧展示区——它进不了地图，但有个默认去处，
   *  "发一个表"这件事到此就有结果，不用再连翻三个面板。 */
  const onPublish = (resource: ResourceDto) => run('publish', async () => {
    const service = await api.publish(resource.path)
    await refreshServices()
    setInfoOpen(false)
    if (service.kind === 'table') {
      register(service)
      const suggestion = await api.tableSuggest(service.path as string)
      if (!suggestion.by) {
        notify({ kind: 'ok', text: `已发布 ${service.name}；这张表没有能当维度的列，去「可视化」里挑` })
        return
      }
      chartOps.attach(service.id, {
        by: suggestion.by, measure: suggestion.measure, agg: suggestion.agg,
        series_by: null, kind: suggestion.kind, limit: suggestion.limit, title: '',
        aspect: 4 / 3,
      }, 'left')
      setLeftOpen(true)
      notify({ kind: 'ok', text: `已发布并放到左侧展示区：${service.name}` })
      return
    }
    await onAddService(service)
  })

  /** 粘一个 XYZ 模板 = 建一个外部服务（只读），不是直接塞一层 */
  const onPublishUrl = (url: string) => run('publish', async () => {
    const service = await api.publishUrl(url)
    await refreshServices()
    notify({ kind: 'ok', text: `已添加外部服务：${service.name}` })
  })

  /** 「添加数据」里挑中一个文件：工程就打开那张图；数据走"发布成服务 + 上图"。
   *  这条路径已经发过服务就直接用那一份——不然每加一次就升一版，服务表会脏 */
  const onAddFile = (path: string, kind: string) => {
    if (kind === 'map') { void doc.openPath(path); return }
    const norm = (value: string) => value.replace(/\\/g, '/')
    run('add-data', async () => {
      const known = services.find((item) => item.path && norm(item.path) === norm(path))
      if (known) {
        await onAddService(known)
        return
      }
      const service = await api.publish(path)
      await refreshServices()
      register(service)
      await onAddService(service)
    })
  }

  const onDeleteService = (service: ServiceDto) => {
    if (!window.confirm(`删除服务「${service.name}」？真源文件不会被删。`)) return
    run('service-delete', async () => {
      await api.deleteService(service.id)
      removeLayer(service.id)
      await refreshServices()
      notify({ kind: 'ok', text: `已删除服务：${service.name}` })
    })
  }

  /** 服务详情里改完渲染：服务表换成新对象，已在图上的那层换瓦片与图例 */
  const onServiceSaved = async (updated: ServiceDto) => {
    setServices((current) => current.map((item) => (item.id === updated.id ? updated : item)))
    setServiceOpen(updated)
    if (!layers.some((layer) => layer.id === updated.id)) return
    try {
      const spec = updated.source === 'external' ? null : await api.serviceSpec(updated.id)
      patchLayer(updated.id, (layer) => ({
        ...layer, service: updated, tiles: tilesOf(updated), spec: spec ?? layer.spec,
      }))
    } catch (error) {
      notify({ kind: 'error', text: (error as Error).message })
    }
  }

  /** 图层改名 = 改服务名（图层没有自己的名字，名字只在服务上） */
  const onRename = async (id: string, name: string) => {
    try {
      const service = await api.updateService(id, { name })
      setServices((current) => current.map((item) => (item.id === id ? service : item)))
      patchLayer(id, (layer) => ({ ...layer, service }))
    } catch (error) {
      notify({ kind: 'error', text: (error as Error).message })
    }
  }

  const onLocate = (id: string) => setFit({ id, key: Date.now() })

  const onConvert = (mode: 'auto' | 'external' | 'internal' | 'cog') => {
    if (!selected) return
    run('convert', async () => {
      const result = await api.convert(selected.path, mode)
      setState(await api.inspect(selected.path))
      await refresh()
      notify({
        kind: 'ok',
        text: result.created
          ? `${result.mode}：生成了 ${result.target.split(/[\\/]/).pop()}`
          : '已经有概览，什么都没动',
      })
    })
  }

  const onDelete = (resource: ResourceDto) => {
    if (!window.confirm(`删除 ${resource.name} 及其旁车（.ovr/.aux.xml 等）？\n指向它的服务也会一起删掉。`)) return
    run('delete', async () => {
      const result = await api.remove(resource.path)
      // 服务被级联删了：图层跟着下掉（手动挪文件不会走到这里，那种情况靠 stale）
      const { services: next } = await api.services()
      setServices(next)
      keep(next.map((item) => item.id))
      setSelected(null)
      setInfoOpen(false)
      setState(null)
      setRasterInfo(null)
      setVectorInfo(null)
      setTable(null)
      await refresh()
      const cascaded = result.services_removed?.length ?? 0
      notify({
        kind: 'ok',
        text: `删了 ${result.removed.length} 个文件，释放 ${(result.freed_bytes / 1024 ** 2).toFixed(2)} MB`
          + (cascaded > 0 ? `，连带 ${cascaded} 个服务` : ''),
      })
    })
  }

  const base = BASEMAPS.find((item) => item.id === baseId) ?? null
  /** 选一张底图：挂上它并切过去。已经挂着的那张就只切，不重复加。
   *  图层管理器里的底图行、目录「服务」里的底图行，走的都是这一条 */
  const chooseBase = (id: string | null) => {
    setBaseId(id)
    if (id) setBasemapIds((current) => (current.includes(id) ? current : [...current, id]))
  }
  /** 叉掉一张底图 = 从这张图的底图组里去掉（服务本身不删，还在「目录 → 服务」里）。
   *  叉掉的正好是当前显示那张时，让剩下第一张顶上；一张都不剩就是空 */
  const removeBase = (id: string) => {
    const rest = basemapIds.filter((item) => item !== id)
    setBasemapIds(rest)
    if (baseId === id) setBaseId(rest[0] ?? null)
  }
  const board = doc.charts
  /** 落点是 dock 的图：像图例那样浮在地图右下，不占展示区的宽度 */
  const dockCharts = board.filter((chart) => chart.slot === 'dock')
  /* 左右两条排哪些图：slot 过滤是"文档怎么排"的事，归这里。
     展示区只拿一串已经挑好的孩子，不再自己按 slot 认图 */
  const leftCharts = board.filter((chart) => chart.slot === 'left')
  const rightCharts = board.filter((chart) => chart.slot === 'right')

  /* 目录与图层都有一个"交给展示区"的形态：交给展示区之后，角上那两个小按钮就不画了
     （栏一收，块跟着收，再想叫回来就在界面偏好里切形态——所以这条路必须留得回去）
     还要跟"那条栏到底在不在"绑在一起：偏好里把左栏关掉之后，块没地方排，
     这时必须退回去让角上的按钮出来，否则目录和图层会一起人间蒸发、没有任何入口 */
  const catalogOnBoard = prefs.catalogVisible && prefs.catalogForm === 'showcase'
    && prefs.boardLeft
  /** 目录钉成窗格时它是常驻的一列：角上的目录把手不画（那列本身就是入口），
     和"交给展示区"是同一个道理 */
  const catalogInPane = prefs.catalogVisible && prefs.catalogForm === 'pane'
  const layersOnBoard = prefs.layersVisible && prefs.layersForm === 'showcase'
    && prefs.boardRight

  /** 目录这一整份内容：侧栏两种形态和展示区的两块收的是同一份 */
  const catalog: CatalogProps = {
    view, roots, space, services, selected,
    inspecting: busy === 'inspect',
    busy,
    baseId,
    onBrowse: () => setPicking(true),
    onMount,
    onUnmount,
    onSelect,
    onPublish,
    onDelete,
    onAddService,
    onOpenService: (service) => setServiceOpen(service),
    onDeleteService,
    /* 「服务 → 数据服务」抬头那个 + ：开「添加服务」浮层，和功能区的按钮同一层 */
    onAddServiceOpen: () => setWantAddService(Date.now()),
    onPublishUrl,
    /* 目录 → 服务 里点一张底图：既是"切过去"，也是"挂回来"（叉掉之后还从这儿拿） */
    onBase: chooseBase,
    // 目录里的工程文件：点一下就是打开那张图（和工作台开图同一条路）
    onOpenMap: (path) => { void doc.openPath(path) },
  }
  const counts = catalogCounts(roots, view)

  /** 左栏顶上那两块：文件夹一块、服务一块。一块 = 一张表的高，两块并下去刚好两张 */
  const catalogBlocks = catalogOnBoard ? (
    <>
      <ShowcaseBlock title="文件夹" count={counts.mounts}>
        <FilesPanel {...catalog} />
      </ShowcaseBlock>
      <ShowcaseBlock title="服务" count={services.length}>
        <ServicesPanel {...catalog} />
      </ShowcaseBlock>
    </>
  ) : null

  /** 右栏顶上那一块：图层管理器。它自带的标题条与清空按钮归到块头上 */
  const layerBlock = layersOnBoard ? (
    <ShowcaseBlock title="图层" count={layers.length}
                   action={layers.length > 0
                     ? <button className="mgis-link mgis-showcase-block-act" onClick={clearLayers}>清空</button>
                     : null}>
      <LayerPanel variant="board"
                  layers={layers}
                  activeId={activeId}
                  baseId={baseId}
                  bases={basemapIds}
                  onBase={chooseBase}
                  onRemoveBase={removeBase}
                  onActive={setActiveId}
                  onToggle={toggle}
                  onOpacity={setOpacity}
                  onMove={move}
                  onReorder={reorder}
                  onRename={onRename}
                  onLocate={onLocate}
                  onOpen={setServiceOpen}
                  onRemove={removeLayer}
                  onClear={clearLayers} />
    </ShowcaseBlock>
  ) : null

  /** 这几件顶栏和后台页都要用：写成一处，两边的口径不会各自长歪 */
  const openMapPicker = useCallback(() => {
    setBackstage(false)
    setPickingMap(true)
  }, [])

  const saveAs = useCallback(() => {
    if (!doc.id) {
      notify({ kind: 'error', text: '草稿还没落过盘：先保存一次，再另存为' })
      return
    }
    void doc.save(`${doc.name} 副本`)
  }, [doc, notify])

  const goShare = useCallback(() => {
    // 快照按磁盘那一版拍：草稿没有文件，先存
    if (!doc.id) {
      notify({ kind: 'error', text: '草稿还没有工程文件：先保存，再发共享页' })
      return
    }
    setMode('share')
  }, [doc.id, notify])

  /** 功能区的「分析」点名开算子：先保证工具条在（整条显示 + 没被收起），再点它那一项 */
  const openTool = useCallback((op: 'cog' | 'mosaic' | 'expression') => {
    setWantOp({ op, key: Date.now() })
    updatePrefs({ dockVisible: true, dockClosed: false })
  }, [])

  /** 「数据 → 连接文件夹」：先亮出目录（接完就在眼前），再挑目录 */
  const connectFolder = useCallback(() => {
    setCatalogOpen(true)
    setCatalogTab('files')
    setPicking(true)
  }, [])

  /** 图层窗格摆哪儿：一律先把它叫出来，再记形态 */
  const setLayerForm = useCallback((form: LayerForm, side?: SideX) => {
    updatePrefs({
      layersForm: form,
      layersVisible: true,
      layersClosed: false,
      ...(side ? { layersPane: side } : {}),
    })
  }, [])

  return (
    <div className={`mgis-app${backstage ? ' is-backstage' : ''}`}>
      <NavBar theme={theme} onTheme={flipTheme} onPrefs={() => setPrefsOpen(true)}
              onHome={() => { window.location.href = '/' }}
              boardLeft={prefs.boardLeft} boardRight={prefs.boardRight}
              leftOpen={leftOpen} rightOpen={rightOpen}
              onLeft={() => setLeftOpen((value) => !value)}
              onRight={() => setRightOpen((value) => !value)}
              onNew={() => { doc.newDraft(); setMode('map') }}
              onOpenMap={openMapPicker}
              onSaveAs={saveAs}
              onShare={goShare}
              onBackstage={() => setBackstage(true)}
              onConnect={connectFolder}
              onAddPath={onMount}
              onAddData={() => setAddDataOpen(true)}
              onPublishUrl={onPublishUrl}
              wantAddService={wantAddService}
              onRefresh={() => { void refresh() }}
              catalogOpen={prefs.catalogForm === 'pane' ? prefs.catalogVisible : catalogOpen}
              onCatalog={() => {
                // 窗格形态的目录是一整列，开合等于"这一列在不在"；侧栏/浮层只管推拉开合
                if (prefs.catalogForm === 'pane') updatePrefs({ catalogVisible: !prefs.catalogVisible })
                else setCatalogOpen((value) => !value)
              }}
              selected={selected
                ? {
                  name: selected.name,
                  onInspect: () => setInfoOpen(true),
                  onPublish: () => onPublish(selected),
                }
                : null}
              onBasemap={() => updatePrefs({ layersVisible: true, layersForm: 'pane' })}
              basemapIds={basemapIds}
              onBasemapPick={chooseBase}
              onTool={openTool}
              dockOpen={prefs.dockVisible && !prefs.dockClosed}
              onDock={() => updatePrefs(prefs.dockVisible && !prefs.dockClosed
                ? { dockClosed: true }
                : { dockVisible: true, dockClosed: false })}
              panes={[
                {
                  // 窗格 = 工作区里的一列。点一下：开成窗格；再点：这一列收掉。
                  // 顺序是图层在前：它默认停左边，目录默认停右边，和栏的左右对得上
                  key: 'layers', label: '图层',
                  on: prefs.layersVisible && prefs.layersForm === 'pane',
                  toggle: () => updatePrefs(prefs.layersVisible && prefs.layersForm === 'pane'
                    ? { layersVisible: false }
                    : { layersVisible: true, layersForm: 'pane', layersClosed: false }),
                },
                {
                  key: 'catalog', label: '目录',
                  on: prefs.catalogVisible && prefs.catalogForm === 'pane',
                  toggle: () => updatePrefs(prefs.catalogVisible && prefs.catalogForm === 'pane'
                    ? { catalogVisible: false }
                    : { catalogVisible: true, catalogForm: 'pane' }),
                },
              ]}
              widgets={[
                {
                  // 控件 = 浮在地图上的那一份。和窗格互不干扰——
                  // 目录窗格钉在右边，地图上照样能浮着图层控件
                  key: 'layers', label: '图层',
                  on: prefs.layersVisible && prefs.layersForm === 'float',
                  toggle: () => {
                    if (prefs.layersVisible && prefs.layersForm === 'float') {
                      updatePrefs({ layersVisible: false })
                      return
                    }
                    updatePrefs({ layersVisible: true, layersForm: 'float', layersClosed: false })
                  },
                  corner: prefs.layers,
                  forms: [
                    { key: 'float', label: '浮层', on: prefs.layersForm === 'float',
                      hint: '浮层：角上一个按钮，点开贴在角上' },
                    { key: 'pane', label: '停靠', on: prefs.layersForm === 'pane',
                      hint: prefs.layersForm === 'pane'
                        ? `现在停靠在${prefs.layersPane === 'left' ? '左' : '右'}边；再点一次换到另一边`
                        : '停靠成一整列，地图跟着让位' },
                    ...(prefs.boardRight ? [{
                      key: 'showcase', label: '右展示区', on: prefs.layersForm === 'showcase',
                      hint: '交给右侧展示区，和图一起排',
                    }] : []),
                  ],
                },
                {
                  key: 'catalog', label: '目录',
                  on: prefs.catalogVisible && prefs.catalogForm !== 'pane'
                    && prefs.catalogForm !== 'showcase',
                  toggle: () => {
                    const asWidget = prefs.catalogVisible && prefs.catalogForm !== 'pane'
                      && prefs.catalogForm !== 'showcase'
                    if (asWidget) { updatePrefs({ catalogVisible: false }); return }
                    // 原来就是侧栏/浮层的那种浮法就留着，只把"窗格/展示区"掰回浮层
                    const keepForm = prefs.catalogForm === 'sidebar' || prefs.catalogForm === 'dock'
                    updatePrefs({ catalogVisible: true, ...(keepForm ? {} : { catalogForm: 'dock' as const }) })
                  },
                  corner: prefs.catalogCorner,
                  forms: [
                    // 侧栏那种"贴边推出一列"也算浮：两者都盖在地图上，不占工作区的列；
                    // 想指名要哪一种，去「界面偏好 → 目录形式」里挑。这里一个「浮层」就够
                    { key: 'dock', label: '浮层',
                      on: prefs.catalogForm === 'dock' || prefs.catalogForm === 'sidebar',
                      hint: '浮在地图上：角上一个按钮，点开贴在角上（侧栏那种推法在界面偏好里挑）' },
                    { key: 'pane', label: '停靠', on: prefs.catalogForm === 'pane',
                      hint: prefs.catalogForm === 'pane'
                        ? `现在停靠在${prefs.catalogPane === 'left' ? '左' : '右'}边；再点一次换到另一边`
                        : '停靠成一整列，地图跟着让位' },
                    ...(prefs.boardLeft ? [{
                      key: 'showcase', label: '左展示区', on: prefs.catalogForm === 'showcase',
                      hint: '交给左侧展示区，和图一起排',
                    }] : []),
                  ],
                },
                {
                  key: 'legends', label: '图例', on: prefs.legendsVisible,
                  toggle: () => updatePrefs({ legendsVisible: !prefs.legendsVisible }),
                  corner: prefs.legends,
                },
                {
                  key: 'dock', label: '工具条', on: prefs.dockVisible,
                  toggle: () => updatePrefs({ dockVisible: !prefs.dockVisible }),
                  corner: prefs.dockCorner,
                  // 工具条只能贴它所在的那条边，另外两个角点了也没意义，画成灰的
                  corners: (['tl', 'tr', 'bl', 'br'] as Corner[]).filter((corner) =>
                    cornerAllowed(corner, prefs.dockAxis, prefs.dockX, prefs.dockY)),
                },
                {
                  key: 'zoom', label: '缩放', on: prefs.zoomVisible,
                  toggle: () => updatePrefs({ zoomVisible: !prefs.zoomVisible }),
                  corner: prefs.zoom,
                },
              ]}
              onWidgetCorner={(key, corner) => {
                if (key === 'layers') updatePrefs({ layers: corner })
                else if (key === 'catalog') updatePrefs({ catalogCorner: corner })
                else if (key === 'legends') updatePrefs({ legends: corner })
                else if (key === 'zoom') updatePrefs({ zoom: corner })
                else if (key === 'dock') updatePrefs({ dockCorner: corner })
              }}
              onWidgetForm={(key, form) => {
                // 停靠 / "浮层"这类大形态：再点一次已经在用的那个，就换到另一边 / 换一种浮法
                if (key === 'layers') {
                  if (form === 'pane') {
                    const side: SideX = prefs.layersForm === 'pane'
                      ? (prefs.layersPane === 'left' ? 'right' : 'left')
                      : prefs.layersPane
                    setLayerForm('pane', side)
                  } else if (form === 'float') setLayerForm('float')
                  else if (form === 'showcase') setLayerForm('showcase')
                } else if (key === 'catalog') {
                  if (form === 'pane') {
                    const side: SideX = prefs.catalogForm === 'pane'
                      ? (prefs.catalogPane === 'left' ? 'right' : 'left')
                      : prefs.catalogPane
                    updatePrefs({ catalogVisible: true, catalogForm: 'pane', catalogPane: side })
                  } else if (form === 'dock' || form === 'sidebar' || form === 'showcase') {
                    updatePrefs({ catalogVisible: true, catalogForm: form })
                  }
                }
              }}
              map={{
                name: doc.name,
                draft: doc.id === null,
                dirty: doc.dirty,
                saving: doc.saving,
                onSave: () => { void doc.save() },
              }} />

      <div className="mgis-body">
        {/* 侧栏常驻渲染、靠宽度开合：这样收起也有过渡（卸载就没得过渡了），
            页签和树的展开状态也能留着 */}
        {prefs.catalogVisible && prefs.catalogForm === 'sidebar' && (
          <Sidebar
            form="sidebar"
            side={prefs.catalogCorner.endsWith('l') ? 'left' : 'right'}
            open={catalogOpen}
            onClose={() => setCatalogOpen(false)}
            tab={catalogTab}
            onTab={setCatalogTab}
            {...catalog}
          />
        )}

        {/* 目录窗格：默认钉在右边一整列，和左边图层窗格对称。内容还是 Sidebar 那份 */}
        {catalogInPane && (
          <Sidebar
            form="pane"
            side={prefs.catalogPane}
            onClose={() => updatePrefs({ catalogVisible: false })}
            tab={catalogTab}
            onTab={setCatalogTab}
            {...paneSize('catalog')}
            {...catalog}
          />
        )}

        {/* 图层窗格：照 ArcGIS Pro 的「内容」窗格，贴一边占一整列，地图跟着让位。
           和浮层/展示区是同一个 LayerPanel，只是换了个不带自己抬头的壳 */}
        {prefs.layersVisible && prefs.layersForm === 'pane' && (
          <LayerPane
            side={prefs.layersPane}
            layers={layers}
            activeId={activeId}
            baseId={baseId}
            bases={basemapIds}
            onBase={chooseBase}
            onRemoveBase={removeBase}
            onActive={setActiveId}
            onToggle={toggle}
            onOpacity={setOpacity}
            onMove={move}
            onReorder={reorder}
            onRename={onRename}
            onLocate={onLocate}
            onOpen={setServiceOpen}
            onRemove={removeLayer}
            onClear={clearLayers}
            {...paneSize('layers')}
            onClose={() => updatePrefs({ layersVisible: false })}
          />
        )}

        {/* 地图侧栏已去掉：这一列原本装"新建/保存/最近工程/打开工程"，
            和标题栏的胶囊 + 功能区「开始」+ 文件后台页三处重复，白占 260px */}

        <div className="mgis-stage"
             style={{
               // 展示区的宽度和"被推开的距离"是同一个数，写在变量里免得两处对不上。
               // 栏一开，四角的东西往里让——这就是"侧栏把控件推出来"的那一步
               // 三栏按 26:48:26 分：比例固定，宽屏上就跟着一起长，不再压 460 上限。
              // 只留一个下限给很窄的窗口兜底——26vw 在那时候窄到放不下类目名。
              ['--mgis-showcase-w' as string]: 'max(210px, 26vw)',
               ['--mgis-tray-l' as string]:
                 prefs.boardLeft && leftOpen ? 'calc(var(--mgis-showcase-w) + 10px)' : '0px',
               ['--mgis-tray-r' as string]:
                 prefs.boardRight && rightOpen ? 'calc(var(--mgis-showcase-w) + 10px)' : '0px',
             }}>
        {notice && (
          <div className={`mgis-toast mgis-toast--${notice.kind}`}>{notice.text}</div>
        )}

        <MapCanvas layers={layers} fit={fit} base={base} jump={jump}
                   onView={setCamera}
                   onMap={(map) => {
                     zoomApi.current = map
                       ? { in: () => map.zoomIn(), out: () => map.zoomOut() }
                       : null
                   }} />

        {/* 两条展示区：放的是"作品"，不是资源。表服务发布完默认落左边。
            开关只在顶栏和界面偏好里，栏自己不画任何按钮。
            偏好里关掉的那一侧整条不渲染——收起（is-closed）还留着 0 宽的壳子是为了过渡，
            关掉是"这里就没有这个东西"，壳子也不该在 DOM 里。
            里面排什么（块、图、空态）由这里决定：展示区只做取景框 */}
        {prefs.boardLeft && (
          <Showcase side="left" open={leftOpen} count={leftCharts.length}>
            {catalogBlocks}
            {leftCharts.length === 0 && !catalogBlocks && <ShowcaseEmpty />}
            <ChartTiles charts={leftCharts} services={services}
                        onRemove={(id) => { chartOps.detach(id) }}
                        onMove={(id, slot) => { chartOps.move(id, slot) }} />
          </Showcase>
        )}
        {prefs.boardRight && (
          <Showcase side="right" open={rightOpen} count={rightCharts.length}>
            {layerBlock}
            {rightCharts.length === 0 && !layerBlock && <ShowcaseEmpty />}
            <ChartTiles charts={rightCharts} services={services}
                        onRemove={(id) => { chartOps.detach(id) }}
                        onMove={(id, slot) => { chartOps.move(id, slot) }} />
          </Showcase>
        )}

        {/* dock 落点：不占展示区，像图例一样贴在地图角上，换个更轻的样式 */}
        {dockCharts.length > 0 && (
          <div className="mgis-chart-dock">
            <ChartTiles charts={dockCharts} services={services}
                        onRemove={(id) => { chartOps.detach(id) }}
                        onMove={(id, slot) => { chartOps.move(id, slot) }} />
          </div>
        )}

        {/* 四角一列一个队列：先入队的贴角，谁被关掉后面的自动补位 */}
        <CornerStack items={[
          ...(prefs.zoomVisible ? [{
            id: 'zoom',
            corner: prefs.zoom,
            axis: prefs.queue.zoom,
            node: <ZoomPad onZoom={(delta) => {
              if (delta > 0) zoomApi.current?.in()
              else zoomApi.current?.out()
            }} />,
          }] : []),
          // 图层也是"按钮 + 面板"：按钮常驻在角上，亮了就是面板开着，再点一下收起。
          // 交给展示区 / 停靠成窗格时不画这个按钮——那边已经有一块了，再留个方块就是两个入口
          ...(prefs.layersVisible && !layersOnBoard && prefs.layersForm !== 'pane' ? [{
            id: 'layers',
            corner: prefs.layers,
            axis: prefs.queue.layers,
            node: (
              <button className={`mgis-cube mgis-layer-btn${prefs.layersClosed ? '' : ' is-on'}`}
                      title={prefs.layersClosed ? '展开图层' : '收起图层'}
                      aria-pressed={!prefs.layersClosed}
                      onClick={() => updatePrefs({ layersClosed: !prefs.layersClosed })}>
                <StackIcon size={16} />
              </button>
            ),
          }] : []),
          // 图例也排队：一个图层一份，都在「图例区」挑的那个角里摞着
          ...(prefs.legendsVisible ? layers
            .filter((layer) => layer.visible && layer.service.legend?.visible)
            .map((layer) => ({
              id: `legend-${layer.id}`,
              corner: prefs.legends,
              axis: prefs.queue.legends,
              node: <LegendBox layer={layer} />,
            })) : []),
          // 目录把手：也是角队列里的一件。它开出来的东西——侧栏还是浮层——由偏好定；
          // 交给展示区 / 钉成窗格时这一件不进队列，入口就在那一列里
          ...(prefs.catalogVisible && !catalogOnBoard && !catalogInPane ? [{
            id: 'catalog',
            corner: prefs.catalogCorner,
            axis: prefs.queue.catalog,
            node: <CatalogButton open={catalogOpen} onToggle={() => setCatalogOpen((v) => !v)} />,
          }] : []),
          // 工具条收起后的方块同样排队：以前它自己按角绝对定位，会跟这一列里的东西叠上
          ...(prefs.dockVisible && prefs.dockClosed ? [{
            id: 'dock',
            corner: prefs.dockCorner,
            axis: prefs.queue.dock,
            node: (
              <button ref={dockCube} className="mgis-cube" title="展开工具条"
                      aria-label="展开工具条" onClick={() => updatePrefs({ dockClosed: false })}>
                <ToolIcon size={16} />
              </button>
            ),
          }] : []),
        ]} />

        {prefs.layersVisible && !layersOnBoard && prefs.layersForm === 'float' && !prefs.layersClosed && (
          <LayerPanel
            corner={prefs.layers}
            layers={layers}
            activeId={activeId}
            baseId={baseId}
            bases={basemapIds}
            onBase={chooseBase}
            onRemoveBase={removeBase}
            onActive={setActiveId}
            onToggle={toggle}
            onOpacity={setOpacity}
            onMove={move}
            onReorder={reorder}
            onRename={onRename}
            onLocate={onLocate}
            onOpen={setServiceOpen}
            onRemove={removeLayer}
            onClear={clearLayers}
          />
        )}

        {prefs.dockVisible && (
          <OperationDock
            axis={prefs.dockAxis}
            x={prefs.dockX}
            y={prefs.dockY}
            closed={prefs.dockClosed}
            onClosed={(dockClosed) => updatePrefs({ dockClosed })}
            cubeRef={dockCube}
            want={wantOp}
            roots={roots}
            onAddService={onAddService}
            onRefresh={refresh}
            notify={notify}
          />
        )}
        </div>

        {/* 共享页：铺满整个工作台区（连带两条侧栏一起盖住），
            因为它是"别人点开链接看到的那一屏"，夹着侧栏看就不像了 */}
        {mode === 'share' && doc.id && (
          <Suspense fallback={<div className="mgis-sharepeek"><p className="mgis-sharepeek-hint">正在取共享页…</p></div>}>
            <SharePeek mapId={doc.id} dirty={doc.dirty}
                       onClose={() => setMode('map')} notify={notify} />
          </Suspense>
        )}
      </div>

      <footer className="mgis-statusbar">
        <span className="mgis-status-cell">图层 {layers.length}</span>
        <span className="mgis-status-cell">服务 {services.length}</span>
        <span className="mgis-status-cell">底图 {base ? base.name : '无'}</span>
        <span className="mgis-status-cell">缩放 {camera.zoom.toFixed(1)}</span>
        <span className="mgis-spacer" />
        {/* 主图 / 共享页：Word 底下那排视图按钮的位置，这里放的是"看哪一面" */}
        <div className="mgis-viewswitch" role="group" aria-label="视图">
          <button className={`mgis-viewbtn${mode === 'map' ? ' is-on' : ''}`}
                  aria-pressed={mode === 'map'} title="回到可编辑的主图"
                  onClick={() => setMode('map')}>
            <MapIcon size={13} /><span>主图</span>
          </button>
          <button className={`mgis-viewbtn${mode === 'share' ? ' is-on' : ''}`}
                  aria-pressed={mode === 'share'}
                  title={doc.id ? '看这张图发出去是什么样（只读快照）' : '草稿还没有文件，先保存'}
                  onClick={() => {
                    if (!doc.id) {
                      notify({ kind: 'error', text: '草稿还没有工程文件：先保存，再发共享页' })
                      return
                    }
                    setMode('share')
                  }}>
            <ShareIcon size={13} /><span>共享页</span>
          </button>
        </div>
      </footer>

      {prefs.catalogVisible && prefs.catalogForm === 'dock' && catalogOpen && (
        <Sidebar
          form="dock"
          corner={prefs.catalogCorner}
          onClose={() => setCatalogOpen(false)}
          tab={catalogTab}
          onTab={setCatalogTab}
          {...catalog}
        />
      )}

      {picking && (
        <FolderPicker roots={roots} onClose={() => setPicking(false)} onPick={onPick} />
      )}

      {/* 添加数据：此电脑 / 默认目录 / 文件夹连接，按需读目录；选中的文件直接入图 */}
      {addDataOpen && (
        <AddDataDialog space={space} roots={roots}
                       onPick={(path, kind) => { setAddDataOpen(false); onAddFile(path, kind) }}
                       onClose={() => setAddDataOpen(false)} />
      )}

      {/* 文件后台页：盖住整个工作台（地图留在后面渐隐），左栏一条导航、右栏一屏一件事 */}
      {backstage && (
        <Backstage doc={doc} layers={layers.length} services={services.length} camera={camera}
                   notify={notify}
                   onClose={() => setBackstage(false)}
                   onNew={() => { doc.newDraft(); setMode('map'); setBackstage(false) }}
                   onOpenMap={openMapPicker}
                   onSaveAs={saveAs}
                   onShare={goShare} />
      )}

      {/* 打开工程：只列 `.mapjson`，挑中就是打开那张图（服务端认文件里的 id） */}
      {pickingMap && (
        <FolderPicker roots={roots} mode="map" onClose={() => setPickingMap(false)}
                      onPick={(path) => { setPickingMap(false); void doc.openPath(path) }} />
      )}

      {infoOpen && selected && (
        <InfoDialog
          resource={selected}
          raster={rasterInfo}
          vector={vectorInfo}
          table={table}
          tableState={tableState}
          tablePage={tablePage}
          tableBusy={tableBusy}
          state={state}
          loading={busy === 'inspect'}
          busy={busy}
          onClose={closeInfo}
          onPublish={() => onPublish(selected)}
          onConvert={onConvert}
          onPage={onTablePage}
        />
      )}

      {serviceOpen && (
        <ServiceDialog
          service={serviceOpen}
          onClose={() => setServiceOpen(null)}
          onSaved={onServiceSaved}
          onAddToMap={(service) => { setServiceOpen(null); void onAddService(service) }}
          charts={board}
          onAttachChart={chartOps.attach}
          onDetachChart={chartOps.detach}
        />
      )}

      {prefsOpen && (
        <PreferenceDialog prefs={prefs} onChange={updatePrefs} onClose={() => setPrefsOpen(false)}
                          leftOpen={leftOpen} rightOpen={rightOpen}
                          onLeft={() => setLeftOpen((value) => !value)}
                          onRight={() => setRightOpen((value) => !value)} />
      )}
    </div>
  )
}
