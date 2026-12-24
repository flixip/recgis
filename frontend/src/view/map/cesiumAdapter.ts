/** Cesium 版地图适配器（只读最小版）。
 *
 * - 底图 / 栅格图层走 `UrlTemplateImageryProvider` + WebMercator；
 * - 矢量走 `GeoJsonDataSource`，贴地显示；
 * - 相机暂时借用现有 `MapViewport`（center + zoom）与 Cesium 高度换算，
 *   不改 MapDoc 契约；3D 相机字段和切换入口后续再定；
 * - 不打包进业务 bundle：挂载时由 `cesiumLoader` 懒加载预构建 `Cesium.js`。
 */
import type { BaseMap } from '../../domain/basemap'
import type { VectorStyle } from '../../contract/types'
import { styleOfLayer } from '../../domain/vectorStyle'
import type { CanvasLayer, MapAdapter, MapBounds, MapViewport, TileEvent } from './types'
import { BASE_TILE_ID, TERRAIN_TILE_ID } from './types'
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
const pointIconCache = new Map<string, string>()

/** 矢量符号化的点形状贴图：GeoJsonDataSource 默认给点用大图钉，3D 里按符号化形状画成小圆点/方块等。 */
function pointIcon(shape: VectorStyle['point']['shape'], fill: string, stroke: string): string {
  const key = `${shape}|${fill}|${stroke}`
  const cached = pointIconCache.get(key)
  if (cached) return cached
  const size = 64
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d')
  if (!ctx) return ''
  const pad = 7
  ctx.fillStyle = fill
  ctx.strokeStyle = stroke
  ctx.lineWidth = 6
  ctx.lineJoin = 'round'
  ctx.beginPath()
  if (shape === 'square') {
    ctx.rect(pad + 2, pad + 2, size - 2 * (pad + 2), size - 2 * (pad + 2))
  } else if (shape === 'triangle') {
    ctx.moveTo(size / 2, pad + 2)
    ctx.lineTo(size - pad - 2, size - pad - 2)
    ctx.lineTo(pad + 2, size - pad - 2)
    ctx.closePath()
  } else if (shape === 'diamond') {
    ctx.moveTo(size / 2, pad)
    ctx.lineTo(size - pad, size / 2)
    ctx.lineTo(size / 2, size - pad)
    ctx.lineTo(pad, size / 2)
    ctx.closePath()
  } else {
    ctx.arc(size / 2, size / 2, size / 2 - pad - 3, 0, Math.PI * 2)
  }
  ctx.fill()
  ctx.stroke()
  const url = canvas.toDataURL('image/png')
  pointIconCache.set(key, url)
  return url
}

const RAISE_RATIO = 0.045
const RAISE_MAX_M = 520_000
const RAISE_BASE_LIFT_M = 200

interface RaisedLineCache {
  base: any[]
  raised: any[] | null
  active: boolean
}

/** 线几何的原始坐标与抬升副本按 entity 缓存：样式/透明度反复刷新时直接切换，不重复采样。 */
const raisedLineCache = new WeakMap<object, RaisedLineCache>()

