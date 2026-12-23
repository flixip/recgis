/** GEE 影像下载的纯逻辑：作业状态文案、波段摘要、范围与像元估算。 */
import type {
  GeeDownloadJobDto, GeeServiceLayerDto, ServiceDto,
} from '../contract/types'

export const DOWNLOAD_STATUS_TEXT: Record<GeeDownloadJobDto['status'], string> = {
  queued: '排队中…',
  preparing: '正在解析影像与投影…',
  downloading: '正在下载瓦片…',
  finalizing: '正在写入 GeoTIFF…',
  done: '已完成',
  error: '下载失败',
}

export function isDownloadActive(job: GeeDownloadJobDto | null): boolean {
  return job !== null && job.status !== 'done' && job.status !== 'error'
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`
}

export function formatNum(value: number, digits = 4): string {
  return Number.isFinite(value) ? value.toFixed(digits) : '?'
}

/** 粗估像元尺寸：只用于让用户对下载量有概念，实际由 geedim 按 CRS 精确计算 */
export function estimatePixels(
  bounds: [[number, number], [number, number]],
  scale: number,
): { w: number; h: number } | null {
  const [[south, west], [north, east]] = bounds
  if (!(scale > 0) || !(west < east && south < north)) return null
  const midLat = ((south + north) / 2) * Math.PI / 180
  const widthM = Math.abs(east - west) * 111320 * Math.max(0.01, Math.cos(midLat))
  const heightM = Math.abs(north - south) * 110540
  return {
    w: Math.max(1, Math.round(widthM / scale)),
    h: Math.max(1, Math.round(heightM / scale)),
  }
}

export function layerBounds(
  layer: GeeServiceLayerDto,
  service: ServiceDto,
): [[number, number], [number, number]] | null {
  return layer.bounds ?? service.gee?.bounds ?? null
}

export interface DownloadProgressView {
  pct: number
  active: boolean
  /** 面板内完整阶段文案 */
  stage: string
  /** 右下角缩略 tip 的短文案 */
  shortStage: string
}

export function describeDownloadProgress(job: GeeDownloadJobDto): DownloadProgressView {
  const pct = Math.max(0, Math.min(100, Math.round(job.progress)))
  const active = isDownloadActive(job)
  let stage = DOWNLOAD_STATUS_TEXT[job.status]
  let shortStage = stage
  if (job.status === 'downloading' && job.tiles_total > 0) {
    stage = `正在下载瓦片 ${job.tiles_done}/${job.tiles_total}`
    shortStage = `瓦片 ${job.tiles_done}/${job.tiles_total}`
  } else if (job.status === 'done') {
    stage = `已完成 · ${formatBytes(job.bytes)}`
    shortStage = `已保存 · ${formatBytes(job.bytes)}`
  } else if (job.status === 'error') {
    const message = job.error ?? '下载失败'
    stage = message
    shortStage = message
  }
  return { pct, active, stage, shortStage }
}

/** 当前选定波段的展示文案；全部波段传 null */
export function describeChosenBands(
  chosenBands: string[] | null,
  allBands: string[],
): string {
  if (chosenBands === null) return `全部 ${allBands.length} 个波段`
  if (chosenBands.length === 0) return '未选波段'
  return `${chosenBands.length} 个波段（${chosenBands.join('、')}）`
}