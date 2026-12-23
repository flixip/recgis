/** 开始页：进工作台之前的那一屏（Office 后台页那一路的皮）。
 *
 * 为什么要多这一屏（以前 `/` 直接就是工作台）：工程化以后"当前这张图"不再是唯一的东西，
 * 进来第一件事是**选**——最近做过哪几张、目录里有哪些、服务发了哪些。
 * 把这件事塞进工作台，等于每张图都要先开一个空的才能换到另一张。
 *
 * 分五栏（左栏是导航，右栏是内容，同一时刻只看一栏）：
 *  1. **开始**：打招呼 + 新建卡片 + 最近工程（`*.mapjson` 是真源，列表只是快捷方式）；
 *  2. **新建**：一张空地图；
 *  3. **打开**：从盘符往下走，`.mapjson` 点开就是那张图，数据文件选起来可以发布；
 *  4. **数据服务**：发出去的服务在本机都有哪些；
 *  5. **选项**：默认空间、服务地址这类"这一台机器的事实"。
 *
 * **这一版没有预览**：以前右半边挂着一块只读地图，既是视觉上的第二种语言（亮底、
 * 有瓦片、有图例），又和"入口页"这件事打架。先把入口做干净，预览怎么回来另议。
 *
 * 皮的口径：和文件后台页共用 --mgis-* 变量，浅色/暗色跟着 <html data-theme> 走；
 * 左栏大图标、细分割线，不用立体边框、不用菜单栏。所有规则都关在 `.bs` 里，不碰工作台的样式。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../../contract/api'
import {
  isDesktopShell, onTitlebarDoubleClick, onTitlebarMouseDown, WindowControls,
} from '../../view/WindowControls'
import { applyTheme, initialTheme, type Theme } from '../../theme'
import {
  ArrowUpIcon, BackIcon, ChevronDownIcon, ChevronRightIcon, DownloadIcon, FolderIcon,
  FolderOpenIcon, GearIcon, GlobeIcon, HomeIcon, InfoIcon, KeyIcon, MapIcon, MoonIcon,
  PlusIcon, PublishIcon, RasterIcon, RefreshIcon, ServiceIcon, SunIcon, TableIcon,
  TrashIcon, VectorIcon, XIcon,
} from '../../view/icons'
import type {
  BrowseDto, BrowseEntry, CogStateDto, GeeAuthJobDto, GeeConnectivityDto, GeeCredentialDto,
  GeeDatasetIndexDto, GeeSessionDto, MapDimension, MapDto, ResourceKind, ServiceDto, SpaceDto,
  ToolJobDto,
} from '../../contract/types'

/** 进工作台：`/map/{id}`；`draft` 是一张还没存过的新图 */
const enter = (id: string) => { window.location.href = `/map/${encodeURIComponent(id)}` }
/** 新建草稿：维度在创建时选定，草稿地址把它带到工作台，保存后写进工程文件 */
const enterDraft = (dimension: MapDimension) => {
  window.location.href = dimension === '3d' ? '/map/draft?dim=3d' : '/map/draft'
}

type Pane = 'start' | 'new' | 'open' | 'services' | 'gee' | 'options'

/** 要发布的东西：从"打开"那栏里选出来的一个数据文件 */
interface Picked { path: string; name: string; kind: ResourceKind }

/** 路径太长只看尾巴：右边两段就够认人，全路径留给 tooltip */
function tail(path: string, keep = 2): string {
  const parts = path.split(/[\\/]/).filter(Boolean)
  return parts.length <= keep ? path : `…\\${parts.slice(-keep).join('\\')}`
}

