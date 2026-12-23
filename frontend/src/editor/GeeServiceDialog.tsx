/** GEE 只读影像服务发布弹窗：数据源算子 + 可排序算子链。
 *
 *  新建从空表单/检索结果开始；已发布服务从服务面板「更多」进入时按 gee 配置反解回
 *  同一套算子链（含冻结矢量范围），改个条件即可重新发布，不用重搭算子。
 *
 *  这里只做「前端即时类型推导 + 参数完整度检查」；后端会再做一遍同样的校验，
 *  并在发布时把出图层链的 mapid 全部解一遍（失败以 422 回来，不留下坏服务）。
 *
 *  规则与 minigis/gee/operators.py 对位：
 *  - 链首是数据源算子：影像集合（内置数据集 ID + 时间 / 空间 / 数量筛选，limit 默认 500）
 *    或单景影像（数据集 ID）；发布时前端把它们展开回后端的 filterDate / filterBounds / limit；
 *  - 出图层算子 visualize / autovisualize 是旁路：输入必须是 Image，不改变后续链的图像；
 *  - 没有出图层算子时，发布后点击服务查看最终对象的 getInfo() 结果树。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../contract/api'
import type {
  GeeDatasetType, GeeRunResultDto, GeeServiceConfigDto, GeeSessionDto, Layer, ServiceDto,
} from '../contract/types'
import { layerTitle } from '../domain/layers'
import {
  ArrowDownIcon, ArrowUpIcon, GlobeIcon, KeyIcon, PlusIcon, RefreshIcon, SearchIcon,
  TrashIcon,
} from '../view/icons'
import { GeeReprTree } from './GeeInfoDialog'
import { Modal } from './Modal'

type ChainType = 'ImageCollection' | 'Image'
type SourceOpName = 'imageCollection' | 'image'
type OpName =
  | SourceOpName
  | 'filterMetadata' | 'select'
  | 'median' | 'max' | 'min' | 'first' | 'mean' | 'mosaic'
  | 'clip' | 'visualize' | 'autovisualize'

interface OpMeta {
  label: string
  input: ChainType | ChainType[] | null
  output: ChainType | 'SAME'
  summary: string
  layer?: boolean
  source?: boolean
}

const OP_META: Record<OpName, OpMeta> = {
  imageCollection: {
    label: '影像集合', input: null, output: 'ImageCollection', source: true,
    summary: 'GEE 影像集数据源：数据集 ID + 时间 / 空间 / 数量筛选',
  },
  image: {
    label: '单景影像', input: null, output: 'Image', source: true,
    summary: 'GEE 单景影像数据源（数据集 ID）',
  },
  filterMetadata: {
    label: '属性筛选', input: 'ImageCollection', output: 'ImageCollection',
    summary: '按影像属性比较过滤',
  },
  select: {
    label: '波段选择', input: ['ImageCollection', 'Image'], output: 'SAME',
    summary: '选出指定波段，保持输入类型不变',
  },
  median: {
    label: '中值合成', input: 'ImageCollection', output: 'Image',
    summary: '逐像元中值 -> 单景 Image',
  },
  max: {
    label: '最大值合成', input: 'ImageCollection', output: 'Image',
    summary: '逐像元最大值 -> 单景 Image',
  },
  min: {
    label: '最小值合成', input: 'ImageCollection', output: 'Image',
    summary: '逐像元最小值 -> 单景 Image',
  },
  first: {
    label: '首景', input: 'ImageCollection', output: 'Image',
    summary: '取集合第一景 -> Image',
  },
  mean: {
    label: '均值合成', input: 'ImageCollection', output: 'Image',
    summary: '逐像元均值 -> 单景 Image',
  },
  mosaic: {
    label: '镶嵌', input: 'ImageCollection', output: 'Image',
    summary: '按场景顺序合成 -> 单景 Image',
  },
  clip: {
    label: '裁剪', input: 'Image', output: 'Image',
    summary: '裁剪到面状范围（默认同影像集合范围）',
  },
  visualize: {
    label: '可视化', input: 'Image', output: 'SAME', layer: true,
    summary: '旁路产出一个瓦片图层，不改变后续图像',
  },
  autovisualize: {
    label: '自动拉伸可视化', input: 'Image', output: 'SAME', layer: true,
    summary: '旁路产出一个瓦片图层：AOI 内采样直方图，按 2%–98% 自动拉伸',
  },
}

const OP_ORDER: OpName[] = [
  'imageCollection', 'image', 'filterMetadata', 'select',
  'median', 'max', 'min', 'first', 'mean', 'mosaic',
  'clip', 'visualize', 'autovisualize',
]

const isSourceOp = (name: OpName): name is SourceOpName => (
  name === 'imageCollection' || name === 'image'
)

const META_OPS: Array<{ value: string; label: string }> = [
  { value: 'equals', label: '等于 (==)' },
  { value: 'not_equals', label: '不等于 (!=)' },
  { value: 'less_than', label: '小于 (<)' },
  { value: 'greater_than', label: '大于 (>)' },
  { value: 'not_less_than', label: '大于等于 (>=)' },
  { value: 'not_greater_than', label: '小于等于 (<=)' },
]

interface VectorChoice {
  id: string
  name: string
  /** 中文几何类型：点 / 线 / 面 的组合 */
  kindLabel: string
  polygonOnly: boolean
  hasGeometry: boolean
  /** 已发布服务里冻结的矢量范围：地图上已没有对应矢量时也能回显并沿用 */
  frozen?: boolean
}

interface UIOp {
  uid: string
  op: OpName
  datasetId?: string
  start?: string
  end?: string
  vectorId?: string
  /** 已发布服务冻结的矢量快照；沿用原范围重新发布时原样带回，不依赖当前矢量文件 */
  vectorName?: string
  vectorGeometry?: unknown
  limit?: string
  prop?: string
  metaOp?: string
  metaValue?: string
  bands?: string
  clipMode?: 'same' | 'custom'
  clipVectorId?: string
  clipVectorName?: string
  clipGeometry?: unknown
  layerName?: string
  min?: string
  max?: string
  gamma?: string
  palette?: string
}

interface StepInfo {
  input: ChainType | null
  output: ChainType
  allowed: boolean
  error: string
  typeLabel: string
}

interface Validation {
  steps: StepInfo[]
  rowErrors: Record<string, string>
  layers: Array<{ name: string; kind: 'visualize' | 'autovisualize' }>
  finalType: ChainType | null
  hasSource: boolean
  valid: boolean
}

interface Props {
  initial?: {
    datasetId: string
    datasetType?: GeeDatasetType
    title?: string
    /** 有值 = 编辑已发布服务：用其数据源 + 算子链回填，提交走重新发布 */
    service?: ServiceDto
  } | null
  layers: Layer[]
  onClose: () => void
  onGoStart: () => void
  onPublished: (service: ServiceDto, mode: 'created' | 'updated') => void
  /** 编辑已发布服务时保留 getInfo 结果树入口 */
  onViewInfo?: (service: ServiceDto) => void
}

let uidSeq = 0
const nextUid = () => {
  uidSeq += 1
  return `op-${Date.now().toString(36)}-${uidSeq}`
}

const INPUTS_OF = (meta: OpMeta): ChainType[] => (
  meta.input === null ? [] : Array.isArray(meta.input) ? meta.input : [meta.input]
)

const opSignature = (meta: OpMeta): string => {
  const input = meta.input === null ? '数据源' : INPUTS_OF(meta).join('/')
  const output = meta.output === 'SAME' ? '原类型' : meta.output
  return `${input} → ${output}`
}

const splitTokens = (raw: string): string[] => raw
  .split(/[,，;；\s]+/).map((item) => item.trim()).filter(Boolean)

