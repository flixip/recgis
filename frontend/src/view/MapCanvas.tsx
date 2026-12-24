/** 地图画布外壳：只管挂载/销毁 Adapter、同步 props、把视野回调递出去。
 *
 * 具体的 Leaflet panes / Cesium Viewer 都在 `map/*Adapter.ts` 里；这里不再暴露
 * 任何引擎对象。引擎由地图维度确定（2D Leaflet / 3D Cesium），不由地址切换。
 *
 * 瓦片探活也收在这一层：适配器报"哪一层哪张瓦片失败了"，这里回查失败瓦片的
 * HTTP 响应说明（GEE 409 / 本地 502 / 真源 404），在图上给一条可重试的提示，
 * 并把同一份问题交给上层给图层行标"瓦片失败"。
 */
import { useEffect, useRef, useState } from 'react'
import { api } from '../contract/api'
import type { BaseMap } from '../domain/basemap'
import { boundsOfFeatureCollection } from './map/bounds'
import { createCesiumAdapter } from './map/cesiumAdapter'
import { createLeafletAdapter } from './map/leafletAdapter'
import { confirmLoadedTile, probeTileFailure } from './map/tileError'
import type {
  CanvasLayer, EditorCallbacks, EditorState, MapAdapter, MapEngine, MapHandle, MapViewport,
  TerrainSource, TileEvent, TileIssue,
} from './map/types'
import { BASE_TILE_ID, TERRAIN_TILE_ID } from './map/types'

export type { CanvasLayer, TileIssue } from './map/types'

interface Props {
  layers: CanvasLayer[]
  fit?: { id: string; key: number } | null
  /** 底图也是服务（BASEMAPS 里的一张），单选、只切哪张，不进图层数组 */
  base: BaseMap | null
  /** 画布建好 / 拆掉时把中性控制句柄交给外面（缩放按钮用） */
  onHandle?: (handle: MapHandle | null) => void
  /** 建图时落在哪：工作台用默认位置，分享页按地图自己的相机。只在首帧读一次 */
  view?: MapViewport | null
  /** 相机"跳"过去：打开一张存过的地图时用。`key` 每变一次跳一次 */
  jump?: MapViewport & { key: number } | null
  /** 视野变了（拖完 / 缩完）：文档里的相机要跟着改。上层存进草稿，不在这里写盘 */
  onView?: (view: MapViewport) => void
  /** 显式指定引擎：由地图文档的维度映射而来，不在画布层从地址猜 */
  engine: MapEngine
  /** 编辑态：绘制/选择/捕捉/查询拾取；分享页只读不传 */
  editor?: { state: EditorState; callbacks: EditorCallbacks } | null
  /** 三维地形（DEM → quantized-mesh 的 layer.json）；null/缺省 = 椭球默认地形 */
  terrain?: TerrainSource | null
  /** 瓦片故障列表变了就报上去：图层管理器给对应行标"瓦片失败" */
  onTileIssuesChange?: (issues: TileIssue[]) => void
}

interface TileTracker {
  /** 这一层的瓦片模板；模板换了（重新发布 / 换服务）旧故障自动作废 */
  tilesUrl: string
  lastErrorAt: number
  healthy: boolean
  clearTimer: ReturnType<typeof setTimeout> | null
  probe: AbortController | null
  probedAt: number
  /** tileload 后确认这张不是 200 透明占位图的在途请求 */
  verify: AbortController | null
}

const GENERIC_TILE_FAILURE = '瓦片加载失败；请检查服务是否启动、真源是否还在、网络是否连通。'
/** 同一轮里少数瓦片失败、别的瓦片能加载出来：等一小会儿没新错就清掉提示 */
const HEALTHY_GRACE_MS = 1200

/** 回查原因还没回来时先给一句按来源就能判断方向的兜底说明，别让用户只看到空白和"确认中" */
function fallbackTileMessage(source: string): string {
  if (source === 'base') return '底图瓦片没有加载出来；请检查网络后点「重试」。'
  if (source === 'gee') return 'GEE 瓦片加载失败：会话未连接或计算失败，去「GEE 凭证」检查后点「重试」。'
  if (source === 'external') return '外部瓦片服务没有响应；检查服务地址与网络后点「重试」。'
  return '本地瓦片服务没有启动或生成失败；启动后点「重试」即可。'
}

