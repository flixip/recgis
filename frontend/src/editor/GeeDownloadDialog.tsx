/** GEE 影像下载：选已发布服务 + 输出图层，填分辨率/坐标系/文件名，后台 geedim 分块下载。
 *
 * 硬性体验：下载面板可随时关闭，右下角保留一个缩略进度 tip；进度靠轮询
 * `/api/gee/downloads/current`，组件本身不持有下载状态（App 统一管，面板关了 tip 还能用）。
 */
import { useEffect, useMemo, useState } from 'react'
import { api } from '../contract/api'
import type {
  GeeDownloadJobDto, GeeServiceLayerDto, GeeSessionDto, ServiceDto,
} from '../contract/types'
import { Modal } from './Modal'
import { DownloadIcon, GlobeIcon, KeyIcon, RefreshIcon, XIcon } from '../view/icons'

const STATUS_TEXT: Record<GeeDownloadJobDto['status'], string> = {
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

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`
}

function formatNum(value: number, digits = 4): string {
  return Number.isFinite(value) ? value.toFixed(digits) : '?'
}

/** 粗估像元尺寸：只用于让用户对下载量有概念，实际由 geedim 按 CRS 精确计算 */
function estimatePixels(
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

function layerBounds(
  layer: GeeServiceLayerDto,
  service: ServiceDto,
): [[number, number], [number, number]] | null {
  return layer.bounds ?? service.gee?.bounds ?? null
}

function JobProgress({ job }: { job: GeeDownloadJobDto }) {
  const pct = Math.max(0, Math.min(100, Math.round(job.progress)))
  const active = isDownloadActive(job)
  let stage = STATUS_TEXT[job.status]
  if (job.status === 'downloading' && job.tiles_total > 0) {
    stage = `正在下载瓦片 ${job.tiles_done}/${job.tiles_total}`
  } else if (job.status === 'done') {
    stage = `已完成 · ${formatBytes(job.bytes)}`
  } else if (job.status === 'error') {
    stage = job.error ?? '下载失败'
  }
  return (
    <div className={`mgis-dl-job is-${job.status}`} aria-live="polite">
      <div className="mgis-dl-job-head">
        <span className="mgis-dl-job-title">
          {active && <span className="mgis-dl-spinner" aria-hidden="true" />}
          <b>{job.filename}</b>
        </span>
        <span className="mgis-dl-job-pct">{pct}%</span>
      </div>
      <div className="mgis-dl-track" role="progressbar" aria-valuemin={0} aria-valuemax={100}
           aria-valuenow={pct}>
        <i className="mgis-dl-fill" style={{ width: `${pct}%` }} />
      </div>
      <div className="mgis-dl-job-meta">
        <span>{stage}</span>
        <span>{job.service_name} · {job.layer_name}</span>
      </div>
      {job.status === 'done' && (
        <div className="mgis-dl-path" title={job.path}>{job.path}</div>
      )}
      {job.status === 'error' && (
        <div className="mgis-dl-job-error" role="alert">{job.error ?? '下载失败'}</div>
      )}
    </div>
  )
}

/** 面板关闭后右下角的缩略进度 tip：点一下重新打开面板 */
export function GeeDownloadTip({
  job, onOpen, onDismiss,
}: {
  job: GeeDownloadJobDto
  onOpen: () => void
  onDismiss: () => void
}) {
  const pct = Math.max(0, Math.min(100, Math.round(job.progress)))
  const active = isDownloadActive(job)
  let sub = STATUS_TEXT[job.status]
  if (job.status === 'downloading' && job.tiles_total > 0) {
    sub = `瓦片 ${job.tiles_done}/${job.tiles_total}`
  } else if (job.status === 'done') {
    sub = `已保存 · ${formatBytes(job.bytes)}`
  } else if (job.status === 'error') {
    sub = job.error ?? '下载失败'
  }
  return (
    <div className={`mgis-dl-tip is-${job.status}`} role="status"
         onClick={onOpen} title="点击打开下载面板">
      <div className="mgis-dl-tip-head">
        <span className="mgis-dl-tip-icon" aria-hidden="true">
          {active ? <span className="mgis-dl-spinner" /> : <DownloadIcon size={12} />}
        </span>
        <b>GEE 影像下载</b>
        <span className="mgis-dl-tip-pct">
          {job.status === 'done' ? '完成' : job.status === 'error' ? '失败' : `${pct}%`}
        </span>
        <button type="button" className="mgis-dl-tip-x" title="收起提示"
                onClick={(event) => { event.stopPropagation(); onDismiss() }}>
          <XIcon size={10} />
        </button>
      </div>
      <div className="mgis-dl-tip-name" title={job.filename}>{job.filename}</div>
      <div className="mgis-dl-track is-compact">
        <i className="mgis-dl-fill" style={{ width: `${pct}%` }} />
      </div>
      <div className="mgis-dl-tip-sub" title={sub}>{sub}</div>
    </div>
  )
}

interface DownloadPayload {
  service_id: string
  layer_id?: string
  scale?: number
  crs?: string
  filename?: string
}

export function GeeDownloadDialog({
  services, job, onClose, onStart, onGoStart,
}: {
  services: ServiceDto[]
  job: GeeDownloadJobDto | null
  onClose: () => void
  onStart: (body: DownloadPayload) => Promise<void>
  onGoStart: () => void
}) {
  const geeServices = useMemo(
    () => services.filter((service) => (
      service.source === 'gee'
      && (service.gee?.layers.length ?? 0) > 0
    )),
    [services],
  )

  const activeJob = isDownloadActive(job) ? job : null
  const initialService = (activeJob
    && geeServices.find((service) => service.id === activeJob.service_id))
    || geeServices[0]
    || null
  const initialLayer = initialService
    ? (initialService.gee?.layers.find((layer) => layer.id === activeJob?.layer_id)
      ?? initialService.gee?.layers[0]
      ?? null)
    : null

  const [serviceId, setServiceId] = useState(initialService?.id ?? '')
  const [layerId, setLayerId] = useState(initialLayer?.id ?? '')
  const [scaleText, setScaleText] = useState(activeJob ? String(activeJob.scale) : '100')
  const [crs, setCrs] = useState(activeJob ? activeJob.crs : 'EPSG:4326')
  const [filename, setFilename] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const [session, setSession] = useState<GeeSessionDto | null>(null)
  const [sessionBusy, setSessionBusy] = useState(true)
  const [sessionError, setSessionError] = useState<string | null>(null)
  const [sessionTick, setSessionTick] = useState(0)

  // 服务列表异步到达 / 被删后，兜底选到第一个可用服务
  useEffect(() => {
    if (geeServices.length === 0) return
    if (!geeServices.some((service) => service.id === serviceId)) {
      const next = geeServices[0]
      setServiceId(next.id)
      setLayerId(next.gee?.layers[0]?.id ?? '')
    }
  }, [geeServices, serviceId])

  const service = geeServices.find((item) => item.id === serviceId) ?? null
  const layers = useMemo(() => service?.gee?.layers ?? [], [service])
  const layer = layers.find((item) => item.id === layerId) ?? layers[0] ?? null
  const bounds = layer && service ? layerBounds(layer, service) : null

  useEffect(() => {
    if (layers.length === 0) {
      if (layerId) setLayerId('')
      return
    }
    if (!layers.some((item) => item.id === layerId)) setLayerId(layers[0].id)
  }, [layers, layerId])

  // 检查 GEE 会话（未就绪时禁止开始下载，并给去开始页 / 重新检查入口）
  useEffect(() => {
    let cancelled = false
    let timer: number | null = null
    setSessionBusy(true)
    setSessionError(null)
    const load = async () => {
      try {
        const next = await api.geeSessionStatus()
        if (cancelled) return
        setSession(next)
        setSessionBusy(false)
        if (next.state === 'initializing') {
          timer = window.setTimeout(() => { void load() }, 1500)
        }
      } catch (err) {
        if (cancelled) return
        setSessionBusy(false)
        setSessionError((err as Error).message)
      }
    }
    void load()
    return () => {
      cancelled = true
      if (timer !== null) window.clearTimeout(timer)
    }
  }, [sessionTick])

  const scaleNum = Number(scaleText)
  const scaleValid = scaleText.trim() !== '' && Number.isFinite(scaleNum)
    && scaleNum >= 0.1 && scaleNum <= 100000
  const crsValid = crs.trim().length > 0
  const estimate = bounds && scaleValid ? estimatePixels(bounds, scaleNum) : null
  const defaultName = service && layer ? `${service.name}_${layer.name}.tif` : 'gee_image.tif'
  const sessionReady = session?.state === 'ready'
  const canStart = !!service && !!layer && !!bounds && scaleValid && crsValid
    && sessionReady && !activeJob && !submitting

  const selectService = (nextId: string) => {
    const next = geeServices.find((item) => item.id === nextId)
    setServiceId(nextId)
    setLayerId(next?.gee?.layers[0]?.id ?? '')
    setError(null)
  }

  const submit = async () => {
    if (!canStart || !service || !layer) return
    setSubmitting(true)
    setError(null)
    try {
      await onStart({
        service_id: service.id,
        layer_id: layer.id,
        scale: scaleNum,
        crs: crs.trim(),
        filename: filename.trim() || undefined,
      })
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setSubmitting(false)
    }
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
                : '下载影像需要后端的 GEE 会话。请先到开始页的「GEE 凭证」里初始化会话。'}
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

  return (
    <Modal
      title="下载 GEE 影像"
      subtitle="从已发布 GEE 服务下载原始影像（GeoTIFF）到当前目录"
      width={580}
      onClose={onClose}
      footer={(
        <div className="mgis-gee-svc-footer mgis-dl-foot">
          <span className="mgis-gee-footnote">
            {activeJob
              ? '关闭面板不会中断下载，右下角保留缩略进度'
              : '按图层自身范围取景；关闭面板后可在右下角看进度'}
          </span>
          <div className="mgis-gee-svc-actions">
            <button type="button" className="mgis-btn" onClick={onClose}>
              {activeJob ? '关闭（后台继续）' : '关闭'}
            </button>
            <button type="button" className="mgis-btn mgis-btn-primary"
                    disabled={!canStart} onClick={() => void submit()}>
              <DownloadIcon size={13} />
              <span>
                {activeJob
                  ? `下载中 ${activeJob.progress}%`
                  : submitting
                    ? '启动中…'
                    : job?.status === 'done' || job?.status === 'error'
                      ? '再次下载'
                      : '开始下载'}
              </span>
            </button>
          </div>
        </div>
      )}
    >
      {gate ?? (
        <div className="mgis-modal-body mgis-dl-body">
          {geeServices.length === 0 ? (
            <div className="mgis-gee-empty is-inline">
              <span className="mgis-gee-empty-icon" aria-hidden="true"><DownloadIcon size={22} /></span>
              <h3>还没有可下载的 GEE 影像服务</h3>
              <p>先在数据页「发布服务」建立一个带输出图层（visualize / autovisualize）的 GEE 服务。</p>
            </div>
          ) : (
            <>
              <div className="mgis-dl-fields">
                <label className="mgis-gee-field">
                  <span>已发布 GEE 服务</span>
                  <select className="mgis-input" value={serviceId} disabled={!!activeJob}
                          onChange={(event) => selectService(event.target.value)}>
                    {geeServices.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name}（{item.gee?.layers.length ?? 0} 个输出图层）
                      </option>
                    ))}
                  </select>
                </label>
                <label className="mgis-gee-field">
                  <span>输出图层（下载该出图层处的原始多波段影像）</span>
                  <select className="mgis-input" value={layer?.id ?? ''} disabled={!!activeJob}
                          onChange={(event) => { setLayerId(event.target.value); setError(null) }}>
                    {layers.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name} · {item.kind === 'visualize' ? '可视化' : '自动拉伸'}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="mgis-gee-fieldrow mgis-dl-row">
                  <label className="mgis-gee-field">
                    <span>分辨率（米 / 像元）</span>
                    <input className="mgis-input" type="number" min={0.1} max={100000} step={1}
                           value={scaleText} disabled={!!activeJob}
                           onChange={(event) => { setScaleText(event.target.value); setError(null) }} />
                  </label>
                  <label className="mgis-gee-field">
                    <span>目标坐标系</span>
                    <input className="mgis-input" value={crs} disabled={!!activeJob}
                           placeholder="EPSG:4326"
                           onChange={(event) => { setCrs(event.target.value); setError(null) }} />
                  </label>
                </div>
                <label className="mgis-gee-field">
                  <span>保存文件名（可留空，自动用「服务名_图层名.tif」）</span>
                  <input className="mgis-input" value={filename} disabled={!!activeJob}
                         placeholder={`默认：${defaultName}`}
                         onChange={(event) => { setFilename(event.target.value); setError(null) }} />
                </label>
              </div>

              {bounds && (
                <div className="mgis-dl-info">
                  <div className="mgis-dl-info-row">
                    <span>影像范围</span>
                    <b>
                      S {formatNum(bounds[0][0])} / W {formatNum(bounds[0][1])}
                      {' → '}
                      N {formatNum(bounds[1][0])} / E {formatNum(bounds[1][1])}
                    </b>
                  </div>
                  <div className="mgis-dl-info-row">
                    <span>按当前分辨率预计</span>
                    <b>
                      {estimate
                        ? `${estimate.w} × ${estimate.h} 像元（约 ${((estimate.w * estimate.h) / 1e6).toFixed(2)} 百万像元）`
                        : '分辨率无效'}
                    </b>
                  </div>
                  {estimate && estimate.w * estimate.h > 30000000 && (
                    <div className="mgis-dl-info-warn">
                      像元数较大，GEE 会切成较多瓦片，下载时间可能较长（可增大分辨率米数）。
                    </div>
                  )}
                </div>
              )}
              {!bounds && (
                <div className="mgis-dl-error" role="alert">
                  所选图层缺少范围（bounds），请先在服务面板编辑并重新发布该 GEE 服务。
                </div>
              )}

              {job && <JobProgress job={job} />}
              {error && <div className="mgis-dl-error" role="alert">{error}</div>}
            </>
          )}
        </div>
      )}
    </Modal>
  )
}