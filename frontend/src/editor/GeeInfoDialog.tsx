/** GEE 服务最终对象的 getInfo() 结果树。
 *
 *  后端只返回 getInfo() 的 JSON，不在后端拼 HTML；这里按 eerepr（geemap 用的
 *  折叠对象树契约，eerepr/html.py）的标签规则自己渲染：
 *  - dict 键顺序：type、id、version、bands、columns、geometry、properties，再按字母序；
 *  - Image / ImageCollection / Date / Feature / FeatureCollection / 几何 / PixelType / Band 等标签；
 *  - list 短（<16 项且 Python str 长度 <50）内联，否则「List (n elements)」；
 *  - 根节点默认展开，嵌套节点默认折叠，可逐级点开。
 */
import { useCallback, useEffect, useState } from 'react'
import { api, HttpError } from '../contract/api'
import type { GeeServiceInfoDto, ServiceDto } from '../contract/types'
import { ChevronRightIcon, GlobeIcon, RefreshIcon } from '../view/icons'
import { Modal } from './Modal'

const PROPERTY_PRIORITY = [
  'type', 'id', 'version', 'bands', 'columns', 'geometry', 'properties',
]

const DATE_FORMAT_PAD = (value: number) => String(value).padStart(2, '0')

function utcDateString(ms: number): string {
  const date = new Date(ms)
  if (Number.isNaN(date.getTime())) return '1970-01-01 00:00:00'
  return `${date.getUTCFullYear()}-${DATE_FORMAT_PAD(date.getUTCMonth() + 1)}`
    + `-${DATE_FORMAT_PAD(date.getUTCDate())} ${DATE_FORMAT_PAD(date.getUTCHours())}`
    + `:${DATE_FORMAT_PAD(date.getUTCMinutes())}:${DATE_FORMAT_PAD(date.getUTCSeconds())}`
}

/** Python str() 的近似：只用来复刻 eerepr 判断 list 是否内联、以及内联显示。 */
function pyRepr(value: unknown): string {
  if (value === null || value === undefined) return 'None'
  if (typeof value === 'boolean') return value ? 'True' : 'False'
  if (typeof value === 'string') {
    const escaped = value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")
    return `'${escaped}'`
  }
  if (typeof value === 'number') return Object.is(value, -0) ? '-0.0' : String(value)
  if (Array.isArray(value)) return `[${value.map(pyRepr).join(', ')}]`
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
    return `{${entries.map(([key, item]) => `${pyRepr(key)}: ${pyRepr(item)}`).join(', ')}}`
  }
  return String(value)
}

function scalarText(value: unknown): string {
  if (value === null || value === undefined) return 'None'
  if (typeof value === 'boolean') return value ? 'True' : 'False'
  return String(value)
}

function numText(value: unknown): string {
  const num = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(num) ? String(num) : scalarText(value)
}

function buildPixelTypeLabel(obj: Record<string, unknown>): string {
  const prec = typeof obj.precision === 'string' ? obj.precision : scalarText(obj.precision ?? '')
  const minimum = obj.min
  const maximum = obj.max
  if (prec === 'double' || prec === 'float') return prec
  const minNum = typeof minimum === 'number' ? minimum : Number(minimum)
  const maxNum = typeof maximum === 'number' ? maximum : Number(maximum)
  const ranges: Array<[string, number, number]> = [
    ['signed int8', -128, 127],
    ['unsigned int8', 0, 255],
    ['signed int16', -32768, 32767],
    ['unsigned int16', 0, 65535],
    ['signed int32', -2147483648, 2147483647],
    ['unsigned int32', 0, 4294967295],
    ['signed int64', -9.223372036854776e18, 9.223372036854776e18],
  ]
  const matched = ranges.find(([, low, high]) => minNum === low && maxNum === high)
  if (matched) return matched[0]
  return `${prec} ∈ [${numText(minimum ?? '')}, ${numText(maximum ?? '')}]`
}