function geometryKindLabel(fc: unknown): { label: string; polygonOnly: boolean; hasGeometry: boolean } {
  const types = new Set<string>()
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      node.forEach(walk)
      return
    }
    if (!node || typeof node !== 'object') return
    const obj = node as Record<string, unknown>
    const kind = obj.type
    if (kind === 'FeatureCollection') {
      walk(obj.features)
    } else if (kind === 'Feature') {
      walk(obj.geometry)
    } else if (kind === 'GeometryCollection') {
      walk(obj.geometries)
    } else if (typeof kind === 'string') {
      types.add(kind)
    }
  }
  walk(fc)
  const parts: string[] = []
  if (types.has('Point') || types.has('MultiPoint')) parts.push('点')
  if (types.has('LineString') || types.has('MultiLineString')) parts.push('线')
  if (types.has('Polygon') || types.has('MultiPolygon')) parts.push('面')
  const label = parts.length > 0 ? parts.join('/') : '未知几何'
  const hasGeometry = types.size > 0
  const polygonOnly = hasGeometry && [...types].every(
    (kind) => kind === 'Polygon' || kind === 'MultiPolygon')
  return { label, polygonOnly, hasGeometry }
}

function parseNumbers(raw: string, label: string): { ok: true; values: number[] } | { ok: false; error: string } {
  const tokens = splitTokens(raw)
  if (tokens.length === 0) return { ok: true, values: [] }
  const values: number[] = []
  for (const token of tokens) {
    const value = Number(token)
    if (!Number.isFinite(value)) return { ok: false, error: `${label} 里有不是数字的值：${token}` }
    values.push(value)
  }
  return { ok: true, values }
}

function makeOp(
  op: OpName,
  vectors: VectorChoice[],
  options: { datasetId?: string; sourceOp?: OpName | null } = {},
): UIOp {
  const { datasetId = '', sourceOp = null } = options
  const firstVector = vectors[0]?.id ?? ''
  const firstPolygon = vectors.find((item) => item.polygonOnly)?.id ?? ''
  const base: UIOp = { uid: nextUid(), op }
  switch (op) {
    // 影像集合把数据集 ID 与时间 / 空间 / 数量三个必填筛选合成一个数据源算子（limit 默认 500）
    case 'imageCollection': return {
      ...base, datasetId, start: '', end: '', vectorId: firstVector, limit: '500',
    }
    case 'image': return { ...base, datasetId }
    case 'filterMetadata': return { ...base, prop: '', metaOp: 'equals', metaValue: '' }
    case 'select': return { ...base, bands: '' }
    // 单景影像没有空间筛选可沿用，clip 默认改走另选面图层，避免一加就报红
    case 'clip': return {
      ...base,
      clipMode: sourceOp === 'imageCollection' ? 'same' : 'custom',
      clipVectorId: firstPolygon,
    }
    case 'visualize': return {
      ...base, layerName: '', bands: '', min: '', max: '', gamma: '', palette: '',
    }
    case 'autovisualize': return { ...base, layerName: '', bands: '', palette: '' }
    default: return base
  }
}

/** 数组/单值 → 输入框里的逗号分隔文本（已发布配置里 bands/palette 是归一化列表） */
const textList = (raw: unknown): string => {
  if (Array.isArray(raw)) return raw.map((item) => String(item)).join(', ')
  if (raw === null || raw === undefined) return ''
  return String(raw)
}

const scalarText = (raw: unknown): string => (
  raw === null || raw === undefined ? '' : String(raw)
)

interface FrozenVector {
  id: string
  name: string
  geometry: unknown
}

const frozenVectorId = (params: Record<string, unknown>, fallback: string): string => {
  const raw = params.vector_service_id
  return typeof raw === 'string' && raw.trim() ? raw.trim() : `frozen:${fallback}`
}

/** 已发布 GEE 服务里冻结的矢量范围（filterBounds 和自定义 clip 都算） */
function frozenVectorsFromConfig(gee?: GeeServiceConfigDto | null): FrozenVector[] {
  if (!gee) return []
  const out: FrozenVector[] = []
  const seen = new Set<string>()
  const add = (params: Record<string, unknown>, fallback: string) => {
    const geometry = params.geometry
    if (!geometry || typeof geometry !== 'object') return
    const id = frozenVectorId(params, fallback)
    if (seen.has(id)) return
    seen.add(id)
    const rawName = params.vector_name
    const name = typeof rawName === 'string' && rawName.trim()
      ? rawName.trim()
      : '已冻结的矢量范围'
    out.push({ id, name, geometry })
  }
  for (const op of gee.operators) {
    if (op.name === 'filterBounds') add(op.params, 'bounds')
    else if (op.name === 'clip' && (op.params.mode ?? 'same') !== 'same') add(op.params, 'clip')
  }
  return out
}

/** 已发布 GEE 配置 → 发布弹窗的 UIOp 链：数据源算子吃回 filterDate/filterBounds/limit */
function opsFromGeeConfig(
  gee: GeeServiceConfigDto, frozenVectors: FrozenVector[],
): UIOp[] {
  const frozenById = new Map(frozenVectors.map((item) => [item.id, item]))
  const resolveFrozen = (params: Record<string, unknown>, fallback: string) => {
    const id = frozenVectorId(params, fallback)
    const frozen = frozenById.get(id)
    const geometry = params.geometry && typeof params.geometry === 'object'
      ? params.geometry
      : frozen?.geometry
    const rawName = params.vector_name
    const name = typeof rawName === 'string' && rawName.trim()
      ? rawName.trim()
      : frozen?.name
    return { id, name, geometry }
  }

  let source: UIOp
  if (gee.dataset_type === 'image_collection') {
    let start = ''
    let end = ''
    let limit = '500'
    let vector: { id: string; name?: string; geometry: unknown } = {
      id: '', name: undefined, geometry: undefined,
    }
    for (const op of gee.operators) {
      if (op.name === 'filterDate') {
        start = scalarText(op.params.start)
        end = scalarText(op.params.end)
      } else if (op.name === 'filterBounds') {
        vector = resolveFrozen(op.params, 'bounds')
      } else if (op.name === 'limit') {
        limit = scalarText(op.params.limit ?? 500)
      }
    }
    source = {
      uid: nextUid(), op: 'imageCollection', datasetId: gee.dataset_id,
      start, end, vectorId: vector.id, vectorName: vector.name,
      vectorGeometry: vector.geometry, limit,
    }
  } else {
    source = { uid: nextUid(), op: 'image', datasetId: gee.dataset_id }
  }

  const rest: UIOp[] = []
  for (const raw of gee.operators) {
    const rawName = raw.name
    if (rawName === 'filterDate' || rawName === 'filterBounds' || rawName === 'limit') continue
    const name = rawName as OpName
    if (isSourceOp(name) || !Object.prototype.hasOwnProperty.call(OP_META, name)) continue
    const params = raw.params ?? {}
    const uid = nextUid()
    switch (name) {
      case 'filterMetadata':
        rest.push({
          uid, op: name,
          prop: scalarText(params.name ?? params.property),
          metaOp: scalarText(params.op || 'equals'),
          metaValue: scalarText(params.value),
        })
        break
      case 'select':
        rest.push({ uid, op: name, bands: textList(params.bands) })
        break
      case 'clip':
        if ((params.mode ?? 'same') === 'same') {
          rest.push({ uid, op: name, clipMode: 'same' })
        } else {
          const vector = resolveFrozen(params, 'clip')
          rest.push({
            uid, op: name, clipMode: 'custom',
            clipVectorId: vector.id, clipVectorName: vector.name,
            clipGeometry: vector.geometry,
          })
        }
        break
      case 'visualize': {
        const vis = params.vis_params && typeof params.vis_params === 'object'
          ? params.vis_params as Record<string, unknown>
          : {}
        rest.push({
          uid, op: name,
          layerName: scalarText(params.name),
          bands: textList(params.bands ?? vis.bands),
          min: textList(vis.min ?? params.min),
          max: textList(vis.max ?? params.max),
          gamma: textList(vis.gamma ?? params.gamma),
          palette: textList(params.palette ?? vis.palette),
        })
        break
      }
      case 'autovisualize':
        rest.push({
          uid, op: name,
          layerName: scalarText(params.name),
          bands: textList(params.bands),
          palette: textList(params.palette),
        })
        break
      default:
        rest.push({ uid, op: name })
        break
    }
  }
  return [source, ...rest]
}