/** 服务端给的是 epoch 秒：列表里只关心"哪一天" */
function when(seconds: number): string {
  if (!seconds) return '—'
  const date = new Date(seconds * 1000)
  const now = new Date()
  const same = date.getFullYear() === now.getFullYear()
  return same ? `${date.getMonth() + 1}月${date.getDate()}日`
    : `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()}`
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
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`
}

const MODE_LABEL: Record<string, string> = {
  rgb: 'RGB 合成', continuous: '连续值', unique: '唯一值', classes: '分级',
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

function greeting(): string {
  const hour = new Date().getHours()
  if (hour < 6) return '夜深了'
  if (hour < 12) return '上午好'
  if (hour < 14) return '中午好'
  if (hour < 18) return '下午好'
  return '晚上好'
}

const KIND_LABEL: Record<ResourceKind, string> = {
  raster: '栅格', vector: '矢量', mosaic: '镶嵌', table: '表', map: '工程',
}

const KIND_ICON: Record<ResourceKind, typeof MapIcon> = {
  raster: RasterIcon, vector: VectorIcon, mosaic: RasterIcon, table: TableIcon, map: MapIcon,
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

export function StartPage() {
  const [pane, setPane] = useState<Pane>(() => (
    new URLSearchParams(window.location.search).get('pane') === 'gee' ? 'gee' : 'start'
  ))
  const [roots, setRoots] = useState<string[]>([])
  const [services, setServices] = useState<ServiceDto[]>([])
  const [maps, setMaps] = useState<MapDto[]>([])
  const [space, setSpace] = useState<SpaceDto | null>(null)
  /** "打开"那一栏里正在看的目录（null = 此电脑） */
  const [browse, setBrowse] = useState<BrowseDto | null>(null)
  const [browsing, setBrowsing] = useState(false)
  const [picked, setPicked] = useState<Picked | null>(null)
  /** 选中的栅格是不是 COG：从「打开」选文件时现查，发布前必须过这一关 */
  const [inspect, setInspect] = useState<{
    path: string; state: CogStateDto | null; loading: boolean; error: string | null
  } | null>(null)
  /** 原地转 COG 的异步作业：条目下显示干什么、进度多少；完成后再复核一次 inspect */
  const [cogJob, setCogJob] = useState<{ path: string; job: ToolJobDto } | null>(null)
  const cogTimer = useRef<number | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [notice, setNotice] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  const [theme, setTheme] = useState<Theme>(initialTheme)
  /** 数据服务：选中的行、从右侧推入的详情、添加外部服务的 URL 弹层 */
  const [selectedServiceId, setSelectedServiceId] = useState<string | null>(null)
  const [detailServiceId, setDetailServiceId] = useState<string | null>(null)
  const [addOpen, setAddOpen] = useState(false)
  const [addUrl, setAddUrl] = useState('')
  const [addError, setAddError] = useState('')
  const [addBusy, setAddBusy] = useState(false)
  /** GEE 凭证页：检查结果存 sessionStorage（首次打开自动查一次）；会话状态以后端为准 */
  const [geeCachedCheck] = useState<GeeCheckCache | null>(() => readGeeCheckCache())
  const [geePhase, setGeePhase] = useState<'idle' | 'net' | 'cred' | 'done'>(
    geeCachedCheck ? 'done' : 'idle')
  const [geeError, setGeeError] = useState<string | null>(null)
  const [geeNet, setGeeNet] = useState<GeeConnectivityDto | null>(geeCachedCheck?.net ?? null)
  const [geeCred, setGeeCred] = useState<GeeCredentialDto | null>(geeCachedCheck?.cred ?? null)
  const [geeAuth, setGeeAuth] = useState<GeeAuthJobDto | null>(null)
  const [geeSession, setGeeSession] = useState<GeeSessionDto | null>(null)
  const [geeIndex, setGeeIndex] = useState<GeeDatasetIndexDto | null>(null)
  const geeCheckSeq = useRef(0)
  const geeAutoEntered = useRef(false)
  const geeAuthRunning = geeAuth?.state === 'running'
  const geeSessionInitializing = geeSession?.state === 'initializing'
  const geeIndexDownloading = geeIndex?.downloading === true

  const say = (kind: 'ok' | 'error', text: string) => setNotice({ kind, text })

  const selectedService = useMemo(
    () => services.find((item) => item.id === selectedServiceId) ?? null,
    [services, selectedServiceId],
  )
  const detailService = useMemo(
    () => services.find((item) => item.id === detailServiceId) ?? null,
    [services, detailServiceId],
  )

  /* 与工作台共用 minigis-theme：这里切完，进工作台会沿用；工作台切完回开始页也沿用 */
  useEffect(() => { applyTheme(theme) }, [theme])

  /* 提示四秒后自己走掉：后台页没有状态栏，不该留一条永久的字 */
  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(null), 4000)
    return () => window.clearTimeout(timer)
  }, [notice])

  /* 卸载时别让轮询定时器再回来 setState */
  useEffect(() => () => {
    if (cogTimer.current !== null) window.clearTimeout(cogTimer.current)
  }, [])

  /* 选中一个栅格就去查它是不是 COG：发布按钮与「转为 COG」按钮都看这一份 */
  useEffect(() => {
    if (!picked || picked.kind !== 'raster') {
      setInspect(null)
      return
    }
    let cancelled = false
    setInspect({ path: picked.path, state: null, loading: true, error: null })
    void api.inspect(picked.path)
      .then((state) => {
        if (!cancelled) setInspect({ path: picked.path, state, loading: false, error: null })
      })
      .catch((error: Error) => {
        if (!cancelled) {
          setInspect({ path: picked.path, state: null, loading: false, error: error.message })
        }
      })
    return () => { cancelled = true }
  }, [picked])

  /* 添加服务弹层：Esc 关掉（输入中 / 提交中不关） */
  useEffect(() => {
    if (!addOpen) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !addBusy) setAddOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [addOpen, addBusy])

  const load = useCallback(async (quiet = false) => {
    try {
      const [catalog, svc, docs, home] = await Promise.all([
        api.catalog(), api.services(), api.maps(), api.space(),
      ])
      setRoots(catalog.roots)
      setServices(svc.services)
      setMaps(docs.maps)
      setSpace(home)
      if (!quiet) say('ok', '已刷新')
    } catch (error) {
      say('error', `读不到服务端：${(error as Error).message}`)
    }
  }, [])

  useEffect(() => { void load(true) }, [load])

  const refreshGeeSession = useCallback(async () => {
    try {
      setGeeSession(await api.geeSessionStatus())
    } catch {
      /* 会话状态读不到时保留原样，不打断凭据页 */
    }
  }, [])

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
      setNotice({ kind: 'error', text: `重新读取 GEE 凭据失败：${(error as Error).message}` })
    } finally {
      void refreshGeeSession()
    }
  }, [refreshGeeSession])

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

  /* 首次进入 GEE 页：没缓存才自动检查；顺带恢复后端保留的会话 / 正在跑的授权 */
  useEffect(() => {
    if (pane !== 'gee' || geeAutoEntered.current) return
    geeAutoEntered.current = true
    if (!readGeeCheckCache()) void runGeeCheck()
    void refreshGeeSession()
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
  }, [pane, runGeeCheck, refreshGeeSession, refreshGeeCredentials])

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
              say('ok', '已保存 GEE 凭证')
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
  }, [geeAuthRunning, refreshGeeCredentials])

  /* GEE 会话初始化轮询：400ms 一次，直到就绪 / 失败 */
  useEffect(() => {
    if (!geeSessionInitializing) return
    let stopped = false
    let timer = 0
    const tick = () => {
      timer = window.setTimeout(() => {
        void api.geeSessionStatus()
          .then((session) => {
            if (stopped) return
            setGeeSession(session)
            if (session.state === 'initializing') tick()
            else if (session.state === 'ready') say('ok', 'GEE 会话已初始化')
            else if (session.state === 'error') say('error', session.message || 'GEE 会话初始化失败')
          })
          .catch((error: Error) => {
            if (stopped) return
            setGeeSession((cur) => cur ? {
              ...cur, state: 'error', message: '查询 GEE 会话状态失败', detail: error.message,
            } : cur)
          })
      }, 400)
    }
    tick()
    return () => { stopped = true; window.clearTimeout(timer) }
  }, [geeSessionInitializing])

  /* 每次进入 GEE 页都检查一次本地有没有数据集索引（只读本地文件，不联网） */
  useEffect(() => {
    if (pane !== 'gee') return
    void refreshGeeIndex()
  }, [pane, refreshGeeIndex])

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
              say(index.detail ? 'error' : 'ok',
                index.detail ? `GEE 数据集索引更新失败：${index.detail}`
                  : 'GEE 数据集索引已更新')
            } else if (index.state === 'error') {
              say('error', `GEE 数据集索引下载失败：${index.detail ?? '未知错误'}`)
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
  }, [geeIndexDownloading])

  const startGeeIndexDownload = async () => {
    setNotice(null)
    try {
      setGeeIndex(await api.geeDatasetIndexDownload())
    } catch (error) {
      say('error', `启动 GEE 数据集索引下载失败：${(error as Error).message}`)
    }
  }

  const handleGeeCredSaved = (cred: GeeCredentialDto) => {
    setGeeCred(cred)
    updateCachedGeeCred(cred)
    void refreshGeeSession()
  }

  const startGeeSession = async (force = false) => {
    setNotice(null)
    try {
      setGeeSession(await api.geeSessionInit(force))
    } catch (error) {
      say('error', `启动 GEE 会话初始化失败：${(error as Error).message}`)
    }
  }

  const refreshGeePane = () => {
    void runGeeCheck()
    void refreshGeeSession()
    void refreshGeeIndex()
  }

  /** 走目录。判据在后端 Rule 那一条，这里只负责把结果摆出来 */
  const go = useCallback(async (path: string | null) => {
    setBrowsing(true)
    setPicked(null)
    setInspect(null)
    try {
      setBrowse(await api.browse(path, true))
    } catch (error) {
      say('error', `打不开这个目录：${(error as Error).message}`)
    } finally {
      setBrowsing(false)
    }
  }, [])

  /* 第一次切到"打开"才去读目录：开始页刷一次就够，别替用户翻他的盘 */
  useEffect(() => {
    if (pane === 'open' && browse === null) void go(null)
  }, [pane, browse, go])

  const run = async (tag: string, action: () => Promise<void>) => {
    setBusy(tag)
    try {
      await action()
    } catch (error) {
      say('error', (error as Error).message)
    } finally {
      setBusy(null)
    }
  }

  /** 打开一份工程文件：先让服务端"认下它"，拿到 id 再进工作台 */
  const openProject = (path: string) => run('open', async () => {
    const doc = await api.mapOpen(path)
    enter(doc.id)
  })

  const connect = (path: string) => run('mount', async () => {
    await api.mount(path)
    await load(true)
    await go(path)
    say('ok', `已连接 ${tail(path, 1)}`)
  })

  const publish = () => {
    if (!picked || busy !== null) return
    if (picked.kind === 'raster') {
      if (!inspect || inspect.path !== picked.path || inspect.loading) {
        say('error', '还在检查这个栅格是不是 COG，稍等一下')
        return
      }
      if (!inspect.state?.is_cog) {
        say('error', '这个栅格还不是 COG，先点「转为 COG」再发布')
        return
      }
    }
    void run('publish', async () => {
      const service = await api.publish(picked.path)
      setServices((current) => [service, ...current.filter((item) => item.id !== service.id)])
      setSelectedServiceId(service.id)
      setPicked(null)
      say('ok', `已发布服务：${service.name}`)
    })
  }

  const pollCog = (jobId: string, path: string) => {
    cogTimer.current = window.setTimeout(() => {
      api.toolJob(jobId)
        .then(({ job }) => {
          setCogJob({ path, job })
          if (job.state === 'queued' || job.state === 'running') {
            pollCog(jobId, path)
            return
          }
          if (job.state === 'done') {
            say('ok', `已原地替换为 COG：${path.split(/[\\/]/).pop()}`)
            void (async () => {
              try {
                const state = await api.inspect(path)
                setInspect((cur) => (cur && cur.path === path
                  ? { path, state, loading: false, error: null } : cur))
              } catch {
                /* 复核失败不吞结果：下次再选中它还会重新查 */
              } finally {
                setCogJob((cur) => (cur && cur.job.id === jobId ? null : cur))
              }
            })()
            return
          }
          if (job.state === 'error') say('error', `转 COG 失败：${job.error || '未知错误'}`)
        })
        .catch((error: Error) => {
          say('error', `查询转换进度失败：${error.message}`)
          setCogJob((cur) => (cur && cur.job.id === jobId
            ? { path, job: { ...cur.job, state: 'error', error: error.message } } : cur))
        })
    }, 350)
  }

  const convertToCog = async () => {
    if (!picked || picked.kind !== 'raster' || busy !== null) return
    setBusy('cog')
    try {
      const { job } = await api.inplaceCog(picked.path)
      setCogJob({ path: picked.path, job })
      pollCog(job.id, picked.path)
    } catch (error) {
      say('error', `转 COG 失败：${(error as Error).message}`)
    } finally {
      setBusy(null)
    }
  }

  const unpublish = () => {
    if (!selectedService || busy !== null) return
    if (!window.confirm(`取消发布服务「${selectedService.name}」？\n只取消发布，不删除真源文件；已保存地图里引用它的图层会失效。`)) return
    const target = selectedService
    void run('unpublish', async () => {
      await api.deleteService(target.id)
      setServices((current) => current.filter((item) => item.id !== target.id))
      setSelectedServiceId((cur) => (cur === target.id ? null : cur))
      setDetailServiceId((cur) => (cur === target.id ? null : cur))
      say('ok', `已取消发布：${target.name}`)
    })
  }

  const submitAddService = async () => {
    const url = addUrl.trim()
    if (!url) {
      setAddError('先粘一个 XYZ 瓦片模板')
      return
    }
    setAddBusy(true)
    setAddError('')
    try {
      const service = await api.publishUrl(url)
      setServices((current) => [service, ...current.filter((item) => item.id !== service.id)])
      setSelectedServiceId(service.id)
      setAddOpen(false)
      setAddUrl('')
      say('ok', `已添加外部服务：${service.name}`)
    } catch (error) {
      setAddError((error as Error).message)
    } finally {
      setAddBusy(false)
    }
  }

  const openServiceInMap = (service: ServiceDto) => {
    // 新建 2D 草稿，并把服务带进去：工作台 boot 后认 ?add=<服务id>
    window.location.href = `/map/draft?add=${encodeURIComponent(service.id)}`
  }

  const openAddService = () => {
    setAddUrl('')
    setAddError('')
    setAddOpen(true)
  }

  const entries = browse?.entries ?? []
  const mounted = browse?.path ? roots.includes(browse.path) : false

  /* 选中的栅格现在是什么状态：检查中 / 已 COG / 还不是 COG / 读不了 */
  const inspectMatches = picked?.kind === 'raster' && inspect?.path === picked.path ? inspect : null
  const inspecting = !!inspectMatches?.loading
  const inspected = inspectMatches?.state ?? null
  const jobForPicked = picked && cogJob?.path === picked.path ? cogJob.job : null
  const cogActive = jobForPicked?.state === 'queued' || jobForPicked?.state === 'running'
  const cogLocked = cogActive || jobForPicked?.state === 'done'
  const canConvert = !!picked && picked.kind === 'raster' && !!inspected && !inspected.is_cog
    && !inspecting && !cogLocked
  const publishBlocked = !picked || busy !== null || inspecting
    || (picked.kind === 'raster' && (!inspected?.is_cog || cogLocked))
  const publishTitle = !picked ? '先在下面选一个数据文件'
    : picked.kind === 'raster' && inspecting ? '正在检查是否 COG…'
      : picked.kind === 'raster' && !inspected?.is_cog ? '还不是 COG，先点「转为 COG」再发布'
        : picked.kind === 'raster' && cogLocked ? '正在原地转为 COG，等它完成'
          : `把 ${picked.name} 发布成服务`

  const navItems: { key: Pane; label: string; icon: typeof HomeIcon }[] = [
    { key: 'start', label: '开始', icon: HomeIcon },
    { key: 'new', label: '新建', icon: MapIcon },
    { key: 'open', label: '打开', icon: FolderOpenIcon },
    { key: 'services', label: '数据服务', icon: ServiceIcon },
  ]

  /* ------------------------------------------------------------ 开始那一栏 */

  const cards = [
    { key: '2d', name: '二维地图', icon: <MapIcon size={40} />, run: () => enterDraft('2d'),
      hint: '新建一张二维平面地图草稿，保存时再决定存哪儿' },
    { key: '3d', name: '三维地图', icon: <GlobeIcon size={40} />, run: () => enterDraft('3d'),
      hint: '新建一张三维地图草稿（Cesium），保存时再决定存哪儿' },
    { key: 'open', name: '打开工程', icon: <FolderOpenIcon size={40} />, run: () => setPane('open'),
      hint: '从盘里找一份 .mapjson' },
    { key: 'connect', name: '连接文件夹', icon: <FolderIcon size={40} />, run: () => setPane('open'),
      hint: '把数据目录接进目录树' },
  ]

  const startPane = (
    <>
      <header className="bs-head">
        <h1>{greeting()}</h1>
      </header>

      <section className="bs-sec">
        <h2 className="bs-sec-title"><ChevronDownIcon size={12} />新建</h2>
        <div className="bs-cards">
          {cards.map((card) => (
            <button key={card.key} className="bs-card" title={card.hint} onClick={card.run}>
              <span className="bs-card-art">{card.icon}</span>
              <span className="bs-card-name">{card.name}</span>
            </button>
          ))}
        </div>
        <div className="bs-more">
          <button className="bs-link" onClick={() => setPane('open')}>
            从文件夹里找 <span className="bs-arrow">→</span>
          </button>
        </div>
      </section>

      <section className="bs-sec">
        <div className="bs-tabs">
          <button className="bs-tab is-on">最近<span className="bs-tab-count">{maps.length}</span></button>
        </div>
        <div className="bs-table-head">
          <span>名称</span>
          <span className="bs-col-when">已修改</span>
        </div>
        {maps.length === 0 ? (
          <p className="bs-empty">还没有工程。上面新建一张，保存下来就会出现在这儿。</p>
        ) : (
          <div className="bs-files">
            {maps.map((doc) => (
              <button key={doc.id} className="bs-file" onClick={() => enter(doc.id)}
                      title={doc.path ?? '还没落盘'}>
                <span className="bs-file-icon is-map">
                  {doc.dimension === '3d' ? <GlobeIcon size={22} /> : <MapIcon size={22} />}
                </span>
                <span className="bs-file-text">
                  <span className="bs-file-name">{doc.name}</span>
                  <span className="bs-file-sub">
                    {doc.path ? tail(doc.path, 3) : '未落盘'}
                    {` · ${doc.dimension === '3d' ? '3D' : '2D'} · ${doc.layers.length} 层`}
                  </span>
                </span>
                <span className="bs-col-when">{when(doc.updated_at)}</span>
              </button>
            ))}
          </div>
        )}
      </section>
    </>
  )

  /* ------------------------------------------------------------ 新建那一栏 */

  const newPane = (
    <>
      <header className="bs-head"><h1>新建</h1></header>
      <section className="bs-sec">
        <div className="bs-cards is-big">
          <button className="bs-card" onClick={() => enterDraft('2d')}
                  title="新建二维地图草稿：平面视图，保存时再决定存哪个目录">
            <span className="bs-card-art"><MapIcon size={48} /></span>
            <span className="bs-card-name">二维地图</span>
          </button>
          <button className="bs-card" onClick={() => enterDraft('3d')}
                  title="新建三维地图草稿：使用 Cesium 三维地球，保存时再决定存哪个目录">
            <span className="bs-card-art"><GlobeIcon size={48} /></span>
            <span className="bs-card-name">三维地图</span>
          </button>
        </div>
        <p className="bs-note">
          创建时选定<b>二维</b>或<b>三维</b>，之后跟着工程文件走，不在项目内切换。
          新建出来的是<b>草稿</b>：还没有文件、也没有 id。在工作台里按「保存」，才落成一份
          <code>*.mapjson</code>——落盘之后它才会进「最近」，也才能被拷走、被分享。
        </p>
      </section>
    </>
  )

  /* ------------------------------------------------------------ 打开那一栏 */

  const row = (entry: BrowseEntry) => {
    if (entry.type === 'dir') {
      return (
        <button key={entry.path} className="bs-file" onClick={() => void go(entry.path)}
                title={entry.mounted ? `${entry.path}\n这个目录已经在目录树里` : entry.path}>
          <span className="bs-file-icon is-dir"><FolderIcon size={22} /></span>
          <span className="bs-file-text">
            <span className="bs-file-name">{entry.name}</span>
            {entry.mounted && <span className="bs-file-sub">已在目录树里</span>}
          </span>
          <span className="bs-col-when">文件夹</span>
        </button>
      )
    }
    const kind = (entry.kind ?? 'raster') as ResourceKind
    const Icon = KIND_ICON[kind]
    const isMap = kind === 'map'
    const on = picked?.path === entry.path
    const rowJob = cogJob?.path === entry.path ? cogJob.job : null
    const rowConverting = rowJob?.state === 'queued' || rowJob?.state === 'running'
    const rowDone = rowJob?.state === 'done'
    const rowError = rowJob?.state === 'error' ? (rowJob.error || '未知错误') : null
    const rowInspect = on && inspect?.path === entry.path ? inspect : null
    return (
      <div key={entry.path} className="bs-row">
        <button className={`bs-file${on ? ' is-on' : ''}`}
                title={isMap ? `${entry.path}\n打开这张图`
                  : kind === 'raster' ? `${entry.path}\n选中后检查是否 COG，再决定发布或转换`
                    : `${entry.path}\n选中后可发布为服务`}
                onClick={() => (isMap ? openProject(entry.path)
                  : setPicked({ path: entry.path, name: entry.name, kind }))}>
          <span className={`bs-file-icon is-${kind}`}><Icon size={22} /></span>
          <span className="bs-file-text">
            <span className="bs-file-name">{entry.name}</span>
            <span className="bs-file-sub">{isMap ? '点一下打开' : '点一下选中'}</span>
          </span>
          <span className="bs-col-when">{KIND_LABEL[kind]}</span>
        </button>
        {rowConverting && (
          <div className="bs-row-progress" role="status" aria-live="polite">
            <div className="bs-row-progress-head">
              <span>
                {rowJob?.state === 'queued' ? '排队中，等待转为 COG'
                  : `${rowJob?.step || '原地重写为 COG'}（原地替换）`}
              </span>
              <span>{rowJob?.percent ?? 0}%</span>
            </div>
            <div className="bs-row-track">
              <div className="bs-row-fill" style={{ width: `${rowJob?.percent ?? 0}%` }} />
            </div>
          </div>
        )}
        {rowDone && <div className="bs-row-note is-ok">已原地替换为 COG，正在复核…</div>}
        {rowError && <div className="bs-row-note is-bad">转 COG 失败：{rowError}</div>}
        {!rowJob && on && kind === 'raster' && rowInspect && (
          rowInspect.loading ? <div className="bs-row-note">正在检查是否为 COG…</div>
            : rowInspect.error ? <div className="bs-row-note is-bad">读不了这个栅格：{rowInspect.error}</div>
              : rowInspect.state && (
                rowInspect.state.is_cog
                  ? <div className="bs-row-note is-ok">已是 COG，可以发布服务</div>
                  : <div className="bs-row-note is-warn">还不是 COG，发布前先点上面的「转为 COG」</div>
              )
        )}
      </div>
    )
  }

  const openPane = (
    <>
      <header className="bs-head">
        <h1>打开</h1>
        <button className="bs-btn" onClick={() => void go(browse?.path ?? null)}
                disabled={browsing || busy !== null}>
          <RefreshIcon size={13} /><span>刷新</span>
        </button>
      </header>

      <div className="bs-tools">
        {/* 回到常规页：在盘里走丢了也能一步看到默认空间和已连接的文件夹 */}
        <button className="bs-btn" disabled={browse === null || browse.path === null || browsing || busy !== null}
                title="回到常用位置：默认空间和已连接的文件夹"
                onClick={() => void go(null)}>
          <HomeIcon size={13} /><span>常用位置</span>
        </button>
        {/* 盘符根再往上没有"父目录"，但应该回得到"此电脑"——不然从 E: 进来就出不去 */}
        <button className="bs-btn" disabled={!browse?.path}
                title={browse?.path ? `回到 ${browse.parent ?? '此电脑'}` : '已经在最外层'}
                onClick={() => void go(browse?.parent ?? null)}>
          <ArrowUpIcon size={13} /><span>上级</span>
        </button>
        <span className="bs-crumb" title={browse?.path ?? '此电脑'}>
          {browse?.path ?? '此电脑'}
        </span>
        <span className="bs-tools-gap" />
        <button className="bs-btn" disabled={!browse?.path || mounted || busy !== null}
                title={browse?.path ? (mounted ? '这个目录已经在目录树里' : `把 ${browse.path} 接进目录树`)
                  : '先在下面进到一个目录里'}
                onClick={() => browse?.path && connect(browse.path)}>
          <FolderOpenIcon size={13} /><span>连接此文件夹</span>
        </button>
        <button className="bs-btn" disabled={!canConvert || busy !== null}
                title={!picked ? '先在下面选一个栅格文件'
                  : picked.kind !== 'raster' ? '只有栅格文件需要转为 COG'
                    : inspecting ? '正在检查是否 COG…'
                      : !inspected ? '先确认这个文件能读'
                        : inspected.is_cog ? '它已经是 COG'
                          : `把 ${picked.name} 原地替换为 COG（路径不变，原有服务继续指向它）`}
                onClick={() => void convertToCog()}>
          <RasterIcon size={13} />
          <span>
            {cogActive ? `转为 COG… ${jobForPicked?.percent ?? 0}%`
              : jobForPicked?.state === 'done' ? '正在复核…' : '转为 COG'}
          </span>
        </button>
        <button className="bs-btn is-primary" disabled={publishBlocked || busy !== null}
                title={publishTitle}
                onClick={publish}>
          <PublishIcon size={13} /><span>发布服务</span>
        </button>
      </div>

      {browse === null ? (
        <p className="bs-empty">{browsing ? '正在读…' : '还没有读到目录'}</p>
      ) : (
        <>
          {browse.path === null && (
            <section className="bs-sec is-tight">
              <h2 className="bs-sec-title"><FolderIcon size={12} />常用位置</h2>
              {space && (
                <button className="bs-file" onClick={() => void go(space.path)}
                        title={space.path}>
                  <span className="bs-file-icon is-dir"><FolderOpenIcon size={22} /></span>
                  <span className="bs-file-text">
                    <span className="bs-file-name">默认空间</span>
                    <span className="bs-file-sub">{space.path}</span>
                  </span>
                  <ChevronRightIcon size={12} className="bs-file-caret" />
                </button>
              )}
              {roots.filter((root) => root !== space?.path).map((root) => (
                <button key={root} className="bs-file" onClick={() => void go(root)} title={root}>
                  <span className="bs-file-icon is-dir"><FolderOpenIcon size={22} /></span>
                  <span className="bs-file-text">
                    <span className="bs-file-name">{tail(root, 1)}</span>
                    <span className="bs-file-sub">目录树里已连接</span>
                  </span>
                  <ChevronRightIcon size={12} className="bs-file-caret" />
                </button>
              ))}
            </section>
          )}
          <div className="bs-table-head">
            <span>{browse.path === null ? '位置' : '名称'}</span>
            <span className="bs-col-when">类型</span>
          </div>
          {entries.length === 0 ? (
            <p className="bs-empty">这个目录里没有能打开的东西（只认数据文件和 .mapjson）</p>
          ) : (
            <div className="bs-files">{entries.map(row)}</div>
          )}
        </>
      )}

      <footer className="bs-foot">
        {picked ? `已选：${picked.name}（${KIND_LABEL[picked.kind]}）` : `共 ${entries.length} 项`}
        {browse?.truncated ? '（太多，只列了一部分）' : ''}
      </footer>
    </>
  )

  /* -------------------------------------------------------- 数据服务那一栏 */

  const servicesPane = (
    <>
      <header className="bs-head">
        <h1>数据服务<span className="bs-head-count">{services.length}</span></h1>
        <button className="bs-btn" onClick={() => void load()} disabled={busy !== null}>
          <RefreshIcon size={13} /><span>刷新</span>
        </button>
      </header>
      <div className="bs-tools">
        <button className="bs-btn" onClick={() => setPane('open')}>
          <FolderOpenIcon size={13} /><span>去挑一个文件</span>
        </button>
        <button className="bs-btn" onClick={openAddService} disabled={busy !== null}>
          <PlusIcon size={13} /><span>添加服务</span>
        </button>
        <button className="bs-btn" disabled={!selectedService || busy !== null}
                title={selectedService ? `查看 ${selectedService.name} 的详情` : '先在下面选中一个服务'}
                onClick={() => selectedService && setDetailServiceId(selectedService.id)}>
          <InfoIcon size={13} /><span>详情</span>
        </button>
        <button className="bs-btn is-danger" disabled={!selectedService || busy !== null}
                title={selectedService ? `取消发布 ${selectedService.name}（不删真源）` : '先在下面选中一个服务'}
                onClick={unpublish}>
          <TrashIcon size={13} /><span>取消发布</span>
        </button>
        <span className="bs-tools-gap" />
        {selectedService && <span className="bs-crumb is-quiet">已选：{selectedService.name}</span>}
      </div>
      {services.length === 0 ? (
        <p className="bs-empty">还没有服务。到「打开」里选一个数据文件发布，或者点「添加服务」粘一个 XYZ 模板。</p>
      ) : (
        <>
          <div className="bs-table-head">
            <span>名称</span>
            <span className="bs-col-when">版本</span>
          </div>
          <div className="bs-files">
            {services.map((service) => {
              /* 外部服务 / GEE 服务没有本地文件：path 是 null，别拼进去 */
              const source = service.source === 'external'
                ? '外部服务'
                : service.source === 'gee'
                  ? (service.kind === 'vector'
                    ? 'GEE 矢量资产 · 本地 GeoJSON 快照'
                    : (service.gee && service.gee.layers.length > 0
                      ? `GEE · ${service.gee.layers.length} 个输出图层`
                      : 'GEE 结果服务'))
                  : tail(service.path ?? '', 2)
              const on = selectedService?.id === service.id
              return (
                <button key={service.id} type="button"
                        className={`bs-file${on ? ' is-on' : ''}${service.stale ? ' is-stale' : ''}`}
                        title={(service.source === 'external'
                          ? service.url
                          : service.source === 'gee'
                            ? `${service.kind === 'vector' ? 'GEE 矢量资产' : 'GEE 数据集'}：${service.gee?.dataset_id ?? ''}`
                            : service.path) ?? ''}
                        aria-pressed={on}
                        onClick={() => setSelectedServiceId(service.id)}
                        onDoubleClick={() => setDetailServiceId(service.id)}>
                  <span className={`bs-file-icon is-${service.kind}`}><ServiceIcon size={22} /></span>
                  <span className="bs-file-text">
                    <span className="bs-file-name">{service.name}</span>
                    <span className="bs-file-sub">
                      {KIND_LABEL[service.kind]}
                      {` · ${source}`}
                      {service.stale ? ' · 真源不在' : ''}
                    </span>
                  </span>
                  <span className="bs-col-when">{service.kind === 'table' ? '—' : `v${service.rev}`}</span>
                </button>
              )
            })}
          </div>
        </>
      )}
      <footer className="bs-foot">
        {selectedService ? `已选：${selectedService.name}` : '选中一个服务后可查看详情或取消发布'}
      </footer>
    </>
  )

  /* ------------------------------------------------------------ 选项那一栏 */

  const optionsPane = (
    <>
      <header className="bs-head"><h1>选项</h1></header>
      <section className="bs-sec">
        <h2 className="bs-sec-title">外观</h2>
        <div className="bs-pref-row">
          <div className="bs-pref-text">
            <div className="bs-pref-name">主题</div>
            <div className="bs-pref-hint">开始页和工作台共用同一个明暗设置。</div>
          </div>
          <div className="bs-seg" role="group" aria-label="主题">
            <button className={theme === 'light' ? 'is-on' : ''}
                    aria-pressed={theme === 'light'}
                    onClick={() => setTheme('light')}>
              <SunIcon size={14} /><span>浅色</span>
            </button>
            <button className={theme === 'dark' ? 'is-on' : ''}
                    aria-pressed={theme === 'dark'}
                    onClick={() => setTheme('dark')}>
              <MoonIcon size={14} /><span>暗色</span>
            </button>
          </div>
        </div>
      </section>
      <section className="bs-sec">
        <h2 className="bs-sec-title">这一台机器</h2>
        <dl className="bs-kv">
          <dt>默认空间</dt>
          <dd><code>{space?.path ?? '…'}</code>{space?.mounted ? '（已挂进目录树）' : '（未挂载）'}</dd>
          <dt>服务地址</dt>
          <dd><code>{window.location.origin}</code></dd>
          <dt>目录树</dt>
          <dd>{roots.length} 个根{roots.length > 0 ? `：${roots.map((root) => tail(root, 1)).join('、')}` : ''}</dd>
          <dt>工程文件</dt>
          <dd>一张图 = 一份 <code>*.mapjson</code>，谁都能打开它</dd>
        </dl>
      </section>
      <section className="bs-sec">
        <h2 className="bs-sec-title">还没做的</h2>
        <p className="bs-note">
          预览（选一个服务就地看一眼）、收藏夹——这些先留空，等口径定下来再放回来。
        </p>
      </section>
    </>
  )

  /* --------------------------------------------------------- GEE 凭据那一栏 */

  const startGeeAuth = async (force = false) => {
    try {
      const job = await api.geeAuthStart(force)
      setGeeAuth(job)
    } catch (error) {
      say('error', `启动 GEE 授权失败：${(error as Error).message}`)
    }
  }

  const cancelGeeAuth = async () => {
    try {
      const job = await api.geeAuthCancel()
      setGeeAuth(job)
    } catch (error) {
      say('error', `取消 GEE 授权失败：${(error as Error).message}`)
    }
  }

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

  const geePane = (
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
                                        onSaved={handleGeeCredSaved} onToast={say} />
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
                                        onSaved={handleGeeCredSaved} onToast={say} />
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

  const detailPane = detailService ? (() => {
    const isGee = detailService.source === 'gee'
    const isGeeVector = isGee && detailService.kind === 'vector'
    const geeLayerCount = detailService.gee?.layers.length ?? 0
    const renderValue = isGeeVector
      ? 'GEE 矢量资产（本地 GeoJSON 快照）'
      : isGee
        ? (geeLayerCount > 0
          ? `GEE 只读瓦片（${geeLayerCount} 个输出图层）`
          : '无瓦片图层 · 点击查看 getInfo 结果树')
        : detailService.source === 'external'
          ? '外部 XYZ 瓦片（只读）'
          : detailService.mode ? (MODE_LABEL[detailService.mode] ?? detailService.mode)
            : detailService.kind === 'vector' || detailService.kind === 'table'
              ? '无（不走栅格渲染）' : '—'
    return (
      <div className="bs-detail" role="dialog" aria-modal="true"
           aria-label={`服务详情：${detailService.name}`}>
        <header className="bs-detail-head">
          <button className="bs-btn bs-detail-back" onClick={() => setDetailServiceId(null)}
                  title="返回服务列表" aria-label="返回服务列表">
            <BackIcon size={14} /><span>返回</span>
          </button>
          <div className="bs-detail-title">
            <span className="bs-detail-kicker">数据服务</span>
            <h1>{detailService.name}</h1>
          </div>
        </header>
        <div className="bs-detail-body">
          <section className="bs-sec">
            <h2 className="bs-sec-title">General</h2>
            <dl className="bs-kv">
              <dt>名称</dt>
              <dd>{detailService.name}</dd>
              <dt>类型</dt>
              <dd>{KIND_LABEL[detailService.kind]}（{detailService.kind}）</dd>
              <dt>来源</dt>
              <dd>
                {isGeeVector
                  ? 'GEE 矢量资产服务 · 发布时冻结的本地 GeoJSON 快照与 getInfo'
                  : isGee
                    ? 'GEE 只读影像服务 · 数据集 ID + 算子链'
                    : detailService.source === 'external' ? '外部服务 · XYZ 模板' : '本地文件'}
              </dd>
              <dt>{isGee ? '数据集 ID' : detailService.source === 'external' ? 'URL 模板' : '真源路径'}</dt>
              <dd>
                <code>{isGee
                  ? (detailService.gee?.dataset_id ?? '—')
                  : detailService.source === 'external'
                    ? (detailService.url ?? '—') : (detailService.path ?? '—')}</code>
              </dd>
              <dt>渲染</dt>
              <dd>{renderValue}</dd>
              <dt>版本</dt>
              <dd>{detailService.kind === 'table' ? '—' : `v${detailService.rev}`}</dd>
              <dt>创建时间</dt>
              <dd>{stamp(detailService.created_at)}</dd>
              <dt>更新时间</dt>
              <dd>{stamp(detailService.updated_at)}</dd>
              <dt>状态</dt>
              <dd className={detailService.stale ? 'is-bad' : ''}>
                {detailService.stale ? '真源不在了' : '正常'}
              </dd>
            </dl>
          </section>
        </div>
        <footer className="bs-detail-foot">
          <span className="bs-detail-hint">
            {detailService.stale
              ? '真源不在了，先重新发布再打开。'
              : `新建一张 2D 地图草稿，并把「${detailService.name}」放进去。`}
          </span>
          <button className="bs-btn is-primary" disabled={detailService.stale}
                  title={detailService.stale ? '真源不在了，无法打开'
                    : detailService.kind === 'table' ? '新建 2D 草稿并把它挂到「图上数据 · 表」'
                      : `新建 2D 地图草稿并加入 ${detailService.name}`}
                  onClick={() => openServiceInMap(detailService)}>
            <MapIcon size={13} /><span>从地图打开</span>
          </button>
        </footer>
      </div>
    )
  })() : null

  const addModal = addOpen ? (
    <div className="bs-modal-mask" onMouseDown={(event) => {
      if (event.target === event.currentTarget && !addBusy) setAddOpen(false)
    }}>
      <form className="bs-modal" role="dialog" aria-modal="true" aria-label="添加服务"
            onSubmit={(event) => { event.preventDefault(); void submitAddService() }}>
        <div className="bs-modal-head">
          <h2>添加服务</h2>
          <button type="button" className="bs-icon-btn" aria-label="关闭"
                  disabled={addBusy} onClick={() => setAddOpen(false)}>
            <XIcon size={14} />
          </button>
        </div>
        <p className="bs-modal-hint">
          粘贴一个 XYZ 瓦片地址模板（包含 <code>{'{z}/{x}/{y}'}</code>），
          建一个只读外部服务，不动本地文件。
        </p>
        <input className="bs-input" autoFocus value={addUrl} spellCheck={false}
               placeholder="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
               aria-label="XYZ 瓦片地址模板"
               onChange={(event) => { setAddUrl(event.target.value); if (addError) setAddError('') }} />
        {addError && <div className="bs-modal-error" role="alert">{addError}</div>}
        <div className="bs-modal-actions">
          <button type="button" className="bs-btn" disabled={addBusy}
                  onClick={() => setAddOpen(false)}>取消</button>
          <button type="submit" className="bs-btn is-primary" disabled={addBusy || !addUrl.trim()}>
            <PlusIcon size={13} /><span>{addBusy ? '正在添加…' : '添加'}</span>
          </button>
        </div>
      </form>
    </div>
  ) : null

  const paneBody = pane === 'start' ? startPane
    : pane === 'new' ? newPane
      : pane === 'open' ? openPane
        : pane === 'services' ? servicesPane
          : pane === 'gee' ? geePane : optionsPane

  const desktop = isDesktopShell()
  return (
    <div className={`bs${desktop ? ' is-desktop' : ''}`}>
      {desktop && (
        <div className="bs-window-bar" onMouseDown={onTitlebarMouseDown}
             onDoubleClick={onTitlebarDoubleClick}>
          <WindowControls />
        </div>
      )}
      <aside className="bs-rail">
        <div className="bs-brand">
          <img className="bs-brand-icon" src="/icon.png" alt="" />
          <span>recgis</span>
        </div>
        <nav className="bs-nav">
          {navItems.map((item) => {
            const Icon = item.icon
            return (
              <button key={item.key} className={`bs-nav-item${pane === item.key ? ' is-on' : ''}`}
                      onClick={() => { setPane(item.key); setDetailServiceId(null) }}>
                <span className="bs-nav-icon"><Icon size={26} /></span>
                <span className="bs-nav-label">{item.label}</span>
              </button>
            )
          })}
        </nav>
        <div className="bs-rail-foot">
          <button className={`bs-nav-item is-small${pane === 'gee' ? ' is-on' : ''}`}
                  title="Google Earth Engine 凭证（可选）"
                  onClick={() => { setPane('gee'); setDetailServiceId(null) }}>
            <span className="bs-nav-icon"><KeyIcon size={18} /></span>
            <span className="bs-nav-label">GEE 凭证</span>
          </button>
          <button className={`bs-nav-item is-small${pane === 'options' ? ' is-on' : ''}`}
                  onClick={() => { setPane('options'); setDetailServiceId(null) }}>
            <span className="bs-nav-icon"><GearIcon size={18} /></span>
            <span className="bs-nav-label">选项</span>
          </button>
        </div>
      </aside>

      <main className={`bs-main${browsing ? ' is-busy' : ''}`}>
        {paneBody}
        {detailPane}
      </main>

      {addModal}

      {notice && (
        <div className={`bs-toast${notice.kind === 'error' ? ' is-error' : ''}`}>{notice.text}</div>
      )}
    </div>
  )
}