function buildBandLabel(obj: Record<string, unknown>): string {
  const rawId = obj.id
  const bandId = typeof rawId === 'string' && rawId ? `"${rawId}"` : (rawId ? `"${String(rawId)}"` : '')
  const dataType = (obj.data_type && typeof obj.data_type === 'object')
    ? obj.data_type as Record<string, unknown>
    : {}
  const dtype = buildPixelTypeLabel(dataType)
  const dims = Array.isArray(obj.dimensions) && obj.dimensions.length >= 2
    ? `${obj.dimensions[0]}x${obj.dimensions[1]} px`
    : ''
  const crs = typeof obj.crs === 'string' ? obj.crs : (obj.crs ? String(obj.crs) : '')
  return [bandId, dtype, crs, dims].filter(Boolean).join(', ')
}

function buildDateRangeLabel(obj: Record<string, unknown>): string {
  const dates = Array.isArray(obj.dates) ? obj.dates : [0, 0]
  const start = Number(dates[0] ?? 0)
  const end = Number(dates[1] ?? 0)
  return `DateRange [${utcDateString(start)}, ${utcDateString(end)}]`
}

function buildDictLabel(obj: Record<string, unknown>): string {
  const objType = typeof obj.type === 'string' ? obj.type : ''
  if (!objType) {
    if ('data_type' in obj && 'id' in obj) return buildBandLabel(obj)
    const n = Object.keys(obj).length
    return `Object (${n} ${n === 1 ? 'property' : 'properties'})`
  }
  switch (objType) {
    case 'Image': {
      const id = typeof obj.id === 'string' ? obj.id : (obj.id ? String(obj.id) : '')
      const bands = Array.isArray(obj.bands) ? obj.bands.length : 0
      const idLabel = id ? ` ${id}` : ''
      return `Image${idLabel} (${bands} ${bands === 1 ? 'band' : 'bands'})`
    }
    case 'ImageCollection': {
      const id = typeof obj.id === 'string' ? obj.id : (obj.id ? String(obj.id) : '')
      const n = Array.isArray(obj.features) ? obj.features.length : 0
      const idLabel = id ? ` ${id} ` : ''
      return `ImageCollection${idLabel} (${n} ${n === 1 ? 'element' : 'elements'})`
    }
    case 'Date': {
      const value = typeof obj.value === 'number' ? obj.value : Number(obj.value ?? 0)
      return `Date (${utcDateString(value)})`
    }
    case 'Feature': {
      const n = Array.isArray(obj.properties) ? obj.properties.length : 0
      let geomType: string | null = null
      if (obj.geometry && typeof obj.geometry === 'object') {
        const type = (obj.geometry as Record<string, unknown>).type
        if (typeof type === 'string') geomType = type
      }
      const typeLabel = geomType !== null ? `${geomType}, ` : ''
      return `Feature (${typeLabel}${n} ${n === 1 ? 'property' : 'properties'})`
    }
    case 'FeatureCollection': {
      const id = typeof obj.id === 'string' ? obj.id : (obj.id ? String(obj.id) : '')
      const idLabel = id ? ` ${id} ` : ''
      const ncols = Array.isArray(obj.columns)
        ? obj.columns.length
        : (obj.columns && typeof obj.columns === 'object'
          ? Object.keys(obj.columns as Record<string, unknown>).length : 0)
      const nfeats = Array.isArray(obj.features) ? obj.features.length : 0
      return `FeatureCollection${idLabel} (${nfeats} ${nfeats === 1 ? 'element' : 'elements'}, `
        + `${ncols} ${ncols === 1 ? 'column' : 'columns'})`
    }
    case 'Point': {
      const coords = Array.isArray(obj.coordinates) ? obj.coordinates : []
      const fmt = (coord: unknown) => (typeof coord === 'number' ? coord.toFixed(2) : 'NaN')
      return `Point (${fmt(coords[0])}, ${fmt(coords[1])})`
    }
    case 'MultiPoint':
    case 'LineString':
    case 'LinearRing': {
      const n = Array.isArray(obj.coordinates) ? obj.coordinates.length : 0
      return `${objType} (${n} ${n === 1 ? 'vertex' : 'vertices'})`
    }
    case 'Polygon': {
      const rings = Array.isArray(obj.coordinates) ? obj.coordinates : [[]]
      const first = Array.isArray(rings[0]) ? rings[0] : []
      const n = first.length
      return `Polygon (${n} ${n === 1 ? 'vertex' : 'vertices'})`
    }
    case 'MultiPolygon': {
      const coordinates = Array.isArray(obj.coordinates) ? obj.coordinates : []
      const first = Array.isArray(coordinates[0]) ? coordinates[0] : []
      const flat: unknown[] = []
      first.forEach((ring) => {
        if (Array.isArray(ring)) flat.push(...ring)
      })
      const n = flat.length
      return `MultiPolygon (${n} ${n === 1 ? 'vertex' : 'vertices'})`
    }
    case 'PixelType':
      return buildPixelTypeLabel(obj)
    case 'DateRange':
      return buildDateRangeLabel(obj)
    default: {
      const id = typeof obj.id === 'string' ? obj.id : (obj.id ? String(obj.id) : '')
      const idLabel = id ? ` ${id} ` : ''
      return `${objType}${idLabel}`
    }
  }
}