function paramErrorOf(inst: UIOp, vectors: VectorChoice[],
                      icOp: UIOp | undefined, byId: Map<string, VectorChoice>): string {
  switch (inst.op) {
    case 'imageCollection': {
      if (!(inst.datasetId ?? '').trim()) {
        return '填 GEE 数据集 ID，如 COPERNICUS/S2_SR_HARMONIZED'
      }
      const start = (inst.start ?? '').trim()
      const end = (inst.end ?? '').trim()
      if (!start || !end) return '填开始日期和结束日期（结束日期不含）'
      if (start >= end) return '开始日期要早于结束日期（结束日期不含）'
      if (vectors.length === 0) return '当前地图上没有矢量图层，先把点/线/面数据加入地图'
      const vector = inst.vectorId ? byId.get(inst.vectorId) : undefined
      if (!vector) return '选一个地图上的矢量图层作为空间范围'
      if (!vector.hasGeometry) return '所选矢量图层没有几何坐标'
      const raw = (inst.limit ?? '').trim()
      if (!/^[0-9]+$/.test(raw)) return 'limit 要是大于 0 的整数'
      const value = Number(raw)
      if (value <= 0) return 'limit 必须大于 0'
      if (value > 1_000_000) return 'limit 太大（最多 1000000）'
      return ''
    }
    case 'image': {
      if (!(inst.datasetId ?? '').trim()) {
        return '填 GEE 数据集 ID，如 COPERNICUS/S2_SR_HARMONIZED'
      }
      return ''
    }
    case 'filterMetadata': {
      if (!(inst.prop ?? '').trim()) return '填影像属性名，如 CLOUDY_PIXEL_PERCENTAGE'
      if (!META_OPS.some((item) => item.value === inst.metaOp)) return '选比较方式'
      return ''
    }
    case 'select': {
      if (splitTokens(inst.bands ?? '').length === 0) return '填至少一个波段名（逗号分隔）'
      return ''
    }
    case 'clip': {
      if ((inst.clipMode ?? 'same') === 'same') {
        if (!icOp) return '选了同影像集合范围，但链里没有影像集合算子'
        const vector = icOp.vectorId ? byId.get(icOp.vectorId) : undefined
        if (!vector) return '先为影像集合选一个空间范围，clip 才能沿用'
        if (!vector.polygonOnly) {
          return `clip 需要面/多面几何；当前影像集合范围是${vector.kindLabel}，请改为另选面图层`
        }
        return ''
      }
      const vector = inst.clipVectorId ? byId.get(inst.clipVectorId) : undefined
      if (!vector) {
        return vectors.some((item) => item.polygonOnly)
          ? '选一个面图层作为 clip 范围'
          : '地图上没有面状矢量图层可作为 clip 范围'
      }
      if (!vector.polygonOnly) return `clip 需要面/多面几何，当前选的是${vector.kindLabel}`
      return ''
    }
    case 'visualize': {
      const bands = splitTokens(inst.bands ?? '')
      if (bands.length > 3) return 'bands 最多 3 个波段'
      const minRaw = (inst.min ?? '').trim()
      const maxRaw = (inst.max ?? '').trim()
      if (!!minRaw !== !!maxRaw) return 'min 和 max 要同时填写，或同时留空'
      const mins = parseNumbers(minRaw, 'min')
      if (!mins.ok) return mins.error
      const maxs = parseNumbers(maxRaw, 'max')
      if (!maxs.ok) return maxs.error
      const gamma = parseNumbers((inst.gamma ?? '').trim(), 'gamma')
      if (!gamma.ok) return gamma.error
      if (gamma.values.some((value) => value <= 0)) return 'gamma 必须大于 0'
      const count = bands.length || 0
      for (const [name, values] of [
        ['min', mins.values], ['max', maxs.values], ['gamma', gamma.values],
      ] as const) {
        if (values.length > 1 && count > 0 && values.length !== 1 && values.length !== count) {
          return `${name} 有 ${values.length} 个数，与 bands（${count} 个）对不上`
        }
      }
      const palette = splitTokens(inst.palette ?? '')
      if (palette.length === 1) return 'palette 至少需要 2 个颜色'
      if (palette.length > 1 && count > 1) return 'palette 只用于单波段：bands 请只填 1 个'
      return ''
    }
    case 'autovisualize': {
      const bands = splitTokens(inst.bands ?? '')
      if (bands.length > 3) return 'bands 最多 3 个波段'
      const palette = splitTokens(inst.palette ?? '')
      if (palette.length === 1) return 'palette 至少需要 2 个颜色'
      if (palette.length > 1 && bands.length > 1) return 'palette 只用于单波段：bands 请只填 1 个'
      return ''
    }
    default:
      return ''
  }
}

function validateChain(ops: UIOp[], vectors: VectorChoice[]): Validation {
  const byId = new Map(vectors.map((item) => [item.id, item]))
  const icOp = ops.find((item) => item.op === 'imageCollection')

  let current: ChainType | null = null
  let sourceCount = 0
  const steps: StepInfo[] = []
  const rowErrors: Record<string, string> = {}
  const layers: Validation['layers'] = []

  ops.forEach((inst, index) => {
    const meta = OP_META[inst.op]
    let allowed = true
    let typeError = ''
    let output: ChainType
    const inputBefore = current
    if (meta.source) {
      sourceCount += 1
      const sourceOutput = meta.output as ChainType
      if (index !== 0) {
        allowed = false
        typeError = '数据源算子只能放在算子链第一位'
        output = current ?? sourceOutput
      } else if (sourceCount > 1) {
        allowed = false
        typeError = '只能保留一个数据源算子'
        output = sourceOutput
      } else {
        output = sourceOutput
      }
    } else {
      const inputs = INPUTS_OF(meta)
      if (!current) {
        allowed = false
        typeError = '前面还没有数据源算子，先添加影像集合或单景影像'
        output = meta.output === 'SAME' ? 'Image' : meta.output
      } else if (!inputs.includes(current)) {
        allowed = false
        typeError = `需要 ${inputs.join(' / ')} 输入，当前是 ${current}`
        output = meta.output === 'SAME' ? current : meta.output
      } else {
        output = meta.output === 'SAME' ? current : meta.output
      }
    }
    const paramError = paramErrorOf(inst, vectors, icOp, byId)
    const error = typeError || paramError
    rowErrors[inst.uid] = error
    const typeLabel = meta.source
      ? `数据源 → ${output}`
      : inputBefore
        ? `${inputBefore} → ${output}`
        : `缺数据源 → ${output}`
    steps.push({
      input: meta.source ? null : inputBefore,
      output,
      allowed,
      error,
      typeLabel,
    })
    if (allowed) current = output
    if (allowed && meta.layer) {
      layers.push({
        kind: inst.op as 'visualize' | 'autovisualize',
        name: (inst.layerName ?? '').trim()
          || `${inst.op === 'visualize' ? '可视化' : '自动拉伸'} ${layers.length + 1}`,
      })
    }
  })

  const valid = ops.length > 0 && sourceCount === 1
    && Object.values(rowErrors).every((message) => !message)
  return {
    steps,
    rowErrors,
    layers,
    finalType: current,
    hasSource: sourceCount === 1,
    valid,
  }
}

interface GeePayload {
  dataset_id: string
  dataset_type: 'image_collection' | 'image'
  operators: Array<{ name: string; params: Record<string, unknown> }>
}

