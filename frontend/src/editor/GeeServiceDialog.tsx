/** GEE 只读影像服务发布弹窗：数据集 ID + 可排序算子链。
 *
 *  这里只做「前端即时类型推导 + 参数完整度检查」；后端会再做一遍同样的校验，
 *  并在发布时把出图层链的 mapid 全部解一遍（失败以 422 回来，不留下坏服务）。
 *
 *  规则与 minigis/gee/operators.py 对位：
 *  - ImageCollection 输入必须且只能各出现一次 filterDate / filterBounds / limit（顺序不限）；
 *  - 出图层算子 visualize / autovisualize 是旁路：输入必须是 Image，不改变后续链的图像；
 *  - 没有出图层算子时，发布后点击服务查看最终对象的 getInfo() 结果树。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../contract/api'
import type {
  GeeDatasetType, GeeSessionDto, Layer, ServiceDto,
} from '../contract/types'
import { layerTitle } from '../domain/layers'
import {
  ArrowDownIcon, ArrowUpIcon, GlobeIcon, KeyIcon, PlusIcon, RefreshIcon, SearchIcon,
  TrashIcon, VectorIcon,
} from '../view/icons'
import { Modal } from './Modal'

type ChainType = 'ImageCollection' | 'Image'
type OpName =
  | 'filterDate' | 'filterBounds' | 'limit' | 'filterMetadata' | 'select'
  | 'median' | 'max' | 'min' | 'first' | 'mean' | 'mosaic'
  | 'clip' | 'visualize' | 'autovisualize'

interface OpMeta {
  label: string
  input: ChainType | ChainType[]
  output: ChainType | 'SAME'
  summary: string
  layer?: boolean
}

const OP_META: Record<OpName, OpMeta> = {
  filterDate: {
    label: '日期筛选', input: 'ImageCollection', output: 'ImageCollection',
    summary: '按起止日期过滤（结束日期不含）',
  },
  filterBounds: {
    label: '空间筛选', input: 'ImageCollection', output: 'ImageCollection',
    summary: '用地图上的矢量范围过滤（点 / 线 / 面都可以）',
  },
  limit: {
    label: '数量上限', input: 'ImageCollection', output: 'ImageCollection',
    summary: '只取前 N 景，不排序',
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
    summary: '裁剪到面状范围（默认同 filterBounds）',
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
  'filterDate', 'filterBounds', 'limit', 'filterMetadata', 'select',
  'median', 'max', 'min', 'first', 'mean', 'mosaic',
  'clip', 'visualize', 'autovisualize',
]

const REQUIRED_IC: OpName[] = ['filterDate', 'filterBounds', 'limit']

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
}

interface UIOp {
  uid: string
  op: OpName
  start?: string
  end?: string
  vectorId?: string
  limit?: string
  prop?: string
  metaOp?: string
  metaValue?: string
  bands?: string
  clipMode?: 'same' | 'custom'
  clipVectorId?: string
  layerName?: string
  min?: string
  max?: string
  gamma?: string
  palette?: string
}

interface StepInfo {
  input: ChainType
  output: ChainType
  allowed: boolean
  error: string
}

interface Validation {
  steps: StepInfo[]
  rowErrors: Record<string, string>
  requiredMissing: OpName[]
  requiredDuplicated: OpName[]
  layers: Array<{ name: string; kind: 'visualize' | 'autovisualize' }>
  finalType: ChainType
  valid: boolean
}

interface Props {
  initial?: { datasetId: string; datasetType?: GeeDatasetType; title?: string } | null
  layers: Layer[]
  onClose: () => void
  onGoStart: () => void
  onPublished: (service: ServiceDto) => void
}

let uidSeq = 0
const nextUid = () => {
  uidSeq += 1
  return `op-${Date.now().toString(36)}-${uidSeq}`
}

const INPUTS_OF = (meta: OpMeta): ChainType[] => (
  Array.isArray(meta.input) ? meta.input : [meta.input]
)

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

function makeOp(op: OpName, vectors: VectorChoice[], datasetType: 'image_collection' | 'image'): UIOp {
  const firstVector = vectors[0]?.id ?? ''
  const firstPolygon = vectors.find((item) => item.polygonOnly)?.id ?? ''
  const base: UIOp = { uid: nextUid(), op }
  switch (op) {
    case 'filterDate': return { ...base, start: '', end: '' }
    case 'filterBounds': return { ...base, vectorId: firstVector }
    case 'limit': return { ...base, limit: '500' }
    case 'filterMetadata': return { ...base, prop: '', metaOp: 'equals', metaValue: '' }
    case 'select': return { ...base, bands: '' }
    // 单景影像没有 filterBounds 算子（也不能有），clip 默认改走另选面图层，避免一加就报红
    case 'clip': return {
      ...base,
      clipMode: datasetType === 'image' ? 'custom' : 'same',
      clipVectorId: firstPolygon,
    }
    case 'visualize': return {
      ...base, layerName: '', bands: '', min: '', max: '', gamma: '', palette: '',
    }
    case 'autovisualize': return { ...base, layerName: '', bands: '', palette: '' }
    default: return base
  }
}

function paramErrorOf(inst: UIOp, opIndex: number, vectors: VectorChoice[],
                      fbOp: UIOp | undefined, byId: Map<string, VectorChoice>): string {
  const label = OP_META[inst.op].label
  switch (inst.op) {
    case 'filterDate': {
      const start = (inst.start ?? '').trim()
      const end = (inst.end ?? '').trim()
      if (!start || !end) return '填开始日期和结束日期（结束日期不含）'
      if (start >= end) return '开始日期要早于结束日期（结束日期不含）'
      return ''
    }
    case 'filterBounds': {
      if (vectors.length === 0) return '当前地图上没有矢量图层，先把点/线/面数据加入地图'
      const vector = inst.vectorId ? byId.get(inst.vectorId) : undefined
      if (!vector) return '选一个地图上的矢量图层作为空间范围'
      if (!vector.hasGeometry) return '所选矢量图层没有几何坐标'
      return ''
    }
    case 'limit': {
      const raw = (inst.limit ?? '').trim()
      if (!/^[0-9]+$/.test(raw)) return 'limit 要是大于 0 的整数'
      const value = Number(raw)
      if (value <= 0) return 'limit 必须大于 0'
      if (value > 1_000_000) return 'limit 太大（最多 1000000）'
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
        if (!fbOp) return '选了同 filterBounds，但链里还没有 filterBounds 算子'
        const vector = fbOp.vectorId ? byId.get(fbOp.vectorId) : undefined
        if (!vector) return '先为 filterBounds 选一个矢量图层，clip 才能沿用'
        if (!vector.polygonOnly) {
          return `clip 需要面/多面几何；当前 filterBounds 是${vector.kindLabel}，请改为另选面图层`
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

function validateChain(datasetType: 'image_collection' | 'image', ops: UIOp[],
                       vectors: VectorChoice[]): Validation {
  const byId = new Map(vectors.map((item) => [item.id, item]))
  const fbOp = ops.find((item) => item.op === 'filterBounds')
  const counts = new Map<string, number>()
  ops.forEach((item) => counts.set(item.op, (counts.get(item.op) ?? 0) + 1))

  let current: ChainType = datasetType === 'image_collection' ? 'ImageCollection' : 'Image'
  const steps: StepInfo[] = []
  const rowErrors: Record<string, string> = {}
  const layers: Validation['layers'] = []

  ops.forEach((inst, index) => {
    const meta = OP_META[inst.op]
    const inputs = INPUTS_OF(meta)
    const allowed = inputs.includes(current)
    const typeError = allowed
      ? ''
      : `需要 ${inputs.join(' / ')} 输入，当前是 ${current}`
    const paramError = paramErrorOf(inst, index, vectors, fbOp, byId)
    const error = typeError || paramError
    rowErrors[inst.uid] = error
    const output: ChainType = meta.output === 'SAME' ? current : meta.output
    steps.push({
      input: current,
      output: allowed ? output : current,
      allowed,
      error,
    })
    if (allowed) current = output
    if (meta.layer) {
      layers.push({
        kind: inst.op as 'visualize' | 'autovisualize',
        name: (inst.layerName ?? '').trim()
          || `${inst.op === 'visualize' ? '可视化' : '自动拉伸'} ${layers.length + 1}`,
      })
    }
  })

  const requiredMissing = datasetType === 'image_collection'
    ? REQUIRED_IC.filter((name) => (counts.get(name) ?? 0) === 0)
    : []
  const requiredDuplicated = datasetType === 'image_collection'
    ? REQUIRED_IC.filter((name) => (counts.get(name) ?? 0) > 1)
    : []
  const valid = Object.values(rowErrors).every((message) => !message)
    && requiredMissing.length === 0 && requiredDuplicated.length === 0
  return {
    steps,
    rowErrors,
    requiredMissing,
    requiredDuplicated,
    layers,
    finalType: current,
    valid,
  }
}

function buildApiOperators(ops: UIOp[], vectors: VectorChoice[]): Array<{ name: string; params: Record<string, unknown> }> {
  const byId = new Map(vectors.map((item) => [item.id, item]))
  return ops.map((inst) => {
    switch (inst.op) {
      case 'filterDate':
        return { name: inst.op, params: { start: inst.start ?? '', end: inst.end ?? '' } }
      case 'filterBounds': {
        const vector = inst.vectorId ? byId.get(inst.vectorId) : undefined
        return {
          name: inst.op,
          params: { vector_service_id: inst.vectorId ?? '', vector_name: vector?.name ?? '' },
        }
      }
      case 'limit':
        return { name: inst.op, params: { limit: Number(inst.limit) } }
      case 'filterMetadata':
        return {
          name: inst.op,
          params: { name: inst.prop ?? '', op: inst.metaOp ?? 'equals', value: inst.metaValue ?? '' },
        }
      case 'select':
        return { name: inst.op, params: { bands: inst.bands ?? '' } }
      case 'clip': {
        if ((inst.clipMode ?? 'same') === 'same') {
          return { name: inst.op, params: { mode: 'same' } }
        }
        const vector = inst.clipVectorId ? byId.get(inst.clipVectorId) : undefined
        return {
          name: inst.op,
          params: {
            mode: 'custom', vector_service_id: inst.clipVectorId ?? '',
            vector_name: vector?.name ?? '',
          },
        }
      }
      case 'visualize':
        return {
          name: inst.op,
          params: {
            name: inst.layerName ?? '', bands: inst.bands ?? '', min: inst.min ?? '',
            max: inst.max ?? '', gamma: inst.gamma ?? '', palette: inst.palette ?? '',
          },
        }
      case 'autovisualize':
        return {
          name: inst.op,
          params: { name: inst.layerName ?? '', bands: inst.bands ?? '', palette: inst.palette ?? '' },
        }
      default:
        return { name: inst.op, params: {} }
    }
  })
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
          {choice.name}（{choice.kindLabel}）
        </option>
      ))}
    </select>
  )
}

export function GeeServiceDialog({ initial, layers, onClose, onGoStart, onPublished }: Props) {
  const vectors = useMemo<VectorChoice[]>(() => layers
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
    }), [layers])

  const startAsImage = initial?.datasetType === 'image'
  const [datasetId, setDatasetId] = useState(initial?.datasetId ?? '')
  const [datasetType, setDatasetType] = useState<'image_collection' | 'image'>(
    startAsImage ? 'image' : 'image_collection')
  const [serviceName, setServiceName] = useState('')
  const [ops, setOps] = useState<UIOp[]>(() => (
    startAsImage
      ? []
      : REQUIRED_IC.map((name) => makeOp(name, vectors, 'image_collection'))
  ))
  const [selectedUid, setSelectedUid] = useState<string | null>(null)
  const [addOp, setAddOp] = useState<OpName | ''>('')
  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)

  const [session, setSession] = useState<GeeSessionDto | null>(null)
  const [sessionBusy, setSessionBusy] = useState(true)
  const [sessionError, setSessionError] = useState<string | null>(null)
  const [sessionTick, setSessionTick] = useState(0)
  const datasetRef = useRef<HTMLInputElement>(null)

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
    () => validateChain(datasetType, ops, vectors),
    [datasetType, ops, vectors])

  const activeUid = selectedUid && ops.some((item) => item.uid === selectedUid)
    ? selectedUid
    : (ops[0]?.uid ?? null)

  const canAddMore = (name: OpName): string => {
    const meta = OP_META[name]
    if (!INPUTS_OF(meta).includes(validation.finalType)) {
      return `需要 ${INPUTS_OF(meta).join(' / ')}`
    }
    if (datasetType === 'image_collection' && REQUIRED_IC.includes(name)
        && ops.some((item) => item.op === name)) {
      return '已添加'
    }
    return ''
  }

  const addOperator = () => {
    if (!addOp) return
    if (canAddMore(addOp)) return
    const inst = makeOp(addOp, vectors, datasetType)
    setOps((current) => [...current, inst])
    setSelectedUid(inst.uid)
    setAddOp('')
    setSubmitError(null)
  }

  const updateOp = (uid: string, patch: Partial<UIOp>) => {
    setOps((current) => current.map((item) => (item.uid === uid ? { ...item, ...patch } : item)))
    setSubmitError(null)
  }

  const moveOp = (index: number, delta: number) => {
    const target = index + delta
    if (target < 0 || target >= ops.length) return
    setOps((current) => {
      const next = current.slice()
      const [moving] = next.splice(index, 1)
      next.splice(target, 0, moving)
      return next
    })
    setSubmitError(null)
  }

  const removeOp = (uid: string) => {
    const index = ops.findIndex((item) => item.uid === uid)
    const next = ops.filter((item) => item.uid !== uid)
    setOps(next)
    if (activeUid === uid) {
      const neighbor = next.length > 0 ? next[Math.min(Math.max(index, 0), next.length - 1)] : null
      setSelectedUid(neighbor?.uid ?? null)
    }
    setSubmitError(null)
  }

  /** 影像集合自动带 3 个必选算子；切到单景影像时去掉它们，切回时自动补回 */
  const changeDatasetType = (nextType: 'image_collection' | 'image') => {
    if (nextType === datasetType || submitting) return
    setSubmitError(null)
    setAddOp('')
    if (nextType === 'image') {
      const nextOps = ops.filter((item) => !REQUIRED_IC.includes(item.op))
      setDatasetType('image')
      setOps(nextOps)
      setSelectedUid(nextOps[0]?.uid ?? null)
      return
    }
    const present = new Set(ops.map((item) => item.op))
    const missing = REQUIRED_IC.filter((name) => !present.has(name))
    if (missing.length === 0) {
      setDatasetType('image_collection')
      return
    }
    const added = missing.map((name) => makeOp(name, vectors, 'image_collection'))
    setDatasetType('image_collection')
    setOps([...added, ...ops])
    setSelectedUid(added[0].uid)
  }

  const duplicateNames = [...new Set(validation.layers.map((item) => item.name))]
    .filter((name) => validation.layers.filter((item) => item.name === name).length > 1)

  const sessionReady = session?.state === 'ready'
  const canPublish = sessionReady && !submitting && datasetId.trim().length > 0
    && validation.valid

  const submit = useCallback(async () => {
    if (!canPublish) return
    setSubmitting(true)
    setSubmitError(null)
    try {
      const service = await api.geeServiceCreate({
        dataset_id: datasetId.trim(),
        dataset_type: datasetType,
        name: serviceName.trim() || undefined,
        operators: buildApiOperators(ops, vectors),
      })
      onPublished(service)
    } catch (error) {
      setSubmitError((error as Error).message || '发布失败')
    } finally {
      setSubmitting(false)
    }
  }, [canPublish, datasetId, datasetType, ops, onPublished, serviceName, vectors])

  const fieldProps = (inst: UIOp) => {
    const disabled = submitting
    switch (inst.op) {
      case 'filterDate':
        return (
          <>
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
          </>
        )
      case 'filterBounds':
        return (
          <label className="mgis-gee-field is-wide">
            <span>空间范围（地图上的矢量图层）</span>
            <VectorSelect value={inst.vectorId ?? ''} choices={vectors} disabled={disabled}
                          placeholder={vectors.length > 0 ? '选择矢量图层…' : '地图上还没有矢量图层'}
                          onChange={(value) => updateOp(inst.uid, { vectorId: value })} />
            <em>点 / 线 / 面都可以；选中时的几何会冻结进服务，之后改矢量文件不影响。</em>
          </label>
        )
      case 'limit':
        return (
          <label className="mgis-gee-field">
            <span>场景数量上限</span>
            <input className="mgis-input" type="number" min={1} max={1000000} value={inst.limit ?? ''}
                   disabled={disabled}
                   onChange={(event) => updateOp(inst.uid, { limit: event.target.value })} />
            <em>按 GEE 默认顺序取前 N 景，不排序。</em>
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
                <option value="same">同 filterBounds 范围</option>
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
              <em>在 filterBounds（或 clip）范围内采样直方图，按每波段 2%–98% 分位自动定 min/max，不需要填拉伸。</em>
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
    const types = INPUTS_OF(meta)
    const outputLabel = meta.output === 'SAME' ? step.input : meta.output
    const fields = fieldProps(selectedOp)
    return (
      <div className={`mgis-gee-param-box${error ? ' is-invalid' : ''}`}>
        <div className="mgis-gee-param-head">
          <div className="mgis-gee-op-head">
            <span className="mgis-gee-op-idx">{selectedIndex + 1}</span>
            <b>{meta.label}</b>
            <span className="mgis-gee-op-gname">{selectedOp.op}</span>
            {meta.layer && <span className="mgis-gee-op-badge">出图层</span>}
            <span className="mgis-spacer" />
            <button type="button" className="mgis-icon-btn" title="上移一位"
                    disabled={selectedIndex === 0 || submitting}
                    onClick={() => moveOp(selectedIndex, -1)}>
              <ArrowUpIcon size={12} />
            </button>
            <button type="button" className="mgis-icon-btn" title="下移一位"
                    disabled={selectedIndex === ops.length - 1 || submitting}
                    onClick={() => moveOp(selectedIndex, 1)}>
              <ArrowDownIcon size={12} />
            </button>
            <button type="button" className="mgis-icon-btn is-danger" title="移除算子"
                    disabled={submitting} onClick={() => removeOp(selectedOp.uid)}>
              <TrashIcon size={12} />
            </button>
          </div>
          <div className="mgis-gee-param-sub">
            <span className={`mgis-gee-op-type${step.allowed ? '' : ' is-bad'}`}
                  title={`输入：${types.join(' / ')} → 输出：${meta.output === 'SAME' ? '原类型' : meta.output}`}>
              {step.input} → {outputLabel}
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
  const isIc = datasetType === 'image_collection'
  const missingLabels = validation.requiredMissing.map((name) => OP_META[name].label)

  return (
    <Modal
      title="GEE 只读影像服务"
      subtitle="数据集 ID + 算子链 · 输出瓦片图层或 getInfo 结果"
      width={780}
      onClose={onClose}
      footer={
        <div className="mgis-gee-svc-footer">
          <span className="mgis-gee-footnote">
            {validation.layers.length > 0
              ? `将产出 ${validation.layers.length} 个瓦片图层：${validation.layers.map((item) => item.name).join('、')}`
              : '没有出图层算子：发布后点击服务查看 getInfo 结果树'}
          </span>
          <div className="mgis-gee-svc-actions">
            <button type="button" className="mgis-btn" onClick={onClose} disabled={submitting}>
              取消
            </button>
            <button type="button" className="mgis-btn mgis-btn-primary"
                    disabled={!canPublish} onClick={() => void submit()}>
              {submitting && <span className="mgis-gee-spinner is-small" aria-hidden="true" />}
              <span>{submitting ? '正在校验并发布…' : '发布服务'}</span>
            </button>
          </div>
        </div>
      }
    >
      <div className="mgis-gee-svc-dialog">
        {gate ? gate : (
          <div className="mgis-gee-svc-body">
            <section className="mgis-gee-svc-top">
              <div className="mgis-gee-svc-row">
                <label className="mgis-gee-field mgis-gee-svc-dataset">
                  <span>数据集 ID</span>
                  <div className="mgis-gee-svc-datasetline">
                    <div className="mgis-gee-searchbox">
                      <SearchIcon size={14} />
                      <input ref={datasetRef} className="mgis-gee-input" value={datasetId}
                             disabled={submitting}
                             placeholder="如 COPERNICUS/S2_SR_HARMONIZED"
                             aria-label="GEE 数据集 ID"
                             onChange={(event) => { setDatasetId(event.target.value); setSubmitError(null) }} />
                    </div>
                    <div className="mgis-gee-svc-seg" role="group" aria-label="数据集类型">
                      <button type="button" disabled={submitting}
                              className={datasetType === 'image_collection' ? 'is-on' : ''}
                              aria-pressed={datasetType === 'image_collection'}
                              title="卫星 / 产品影像集合，自动加入 filterDate、filterBounds、limit"
                              onClick={() => changeDatasetType('image_collection')}>
                        影像集合
                      </button>
                      <button type="button" disabled={submitting}
                              className={datasetType === 'image' ? 'is-on' : ''}
                              aria-pressed={datasetType === 'image'}
                              title="单景 Image，只能接 Image 算子（select / clip / visualize…）"
                              onClick={() => changeDatasetType('image')}>
                        单景影像
                      </button>
                    </div>
                  </div>
                  {initial?.title && initial.datasetId === datasetId.trim() && (
                    <em>{initial.title}</em>
                  )}
                </label>
                <label className="mgis-gee-field mgis-gee-svc-name">
                  <span>服务名称（可选）</span>
                  <input className="mgis-input" value={serviceName} disabled={submitting}
                         placeholder="留空用数据集 ID"
                         onChange={(event) => setServiceName(event.target.value)} />
                </label>
              </div>
            </section>

            <section className="mgis-gee-svc-chain">
              <div className="mgis-gee-svc-split">
                <div className="mgis-gee-svc-left">
                  <div className="mgis-gee-svc-sectionhead">
                    <b>算子链</b>
                    <span>
                      {isIc
                        ? '按顺序执行 · 必选三项已自动加入'
                        : '按顺序执行 · 出图层不改变后续图像'}
                    </span>
                  </div>

                  <div className="mgis-gee-op-table" role="listbox" aria-label="算子链">
                    {ops.length === 0 ? (
                      <div className="mgis-gee-ops-empty">
                        {isIc
                          ? '还没有算子：从下面添加 filterDate、filterBounds、limit 等算子。'
                          : '还没有算子：从下面添加 select / clip / visualize / autovisualize。'}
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
                                    className={`mgis-gee-op-row${selected ? ' is-selected' : ''}${error ? ' is-invalid' : ''}`}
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
                    <select className="mgis-input" value={addOp} disabled={submitting}
                            aria-label="选择要添加的算子"
                            onChange={(event) => setAddOp(event.target.value as OpName | '')}>
                      <option value="">选择算子…</option>
                      {OP_ORDER.map((name) => {
                        const meta = OP_META[name]
                        const inputs = INPUTS_OF(meta)
                        const reason = canAddMore(name)
                        return (
                          <option key={name} value={name} disabled={!!reason}>
                            {meta.label}（{inputs.join('/')} → {meta.output === 'SAME' ? '原类型' : meta.output}）
                            {reason ? ` · ${reason}` : ''}
                          </option>
                        )
                      })}
                    </select>
                    <button type="button" className="mgis-btn" disabled={!addOp || submitting}
                            onClick={addOperator}>
                      <PlusIcon size={13} /><span>添加</span>
                    </button>
                  </div>
                </div>

                <div className="mgis-gee-svc-right">
                  {renderParamPanel()}
                </div>
              </div>

              {(missingLabels.length > 0 || validation.requiredDuplicated.length > 0) && (
                <div className="mgis-gee-notice is-warn">
                  {missingLabels.length > 0 && `还缺必需算子：${missingLabels.join('、')}。`}
                  {validation.requiredDuplicated.length > 0
                    && `只能出现一次：${validation.requiredDuplicated.map((name) => OP_META[name].label).join('、')}。`}
                </div>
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
                ) : (
                  <span>
                    当前没有 visualize / autovisualize：发布后点击服务会请求最终 {validation.finalType} 的
                    getInfo()，按可折叠对象树展示。
                  </span>
                )}
              </div>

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