function sortedKeysOf(obj: Record<string, unknown>): string[] {
  const keys = Object.keys(obj)
  const priority = PROPERTY_PRIORITY.filter((key) => key in obj)
  const rest = keys.filter((key) => !PROPERTY_PRIORITY.includes(key)).sort()
  return [...priority, ...rest]
}

interface ReprNodeProps {
  value: unknown
  /** eerepr 子项前缀：「key: 」或「0: 」；根节点没有 */
  keyPrefix?: string
  depth: number
}

function ReprNode({ value, keyPrefix = '', depth }: ReprNodeProps) {
  const isArray = Array.isArray(value)
  const isObject = !isArray && value !== null && typeof value === 'object'
  const [open, setOpen] = useState(depth === 0)

  if (!isArray && !isObject) {
    return (
      <div className="mgis-gee-repr-leaf">
        {keyPrefix && <span className="mgis-gee-repr-k">{keyPrefix}</span>}
        <span className="mgis-gee-repr-v">{scalarText(value)}</span>
      </div>
    )
  }

  if (isArray) {
    const list = value as unknown[]
    const n = list.length
    const inline = n < 16 && pyRepr(list).length < 50
    const label = inline ? pyRepr(list) : `List (${n} ${n === 1 ? 'element' : 'elements'})`
    return (
      <div className="mgis-gee-repr-branch">
        <button type="button" className="mgis-gee-repr-summary" aria-expanded={open}
                onClick={() => setOpen((current) => !current)}>
          <ChevronRightIcon size={10} className={`mgis-gee-repr-caret${open ? ' is-open' : ''}`} />
          <span className="mgis-gee-repr-label">{keyPrefix}{label}</span>
        </button>
        {open && (
          <div className="mgis-gee-repr-children">
            {list.map((item, index) => (
              <ReprNode key={index} value={item} keyPrefix={`${index}: `} depth={depth + 1} />
            ))}
          </div>
        )}
      </div>
    )
  }

  const obj = value as Record<string, unknown>
  const label = buildDictLabel(obj)
  return (
    <div className="mgis-gee-repr-branch">
      <button type="button" className="mgis-gee-repr-summary" aria-expanded={open}
              onClick={() => setOpen((current) => !current)}>
        <ChevronRightIcon size={10} className={`mgis-gee-repr-caret${open ? ' is-open' : ''}`} />
        <span className="mgis-gee-repr-label">{keyPrefix}{label}</span>
      </button>
      {open && (
        <div className="mgis-gee-repr-children">
          {sortedKeysOf(obj).map((key) => (
            <ReprNode key={key} value={obj[key]} keyPrefix={`${key}: `} depth={depth + 1} />
          ))}
        </div>
      )}
    </div>
  )
}

/** 共享的 eerepr 对象树渲染：独立服务 getInfo 弹窗与发布前「运行」结果共用。 */
export function GeeReprTree({ value }: { value: unknown }) {
  return <ReprNode value={value} depth={0} />
}

interface Props {
  service: ServiceDto
  onClose: () => void
  onGoStart: () => void
}

