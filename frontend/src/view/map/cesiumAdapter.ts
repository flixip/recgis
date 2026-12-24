/** Cesium 版地图适配器（只读最小版）。
 *
 * - 底图 / 栅格图层走 `UrlTemplateImageryProvider` + WebMercator；
 * - 矢量走 `GeoJsonDataSource`，贴地显示；
 * - 相机暂时借用现有 `MapViewport`（center + zoom）与 Cesium 高度换算，
 *   不改 MapDoc 契约；3D 相机字段和切换入口后续再定；
 * - 不打包进业务 bundle：挂载时由 `cesiumLoader` 懒加载预构建 `Cesium.js`。
 */
import type { BaseMap } from '../../domain/basemap'
import type { CanvasLayer, MapAdapter, MapBounds, MapViewport, TileEvent } from './types'
import { BASE_TILE_ID } from './types'
import { normalizeBounds } from './bounds'
import { loadCesium } from './cesiumLoader'

type CesiumApi = any

const DEFAULT_VIEW: MapViewport = { center: [34.8, 113.9], zoom: 6 }
const SCALE_AT_ZOOM_0 = 156543.03392
const DEFAULT_FOV = Math.PI / 3
const MAX_LAT = 85

const clamp01 = (value: number) => Math.max(0, Math.min(1, value))
const clampLat = (lat: number) => Math.max(-MAX_LAT, Math.min(MAX_LAT, lat))

function canvasHeight(host: HTMLElement | null): number {
  return Math.max(host?.clientHeight || 600, 1)
}

/** 2D 的 zoom → Cesium 顶视高度：按 WebMercator 赤道分辨率与相机 FOV 换算。 */
function heightForZoom(zoom: number, lat: number, screenHeight: number): number {
  const resolution = SCALE_AT_ZOOM_0 * Math.cos(clampLat(lat) * Math.PI / 180) / Math.pow(2, zoom)
  const height = resolution * screenHeight / (2 * Math.tan(DEFAULT_FOV / 2))
  return Math.max(height, 10)
}

/** Cesium 顶视距离 → 近似 2D zoom，给现有 MapDoc 相机字段回写用。 */
function zoomForRange(range: number, lat: number, screenHeight: number): number {
  const resolution = 2 * Math.max(range, 1) * Math.tan(DEFAULT_FOV / 2) / Math.max(screenHeight, 1)
  const zoom = Math.log2(SCALE_AT_ZOOM_0 * Math.cos(clampLat(lat) * Math.PI / 180) / Math.max(resolution, 1e-9))
  return Math.max(-2, Math.min(24, zoom))
}

function colorOf(C: CesiumApi, css: string): any {
  try {
    return C.Color.fromCssColorString(css)
  } catch {
    return C.Color.WHITE
  }
}

let blankGlobeTexture: string | null = null

/** 无底图时的空白地球贴图：浅白底 + 15° 经纬网，转动时能看出球面曲率。 */
function getBlankGlobeTexture(): string {
  if (blankGlobeTexture) return blankGlobeTexture
  const width = 2048
  const height = 1024
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) return ''
  ctx.fillStyle = '#f3f6fa'
  ctx.fillRect(0, 0, width, height)

  const line = (x1: number, y1: number, x2: number, y2: number, style: string, lineWidth: number) => {
    ctx.strokeStyle = style
    ctx.lineWidth = lineWidth
    ctx.beginPath()
    ctx.moveTo(x1, y1)
    ctx.lineTo(x2, y2)
    ctx.stroke()
  }

  // 纬线：每 15° 一条，30° 处略深，赤道最重
  for (let lat = -75; lat <= 75; lat += 15) {
    const y = (90 - lat) / 180 * height
    const strong = lat === 0
    const major = lat % 30 === 0
    line(0, y, width, y,
      strong ? 'rgba(70,108,148,0.52)' : major ? 'rgba(92,124,158,0.36)' : 'rgba(110,139,168,0.24)',
      strong ? 4.5 : major ? 3 : 2)
  }
  // 经线：每 15° 一条，本初子午线最重
  for (let lon = -180; lon <= 180; lon += 15) {
    const x = (lon + 180) / 360 * width
    const strong = lon === 0 || lon === 180
    const major = lon % 30 === 0
    line(x, 0, x, height,
      strong ? 'rgba(70,108,148,0.52)' : major ? 'rgba(92,124,158,0.36)' : 'rgba(110,139,168,0.24)',
      strong ? 4.5 : major ? 3 : 2)
  }
  blankGlobeTexture = canvas.toDataURL('image/png')
  return blankGlobeTexture
}