export function MapCanvas({
  layers, fit, base, onHandle, view, jump, onView, engine, editor, terrain, onTileIssuesChange,
}: Props) {
  const hostRef = useRef<HTMLDivElement>(null)
  const adapterRef = useRef<MapAdapter | null>(null)
  const handledFitRef = useRef<number | null>(null)
  const [mapError, setMapError] = useState<string | null>(null)
  const [readyTick, setReadyTick] = useState(0)
  const [tileIssues, setTileIssues] = useState<Record<string, TileIssue>>({})
  const [alertClosed, setAlertClosed] = useState(false)
  const tileIssuesRef = useRef<Record<string, TileIssue>>({})
  const trackersRef = useRef<Map<string, TileTracker>>(new Map())
  const lastIssueIdsRef = useRef('')

  /** 回调每渲染都是新的，存 ref 里，免得因为它重挂地图 */
  const onHandleRef = useRef(onHandle)
  onHandleRef.current = onHandle
  const onViewRef = useRef(onView)
  onViewRef.current = onView
  const layersRef = useRef(layers)
  layersRef.current = layers
  const baseRef = useRef(base)
  baseRef.current = base
  const jumpRef = useRef(jump)
  jumpRef.current = jump
  const viewRef = useRef(view)
  viewRef.current = view
  const editorRef = useRef(editor)
  editorRef.current = editor
  const terrainRef = useRef(terrain)
  terrainRef.current = terrain
  const onIssuesRef = useRef(onTileIssuesChange)
  onIssuesRef.current = onTileIssuesChange

  /* ------------------------------------------------------------ 瓦片探活状态 */

  const commitIssues = (next: Record<string, TileIssue>) => {
    tileIssuesRef.current = next
    setTileIssues(next)
  }

  const clearIssue = (id: string) => {
    if (!(id in tileIssuesRef.current)) return
    const next = { ...tileIssuesRef.current }
    delete next[id]
    commitIssues(next)
  }

  const putIssue = (issue: TileIssue) => {
    const previous = tileIssuesRef.current[issue.id]
    if (previous && previous.name === issue.name && previous.message === issue.message
      && previous.pending === issue.pending) return
    commitIssues({ ...tileIssuesRef.current, [issue.id]: issue })
  }

  const clearTracker = (id: string) => {
    const tracker = trackersRef.current.get(id)
    if (!tracker) return
    if (tracker.clearTimer) clearTimeout(tracker.clearTimer)
    tracker.probe?.abort()
    tracker.probe = null
    tracker.verify?.abort()
    tracker.verify = null
    trackersRef.current.delete(id)
  }

  const resetAllTileHealth = () => {
    for (const id of [...trackersRef.current.keys()]) clearTracker(id)
    if (Object.keys(tileIssuesRef.current).length) commitIssues({})
  }

  const layerInfo = (id: string): {
    name: string; visible: boolean; tiles: string; fallback: string
  } | null => {
    if (id === BASE_TILE_ID) {
      const currentBase = baseRef.current
      if (!currentBase) return null
      return {
        name: `底图 · ${currentBase.name}`,
        visible: true,
        tiles: currentBase.layers[0] ?? '',
        fallback: fallbackTileMessage('base'),
      }
    }
    if (id === TERRAIN_TILE_ID) {
      const currentTerrain = terrainRef.current
      if (!currentTerrain?.url) return null
      return {
        name: `地形 · ${currentTerrain.name}`,
        visible: true,
        tiles: currentTerrain.url,
        fallback: '地形瓦片加载失败：DEM 地形服务未启动、生成失败或这份 DEM 不能当地形；检查后点「重试」。',
      }
    }
    const layer = layersRef.current.find((item) => item.id === id)
    if (!layer || layer.kind === 'vector') return null
    const name = layer.sublayerName ? `${layer.service.name} · ${layer.sublayerName}` : layer.service.name
    return {
      name,
      visible: layer.visible,
      tiles: layer.tiles ?? '',
      fallback: fallbackTileMessage(layer.service.source),
    }
  }

  const trackerOf = (id: string, tilesUrl: string): TileTracker => {
    let tracker = trackersRef.current.get(id)
    if (tracker && tracker.tilesUrl !== tilesUrl) {
      clearTracker(id)
      tracker = undefined
    }
    if (!tracker) {
      tracker = {
        tilesUrl, lastErrorAt: 0, healthy: false, clearTimer: null, probe: null, probedAt: 0, verify: null,
      }
      trackersRef.current.set(id, tracker)
    }
    return tracker
  }

  const handleTileEvent = (event: TileEvent) => {
    const id = event.id
    if (event.status === 'reset') {
      clearTracker(id)
      clearIssue(id)
      return
    }
    const info = layerInfo(id)
    if (!info || !info.visible) return
    const tracker = trackerOf(id, info.tiles)

    if (event.status === 'ok') {
      if (!(id in tileIssuesRef.current)) return
      if (tracker.clearTimer || tracker.verify) return
      const expectedTiles = info.tiles
      const url = event.url ?? ''
      const pageOrigin = window.location.origin
      const sameOrigin = url.startsWith('/') || url.startsWith(`${pageOrigin}/`)
      const controller = new AbortController()
      tracker.verify = controller
      // 后端对"不在数据范围内的瓦片"回 200 透明占位图，不能拿它清故障
      const check = sameOrigin ? confirmLoadedTile(url, controller.signal) : Promise.resolve(true)
      check.then((real) => {
        if (tracker.verify === controller) tracker.verify = null
        if (!real || controller.signal.aborted) return
        if (!(id in tileIssuesRef.current)) return
        if (trackersRef.current.get(id) !== tracker || layerInfo(id)?.tiles !== expectedTiles) return
        tracker.healthy = true
        if (tracker.clearTimer) clearTimeout(tracker.clearTimer)
        const wait = Math.max(0, HEALTHY_GRACE_MS - (Date.now() - tracker.lastErrorAt))
        tracker.clearTimer = setTimeout(() => {
          tracker.clearTimer = null
          if (!tracker.healthy || Date.now() - tracker.lastErrorAt < HEALTHY_GRACE_MS) return
          tracker.probe?.abort()
          tracker.probe = null
          clearIssue(id)
        }, wait)
      })
      return
    }

    const now = Date.now()
    tracker.healthy = false
    tracker.lastErrorAt = now
    if (tracker.clearTimer) {
      clearTimeout(tracker.clearTimer)
      tracker.clearTimer = null
    }
    const existing = tileIssuesRef.current[id]
    if (!existing) {
      putIssue({ id, name: info.name, message: info.fallback, pending: true })
    } else if (existing.name !== info.name) {
      putIssue({ ...existing, name: info.name })
    }

    const probeUrl = typeof event.url === 'string' && !event.url.includes('{')
      && /^(https?:|\/)/i.test(event.url) ? event.url : ''
    if (!probeUrl) {
      const current = tileIssuesRef.current[id]
      if (!current || current.pending) {
        putIssue({ id, name: info.name, message: info.fallback, pending: false })
      }
      return
    }

    // 同一次故障只回查一次；持续失败时每 4 秒允许重新确认原因（比如 409 变 502）
    if (tracker.probe || (tracker.probedAt && now - tracker.probedAt <= 4000)) return
    tracker.probedAt = now
    const controller = new AbortController()
    tracker.probe = controller
    const expectedTiles = info.tiles
    probeTileFailure(probeUrl, window.location.origin, controller.signal)
      .then((message) => {
        if (tracker.probe === controller) tracker.probe = null
        const current = tileIssuesRef.current[id]
        const latest = layerInfo(id)
        if (!current || !latest || !latest.visible) return
        if (latest.tiles !== expectedTiles || trackersRef.current.get(id) !== tracker) return
        putIssue({ id, name: latest.name, message, pending: false })
      })
      .catch((error: unknown) => {
        if (tracker.probe === controller) tracker.probe = null
        if ((error as Error | undefined)?.name === 'AbortError') return
        const current = tileIssuesRef.current[id]
        if (!current) return
        putIssue({ id, name: current.name, message: GENERIC_TILE_FAILURE, pending: false })
      })
  }

  const retryTileIssues = (id?: string) => {
    const targets = id ? [id] : Object.keys(tileIssuesRef.current)
    if (targets.length === 0) return
    const next = { ...tileIssuesRef.current }
    for (const target of targets) {
      clearTracker(target)
      delete next[target]
    }
    commitIssues(next)
    adapterRef.current?.retryTiles?.(id)
  }

  /* ------------------------------------------------------------ 地图生命周期 */

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    let cancelled = false
    setMapError(null)
    setReadyTick(0)
    resetAllTileHealth()
    const adapter = engine === 'cesium' ? createCesiumAdapter() : createLeafletAdapter()
    adapterRef.current = adapter
    const offView = adapter.onView((next) => onViewRef.current?.(next))
    const offTile = adapter.onTileEvent((event) => handleTileEvent(event))
    // 侧栏收起/展开会让画布整块变宽，引擎自己不知道容器变了
    const observer = new ResizeObserver(() => adapter.resize())
    observer.observe(host)

    Promise.resolve(adapter.mount(host, { view: viewRef.current }))
      .then(() => {
        if (cancelled) return
        adapter.setBase(baseRef.current)
        adapter.setLayers(layersRef.current)
        const initialJump = jumpRef.current
        // 先落初始相机，再挂地形：地形就绪后的自动倾斜才不会被初始视野重置回俯视
        if (initialJump) adapter.setView(initialJump, { animate: false })
        if (terrainRef.current?.url) adapter.setTerrain?.(terrainRef.current.url)
        const initialEditor = editorRef.current
        if (initialEditor) adapter.setEditor?.(initialEditor.state, initialEditor.callbacks)
        adapter.resize()
        onHandleRef.current?.({
          in: () => adapter.zoomBy(1),
          out: () => adapter.zoomBy(-1),
          getBounds: () => adapter.getBounds(),
        })
        setReadyTick((value) => value + 1)
      })
      .catch((error: unknown) => {
        if (cancelled) return
        setMapError(error instanceof Error ? error.message : '地图初始化失败')
      })

    return () => {
      cancelled = true
      observer.disconnect()
      offView()
      offTile()
      onHandleRef.current?.(null)
      if (adapterRef.current === adapter) adapterRef.current = null
      adapter.destroy()
      // 销毁后把宿主擦回中性态：Leaflet 自己不会摘掉 leaflet-container 这些类，
      // 切到 Cesium 时旧类名会留在同一个 div 上
      host.replaceChildren()
      host.className = 'mgis-map'
    }
    // engine 是唯一需要重挂整张图的条件；其余 prop 都走下面各自的同步 effect
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engine])

  useEffect(() => {
    adapterRef.current?.setBase(base)
  }, [base])

  useEffect(() => {
    adapterRef.current?.setLayers(layers)
  }, [layers])

  /** 三维地形换绑 / 撤掉：同步给引擎，并把旧的探活状态清掉，别让红标留在空气里 */
  useEffect(() => {
    clearTracker(TERRAIN_TILE_ID)
    clearIssue(TERRAIN_TILE_ID)
    adapterRef.current?.setTerrain?.(terrain?.url ?? null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [terrain?.url])

  /** 图层移走 / 隐藏 / 换了瓦片模板：把它的旧故障一起清掉，别让红标留在空气里 */
  useEffect(() => {
    if (!Object.keys(tileIssuesRef.current).length && trackersRef.current.size === 0) return
    const active = new Map<string, string>()
    for (const layer of layers) {
      if (layer.kind !== 'vector' && layer.visible && layer.tiles) active.set(layer.id, layer.tiles)
    }
    if (base) active.set(BASE_TILE_ID, base.layers[0] ?? '')
    if (terrainRef.current?.url) active.set(TERRAIN_TILE_ID, terrainRef.current.url)
    const next = { ...tileIssuesRef.current }
    let changed = false
    for (const id of [...trackersRef.current.keys()]) {
      const tilesUrl = active.get(id)
      const tracker = trackersRef.current.get(id)
      if (!tilesUrl || (tracker && tracker.tilesUrl !== tilesUrl)) {
        clearTracker(id)
        if (id in next) {
          delete next[id]
          changed = true
        }
      }
    }
    for (const id of Object.keys(next)) {
      if (!active.has(id)) {
        delete next[id]
        changed = true
      }
    }
    if (changed) commitIssues(next)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layers, base])

  useEffect(() => {
    onIssuesRef.current?.(Object.values(tileIssues))
  }, [tileIssues])

  /** 用户把提示条收起来后，如果有新的一层也失败了，再自动展开一次 */
  useEffect(() => {
    const ids = Object.keys(tileIssues).sort()
    const previous = new Set(lastIssueIdsRef.current.split(',').filter(Boolean))
    lastIssueIdsRef.current = ids.join(',')
    if (ids.some((id) => !previous.has(id))) setAlertClosed(false)
  }, [tileIssues])

  useEffect(() => {
    adapterRef.current?.setEditor?.(editor?.state ?? null, editor?.callbacks)
  }, [editor])

  useEffect(() => {
    if (!jump) return
    adapterRef.current?.setView(jump, { animate: false })
  }, [jump])

  useEffect(() => {
    const adapter = adapterRef.current
    if (!adapter || !fit) return
    if (handledFitRef.current === fit.key) return
    const layer = layers.find((item) => item.id === fit.id)
    if (!layer) return
    const padding = 24

    if (layer.kind === 'vector') {
      const bounds = boundsOfFeatureCollection(layer.feature)
      if (!bounds) return
      handledFitRef.current = fit.key
      adapter.fitBounds(bounds, { padding })
      return
    }
    if (layer.bounds) {
      handledFitRef.current = fit.key
      adapter.fitBounds(layer.bounds, { padding })
      return
    }
    if (!layer.service.path) return
    handledFitRef.current = fit.key
    api.bounds(layer.service.path)
      .then(({ bounds }) => {
        if (adapterRef.current === adapter) adapter.fitBounds(bounds, { padding })
      })
      .catch(() => { /* 视野失败不该拦住出图 */ })
  }, [fit, layers, readyTick])

  const issues = Object.values(tileIssues)

  return (
    <>
      <div className="mgis-map" ref={hostRef} />
      {mapError && <div className="mgis-map-error" role="alert">{mapError}</div>}
      {issues.length > 0 && (alertClosed ? (
        <button className="mgis-tile-chip" type="button"
                title="查看瓦片加载失败的图层与原因"
                onClick={() => setAlertClosed(false)}>
          <span className="mgis-tile-alert-dot">!</span>
          {issues.length} 个图层瓦片加载失败
        </button>
      ) : (
        <div className="mgis-tile-alert" role="alert">
          <div className="mgis-tile-alert-head">
            <span className="mgis-tile-alert-dot">!</span>
            <span>{issues.length} 个图层瓦片加载失败</span>
            <span className="mgis-spacer" />
            <button className="mgis-tile-alert-btn" type="button"
                    onClick={() => retryTileIssues()}>重试</button>
            <button className="mgis-tile-alert-btn is-close" type="button"
                    title="收起提示（图层行仍会标出瓦片失败）"
                    aria-label="收起瓦片错误提示"
                    onClick={() => setAlertClosed(true)}>×</button>
          </div>
          <ul className="mgis-tile-alert-list">
            {issues.map((issue) => (
              <li key={issue.id} className={issue.pending ? 'is-pending' : ''}>
                <b title={issue.name}>{issue.name}</b>
                <span title={issue.message}>{issue.message}</span>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </>
  )
}