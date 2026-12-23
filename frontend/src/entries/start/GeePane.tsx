/** 开始页 GEE 凭证栏：连通性 / 本机凭据 / 引擎会话 / 数据集索引。
 *
 * 抽成常驻组件（active=false 时只返回 null）是为了让授权作业、会话初始化、
 * 索引下载的轮询在离开这一栏后仍按原语义继续，不因切栏被卸载中断。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '../../contract/api'
import type {
  GeeAuthJobDto, GeeConnectivityDto, GeeCredentialDto, GeeDatasetIndexDto,
} from '../../contract/types'
import { useGeeSessionPoll } from '../../domain/geeSession'
import { DownloadIcon, KeyIcon, RefreshIcon } from '../../view/icons'

interface Props {
  active: boolean
  onNotice: (kind: 'ok' | 'error', text: string) => void
  onClearNotice?: () => void
}

function stamp(seconds: number): string {
  if (!seconds) return '—'
  const date = new Date(seconds * 1000)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())} `
    + `${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes < 1024) return `${bytes || 0} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

const PROXY_SOURCE_LABEL: Record<string, string> = {
  env: '环境变量代理', system: '系统代理', none: '直连',
}

const GEE_KIND_LABEL: Record<string, string> = {
  authorized_user: '用户授权', service_account: '服务账号',
}

/** GEE 凭证检查结果：只在本次浏览器会话首次打开 GEE 页时自动检查，之后靠「重新检查」更新。 */
interface GeeCheckCache {
  v: 1
  net: GeeConnectivityDto
  cred: GeeCredentialDto
  savedAt: number
}
const GEE_CHECK_CACHE_KEY = 'recgis.gee.check.v1'

function readGeeCheckCache(): GeeCheckCache | null {
  try {
    const raw = window.sessionStorage.getItem(GEE_CHECK_CACHE_KEY)
    if (!raw) return null
    const data = JSON.parse(raw) as Partial<GeeCheckCache> | null
    if (!data || data.v !== 1 || typeof data.savedAt !== 'number' || !data.net || !data.cred) {
      return null
    }
    return data as GeeCheckCache
  } catch {
    return null
  }
}

function writeGeeCheckCache(net: GeeConnectivityDto, cred: GeeCredentialDto): void {
  try {
    const payload: GeeCheckCache = { v: 1, net, cred, savedAt: Date.now() }
    window.sessionStorage.setItem(GEE_CHECK_CACHE_KEY, JSON.stringify(payload))
  } catch {
    /* sessionStorage 不可用时退回内存状态，不影响本次打开 */
  }
}

function updateCachedGeeCred(cred: GeeCredentialDto): void {
  try {
    const raw = window.sessionStorage.getItem(GEE_CHECK_CACHE_KEY)
    if (!raw) return
    const data = JSON.parse(raw) as Partial<GeeCheckCache> | null
    if (!data || data.v !== 1 || !data.net) return
    const payload: GeeCheckCache = { v: 1, net: data.net, cred, savedAt: Date.now() }
    window.sessionStorage.setItem(GEE_CHECK_CACHE_KEY, JSON.stringify(payload))
  } catch {
    /* 同上：缓存失败不影响当前页面状态 */
  }
}

