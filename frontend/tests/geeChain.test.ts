import { describe, expect, it } from 'vitest'
import type { GeeServiceConfigDto } from '../src/contract/types'
import {
  buildGeePayload, frozenVectorsFromConfig, geometryKindLabel, INPUTS_OF, isSourceOp, makeOp,
  META_OPS, OP_META, OP_ORDER, opSignature, opsFromGeeConfig, splitTokens, validateChain,
  type UIOp, type VectorChoice,
} from '../src/domain/geeChain'

const polygon = {
  type: 'FeatureCollection',
  features: [{
    type: 'Feature',
    properties: {},
    geometry: { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]]] },
  }],
}
const point = {
  type: 'FeatureCollection',
  features: [{
    type: 'Feature',
    properties: {},
    geometry: { type: 'Point', coordinates: [0, 0] },
  }],
}

const polyChoice: VectorChoice = {
  id: 'v-poly', name: '面图层', kindLabel: '面', polygonOnly: true, hasGeometry: true,
}
const pointChoice: VectorChoice = {
  id: 'v-point', name: '点图层', kindLabel: '点', polygonOnly: false, hasGeometry: true,
}

const collection = (overrides: Partial<UIOp> = {}): UIOp => ({
  ...makeOp('imageCollection', [polyChoice], { datasetId: 'COPERNICUS/S2_SR_HARMONIZED' }),
  start: '2025-01-01', end: '2025-02-01', limit: '500',
  ...overrides,
})

describe('GEE 算子元数据（来自后端生成物）', () => {
  it('按后端注册表顺序提供源算子与普通算子', () => {
    expect(OP_ORDER[0]).toBe('imageCollection')
    expect(OP_ORDER[1]).toBe('image')
    expect(OP_ORDER.slice(2)).toEqual([
      'filterMetadata', 'select', 'median', 'max', 'min', 'first', 'mean', 'mosaic',
      'clip', 'visualize', 'autovisualize',
    ])
    expect(OP_META.visualize).toMatchObject({ label: '可视化', layer: true, output: 'SAME' })
    expect(OP_META.autovisualize.layer).toBe(true)
    expect(OP_META.median).toMatchObject({ input: 'ImageCollection', output: 'Image' })
    expect(OP_META.select.layer).toBe(false)
    expect(OP_META.imageCollection.source).toBe(true)
    expect(META_OPS.map((item) => item.value)).toEqual([
      'equals', 'not_equals', 'less_than', 'greater_than', 'not_less_than', 'not_greater_than',
    ])
    expect(META_OPS[0].label).toBe('等于 (==)')
  })

  it('提供输入类型与签名展示', () => {
    expect(INPUTS_OF(OP_META.imageCollection)).toEqual([])
    expect(INPUTS_OF(OP_META.select)).toEqual(['Image', 'ImageCollection'])
    expect(opSignature(OP_META.imageCollection)).toBe('数据源 → ImageCollection')
    expect(opSignature(OP_META.select)).toBe('Image/ImageCollection → 原类型')
    expect(isSourceOp('image')).toBe(true)
    expect(isSourceOp('median')).toBe(false)
    expect(splitTokens(' B4, B3；B2  ')).toEqual(['B4', 'B3', 'B2'])
  })
})

describe('geometryKindLabel', () => {
  it('识别点/线/面与混合几何', () => {
    expect(geometryKindLabel(polygon)).toEqual({ label: '面', polygonOnly: true, hasGeometry: true })
    expect(geometryKindLabel(point)).toEqual({ label: '点', polygonOnly: false, hasGeometry: true })
    expect(geometryKindLabel({
      type: 'GeometryCollection',
      geometries: [
        { type: 'LineString', coordinates: [[0, 0], [1, 1]] },
        { type: 'MultiPolygon', coordinates: [] },
      ],
    })).toEqual({ label: '线/面', polygonOnly: false, hasGeometry: true })
    expect(geometryKindLabel({ type: 'FeatureCollection', features: [] })).toEqual({
      label: '未知几何', polygonOnly: false, hasGeometry: false,
    })
  })
})