interface RasterEntry {
  layer: any
  url: string
}

interface VectorEntry {
  feature: CanvasLayer['feature']
  layer: CanvasLayer
  dataSource: any | null
  loading: boolean
}

/** Cesium 的 provider.errorEvent 带的是出错瓦片的 z/x/y；展开成具体地址好回查后端原因 */
const expandTileUrl = (template: string, error: any, subdomain: string): string => {
  if (!error || !Number.isFinite(error.level) || !Number.isFinite(error.x) || !Number.isFinite(error.y)) {
    return template
  }
  return template
    .replace('{z}', String(error.level))
    .replace('{x}', String(error.x))
    .replace('{y}', String(error.y))
    .replace('{s}', subdomain)
}

export function createCesiumAdapter(): MapAdapter {
  let cesium: CesiumApi | null = null
  let viewer: any = null
  let host: HTMLElement | null = null
  let destroyed = false
  let viewCallback: ((view: MapViewport) => void) | null = null
  let tileCb: ((event: TileEvent) => void) | null = null
  let observer: ResizeObserver | null = null
  let suppressEmit = false
  let resumeTimer: ReturnType<typeof setTimeout> | null = null

  let viewport: MapViewport = { center: [...DEFAULT_VIEW.center], zoom: DEFAULT_VIEW.zoom }
  let base: BaseMap | null = null
  let layers: CanvasLayer[] = []

  const baseLayers: any[] = []
  const rasterEntries = new Map<string, RasterEntry>()
  const vectorEntries = new Map<string, VectorEntry>()
  let desiredRasterIds: string[] = []

  const getViewNow = (): MapViewport => {
    if (!viewer || !cesium || !host) return { center: [...viewport.center], zoom: viewport.zoom }
    const C = cesium
    const width = Math.max(host.clientWidth || 800, 1)
    const height = canvasHeight(host)
    const ellipsoid = viewer.scene.globe.ellipsoid
    const screenCenter = new C.Cartesian2(width / 2, height / 2)

    let lat = viewport.center[0]
    let lng = viewport.center[1]
    let range = viewer.camera.positionCartographic.height

    try {
      const hit = viewer.camera.pickEllipsoid(screenCenter, ellipsoid)
      if (hit) {
        const carto = ellipsoid.cartesianToCartographic(hit)
        lat = C.Math.toDegrees(carto.latitude)
        lng = C.Math.toDegrees(carto.longitude)
        range = C.Cartesian3.distance(viewer.camera.positionWC, hit)
      } else {
        const carto = viewer.camera.positionCartographic
        lat = C.Math.toDegrees(carto.latitude)
        lng = C.Math.toDegrees(carto.longitude)
      }
    } catch {
      /* 相机尚未就绪时沿用上一次的视口 */
    }

    viewport = {
      center: [clampLat(lat), lng],
      zoom: zoomForRange(range, lat, height),
    }
    return { center: [...viewport.center] as [number, number], zoom: viewport.zoom }
  }

  const emitView = () => {
    if (suppressEmit || destroyed || !viewCallback) return
    const next = getViewNow()
    viewCallback({ center: [...next.center] as [number, number], zoom: next.zoom })
  }

  /** 程序设置相机时压掉 camera.changed 的余波，避免把近似换算的 zoom 当成用户改动写回文档。 */
  const quietCamera = () => {
    suppressEmit = true
    if (resumeTimer) clearTimeout(resumeTimer)
    resumeTimer = setTimeout(() => {
      resumeTimer = null
      suppressEmit = false
    }, 180)
  }

  const emitStableNow = () => {
    const previous = suppressEmit
    suppressEmit = false
    const next = getViewNow()
    viewCallback?.({ center: [...next.center] as [number, number], zoom: next.zoom })
    suppressEmit = previous
  }

  const onCameraChanged = () => emitView()

  const applyView = (next: MapViewport) => {
    const center: [number, number] = [clampLat(next.center[0]), next.center[1]]
    viewport = { center, zoom: next.zoom }
    if (!viewer || !cesium) return
    const C = cesium
    const height = heightForZoom(next.zoom, center[0], canvasHeight(host))
    viewer.camera.cancelFlight?.()
    viewer.camera.setView({
      destination: C.Cartesian3.fromDegrees(center[1], center[0], height),
      orientation: {
        heading: 0,
        pitch: -C.Math.PI_OVER_TWO,
        roll: 0,
      },
    })
  }

  /** 把底图永远压在图层下面，并把栅格层按传入顺序排好（不动矢量数据源）。 */
  const enforceRasterOrder = () => {
    if (!viewer) return
    const collection = viewer.imageryLayers
    let target = baseLayers.length
    for (const id of desiredRasterIds) {
      const entry = rasterEntries.get(id)
      if (!entry || !collection.contains(entry.layer)) continue
      let current = collection.indexOf(entry.layer)
      while (current > target) {
        collection.lower(entry.layer)
        current = collection.indexOf(entry.layer)
      }
      while (current < target) {
        collection.raise(entry.layer)
        current = collection.indexOf(entry.layer)
      }
      target += 1
    }
  }

  const applyBase = () => {
    if (!viewer || !cesium) return
    const C = cesium
    for (const layer of baseLayers.splice(0)) viewer.imageryLayers.remove(layer, true)
    if (!base) {
      // 没有底图时铺一张经纬网贴图，避免球面只剩一块纯色圆饼
      const url = getBlankGlobeTexture()
      if (!url) return
      try {
        const provider = new C.SingleTileImageryProvider({
          url,
          tileWidth: 2048,
          tileHeight: 1024,
          rectangle: C.Rectangle.fromDegrees(-180, -90, 180, 90),
        })
        baseLayers.push(viewer.imageryLayers.addImageryProvider(provider, 0))
        enforceRasterOrder()
      } catch {
        /* 贴图失败就退回 Cesium 的纯色球面，不阻断地图挂载 */
      }
      return
    }

    base.layers.forEach((url, index) => {
      const provider = new C.UrlTemplateImageryProvider({
        url,
        subdomains: base?.subdomains ?? [],
        maximumLevel: base?.maxNativeZoom ?? 18,
        tilingScheme: new C.WebMercatorTilingScheme(),
        enablePickFeatures: false,
      })
      provider.errorEvent?.addEventListener?.((error: any) => {
        tileCb?.({
          id: BASE_TILE_ID,
          status: 'error',
          url: expandTileUrl(url, error, base?.subdomains?.[0] ?? '1'),
        })
      })
      const imagery = viewer.imageryLayers.addImageryProvider(provider, index)
      baseLayers.push(imagery)
    })
    enforceRasterOrder()
  }

  const applyVectorStyle = (C: CesiumApi, dataSource: any, layer: CanvasLayer) => {
    const baseColor = colorOf(C, layer.color || '#17a06d')
    const alpha = clamp01(layer.opacity)
    const stroke = baseColor.withAlpha(alpha)
    const fill = baseColor.withAlpha(0.22 * alpha)
    const point = baseColor.withAlpha(0.7 * alpha)

    for (const entity of dataSource.entities?.values ?? []) {
      if (entity.polygon) {
        entity.polygon.material = fill
        entity.polygon.outline = true
        entity.polygon.outlineColor = stroke
      }
      if (entity.polyline) {
        entity.polyline.material = stroke
        entity.polyline.width = 1.6
      }
      if (entity.billboard) {
        entity.billboard.color = point
      }
      if (entity.point) {
        entity.point.color = point
        entity.point.pixelSize = 8
        entity.point.outlineColor = stroke
      }
    }
  }

  const loadVector = (id: string, entry: VectorEntry) => {
    if (!cesium || !viewer || !entry.feature || entry.loading) return
    const C = cesium
    entry.loading = true
    C.GeoJsonDataSource.load(entry.feature, { clampToGround: true })
      .then(async (dataSource: any) => {
        entry.loading = false
        if (destroyed || !viewer || vectorEntries.get(id) !== entry) {
          try { dataSource.destroy?.() } catch { /* 丢弃已过期的加载结果 */ }
          return
        }
        entry.dataSource = dataSource
        applyVectorStyle(C, dataSource, entry.layer)
        dataSource.show = entry.layer.visible
        await viewer.dataSources.add(dataSource)
        if (destroyed || !viewer || vectorEntries.get(id) !== entry) {
          try { viewer?.dataSources.remove(dataSource, true) } catch { /* 视图已销毁 */ }
          return
        }
        // 等 add 落地的这段时间里图层样式/显隐可能又变了，按最新值再刷一次
        applyVectorStyle(C, dataSource, entry.layer)
        dataSource.show = entry.layer.visible
      })
      .catch(() => {
        if (vectorEntries.get(id) === entry) entry.loading = false
      })
  }

  const applyVector = (layer: CanvasLayer, C: CesiumApi) => {
    let entry = vectorEntries.get(layer.id)
    if (entry && entry.feature !== layer.feature) {
      if (entry.dataSource && viewer) viewer.dataSources.remove(entry.dataSource, true)
      vectorEntries.delete(layer.id)
      entry = undefined
    }
    if (!entry) {
      entry = { feature: layer.feature, layer, dataSource: null, loading: false }
      vectorEntries.set(layer.id, entry)
    }
    entry.layer = layer
    if (entry.dataSource) {
      applyVectorStyle(C, entry.dataSource, layer)
      entry.dataSource.show = layer.visible
    } else {
      loadVector(layer.id, entry)
    }
  }

  const applyRaster = (layer: CanvasLayer, C: CesiumApi) => {
    if (!layer.tiles || !viewer) return
    let entry = rasterEntries.get(layer.id)
    if (entry && entry.url !== layer.tiles) {
      viewer.imageryLayers.remove(entry.layer, true)
      rasterEntries.delete(layer.id)
      entry = undefined
    }
    if (!entry) {
      const options: Record<string, unknown> = {
        url: layer.tiles,
        tilingScheme: new C.WebMercatorTilingScheme(),
        minimumLevel: 0,
        maximumLevel: 22,
        enablePickFeatures: false,
      }
      if (layer.bounds) {
        const box = normalizeBounds(layer.bounds)
        const valid = [box.west, box.south, box.east, box.north].every(Number.isFinite)
          && box.east > box.west && box.north > box.south
        if (valid) options.rectangle = C.Rectangle.fromDegrees(box.west, box.south, box.east, box.north)
      }
      const provider = new C.UrlTemplateImageryProvider(options)
      const id = layer.id
      const tilesUrl = layer.tiles
      provider.errorEvent?.addEventListener?.((error: any) => {
        tileCb?.({ id, status: 'error', url: expandTileUrl(tilesUrl, error, '1') })
      })
      const imagery = viewer.imageryLayers.addImageryProvider(provider)
      entry = { layer: imagery, url: layer.tiles }
      rasterEntries.set(layer.id, entry)
    }
    entry.layer.alpha = clamp01(layer.opacity)
    entry.layer.show = layer.visible
    desiredRasterIds.push(layer.id)
  }

  const applyLayers = () => {
    if (!viewer || !cesium) return
    const C = cesium
    const alive = new Set(layers.map((layer) => layer.id))
    desiredRasterIds = []

    for (const layer of layers) {
      if (layer.kind === 'vector') applyVector(layer, C)
      else applyRaster(layer, C)
    }

    for (const [id, entry] of rasterEntries) {
      if (alive.has(id) && layers.some((layer) => layer.id === id && layer.tiles)) continue
      viewer.imageryLayers.remove(entry.layer, true)
      rasterEntries.delete(id)
    }
    for (const [id, entry] of vectorEntries) {
      if (alive.has(id) && layers.some((layer) => layer.id === id && layer.kind === 'vector')) continue
      if (entry.dataSource) viewer.dataSources.remove(entry.dataSource, true)
      vectorEntries.delete(id)
    }
    enforceRasterOrder()
  }

  return {
    async mount(target, opts) {
      if (destroyed || viewer) return
      host = target
      if (opts?.view) viewport = { center: [...opts.view.center], zoom: opts.view.zoom }
      const C = await loadCesium()
      if (destroyed) return
      cesium = C

      const creditContainer = document.createElement('div')
      creditContainer.className = 'mgis-cesium-credit'
      creditContainer.style.display = 'none'
      target.appendChild(creditContainer)

      const next = new C.Viewer(target, {
        animation: false,
        baseLayerPicker: false,
        baseLayer: false,
        fullscreenButton: false,
        geocoder: false,
        homeButton: false,
        infoBox: false,
        navigationHelpButton: false,
        sceneModePicker: false,
        selectionIndicator: false,
        timeline: false,
        scene3DOnly: true,
        skyBox: false,
        skyAtmosphere: false,
        shouldAnimate: false,
        showRenderLoopErrors: false,
        creditContainer,
      })
      if (destroyed) {
        try { next.destroy() } catch { /* 已取消初始化 */ }
        return
      }
      viewer = next

      try {
        const style = getComputedStyle(document.documentElement)
        // 用窗格缝底色当场景背景：明暗两套主题里都比球面白更沉一点，白球才有轮廓
        const css = style.getPropertyValue('--mgis-gutter').trim()
          || style.getPropertyValue('--mgis-bg').trim()
        if (css) next.scene.backgroundColor = colorOf(C, css)
        // 没挂底图时地球也得看得见：球面固定浅白，不能跟背景同色
        next.scene.globe.baseColor = colorOf(C, '#f2f4f7')
        } catch {
        /* 取不到主题色就用 Cesium 默认底色，球面仍保持浅白 */
        next.scene.globe.baseColor = C.Color.WHITE
      }

      next.camera.percentageChanged = 0.01
      next.camera.changed.addEventListener(onCameraChanged)
      observer = new ResizeObserver(() => next.resize())
      observer.observe(target)

      suppressEmit = true
      applyView(viewport)
      quietCamera()

      applyBase()
      applyLayers()
    },
    destroy() {
      destroyed = true
      if (resumeTimer) {
        clearTimeout(resumeTimer)
        resumeTimer = null
      }
      observer?.disconnect()
      observer = null
      if (viewer) {
        try { viewer.camera.changed.removeEventListener(onCameraChanged) } catch { /* 已销毁 */ }
        for (const entry of vectorEntries.values()) {
          if (entry.dataSource) {
            try { viewer.dataSources.remove(entry.dataSource, true) } catch { /* 已销毁 */ }
          }
        }
        try { viewer.destroy() } catch { /* 已销毁 */ }
      }
      viewer = null
      cesium = null
      tileCb = null
      baseLayers.length = 0
      rasterEntries.clear()
      vectorEntries.clear()
      desiredRasterIds = []
      if (host) {
        host.replaceChildren()
        host = null
      }
    },
    setBase(next) {
      base = next
      applyBase()
    },
    setLayers(next) {
      layers = next
      applyLayers()
    },
    setView(next, opts) {
      suppressEmit = true
      applyView(next)
      if (opts?.animate) emitStableNow()
      quietCamera()
    },
    getView() {
      return getViewNow()
    },
    fitBounds(bounds, opts) {
      if (!viewer || !cesium) return
      const C = cesium
      const box = normalizeBounds(bounds)
      if (![box.west, box.south, box.east, box.north].every(Number.isFinite)) return
      const width = Math.max(box.east - box.west, 1e-4)
      const height = Math.max(box.north - box.south, 1e-4)
      const padding = opts?.padding ?? 0
      const padW = width * (padding / Math.max((host?.clientWidth || 800) - padding * 2, 1))
      const padH = height * (padding / Math.max((host?.clientHeight || 600) - padding * 2, 1))
      const west = Math.max(-180, box.west - padW)
      const east = Math.min(180, box.east + padW)
      const south = Math.max(-90, box.south - padH)
      const north = Math.min(90, box.north + padH)
      suppressEmit = true
      viewer.camera.cancelFlight?.()
      viewer.camera.setView({ destination: C.Rectangle.fromDegrees(west, south, east, north) })
      emitStableNow()
      quietCamera()
    },
    zoomBy(delta) {
      if (!viewer) return
      const height = Math.max(viewer.camera.positionCartographic.height, 20)
      if (delta > 0) viewer.camera.zoomIn(Math.max(height * 0.5, 10))
      else viewer.camera.zoomOut(Math.max(height, 10))
      emitView()
    },
    resize() {
      viewer?.resize()
    },
    onView(cb) {
      viewCallback = cb
      return () => { if (viewCallback === cb) viewCallback = null }
    },
    onTileEvent(cb) {
      tileCb = cb
      return () => { if (tileCb === cb) tileCb = null }
    },
    retryTiles(id) {
      if (!viewer) return
      if (!id || id === BASE_TILE_ID) applyBase()
      const ids = id && id !== BASE_TILE_ID ? [id] : [...rasterEntries.keys()]
      let changed = false
      for (const layerId of ids) {
        const entry = rasterEntries.get(layerId)
        if (!entry) continue
        viewer.imageryLayers.remove(entry.layer, true)
        rasterEntries.delete(layerId)
        changed = true
      }
      if (changed) applyLayers()
    },
    getBounds() {
      return null
    },
  }
}