/** 前端链 → 后端契约：影像集合数据源展开成 filterDate / filterBounds / limit 三个算子 */
function buildGeePayload(ops: UIOp[], vectors: VectorChoice[]): GeePayload | null {
  const source = ops.find((item) => isSourceOp(item.op))
  if (!source) return null
  const byId = new Map(vectors.map((item) => [item.id, item]))
  const operators: GeePayload['operators'] = []
  if (source.op === 'imageCollection') {
    const vector = source.vectorId ? byId.get(source.vectorId) : undefined
    const boundsParams: Record<string, unknown> = {
      vector_service_id: source.vectorId ?? '',
      vector_name: source.vectorName ?? vector?.name ?? '',
    }
    if (source.vectorGeometry) boundsParams.geometry = source.vectorGeometry
    operators.push(
      { name: 'filterDate', params: { start: source.start ?? '', end: source.end ?? '' } },
      { name: 'filterBounds', params: boundsParams },
      { name: 'limit', params: { limit: Number(source.limit) } },
    )
  }
  for (const inst of ops) {
    if (isSourceOp(inst.op)) continue
    switch (inst.op) {
      case 'filterMetadata':
        operators.push({
          name: inst.op,
          params: { name: inst.prop ?? '', op: inst.metaOp ?? 'equals', value: inst.metaValue ?? '' },
        })
        break
      case 'select':
        operators.push({ name: inst.op, params: { bands: inst.bands ?? '' } })
        break
      case 'clip': {
        if ((inst.clipMode ?? 'same') === 'same') {
          operators.push({ name: inst.op, params: { mode: 'same' } })
        } else {
          const vector = inst.clipVectorId ? byId.get(inst.clipVectorId) : undefined
          const clipParams: Record<string, unknown> = {
            mode: 'custom', vector_service_id: inst.clipVectorId ?? '',
            vector_name: inst.clipVectorName ?? vector?.name ?? '',
          }
          if (inst.clipGeometry) clipParams.geometry = inst.clipGeometry
          operators.push({ name: inst.op, params: clipParams })
        }
        break
      }
      case 'visualize':
        operators.push({
          name: inst.op,
          params: {
            name: inst.layerName ?? '', bands: inst.bands ?? '', min: inst.min ?? '',
            max: inst.max ?? '', gamma: inst.gamma ?? '', palette: inst.palette ?? '',
          },
        })
        break
      case 'autovisualize':
        operators.push({
          name: inst.op,
          params: { name: inst.layerName ?? '', bands: inst.bands ?? '', palette: inst.palette ?? '' },
        })
        break
      default:
        operators.push({ name: inst.op, params: {} })
        break
    }
  }
  return {
    dataset_id: (source.datasetId ?? '').trim(),
    dataset_type: source.op === 'imageCollection' ? 'image_collection' : 'image',
    operators,
  }
}

function VectorSelect(props: {
  value: string
  choices: VectorChoice[]
  disabled?: boolean
  onChange: (value: string) => void
  placeholder?: string
}) {
  return (
    <select className="mgis-input" value={props.value} disabled={props.disabled}
            onChange={(event) => props.onChange(event.target.value)}>
      <option value="">{props.placeholder ?? '选择地图上的矢量图层…'}</option>
      {props.choices.map((choice) => (
        <option key={choice.id} value={choice.id}>
          {choice.name}（{choice.kindLabel}{choice.frozen ? ' · 已冻结' : ''}）
        </option>
      ))}
    </select>
  )
}

