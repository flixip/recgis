import { describe, expect, it } from 'vitest'
import type { Layer, ServiceDto } from '../src/contract/types'
import { legendVisibleOf, upsertLayer } from '../src/domain/layers'

function service(visible: boolean): ServiceDto {
  return {
    id: 's1', name: '服务', source: 'local', kind: 'raster', path: null, url: null,
    render: null,
    gee: null,
    gee_run: null,
    legend: { visible, title: '', position: 'bottom-left', direction: 'horizontal', columns: 2, numbers: true },
    mode: null, rev: 1, created_at: 0, updated_at: 0, stale: false,
  }
}

function layer(overrides: Partial<Layer> = {}): Layer {
  return {
    id: 's1', service: service(false), kind: 'raster', visible: true, opacity: 1,
    color: '#17a06d', spec: null, feature: null, tiles: '', ...overrides,
  }
}

describe('legendVisibleOf', () => {
  it('层上单独设过听层的，没设过继承服务默认', () => {
    expect(legendVisibleOf(layer())).toBe(false)
    expect(legendVisibleOf(layer({ service: service(true) }))).toBe(true)
    expect(legendVisibleOf(layer({ legendVisible: true }))).toBe(true)
    expect(legendVisibleOf(layer({ service: service(true), legendVisible: false }))).toBe(false)
  })
})

describe('upsertLayer', () => {
  it('同一服务再加一层时保留原来的显隐/透明度/图例显隐/颜色', () => {
    const old = layer({ visible: false, opacity: 0.4, legendVisible: true, color: '#e8590c' })
    const next = upsertLayer([old], layer({ visible: true, opacity: 1, legendVisible: false }))
    expect(next).toHaveLength(1)
    expect(next[0]).toMatchObject({
      color: '#e8590c', visible: false, opacity: 0.4, legendVisible: true,
    })
  })
})