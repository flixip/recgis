import { invoke } from '@tauri-apps/api/core'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { api } from '../contract/api'
import { BASEMAPS } from '../domain/basemap'
import { isDownloadActive } from '../domain/geeDownload'
import { LAYER_COLORS, legendVisibleOf } from '../domain/layers'
import { defaultVectorStyle, styleOfLayer } from '../domain/vectorStyle'
import { TABLE_LIMIT } from '../domain/table'
import { MapCanvas } from '../view/MapCanvas'
import { mapEngineOf } from '../view/map/engine'
import type {
  EditTool, EditorState, GeoJsonGeometry, MapBounds, MapHandle, SelectedFeature, TerrainSource, TileIssue,
} from '../view/map/types'
import { TERRAIN_TILE_ID } from '../view/map/types'
import { ZoomPad } from '../view/ZoomPad'
import { AddDataDialog } from './AddDataDialog'
import { GeeDatasetDialog } from './GeeDatasetDialog'
import { GeeAssetsDialog } from './GeeAssetsDialog'
import { GeeDownloadDialog } from './GeeDownloadDialog'
import { GeeDownloadTip } from './gee/GeeDownloadStatus'
import { GeeInfoDialog } from './GeeInfoDialog'
import { GeeServiceDialog } from './GeeServiceDialog'
import { FolderPicker } from './FolderPicker'
import { NewMapDialog } from './NewMapDialog'
import { LayerPane, LayerPanel } from './LayerPanel'
import { LegendBox } from './legend/LegendBox'
import { LegendAddDialog } from './legend/LegendAddDialog'
import { OperationDock } from './OperationDock'
import { RightPane, type RightTabSpec } from './RightPane'
import { CatalogBody, Sidebar, NavBar, type CatalogTab, type DockEdge } from './Sidebar'
import { Backstage } from './Backstage'
import type { CatalogProps } from './CatalogPanels'
import { CatalogButton } from './CatalogButton'
import { Showcase, ShowcaseEmpty } from '../view/Showcase'
import { ChartTile, ChartTiles } from './chart/ChartTile'
import { ChartAddDialog } from './chart/ChartAddDialog'
import { FolderIcon, MapIcon, PanelIcon, PlusIcon, ShareIcon, ToolIcon, StackIcon } from '../view/icons'
import { PreferenceDialog } from './PreferenceDialog'
import { isDesktopShell } from '../view/WindowControls'
import { InfoDialog } from './info/InfoDialog'
import { ServiceDialog, type ServiceTab } from './info/ServiceDialog'
import { VectorEditHud } from './VectorEditHud'
import { VectorSaveDialog } from './VectorSaveDialog'
import { SpatialAnalysisDialog } from './SpatialAnalysisDialog'
import { SpatialIndexDialog } from './SpatialIndexDialog'
import { SpatialQueryDialog, type VectorTarget } from './SpatialQueryDialog'
import { DRAFT_LAYER_ID, useVectorEditor } from './state/useVectorEditor'
import { applyTheme, initialTheme, type Theme } from '../theme'
import { useNotice } from './state/notice'
import { useCatalog } from './state/useCatalog'
import { useLayers } from './state/useLayers'
import { useLegends } from './state/useLegends'
import { useChartOps } from './state/useChartOps'
import { useMapDoc } from './state/useMapDoc'
import {
  ALL_BASEMAPS, DEFAULT_SHARE, HOME, HOME_3D, MAP_DATA_TITLE, SHARE_WIDGET_KEYS, mapDataTableIds,
  shareOf, type ShareColumnKey, type ShareView, type ShareWidgetKey,
} from './state/mapdoc'
import { cornerAllowed, initialPrefs, resolveCorner, savePrefs, type Prefs, type QueueAxis } from './state/prefs'
import type { Corner, LayerForm, RightTab, SideX } from './state/prefs'
import type {
  CogStateDto, FeatureCollection, GeeDownloadJobDto, Layer, MapDimension, MapDto, MapViewDto,
  RasterInfoDto, ResourceDto, ServiceDto, SpatialAnalysisDto, SpatialQueryDto, SpatialSourceDto,
  TableDto, TablePageDto, TableStateDto, VectorInfoDto, VectorSaveDto, VectorStyle,
} from '../contract/types'

/** 哪个 prefs 字段记着"这件控件落在哪个角"：挪的时候要看它是从哪挪过来的 */
const SLOTS = [
  { slot: 'zoom', key: 'zoom' },
  { slot: 'layers', key: 'layers' },
  { slot: 'legends', key: 'legends' },
  { slot: 'catalog', key: 'catalogCorner' },
  { slot: 'dock', key: 'dockCorner' },
] as const

/** 服务的瓦片地址（单图层服务用）：外部服务直接用它的模板；本地服务走代理，rev 破缓存。
 *  GEE 服务有独立的多输出图层地址，在 `layersOf` 里按 sublayer 拼。 */
const tilesOf = (service: ServiceDto) =>
  service.source === 'external' && service.url
    ? service.url
    : api.tileUrl(service.id, service.rev)

/** 图层的唯一键：普通层 = 服务 id；GEE 多输出图层 = `服务id:sublayer` */
const layerIdOf = (serviceId: string, sublayer?: string | null) =>
  sublayer ? `${serviceId}:${sublayer}` : serviceId

/**
 * 服务 → 图层（零个、一个或多个）。**只有这一处**知道"图层要准备什么数据"：
 * 入图（`onAddService`）和打开一张图（`hydrate`）都走它，两条路不会慢慢长歪。
 *
 * GEE 服务按 `gee.layers` 展开成多个只读子图层；`onlySublayer` 用于 hydrate 时按
 * 文档里的 ref 精确恢复某一层。信息类 GEE 服务（无出图层算子）返回空数组，由调用方开结果树。
 * 表格与失效服务抛错，调用方决定怎么说——入图时是提示，hydrate 时是跳过。
 */
async function layersOf(
  service: ServiceDto, onlySublayer?: string | null,
): Promise<{ layers: Layer[]; note: string }> {
  if (service.kind === 'table') throw new Error('表不进地图')
  if (service.source === 'gee' && service.kind === 'vector') {
    // GEE 项目矢量资产：发布时冻结了本地 GeoJSON 快照，入图与分享都读快照，不再向 GEE 取数
    const gee = service.gee
    if (!gee) throw new Error('GEE 矢量资产服务配置缺失')
    const defs = gee.layers ?? []
    const def = onlySublayer
      ? defs.find((item) => item.id === onlySublayer)
      : defs[0]
    if (onlySublayer && !def) throw new Error('这个 GEE 输出图层已经不在服务里了')
    if (!def) throw new Error('GEE 矢量资产服务没有输出图层')
    const dto = await api.serviceFeatures(service.id)
    const bounds = def.bounds ?? gee.bounds
    const style = service.vector_style ?? undefined
    return {
      layers: [{
        id: layerIdOf(service.id, def.id),
        service,
        sublayer: def.id,
        sublayerName: def.name,
        kind: 'vector',
        visible: true,
        opacity: 1,
        spec: null,
        feature: dto.geojson,
        tiles: '',
        color: style?.line.color ?? LAYER_COLORS[0],
        ...(style ? { vectorStyle: style } : {}),
        ...(bounds ? { bounds } : {}),
      }],
      note: dto.truncated
        ? `已加入 GEE 矢量资产：${service.name}（前 ${dto.returned} 个要素，快照已截断）`
        : `已加入 GEE 矢量资产：${service.name}（${dto.returned} 个要素）`,
    }
  }
  if (service.source === 'gee') {
    const gee = service.gee
    if (!gee) throw new Error('GEE 服务配置缺失')
    const defs = onlySublayer
      ? gee.layers.filter((item) => item.id === onlySublayer)
      : gee.layers
    if (onlySublayer && defs.length === 0) throw new Error('这个 GEE 输出图层已经不在服务里了')
    if (defs.length === 0) return { layers: [], note: `GEE 结果服务：${service.name}` }
    const built = defs.map((def, index): Layer => {
      // 取景/挡瓦片优先用这层影像自身 footprint，老服务没有才退回 AOI
      const bounds = def.bounds ?? gee.bounds
      return {
        id: layerIdOf(service.id, def.id),
        service,
        sublayer: def.id,
        sublayerName: def.name,
        kind: 'raster',
        visible: true,
        opacity: 1,
        spec: null,
        feature: null,
        tiles: api.geeLayerTileUrl(service.id, def.id, service.rev),
        color: LAYER_COLORS[index % LAYER_COLORS.length],
        ...(bounds ? { bounds } : {}),
      }
    })
    return {
      layers: built,
      note: built.length === 1
        ? `已加入 GEE 服务：${service.name}（${built[0].sublayerName ?? built[0].sublayer}）`
        : `已加入 GEE 服务：${service.name}（${built.length} 个输出图层）`,
    }
  }
  if (service.stale || (!service.path && service.source !== 'external')) {
    throw new Error('这个服务的真源不在了，先重新发布')
  }
  const bare: Layer = {
    id: service.id, service, kind: 'raster', visible: true, opacity: 1,
    spec: null, feature: null, tiles: '', color: LAYER_COLORS[0],
  }

  if (service.source === 'external') {
    return {
      layers: [{ ...bare, tiles: service.url ?? '' }],
      note: `已加入外部服务：${service.name}`,
    }
  }

  if (service.kind === 'vector') {
    const dto = await api.vector(service.path as string)
    const { returned, truncated } = dto.features
    const style = service.vector_style ?? undefined
    return {
      layers: [{
        ...bare,
        kind: 'vector',
        feature: dto.features.geojson,
        color: style?.line.color ?? bare.color,
        ...(style ? { vectorStyle: style } : {}),
      }],
      note: truncated
        ? `已加入地图：只画了前 ${returned} 个要素（共 ${dto.state.features} 个）`
        : `已加入地图：${returned} 个要素（${dto.state.geometry ?? '未知几何'}）`,
    }
  }

  const spec = await api.serviceSpec(service.id)
  // 数据范围顺手拿一份：tileLayer 的 bounds 靠它挡掉视野里没数据的那几格
  const box = await api.bounds(service.path as string).then((r) => r.bounds).catch(() => null)
  return {
    layers: [{ ...bare, kind: service.kind, spec, tiles: tilesOf(service), bounds: box }],
    note: spec.render_helper === 'recommend'
      ? `已加入服务：${service.name}（服务端推荐渲染）`
      : `已加入服务：${service.name}`,
  }
}

/** 画图工具的操作说明只在切到工具时用顶部短提示说一遍，不再常驻地图。 */
const TOOL_HINTS: Partial<Record<EditTool, string>> = {
  point: '绘点：点击地图放置点 · 开启捕捉后会吸附到已有顶点',
  line: '绘折线：单击加顶点 · 双击或 Enter 完成 · Backspace 撤回 · Esc 取消',
  polygon: '绘面：单击加顶点（至少 3 个）· 双击或 Enter 闭合 · Backspace 撤回 · Esc 取消',
}

