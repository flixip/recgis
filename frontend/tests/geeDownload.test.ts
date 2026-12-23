import { describe, expect, it } from 'vitest'
import type {
  GeeDownloadJobDto, GeeServiceConfigDto, GeeServiceLayerDto, ServiceDto,
} from '../src/contract/types'
import {
  describeChosenBands, describeDownloadProgress, estimatePixels, formatBytes, formatNum,
  isDownloadActive, layerBounds,
} from '../src/domain/geeDownload'

function job(overrides: Partial<GeeDownloadJobDto> = {}): GeeDownloadJobDto {
  return {
    id: 'j1', service_id: 's1', service_name: '服务', layer_id: 'l1', layer_name: '图层',
    filename: 'a.tif', path: '/tmp/a.tif', scale: 100, crs: 'EPSG:4326', bands: [],
    status: 'downloading', progress: 0, tiles_done: 0, tiles_total: 0, bytes: 0,
    error: null, created_at: 0, updated_at: 0, finished_at: null, ...overrides,
  }
}

function service(gee: GeeServiceConfigDto | null): ServiceDto {
  return {
    id: 's1', name: '服务', source: 'gee', kind: 'raster', path: null, url: null,
    render: null, gee, gee_run: null,
    legend: { visible: true, title: '', position: 'bottom-left', direction: 'horizontal', columns: 2, numbers: true },
    mode: null, rev: 1, created_at: 0, updated_at: 0, stale: false,
  }
}

function layer(overrides: Partial<GeeServiceLayerDto> = {}): GeeServiceLayerDto {
  return { id: 'l1', name: '图层', kind: 'visualize', ...overrides }
}

function config(overrides: Partial<GeeServiceConfigDto> = {}): GeeServiceConfigDto {
  return {
    dataset_id: 'D', dataset_type: 'image_collection', operators: [], layers: [],
    bounds: null, ...overrides,
  }
}

describe('isDownloadActive', () => {
  it('排队/准备/下载/收尾算进行中，完成与失败不算', () => {
    expect(isDownloadActive(null)).toBe(false)
    for (const status of ['queued', 'preparing', 'downloading', 'finalizing'] as const) {
      expect(isDownloadActive(job({ status }))).toBe(true)
    }
    expect(isDownloadActive(job({ status: 'done' }))).toBe(false)
    expect(isDownloadActive(job({ status: 'error' }))).toBe(false)
  })
})

describe('describeDownloadProgress', () => {
  it('下载中按瓦片进度显示完整与短文案，百分比夹紧并取整', () => {
    const view = describeDownloadProgress(job({
      status: 'downloading', progress: 8.4, tiles_done: 3, tiles_total: 14,
    }))
    expect(view).toEqual({
      pct: 8, active: true,
      stage: '正在下载瓦片 3/14', shortStage: '瓦片 3/14',
    })
    expect(describeDownloadProgress(job({ progress: 140 })).pct).toBe(100)
    expect(describeDownloadProgress(job({ progress: -2 })).pct).toBe(0)
  })

  it('瓦片总数未知时退回阶段文案', () => {
    const view = describeDownloadProgress(job({ status: 'downloading', tiles_total: 0 }))
    expect(view.stage).toBe('正在下载瓦片…')
    expect(view.shortStage).toBe('正在下载瓦片…')
  })

  it('完成时两边都用格式化体积，但措辞不同', () => {
    const view = describeDownloadProgress(job({ status: 'done', progress: 100, bytes: 4 * 1024 * 1024 }))
    expect(view.stage).toBe('已完成 · 4.00 MB')
    expect(view.shortStage).toBe('已保存 · 4.00 MB')
    expect(view.active).toBe(false)
  })

  it('失败优先用 GEE 错误，缺省文案为下载失败', () => {
    expect(describeDownloadProgress(job({ status: 'error', error: '配额不足' })).stage).toBe('配额不足')
    const fallback = describeDownloadProgress(job({ status: 'error', error: null }))
    expect(fallback.stage).toBe('下载失败')
    expect(fallback.shortStage).toBe('下载失败')
  })

  it('其他阶段沿用状态表文案', () => {
    for (const [status, text] of [
      ['queued', '排队中…'], ['preparing', '正在解析影像与投影…'], ['finalizing', '正在写入 GeoTIFF…'],
    ] as const) {
      const view = describeDownloadProgress(job({ status }))
      expect(view.stage).toBe(text)
      expect(view.shortStage).toBe(text)
    }
  })
})

describe('describeChosenBands', () => {
  it('全部 / 未选 / 子集三种展示', () => {
    expect(describeChosenBands(null, ['B4', 'B3', 'B2'])).toBe('全部 3 个波段')
    expect(describeChosenBands([], ['B4', 'B3', 'B2'])).toBe('未选波段')
    expect(describeChosenBands(['B4', 'B3'], ['B4', 'B3', 'B2'])).toBe('2 个波段（B4、B3）')
  })
})

describe('estimatePixels', () => {
  it('按纬度与分辨率估算像元并保证至少 1 像元', () => {
    expect(estimatePixels([[0, 0], [1, 1]], 100)).toEqual({ w: 1113, h: 1105 })
    expect(estimatePixels([[0, 0], [1, 1]], 1e9)).toEqual({ w: 1, h: 1 })
  })

  it('分辨率无效或范围反向时返回 null', () => {
    expect(estimatePixels([[0, 0], [1, 1]], 0)).toBeNull()
    expect(estimatePixels([[0, 1], [1, 0]], 100)).toBeNull()
  })
})

describe('layerBounds', () => {
  const b1: [[number, number], [number, number]] = [[1, 2], [3, 4]]
  const b2: [[number, number], [number, number]] = [[5, 6], [7, 8]]

  it('优先图层自身范围，缺失时退回服务 AOI，再没有则 null', () => {
    expect(layerBounds(layer({ bounds: b1 }), service(config({ bounds: b2 })))).toEqual(b1)
    expect(layerBounds(layer(), service(config({ bounds: b2 })))).toEqual(b2)
    expect(layerBounds(layer(), service(config()))).toBeNull()
    expect(layerBounds(layer(), service(null))).toBeNull()
  })
})

describe('格式化', () => {
  it('formatBytes 处理 B / KB / MB 与非法值', () => {
    expect(formatBytes(0)).toBe('0 B')
    expect(formatBytes(512)).toBe('512 B')
    expect(formatBytes(1536)).toBe('1.5 KB')
    expect(formatBytes(2.5 * 1024 * 1024)).toBe('2.50 MB')
    expect(formatBytes(Number.NaN)).toBe('0 B')
  })

  it('formatNum 对非有限值返回问号', () => {
    expect(formatNum(12.3456)).toBe('12.3456')
    expect(formatNum(12.3456, 2)).toBe('12.35')
    expect(formatNum(Number.POSITIVE_INFINITY)).toBe('?')
  })
})