export function GeeInfoDialog({ service, onClose, onGoStart }: Props) {
  const [data, setData] = useState<GeeServiceInfoDto | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<{ message: string; status: number | null } | null>(null)
  const [tick, setTick] = useState(0)

  const load = useCallback(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    api.geeServiceInfo(service.id)
      .then((next) => {
        if (cancelled) return
        setData(next)
        setLoading(false)
      })
      .catch((caught) => {
        if (cancelled) return
        setData(null)
        setLoading(false)
        setError({
          message: (caught as Error).message || '获取 getInfo 失败',
          status: caught instanceof HttpError ? caught.status : null,
        })
      })
    return () => { cancelled = true }
  }, [service.id])

  useEffect(() => load(), [load, tick])

  const gee = service.gee
  const isVectorAsset = service.kind === 'vector'
  const layerCount = gee?.layers.length ?? 0
  const frozen = data?.service.gee_run ?? service.gee_run
  const typeLabel = isVectorAsset
    ? '矢量资产'
    : (gee?.dataset_type === 'image' ? '单景影像' : '影像集合')
  return (
    <Modal
      title={service.name}
      subtitle={gee
        ? (isVectorAsset
          ? 'GEE 矢量资产 · 本地快照与 getInfo 结果树'
          : `GEE ${typeLabel} · getInfo 结果树`)
        : 'getInfo 结果树'}
      width={720}
      onClose={onClose}
      footer={
        <div className="mgis-gee-svc-footer">
          <span className="mgis-gee-footnote">
            {isVectorAsset
              ? '发布时已冻结 getInfo 与本地 GeoJSON 快照，入图与分享直接复用这份快照，断网也能看。'
              : layerCount > 0
                ? `另有 ${layerCount} 个瓦片输出图层；发布时已冻结运行记录，查看与下载复用这份 getInfo。`
                : '发布时已冻结运行记录；加入地图后点击服务直接读取这份 getInfo。'}
          </span>
          <div className="mgis-gee-svc-actions">
            <button type="button" className="mgis-btn mgis-btn-primary" onClick={onClose}>
              关闭
            </button>
          </div>
        </div>
      }
    >
      <div className="mgis-gee-info-dialog">
        {gee && (
          <div className="mgis-gee-info-meta">
            <span className="mgis-gee-info-id" title={gee.dataset_id}>
              {isVectorAsset ? '资产' : '数据集'} <code>{gee.dataset_id}</code>
            </span>
            <span className={`mgis-gee-type ${isVectorAsset ? 'is-vector' : 'is-raster'}`}>{typeLabel}</span>
            {!isVectorAsset && (
              <span className="mgis-gee-info-meta-item">{gee.operators.length} 个算子</span>
            )}
            {isVectorAsset
              ? <span className="mgis-gee-info-meta-item">本地 GeoJSON 快照</span>
              : layerCount > 0 && <span className="mgis-gee-info-meta-item">{layerCount} 个瓦片图层</span>}
            {frozen && (
              <span className="mgis-gee-info-meta-item"
                    title="发布时运行 getInfo 并冻结；后续查看与下载选波段/范围复用这份记录">
                运行记录已冻结
              </span>
            )}
          </div>
        )}
        {loading ? (
          <div className="mgis-gee-state" role="status">
            <span className="mgis-gee-spinner" aria-hidden="true" />
            <span>正在读取 getInfo 运行记录…</span>
          </div>
        ) : error ? (
          <div className="mgis-gee-info-error" role="alert">
            <b>获取 getInfo 结果失败</b>
            <span>{error.message}</span>
            {error.status === 409 && (
              <span className="mgis-gee-info-error-hint">
                后端 GEE 会话还没就绪：请到开始页的「GEE 凭证」初始化会话后再试。
              </span>
            )}
            <div className="mgis-gee-empty-actions">
              <button type="button" className="mgis-btn" onClick={() => setTick((n) => n + 1)}>
                <RefreshIcon size={13} /><span>重试</span>
              </button>
              <button type="button" className="mgis-btn" onClick={onGoStart}>
                <GlobeIcon size={13} /><span>去「GEE 凭证」</span>
              </button>
            </div>
          </div>
        ) : data ? (
          <>
            <div className="mgis-gee-info-summary">
              <span>结果类型</span>
              <b>{data.result_type}</b>
            </div>
            <div className="mgis-gee-repr" aria-label="GEE getInfo 对象树">
              <GeeReprTree value={data.info} />
            </div>
          </>
        ) : null}
      </div>
    </Modal>
  )
}