import { describe, expect, it } from 'vitest'
import type { ChartDto, Layer, ServiceDto } from '../src/contract/types'
import {
  emptyDraft, fingerprint, mapDataTableIds, refsOf, shareOf, type Draft,
} from '../src/editor/state/mapdoc'

function service(overrides: Partial<ServiceDto> = {}): ServiceDto {
  return {
    id: 's1', name: '服务', source: 'local', kind: 'raster', path: null, url: null,
    render: null,
    gee: null,
    gee_run: null,
    legend: { visible: false, title: '', position: 'bottom-left', direction: 'horizontal', columns: 2, numbers: true },
    mode: null, rev: 1, created_at: 0, updated_at: 0, stale: false,
    ...overrides,
  }
}

function layer(overrides: Partial<Layer> = {}): Layer {
  return {
    id: 's1', service: service(), kind: 'raster', visible: true, opacity: 1,
    color: '#17a06d', spec: null, feature: null, tiles: '', ...overrides,
  }
}

function draft(overrides: Partial<Draft> = {}): Draft {
  return {
    name: '图', dimension: '2d', layers: [], tables: [], view: { center: [34.8, 113.9], zoom: 6 },
    basemap: null, basemaps: [], terrain: null, charts: [],
    layout: { share: shareOf(null) }, ...overrides,
  }
}

function chart(id: string, serviceId: string): ChartDto {
  return {
    id, service: serviceId, slot: 'left',
    spec: { by: '城市', measure: '人口', agg: 'sum', series_by: null, kind: 'bar', limit: 20, title: '', aspect: 4 / 3 },
  }
}

describe('mapdoc.refsOf', () => {
  it('缺省不写 legend_visible（继承服务默认），单独开/关过才写', () => {
    const refs = refsOf([layer(), layer({ id: 's2', legendVisible: true }), layer({ id: 's3', legendVisible: false })])
    expect(refs[0]).toEqual({ service: 's1', visible: true, opacity: 1 })
    expect('legend_visible' in refs[0]).toBe(false)
    expect(refs[1].legend_visible).toBe(true)
    expect(refs[2].legend_visible).toBe(false)
  })
})

describe('mapdoc.fingerprint', () => {
  it('同一份内容指纹稳定；图例显隐与分享排版改动都算有改动', () => {
    const base = draft({ layers: refsOf([layer()]) })
    expect(fingerprint(base)).toBe(fingerprint({ ...base, layers: [...base.layers] }))

    const legendOn = refsOf([layer({ legendVisible: true })])
    expect(fingerprint({ ...base, layers: legendOn })).not.toBe(fingerprint(base))

    const moved = shareOf(null)
    moved.zoom = { on: true, corner: 'br' }
    expect(fingerprint({ ...base, layout: { share: moved } })).not.toBe(fingerprint(base))

    expect(fingerprint({ ...base, dimension: '3d' })).not.toBe(fingerprint(base))
    expect(fingerprint({ ...base, terrain: 'dem1' })).not.toBe(fingerprint(base))
  })
})

describe('mapdoc.mapDataTableIds', () => {
  it('挂上来的表 ∪ 图表在用的表，去重且保持先后', () => {
    expect(mapDataTableIds(['t1', 't2'], [chart('c1', 't2'), chart('c2', 't3')]))
      .toEqual(['t1', 't2', 't3'])
    expect(mapDataTableIds([], [])).toEqual([])
  })
})

describe('mapdoc.emptyDraft', () => {
  it('新草稿只带分享排版，不带工作区窗格偏好；维度默认 2D，也能建 3D', () => {
    const made = emptyDraft(null, { share: shareOf(null) })
    expect(made.layers).toEqual([])
    expect(made.tables).toEqual([])
    expect(made.dimension).toBe('2d')
    expect(made.terrain).toBeNull()
    expect(made.name).toBe('未命名地图')
    const made3d = emptyDraft(null, { share: shareOf(null) }, '3d')
    expect(made3d.dimension).toBe('3d')
    expect(made3d.name).toBe('未命名3维地图')
    expect(Object.keys(made.layout)).toEqual(['share'])
  })
})