export function GeeServiceDialog({
  initial, layers, onClose, onGoStart, onPublished, onViewInfo,
}: Props) {
  const editingService = initial?.service ?? null
  const editingGee = editingService?.gee ?? null
  const frozenVectors = useMemo(() => frozenVectorsFromConfig(editingGee), [editingGee])
  const vectors = useMemo<VectorChoice[]>(() => {
    const fromMap: VectorChoice[] = layers
      .filter((layer) => layer.kind === 'vector' && layer.feature)
      .map((layer) => {
        const info = geometryKindLabel(layer.feature)
        return {
          id: layer.service.id,
          name: layerTitle(layer),
          kindLabel: info.label,
          polygonOnly: info.polygonOnly,
          hasGeometry: info.hasGeometry,
        }
      })
    const seen = new Set(fromMap.map((item) => item.id))
    for (const frozen of frozenVectors) {
      if (seen.has(frozen.id)) continue
      seen.add(frozen.id)
      const info = geometryKindLabel(frozen.geometry)
      fromMap.push({
        id: frozen.id,
        name: frozen.name,
        kindLabel: info.label,
        polygonOnly: info.polygonOnly,
        hasGeometry: info.hasGeometry,
        frozen: true,
      })
    }
    return fromMap
  }, [layers, frozenVectors])
  const frozenById = useMemo(
    () => new Map(frozenVectors.map((item) => [item.id, item])),
    [frozenVectors])
  const loadedOps = useMemo<UIOp[] | null>(() => (
    editingGee ? opsFromGeeConfig(editingGee, frozenVectors) : null
  ), [editingGee, frozenVectors])
  const loadedSource = loadedOps?.find((item) => isSourceOp(item.op))

  const initialSourceOp: OpName = editingGee
    ? (editingGee.dataset_type === 'image' ? 'image' : 'imageCollection')
    : (initial?.datasetType === 'image' ? 'image' : 'imageCollection')
  const [serviceName, setServiceName] = useState(editingService?.name ?? '')
  const [ops, setOps] = useState<UIOp[]>(() => (
    loadedOps ?? [makeOp(initialSourceOp, vectors, { datasetId: initial?.datasetId ?? '' })]
  ))
  const [selectedUid, setSelectedUid] = useState<string | null>(null)
  const [addOp, setAddOp] = useState<OpName | ''>('')
  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [running, setRunning] = useState(false)
  const [runError, setRunError] = useState<string | null>(null)
  const [runResult, setRunResult] = useState<GeeRunResultDto | null>(null)
  const [runSignature, setRunSignature] = useState<string | null>(null)
  const [runDurationMs, setRunDurationMs] = useState<number | null>(null)
  const runResultRef = useRef<HTMLDivElement>(null)

  const [session, setSession] = useState<GeeSessionDto | null>(null)
  const [sessionBusy, setSessionBusy] = useState(true)
  const [sessionError, setSessionError] = useState<string | null>(null)
  const [sessionTick, setSessionTick] = useState(0)
  const datasetRef = useRef<HTMLInputElement>(null)
  const lastSourceId = useRef(loadedSource?.datasetId ?? initial?.datasetId ?? '')
  const lastIcFilters = useRef<{
    start: string; end: string; vectorId: string; limit: string
    vectorGeometry?: unknown; vectorName?: string
  }>({
    start: loadedSource?.start ?? '',
    end: loadedSource?.end ?? '',
    vectorId: loadedSource?.vectorId ?? vectors[0]?.id ?? '',
    limit: loadedSource?.limit ?? '500',
    vectorGeometry: loadedSource?.vectorGeometry,
    vectorName: loadedSource?.vectorName,
  })

  /* 打开弹窗先看 GEE 会话：未初始化就提示去开始页；正在初始化则 1s 轮询等它好 */
  useEffect(() => {
    let stopped = false
    let timer = 0
    const tick = () => {
      api.geeSessionStatus()
        .then((next) => {
          if (stopped) return
          setSession(next)
          setSessionBusy(false)
          setSessionError(null)
          if (next.state === 'initializing') timer = window.setTimeout(tick, 1000)
        })
        .catch((error) => {
          if (stopped) return
          setSessionBusy(false)
          setSessionError((error as Error).message || '读取 GEE 会话状态失败')
        })
    }
    setSessionBusy(true)
    tick()
    return () => {
      stopped = true
      window.clearTimeout(timer)
    }
  }, [sessionTick])

  useEffect(() => {
    if (session?.state === 'ready') datasetRef.current?.focus()
  }, [session?.state])

  const validation = useMemo(
    () => validateChain(ops, vectors),
    [ops, vectors])

  /** 当前前端链序列化后的指纹：运行结果回来时记下它，用来提示「配置已变更」 */
  const currentSignature = useMemo(() => {
    const payload = buildGeePayload(ops, vectors)
    return payload ? JSON.stringify(payload) : ''
  }, [ops, vectors])
  const runStale = !!runResult && runSignature !== currentSignature

  useEffect(() => {
    setRunError(null)
  }, [currentSignature])

  useEffect(() => {
    if (!runResult && !runError) return
    const frame = window.requestAnimationFrame(() => {
      runResultRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    })
    return () => window.cancelAnimationFrame(frame)
  }, [runResult, runError])

  const activeUid = selectedUid && ops.some((item) => item.uid === selectedUid)
    ? selectedUid
    : (ops[0]?.uid ?? null)
  const activeSource = ops.find((item) => isSourceOp(item.op)) ?? null
  const sourceCount = ops.filter((item) => isSourceOp(item.op)).length

  /** 下拉级联：没有数据源时只列两个数据源算子；否则只列入参类型匹配当前输出的算子 */
  const eligibleAddOps = useMemo(() => {
    if (sourceCount === 0 || !validation.finalType) {
      return OP_ORDER.filter((name) => isSourceOp(name))
    }
    const finalType = validation.finalType
    return OP_ORDER.filter((name) => (
      !isSourceOp(name) && INPUTS_OF(OP_META[name]).includes(finalType)
    ))
  }, [sourceCount, validation.finalType])

  useEffect(() => {
    if (addOp && !eligibleAddOps.includes(addOp)) setAddOp('')
  }, [addOp, eligibleAddOps])

  const addOperator = () => {
    if (!addOp) return
    if (!eligibleAddOps.includes(addOp)) return
    if (isSourceOp(addOp)) {
      const inst = makeOp(addOp, vectors, {
        datasetId: activeSource?.datasetId ?? lastSourceId.current,
      })
      if (addOp === 'imageCollection') {
        const saved = lastIcFilters.current
        const vectorId = vectors.some((item) => item.id === saved.vectorId)
          ? saved.vectorId
          : (vectors[0]?.id ?? '')
        inst.start = saved.start
        inst.end = saved.end
        inst.vectorId = vectorId
        inst.limit = saved.limit || '500'
        if (vectorId === saved.vectorId && saved.vectorGeometry) {
          inst.vectorGeometry = saved.vectorGeometry
          inst.vectorName = saved.vectorName
        } else {
          const frozen = frozenById.get(vectorId)
          inst.vectorGeometry = frozen?.geometry
          inst.vectorName = frozen?.name
        }
      }
      setOps((current) => [inst, ...current.filter((item) => !isSourceOp(item.op))])
      setSelectedUid(inst.uid)
    } else {
      const inst = makeOp(addOp, vectors, { sourceOp: activeSource?.op ?? null })
      setOps((current) => [...current, inst])
      setSelectedUid(inst.uid)
    }
    setAddOp('')
    setSubmitError(null)
  }

  const updateOp = (uid: string, patch: Partial<UIOp>) => {
    if (patch.datasetId !== undefined) lastSourceId.current = patch.datasetId
    let nextPatch = patch
    // 选到已发布时冻结的矢量范围：沿用原几何快照；换别的矢量则清空，重新从矢量服务取
    if (patch.vectorId !== undefined && !('vectorGeometry' in patch)) {
      const frozen = frozenById.get(patch.vectorId)
      nextPatch = {
        ...nextPatch,
        vectorGeometry: frozen?.geometry,
        vectorName: frozen?.name,
      }
    }
    if (patch.clipVectorId !== undefined && !('clipGeometry' in patch)) {
      const frozen = frozenById.get(patch.clipVectorId)
      nextPatch = {
        ...nextPatch,
        clipGeometry: frozen?.geometry,
        clipVectorName: frozen?.name,
      }
    }
    const target = ops.find((item) => item.uid === uid)
    if (target?.op === 'imageCollection') {
      const next = { ...target, ...nextPatch }
      lastIcFilters.current = {
        start: next.start ?? '',
        end: next.end ?? '',
        vectorId: next.vectorId ?? '',
        limit: next.limit ?? '500',
        vectorGeometry: next.vectorGeometry,
        vectorName: next.vectorName,
      }
    }
    setOps((current) => current.map((item) => (item.uid === uid ? { ...item, ...nextPatch } : item)))
    setSubmitError(null)
  }

  const moveOp = (index: number, delta: number) => {
    const target = index + delta
    if (target < 0 || target >= ops.length) return
    const moving = ops[index]
    const sourceIndex = ops.findIndex((item) => isSourceOp(item.op))
    if (moving && isSourceOp(moving.op) && target !== 0) {
      setSubmitError(null)
      return
    }
    if (!moving || sourceIndex >= 0 && target <= sourceIndex && !isSourceOp(moving.op)) {
      return
    }
    setOps((current) => {
      const next = current.slice()
      const [item] = next.splice(index, 1)
      next.splice(target, 0, item)
      return next
    })
    setSubmitError(null)
  }

  const removeOp = (uid: string) => {
    const index = ops.findIndex((item) => item.uid === uid)
    const removed = index >= 0 ? ops[index] : null
    if (removed && isSourceOp(removed.op)) lastSourceId.current = removed.datasetId ?? ''
    const next = ops.filter((item) => item.uid !== uid)
    setOps(next)
    if (activeUid === uid) {
      const neighbor = next.length > 0 ? next[Math.min(Math.max(index, 0), next.length - 1)] : null
      setSelectedUid(neighbor?.uid ?? null)
    }
    setSubmitError(null)
  }

  const duplicateNames = [...new Set(validation.layers.map((item) => item.name))]
    .filter((name) => validation.layers.filter((item) => item.name === name).length > 1)

  const sessionReady = session?.state === 'ready'
  const busy = submitting || running
  const canRun = sessionReady && !busy && validation.valid
  const canPublish = sessionReady && !busy && validation.valid

  const runPreview = useCallback(async () => {
    if (!canRun) return
    setRunning(true)
    setRunError(null)
    const startedAt = Date.now()
    const signature = currentSignature
    try {
      const payload = buildGeePayload(ops, vectors)
      if (!payload) {
        setRunError('先添加数据源算子')
        return
      }
      const result = await api.geeRun(payload)
      setRunResult(result)
      setRunSignature(signature)
      setRunDurationMs(Math.max(0, Date.now() - startedAt))
    } catch (error) {
      setRunResult(null)
      setRunSignature(null)
      setRunDurationMs(null)
      setRunError((error as Error).message || '运行失败')
    } finally {
      setRunning(false)
    }
  }, [canRun, currentSignature, ops, vectors])

  const submit = useCallback(async () => {
    if (!canPublish) return
    setSubmitting(true)
    setSubmitError(null)
    try {
      const payload = buildGeePayload(ops, vectors)
      if (!payload) {
        setSubmitError('先添加数据源算子')
        return
      }
      const body = {
        dataset_id: payload.dataset_id,
        dataset_type: payload.dataset_type,
        name: serviceName.trim() || undefined,
        operators: payload.operators,
      }
      const service = editingService
        ? await api.geeServiceUpdate(editingService.id, body)
        : await api.geeServiceCreate(body)
      onPublished(service, editingService ? 'updated' : 'created')
    } catch (error) {
      setSubmitError((error as Error).message || (editingService ? '重新发布失败' : '发布失败'))
    } finally {
      setSubmitting(false)
    }
  }, [canPublish, editingService, ops, onPublished, serviceName, vectors])

  const fieldProps = (inst: UIOp) => {
    const disabled = busy
    switch (inst.op) {
      case 'imageCollection':
        return (
          <>
            <label className="mgis-gee-field is-wide">
              <span>数据集 ID</span>
              <div className="mgis-gee-svc-datasetline">
                <div className="mgis-gee-searchbox">
                  <SearchIcon size={14} />
                  <input ref={datasetRef} className="mgis-gee-input"
                         value={inst.datasetId ?? ''} disabled={disabled}
                         placeholder="如 COPERNICUS/S2_SR_HARMONIZED"
                         aria-label="GEE 数据集 ID"
                         onChange={(event) => updateOp(inst.uid, { datasetId: event.target.value })} />
                </div>
              </div>
              {initial?.title && initial.datasetId === (inst.datasetId ?? '').trim() && (
                <em>{initial.title}</em>
              )}
            </label>
            <label className="mgis-gee-field">
              <span>开始日期</span>
              <input className="mgis-input" type="date" value={inst.start ?? ''} disabled={disabled}
                     onChange={(event) => updateOp(inst.uid, { start: event.target.value })} />
            </label>
            <label className="mgis-gee-field">
              <span>结束日期（不含）</span>
              <input className="mgis-input" type="date" value={inst.end ?? ''} disabled={disabled}
                     onChange={(event) => updateOp(inst.uid, { end: event.target.value })} />
            </label>
            <div className="mgis-gee-fieldrow">
              <label className="mgis-gee-field">
                <span>空间范围（矢量图层）</span>
                <VectorSelect value={inst.vectorId ?? ''} choices={vectors} disabled={disabled}
                              placeholder={vectors.length > 0 ? '选择矢量图层…' : '地图上还没有矢量图层'}
                              onChange={(value) => updateOp(inst.uid, { vectorId: value })} />
                <em>点 / 线 / 面都可以；选中时的几何会冻结进服务，之后改矢量文件不影响。</em>
              </label>
              <label className="mgis-gee-field">
                <span>场景数量上限</span>
                <input className="mgis-input" type="number" min={1} max={1000000} value={inst.limit ?? ''}
                       disabled={disabled}
                       onChange={(event) => updateOp(inst.uid, { limit: event.target.value })} />
                <em>默认 500，不排序</em>
              </label>
            </div>
          </>
        )
      case 'image':
        return (
          <label className="mgis-gee-field is-wide">
            <span>数据集 ID</span>
            <div className="mgis-gee-svc-datasetline">
              <div className="mgis-gee-searchbox">
                <SearchIcon size={14} />
                <input ref={datasetRef} className="mgis-gee-input"
                       value={inst.datasetId ?? ''} disabled={disabled}
                       placeholder="如 COPERNICUS/S2_SR_HARMONIZED"
                       aria-label="GEE 数据集 ID"
                       onChange={(event) => updateOp(inst.uid, { datasetId: event.target.value })} />
              </div>
            </div>
            {initial?.title && initial.datasetId === (inst.datasetId ?? '').trim() && (
              <em>{initial.title}</em>
            )}
            <em>单景 Image 数据源；后面可接波段选择、裁剪、可视化等算子。</em>
          </label>
        )
      case 'filterMetadata':
        return (
          <>
            <label className="mgis-gee-field">
              <span>属性名</span>
              <input className="mgis-input" value={inst.prop ?? ''} disabled={disabled}
                     placeholder="如 CLOUDY_PIXEL_PERCENTAGE"
                     onChange={(event) => updateOp(inst.uid, { prop: event.target.value })} />
            </label>
            <label className="mgis-gee-field">
              <span>比较方式</span>
              <select className="mgis-input" value={inst.metaOp ?? 'equals'} disabled={disabled}
                      onChange={(event) => updateOp(inst.uid, { metaOp: event.target.value })}>
                {META_OPS.map((item) => (
                  <option key={item.value} value={item.value}>{item.label}</option>
                ))}
              </select>
            </label>
            <label className="mgis-gee-field is-wide">
              <span>比较值</span>
              <input className="mgis-input" value={inst.metaValue ?? ''} disabled={disabled}
                     placeholder="如 20 / true / COLLECTING"
                     onChange={(event) => updateOp(inst.uid, { metaValue: event.target.value })} />
              <em>数字、true/false、字符串自动识别。</em>
            </label>
          </>
        )
      case 'select':
        return (
          <label className="mgis-gee-field is-wide">
            <span>波段名（逗号分隔）</span>
            <input className="mgis-input" value={inst.bands ?? ''} disabled={disabled}
                   placeholder="如 B4, B3, B2"
                   onChange={(event) => updateOp(inst.uid, { bands: event.target.value })} />
          </label>
        )
      case 'clip': {
        const mode = inst.clipMode ?? 'same'
        const polygonChoices = vectors.filter((item) => item.polygonOnly)
        return (
          <>
            <label className="mgis-gee-field">
              <span>裁剪范围</span>
              <select className="mgis-input" value={mode} disabled={disabled}
                      onChange={(event) => updateOp(inst.uid, {
                        clipMode: event.target.value as 'same' | 'custom',
                      })}>
                <option value="same">同影像集合范围</option>
                <option value="custom">另选面图层…</option>
              </select>
            </label>
            {mode === 'custom' && (
              <label className="mgis-gee-field">
                <span>面图层</span>
                <VectorSelect value={inst.clipVectorId ?? ''} choices={polygonChoices}
                              disabled={disabled}
                              placeholder={polygonChoices.length > 0
                                ? '选择面图层…' : '地图上还没有面状矢量图层'}
                              onChange={(value) => updateOp(inst.uid, { clipVectorId: value })} />
              </label>
            )}
          </>
        )
      }
      case 'visualize':
        return (
          <>
            <label className="mgis-gee-field">
              <span>图层名（可选）</span>
              <input className="mgis-input" value={inst.layerName ?? ''} disabled={disabled}
                     placeholder="默认如 可视化 1"
                     onChange={(event) => updateOp(inst.uid, { layerName: event.target.value })} />
            </label>
            <label className="mgis-gee-field">
              <span>波段 bands（可选）</span>
              <input className="mgis-input" value={inst.bands ?? ''} disabled={disabled}
                     placeholder="如 B4, B3, B2"
                     onChange={(event) => updateOp(inst.uid, { bands: event.target.value })} />
            </label>
            <label className="mgis-gee-field">
              <span>最小值 min（可选）</span>
              <input className="mgis-input" value={inst.min ?? ''} disabled={disabled}
                     placeholder="单个值或逗号分隔"
                     onChange={(event) => updateOp(inst.uid, { min: event.target.value })} />
            </label>
            <label className="mgis-gee-field">
              <span>最大值 max（可选）</span>
              <input className="mgis-input" value={inst.max ?? ''} disabled={disabled}
                     placeholder="单个值或逗号分隔"
                     onChange={(event) => updateOp(inst.uid, { max: event.target.value })} />
            </label>
            <label className="mgis-gee-field">
              <span>gamma（可选）</span>
              <input className="mgis-input" value={inst.gamma ?? ''} disabled={disabled}
                     placeholder="如 1.2"
                     onChange={(event) => updateOp(inst.uid, { gamma: event.target.value })} />
            </label>
            <label className="mgis-gee-field">
              <span>调色板 palette（可选）</span>
              <input className="mgis-input" value={inst.palette ?? ''} disabled={disabled}
                     placeholder="black, red, yellow, white"
                     onChange={(event) => updateOp(inst.uid, { palette: event.target.value })} />
              <em>palette 只用于单波段：bands 里只能选 1 个（或留空让 GEE 取首波段）。</em>
            </label>
          </>
        )
      case 'autovisualize':
        return (
          <>
            <label className="mgis-gee-field">
              <span>图层名（可选）</span>
              <input className="mgis-input" value={inst.layerName ?? ''} disabled={disabled}
                     placeholder="默认如 自动拉伸 1"
                     onChange={(event) => updateOp(inst.uid, { layerName: event.target.value })} />
            </label>
            <label className="mgis-gee-field">
              <span>波段 bands（可选）</span>
              <input className="mgis-input" value={inst.bands ?? ''} disabled={disabled}
                     placeholder="留空默认最多前 3 个波段"
                     onChange={(event) => updateOp(inst.uid, { bands: event.target.value })} />
            </label>
            <label className="mgis-gee-field is-wide">
              <span>调色板 palette（可选）</span>
              <input className="mgis-input" value={inst.palette ?? ''} disabled={disabled}
                     placeholder="black, red, yellow, white"
                     onChange={(event) => updateOp(inst.uid, { palette: event.target.value })} />
              <em>在影像集合的空间范围（或 clip）内采样直方图，按每波段 2%–98% 分位自动定 min/max，不需要填拉伸。</em>
            </label>
          </>
        )
      default:
        return null
    }
  }

  const selectedIndex = activeUid ? ops.findIndex((item) => item.uid === activeUid) : -1
  const selectedOp = selectedIndex >= 0 ? ops[selectedIndex] : null
  const selectedMeta = selectedOp ? OP_META[selectedOp.op] : null
  const selectedStep = selectedIndex >= 0 ? validation.steps[selectedIndex] : null
  const selectedError = selectedOp ? (validation.rowErrors[selectedOp.uid] ?? '') : ''
  const sourceIndex = ops.findIndex((item) => isSourceOp(item.op))

  /** 右侧参数区：只显示当前选中的算子；级联字段随右侧表单更新 */
  const renderParamPanel = () => {
    if (!selectedOp || !selectedMeta || !selectedStep) {
      return (
        <div className="mgis-gee-param-box">
          <div className="mgis-gee-param-empty">
            <b>{ops.length > 0 ? '选一个算子填参数' : '还没有算子'}</b>
            <span>
              {ops.length > 0
                ? '在左侧算子链表点一个算子，它的参数会显示在这里。'
                : '先在左侧添加算子；加完会在右侧显示参数。'}
            </span>
          </div>
        </div>
      )
    }
    const meta = selectedMeta
    const step = selectedStep
    const error = selectedError
    const signatureTitle = meta.source
      ? `数据源 → 输出：${meta.output}`
      : `输入：${INPUTS_OF(meta).join(' / ')} → 输出：${meta.output === 'SAME' ? '原类型' : meta.output}`
    const fields = fieldProps(selectedOp)
    return (
      <div className={`mgis-gee-param-box${error ? ' is-invalid' : ''}`}>
        <div className="mgis-gee-param-head">
          <div className="mgis-gee-op-head">
            <span className="mgis-gee-op-idx">{selectedIndex + 1}</span>
            <b>{meta.label}</b>
            <span className="mgis-gee-op-gname">{selectedOp.op}</span>
            {meta.source && <span className="mgis-gee-op-badge is-source">数据源</span>}
            {meta.layer && <span className="mgis-gee-op-badge">出图层</span>}
            <span className="mgis-spacer" />
            <button type="button" className="mgis-icon-btn" title="上移一位"
                    disabled={selectedIndex === 0 || busy
                      || (!meta.source && sourceIndex >= 0 && selectedIndex === sourceIndex + 1)}
                    onClick={() => moveOp(selectedIndex, -1)}>
              <ArrowUpIcon size={12} />
            </button>
            <button type="button" className="mgis-icon-btn" title="下移一位"
                    disabled={meta.source || selectedIndex === ops.length - 1 || busy}
                    onClick={() => moveOp(selectedIndex, 1)}>
              <ArrowDownIcon size={12} />
            </button>
            <button type="button" className="mgis-icon-btn is-danger" title="移除算子"
                    disabled={busy} onClick={() => removeOp(selectedOp.uid)}>
              <TrashIcon size={12} />
            </button>
          </div>
          <div className="mgis-gee-param-sub">
            <span className={`mgis-gee-op-type${step.allowed ? '' : ' is-bad'}`}
                  title={signatureTitle}>
              {step.typeLabel}
            </span>
            <span className="mgis-gee-param-desc">{meta.summary}</span>
          </div>
        </div>
        {fields
          ? <div className="mgis-gee-op-params">{fields}</div>
          : <div className="mgis-gee-param-noopts">该算子没有可调参数，按顺序直接生效。</div>}
        {error && <div className="mgis-gee-op-error" role="alert">{error}</div>}
      </div>
    )
  }

  const renderSessionGate = () => {
    if (sessionBusy && !session) {
      return (
        <div className="mgis-gee-state" role="status">
          <span className="mgis-gee-spinner" aria-hidden="true" />
          <span>正在检查 GEE 会话…</span>
        </div>
      )
    }
    if (sessionError && !session) {
      return (
        <div className="mgis-gee-state is-error" role="alert">
          <span>{sessionError}</span>
          <button type="button" className="mgis-btn" onClick={() => setSessionTick((n) => n + 1)}>
            <RefreshIcon size={13} /><span>重新检查</span>
          </button>
        </div>
      )
    }
    if (!session || session.state !== 'ready') {
      const initializing = session?.state === 'initializing'
      const failed = session?.state === 'error'
      return (
        <div className="mgis-gee-empty">
          <span className="mgis-gee-empty-icon" aria-hidden="true"><KeyIcon size={24} /></span>
          <h3>
            {initializing ? 'GEE 会话正在初始化…' : failed ? 'GEE 会话初始化失败' : 'GEE 会话还没初始化'}
          </h3>
          {initializing ? (
            <p><span className="mgis-gee-spinner is-inline" aria-hidden="true" /> 等 ee 延迟导入与 Initialize 完成，好了会自动进入。</p>
          ) : (
            <p>
              {failed && session?.detail
                ? session.detail
                : '发布与校验都要用后端的 GEE 会话。请先到开始页的「GEE 凭证」里初始化会话。'}
            </p>
          )}
          {!initializing && (
            <p className="mgis-gee-empty-hint">
              首次初始化会延迟导入 ee，需要几秒；初始化完成后会话会保留在当前后端进程里。
            </p>
          )}
          <div className="mgis-gee-empty-actions">
            <button type="button" className="mgis-btn mgis-btn-primary" onClick={onGoStart}>
              <GlobeIcon size={13} /><span>去开始页的「GEE 凭证」</span>
            </button>
            <button type="button" className="mgis-btn" onClick={() => setSessionTick((n) => n + 1)}>
              <RefreshIcon size={13} /><span>重新检查</span>
            </button>
          </div>
        </div>
      )
    }
    return null
  }

  const gate = renderSessionGate()
  const isIc = activeSource?.op === 'imageCollection'
  const sourceNotice = sourceCount === 0
    ? '还缺数据源算子：请添加影像集合或单景影像。'
    : sourceCount > 1
      ? '只能保留一个数据源算子。'
      : ''

  return (
    <Modal
      title="GEE 只读影像服务"
      subtitle={editingService
        ? `编辑已发布配置 · 改完重新发布（${editingService.name}）`
        : '数据源算子 + 算子链 · 输出瓦片图层或 getInfo 结果'}
      width={780}
      onClose={onClose}
      footer={
        <div className="mgis-gee-svc-footer">
          <span className="mgis-gee-footnote">
            {validation.layers.length > 0
              ? `将产出 ${validation.layers.length} 个瓦片图层：${validation.layers.map((item) => item.name).join('、')}`
              : `没有出图层算子：${editingService ? '重新发布后' : '运行或发布后'}点击服务查看 getInfo 结果树`}
          </span>
          <div className="mgis-gee-svc-actions">
            {editingService && onViewInfo && (
              <button type="button" className="mgis-btn" disabled={busy}
                      onClick={() => onViewInfo(editingService)}>
                查看 getInfo
              </button>
            )}
            <button type="button" className="mgis-btn" onClick={onClose} disabled={submitting}>
              取消
            </button>
            <button type="button" className="mgis-btn" disabled={!canRun}
                    onClick={() => void runPreview()}>
              {running && <span className="mgis-gee-spinner is-small" aria-hidden="true" />}
              <span>
                {running ? '正在运行…'
                  : (runResult || runError) ? '重新运行' : '运行'}
              </span>
            </button>
            <button type="button" className="mgis-btn mgis-btn-primary"
                    disabled={!canPublish} onClick={() => void submit()}>
              {submitting && <span className="mgis-gee-spinner is-small" aria-hidden="true" />}
              <span>
                {submitting
                  ? (editingService ? '正在校验并重新发布…' : '正在校验并发布…')
                  : (editingService ? '重新发布' : '发布服务')}
              </span>
            </button>
          </div>
        </div>
      }
    >
      <div className="mgis-gee-svc-dialog">
        {gate ? gate : (
          <div className="mgis-gee-svc-body">
            <section className="mgis-gee-svc-top">
              <div className="mgis-gee-svc-servicebar">
                <label className="mgis-gee-field mgis-gee-svc-name">
                  <span>服务名称（可选）</span>
                  <input className="mgis-input" value={serviceName} disabled={busy}
                         placeholder={editingService ? '留空保持当前名称' : '留空用数据集 ID'}
                         onChange={(event) => setServiceName(event.target.value)} />
                </label>
                <span className="mgis-gee-svc-hint">
                  数据源与筛选在算子链第一个「影像集合 / 单景影像」算子里配置
                </span>
              </div>
            </section>

            <section className="mgis-gee-svc-chain">
              <div className="mgis-gee-svc-split">
                <div className="mgis-gee-svc-left">
                  <div className="mgis-gee-svc-sectionhead">
                    <b>算子链</b>
                    <span>
                      {sourceCount === 0
                        ? '按顺序执行 · 先添加数据源算子'
                        : isIc
                          ? '按顺序执行 · 影像集合已包含必填筛选'
                          : '按顺序执行 · 出图层不改变后续图像'}
                    </span>
                  </div>

                  <div className={`mgis-gee-op-table${ops.length <= 2 ? ' is-compact' : ''}`}
                       role="listbox" aria-label="算子链">
                    {ops.length === 0 ? (
                      <div className="mgis-gee-ops-empty">
                        还没有算子：从下面添加数据源算子（影像集合 / 单景影像）开始。
                      </div>
                    ) : (
                      <>
                        <div className="mgis-gee-op-table-head" aria-hidden="true">
                          <span>#</span><span>算子</span><span />
                        </div>
                        {ops.map((inst, index) => {
                          const meta = OP_META[inst.op]
                          const error = validation.rowErrors[inst.uid]
                          const selected = inst.uid === activeUid
                          return (
                            <button key={inst.uid} type="button" role="option" aria-selected={selected}
                                    title={error || meta.summary}
                                    className={`mgis-gee-op-row${selected ? ' is-selected' : ''}${error ? ' is-invalid' : ''}${meta.source ? ' is-source' : ''}`}
                                    onClick={() => setSelectedUid(inst.uid)}>
                              <span className="mgis-gee-op-row-idx">{index + 1}</span>
                              <span className="mgis-gee-op-row-name">{meta.label}</span>
                              {error && <span className="mgis-gee-op-row-dot" aria-label="参数待补" />}
                            </button>
                          )
                        })}
                      </>
                    )}
                  </div>

                  <div className="mgis-gee-addop">
                    <select className="mgis-input" value={addOp} disabled={busy}
                            aria-label="选择要添加的算子"
                            onChange={(event) => setAddOp(event.target.value as OpName | '')}>
                      <option value="">选择算子…</option>
                      {eligibleAddOps.map((name) => {
                        const meta = OP_META[name]
                        return (
                          <option key={name} value={name}>
                            {meta.label}（{opSignature(meta)}）
                          </option>
                        )
                      })}
                    </select>
                    <button type="button" className="mgis-btn" disabled={!addOp || busy}
                            onClick={addOperator}>
                      <PlusIcon size={13} /><span>添加</span>
                    </button>
                  </div>
                </div>

                <div className="mgis-gee-svc-right">
                  {renderParamPanel()}
                </div>
              </div>

              {sourceNotice && (
                <div className="mgis-gee-notice is-warn">{sourceNotice}</div>
              )}

              {duplicateNames.length > 0 && (
                <div className="mgis-gee-notice is-warn">
                  输出图层重名：{duplicateNames.join('、')}；建议改图层名，加入地图时更好区分。
                </div>
              )}

              <div className="mgis-gee-svc-output">
                <b>发布结果</b>
                {validation.layers.length > 0 ? (
                  <span>
                    {validation.layers.length} 个瓦片图层（加入地图时分别成为独立图层）：
                    {validation.layers.map((item, index) => (
                      <em key={`${item.name}-${index}`}>
                        {item.name}
                      </em>
                    ))}
                  </span>
                ) : validation.finalType ? (
                  <span>
                    当前没有 visualize / autovisualize：运行或发布后点击服务会请求最终 {validation.finalType} 的
                    getInfo()，按可折叠对象树展示。
                  </span>
                ) : (
                  <span>还没有可用的数据源：先添加影像集合或单景影像。</span>
                )}
              </div>

              {(runResult || runError || running) && (
                <div ref={runResultRef}
                     className={`mgis-gee-run-result${runStale ? ' is-stale' : ''}${running && runResult ? ' is-running' : ''}`}
                     aria-live="polite">
                  <div className="mgis-gee-run-head">
                    <b>运行结果</b>
                    {running ? (
                      <span className="mgis-gee-run-meta">
                        <span className="mgis-gee-spinner is-inline" aria-hidden="true" />
                        正在向 GEE 求值…
                      </span>
                    ) : runError ? (
                      <span className="mgis-gee-run-meta is-error">运行失败</span>
                    ) : runResult ? (
                      <span className="mgis-gee-run-meta">
                        {runResult.layers.length > 0
                          ? `${runResult.layers.length} 个图层预览`
                          : `${runResult.result_type} · getInfo 对象树`}
                        {runDurationMs !== null && ` · 用时 ${(runDurationMs / 1000).toFixed(1)}s`}
                      </span>
                    ) : null}
                    {runStale && !running && (
                      <span className="mgis-gee-run-stale">配置已变更，再运行一次更新结果</span>
                    )}
                  </div>
                  {running && !runResult && (
                    <div className="mgis-gee-run-loading">
                      <span className="mgis-gee-spinner is-inline" aria-hidden="true" />
                      <span>正在执行当前数据源与算子链，第一次求值可能要等几秒…</span>
                    </div>
                  )}
                  {runError && (
                    <div className="mgis-gee-svc-error" role="alert">
                      <span>{runError}</span>
                    </div>
                  )}
                  {runResult && runResult.layers.length > 0 && (
                    <div className={`mgis-gee-run-layers${runStale ? ' is-stale' : ''}`}>
                      {runResult.layers.map((layer) => (
                        <figure key={layer.id} className="mgis-gee-run-layer">
                          <div className="mgis-gee-run-thumb">
                            <img src={layer.preview} alt={`${layer.name} 运行预览`} />
                          </div>
                          <figcaption>
                            <b title={layer.name}>{layer.name}</b>
                            <span>{layer.kind === 'visualize' ? '可视化' : '自动拉伸'}</span>
                          </figcaption>
                        </figure>
                      ))}
                    </div>
                  )}
                  {runResult && runResult.layers.length === 0 && (
                    <div className={`mgis-gee-run-info${runStale ? ' is-stale' : ''}`}>
                      <div className="mgis-gee-run-summary">
                        <span>结果类型</span>
                        <b>{runResult.result_type}</b>
                        <span>按 eerepr 对象树展示，点节点可展开</span>
                      </div>
                      <div className="mgis-gee-repr mgis-gee-run-repr"
                           aria-label="运行结果 getInfo 对象树">
                        <GeeReprTree value={runResult.info} />
                      </div>
                    </div>
                  )}
                </div>
              )}

              {submitError && (
                <div className="mgis-gee-svc-error" role="alert">
                  <b>发布失败</b>
                  <span>{submitError}</span>
                </div>
              )}
            </section>
          </div>
        )}
      </div>
    </Modal>
  )
}