function layerLabel(layer: Layer): string {
  return layer.sublayerName ? `${layer.service.name} · ${layer.sublayerName}` : layer.service.name
}

const copyVectorStyle = (style: VectorStyle): VectorStyle => ({
  point: { ...style.point },
  line: { ...style.line },
  polygon: { ...style.polygon },
})

const sameVectorStyle = (a: VectorStyle, b: VectorStyle): boolean => (
  a.point.shape === b.point.shape && a.point.size === b.point.size
  && a.point.color === b.point.color && a.point.fill === b.point.fill
  && a.point.opacity === b.point.opacity
  && a.line.color === b.line.color && a.line.width === b.line.width
  && a.line.dash === b.line.dash && a.line.opacity === b.line.opacity
  && (a.line.raised3d ?? false) === (b.line.raised3d ?? false)
  && a.polygon.color === b.polygon.color && a.polygon.fill === b.polygon.fill
  && a.polygon.width === b.polygon.width && a.polygon.opacity === b.polygon.opacity
  && a.polygon.fillOpacity === b.polygon.fillOpacity
)

export function App() {
  const { notice, notify, clear: clearNotice } = useNotice()
  const { roots, space, view, services, setServices, refresh, refreshServices } = useCatalog(notify)
  const {
    layers, setLayers, activeId, setActiveId,
    add: addLayer, toggle, setOpacity, move, reorder, keep, remove: removeLayer,
    removeByService: removeLayersOfService, clear: clearLayers,
    patch: patchLayer,
  } = useLayers()
  /** 控件摆哪：dock 横竖、图层管理器与缩放按钮在哪个角。落 localStorage */
  const [prefs, setPrefs] = useState<Prefs>(initialPrefs)
  const [prefsOpen, setPrefsOpen] = useState(false)
  /** 相机：画布拖到哪儿就是哪儿，文档里存的就是它 */
  const [camera, setCamera] = useState<MapViewDto>(() => ({ ...HOME }))
  /** 画布探活报上来的瓦片故障：图上提示条由 MapCanvas 画，这里只传给「图上数据」行标 */
  const [tileIssues, setTileIssues] = useState<TileIssue[]>([])
  /** 让画布跳一次：打开一张图要落到它自己的相机上（同一台相机也可能要再跳） */
  const [jump, setJump] = useState<{ center: [number, number]; zoom: number; key: number } | null>(null)
  /** 底下那个「主图 | 分享页」：同一张图的两个身份。
   *  主图 = 作者视角（数据、渲染、窗格）；分享页 = 观众视角（控件怎么摆），
   *  画布、图层、目录全是同一份，所以改完数据切回去就是改完的样子 */
  const [mode, setMode] = useState<'map' | 'share'>('map')
  /** 分享页上摆哪几件控件：存进文档的 layout.share，跟着这张图一起落盘 */
  const [shareView, setShareView] = useState<ShareView>(() => ({ ...DEFAULT_SHARE }))
  /** 这张图挂出去的链接：没有就是还没发布。分享页本身不需要 token，发布才需要 */
  const [shareToken, setShareToken] = useState<string | null>(null)
  const [shareBusy, setShareBusy] = useState<null | 'publish'>(null)
  /** 打开工程：从磁盘挑一个 `.mapjson`（和地图侧栏「打开工程…」同一条路） */
  const [pickingMap, setPickingMap] = useState(false)
  /** 文件后台页：盖住整个工作台。地图不卸载（它得留着），只是渐隐在后面 */
  const [backstage, setBackstage] = useState(false)
  /** 新建地图弹窗：创建时先选二维/三维，选定后维度跟着工程文件走 */
  const [newMapOpen, setNewMapOpen] = useState(false)
  /** 底图是单选：null = 不要底图；换一张就换一张。它跟着文档走 */
  const [baseId, setBaseId] = useState<string | null>(null)
  /** 这张图上挂着哪几张底图（0..8）。底图是只读服务，所以它跟图层一样是"一组引用"，
   *  `baseId` 只是其中正在显示的那一张；叉掉一张 = 从这一组里去掉，服务本身还在「目录 → 服务」里 */
  const [basemapIds, setBasemapIds] = useState<string[]>(() => [...ALL_BASEMAPS])
  /** 三维地图绑定的地形服务 id（由「DEM 转地形」发布）；null = 椭球默认地形。跟着文档 terrain 字段落盘 */
  const [terrainId, setTerrainId] = useState<string | null>(null)

  /** 把一份文档铺到工作台上：层要现取（spec / 要素 / 范围），所以是异步的。
   *  取不到的那一层先不画——服务面板里会显示"真源不在"，改完再打开一次。
   *
   *  直接进 `/map/{id}` 时目录可能还没读完服务表：那就现读一次，不然"图有 2 层、
   *  打开却是空的"——文档没坏，是查不到服务而已。 */
  const hydrate = useCallback(async (doc: MapDto) => {
    let known = new Map(services.map((service) => [service.id, service]))
    if (doc.layers.some((ref) => !known.has(ref.service))
        || (doc.terrain && !known.has(doc.terrain))) {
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
        const { layers: prepared } = await layersOf(service, ref.sublayer)
        for (const layer of prepared) {
          built.push({
            ...layer,
            visible: ref.visible,
            opacity: ref.opacity,
            ...(typeof ref.legend_visible === 'boolean'
              ? { legendVisible: ref.legend_visible } : {}),
            color: layer.vectorStyle ? layer.color : LAYER_COLORS[built.length % LAYER_COLORS.length],
          })
        }
      } catch {
        // 真源不在了 / 这个输出图层没了：这一层先空着，别让整张图打不开
      }
    }
    setLayers(built)
    setActiveId(null)
    setBaseId(doc.basemap ?? null)
    setBasemapIds(doc.basemaps ?? [...ALL_BASEMAPS])
    const terrainRef = doc.terrain ? known.get(doc.terrain) : null
    setTerrainId(terrainRef && terrainRef.kind === 'terrain' && terrainRef.source === 'local'
      ? (doc.terrain as string) : null)
    setShareView(shareOf(doc.layout?.share))
    setCamera({ center: [doc.view.center[0], doc.view.center[1]], zoom: doc.view.zoom })
    setJump({
      center: [doc.view.center[0], doc.view.center[1]], zoom: doc.view.zoom, key: Date.now(),
    })
  }, [services])

  /** 新草稿：清空层、回到默认相机；3D 草稿落点更远，先看到整颗地球 */
  const resetTo = useCallback((nextDimension: MapDimension = '2d') => {
    const home = nextDimension === '3d' ? HOME_3D : HOME
    setLayers([])
    setActiveId(null)
    setBaseId(null)
    setBasemapIds([])
    setTerrainId(null)
    setShareView({ ...DEFAULT_SHARE })
    setCamera({ center: [...home.center] as [number, number], zoom: home.zoom })
    setJump({ center: [...home.center] as [number, number], zoom: home.zoom, key: Date.now() })
  }, [])

  /** 当前这张图：文档 + 草稿 + 保存。层与相机是工作台自己的状态，传进去算指纹。
   *  文档排版只带分享页那一份；工作区窗格/侧栏是界面偏好（prefs），不进文档也不参与 dirty */
  /** 开始页「从地图打开」带的 ?add=<服务id>：boot 建完草稿后把这个服务放进新图 */
  const pendingDraftAdd = useRef<string | null>(
    new URLSearchParams(window.location.search).get('add'),
  )
  const doc = useMapDoc({
    layers,
    view: camera,
    basemap: baseId,
    basemaps: basemapIds,
    terrain: terrainId,
    layout: { share: shareView },
    onOpen: hydrate,
    onNew: resetTo,
  })

  /** 三维地形只认「DEM 转地形」发布的本地地形服务：地形服务加入地图即绑定地形，
    不再从图上的 DEM 栅格自动生成或列出地形候选 */
  const terrainService = useMemo(() => {
    if (!terrainId) return null
    const found = services.find((item) => item.id === terrainId)
    return found && found.kind === 'terrain' && found.source === 'local' ? found : null
  }, [terrainId, services])

  const canvasTerrain = useMemo<TerrainSource | null>(() => {
    if (doc.dimension !== '3d' || !terrainId || !terrainService || terrainService.stale) return null
    return { name: terrainService.name, url: api.terrainLayerUrl(terrainService.id, terrainService.rev) }
  }, [doc.dimension, terrainId, terrainService])
  const terrainIssue = tileIssues.find((item) => item.id === TERRAIN_TILE_ID)

  const legendOps = useLegends({ patch: patchLayer, notify })
  const chartOpsHook = useChartOps({ setCharts: doc.setCharts, notify })
  const {
    pickOpen: legendPickOpen, setPickOpen: setLegendPickOpen,
    add: addLegend, remove: removeLegend,
  } = legendOps
  const {
    pick: chartPick, setPick: setChartPick, busyId: chartBusyId,
    ops: chartOps, add: addChart,
  } = chartOpsHook
  /** 分享页左右展示区在不在只归 share 布局管（工作区不再画展示区）；这里只再取一份给舞台算让位 */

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
  /** GEE 数据集检索：使用本地索引离线查询 */
  const [geeSearchOpen, setGeeSearchOpen] = useState(false)
  /** GEE 项目资产：查看当前项目下 Assets 并直接发布成服务 */
  const [geeAssetsOpen, setGeeAssetsOpen] = useState(false)
  /** GEE 服务面板的初始状态：空表单、检索结果预填，或已发布服务回填（重新发布） */
  const [geePublish, setGeePublish] = useState<{
    initial: {
      datasetId: string
      datasetType: 'image_collection' | 'image'
      title?: string
      service?: ServiceDto
    } | null
  } | null>(null)
  /** GEE 服务 getInfo 结果树弹窗：无出图层服务点击直接打开；编辑面板也保留「查看 getInfo」入口 */
  const [geeInfoService, setGeeInfoService] = useState<ServiceDto | null>(null)
  /** GEE 影像下载：面板可关，后台作业进度靠轮询；关掉后右下角 tip 继续看缩略进度 */
  const [geeDownloadOpen, setGeeDownloadOpen] = useState(false)
  const [geeDownloadJob, setGeeDownloadJob] = useState<GeeDownloadJobDto | null>(null)
  const [geeDownloadDismissed, setGeeDownloadDismissed] = useState<string | null>(null)
  const notifiedDownloads = useRef<Set<string>>(new Set())
  const geeDownloadActive = isDownloadActive(geeDownloadJob)

  // 挂载时读一次当前作业（页面刷新 / 后端已有任务都能接上）；有活动作业就轮询进度
  useEffect(() => {
    let cancelled = false
    const load = async () => {
      try {
        const { job } = await api.geeDownloadCurrent()
        if (!cancelled) setGeeDownloadJob(job)
      } catch {
        // 轮询失败不打扰用户，下一次再试
      }
    }
    void load()
    if (!geeDownloadActive) return () => { cancelled = true }
    const timer = window.setInterval(() => { void load() }, 800)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [geeDownloadActive])

  // 下载完成/失败只提示一次；完成时重读目录让新 GeoTIFF 出现在目录里
  useEffect(() => {
    const job = geeDownloadJob
    if (!job || (job.status !== 'done' && job.status !== 'error')) return
    const key = `${job.id}:${job.status}`
    if (notifiedDownloads.current.has(key)) return
    notifiedDownloads.current.add(key)
    if (job.status === 'done') {
      void refresh()
      notify({ kind: 'ok', text: `GEE 影像已下载：${job.filename}` })
    } else {
      notify({ kind: 'error', text: `GEE 影像下载失败：${job.error ?? '未知错误'}` })
    }
  }, [geeDownloadJob, notify, refresh])

  const startGeeDownload = useCallback(async (body: {
    service_id: string
    layer_id?: string
    scale?: number
    crs?: string
    filename?: string
  }) => {
    const job = await api.geeDownloadStart(body)
    setGeeDownloadJob(job)
    setGeeDownloadDismissed(null)
  }, [])
  /** 外面要「添加服务」那块：每按一次换一个数，功能区收到了就切到数据页并展开 */
  const [wantAddService, setWantAddService] = useState(0)
  const [serviceOpen, setServiceOpen] = useState<{ service: ServiceDto; tab?: ServiceTab } | null>(null)
  /** 分享页上的「图层」「目录」：角上那颗小方块按钮常驻，点它显/隐面板；面板自己不带叉。
   *  只是看的那一面的事，不写进文档 */
  const [sharePanel, setSharePanel] = useState({ layers: true, catalog: true })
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
  /** 自己画的缩放按钮要摸到中性地图句柄（原生缩放控件关掉了） */
  const zoomApi = useRef<MapHandle | null>(null)
  /** 工具条收起后的方块画在角队列里，展开时借它的矩形做起飞点 */
  const dockCube = useRef<HTMLButtonElement>(null)

  /* ---------------- 矢量编辑 / 空间工具 ---------------- */
  const vectorEditor = useVectorEditor()
  /** 正在符号化的目标：只认「图上数据」里选中的矢量图层（草稿不参与），
   *  saved = 服务里存的样式（取消/切层时还原到这里），draft = 当前页签里改到一半的预览 */
  const [styleSession, setStyleSession] = useState<{
    layerId: string
    serviceId: string
    saved: VectorStyle
    draft: VectorStyle
  } | null>(null)
  const [styleSaving, setStyleSaving] = useState(false)
  /** 符号化要求先选中一个矢量图层；选中别的（栅格/底图/取消选择）时上下文页签自动收起 */
  const selectedVectorLayer = useMemo(() => (
    layers.find((layer) => layer.id === activeId && layer.kind === 'vector') ?? null
  ), [layers, activeId])
  const styleSessionOnTarget = !!styleSession && selectedVectorLayer?.id === styleSession.layerId
  const styleOpen = styleSessionOnTarget
  // 按钮能不能点只看「有没有选中矢量图层」；页签是否展开才看 styleOpen / styleSession
  const styleTarget = selectedVectorLayer ? layerLabel(selectedVectorLayer) : null
  const styleDraft = styleOpen && styleSession ? styleSession.draft : null
  const styleDirty = !!styleSession && !sameVectorStyle(styleSession.draft, styleSession.saved)
  const [editTool, setEditTool] = useState<EditTool>('pan')
  const [vectorSaveRequest, setVectorSaveRequest] = useState<{
    geojson: FeatureCollection
    defaultName: string
    title?: string
    clearDraft: boolean
    style?: VectorStyle
  } | null>(null)
  const [queryOpen, setQueryOpen] = useState(false)
  const [queryTargetId, setQueryTargetId] = useState('')
  const [queryPredicate, setQueryPredicate] = useState<'intersects' | 'within' | 'contains'>('intersects')
  const [queryResult, setQueryResult] = useState<SpatialQueryDto | null>(null)
  const [queryError, setQueryError] = useState<string | null>(null)
  const [queryBusy, setQueryBusy] = useState(false)
  const [queryPickMode, setQueryPickMode] = useState<'point' | 'box' | null>(null)
  const [queryPoint, setQueryPoint] = useState<[number, number] | null>(null)
  const [queryRect, setQueryRect] = useState<MapBounds | null>(null)
  const [queryHighlight, setQueryHighlight] = useState<FeatureCollection | null>(null)
  const [analysisOpen, setAnalysisOpen] = useState(false)
  const [indexOpen, setIndexOpen] = useState(false)

  /** 空间查询/分析/索引能选的目标：地图上的矢量图层（本地或 GEE 矢量） + 未保存草稿 */
  const vectorTargets = useMemo<VectorTarget[]>(() => {
    const list: VectorTarget[] = []
    for (const layer of layers) {
      if (layer.kind !== 'vector') continue
      const label = layer.sublayerName
        ? `${layer.service.name} · ${layer.sublayerName}`
        : layer.service.name
      const source: SpatialSourceDto = (layer.service.source === 'local' && layer.service.path)
        ? { path: layer.service.path, layer: layer.sublayer ?? null }
        : { geojson: layer.feature ?? { type: 'FeatureCollection', features: [] } }
      list.push({ id: layer.id, label, source })
    }
    if (vectorEditor.draft.features.length > 0) {
      list.unshift({
        id: DRAFT_LAYER_ID,
        label: `绘图草稿（${vectorEditor.draft.features.length} 个要素）`,
        source: { geojson: vectorEditor.draft },
      })
    }
    return list
  }, [layers, vectorEditor.draft])

  /** 草稿在列表/保存对话框里被清空或目标消失后，查询目标回到第一个可用项 */
  useEffect(() => {
    if (queryTargetId && vectorTargets.some((item) => item.id === queryTargetId)) return
    setQueryTargetId(vectorTargets[0]?.id ?? '')
  }, [vectorTargets, queryTargetId])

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

  /* ---------------- 矢量编辑 / 空间工具：交互与请求 ---------------- */
  const selectEditTool = (next: EditTool) => {
    if (doc.dimension === '3d') {
      notify({ kind: 'error', text: '矢量绘制与空间编辑目前只在 2D 地图可用' })
      return
    }
    if (queryPickMode && next !== 'query-point' && next !== 'query-box') setQueryPickMode(null)
    const hint = TOOL_HINTS[next]
    if (hint) notify({ kind: 'ok', text: hint })
    setEditTool(next)
  }

  const clearQuery = () => {
    setQueryResult(null)
    setQueryError(null)
    setQueryPoint(null)
    setQueryRect(null)
    setQueryHighlight(null)
    setQueryPickMode(null)
  }

  const executeQuery = async (target: VectorTarget, geometry: GeoJsonGeometry) => {
    setQueryBusy(true)
    setQueryError(null)
    setQueryOpen(true)
    try {
      const data = await api.spatialQuery({
        source: target.source, geometry, predicate: queryPredicate,
      })
      setQueryResult(data)
      setQueryHighlight(data.matches)
    } catch (error) {
      setQueryResult(null)
      setQueryHighlight(null)
      setQueryError((error as Error).message)
    } finally {
      setQueryBusy(false)
    }
  }

  const openSpatialQuery = () => {
    if (doc.dimension === '3d') {
      notify({ kind: 'error', text: '空间查询目前只在 2D 地图可用' })
      return
    }
    setQueryError(null)
    if (queryTargetId && !vectorTargets.some((item) => item.id === queryTargetId)) {
      setQueryTargetId(vectorTargets[0]?.id ?? '')
    } else if (!queryTargetId) {
      setQueryTargetId(vectorTargets[0]?.id ?? '')
    }
    setQueryOpen(true)
  }

  const currentQueryTarget = () => (
    vectorTargets.find((item) => item.id === queryTargetId) ?? vectorTargets[0]
  )

  const changeQueryTarget = (id: string) => {
    setQueryTargetId(id)
    setQueryResult(null)
    setQueryError(null)
    setQueryHighlight(null)
  }

  const changeQueryPredicate = (value: 'intersects' | 'within' | 'contains') => {
    setQueryPredicate(value)
    setQueryResult(null)
    setQueryError(null)
    setQueryHighlight(null)
  }

  const startQueryPick = (pick: 'point' | 'box') => {
    const target = currentQueryTarget()
    if (!target) {
      setQueryError('还没有可查询的矢量数据源')
      return
    }
    setQueryPickMode(pick)
    setQueryOpen(false)
    setEditTool(pick === 'point' ? 'query-point' : 'query-box')
  }

  const handleQueryPoint = (latlng: [number, number]) => {
    if (queryPickMode !== 'point') return
    const target = currentQueryTarget()
    setQueryPickMode(null)
    setEditTool('select')
    if (!target) return
    setQueryPoint(latlng)
    setQueryRect(null)
    void executeQuery(target, { type: 'Point', coordinates: [latlng[1], latlng[0]] })
  }

  const handleQueryBox = (bounds: MapBounds) => {
    if (queryPickMode !== 'box') return
    const target = currentQueryTarget()
    setQueryPickMode(null)
    setEditTool('select')
    if (!target) return
    setQueryRect(bounds)
    setQueryPoint(null)
    const [[south, west], [north, east]] = bounds
    void executeQuery(target, {
      type: 'Polygon',
      coordinates: [[[west, south], [east, south], [east, north], [west, north], [west, south]]],
    })
  }

  const runQueryViewport = () => {
    const target = currentQueryTarget()
    if (!target) return
    const bounds = zoomApi.current?.getBounds?.()
    if (!bounds) {
      setQueryError('当前地图拿不到视野范围（3D 地图暂不支持）')
      setQueryOpen(true)
      return
    }
    const [[south, west], [north, east]] = bounds
    void executeQuery(target, {
      type: 'Polygon',
      coordinates: [[[west, south], [east, south], [east, north], [west, north], [west, south]]],
    })
  }

  const runQuerySelected = () => {
    const target = currentQueryTarget()
    if (!target) return
    if (!vectorEditor.selected) {
      setQueryError('请先在地图上选择一个要素')
      setQueryOpen(true)
      return
    }
    void executeQuery(target, vectorEditor.selected.geometry as GeoJsonGeometry)
  }

  const addQueryResultToDraft = () => {
    if (!queryResult) return
    const count = vectorEditor.addFeatures(queryResult.matches.features, '查询命中')
    clearQuery()
    setQueryOpen(false)
    setEditTool('select')
    notify({ kind: 'ok', text: `已把 ${count} 个查询命中要素加入草稿` })
  }

  const openSaveDraft = () => {
    if (vectorEditor.empty) return
    setVectorSaveRequest({
      geojson: vectorEditor.draft,
      defaultName: '绘图草稿.geojson',
      title: '保存矢量草稿',
      clearDraft: true,
      style: vectorEditor.draftStyle,
    })
  }

  const clearDraft = () => {
    if (vectorEditor.empty) return
    if (!window.confirm(`清空草稿里的 ${vectorEditor.total} 个未保存要素？`)) return
    vectorEditor.clearDraft()
    setEditTool('pan')
  }

  const deleteSelectedDraft = () => {
    const draftId = vectorEditor.selected?.draftId
    if (!draftId) return
    vectorEditor.removeDraftFeature(draftId)
  }

  const restoreLayerStyle = useCallback((layerId: string, style: VectorStyle) => {
    setLayers((current) => current.map((layer) => (
      layer.id === layerId
        ? { ...layer, color: style.line.color, vectorStyle: copyVectorStyle(style) }
        : layer
    )))
  }, [setLayers])

  // 符号化页签跟着「选中的矢量图层」走：选中别的矢量层就自动换目标（旧层撤回未保存预览）；
  // 选中非矢量层或取消选择时收起页签，地图恢复服务里存着的样式
  useEffect(() => {
    if (!styleSession) return
    const selected = layers.find((layer) => layer.id === activeId)
    if (!selected || selected.kind !== 'vector') {
      restoreLayerStyle(styleSession.layerId, styleSession.saved)
      setStyleSession(null)
      return
    }
    if (selected.id === styleSession.layerId) return
    restoreLayerStyle(styleSession.layerId, styleSession.saved)
    const saved = copyVectorStyle(styleOfLayer(selected))
    setStyleSession({
      layerId: selected.id,
      serviceId: selected.service.id,
      saved,
      draft: copyVectorStyle(saved),
    })
  }, [activeId, layers, styleSession, restoreLayerStyle])

  const toggleStyle = () => {
    if (styleSession) {
      restoreLayerStyle(styleSession.layerId, styleSession.saved)
      setStyleSession(null)
      return
    }
    const layer = layers.find((item) => item.id === activeId && item.kind === 'vector')
    if (!layer) {
      notify({ kind: 'error', text: '先在「图上数据」里选中一个矢量图层，符号化才可选' })
      return
    }
    const saved = copyVectorStyle(styleOfLayer(layer))
    setStyleSession({
      layerId: layer.id,
      serviceId: layer.service.id,
      saved,
      draft: copyVectorStyle(saved),
    })
  }

  const changeStyleDraft = (next: VectorStyle) => {
    if (!styleSession) return
    setStyleSession({ ...styleSession, draft: next })
    // 先就地预览（改一个滑杆地图马上变）；点保存才写回服务
    patchLayer(styleSession.layerId, (layer) => ({
      ...layer,
      color: next.line.color,
      vectorStyle: next,
    }))
  }

  const resetStyleDraft = () => {
    if (!styleSession) return
    changeStyleDraft(defaultVectorStyle(styleSession.draft.line.color))
  }

  const saveStyleToService = async () => {
    const session = styleSession
    if (!session || styleSaving) return
    const service = services.find((item) => item.id === session.serviceId)
    if (!service || service.kind !== 'vector') {
      notify({ kind: 'error', text: '这个图层对应的矢量服务已经不在服务表里了' })
      return
    }
    setStyleSaving(true)
    try {
      const updated = await api.updateService(service.id, { vector_style: session.draft })
      const persisted = updated.vector_style ? copyVectorStyle(updated.vector_style) : copyVectorStyle(session.draft)
      setServices((current) => current.map((item) => (item.id === updated.id ? updated : item)))
      setLayers((current) => current.map((layer) => (
        layer.service.id === updated.id
          ? {
            ...layer, service: updated,
            ...(updated.vector_style
              ? { vectorStyle: copyVectorStyle(persisted), color: persisted.line.color }
              : {}),
          }
          : layer
      )))
      setStyleSession((current) => (
        current && current.layerId === session.layerId && current.serviceId === updated.id
          ? { ...current, saved: copyVectorStyle(persisted), draft: copyVectorStyle(persisted) }
          : current
      ))
      setServiceOpen((current) => (
        current && current.service.id === updated.id ? { ...current, service: updated } : current
      ))
      notify({ kind: 'ok', text: `已把「${updated.name}」的符号化保存到服务，入图和分享页都按这套画` })
    } catch (error) {
      notify({ kind: 'error', text: (error as Error).message })
    } finally {
      setStyleSaving(false)
    }
  }

  const showAnalysisOnMap = (result: SpatialAnalysisDto) => {
    const count = vectorEditor.addFeatures(result.geojson.features, `分析_${result.op}`)
    setAnalysisOpen(false)
    setEditTool('select')
    notify({ kind: 'ok', text: `已将分析结果加入草稿（${count} 个要素），可保存为文件` })
  }

  const saveAnalysisResult = (result: SpatialAnalysisDto) => {
    const labels: Record<string, string> = {
      buffer: '缓冲区', clip: '裁剪', intersect: '相交', union: '合并', difference: '差集',
    }
    const label = labels[result.op] ?? result.op
    setAnalysisOpen(false)
    setVectorSaveRequest({
      geojson: result.geojson,
      defaultName: `分析_${label}.geojson`,
      title: `保存分析结果（${label}）`,
      clearDraft: false,
    })
  }

  /** 保存弹窗落盘成功后的收口：目录没挂载就挂上，服务已存在就复用，再把结果层铺进地图 */
  const onVectorSaved = (saved: VectorSaveDto, path: string) => {
    const request = vectorSaveRequest
    setVectorSaveRequest(null)
    void run('vector-save', async () => {
      const norm = (value: string) => value.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
      const dir = path.replace(/[\\/][^\\/]*$/, '')
      const dirKey = norm(dir)
      const covered = roots.some((root) => {
        const key = norm(root)
        return dirKey === key || dirKey.startsWith(`${key}/`)
      })
      if (dir && !covered) {
        try {
          await api.mount(dir)
        } catch {
          // 目录挂载失败不挡保存结果：服务仍可直接发布
        }
      }
      const { services: fresh } = await api.services()
      setServices(fresh)
      const existing = fresh.find((item) => item.path && norm(item.path) === norm(path))
      const service = existing ?? await api.publish(path)
      if (!existing) await refreshServices()
      register(service)
      const { layers: prepared } = await layersOf(service)
      if (prepared.length === 0) {
        notify({ kind: 'ok', text: `已保存到 ${saved.path}，但这个文件没有可画的矢量图层` })
        return
      }
      prepared.forEach((layer, index) => {
        const override = request?.style && layer.kind === 'vector' ? request.style : undefined
        addLayer({
          ...layer,
          color: override?.line.color ?? layer.vectorStyle?.line.color
            ?? LAYER_COLORS[(layers.length + index) % LAYER_COLORS.length],
          ...(override ? { vectorStyle: override } : {}),
        })
      })
      setFit({ id: prepared[0].id, key: Date.now() })
      setEditTool('select')
      if (request?.clearDraft) vectorEditor.clearDraft()
      await refresh()
      notify({
        kind: 'ok',
        text: `已保存 ${saved.feature_count} 个要素并发布服务：${service.name}`,
      })
    })
  }

  /** 编辑器状态与回调：只在主图模式挂到地图上；分享页不会进编辑态 */
  const mapEditor = mode === 'map' && doc.dimension !== '3d' ? {
    state: {
      tool: editTool,
      draft: vectorEditor.draft,
      selected: vectorEditor.selected
        ? {
          layerId: vectorEditor.selected.layerId,
          index: vectorEditor.selected.index,
          ...(vectorEditor.selected.draftId ? { draftId: vectorEditor.selected.draftId } : {}),
        }
        : null,
      snap: vectorEditor.snap,
      draftStyle: vectorEditor.draftStyle,
      queryPoint,
      queryRect,
      highlight: queryHighlight,
    },
    callbacks: {
      onDraw: (geometry: GeoJsonGeometry) => {
        vectorEditor.setSelected(null)
        vectorEditor.addGeometry(geometry)
      },
      onSelect: (pick: SelectedFeature | null) => {
        vectorEditor.setSelected(pick)
        if (pick && pick.layerId !== DRAFT_LAYER_ID) setActiveId(pick.layerId)
      },
      onQueryPoint: handleQueryPoint,
      onQueryBox: handleQueryBox,
      onEscape: () => {
        if (queryPickMode) setQueryPickMode(null)
        setEditTool('pan')
      },
    },
  } : null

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

  /** 刚发布/重新发布的 service 立刻进列表：已有同 id 就替换成最新配置，不再留旧 rev */
  const register = (service: ServiceDto) => setServices((current) => (
    current.some((item) => item.id === service.id)
      ? current.map((item) => (item.id === service.id ? service : item))
      : [...current, service]))

  /** 服务入图：单个/多个图层怎么准备全交给 `layersOf`，这里只负责接线与提示 */
  const onAddService = (service: ServiceDto) => run('add', async () => {
    register(service)
    if (service.kind === 'table') {
      // 表不是地理数据：没有范围、没有瓦片，**加不进图层**。它挂进「图上数据」的「表」里：
      // 只能看属性、给图表出数，不会变成一层、也不上地图
      doc.setTables((current) => (current.includes(service.id) ? current : [...current, service.id]))
      notify({ kind: 'ok', text: `已把表「${service.name}」加入图上数据（不进图层，只能看属性、出图表）` })
      return
    }
    if (service.kind === 'terrain') {
      // 地形服务不是叠加图层：加入三维地图就直接成为地形（不挂 layers、不自动改相机）
      if (service.stale) {
        notify({ kind: 'error', text: `地形服务「${service.name}」的地形文件不在了，请重新用 DEM 转地形生成` })
        return
      }
      if (doc.dimension !== '3d') {
        notify({ kind: 'error', text: `地形服务只能加入三维地图：「${service.name}」先新建或打开一张三维地图再加` })
        return
      }
      if (terrainId === service.id) {
        notify({ kind: 'ok', text: `「${service.name}」已经是这张图的地形` })
        return
      }
      const hadTerrain = Boolean(terrainId)
      setTerrainId(service.id)
      notify({
        kind: 'ok',
        text: hadTerrain
          ? `已把三维地形换成「${service.name}」`
          : `已把「${service.name}」加入地图，直接作为三维地形`,
      })
      return
    }
    if (service.source === 'gee' && (service.gee?.layers.length ?? 0) === 0) {
      // 无出图层算子的 GEE 链：不产瓦片，点击 = 看最终对象的 getInfo 结果树
      setGeeInfoService(service)
      return
    }
    const { layers: prepared, note } = await layersOf(service)
    if (prepared.length === 0) return
    prepared.forEach((layer, index) => {
      addLayer({
        ...layer,
        color: layer.vectorStyle?.line.color
          ?? LAYER_COLORS[(layers.length + index) % LAYER_COLORS.length],
      })
    })
    setFit({ id: prepared[0].id, key: Date.now() })
    notify({ kind: 'ok', text: note })
  })

  /** 已发布 GEE 服务改配置后：服务表换新对象；图上属于它的子图层按新 rev / 新范围刷新，去掉已删的、补上新加的 */
  const refreshGeeOnMap = (updated: ServiceDto) => {
    const onMap = layers.some((layer) => layer.service.id === updated.id)
    if (!onMap) {
      notify({ kind: 'ok', text: `已重新发布 GEE 服务：${updated.name}` })
      return
    }
    void run('gee-update', async () => {
      const { layers: prepared } = await layersOf(updated)
      if (prepared.length === 0) {
        removeLayersOfService(updated.id)
        notify({
          kind: 'ok',
          text: `已重新发布「${updated.name}」：没有出图层算子，地图上的旧图层已移除`,
        })
        setGeeInfoService(updated)
        return
      }
      setLayers((current) => {
        const fresh = new Map(prepared.map((layer) => [layer.sublayer ?? '', layer]))
        const seen = new Set<string>()
        const next: Layer[] = []
        for (const layer of current) {
          if (layer.service.id !== updated.id) {
            next.push(layer)
            continue
          }
          const candidate = fresh.get(layer.sublayer ?? '')
          if (!candidate) continue
          seen.add(candidate.sublayer ?? '')
          next.push({
            ...candidate,
            id: layer.id,
            visible: layer.visible,
            opacity: layer.opacity,
            color: candidate.vectorStyle?.line.color ?? layer.color,
            ...(typeof layer.legendVisible === 'boolean'
              ? { legendVisible: layer.legendVisible } : {}),
          })
        }
        for (const item of prepared) {
          const key = item.sublayer ?? ''
          if (seen.has(key)) continue
          next.push({
            ...item,
            color: item.vectorStyle?.line.color ?? LAYER_COLORS[next.length % LAYER_COLORS.length],
          })
        }
        return next
      })
      setActiveId((current) => (
        current && prepared.some((layer) => layer.id === current) ? current : null))
      setFit({ id: prepared[0].id, key: Date.now() })
      notify({
        kind: 'ok',
        text: `已重新发布「${updated.name}」：已更新地图上的 ${prepared.length} 个图层`,
      })
    })
  }

  /** 发布 GEE 服务成功：登记进服务列表；有出图层就直接以全部子图层入图，否则打开结果树。
   *  编辑已发布服务走 updated：原地更新同 id 服务，已在图上的 GEE 图层跟着换成新配置。 */
  const onGeePublished = (service: ServiceDto, mode: 'created' | 'updated' = 'created') => {
    setGeePublish(null)
    register(service)
    if (mode === 'updated') {
      refreshGeeOnMap(service)
      return
    }
    if ((service.gee?.layers.length ?? 0) > 0) {
      void onAddService(service)
    } else {
      setGeeInfoService(service)
      notify({ kind: 'ok', text: `已发布「${service.name}」：没有出图层算子，已打开 getInfo 结果树` })
    }
  }

  /* 开始页「从地图打开」：等新草稿就绪后把带过来的服务放进这张 2D 图。
     boot 会把地址里的查询参数洗掉，所以 id 在第一次渲染时先抓进 ref。 */
  useEffect(() => {
    if (!doc.ready || !pendingDraftAdd.current) return
    const sid = pendingDraftAdd.current
    pendingDraftAdd.current = null
    void (async () => {
      try {
        const { services: fresh } = await api.services()
        setServices(fresh)
        const service = fresh.find((item) => item.id === sid)
        if (!service) {
          notify({ kind: 'error', text: '要从地图打开的服务已经不存在了' })
          return
        }
        await onAddService(service)
      } catch (error) {
        notify({ kind: 'error', text: `从地图打开服务失败：${(error as Error).message}` })
      }
    })()
    // 只在草稿就绪那一次执行；onAddService 每次渲染都是新函数，靠 ref 防止重复
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc.ready])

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
      notify({ kind: 'ok', text: `已发布并放到左侧展示区（分享页）：${service.name}` })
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
      // GEE 服务可能占多个子图层，按服务 id 一次摘干净
      removeLayersOfService(service.id)
      if (service.kind === 'terrain' && terrainId === service.id) setTerrainId(null)
      // 服务没了：图上的「表」和用它出数的图表也跟着摘掉，别留指向空气的引用
      doc.setTables((current) => current.filter((id) => id !== service.id))
      doc.setCharts((current) => current.filter((chart) => chart.service !== service.id))
      await refreshServices()
      notify({ kind: 'ok', text: `已删除服务：${service.name}` })
    })
  }

  /** 服务表换成新对象，图上属于它的那一层（GEE 可能多层）跟着换 */
  const applyServiceUpdate = (updated: ServiceDto, change?: (layer: Layer) => Layer) => {
    setServices((current) => current.map((item) => (item.id === updated.id ? updated : item)))
    setLayers((current) => current.map((layer) => {
      if (layer.service.id !== updated.id) return layer
      return change ? change(layer) : { ...layer, service: updated }
    }))
  }

  /** 服务详情里改完渲染：服务表换成新对象，已在图上的那层换瓦片与图例 */
  const onServiceSaved = async (updated: ServiceDto) => {
    setServiceOpen((current) => ({ service: updated, tab: current?.tab }))
    if (updated.kind === 'vector') {
      // 矢量服务：可视化页保存的是符号化 + 图例，直接把新样式同步到图上所有同服务图层，
      // 已经开着「符号化」页签的话，草稿也回到服务刚存下的那一份（不再另去请求栅格 spec）
      const style = updated.vector_style ? copyVectorStyle(updated.vector_style) : null
      setServices((current) => current.map((item) => (item.id === updated.id ? updated : item)))
      setLayers((current) => current.map((layer) => (
        layer.service.id === updated.id
          ? {
            ...layer, service: updated,
            vectorStyle: style ?? undefined,
            ...(style ? { color: style.line.color } : {}),
          }
          : layer
      )))
      if (style) {
        setStyleSession((current) => (
          current && current.serviceId === updated.id
            ? { ...current, saved: copyVectorStyle(style), draft: copyVectorStyle(style) }
            : current
        ))
      }
      return
    }
    const onMap = layers.some((layer) => layer.service.id === updated.id)
    applyServiceUpdate(updated)
    if (!onMap || updated.source === 'gee') return
    try {
      const spec = updated.source === 'external' ? null : await api.serviceSpec(updated.id)
      patchLayer(updated.id, (layer) => ({
        ...layer, tiles: tilesOf(updated), spec: spec ?? layer.spec,
      }))
    } catch (error) {
      notify({ kind: 'error', text: (error as Error).message })
    }
  }

  /** 图层改名 = 改服务名（图层没有自己的名字，名字只在服务上；GEE 子图层不参与改名） */
  const onRename = async (id: string, name: string) => {
    try {
      const serviceId = id.includes(':') ? id.slice(0, id.indexOf(':')) : id
      const service = await api.updateService(serviceId, { name })
      applyServiceUpdate(service)
    } catch (error) {
      notify({ kind: 'error', text: (error as Error).message })
    }
  }

  /** 服务的「更多/详情」：GEE 服务打开发布弹窗并按已发布配置回填（改条件重新发布），其它走服务详情 */
  const openServiceDetails = (service: ServiceDto) => {
    if (service.source === 'gee') {
      if (!service.gee || service.gee.dataset_type === 'table' || service.kind === 'vector') {
        setGeeInfoService(service)
        return
      }
      setGeePublish({
        initial: {
          datasetId: service.gee.dataset_id,
          datasetType: service.gee.dataset_type,
          service,
        },
      })
      return
    }
    setServiceOpen({ service })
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
      // 被级联删掉的服务里可能有挂在图上的表：一起摘掉
      doc.setTables((current) => current.filter(
        (id) => next.some((item) => item.id === id && item.kind === 'table')))
      // 图表依赖表服务：表服务被级联删了，这些图也留不住，一并清掉
      doc.setCharts((current) => current.filter(
        (chart) => next.some((item) => item.id === chart.service)))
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
  /** 落点是 dock 的图：分享页归「图表区」控件；主图里像图例那样浮在地图上，不占展示区 */
  const dockCharts = board.filter((chart) => chart.slot === 'dock')
  /* 左右两条排哪些图：slot 过滤是"文档怎么排"的事，归这里。
     展示区只拿一串已经挑好的孩子，不再自己按 slot 认图 */
  const leftCharts = board.filter((chart) => chart.slot === 'left')
  const rightCharts = board.filter((chart) => chart.slot === 'right')
  /** 「图上数据」里的「表」：挂上来的表（doc.tables）∪ 图表在用的表——
   *  老文档只记了 charts 没记 tables 的也认。共享页「添加图表」只从这一份里挑 */
  const tableIds = mapDataTableIds(doc.tables, board)
  const tableServices = tableIds
    .map((id) => services.find((service) => service.id === id && service.kind === 'table'))
    .filter((service): service is ServiceDto => !!service)

  // 窗格只是主图的形态；分享页上一切皆控件——图层管理器与目录都挂在分享布局的角上
  const catalogInPane = mode === 'map' && prefs.catalogVisible && prefs.catalogForm === 'pane'
  const layersInPane = mode === 'map' && prefs.layersVisible && prefs.layersForm === 'pane'
  const catalogPaneSide = prefs.catalogPane
  const layersPaneSide = prefs.layersPane
  /** 主图里钉右边的目录归「右侧窗格」那一列管（和工具箱合住一列，底部页签切）；
     钉左边时还是自己单独一列（Sidebar form="pane"） */
  const catalogRight = catalogInPane && catalogPaneSide === 'right'
  const catalogPaneAlone = catalogInPane && !catalogRight
  /** 工具箱的右侧窗格形态；整列开不开 = 两页里任一页要露面 */
  const toolsRight = mode === 'map' && prefs.dockVisible && prefs.dockForm === 'right'
  /** 右侧窗格的页签：开着的那几页才画，顺序固定「工具、目录」；
     当前页记在 prefs.rightTab，记的那页被关掉了就退到第一页 */
  const rightTabs: RightTabSpec[] = [
    ...(toolsRight ? [{ key: 'tools' as const, label: '工具', icon: <ToolIcon size={13} /> }] : []),
    ...(catalogRight ? [{ key: 'catalog' as const, label: '目录', icon: <FolderIcon size={13} /> }] : []),
  ]
  const rightTab: RightTab = rightTabs.some((item) => item.key === prefs.rightTab)
    ? prefs.rightTab
    : (rightTabs[0]?.key ?? 'catalog')
  /** 分享页图例区里该摆哪几份图例：图层可见 + 这一层在这张图上出图例
   *  （layer.legendVisible 单独开关过听层的，没写过继承服务 legend.visible） */
  const legendShown = layers.filter((layer) => layer.visible && legendVisibleOf(layer))
  /** 分享页左右展示区：开没开看 share 布局；分享预览里栏开着就成列（没图时给一句空态提示）。
   *  展示区是**分享页专属**的：主图（工作区）里不再渲染左右展示区 */
  const shareLeftCol = shareView.boardLeft.on
  const shareRightCol = shareView.boardRight.on
  /** 舞台两边的"让位"距离：只看分享页里左右区在不在（主图没有展示区，不让位） */
  const stageBoardLeft = mode === 'share' && shareLeftCol
  const stageBoardRight = mode === 'share' && shareRightCol
  /** 分享页底图署名：底图自带的那句 + 外部服务的名字。
   *  分享页上不画 Leaflet 原生那行（它只会钉在右下、没法当控件摆），改由「署名」控件按角摆 */
  const attribText = [
    base?.attribution ?? '',
    ...layers.filter((layer) => layer.service.source === 'external')
      .map((layer) => layer.service.name),
  ].filter(Boolean).join(' · ').replace(/&copy;/g, '©')

  /** 目录这一整份内容：侧栏、窗格、右侧窗格共用这一份 */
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
    onOpenService: openServiceDetails,
    onDeleteService,
    /* 「服务 → 数据服务」抬头那个 + ：开「添加服务」浮层，和功能区的按钮同一层 */
    onAddServiceOpen: () => setWantAddService(Date.now()),
    onPublishUrl,
    /* 目录 → 服务 里点一张底图：既是"切过去"，也是"挂回来"（叉掉之后还从这儿拿） */
    onBase: chooseBase,
    // 目录里的工程文件：点一下就是打开那张图（和工作台开图同一条路）
    onOpenMap: (path) => { void doc.openPath(path) },
  }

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

  const createNewMap = useCallback((dimension: MapDimension) => {
    doc.newDraft(dimension)
    setMode('map')
    setBackstage(false)
    setNewMapOpen(false)
  }, [doc])

  /** 分享页不需要先发布就能看：它和主图共用一块画布、一份数据，只是换了观众视角。
   *  链接是另一件事——「发布」才拍快照、给外面一条地址 */
  const goShare = useCallback(() => { setMode('share') }, [])

  /** 这张图挂出去过没有：有 token 就把「打开链接 / 取消」亮出来 */
  useEffect(() => {
    let alive = true
    if (!doc.id) { setShareToken(null); return }
    void api.maps()
      .then(({ maps }) => {
        if (alive) setShareToken(maps.find((item) => item.id === doc.id)?.shares?.[0] ?? null)
      })
      .catch(() => { /* 读不到就当没发布：还能发一次 */ })
    return () => { alive = false }
  }, [doc.id, mode])

  const publishShare = useCallback(() => {
    if (!doc.id) {
      notify({ kind: 'error', text: '草稿还没有工程文件：先保存一次，再发布共享页' })
      return
    }
    const first = !shareToken
    const dirty = doc.dirty
    setShareBusy('publish')
    // 快照拍的是服务端那一版文档：刚摆好的分享布局还在草稿里，先写回去再拍，
    // 不然「发布」拍到的是旧布局（观众看到的还是上一次那一屏）
    void (dirty ? doc.save() : Promise.resolve(null))
      .then((saved) => {
        if (dirty && !saved) throw new Error('保存没有成功，快照没拍')
        return api.mapShare(doc.id as string)
      })
      .then((share) => {
        setShareToken(share.token)
        notify({ kind: 'ok', text: first ? '已发布共享页' : '快照重拍好了，链接没变' })
      })
      .catch((error) => notify({
        kind: 'error', text: error instanceof Error ? error.message : '发布失败',
      }))
      .finally(() => setShareBusy(null))
  }, [doc, notify, shareToken])

  const revokeShare = useCallback(() => {
    if (!shareToken) return
    void api.shareRevoke(shareToken)
      .then(() => {
        setShareToken(null)
        notify({ kind: 'ok', text: '分享已取消，链接立刻失效' })
      })
      .catch((error) => notify({
        kind: 'error', text: error instanceof Error ? error.message : '取消失败',
      }))
  }, [notify, shareToken])

  /** 打开只读分享页：浏览器里开新标签页；桌面壳里 window.open 不生效，交给 Rust 壳用系统默认浏览器打开 */
  const openShare = useCallback(() => {
    if (!shareToken) return
    const url = new URL(api.shareUrl(shareToken), window.location.href).href
    if (!isDesktopShell()) {
      window.open(url, '_blank', 'noopener')
      return
    }
    void invoke('open_external', { url }).catch((error) => {
      const detail = error instanceof Error ? error.message : String(error ?? '')
      notify({ kind: 'error', text: detail ? `浏览器没能打开：${detail}` : '浏览器没能打开' })
    })
  }, [notify, shareToken])

  const setShareWidget = useCallback((key: ShareWidgetKey, on: boolean) => {
    setShareView((current) => ({ ...current, [key]: { ...current[key], on } }))
    // 重新打开控件时面板给展开态：之前点合了是上一下的事，不该带到下一次开
    if (on && (key === 'layers' || key === 'catalog')) {
      setSharePanel((current) => ({ ...current, [key]: true }))
    }
  }, [])
  const setShareCorner = useCallback((key: ShareWidgetKey, corner: string) => {
    setShareView((current) => ({ ...current, [key]: { ...current[key], corner } }))
  }, [])
  /** 分享页左右展示区：只有开关，左区贴左、右区贴右，没有角位可选 */
  const setShareBoard = useCallback((key: ShareColumnKey, on: boolean) => {
    setShareView((current) => ({ ...current, [key]: { on } }))
  }, [])

  /** 功能区的「分析」点名开算子：先保证工具条在（整条显示 + 没被收起），再点它那一项 */
  const openTool = useCallback((op: 'cog' | 'mosaic' | 'expression' | 'terrain' | 'slope') => {
    setWantOp({ op, key: Date.now() })
    // 右侧窗格形态下还要把页签拨到「工具」，不然算子开在背后那一页上
    updatePrefs({ dockVisible: true, dockClosed: false, rightTab: 'tools' })
  }, [])

  /** 工具条里产物落盘/发布后的统一刷新：目录能看见新文件，服务列表能看见新地形服务 */
  const refreshDock = useCallback(async () => {
    await Promise.all([refresh(), refreshServices()])
  }, [refresh, refreshServices])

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

  /** 分享页四角托盘：同角的控件叠成一列，顺序照 SHARE_WIDGET_KEYS 清单（从上往下）。
   *  分享页上一切皆控件——缩放、图层管理器、目录、图例区、图表区、底图署名都从这儿摆 */
  const shareTray = (corner: string): ReactNode[] => {
    const items: ReactNode[] = []
    for (const item of SHARE_WIDGET_KEYS) {
      const widget = shareView[item.key]
      if (!widget.on || widget.corner !== corner) continue
      let body: ReactNode = null
      if (item.key === 'zoom') {
        body = (
          <ZoomPad onZoom={(delta) => {
            if (delta > 0) zoomApi.current?.in()
            else zoomApi.current?.out()
          }} />
        )
      } else if (item.key === 'layers') {
        /* 角上小方块按钮常驻（和缩放、目录把手同一副壳），点它显/隐图层管理器面板；
           面板自己不带叉——开关只认这颗常驻按钮（Viewer 控件版同一个语义） */
        const open = sharePanel.layers
        body = (
          <>
            <button className={`mgis-cube mgis-sharew-cube${open ? ' is-on' : ''}`}
                    title={open ? '收起图层管理器' : '展开图层管理器'}
                    aria-label={open ? '收起图层管理器' : '展开图层管理器'}
                    aria-expanded={open}
                    onClick={() => setSharePanel((cur) => ({ ...cur, layers: !cur.layers }))}>
              <StackIcon size={16} />
            </button>
            {open && (
              <LayerPanel corner={corner as Corner}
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
                          onOpen={openServiceDetails}
                          onRemove={removeLayer}
                          onClear={clearLayers}
                          tileIssues={tileIssues} />
            )}
          </>
        )
      } else if (item.key === 'catalog') {
        const open = sharePanel.catalog
        body = (
          <>
            <button className={`mgis-cube mgis-sharew-cube${open ? ' is-on' : ''}`}
                    title={open ? '收起目录' : '展开目录'}
                    aria-label={open ? '收起目录' : '展开目录'}
                    aria-expanded={open}
                    onClick={() => setSharePanel((cur) => ({ ...cur, catalog: !cur.catalog }))}>
              <FolderIcon size={16} />
            </button>
            {open && (
              <Sidebar form="dock" corner={corner as Corner}
                       tab={catalogTab} onTab={setCatalogTab} {...catalog} />
            )}
          </>
        )
      } else if (item.key === 'legend') {
        body = legendShown.length > 0 ? (
          <div className="mgis-share-legendstack">
            {legendShown.map((layer) => (
              <LegendBox key={layer.id} layer={layer}
                         onEdit={() => setServiceOpen({ service: layer.service, tab: 'render' })}
                         onRemove={() => removeLegend(layer)} />
            ))}
            {/* 已经有图例了，接着加：同一个「添加图例」浮层，已加过的层置灰 */}
            <button className="mgis-legend-add" title="继续添加图例" aria-label="继续添加图例"
                    onClick={() => setLegendPickOpen(true)}>
              <PlusIcon size={12} /><span>添加图例</span>
            </button>
          </div>
        ) : (
          /* 图例区空着：留一张虚线 dock 占住这个角，代表"图例会摆在这儿"；
             角上的 + 打开「添加图例」浮层，从当前图层里挑一个服务加图例 */
          <div className="mgis-legend-dock" role="group" aria-label="图例区">
            <span className="mgis-legend-dock-title">
              <PanelIcon size={13} /><b>图例区</b>
            </span>
            <span className="mgis-legend-dock-note">还没有图例</span>
            <button className="mgis-legend-dock-add" title="从当前图层里选一个加图例"
                    aria-label="添加图例" onClick={() => setLegendPickOpen(true)}>
              <PlusIcon size={13} />
            </button>
          </div>
        )
      } else if (item.key === 'chart') {
        body = dockCharts.length > 0 ? (
          <div className="mgis-chart-dock is-share">
            <ChartTiles charts={dockCharts} services={services}
                        onRemove={(id) => { chartOps.detach(id) }}
                        onMove={(id, slot) => { chartOps.move(id, slot) }} />
          </div>
        ) : (
          /* 图表区空着：和图例区同一种虚线 dock，+ 打开「添加图表」浮层，
             从图上数据里挑一张表把图摆进图表区 */
          <div className="mgis-chart-dock-empty" role="group" aria-label="图表区">
            <span className="mgis-legend-dock-title">
              <PanelIcon size={13} /><b>图表区</b>
            </span>
            <span className="mgis-legend-dock-note">还没有图表</span>
            <button className="mgis-legend-dock-add" title="从图上数据的表里挑一张摆进图表区"
                    aria-label="添加图表" onClick={() => setChartPick('dock')}>
              <PlusIcon size={13} />
            </button>
          </div>
        )
      } else if (item.key === 'attributor') {
        if (attribText) {
          body = <div className="mgis-attrib" title="底图与服务署名">{attribText}</div>
        }
      }
      if (body) {
        items.push(
          <div className="mgis-sharew-item" key={item.key} data-share-widget={item.key}>{body}</div>,
        )
      }
    }
    return items
  }

  return (
    <div className={`mgis-app${backstage ? ' is-backstage' : ''}`}>
      <NavBar theme={theme} onTheme={flipTheme} onPrefs={() => setPrefsOpen(true)}
              onHome={() => { window.location.href = '/' }}
              onNew={() => setNewMapOpen(true)}
              onOpenMap={openMapPicker}
              onSaveAs={saveAs}
              onShare={goShare}
              onBackstage={() => setBackstage(true)}
              onConnect={connectFolder}
              onAddPath={onMount}
              onAddData={() => setAddDataOpen(true)}
              onPublishUrl={onPublishUrl}
              onSearchGeeDatasets={() => setGeeSearchOpen(true)}
              onOpenGeeAssets={() => setGeeAssetsOpen(true)}
              onPublishGeeService={() => setGeePublish({ initial: null })}
              onDownloadGeeImage={() => setGeeDownloadOpen(true)}
              wantAddService={wantAddService}
              mode={mode}
              shareView={shareView}
              onShareWidget={setShareWidget}
              onShareCorner={setShareCorner}
              onShareBoard={setShareBoard}
              onWorkspace={() => setMode('map')}
              shareToken={shareToken}
              shareBusy={shareBusy === 'publish'}
              onPublishShare={publishShare}
              onOpenShare={openShare}
              onRevokeShare={revokeShare}
              onRefresh={() => { void refresh() }}
              catalogOpen={prefs.catalogForm === 'pane' ? prefs.catalogVisible : catalogOpen}
              onCatalog={() => {
                // 窗格形态的目录是一整列，开合等于"这一列在不在"；侧栏/浮层只管推拉开合
                if (prefs.catalogForm === 'pane') updatePrefs({ catalogVisible: !prefs.catalogVisible })
                else setCatalogOpen((value) => !value)
              }}
              onBasemap={() => updatePrefs({ layersVisible: true, layersForm: 'pane' })}
              basemapIds={basemapIds}
              onBasemapPick={chooseBase}
              onTool={openTool}
              toolsOn={prefs.dockVisible && prefs.dockForm === 'right' && rightTab === 'tools'}
              onTools={() => updatePrefs(
                prefs.dockVisible && prefs.dockForm === 'right' && rightTab === 'tools'
                  ? { dockVisible: false }
                  : { dockVisible: true, dockForm: 'right', rightTab: 'tools', dockClosed: false })}
              edit={{
                tool: editTool,
                onTool: selectEditTool,
                snap: vectorEditor.snap,
                onSnap: () => vectorEditor.setSnap((value) => !value),
                draftCount: vectorEditor.total,
                onSaveDraft: openSaveDraft,
                onClearDraft: clearDraft,
                styleOpen,
                onStyle: toggleStyle,
                styleTarget,
                style: styleDraft,
                styleDirty,
                styleSaving,
                onStyleChange: changeStyleDraft,
                onStyleReset: resetStyleDraft,
                onStyleSave: () => void saveStyleToService(),
                onQuery: openSpatialQuery,
                onAnalysis: () => setAnalysisOpen(true),
                onIndex: () => setIndexOpen(true),
              }}
              toolOn={prefs.dockVisible && prefs.dockForm === 'float' && !prefs.dockClosed}
              onToolBar={() => updatePrefs(prefs.dockVisible && prefs.dockForm === 'float' && !prefs.dockClosed
                ? { dockVisible: false }
                : { dockVisible: true, dockForm: 'float', dockClosed: false })}
              dockAt={prefs.dockAxis === 'h'
                ? (prefs.dockY === 'top' ? 'top' : 'bottom')
                : (prefs.dockX === 'left' ? 'left' : 'right')}
              onDockAt={(at: DockEdge) => updatePrefs(
                at === 'top' || at === 'bottom'
                  ? { dockAxis: 'h', dockY: at === 'top' ? 'top' : 'bottom' }
                  : { dockAxis: 'v', dockX: at },
              )}
              panes={[
                {
                  key: 'layers', label: MAP_DATA_TITLE,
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
                    : { catalogVisible: true, catalogForm: 'pane', rightTab: 'catalog' }),
                },
                {
                  // 工具箱：窗格形态占一列（底部窗格贴地图列下沿 / 右侧窗格和目录共用右边那一列、底部页签切）
                  key: 'tools', label: '工具箱',
                  on: prefs.dockVisible && (prefs.dockForm === 'pane' || prefs.dockForm === 'right'),
                  toggle: () => updatePrefs(prefs.dockVisible && (prefs.dockForm === 'pane' || prefs.dockForm === 'right')
                    ? { dockVisible: false }
                    : { dockVisible: true, dockForm: 'right', rightTab: 'tools', dockClosed: false }),
                },
              ]}
              map={{
                name: doc.name,
                dimension: doc.dimension,
                draft: doc.id === null,
                dirty: doc.dirty,
                saving: doc.saving,
                onSave: () => { void doc.save() },
              }} />

      <div className="mgis-body">
        {/* 侧栏常驻渲染、靠宽度开合：这样收起也有过渡（卸载就没得过渡了），
            页签和树的展开状态也能留着 */}
        {mode === 'map' && prefs.catalogVisible && prefs.catalogForm === 'sidebar' && (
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

        {/* 目录窗格：主图里钉在 prefs 说的那一边（钉右边时归下面的右侧窗格统一管）。
            分享页的目录不是窗格——它是分享页签里的一件控件，按角摆（见下面的 shareTray） */}
        {catalogPaneAlone && (
          <Sidebar
            form="pane"
            side={catalogPaneSide}
            onClose={() => updatePrefs({ catalogVisible: false })}
            tab={catalogTab}
            onTab={setCatalogTab}
            {...paneSize('catalog')}
            {...catalog}
          />
        )}

        {/* 图上数据窗格（原图层窗格）：照 ArcGIS Pro 的「内容」窗格，贴一边占一整列，地图跟着让位。
           底图 / 叠加图层 / 表都在这；表只看属性、不进图层。
           和浮层是同一个 LayerPanel，只是换了个不带自己抬头的壳——表只在窗格里列 */}
        {layersInPane && (
          <LayerPane
            side={layersPaneSide}
            layers={layers}
            tables={tableServices}
            /** 表行：只可查看属性——直接落在服务详情的「属性表」页 */
            onOpenTable={(service) => setServiceOpen({ service, tab: 'table' })}
            activeId={activeId}
            baseId={baseId}
            bases={basemapIds}
            onBase={chooseBase}
            onRemoveBase={removeBase}
            dimension={doc.dimension}
            terrainId={terrainService?.id ?? null}
            terrainName={terrainService?.name ?? null}
            onClearTerrain={() => setTerrainId(null)}
            terrainIssue={terrainIssue}
            onActive={setActiveId}
            onToggle={toggle}
            onOpacity={setOpacity}
            onMove={move}
            onReorder={reorder}
            onRename={onRename}
            onLocate={onLocate}
            onOpen={openServiceDetails}
            onRemove={removeLayer}
            onClear={clearLayers}
            tileIssues={tileIssues}
            {...paneSize('layers')}
            onClose={() => updatePrefs({ layersVisible: false })}
          />
        )}

        {/* 右侧窗格（只在主图）：同一列两页——「工具」是工作区自有的算子工具箱，
            「目录」是数据来源/服务；底部页签在这两页间切。工具不进共享页，所以分享页永远不画它 */}
        {(toolsRight || catalogRight) && (
          <RightPane
            tabs={rightTabs}
            tab={rightTab}
            onTab={(tab) => updatePrefs({ rightTab: tab })}
            tools={toolsRight ? (
              <OperationDock
                form="right"
                axis={prefs.dockAxis}
                x={prefs.dockX}
                y={prefs.dockY}
                closed={prefs.dockClosed}
                onClosed={(dockClosed) => updatePrefs({ dockClosed })}
                onHide={() => updatePrefs({ dockVisible: false })}
                cubeRef={dockCube}
                want={wantOp}
                roots={roots}
                onAddService={onAddService}
                onRefresh={refreshDock}
                notify={notify}
              />
            ) : null}
            catalog={catalogRight ? (
              <CatalogBody
                {...catalog}
                tab={catalogTab ?? 'files'}
                onTab={(next) => setCatalogTab(next)}
              />
            ) : null}
            {...paneSize('catalog')}
            onClose={() => updatePrefs({ catalogVisible: false, dockVisible: false })}
          />
        )}

        {/* 地图侧栏已去掉：这一列原本装"新建/保存/最近工程/打开工程"，
            和标题栏的胶囊 + 功能区「开始」+ 文件后台页三处重复，白占 260px */}

        {/* 地图列：画布舞台 + 贴着它下沿的「工具箱」窗格。两样竖着排，
            工具箱一开，舞台变矮、地图让位——和左右两侧的窗格一个语言 */}
        <div className="mgis-mapcol">
        {/* 分享页那一身衣服多带一个 is-share：Leaflet 原生那行底图署名在分享页藏掉，
            改由「署名」控件按角摆（原生那行只会钉在右下，没法当控件） */}
        <div className={`mgis-stage${mode === 'share' ? ' is-share' : ''}`}
             style={{
               // 展示区的宽度和"被推开的距离"是同一个数，写在变量里免得两处对不上。
               // 栏一开，四角的东西往里让——这就是"侧栏把控件推出来"的那一步
               // 三栏按 26:48:26 分：比例固定，宽屏上就跟着一起长，不再压 460 上限。
              // 只留一个下限给很窄的窗口兜底——26vw 在那时候窄到放不下类目名。
              ['--mgis-showcase-w' as string]: 'max(210px, 26vw)',
               ['--mgis-tray-l' as string]:
                 stageBoardLeft ? 'calc(var(--mgis-showcase-w) + 10px)' : '0px',
               ['--mgis-tray-r' as string]:
                 stageBoardRight ? 'calc(var(--mgis-showcase-w) + 10px)' : '0px',
             }}>
        {notice && (
          <div className={`mgis-toast mgis-toast--${notice.kind}`}>{notice.text}</div>
        )}

        {doc.ready && (
          <MapCanvas layers={layers} fit={fit} base={base} jump={jump}
                     engine={mapEngineOf(doc.dimension)}
                     terrain={canvasTerrain}
                     editor={mapEditor}
                     onView={setCamera}
                     onTileIssuesChange={setTileIssues}
                     onHandle={(handle) => { zoomApi.current = handle }} />
        )}

        {mode === 'map' && doc.ready && vectorEditor.selected && (
          <VectorEditHud
            selected={vectorEditor.selected}
            selectionLayerName={vectorEditor.selected.layerId === DRAFT_LAYER_ID
              ? '绘图草稿'
              : layers.find((layer) => layer.id === vectorEditor.selected?.layerId)?.service.name ?? '图层'}
            canDeleteSelected={vectorEditor.selected.layerId === DRAFT_LAYER_ID}
            onDeleteSelected={deleteSelectedDraft}
            onClearSelection={() => vectorEditor.setSelected(null)}
          />
        )}

        {/* 左右展示区：**分享页专属**——工作区（主图）里不渲染展示区，也没有展示区开关。
            分享预览里常驻渲染、靠 open 收放宽度——点分享页签的左区/右区才有 0.26s 的展开/收起动画；
            栏头带「+」：从图上数据里挑一张表，把它的图摆进这一栏。
            里面只排图，空栏给一句提示；目录与图层管理器各归各的角控件，不混进展示区 */}
        {mode === 'share' && (
          <Showcase side="left" open={shareLeftCol} count={leftCharts.length}
                    onAdd={() => setChartPick('left')}
                    addTitle="从图上数据里挑一张图表，摆进左侧展示区">
            {leftCharts.length === 0
              && <ShowcaseEmpty hint="点栏头的 + 从图上数据里挑一张，或把图表挪到左侧展示区" />}
            <ChartTiles charts={leftCharts} services={services}
                        onRemove={(id) => { chartOps.detach(id) }}
                        onMove={(id, slot) => { chartOps.move(id, slot) }} />
          </Showcase>
        )}
        {mode === 'share' && (
          <Showcase side="right" open={shareRightCol} count={rightCharts.length}
                    onAdd={() => setChartPick('right')}
                    addTitle="从图上数据里挑一张图表，摆进右侧展示区">
            {rightCharts.length === 0
              && <ShowcaseEmpty hint="点栏头的 + 从图上数据里挑一张，或把图表挪到右侧展示区" />}
            <ChartTiles charts={rightCharts} services={services}
                        onRemove={(id) => { chartOps.detach(id) }}
                        onMove={(id, slot) => { chartOps.move(id, slot) }} />
          </Showcase>
        )}

        {/* dock 落点：不占展示区，像图例一样贴在地图角上，换个更轻的样式。
            分享页里 dock 图归「图表区」控件，按 share 布局的角摆（见下面四角托盘） */}
        {mode === 'map' && dockCharts.length > 0 && (
          <div className="mgis-chart-dock">
            <ChartTiles charts={dockCharts} services={services}
                        onRemove={(id) => { chartOps.detach(id) }}
                        onMove={(id, slot) => { chartOps.move(id, slot) }} />
          </div>
        )}

        {mode === 'map' && prefs.layersVisible && prefs.layersForm === 'float' && !prefs.layersClosed && (
          <LayerPanel
            corner={prefs.layers}
            layers={layers}
            activeId={activeId}
            baseId={baseId}
            bases={basemapIds}
            onBase={chooseBase}
            onRemoveBase={removeBase}
            dimension={doc.dimension}
            terrainId={terrainService?.id ?? null}
            terrainName={terrainService?.name ?? null}
            onClearTerrain={() => setTerrainId(null)}
            terrainIssue={terrainIssue}
            onActive={setActiveId}
            onToggle={toggle}
            onOpacity={setOpacity}
            onMove={move}
            onReorder={reorder}
            onRename={onRename}
            onLocate={onLocate}
            onOpen={openServiceDetails}
            onRemove={removeLayer}
            onClear={clearLayers}
            tileIssues={tileIssues}
          />
        )}

        {prefs.dockVisible && mode === 'map' && prefs.dockForm === 'float' && (
          <OperationDock
            form="float"
            axis={prefs.dockAxis}
            x={prefs.dockX}
            y={prefs.dockY}
            closed={prefs.dockClosed}
            onClosed={(dockClosed) => updatePrefs({ dockClosed })}
            onHide={() => updatePrefs({ dockVisible: false })}
            cubeRef={dockCube}
            want={wantOp}
            roots={roots}
            onAddService={onAddService}
            onRefresh={refreshDock}
            notify={notify}
          />
        )}
        {/* 分享页：不是"另一个页面"，就是同一张图的另一身衣服——中间那张画布还是它。
            分享页上一切皆控件：四角托盘每个角一列，同角的按 SHARE_WIDGET_KEYS 的顺序摞起来
            （缩放/图层/目录/图例区/图表区/底图署名，开没开、贴哪个角全归分享页签管） */}
        {mode === 'share' && (['tl', 'tr', 'bl', 'br'] as Corner[]).map((corner) => {
          const items = shareTray(corner)
          if (items.length === 0) return null
          return (
            <div className={`mgis-sharew is-stack is-${corner}`} key={corner}>
              {items}
            </div>
          )
        })}
        </div>

        {/* 「工具箱」窗格：工具条的窗格形态。贴地图列下沿、和舞台之间隔一道深灰缝，
            展开算子时往上长、舞台变矮——观众那边永远看不到它（只在主图渲染） */}
        {prefs.dockVisible && mode === 'map' && prefs.dockForm === 'pane' && (
          <OperationDock
            form="pane"
            axis={prefs.dockAxis}
            x={prefs.dockX}
            y={prefs.dockY}
            closed={prefs.dockClosed}
            onClosed={(dockClosed) => updatePrefs({ dockClosed })}
            onHide={() => updatePrefs({ dockVisible: false })}
            cubeRef={dockCube}
            want={wantOp}
            roots={roots}
            onAddService={onAddService}
            onRefresh={refreshDock}
            notify={notify}
          />
        )}
        </div>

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

      {mode === 'map' && prefs.catalogVisible && prefs.catalogForm === 'dock' && catalogOpen && (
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

      {/* GEE 数据集检索：索引在本地，检索完全离线；缺索引时提示回开始页下载 */}
      {geeSearchOpen && (
        <GeeDatasetDialog
          onClose={() => setGeeSearchOpen(false)}
          onGoStart={() => { window.location.href = '/?pane=gee' }}
          onPublish={(payload) => {
            setGeeSearchOpen(false)
            setGeePublish({ initial: payload })
          }} />
      )}

      {/* GEE 项目资产：浏览当前项目 Assets，矢量冻结本地快照、单景影像发布只读影像服务 */}
      {geeAssetsOpen && (
        <GeeAssetsDialog
          onClose={() => setGeeAssetsOpen(false)}
          onPublished={(service) => {
            setGeeAssetsOpen(false)
            onGeePublished(service)
          }}
          onConfigureCollection={(payload) => {
            setGeeAssetsOpen(false)
            setGeePublish({ initial: payload })
          }}
          onGoStart={() => { window.location.href = '/?pane=gee' }} />
      )}

      {/* GEE 只读影像服务：数据集 ID + 算子链；published 后网关返回服务并直接入图/看结果树 */}
      {geePublish && (
        <GeeServiceDialog
          initial={geePublish.initial}
          layers={layers}
          onClose={() => setGeePublish(null)}
          onGoStart={() => { window.location.href = '/?pane=gee' }}
          onPublished={onGeePublished}
          onViewInfo={(service) => {
            setGeePublish(null)
            setGeeInfoService(service)
          }} />
      )}

      {/* GEE 服务的 getInfo 结果树：无出图层算子时点击服务打开，编辑弹窗里也保留「查看 getInfo」入口 */}
      {geeInfoService && (
        <GeeInfoDialog
          service={geeInfoService}
          onClose={() => setGeeInfoService(null)}
          onGoStart={() => { window.location.href = '/?pane=gee' }} />
      )}

      {/* GEE 影像下载：从已发布服务下拉选影像，填分辨率/坐标系/文件名，后台 geedim 分块下载 */}
      {geeDownloadOpen && (
        <GeeDownloadDialog
          services={services}
          job={geeDownloadJob}
          onStart={startGeeDownload}
          onClose={() => setGeeDownloadOpen(false)}
          onGoStart={() => { window.location.href = '/?pane=gee' }} />
      )}

      {/* 文件后台页：盖住整个工作台（地图留在后面渐隐），左栏一条导航、右栏一屏一件事 */}
      {backstage && (
        <Backstage doc={doc} layers={layers.length} services={services.length} camera={camera}
                   modalOpen={newMapOpen}
                   notify={notify}
                   onClose={() => setBackstage(false)}
                   onNew={() => setNewMapOpen(true)}
                   onOpenMap={openMapPicker}
                   onSaveAs={saveAs}
                   onShare={goShare} />
      )}

      {newMapOpen && (
        <NewMapDialog onPick={createNewMap} onClose={() => setNewMapOpen(false)} />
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
          service={serviceOpen.service}
          dimension={doc.dimension}
          initialTab={serviceOpen.tab}
          onClose={() => setServiceOpen(null)}
          onSaved={(updated) => { void onServiceSaved(updated) }}
          onAddToMap={(service) => { setServiceOpen(null); void onAddService(service) }}
          charts={board}
          onAttachChart={chartOps.attach}
          onDetachChart={chartOps.detach}
        />
      )}

      {legendPickOpen && (
        <LegendAddDialog
          layers={layers}
          onPick={(layer) => addLegend(layer)}
          onClose={() => setLegendPickOpen(false)}
        />
      )}

      {/* 添加图表：只列图上数据里的表；落点是打开它的那一格（左区 / 右区 / 图表区） */}
      {chartPick && (
        <ChartAddDialog
          slot={chartPick}
          tables={tableServices}
          board={board}
          busyId={chartBusyId}
          onPick={(service) => { void addChart(service, chartPick) }}
          onClose={() => setChartPick(null)}
        />
      )}

      {prefsOpen && (
        <PreferenceDialog prefs={prefs} onChange={updatePrefs} onClose={() => setPrefsOpen(false)} />
      )}

      {/* 下载面板关闭后的右下角缩略进度 tip：点一下重新打开面板，完成后自动刷新目录 */}
      {!geeDownloadOpen && geeDownloadJob && geeDownloadDismissed !== geeDownloadJob.id && (
        <GeeDownloadTip
          job={geeDownloadJob}
          onOpen={() => setGeeDownloadOpen(true)}
          onDismiss={() => setGeeDownloadDismissed(geeDownloadJob.id)} />
      )}

      {/* 矢量保存：草稿或分析结果写盘后直接发布（或复用已有服务）并铺回地图 */}
      {vectorSaveRequest && (
        <VectorSaveDialog
          geojson={vectorSaveRequest.geojson}
          defaultName={vectorSaveRequest.defaultName}
          defaultDir={space || roots[0] || null}
          roots={roots}
          title={vectorSaveRequest.title}
          onClose={() => setVectorSaveRequest(null)}
          onSaved={onVectorSaved}
        />
      )}

      {queryOpen && (
        <SpatialQueryDialog
          targets={vectorTargets}
          targetId={queryTargetId}
          onTargetId={changeQueryTarget}
          predicate={queryPredicate}
          onPredicate={changeQueryPredicate}
          result={queryResult}
          error={queryError}
          busy={queryBusy}
          hasSelection={!!vectorEditor.selected}
          viewportAvailable={doc.dimension !== '3d'}
          onPickPoint={() => startQueryPick('point')}
          onPickBox={() => startQueryPick('box')}
          onRunViewport={runQueryViewport}
          onRunSelected={runQuerySelected}
          onAddToDraft={addQueryResultToDraft}
          onClose={() => { setQueryOpen(false); setQueryError(null) }}
        />
      )}

      {analysisOpen && (
        <SpatialAnalysisDialog
          targets={vectorTargets}
          onClose={() => setAnalysisOpen(false)}
          onShowOnMap={showAnalysisOnMap}
          onSave={saveAnalysisResult}
        />
      )}

      {indexOpen && (
        <SpatialIndexDialog
          targets={vectorTargets}
          initialTargetId={vectorTargets.some((item) => item.id === activeId) ? activeId : queryTargetId}
          onClose={() => setIndexOpen(false)}
        />
      )}
    </div>
  )
}