function buildRaisedPositions(
  C: CesiumApi,
  source: any[],
  groundAt: (carto: any) => number,
): any[] | null {
  if (!Array.isArray(source) || source.length < 2) return null
  const ellipsoid = C.Ellipsoid.WGS84
  const legs: { geo: any; start: number; length: number }[] = []
  let total = 0
  let cursor = source[0]
  for (let index = 1; index < source.length; index += 1) {
    const next = source[index]
    if (!next) continue
    const start = C.Cartographic.fromCartesian(cursor, ellipsoid)
    const end = C.Cartographic.fromCartesian(next, ellipsoid)
    if (start && end) {
      const geo = new C.EllipsoidGeodesic(start, end, ellipsoid)
      const length = geo.surfaceDistance
      if (Number.isFinite(length) && length > 1) {
        legs.push({ geo, start: total, length })
        total += length
      }
    }
    cursor = next
  }
  if (!legs.length || total < 1) return null

  // 每约 160 km 取一个点，长航线中段圆顺，短航线也有足够的拱起采样
  const segments = Math.max(16, Math.min(160, Math.ceil(total / 160_000)))
  const peak = Math.min(total * RAISE_RATIO, RAISE_MAX_M)
  const out: any[] = []
  const scratch = new C.Cartographic()
  let legIndex = 0
  for (let index = 0; index <= segments; index += 1) {
    const fraction = index / segments
    const distance = total * fraction
    while (legIndex < legs.length - 1 && distance > legs[legIndex].start + legs[legIndex].length) {
      legIndex += 1
    }
    const leg = legs[legIndex]
    const local = Math.max(0, Math.min(leg.length, distance - leg.start))
    const carto = leg.geo.interpolateUsingSurfaceDistance(local, scratch)
    if (!carto) continue
    const ground = Math.max(0, groundAt(carto) || 0)
    const height = ground + RAISE_BASE_LIFT_M + peak * Math.sin(Math.PI * fraction)
    const surface = ellipsoid.cartographicToCartesian(carto, new C.Cartesian3())
    const normal = ellipsoid.geodeticSurfaceNormal(surface, new C.Cartesian3())
    const lift = C.Cartesian3.multiplyByScalar(normal, height, new C.Cartesian3())
    out.push(C.Cartesian3.add(surface, lift, new C.Cartesian3()))
  }
  return out.length >= 2 ? out : null
}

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
  /** 这个数据源当前是否已把折线抬成 3D 曲线；关掉时重建数据源恢复原生 clampToGround 贴地线 */
  raisedApplied: boolean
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
  /** 三维地形：wanted = 文档要的那个 layer.json；applied = 已挂上的；失败后等重试 */
  let terrainUrl: string | null = null
  let terrainApplied: string | null = null
  let terrainFailed = false
  let terrainGeneration = 0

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

  /** 按开关把折线在「贴地」和「离开球面的立体曲线」之间切换；原始坐标留一份，随时可逆。 */
  const applyLineHeight = (C: CesiumApi, entity: any, raised: boolean) => {
    const polyline = entity.polyline
    if (!polyline) return
    let cached = raisedLineCache.get(entity)
    if (!cached) {
      const current = polyline.positions?.getValue?.(C.JulianDate.now())
      if (!Array.isArray(current) || current.length < 2) return
      cached = {
        base: current.map((point: any) => C.Cartesian3.clone(point)),
        raised: null,
        active: false,
      }
      raisedLineCache.set(entity, cached)
      // 一开始就是贴地线：保持 GeoJSON 原生 clampToGround 几何，不动它
      if (!raised) return
    }
    if (raised) {
      if (!cached.raised) {
        const groundAt = (carto: any) => {
          try {
            const height = viewer?.scene?.globe?.getHeight?.(carto)
            return Number.isFinite(height) ? height : 0
          } catch {
            return 0
          }
        }
        try {
          cached.raised = buildRaisedPositions(C, cached.base, groundAt)
        } catch {
          cached.raised = null
        }
      }
      if (cached.raised) {
        cached.active = true
        polyline.clampToGround = false
        polyline.positions = cached.raised
        if (C.ArcType) polyline.arcType = C.ArcType.NONE
        return
      }
      // 抬升失败就保持现状（别把原本贴地的线关到地下）
      if (!cached.active) return
    }
    cached.active = false
    polyline.clampToGround = false
    polyline.positions = cached.base
    if (C.ArcType) polyline.arcType = C.ArcType.GEODESIC
  }

  const applyVectorStyle = (C: CesiumApi, dataSource: any, layer: CanvasLayer) => {
    const style = styleOfLayer(layer)
    const alpha = clamp01(layer.opacity)
    const lineColor = colorOf(C, style.line.color).withAlpha(clamp01(style.line.opacity * alpha))
    const polyFill = colorOf(C, style.polygon.fill).withAlpha(clamp01(style.polygon.fillOpacity * alpha))
    const polyStroke = colorOf(C, style.polygon.color).withAlpha(clamp01(style.polygon.opacity * alpha))
    const pointAlpha = clamp01(style.point.opacity * alpha)
    const icon = pointIcon(style.point.shape, style.point.fill, style.point.color)
    const pointSize = Math.max(4, style.point.size)

    for (const entity of dataSource.entities?.values ?? []) {
      if (entity.polygon) {
        entity.polygon.material = polyFill
        entity.polygon.outline = true
        entity.polygon.outlineColor = polyStroke
      }
      if (entity.polyline) {
        applyLineHeight(C, entity, style.line.raised3d === true)
        if (style.line.dash === 'solid') {
          entity.polyline.material = lineColor
        } else {
          entity.polyline.material = new C.PolylineDashMaterialProperty({
            color: lineColor,
            dashLength: style.line.dash === 'dotted' ? 3 : 10,
            gapColor: lineColor.withAlpha(0),
          })
        }
        entity.polyline.width = Math.max(1, style.line.width)
      }
      if (entity.billboard) {
        if (icon) entity.billboard.image = icon
        entity.billboard.width = pointSize
        entity.billboard.height = pointSize
        entity.billboard.color = C.Color.WHITE.withAlpha(pointAlpha)
      }
      if (entity.point) {
        entity.point.color = colorOf(C, style.point.fill).withAlpha(pointAlpha)
        entity.point.pixelSize = pointSize
        entity.point.outlineColor = colorOf(C, style.point.color).withAlpha(clamp01(alpha))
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
        entry.raisedApplied = styleOfLayer(entry.layer).line.raised3d === true
        dataSource.show = entry.layer.visible
        await viewer.dataSources.add(dataSource)
        if (destroyed || !viewer || vectorEntries.get(id) !== entry) {
          try { viewer?.dataSources.remove(dataSource, true) } catch { /* 视图已销毁 */ }
          return
        }
        // 等 add 落地的这段时间里图层样式/显隐可能又变了，按最新值再刷一次
        applyVectorStyle(C, dataSource, entry.layer)
        entry.raisedApplied = styleOfLayer(entry.layer).line.raised3d === true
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
      entry = { feature: layer.feature, layer, dataSource: null, loading: false, raisedApplied: false }
      vectorEntries.set(layer.id, entry)
    }
    entry.layer = layer
    const raisedNow = styleOfLayer(layer).line.raised3d === true
    if (entry.dataSource) {
      // Cesium 的数据源可视化器不会把 clampToGround 从 false 再切回贴地，重载一次最稳
      if (entry.raisedApplied && !raisedNow) {
        viewer?.dataSources.remove(entry.dataSource, true)
        entry.dataSource = null
        entry.raisedApplied = false
        loadVector(layer.id, entry)
        return
      }
      applyVectorStyle(C, entry.dataSource, layer)
      entry.raisedApplied = raisedNow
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

  /**
   * 地形光照固定到夏至正午前后：太阳高度角高，背光面不会出现成片死黑，又比无光照多一点立体明暗。
   * 只有启用地形时才开会，空地球 / 普通底图保持原来的不受光渲染。
   */
  const applyTerrainLighting = (on: boolean) => {
    if (!viewer || !cesium) return
    try {
      viewer.scene.globe.enableLighting = on
      viewer.scene.globe.lambertDiffuseMultiplier = 1.0
      if (on) {
        viewer.clock.shouldAnimate = false
        viewer.clock.currentTime = cesium.JulianDate.fromIso8601('2025-06-21T04:00:00Z')
      }
    } catch {
      /* 光照只是增强立体感，设置失败时保留无光照渲染 */
    }
  }

  /** 刚启用地形时如果相机还在垂直俯视，自动抬成 45° 斜视角：既保留原取景，又让起伏一眼可见。 */
  const tiltTerrainView = () => {
    if (!viewer || !cesium) return
    const C = cesium
    const pitch = viewer.camera.pitch
    if (Number.isFinite(pitch) && pitch > -1.42) return
    const height = viewer.camera.positionCartographic?.height
    if (!Number.isFinite(height) || height < 500) return
    try {
      const width = Math.max(host?.clientWidth || 800, 1)
      const screenHeight = canvasHeight(host)
      const center = new C.Cartesian2(width / 2, screenHeight / 2)
      const ellipsoid = viewer.scene.globe.ellipsoid
      const hit = viewer.camera.pickEllipsoid(center, ellipsoid)
      if (!hit) return
      const range = C.Cartesian3.distance(viewer.camera.positionWC, hit)
      if (!Number.isFinite(range) || range < 2000) return
      const tilt = C.Math.toRadians(45)
      suppressEmit = true
      viewer.camera.cancelFlight?.()
      // 绕屏幕中心的目标点把相机抬到正南上方 50° 俯角：用目标点的 ENU 坐标系算世界坐标再
      // setView。早先用 camera.lookAt + lookAtTransform(IDENTITY) 在当前 Cesium 预构建包上
      // 只改了相机读数，实际渲染矩阵仍停在俯视，画面不会倾斜。
      const target = C.Transforms.eastNorthUpToFixedFrame(hit)
      const offset = new C.Cartesian3(0, -range * Math.cos(tilt), range * Math.sin(tilt))
      const position = C.Matrix4.multiplyByPoint(target, offset, new C.Cartesian3())
      viewer.camera.setView({
        destination: position,
        orientation: { heading: 0, pitch: -tilt, roll: 0 },
      })
      // 目标点与斜距没变，center/zoom 仍是原来的取景：不回调 onView，免得刚打开就标「未保存」
      quietCamera()
    } catch {
      /* 取不到地表焦点就保持原视角 */
    }
  }

  const applyTerrain = (force = false) => {
    if (!viewer || !cesium || destroyed) return
    const C = cesium
    const wanted = terrainUrl
    if (!force && wanted === terrainApplied && !terrainFailed) return
    const wasApplied = terrainApplied === wanted && !terrainFailed
    const generation = ++terrainGeneration
    terrainApplied = wanted
    terrainFailed = false

    if (!wanted) {
      try {
        applyTerrainLighting(false)
        viewer.terrainProvider = new C.EllipsoidTerrainProvider()
      } catch { /* 没有椭球 provider 时什么也不改 */ }
      tileCb?.({ id: TERRAIN_TILE_ID, status: 'reset' })
      return
    }

    // CesiumTerrainProvider.fromUrl 拉 layer.json；失败（服务没启动 / 不是 DEM / 没数据）报给探活条
    Promise.resolve(C.CesiumTerrainProvider.fromUrl(wanted, { requestVertexNormals: true }))
      .then((provider: any) => {
        if (destroyed || !viewer || generation !== terrainGeneration) {
          try { provider?.destroy?.() } catch { /* 丢弃过期 provider */ }
          return
        }
        provider.errorEvent?.addEventListener?.((error: any) => {
          if (generation !== terrainGeneration) return
          terrainFailed = true
          // error 里是 Cesium 的 z/x/y（y 为北起）；不展开成 template，探活条用统一的地形说明
          tileCb?.({ id: TERRAIN_TILE_ID, status: 'error', url: undefined })
          void error
        })
        viewer.terrainProvider = provider
        applyTerrainLighting(true)
        // 只在刚启用 / 失败重试成功时调整一次，不覆盖用户后来自己转的角度
        if (!wasApplied) tiltTerrainView()
        tileCb?.({ id: TERRAIN_TILE_ID, status: 'reset' })
      })
      .catch(() => {
        if (destroyed || generation !== terrainGeneration) return
        terrainFailed = true
        tileCb?.({ id: TERRAIN_TILE_ID, status: 'error' })
      })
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
      // 底图/图层/地形统一由 MapCanvas 挂载完成后的同步流程按序注入：
      // 地形如果在这里就加载，provider 往往比 .then 更快就绪并完成自动倾斜，
      // 随后上层补跳初始视野（setView）会把相机重新压回垂直俯视
    },
    destroy() {
      destroyed = true
      terrainGeneration += 1
      terrainApplied = null
      terrainUrl = null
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
    setTerrain(nextUrl) {
      const normalized = nextUrl || null
      // 挂载前 MapCanvas 的地形 effect 可能先一步记下 URL（当时还没 viewer）；
      // 等 viewer 就绪后上层会再调一次 setTerrain，此时虽 URL 相同但还没真正应用，要继续。
      if (normalized === terrainUrl && (normalized === null || terrainApplied === normalized)) return
      terrainUrl = normalized
      terrainApplied = null
      terrainFailed = false
      if (!viewer || !cesium || destroyed) return
      applyTerrain(true)
    },
    setView(next, opts) {
      suppressEmit = true
      applyView(next)
      if (opts?.animate) emitStableNow()
      quietCamera()
      // 地形图重新落相机（hydrate 补跳 / 重新打开保存图）时保持斜视，否则会回到正俯视看不出起伏
      if (terrainUrl && terrainApplied === terrainUrl) tiltTerrainView()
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
      if (!id || id === TERRAIN_TILE_ID) applyTerrain(true)
      const ids = id && id !== BASE_TILE_ID && id !== TERRAIN_TILE_ID
        ? [id] : [...rasterEntries.keys()]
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