/** GEE 项目 ID 手填：OAuth 只给令牌不给项目，没读到时在这里补。 */
function GeeProjectEditor({
  project, projectSource, disabled, onSaved, onToast,
}: {
  project: string | null
  projectSource: string | null
  disabled?: boolean
  onSaved: (cred: GeeCredentialDto) => void
  onToast: (kind: 'ok' | 'error', text: string) => void
}) {
  const hasProject = Boolean(project)
  const [editing, setEditing] = useState(!hasProject)
  const [draft, setDraft] = useState(project ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!editing) setDraft(project ?? '')
  }, [project, editing])

  useEffect(() => {
    if (!hasProject) setEditing(true)
  }, [hasProject])

  const save = async () => {
    const value = draft.trim()
    if (!value) {
      setError('请填写项目 ID')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const cred = await api.geeSaveProject(value)
      onSaved(cred)
      setEditing(false)
      onToast('ok', '已保存项目 ID')
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  if (!editing && project) {
    return (
      <div className="bs-gee-project-view">
        <code>{project}</code>
        {projectSource && <span className="bs-gee-inline-note">（来自 {projectSource}）</span>}
        <button type="button" className="bs-gee-inline-btn" disabled={disabled}
                onClick={() => { setDraft(project); setError(null); setEditing(true) }}>
          修改
        </button>
      </div>
    )
  }

  return (
    <div className="bs-gee-project-edit">
      {!project && (
        <div className="bs-gee-project-warn">
          未检测到项目 ID。OAuth 只返回授权令牌，不会返回 Earth Engine 项目，需要手填。
        </div>
      )}
      <form className="bs-gee-project-form" onSubmit={(event) => {
        event.preventDefault()
        void save()
      }}>
        <input className="bs-input bs-gee-project-input" value={draft} spellCheck={false}
               placeholder="例如 my-gee-project-123456 或项目编号"
               aria-label="GEE 项目 ID" disabled={busy || disabled}
               onChange={(event) => { setDraft(event.target.value); if (error) setError(null) }} />
        <button type="submit" className="bs-btn" disabled={busy || disabled || !draft.trim()}>
          {busy ? '保存中…' : '保存项目 ID'}
        </button>
        {project && (
          <button type="button" className="bs-btn" disabled={busy || disabled}
                  onClick={() => { setEditing(false); setDraft(project); setError(null) }}>
            取消
          </button>
        )}
      </form>
      {error && <div className="bs-gee-project-error" role="alert">{error}</div>}
      <div className="bs-gee-project-hint">
        项目 ID 可在 Google Cloud Console 的 Earth Engine 页面找到，也可填项目编号或直接粘贴
        <code>projects/xxx</code>；保存后写入 Earth Engine 配置文件的 <code>project</code> 字段，
        优先于环境变量。
      </div>
    </div>
  )
}

export function GeePane({ active, onNotice, onClearNotice }: Props) {
  /** 检查结果存 sessionStorage（首次打开自动查一次）；会话状态以后端为准 */
  const [geeCachedCheck] = useState<GeeCheckCache | null>(() => readGeeCheckCache())
  const [geePhase, setGeePhase] = useState<'idle' | 'net' | 'cred' | 'done'>(
    geeCachedCheck ? 'done' : 'idle')
  const [geeError, setGeeError] = useState<string | null>(null)
  const [geeNet, setGeeNet] = useState<GeeConnectivityDto | null>(geeCachedCheck?.net ?? null)
  const [geeCred, setGeeCred] = useState<GeeCredentialDto | null>(geeCachedCheck?.cred ?? null)
  const [geeAuth, setGeeAuth] = useState<GeeAuthJobDto | null>(null)
  const [geeIndex, setGeeIndex] = useState<GeeDatasetIndexDto | null>(null)
  const geeCheckSeq = useRef(0)
  const geeAutoEntered = useRef(false)
  const geeAuthRunning = geeAuth?.state === 'running'
  const geeIndexDownloading = geeIndex?.downloading === true

  const {
    session: rawSession, error: sessionError, refresh: refreshGeeSession,
    update: updateGeeSession,
  } = useGeeSessionPoll({
    intervalMs: 400,
    enabled: active,
    onSettled: (next) => {
      if (next.state === 'ready') onNotice('ok', 'GEE 会话已初始化')
      else if (next.state === 'error') onNotice('error', next.message || 'GEE 会话初始化失败')
    },
  })
  const geeSession = sessionError && rawSession?.state === 'initializing'
    ? { ...rawSession, state: 'error' as const, message: '查询 GEE 会话状态失败', detail: sessionError }
    : rawSession
  const geeSessionInitializing = geeSession?.state === 'initializing'

  /* GEE 数据集索引：本地检查不联网；下载由后端后台线程跑，页面轮询状态 */
  const refreshGeeIndex = useCallback(async () => {
    try {
      setGeeIndex(await api.geeDatasetIndexStatus())
    } catch {
      /* 本地状态读不到时保留原样，不打断凭据页 */
    }
  }, [])

  /* 授权完成 / 手动改项目后重读凭据，并同步到 sessionStorage 的检查结果 */
  const refreshGeeCredentials = useCallback(async () => {
    try {
      const cred = await api.geeCredentials()
      setGeeCred(cred)
      updateCachedGeeCred(cred)
    } catch (error) {
      onNotice('error', `重新读取 GEE 凭据失败：${(error as Error).message}`)
    } finally {
      void refreshGeeSession()
    }
  }, [onNotice, refreshGeeSession])

  /* GEE 凭证页：按「先连通性、再凭据」异步检查；只在首次进入且没有本次会话缓存时自动跑 */
  const runGeeCheck = useCallback(async () => {
    const seq = ++geeCheckSeq.current
    setGeePhase('net')
    setGeeError(null)
    setGeeNet(null)
    setGeeCred(null)
    try {
      const net = await api.geeConnectivity()
      if (seq !== geeCheckSeq.current) return
      setGeeNet(net)
      setGeePhase('cred')
      const cred = await api.geeCredentials()
      if (seq !== geeCheckSeq.current) return
      setGeeCred(cred)
      setGeePhase('done')
      writeGeeCheckCache(net, cred)
    } catch (error) {
      if (seq !== geeCheckSeq.current) return
      setGeeError((error as Error).message)
      setGeePhase('done')
    }
  }, [])

  /* 首次进入 GEE 页：没缓存才自动检查；顺带恢复正在跑的授权（会话状态由 useGeeSessionPoll 读取） */
  useEffect(() => {
    if (!active || geeAutoEntered.current) return
    geeAutoEntered.current = true
    if (!readGeeCheckCache()) void runGeeCheck()
    void api.geeAuthStatus()
      .then((job) => {
        if (job.state === 'running') {
          setGeeAuth(job)
          return
        }
        /* 离开期间授权已完成：缓存里可能还是旧凭据，补读一次（不属于连通性检查） */
        const cached = readGeeCheckCache()
        if (job.state === 'done' && job.started_at
            && (!cached || job.started_at * 1000 >= cached.savedAt)) {
          void refreshGeeCredentials()
        }
      })
      .catch(() => { /* 状态接口偶尔读不到时，凭据页本身的检查不受影响 */ })
  }, [active, runGeeCheck, refreshGeeCredentials])

  /* 授权作业轮询：500ms 一次，离开 GEE 页也继续跑，结束后停 */
  useEffect(() => {
    if (!geeAuthRunning) return
    let stopped = false
    let timer = 0
    const tick = () => {
      timer = window.setTimeout(() => {
        void api.geeAuthStatus()
          .then((job) => {
            if (stopped) return
            setGeeAuth(job)
            if (job.state === 'running') tick()
            else if (job.state === 'done') {
              onNotice('ok', '已保存 GEE 凭证')
              void refreshGeeCredentials()
            }
          })
          .catch((error: Error) => {
            if (stopped) return
            setGeeAuth((cur) => cur ? {
              ...cur, state: 'error', message: '查询授权状态失败', detail: error.message,
            } : cur)
          })
      }, 500)
    }
    tick()
    return () => { stopped = true; window.clearTimeout(timer) }
  }, [geeAuthRunning, refreshGeeCredentials, onNotice])

  /* 每次进入 GEE 页都检查一次本地有没有数据集索引（只读本地文件，不联网） */
  useEffect(() => {
    if (!active) return
    void refreshGeeIndex()
  }, [active, refreshGeeIndex])

  /* 索引下载轮询：400ms 一次，离开 GEE 页也继续跑，结束后停 */
  useEffect(() => {
    if (!geeIndexDownloading) return
    let stopped = false
    let timer = 0
    const tick = () => {
      timer = window.setTimeout(() => {
        void api.geeDatasetIndexStatus()
          .then((index) => {
            if (stopped) return
            setGeeIndex(index)
            if (index.downloading) {
              tick()
              return
            }
            if (index.state === 'ready') {
              onNotice(index.detail ? 'error' : 'ok',
                index.detail ? `GEE 数据集索引更新失败：${index.detail}`
                  : 'GEE 数据集索引已更新')
            } else if (index.state === 'error') {
              onNotice('error', `GEE 数据集索引下载失败：${index.detail ?? '未知错误'}`)
            }
          })
          .catch((error: Error) => {
            if (stopped) return
            setGeeIndex((cur) => cur ? {
              ...cur, state: 'error', downloading: false,
              message: 'GEE 数据集索引状态查询失败', detail: error.message,
            } : cur)
          })
      }, 400)
    }
    tick()
    return () => { stopped = true; window.clearTimeout(timer) }
  }, [geeIndexDownloading, onNotice])

  const startGeeIndexDownload = async () => {
    onClearNotice?.()
    try {
      setGeeIndex(await api.geeDatasetIndexDownload())
    } catch (error) {
      onNotice('error', `启动 GEE 数据集索引下载失败：${(error as Error).message}`)
    }
  }

  const handleGeeCredSaved = (cred: GeeCredentialDto) => {
    setGeeCred(cred)
    updateCachedGeeCred(cred)
    void refreshGeeSession()
  }

  const startGeeSession = async (force = false) => {
    onClearNotice?.()
    try {
      updateGeeSession(await api.geeSessionInit(force))
    } catch (error) {
      onNotice('error', `启动 GEE 会话初始化失败：${(error as Error).message}`)
    }
  }

  const refreshGeePane = () => {
    void runGeeCheck()
    void refreshGeeSession()
    void refreshGeeIndex()
  }

  const startGeeAuth = async (force = false) => {
    try {
      const job = await api.geeAuthStart(force)
      setGeeAuth(job)
    } catch (error) {
      onNotice('error', `启动 GEE 授权失败：${(error as Error).message}`)
    }
  }

  const cancelGeeAuth = async () => {
    try {
      const job = await api.geeAuthCancel()
      setGeeAuth(job)
    } catch (error) {
      onNotice('error', `取消 GEE 授权失败：${(error as Error).message}`)
    }
  }

  if (!active) return null

  const geeChecking = geePhase === 'net' || geePhase === 'cred'
  const geeAuthBanner = geeAuth && geeAuth.state !== 'idle' ? (
    <div className={`bs-gee-auth${geeAuth.state === 'done' ? ' is-ok'
      : geeAuth.state === 'error' ? ' is-error' : ''}`}
         role={geeAuth.state === 'error' ? 'alert' : 'status'}>
      {geeAuthRunning && <span className="bs-spinner is-small" aria-hidden="true" />}
      <div className="bs-gee-auth-text">
        <div>{geeAuth.message || (geeAuthRunning ? '正在获取凭证…' : '')}</div>
        {geeAuthRunning && (
          <div className="bs-gee-auth-meta">
            已等待 {Math.max(1, Math.round(geeAuth.elapsed_ms / 1000))} 秒 · 授权成功后会自动回到这里
          </div>
        )}
      </div>
      <div className="bs-gee-auth-actions">
        {geeAuthRunning && geeAuth.auth_url && (
          <a className="bs-gee-link" href={geeAuth.auth_url} target="_blank" rel="noreferrer">
            打开授权页面
          </a>
        )}
        {geeAuthRunning && (
          <button className="bs-btn" onClick={() => void cancelGeeAuth()}>取消</button>
        )}
      </div>
      {geeAuth.detail && <div className="bs-gee-auth-detail">{geeAuth.detail}</div>}
    </div>
  ) : null

  const geeSessionState = geeSession?.state ?? 'idle'
  const geeSessionBadge = geeSessionState === 'ready' ? 'is-ok'
    : geeSessionState === 'initializing' ? 'is-warn'
      : geeSessionState === 'error' ? 'is-bad' : 'is-muted'
  const geeProjectLocked = geeAuthRunning || geeSessionInitializing
  const geeIndexState = geeIndex?.state ?? null
  const geeIndexBadge = geeIndexState === 'ready' ? 'is-ok'
    : geeIndexState === 'downloading' ? 'is-warn'
      : geeIndexState === 'error' ? 'is-bad' : 'is-muted'
  const geeIndexSourceMeta = geeIndex && geeIndex.sources.length > 0
    ? geeIndex.sources.map((source) => {
      const label = source.id === 'ee' ? '官方' : source.id === 'community' ? '社区' : source.label
      return `${label} ${source.count.toLocaleString()} 条`
    }).join(' · ')
    : ''

  return (
    <>
      <header className="bs-head">
        <h1>GEE 凭证</h1>
        <button className="bs-btn" onClick={refreshGeePane} disabled={geeChecking}
                title="重新检查 Google Earth 连通性和本机凭据">
          <RefreshIcon size={13} /><span>重新检查</span>
        </button>
      </header>
      <p className="bs-gee-lead">
        Google Earth Engine 是可选能力，不影响本地 GIS 使用。首次进入会先检查 Google Earth
        连通性，再按通用路径查找本机凭据；之后保留本次会话的检查结果，需要更新时点右上角「重新检查」。
      </p>
      {geeAuthBanner}
      {geeChecking ? (
        <div className="bs-gee-state" role="status" aria-live="polite">
          <span className="bs-spinner" aria-hidden="true" />
          <div>
            <div className="bs-gee-state-title">
              {geePhase === 'net' ? '正在检查 Google Earth 连通性…' : '正在检查本机 GEE 凭据…'}
            </div>
            <div className="bs-gee-state-hint">
              {geePhase === 'net'
                ? '正在探测 earthengine.googleapis.com（按标准代理环境变量或 Windows 系统代理连接）'
                : '连通性检查完成，正在通用路径里查找 Earth Engine、ADC 或 gcloud 凭据'}
            </div>
          </div>
        </div>
      ) : geeError ? (
        <div className="bs-gee-state is-error" role="alert">
          <div>
            <div className="bs-gee-state-title">检查失败</div>
            <div className="bs-gee-state-hint">{geeError}</div>
            <div className="bs-gee-actions">
              <button className="bs-btn is-primary" onClick={refreshGeePane}>
                <RefreshIcon size={13} /><span>重试</span>
              </button>
            </div>
          </div>
        </div>
      ) : geeNet && (
        <>
          <section className="bs-sec bs-gee-sec">
            <div className="bs-gee-head">
              <h2>网络环境</h2>
              <span className={`bs-gee-badge ${geeNet.ok ? 'is-ok' : 'is-bad'}`}>
                {geeNet.ok ? '可连通' : '不可连通'}
              </span>
            </div>
            <div className="bs-gee-card">
              <div className="bs-gee-row">
                <span>{geeNet.ok ? 'Google Earth Engine 端点可达' : '连不上 Google Earth Engine 端点'}</span>
                <span className="bs-gee-meta">
                  {geeNet.reachable && geeNet.status
                    ? `延迟 ${geeNet.latency_ms} ms · HTTP ${geeNet.status}`
                    : `耗时 ${geeNet.latency_ms} ms${geeNet.error ? ` · ${geeNet.error}` : ''}`}
                </span>
              </div>
              <div className="bs-gee-meta">
                连接方式：{geeNet.proxy_source === 'none' || !geeNet.proxy
                  ? '直连（未检测到标准代理）'
                  : `${PROXY_SOURCE_LABEL[geeNet.proxy_source] ?? geeNet.proxy_source} ${geeNet.proxy}`}
                {' · '}端点 <code>{geeNet.endpoint}</code>
              </div>
              {!geeNet.ok && (
                <div className="bs-gee-meta is-bad">
                  {geeNet.error
                    ? `连接失败：${geeNet.error}`
                    : '端点返回了服务端错误；请确认代理可用后重新检查。'}
                </div>
              )}
            </div>
          </section>

          {geeCred && (
            <section className="bs-sec bs-gee-sec">
              <div className="bs-gee-head">
                <h2>本机凭据</h2>
                <span className={`bs-gee-badge ${
                  geeCred.status === 'ok' ? 'is-ok'
                    : geeCred.status === 'missing' ? 'is-muted' : 'is-warn'
                }`}>
                  {geeCred.status === 'ok' ? '已找到'
                    : geeCred.status === 'missing' ? '未找到'
                      : geeCred.status === 'unreadable' ? '读不了' : '不完整'}
                </span>
              </div>

              {geeCred.status === 'ok' ? (
                <div className="bs-gee-card">
                  <dl className="bs-kv">
                    <dt>类型</dt>
                    <dd>
                      {geeCred.kind ? (GEE_KIND_LABEL[geeCred.kind] ?? geeCred.kind) : '—'}
                      {geeCred.source_label ? ` · ${geeCred.source_label}` : ''}
                    </dd>
                    <dt>项目</dt>
                    <dd>
                      <GeeProjectEditor project={geeCred.project} projectSource={geeCred.project_source}
                                        disabled={geeProjectLocked}
                                        onSaved={handleGeeCredSaved} onToast={onNotice} />
                    </dd>
                    <dt>凭据文件</dt>
                    <dd><code>{geeCred.path ?? '—'}</code></dd>
                    <dt>更新时间</dt>
                    <dd>{stamp(geeCred.updated_at)}</dd>
                    <dt>{geeCred.kind === 'service_account' ? '服务账号' : '客户端'}</dt>
                    <dd>
                      {geeCred.client_email_masked
                        ? <code>{geeCred.client_email_masked}</code>
                        : geeCred.client_id_masked
                          ? <code>{geeCred.client_id_masked}</code>
                          : geeCred.client_id_note ?? '—'}
                    </dd>
                    <dt>授权范围</dt>
                    <dd>
                      {geeCred.scope_names.length > 0 ? (
                        <span className="bs-gee-scopes">
                          {geeCred.scope_names.map((scope) => (
                            <span key={scope} className="bs-gee-scope">{scope}</span>
                          ))}
                        </span>
                      ) : '未记录（使用默认范围）'}
                    </dd>
                    <dt>令牌</dt>
                    <dd>
                      {geeCred.has_refresh_token
                        ? '已保存 refresh_token（只显示存在性，不显示原值）'
                        : geeCred.has_private_key
                          ? '已保存私钥（只显示存在性，不显示原值）'
                          : '未发现 refresh_token / 私钥'}
                    </dd>
                  </dl>
                  <div className="bs-gee-actions">
                    <button className="bs-btn" disabled={geeAuthRunning}
                            onClick={() => void startGeeAuth(true)}>
                      <KeyIcon size={13} /><span>重新获取凭证</span>
                    </button>
                    <span className="bs-gee-inline-note">
                      这里只做本地结构检查，不联网刷新令牌；敏感字段不会明文显示。
                    </span>
                  </div>
                </div>
              ) : (
                <div className="bs-gee-card">
                  <div className="bs-gee-empty-title">
                    {geeCred.status === 'missing'
                      ? '通用路径里还没有 GEE 凭据'
                      : '找到了凭据文件，但还不能直接用'}
                  </div>
                  <div className="bs-gee-meta">
                    {geeCred.status === 'missing'
                      ? '点击下面的按钮会打开浏览器完成 Google 账号授权，成功后自动写入本机默认凭据路径。'
                      : `${geeCred.error ?? '凭据文件不完整'}${geeCred.path ? `（${geeCred.path}）` : ''}`}
                  </div>
                  <div className="bs-gee-project-box">
                    <span className="bs-gee-project-label">项目 ID</span>
                    <div className="bs-gee-project-body">
                      <GeeProjectEditor project={geeCred.project} projectSource={geeCred.project_source}
                                        disabled={geeProjectLocked}
                                        onSaved={handleGeeCredSaved} onToast={onNotice} />
                    </div>
                  </div>
                  <div className="bs-gee-actions">
                    <button className="bs-btn is-primary" disabled={geeAuthRunning}
                            onClick={() => void startGeeAuth(geeCred.status !== 'missing')}>
                      <KeyIcon size={13} /><span>启动凭证获取</span>
                    </button>
                    <span className="bs-gee-inline-note">
                      将打开浏览器完成 Google 授权，凭证保存在 <code>~/.config/earthengine/credentials</code>
                    </span>
                  </div>
                  {geeCred.checked_paths.length > 0 && (
                    <details className="bs-gee-paths">
                      <summary>查看已检查的通用路径（{geeCred.checked_paths.length}）</summary>
                      <ul>
                        {geeCred.checked_paths.map((path) => (
                          <li key={path}><code>{path}</code></li>
                        ))}
                      </ul>
                    </details>
                  )}
                </div>
              )}
            </section>
          )}

          {(geeCred?.status === 'ok' || geeSessionState !== 'idle') && (
            <section className="bs-sec bs-gee-sec">
              <div className="bs-gee-head">
                <h2>引擎会话</h2>
                <span className={`bs-gee-badge ${geeSessionBadge}`}>
                  {geeSessionState === 'ready' ? '已就绪'
                    : geeSessionState === 'initializing' ? '初始化中'
                      : geeSessionState === 'error' ? '初始化失败' : '未初始化'}
                </span>
              </div>
              <div className="bs-gee-card">
                <div className="bs-gee-row">
                  <span>
                    {geeSessionState === 'ready'
                      ? 'Earth Engine 会话已初始化并保留在当前服务进程'
                      : geeSessionState === 'initializing'
                        ? '正在后台加载 Earth Engine 并初始化会话…'
                        : geeSessionState === 'error'
                          ? (geeSession?.message || 'GEE 会话初始化失败')
                          : '凭据已就绪，等待手动初始化 GEE 会话'}
                  </span>
                  <span className="bs-gee-meta">
                    {geeSessionState === 'initializing' && geeSession
                      ? `已等待 ${Math.max(1, Math.round(geeSession.elapsed_ms / 1000))} 秒`
                      : geeSessionState === 'ready' && geeSession
                        ? `耗时 ${(geeSession.elapsed_ms / 1000).toFixed(1)} 秒`
                          + `${geeSession.ee_version ? ` · ee ${geeSession.ee_version}` : ''}`
                        : ''}
                  </span>
                </div>
                {geeSessionState === 'idle' && (
                  <>
                    {geeSession?.message && (
                      <div className="bs-gee-meta is-warn">{geeSession.message}</div>
                    )}
                    <div className="bs-gee-meta">
                      手动初始化会在后台延迟导入 <code>ee</code> 并调用
                      <code>ee.Initialize(project=…)</code>；成功后会话保留在本机服务进程里，
                      后续 GEE 工具必须依赖它。
                    </div>
                  </>
                )}
                {geeSessionState === 'initializing' && (
                  <div className="bs-gee-meta">
                    正在执行 <code>ee.Initialize(project=…)</code>。首次延迟导入 ee 可能要十几秒，
                    完成后会话会一直保留在当前服务里；期间不要关闭服务。
                  </div>
                )}
                {geeSessionState === 'ready' && geeSession && (
                  <div className="bs-gee-meta">
                    项目 <code>{geeSession.project ?? '—'}</code>
                    {' · '}初始化于 {stamp(geeSession.initialized_at ?? 0)}
                    {' · '}后续 GEE 工具会复用这次会话；项目或凭据更新后需要重新初始化。
                  </div>
                )}
                {geeSessionState === 'error' && (
                  <div className="bs-gee-meta is-bad">{geeSession?.detail || '未知错误'}</div>
                )}
                <div className="bs-gee-actions">
                  <button
                    className={`bs-btn${geeSessionState === 'ready' ? '' : ' is-primary'}`}
                    disabled={!geeCred || geeCred.status !== 'ok' || !geeCred.project
                      || geeSessionInitializing || geeAuthRunning}
                    title={!geeCred || geeCred.status !== 'ok' ? '先找到可用的 GEE 凭据'
                      : !geeCred.project ? '先在「项目」里填写并保存项目 ID'
                        : geeSessionInitializing ? '正在初始化，请稍候'
                          : '手动初始化并保留 GEE 会话'}
                    onClick={() => void startGeeSession(geeSessionState === 'ready')}>
                    {geeSessionState === 'initializing' && (
                      <span className="bs-spinner is-small" aria-hidden="true" />
                    )}
                    <span>
                      {geeSessionState === 'initializing' ? '正在初始化…'
                        : geeSessionState === 'ready' ? '重新初始化'
                          : geeSessionState === 'error' ? '重试初始化' : '初始化 GEE 会话'}
                    </span>
                  </button>
                  <span className="bs-gee-inline-note">
                    {geeSessionState === 'ready'
                      ? '会话已保留，当前服务运行期间可直接供后续 GEE 工具使用。'
                      : !geeCred || geeCred.status !== 'ok'
                        ? '先完成凭据获取或修复凭据文件。'
                        : !geeCred.project
                          ? '先在「项目」里填写并保存项目 ID，才能初始化。'
                          : '手动触发，异步执行，不阻塞开始页。'}
                  </span>
                </div>
              </div>
            </section>
          )}
        </>
      )}

      <section className="bs-sec bs-gee-sec" data-testid="gee-dataset-index-section">
        <div className="bs-gee-head">
          <h2>GEE 数据集索引</h2>
          <span className={`bs-gee-badge ${geeIndexBadge}`}>
            {!geeIndex ? '检查中'
              : geeIndex.downloading ? '下载中'
                : geeIndex.state === 'ready' && geeIndex.present ? '已就绪'
                  : geeIndex.state === 'error' ? '下载失败' : '未下载'}
          </span>
        </div>
        <div className="bs-gee-card">
          {!geeIndex ? (
            <div className="bs-gee-row">
              <span>正在检查本地 GEE 数据集索引…</span>
            </div>
          ) : geeIndex.downloading ? (
            <>
              <div className="bs-gee-row">
                <span>正在下载 GEE 数据集索引…</span>
                <span className="bs-gee-meta">
                  已等待 {Math.max(1, Math.round(geeIndex.elapsed_ms / 1000))} 秒
                </span>
              </div>
              <div className="bs-gee-meta">
                从 geemap 同源的官方目录与社区目录下载元数据（合计约几 MB），不包含影像文件；
                完成后可在「数据 → 检索」离线使用。
              </div>
              <div className="bs-gee-actions">
                <button className="bs-btn is-primary" disabled>
                  <span className="bs-spinner is-small" aria-hidden="true" />
                  <span>正在下载…</span>
                </button>
                <span className="bs-gee-inline-note">
                  下载在后端后台执行，离开这一页也会继续。
                </span>
              </div>
            </>
          ) : geeIndex.present ? (
            <>
              <div className="bs-gee-row">
                <span>本地已有 GEE 数据集索引，可离线检索官方与社区数据集</span>
                <span className="bs-gee-meta">
                  {geeIndex.count.toLocaleString()} 条 · {formatBytes(geeIndex.size_bytes)}
                </span>
              </div>
              <div className="bs-gee-meta">
                更新于 {stamp(geeIndex.updated_at ?? 0)}
                {geeIndexSourceMeta ? ` · ${geeIndexSourceMeta}` : ''}
              </div>
              {geeIndex.detail && (
                <div className="bs-gee-meta is-warn">
                  上次更新失败：{geeIndex.detail}，继续使用现有索引。
                </div>
              )}
              <div className="bs-gee-meta">
                索引只保存目录元数据；在「数据 → 检索」里按关键词离线查询。文件：
                <code>{geeIndex.path}</code>
              </div>
              <div className="bs-gee-actions">
                <button className="bs-btn" onClick={() => void startGeeIndexDownload()}>
                  <RefreshIcon size={13} /><span>更新索引</span>
                </button>
                <span className="bs-gee-inline-note">
                  手动更新会重新下载两份目录；失败时保留现有索引。
                </span>
              </div>
            </>
          ) : (
            <>
              <div className="bs-gee-row">
                <span>
                  {geeIndex.state === 'error'
                    ? '本地 GEE 数据集索引不可用'
                    : '本地还没有 GEE 数据集索引'}
                </span>
              </div>
              <div className={`bs-gee-meta${geeIndex.state === 'error' && geeIndex.detail ? ' is-bad' : ''}`}>
                {geeIndex.state === 'error' && geeIndex.detail
                  ? geeIndex.detail
                  : '下载后会把官方与社区数据集目录保存到本地（约几 MB）；「数据 → 检索」完全离线，不会自动联网。'}
              </div>
              <div className="bs-gee-actions">
                <button className="bs-btn is-primary" onClick={() => void startGeeIndexDownload()}>
                  <DownloadIcon size={13} />
                  <span>{geeIndex.state === 'error' ? '重试下载' : '下载数据集索引'}</span>
                </button>
                <span className="bs-gee-inline-note">
                  {geeIndex.state === 'error'
                    ? '下载成功后会显示数据集数量、大小与更新时间。'
                    : '下载需要能访问 GitHub 原始文件目录；只下载目录元数据。'}
                </span>
              </div>
            </>
          )}
        </div>
      </section>
    </>
  )
}