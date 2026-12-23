/** GEE 只读影像服务算子链的纯逻辑：类型推导、参数校验、已发布配置反解与发布载荷转换。
 *
 * 不依赖 React / DOM，便于用 Vitest 直接测；算子标签与输入输出类型来自后端注册表生成的
 * `contract/gee_operators.generated.ts`，这里只补前端自己的两种数据源算子。
 */
import {
  GEE_METADATA_OPS, GEE_OPERATOR_SPECS, type GeeOperatorName,
} from '../contract/gee_operators.generated'
import type { GeeServiceConfigDto } from '../contract/types'

export type ChainType = 'ImageCollection' | 'Image'
export type SourceOpName = 'imageCollection' | 'image'
export type OpName = SourceOpName | GeeOperatorName

export interface OpMeta {
  label: string
  input: ChainType | ChainType[] | null
  output: ChainType | 'SAME'
  summary: string
  layer?: boolean
  source?: boolean
}

// 普通算子的标签 / 输入输出类型 / 说明来自后端算子注册表（scripts/sync_gee_metadata.py 生成），
// 这里只补后端没有的两种前端数据源算子。
export const OP_META: Record<OpName, OpMeta> = {
  imageCollection: {
    label: '影像集合', input: null, output: 'ImageCollection', source: true,
    summary: 'GEE 影像集数据源：数据集 ID + 时间 / 空间 / 数量筛选',
  },
  image: {
    label: '单景影像', input: null, output: 'Image', source: true,
    summary: 'GEE 单景影像数据源（数据集 ID）',
  },
  ...Object.fromEntries(
    GEE_OPERATOR_SPECS.map((spec) => [spec.name, {
      label: spec.label,
      input: spec.input as OpMeta['input'],
      output: spec.output as OpMeta['output'],
      summary: spec.summary,
      layer: spec.layer,
    }]),
  ) as Record<GeeOperatorName, OpMeta>,
}

export const OP_ORDER: OpName[] = [
  'imageCollection', 'image',
  ...GEE_OPERATOR_SPECS.map((spec) => spec.name as GeeOperatorName),
]

export const isSourceOp = (name: OpName): name is SourceOpName => (
  name === 'imageCollection' || name === 'image'
)

export const META_OP_LABELS: Record<string, string> = {
  equals: '等于 (==)',
  not_equals: '不等于 (!=)',
  less_than: '小于 (<)',
  greater_than: '大于 (>)',
  not_less_than: '大于等于 (>=)',
  not_greater_than: '小于等于 (<=)',
}

export const META_OPS: Array<{ value: string; label: string }> = GEE_METADATA_OPS.map(
  (value) => ({ value, label: META_OP_LABELS[value] ?? value }),
)

export interface VectorChoice {
  id: string
  name: string
  /** 中文几何类型：点 / 线 / 面 的组合 */
  kindLabel: string
  polygonOnly: boolean
  hasGeometry: boolean
  /** 已发布服务里冻结的矢量范围：地图上已没有对应矢量时也能回显并沿用 */
  frozen?: boolean
}

export interface UIOp {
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

export interface StepInfo {
  input: ChainType | null
  output: ChainType
  allowed: boolean
  error: string
  typeLabel: string
}

export interface Validation {
  steps: StepInfo[]
  rowErrors: Record<string, string>
  layers: Array<{ name: string; kind: 'visualize' | 'autovisualize' }>
  finalType: ChainType | null
  hasSource: boolean
  valid: boolean
}

let uidSeq = 0

export const nextUid = () => {
  uidSeq += 1
  return `op-${Date.now().toString(36)}-${uidSeq}`
}

export const INPUTS_OF = (meta: OpMeta): ChainType[] => (
  meta.input === null ? [] : Array.isArray(meta.input) ? meta.input : [meta.input]
)

export const opSignature = (meta: OpMeta): string => {
  const input = meta.input === null ? '数据源' : INPUTS_OF(meta).join('/')
  const output = meta.output === 'SAME' ? '原类型' : meta.output
  return `${input} → ${output}`
}

export const splitTokens = (raw: string): string[] => raw
  .split(/[,，;；\s]+/).map((item) => item.trim()).filter(Boolean)

export function geometryKindLabel(fc: unknown): { label: string; polygonOnly: boolean; hasGeometry: boolean } {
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

export function parseNumbers(raw: string, label: string): { ok: true; values: number[] } | { ok: false; error: string } {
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

export function makeOp(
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
export const textList = (raw: unknown): string => {
  if (Array.isArray(raw)) return raw.map((item) => String(item)).join(', ')
  if (raw === null || raw === undefined) return ''
  return String(raw)
}

export const scalarText = (raw: unknown): string => (
  raw === null || raw === undefined ? '' : String(raw)
)

export interface FrozenVector {
  id: string
  name: string
  geometry: unknown
}

export const frozenVectorId = (params: Record<string, unknown>, fallback: string): string => {
  const raw = params.vector_service_id
  return typeof raw === 'string' && raw.trim() ? raw.trim() : `frozen:${fallback}`
}

/** 已发布 GEE 服务里冻结的矢量范围（filterBounds 和自定义 clip 都算） */
export function frozenVectorsFromConfig(gee?: GeeServiceConfigDto | null): FrozenVector[] {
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
export function opsFromGeeConfig(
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

export function paramErrorOf(inst: UIOp, vectors: VectorChoice[],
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

export function validateChain(ops: UIOp[], vectors: VectorChoice[]): Validation {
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

export interface GeePayload {
  dataset_id: string
  dataset_type: 'image_collection' | 'image'
  operators: Array<{ name: string; params: Record<string, unknown> }>
}

/** 前端链 → 后端契约：影像集合数据源展开成 filterDate / filterBounds / limit 三个算子 */
export function buildGeePayload(ops: UIOp[], vectors: VectorChoice[]): GeePayload | null {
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