describe('makeOp', () => {
  it('影像集合默认 limit=500 并选第一个矢量', () => {
    const op = makeOp('imageCollection', [polyChoice], { datasetId: 'DS' })
    expect(op).toMatchObject({
      op: 'imageCollection', datasetId: 'DS', start: '', end: '', limit: '500',
      vectorId: 'v-poly',
    })
  })

  it('clip 默认沿用影像集合范围，单景影像改走另选面图层', () => {
    expect(makeOp('clip', [pointChoice, polyChoice], { sourceOp: 'imageCollection' }))
      .toMatchObject({ clipMode: 'same' })
    expect(makeOp('clip', [pointChoice, polyChoice], { sourceOp: 'image' }))
      .toMatchObject({ clipMode: 'custom', clipVectorId: 'v-poly' })
    expect(makeOp('filterMetadata', []))
      .toMatchObject({ prop: '', metaOp: 'equals', metaValue: '' })
    expect(makeOp('visualize', [])).toMatchObject({ bands: '', min: '', max: '', gamma: '', palette: '' })
    const a = makeOp('median', [])
    const b = makeOp('median', [])
    expect(a.uid).not.toBe(b.uid)
  })
})

describe('validateChain 类型推导与参数校验', () => {
  it('合法链逐级推导并登记出图层', () => {
    const ops = [collection(), makeOp('median', []), makeOp('visualize', []), makeOp('autovisualize', [])]
    ops[2].bands = 'B4,B3,B2'
    ops[2].layerName = '真彩色'
    const result = validateChain(ops, [polyChoice])
    expect(result.valid).toBe(true)
    expect(result.finalType).toBe('Image')
    expect(result.steps.map((step) => step.typeLabel)).toEqual([
      '数据源 → ImageCollection', 'ImageCollection → Image', 'Image → Image', 'Image → Image',
    ])
    expect(result.layers).toEqual([
      { kind: 'visualize', name: '真彩色' },
      { kind: 'autovisualize', name: '自动拉伸 2' },
    ])
  })

  it('拒绝缺数据源、数据源不在首位、类型不匹配', () => {
    const empty = validateChain([], [polyChoice])
    expect(empty.valid).toBe(false)
    const noSource = validateChain([makeOp('median', [])], [polyChoice])
    expect(noSource.valid).toBe(false)
    expect(noSource.rowErrors[noSource.steps[0] ? Object.keys(noSource.rowErrors)[0] : ''])
      .toBe('前面还没有数据源算子，先添加影像集合或单景影像')

    const wrongInput = validateChain([collection(), makeOp('visualize', [])], [polyChoice])
    expect(wrongInput.valid).toBe(false)
    expect(Object.values(wrongInput.rowErrors)).toContain('需要 Image 输入，当前是 ImageCollection')
    expect(wrongInput.steps[1].allowed).toBe(false)

    const twoSources = validateChain([collection(), collection()], [polyChoice])
    expect(twoSources.valid).toBe(false)
    expect(Object.values(twoSources.rowErrors)).toContain('数据源算子只能放在算子链第一位')
  })

  it('影像集合必填参数与 limit 范围', () => {
    expect(Object.values(validateChain([collection({ start: '' })], [polyChoice]).rowErrors))
      .toContain('填开始日期和结束日期（结束日期不含）')
    expect(Object.values(validateChain([collection({ start: '2025-02-01', end: '2025-01-01' })], [polyChoice]).rowErrors))
      .toContain('开始日期要早于结束日期（结束日期不含）')
    expect(Object.values(validateChain([collection()], []).rowErrors))
      .toContain('当前地图上没有矢量图层，先把点/线/面数据加入地图')
    expect(Object.values(validateChain([collection({ vectorId: 'missing' })], [polyChoice]).rowErrors))
      .toContain('选一个地图上的矢量图层作为空间范围')
    expect(Object.values(validateChain([collection({ limit: 'abc' })], [polyChoice]).rowErrors))
      .toContain('limit 要是大于 0 的整数')
    expect(Object.values(validateChain([collection({ limit: '0' })], [polyChoice]).rowErrors))
      .toContain('limit 必须大于 0')
    const noGeom = validateChain(
      [collection({ vectorId: 'v-empty' })],
      [{ ...polyChoice, id: 'v-empty', hasGeometry: false }],
    )
    expect(Object.values(noGeom.rowErrors)).toContain('所选矢量图层没有几何坐标')
  })

  it('clip 同集合范围要求面图层，自定义范围也要面图层', () => {
    const samePoint = validateChain([
      collection({ vectorId: 'v-point' }),
      makeOp('median', []),
      makeOp('clip', [], { sourceOp: 'imageCollection' }),
    ], [pointChoice])
    expect(Object.values(samePoint.rowErrors).some((msg) => msg.includes('clip 需要面/多面几何'))).toBe(true)
    const customPoint: UIOp = { ...makeOp('clip', [], { sourceOp: 'image' }), clipVectorId: 'v-point' }
    const result = validateChain([collection(), makeOp('median', []), customPoint], [pointChoice, polyChoice])
    expect(Object.values(result.rowErrors).some((msg) => msg.includes('当前选的是点'))).toBe(true)
    const noPoly = validateChain(
      [collection(), makeOp('median', []), { ...customPoint, clipVectorId: 'v-poly' }],
      [pointChoice],
    )
    expect(Object.values(noPoly.rowErrors)).toContain('地图上没有面状矢量图层可作为 clip 范围')
  })

  it('可视化参数校验', () => {
    const base = (patch: Partial<UIOp>): UIOp[] => [
      collection(), makeOp('median', []), { ...makeOp('visualize', []), ...patch },
    ]
    expect(Object.values(validateChain(base({ bands: 'B1,B2,B3,B4' }), [polyChoice]).rowErrors))
      .toContain('bands 最多 3 个波段')
    expect(Object.values(validateChain(base({ min: '0' }), [polyChoice]).rowErrors))
      .toContain('min 和 max 要同时填写，或同时留空')
    expect(Object.values(validateChain(base({ min: 'a', max: '1' }), [polyChoice]).rowErrors))
      .toContain('min 里有不是数字的值：a')
    expect(Object.values(validateChain(base({ gamma: '0' }), [polyChoice]).rowErrors))
      .toContain('gamma 必须大于 0')
    expect(Object.values(validateChain(base({ bands: 'B1,B2', min: '0,0,0', max: '1,1,1' }), [polyChoice]).rowErrors))
      .toContain('min 有 3 个数，与 bands（2 个）对不上')
    expect(Object.values(validateChain(base({ palette: 'black' }), [polyChoice]).rowErrors))
      .toContain('palette 至少需要 2 个颜色')
    expect(Object.values(validateChain(base({ bands: 'B1,B2', palette: 'black,white' }), [polyChoice]).rowErrors))
      .toContain('palette 只用于单波段：bands 请只填 1 个')
  })

  it('属性筛选比较方式必须在选项内', () => {
    const filter = { ...makeOp('filterMetadata', []), prop: 'CLOUD', metaOp: 'bad-op', metaValue: '1' }
    const result = validateChain([collection(), filter], [polyChoice])
    expect(Object.values(result.rowErrors)).toContain('选比较方式')
    expect(Object.values(validateChain([collection(), { ...filter, metaOp: 'equals' }], [polyChoice]).rowErrors)
      .every((msg) => msg === '')).toBe(true)
  })
})

