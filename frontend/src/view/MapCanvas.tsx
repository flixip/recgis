/** 地图画布外壳：只管挂载/销毁 Adapter、同步 props、把视野回调递出去。
 *
 * 具体的 Leaflet panes / Cesium Viewer 都在 `map/*Adapter.ts` 里；这里不再暴露
 * 任何引擎对象。引擎由地图维度确定（2D Leaflet / 3D Cesium），不由地址切换。
 */
import { useEffect, useRef, useState } from 'react'
import { api } from '../contract/api'
import type { BaseMap } from '../domain/basemap'
import { boundsOfFeatureCollection } from './map/bounds'
import { createCesiumAdapter } from './map/cesiumAdapter'
import { createLeafletAdapter } from './map/leafletAdapter'
import type {
  CanvasLayer, EditorCallbacks, EditorState, MapAdapter, MapEngine, MapHandle, MapViewport,
} from './map/types'

export type { CanvasLayer } from './map/types'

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
}

export function MapCanvas({
  layers, fit, base, onHandle, view, jump, onView, engine, editor,
}: Props) {
  const hostRef = useRef<HTMLDivElement>(null)
  const adapterRef = useRef<MapAdapter | null>(null)
  const handledFitRef = useRef<number | null>(null)
  const [mapError, setMapError] = useState<string | null>(null)
  const [readyTick, setReadyTick] = useState(0)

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

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    let cancelled = false
    setMapError(null)
    setReadyTick(0)
    const adapter = engine === 'cesium' ? createCesiumAdapter() : createLeafletAdapter()
    adapterRef.current = adapter
    const offView = adapter.onView((next) => onViewRef.current?.(next))
    // 侧栏收起/展开会让画布整块变宽，引擎自己不知道容器变了
    const observer = new ResizeObserver(() => adapter.resize())
    observer.observe(host)

    Promise.resolve(adapter.mount(host, { view: viewRef.current }))
      .then(() => {
        if (cancelled) return
        adapter.setBase(baseRef.current)
        adapter.setLayers(layersRef.current)
        const initialEditor = editorRef.current
        if (initialEditor) adapter.setEditor?.(initialEditor.state, initialEditor.callbacks)
        const initialJump = jumpRef.current
        if (initialJump) adapter.setView(initialJump, { animate: false })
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
      onHandleRef.current?.(null)
      if (adapterRef.current === adapter) adapterRef.current = null
      adapter.destroy()
      // 销毁后把宿主擦回中性态：Leaflet 自己不会摘掉 leaflet-container 这些类，
      // 切到 Cesium 时旧类名会留在同一个 div 上
      host.replaceChildren()
      host.className = 'mgis-map'
    }
  }, [engine])

  useEffect(() => {
    adapterRef.current?.setBase(base)
  }, [base])

  useEffect(() => {
    adapterRef.current?.setLayers(layers)
  }, [layers])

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

  return (
    <>
      <div className="mgis-map" ref={hostRef} />
      {mapError && <div className="mgis-map-error" role="alert">{mapError}</div>}
    </>
  )
}