describe('已发布配置反解与发布载荷', () => {
  const config: GeeServiceConfigDto = {
    dataset_id: 'COPERNICUS/S2_SR_HARMONIZED',
    dataset_type: 'image_collection',
    operators: [
      { name: 'filterDate', params: { start: '2025-01-01', end: '2025-02-01' } },
      {
        name: 'filterBounds',
        params: {
          vector_service_id: 'v-bounds', vector_name: '边界', geometry: polygon,
        },
      },
      { name: 'limit', params: { limit: 500 } },
      {
        name: 'filterMetadata',
        params: { name: 'CLOUDY_PIXEL_PERCENTAGE', op: 'less_than', value: 20 },
      },
      { name: 'select', params: { bands: ['B4', 'B3', 'B2'] } },
      { name: 'median', params: {} },
      {
        name: 'clip',
        params: {
          mode: 'custom', vector_service_id: 'v-clip', vector_name: '裁剪面', geometry: polygon,
        },
      },
      {
        name: 'visualize',
        params: {
          name: '真彩色', bands: ['B4', 'B3', 'B2'],
          vis_params: { min: [0, 0, 0], max: [3000, 3000, 3000], gamma: [1] },
        },
      },
      {
        name: 'autovisualize',
        params: { name: '自动', bands: 'B4', palette: ['black', 'white'] },
      },
      { name: 'unknownOp', params: {} },
    ],
    layers: [],
    bounds: [[0, 0], [1, 1]],
  }

  it('提取冻结矢量并去重', () => {
    const frozen = frozenVectorsFromConfig(config)
    expect(frozen).toEqual([
      { id: 'v-bounds', name: '边界', geometry: polygon },
      { id: 'v-clip', name: '裁剪面', geometry: polygon },
    ])
    const deduped = frozenVectorsFromConfig({
      ...config,
      operators: [
        config.operators[1],
        { name: 'clip', params: { mode: 'same' } },
      ],
    })
    expect(deduped).toHaveLength(1)
    expect(frozenVectorsFromConfig(null)).toEqual([])
  })

  it('反解回 UIOp 链并能重新通过校验和生成载荷', () => {
    const frozen = frozenVectorsFromConfig(config)
    const ops = opsFromGeeConfig(config, frozen)
    expect(ops.map((op) => op.op)).toEqual([
      'imageCollection', 'filterMetadata', 'select', 'median', 'clip', 'visualize',
      'autovisualize',
    ])
    expect(ops[0]).toMatchObject({
      datasetId: 'COPERNICUS/S2_SR_HARMONIZED', start: '2025-01-01', end: '2025-02-01',
      limit: '500', vectorId: 'v-bounds', vectorName: '边界', vectorGeometry: polygon,
    })
    expect(ops[1]).toMatchObject({
      prop: 'CLOUDY_PIXEL_PERCENTAGE', metaOp: 'less_than', metaValue: '20',
    })
    expect(ops[2]).toMatchObject({ bands: 'B4, B3, B2' })
    expect(ops[4]).toMatchObject({
      clipMode: 'custom', clipVectorId: 'v-clip', clipVectorName: '裁剪面', clipGeometry: polygon,
    })
    expect(ops[5]).toMatchObject({
      layerName: '真彩色', bands: 'B4, B3, B2', min: '0, 0, 0', max: '3000, 3000, 3000',
      gamma: '1',
    })
    expect(ops[6]).toMatchObject({ layerName: '自动', bands: 'B4', palette: 'black, white' })

    const choices: VectorChoice[] = frozen.map((item) => {
      const info = geometryKindLabel(item.geometry)
      return {
        id: item.id, name: item.name, kindLabel: info.label,
        polygonOnly: info.polygonOnly, hasGeometry: info.hasGeometry, frozen: true,
      }
    })
    expect(validateChain(ops, choices).valid).toBe(true)

    const payload = buildGeePayload(ops, choices)
    expect(payload).not.toBeNull()
    expect(payload?.dataset_id).toBe('COPERNICUS/S2_SR_HARMONIZED')
    expect(payload?.dataset_type).toBe('image_collection')
    expect(payload?.operators.map((op) => op.name)).toEqual([
      'filterDate', 'filterBounds', 'limit', 'filterMetadata', 'select', 'median',
      'clip', 'visualize', 'autovisualize',
    ])
    expect(payload?.operators[1].params).toMatchObject({
      vector_service_id: 'v-bounds', vector_name: '边界', geometry: polygon,
    })
    expect(payload?.operators[4].params).toEqual({ bands: 'B4, B3, B2' })
    expect(payload?.operators[6].params).toMatchObject({
      mode: 'custom', vector_service_id: 'v-clip', vector_name: '裁剪面', geometry: polygon,
    })
    expect(payload?.operators[7].params).toEqual({
      name: '真彩色', bands: 'B4, B3, B2', min: '0, 0, 0', max: '3000, 3000, 3000',
      gamma: '1', palette: '',
    })
    expect(payload?.operators[8].params).toEqual({
      name: '自动', bands: 'B4', palette: 'black, white',
    })
  })

  it('单景影像只反解一个 image 源，不展开集合三算子', () => {
    const imageConfig: GeeServiceConfigDto = {
      dataset_id: 'USGS/SRTMGL1_003',
      dataset_type: 'image',
      operators: [
        { name: 'clip', params: { mode: 'same' } },
        { name: 'visualize', params: { name: '高程', bands: ['elevation'], min: 0, max: 3000 } },
      ],
      layers: [],
      bounds: null,
    }
    const ops = opsFromGeeConfig(imageConfig, [])
    expect(ops.map((op) => op.op)).toEqual(['image', 'clip', 'visualize'])
    expect(ops[0]).toMatchObject({ datasetId: 'USGS/SRTMGL1_003' })
    expect(ops[1]).toMatchObject({ clipMode: 'same' })
    expect(ops[2]).toMatchObject({
      layerName: '高程', bands: 'elevation', min: '0', max: '3000',
    })
    expect(buildGeePayload(ops, [])?.operators.map((op) => op.name)).toEqual([
      'clip', 'visualize',
    ])
  })

  it('没有数据源时无法生成发布载荷；source clip 同范围合法', () => {
    expect(buildGeePayload([makeOp('median', [])], [polyChoice])).toBeNull()
    const ops = [
      collection(),
      makeOp('median', []),
      makeOp('clip', [], { sourceOp: 'imageCollection' }),
    ]
    expect(validateChain(ops, [polyChoice]).valid).toBe(true)
    const payload = buildGeePayload(ops, [polyChoice])
    expect(payload?.operators[4]).toEqual({ name: 'clip', params: { mode: 'same' } })
  })
})