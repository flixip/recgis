/** 工具条：工作区里唯一留下的那件"控件"（不进共享页），点哪个算子就展开它的表单。
 *
 * 三种形态（prefs.dockForm）：
 *   float = 浮在地图边上的条（prefs：横贴上下边中间、竖贴左右边中间、收起成角落小方块）；
 *   pane  = 「工具箱」底部窗格：贴地图列下沿占一整条，不浮不压图，表单在块里往上长、地图让位；
 *   right = 「工具箱」右侧窗格：和目录共用右边那一列，底部页签在「工具 | 目录」之间切（抬头归 RightPane）。
 * 整条显不显示由 App 决定（prefs.dockVisible），这里只管"展开还是收着"。
 *
 * 收起/展开有个真的位移：一个空壳（ghost）从旧矩形的尺寸和位置，缩/长到新矩形，
 * 到站之后真按钮才淡进来。只换 DOM 不做这个过渡，看起来就是"啪一下没了"。
 *
 * 面板是一块"窗口"：标题条一行（名字 + 签名 + 收起），一条分隔线，然后是内容。
 * 内容自己滚，标题条不动——否则滚到下面想关都找不着按钮。
 *
 * 表单的规矩（与后端 minigis.tools 一份契约）：
 *   · 每改一个值就 POST 一次 check（260ms 去抖），issues 按字段贴在控件下面：
 *     error 红字、warning 黄字；errors 非空时执行按钮是灰的——"一个不满足就跑不了"。
 *   · 执行不阻塞：提交成作业后按 id 轮询，进度来自 GDAL 的真实百分比流。
 *   · 产物能直接出图：表达式跑完就发布并加进地图（中间那张小预览不要了）。
 */
import {
  useEffect, useLayoutEffect, useRef, useState,
  type ReactElement, type ReactNode, type RefObject,
} from 'react'
import { api } from '../contract/api'
import type {
  ServiceDto, ToolCheckDto, ToolIssueDto, ToolJobDto,
} from '../contract/types'
import {
  ChevronIcon, FormulaIcon, MosaicIcon, SlopeIcon, StackIcon, TerrainIcon, ToolIcon, XIcon,
} from '../view/icons'
import { PathPicker } from './PathPicker'
import type { DockAxis, DockForm, SideX, SideY } from './state/prefs'

/** 一个算子的签名：几样入参、一样出参。类型是有限几种，界面只照签名画。 */
interface OpArg {
  name: string
  type: string
}

interface Operation {
  id: 'cog' | 'mosaic' | 'expression' | 'terrain' | 'slope'
  name: string
  label: string
  brief: string
  /** 图标各不相同：几个算子都长一个样，条上就只剩几个同样的方块 */
  Icon: (props: { size?: number }) => ReactElement
  args: OpArg[]
  out: OpArg
}

const OPERATIONS: Operation[] = [
  {
    id: 'cog',
    name: '转 COG',
    label: '转 COG',
    brief: '重排成云优化布局（平铺 + 压缩 + 内嵌概览）；产物另写一份，不动源。',
    Icon: StackIcon,
    args: [{ name: '源文件', type: '栅格' }, { name: '参数', type: '压缩/块/概览' }],
    out: { name: '云优化栅格', type: '栅格' },
  },
  {
    id: 'mosaic',
    name: '镶嵌',
    label: '镶嵌',
    brief: '多块 COG 拼一张虚拟栅格，出 .mosjson；取瓦片时只读相交的那几块，不落像素。',
    Icon: MosaicIcon,
    args: [{ name: '源', type: '栅格 ×n' }],
    out: { name: '镶嵌描述', type: '.mosjson' },
  },
  {
    id: 'expression',
    name: '波段表达式',
    label: '表达式',
    brief: '读瓦片之后、上色之前算一步 band math（如 NDVI），出单波段连续值，源不动。',
    Icon: FormulaIcon,
    args: [{ name: '数据', type: '栅格' }, { name: '公式', type: '表达式' }],
    out: { name: '渲染参数', type: '渲染' },
  },
  {
    id: 'terrain',
    name: 'DEM 转地形',
    label: 'DEM转地形',
    brief: '单波段 EPSG:4326 DEM 转成自包含 .mgterrain 地形文件；产物另写一份，不动源，也不自动入图。',
    Icon: TerrainIcon,
    args: [{ name: 'DEM', type: 'DEM 栅格' }, { name: '名称', type: '可选' }],
    out: { name: '地形服务', type: '地形' },
  },
  {
    id: 'slope',
    name: '坡度',
    label: '坡度',
    brief: '单波段 DEM 算坡度（度），写成独立 GeoTIFF 并附 turbo 连续色带；产物另写一份，不动源，也不自动入图。',
    Icon: SlopeIcon,
    args: [{ name: 'DEM', type: 'DEM 栅格' }],
    out: { name: '坡度栅格', type: 'GeoTIFF' },
  },
]

/** 走这一趟要多久：太快像闪一下，太慢挡操作 */
const FLY_MS = 280
/** 校验去抖：边打字边发请求太吵，260ms 刚好是"停下来看一眼"的节奏 */
const CHECK_MS = 260
/** 作业轮询间隔：进度是 GDAL 的百分比流，450ms 够细也不至于打满 */
const POLL_MS = 450

const shortName = (path: string) => path.split(/[\\/]/).pop() || path
const folderOf = (path: string) => {
  const cut = Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/'))
  return cut > 0 ? path.slice(0, cut) : ''
}
const stemOf = (name: string) => name.replace(/\.[^.\\/]+$/, '')

interface Props {
  /** float = 浮在地图边上的工具条；pane = 「工具箱」底部窗格（贴地图列下沿占一整条，地图让位）；
   *  right = 「工具箱」右侧窗格（和目录共用右边那一列，底部页签切） */
  form: DockForm
  axis: DockAxis
  x: SideX
  y: SideY
  closed: boolean
  onClosed: (closed: boolean) => void
  /** 窗格形态里点抬头那个叉：把工具箱收起来（「视图 → 窗格 → 工具箱」再叫回来） */
  onHide: () => void
  /** 收起后那个方块画在角队列里（App 那边），这里只借它的矩形演展开/收起那一段位移 */
  cubeRef: RefObject<HTMLButtonElement | null>
  /** 已连接的文件夹：路径选择器里的第二个根（源路径不要求在 catalog 里） */
  roots: string[]
  /** 外面点名要开哪个算子（功能区的「分析」三个按钮）：key 变了就再执行一次，
   *  这样连点同一个按钮也能把它重新打开 */
  want?: { op: string; key: number } | null
  onAddService: (service: ServiceDto) => void
  onRefresh: () => Promise<void>
  notify: (notice: { kind: 'ok' | 'error'; text: string }) => void
}

export function OperationDock(props: Props) {
  const { axis, x, y, closed, onClosed, cubeRef, form } = props
  const [open, setOpen] = useState<string | null>(null)
  const layer = useRef<HTMLDivElement>(null)
  const barRef = useRef<HTMLDivElement>(null)
  /** 浮条这一层（铺满地图舞台）实打实多高。面板限高就按它来：
   *  以前写死 `calc(100vh - 180px)`，舞台顶上还有功能区/页签，矮屏下一展开表单就被上沿裁掉；
   *  改成量出来的可用高度减去"边距 + 条 + 缝"，条多高、舞台多矮都不会顶出舞台。 */
  const [avail, setAvail] = useState(0)
  /** 换形态之前那一帧的矩形，换完拿它当动画起点 */
  const flight = useRef<DOMRect | null>(null)

  const active = OPERATIONS.find((item) => item.id === open) ?? null

  // 外面点名（「分析」页签那三个按钮）：直接切到那一项。整条显不显示在 App 里已经先摆好了
  const want = props.want
  useEffect(() => {
    if (want) setOpen(want.op)
  }, [want])

  const toggle = (next: boolean) => {
    const source = next ? barRef.current : cubeRef.current
    flight.current = source?.getBoundingClientRect() ?? null
    onClosed(next)
  }

  // 形态换了之后 DOM 已经更新，这里量新位置，然后让空壳从旧矩形飞过去
  useLayoutEffect(() => {
    const from = flight.current
    flight.current = null
    const host = layer.current
    const target = closed ? cubeRef.current : barRef.current
    if (!from || !host || !target) return
    const to = target.getBoundingClientRect()
    const base = host.getBoundingClientRect()
    const place = (rect: DOMRect) => ({
      left: `${rect.left - base.left}px`,
      top: `${rect.top - base.top}px`,
      width: `${rect.width}px`,
      height: `${rect.height}px`,
    })
    const ghost = document.createElement('div')
    ghost.className = 'mgis-dock-ghost'
    Object.assign(ghost.style, place(from))
    host.appendChild(ghost)
    const run = ghost.animate([place(from), place(to)], {
      duration: FLY_MS,
      easing: 'cubic-bezier(.32, .72, .24, 1)',
    })
    const drop = () => ghost.remove()
    run.finished.then(drop, drop)
  }, [closed])

  // 浮条这一层铺满舞台：舞台变高变矮（窗口缩放、展示区开合）都跟着重新量
  useLayoutEffect(() => {
    const host = layer.current
    if (form !== 'float' || !host) { setAvail(0); return }
    const measure = () => setAvail(host.clientHeight)
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(host)
    return () => ro.disconnect()
  }, [form])

  // 横条贴上/下边，竖条贴左/右边；面板永远朝地图内侧长
  const place = axis === 'h'
    ? `mgis-dock--h-${y === 'top' ? 'top' : 'bottom'}`
    : `mgis-dock--v-${x}`

  /** 浮条面板能占的最大高度：可用高度 −（横排：上下边距 10 + 条 54 + 缝 8；竖排：上下边距 20）。
   *  再留几像素余量，底边圆角和阴影不被切；太矮了也给 140，别把面板压成一条缝。 */
  const panelMaxH = avail > 0
    ? Math.max(140, avail - (axis === 'h' ? 82 : 20))
    : undefined

  /** 选中某个算子时那块窗口：浮条里挂在条上方，窗格里排在工具条那一行下面——同一份 */
  const panel = active && (
    <div className="mgis-dock-panel" role="dialog" aria-label={active.name}
         style={form === 'float' && panelMaxH ? { maxHeight: `${panelMaxH}px` } : undefined}>
      <div className="mgis-dock-head">
        <span className="mgis-dock-title">{active.name}</span>
        <span className="mgis-dock-sign" title={active.brief}>
          {active.args.map((arg) => arg.type).join(' + ')} → {active.out.type}
        </span>
        <span className="mgis-spacer" />
        <button className="mgis-icon-btn" title="收起面板" aria-label="收起面板"
                onClick={() => setOpen(null)}>
          <XIcon />
        </button>
      </div>
      <div className="mgis-dock-body">
        <p className="mgis-dock-brief">{active.brief}</p>
        {active.id === 'cog' && <CogForm {...props} />}
        {active.id === 'mosaic' && <MosaicForm {...props} />}
        {active.id === 'expression' && <ExpressionForm {...props} />}
        {active.id === 'terrain' && <TerrainForm {...props} />}
        {active.id === 'slope' && <SlopeForm {...props} />}
      </div>
    </div>
  )

  // 窗格的两种摆法共用这一套内容（抬头归外层：底部窗格自己画一行标题，右侧窗格由 RightPane 抬头）：
  //   pane  —— 贴地图列下沿占一整条，选了算子表单排在同一块里往上长，地图让位
  //   right —— 填满右侧窗格的那一页，抬头下先一排算子、表单在下、自己滚
  if (form === 'pane' || form === 'right') {
    const right = form === 'right'
    const bar = OPERATIONS.map((item) => (
      <button key={item.id}
              className={`mgis-dockpane-btn${open === item.id ? ' is-on' : ''}`}
              title={item.name} aria-pressed={open === item.id}
              onClick={() => setOpen(open === item.id ? null : item.id)}>
        <item.Icon size={15} />
        <span>{item.label}</span>
      </button>
    ))
    if (right) {
      return (
        <section className="mgis-dockpane mgis-dockpane--right" aria-label="工具箱">
          <div className="mgis-dockpane-bar" role="toolbar" aria-label="工具条">{bar}</div>
          {panel ?? (
            <div className="mgis-dockpane-empty">
              <ToolIcon size={22} />
              <span>点上面一个算子，表单在这里展开</span>
            </div>
          )}
        </section>
      )
    }
    return (
      <section className="mgis-dockpane" aria-label="工具箱">
        <div className="mgis-dockpane-row">
          <span className="mgis-dockpane-title">
            <ToolIcon size={15} /><b>工具箱</b>
          </span>
          <div className="mgis-dockpane-bar" role="toolbar" aria-label="工具条">{bar}</div>
          <span className="mgis-spacer" />
          <button className="mgis-icon-btn" title="收起工具箱" aria-label="收起工具箱"
                  onClick={props.onHide}>
            <XIcon />
          </button>
        </div>
        {panel}
      </section>
    )
  }

  return (
    <div className="mgis-dock-layer" ref={layer}>
      {/* 收起时这里空着：方块在角队列里，和缩放、目录、图层一起排队 */}
      {!closed && (
        <div className={`mgis-dock ${place} is-${axis}`}>
          {panel}

          <div className="mgis-dock-bar" role="toolbar" aria-label="工具条" ref={barRef}>
            {OPERATIONS.map((item) => (
              <button key={item.id}
                      className={`mgis-dock-btn${open === item.id ? ' is-on' : ''}`}
                      title={item.name} aria-label={item.name}
                      onClick={() => setOpen(open === item.id ? null : item.id)}>
                <item.Icon size={15} />
                <span>{item.label}</span>
              </button>
            ))}
            <span className="mgis-dock-sep" />
            <button className="mgis-dock-mini" title="收起成方块"
                    aria-label="收起成方块" onClick={() => { setOpen(null); toggle(true) }}>
              <ChevronIcon className={axis === 'h' ? 'is-down' : undefined} />
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

/* ------------------------------------------------------------ 校验与作业
 *
 * 这两个 hook 是所有表单共用的脚手架：一个管"值一变就问一次"，一个管"提交后
 * 追着问进度"。表单本身只声明字段与拼参数，不碰请求时序。
 */

interface CheckState {
  check: ToolCheckDto | null
  checking: boolean
}

function useCheck(toolId: string, form: Record<string, unknown>): CheckState {
  const [check, setCheck] = useState<ToolCheckDto | null>(null)
  const [checking, setChecking] = useState(false)
  const key = JSON.stringify(form)

  useEffect(() => {
    let alive = true
    setChecking(true)
    const timer = window.setTimeout(() => {
      api.toolCheck(toolId, form)
        .then((result) => { if (alive) setCheck(result) })
        .catch((cause: Error) => {
          if (!alive) return
          // 校验本身失败（服务挂了）也要让人看见，不要静默把按钮变回可点
          setCheck({
            ok: false,
            errors: [{ field: '', message: cause.message, level: 'error' }],
            warnings: [], detail: {},
          })
        })
        .finally(() => { if (alive) setChecking(false) })
    }, CHECK_MS)
    return () => { alive = false; window.clearTimeout(timer) }
    // form 是每渲染新造的对象，靠 key 判断"内容变了没有"
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [toolId, key])

  return { check, checking }
}

interface RunState {
  job: ToolJobDto | null
  error: string
  busy: boolean
  run: (form: Record<string, unknown>) => Promise<void>
  reset: () => void
}

function useJob(toolId: string): RunState {
  const [job, setJob] = useState<ToolJobDto | null>(null)
  const [error, setError] = useState('')
  const timer = useRef<number | null>(null)

  const stop = () => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current)
      timer.current = null
    }
  }

  const poll = (id: string) => {
    timer.current = window.setTimeout(() => {
      api.toolJob(id)
        .then(({ job: next }) => {
          setJob(next)
          if (next.state === 'queued' || next.state === 'running') poll(id)
        })
        .catch((cause: Error) => setError(cause.message))
    }, POLL_MS)
  }

  useEffect(() => stop, [])

  const run = async (form: Record<string, unknown>) => {
    stop()
    setError('')
    setJob(null)
    try {
      const created = await api.toolRun(toolId, form)
      setJob(created.job)
      poll(created.job.id)
    } catch (cause) {
      setError((cause as Error).message)
    }
  }

  const reset = () => { stop(); setJob(null); setError('') }
  return {
    job, error, run, reset,
    busy: job?.state === 'queued' || job?.state === 'running',
  }
}

function issuesOf(check: ToolCheckDto | null, field: string): ToolIssueDto[] {
  if (!check) return []
  return [...check.errors, ...check.warnings].filter((item) => item.field === field)
}

function issuesLoose(check: ToolCheckDto | null): ToolIssueDto[] {
  if (!check) return []
  return [
    ...check.errors.filter((item) => !item.field),
    ...check.warnings.filter((item) => !item.field),
  ]
}

/** 一个字段：标题、控件、这个字段自己的红/黄字。 */
function Field({ label, issues, children, wide }: {
  label: string
  issues: ToolIssueDto[]
  children: ReactNode
  wide?: boolean
}) {
  return (
    <div className={`mgis-tool-field${wide ? ' is-wide' : ''}`}>
      <span className="mgis-tool-label">{label}</span>
      {children}
      {issues.map((item, index) => (
        <span key={index} className={`mgis-tool-line is-${item.level}`}>{item.message}</span>
      ))}
    </div>
  )
}

function Loose({ issues }: { issues: ToolIssueDto[] }) {
  if (!issues.length) return null
  return (
    <>
      {issues.map((item, index) => (
        <span key={index} className={`mgis-tool-line is-${item.level}`}>{item.message}</span>
      ))}
    </>
  )
}

/** 路径输入：一边能写、一边能选。选走 PathPicker 的自绘文件树，
 *  不用原生 datalist——那条弹层会按最长路径撑开，比面板还宽。 */
function PathField({ value, onChange, roots, ariaLabel, placeholder, kind }: {
  value: string
  onChange: (value: string) => void
  roots: string[]
  ariaLabel: string
  placeholder?: string
  kind?: 'raster' | 'vector'
}) {
  return (
    <PathPicker value={value} onChange={onChange} roots={roots}
                kind={kind ?? 'raster'} ariaLabel={ariaLabel} placeholder={placeholder} />
  )
}

function Progress({ job }: { job: ToolJobDto }) {
  const done = job.state === 'done'
  return (
    <div className={`mgis-tool-progress${done ? ' is-done' : ''}`}>
      <div className="mgis-tool-track">
        <div className="mgis-tool-fill" style={{ width: `${job.percent}%` }} />
      </div>
      <div className="mgis-tool-stage">
        <span>{job.state === 'error' ? '失败' : job.step}</span>
        <span className="mgis-tool-pct">{job.percent}%</span>
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ 转 COG
 *
 * 三段：输入（一个路径）→ 中间参数（驱动那几条）→ 输出（目录 + 文件名）。
 * 目录与文件名留空就走默认（源所在目录 / <stem>_cog.tif），placeholder 把
 * 默认值写出来——用户不填也能看到会落在哪。
 */

const COMPRESSIONS = ['DEFLATE', 'ZSTD', 'LZW', 'NONE', 'JPEG', 'WEBP', 'LERC']
const PREDICTORS = ['NO', 'YES', 'STANDARD', 'FLOATING_POINT']
const RESAMPLINGS = ['AVERAGE', 'NEAREST', 'MODE', 'BILINEAR', 'CUBIC', 'LANCZOS']
const BLOCKSIZES = [256, 512, 1024, 2048]
const OVERVIEW_COUNTS = [0, 3, 4, 5, 6, 7, 8]

interface CogResult {
  source: string
  target: string
  dir: string
  name: string
  created: boolean
  was_cog: boolean
  size: number
  shape: number[]
  bands: number
  overviews: number[]
  is_cog: boolean
  compress: string
  blocksize: number
}

function CogForm({ roots, onAddService, onRefresh, notify }: FormProps) {
  const [source, setSource] = useState('')
  const [destDir, setDestDir] = useState('')
  const [filename, setFilename] = useState('')
  const [compress, setCompress] = useState('DEFLATE')
  const [blocksize, setBlocksize] = useState(512)
  const [predictor, setPredictor] = useState('NO')
  const [level, setLevel] = useState(0)
  const [resampling, setResampling] = useState('AVERAGE')
  const [overviews, setOverviews] = useState(0)
  const [overwrite, setOverwrite] = useState(false)
  const [serviceName, setServiceName] = useState('')
  const [published, setPublished] = useState<ServiceDto | null>(null)
  const [publishing, setPublishing] = useState(false)

  const form = {
    source, dest_dir: destDir, filename, compress, blocksize, predictor, level,
    overview_resampling: resampling, overview_count: overviews,
    num_threads: 'ALL_CPUS', overwrite,
  }
  const { check, checking } = useCheck('cog', form)
  const { job, error, busy, run, reset } = useJob('cog')
  const done = job?.state === 'done' ? (job.result as unknown as CogResult) : null
  const blocked = (check?.errors.length ?? 1) > 0

  const exec = () => { setPublished(null); void run(form) }

  // 产物落在源旁边：跑完自己刷一遍目录，用户不用再点一次「刷新目录」才看得见
  const doneId = job?.state === 'done' ? job.id : ''
  useEffect(() => {
    if (!doneId) return
    void onRefresh()
    // onRefresh 每次渲染都是新函数，只认作业 id
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doneId])

  const publish = async () => {
    if (!done) return
    setPublishing(true)
    try {
      const service = await api.publish(done.target, null, serviceName.trim() || done.name)
      setPublished(service)
      onAddService(service)
      notify({ kind: 'ok', text: `已发布服务：${service.name}` })
    } catch (cause) {
      notify({ kind: 'error', text: (cause as Error).message })
    } finally {
      setPublishing(false)
    }
  }

  const sourceDir = source ? folderOf(source) : ''
  const defaultName = source ? `${stemOf(shortName(source))}_cog.tif` : ''

  return (
    <div className="mgis-tool-form">
      <Field label="源文件" issues={issuesOf(check, 'source')} wide>
        <PathField value={source} onChange={(value) => { setSource(value); reset(); setPublished(null) }}
                   roots={roots} ariaLabel="源栅格"
                   placeholder="写一个栅格路径，或点右边选" />
      </Field>

      <div className="mgis-tool-grid">
        <Field label="压缩" issues={issuesOf(check, 'compress')}>
          <select className="mgis-tool-input" value={compress} aria-label="压缩"
                  onChange={(event) => setCompress(event.target.value)}>
            {COMPRESSIONS.map((item) => <option key={item} value={item}>{item}</option>)}
          </select>
        </Field>
        <Field label="块大小" issues={issuesOf(check, 'blocksize')}>
          <select className="mgis-tool-input" value={blocksize} aria-label="块大小"
                  onChange={(event) => setBlocksize(Number(event.target.value))}>
            {BLOCKSIZES.map((item) => <option key={item} value={item}>{item}</option>)}
          </select>
        </Field>
        <Field label="概览重采样" issues={issuesOf(check, 'overview_resampling')}>
          <select className="mgis-tool-input" value={resampling} aria-label="概览重采样"
                  onChange={(event) => setResampling(event.target.value)}>
            {RESAMPLINGS.map((item) => <option key={item} value={item}>{item}</option>)}
          </select>
        </Field>
        <Field label="概览层数" issues={issuesOf(check, 'overview_count')}>
          <select className="mgis-tool-input" value={overviews} aria-label="概览层数"
                  onChange={(event) => setOverviews(Number(event.target.value))}>
            {OVERVIEW_COUNTS.map((item) => (
              <option key={item} value={item}>{item || '自动'}</option>
            ))}
          </select>
        </Field>
        <Field label="预测器" issues={issuesOf(check, 'predictor')}>
          <select className="mgis-tool-input" value={predictor} aria-label="预测器"
                  onChange={(event) => setPredictor(event.target.value)}>
            {PREDICTORS.map((item) => <option key={item} value={item}>{item}</option>)}
          </select>
        </Field>
        <Field label="压缩级别" issues={issuesOf(check, 'level')}>
          <input className="mgis-tool-input" type="number" min={0} max={22} value={level}
                 aria-label="压缩级别"
                 onChange={(event) => setLevel(Number(event.target.value) || 0)} />
        </Field>
      </div>

      <Field label="输出目录" issues={issuesOf(check, 'dest_dir')} wide>
        <input className="mgis-tool-input" value={destDir} spellCheck={false} aria-label="输出目录"
               placeholder={sourceDir ? `默认：${sourceDir}` : '默认：源文件所在目录'}
               onChange={(event) => setDestDir(event.target.value)} />
      </Field>
      <Field label="文件名" issues={issuesOf(check, 'filename')} wide>
        <input className="mgis-tool-input" value={filename} spellCheck={false} aria-label="文件名"
               placeholder={defaultName ? `默认：${defaultName}` : '默认：<原名>_cog.tif'}
               onChange={(event) => setFilename(event.target.value)} />
      </Field>
      <Field label="服务名" issues={[]} wide>
        <input className="mgis-tool-input" value={serviceName} spellCheck={false} aria-label="服务名"
               placeholder={defaultName ? `可选，默认：${defaultName}` : '可选，默认用产物文件名'}
               onChange={(event) => setServiceName(event.target.value)} />
      </Field>
      <label className="mgis-tool-check">
        <input type="checkbox" checked={overwrite}
               onChange={(event) => setOverwrite(event.target.checked)} />
        <span>覆盖已存在的目标</span>
        {issuesOf(check, 'overwrite').map((item, index) => (
          <em key={index} className={`mgis-tool-line is-${item.level}`}>{item.message}</em>
        ))}
      </label>

      <div className="mgis-tool-actions">
        <button className="mgis-tool-go" disabled={blocked || busy || checking} onClick={exec}>
          {busy ? '正在重排…' : '转成 COG'}
        </button>
        <span className="mgis-tool-hint">产物另写一份，不覆盖源</span>
      </div>

      {error && <span className="mgis-tool-line is-error">{error}</span>}
      {job && <Progress job={job} />}
      {job?.state === 'error' && <span className="mgis-tool-line is-error">{job.error}</span>}

      {done && (
        <div className="mgis-tool-result">
          <div className="mgis-tool-result-head">
            <span className="mgis-tool-name">{done.name}</span>
            <span className="mgis-tool-chip">{done.created ? '已生成' : '已存在'}</span>
            <span className="mgis-tool-meta">
              {(done.size / 1048576).toFixed(2)} MB · {done.bands} 波段
              {done.overviews.length ? ` · 概览 ${done.overviews.join('/')}` : ''}
            </span>
          </div>
          <div className="mgis-tool-actions">
            <span className="mgis-tool-hint">要发布成服务吗？</span>
            <button className="mgis-tool-link" disabled={publishing || !!published} onClick={publish}>
              {published ? '已发布' : publishing ? '正在发布…' : '发布为服务'}
            </button>
            <button className="mgis-tool-link" onClick={() => { void onRefresh() }}>刷新目录</button>
          </div>
          {published && (
            <span className="mgis-tool-meta">已加入地图：{published.name}</span>
          )}
        </div>
      )}
      <Loose issues={issuesLoose(check)} />
    </div>
  )
}

/* ------------------------------------------------------------------ 镶嵌
 *
 * 源是"下拉加一块、清单里出现一块"：清单就是真参数，加进来立刻校一遍
 * （不是 COG、跨目录、波段不一致都会当场变红，不用等按执行）。
 */

interface MosaicResult {
  path: string
  name: string
  count: number
  tiles: number
  minzoom: number
  maxzoom: number
}

function MosaicForm({ roots, onAddService, onRefresh, notify }: FormProps) {
  const [picked, setPicked] = useState<string[]>([])
  const [choose, setChoose] = useState('')
  const [dest, setDest] = useState('')
  const [name, setName] = useState('')
  const [serviceName, setServiceName] = useState('')
  const [overwrite, setOverwrite] = useState(false)
  const [joined, setJoined] = useState(false)
  const [working, setWorking] = useState(false)

  const form = { paths: picked, dest, name, maxzoom: 22, overwrite }
  const { check, checking } = useCheck('mosaic', form)
  const { job, error, busy, run, reset } = useJob('mosaic')
  const done = job?.state === 'done' ? (job.result as unknown as MosaicResult) : null
  const blocked = (check?.errors.length ?? 1) > 0

  const add = () => {
    if (!choose || picked.includes(choose)) return
    setPicked((current) => [...current, choose])
    setJoined(false)
  }
  const drop = (path: string) => {
    setPicked((current) => current.filter((item) => item !== path))
    setJoined(false)
    reset()
  }

  // 结果的默认名：<源所在目录名>.mosjson
  const defaultName = picked.length
    ? `${folderOf(picked[0]).split(/[\\/]/).filter(Boolean).pop() || 'mosaic'}.mosjson`
    : ''

  const join = async () => {
    if (!done) return
    setWorking(true)
    try {
      const service = await api.publish(done.path, null, serviceName.trim() || done.name)
      onAddService(service)
      setJoined(true)
      void onRefresh()          // 新写的 .mosjson 顺手在目录里亮出来
    } catch (cause) {
      notify({ kind: 'error', text: (cause as Error).message })
    } finally {
      setWorking(false)
    }
  }

  return (
    <div className="mgis-tool-form">
      <Field label="加入源" issues={issuesOf(check, 'paths')} wide>
        <div className="mgis-tool-row">
          <PathField value={choose} onChange={setChoose} roots={roots}
                     ariaLabel="候选源" placeholder="选一块 COG，再点加入" />
          <button className="mgis-tool-go is-small" disabled={!choose} onClick={add}>加入</button>
        </div>
      </Field>

      {picked.length ? (
        <ul className="mgis-tool-list" aria-label="已加入的源">
          {picked.map((path) => (
            <li key={path} className="mgis-tool-item">
              <span className="mgis-tool-name" title={path}>{shortName(path)}</span>
              <button className="mgis-tool-x" title="移出清单" aria-label={`移出 ${shortName(path)}`}
                      onClick={() => drop(path)}><XIcon size={11} /></button>
            </li>
          ))}
        </ul>
      ) : (
        <div className="mgis-tool-empty">清单还空着：至少加入两块 COG</div>
      )}

      <Field label="输出名" issues={issuesOf(check, 'dest')} wide>
        <input className="mgis-tool-input" value={dest} spellCheck={false} aria-label="输出索引"
               placeholder={defaultName ? `默认：${defaultName}` : '默认：<目录名>.mosjson'}
               onChange={(event) => setDest(event.target.value)} />
      </Field>
      <Field label="服务名" issues={[]} wide>
        <input className="mgis-tool-input" value={serviceName} spellCheck={false} aria-label="服务名"
               placeholder={defaultName ? `可选，默认：${defaultName}` : '可选，默认用索引文件名'}
               onChange={(event) => setServiceName(event.target.value)} />
      </Field>
      <label className="mgis-tool-check">
        <input type="checkbox" checked={overwrite}
               onChange={(event) => setOverwrite(event.target.checked)} />
        <span>覆盖已存在的索引</span>
        {issuesOf(check, 'overwrite').map((item, index) => (
          <em key={index} className={`mgis-tool-line is-${item.level}`}>{item.message}</em>
        ))}
      </label>

      <div className="mgis-tool-actions">
        <button className="mgis-tool-go" disabled={blocked || busy || checking} onClick={() => void run(form)}>
          {busy ? '正在建索引…' : `拼成虚拟栅格（${picked.length}）`}
        </button>
        <span className="mgis-tool-hint">源要在同一个文件夹里</span>
      </div>

      {error && <span className="mgis-tool-line is-error">{error}</span>}
      {job && <Progress job={job} />}
      {job?.state === 'error' && <span className="mgis-tool-line is-error">{job.error}</span>}

      {done && (
        <div className="mgis-tool-result">
          <div className="mgis-tool-result-head">
            <span className="mgis-tool-name">{done.name}</span>
            <span className="mgis-tool-chip">{done.count} 块</span>
            <span className="mgis-tool-meta">{done.tiles} 个索引 · z{done.minzoom}–{done.maxzoom}</span>
          </div>
          <div className="mgis-tool-actions">
            <button className="mgis-tool-link" disabled={working || joined} onClick={join}>
              {joined ? '已发布' : working ? '正在发布…' : '发布并加入地图'}
            </button>
            <span className="mgis-tool-hint">发布后服务列表里就能看到它</span>
          </div>
        </div>
      )}
      <Loose issues={issuesLoose(check)} />
    </div>
  )
}

/* -------------------------------------------------------------- 波段表达式
 *
 * 源 + 公式 + 色带。波段清单从校验的 detail 里来（序号与描述），点一下插进
 * 公式——不用记 Sentinel 的 b4 是红还是近红外。
 *
 * 一次点击就走到底：算完（p2/p98 + 渲染档）立刻发布成服务并加进地图。
 * 中间那张小预览已经去掉——"试算看一眼再发布"是两步，用户要的是点一下就用上。
 * 它不落任何文件，产出的是一份渲染参数，所以按钮叫「发布」不叫「出图」。
 */

const RAMPS = ['rdylgn', 'spectral', 'viridis', 'magma', 'terrain', 'gray']

interface ExpressionResult {
  path: string
  formula: string
  bands: number
  indexes: number[]
  span: ([number, number] | null)[]
  config: Record<string, unknown>
  legend: { kind: string }
  preview: string
}

function ExpressionForm({ roots, onAddService, notify }: FormProps) {
  const [path, setPath] = useState('')
  const [formula, setFormula] = useState('(b4-b3)/(b4+b3)')
  const [ramp, setRamp] = useState('rdylgn')
  const [serviceName, setServiceName] = useState('')
  const [published, setPublished] = useState<ServiceDto | null>(null)
  const [publishing, setPublishing] = useState(false)

  const form = { path, formula, ramp }
  const { check, checking } = useCheck('expression', form)
  const { job, error, busy, run, reset } = useJob('expression')
  const done = job?.state === 'done' ? (job.result as unknown as ExpressionResult) : null
  const blocked = (check?.errors.length ?? 1) > 0
  const bands = Number((check?.detail.bands as number | undefined) ?? 0)
  const names = (check?.detail.names as (string | null)[] | undefined) ?? []

  const insert = (token: string) => setFormula((current) => current + token)

  const publish = async (result: ExpressionResult) => {
    setPublishing(true)
    try {
      const service = await api.publish(result.path, result.config,
        serviceName.trim() || `表达式 ${shortName(result.path)}`)
      setPublished(service)
      onAddService(service)
      notify({ kind: 'ok', text: `已发布：${service.name}` })
    } catch (cause) {
      notify({ kind: 'error', text: (cause as Error).message })
    } finally {
      setPublishing(false)
    }
  }

  // 作业一交差就自己发布：用 id 当触发键，重渲染不会重复发
  const finishedId = job?.state === 'done' ? job.id : ''
  useEffect(() => {
    if (!finishedId) return
    const result = job?.result as unknown as ExpressionResult | undefined
    if (!result || published) return
    void publish(result)
    // publish 每次渲染都是新函数，靠 finishedId + published 两把锁
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [finishedId, published])

  /** 改任何一项都作废上一次的结果：不然图上是旧公式，表单是新公式 */
  const touch = () => { reset(); setPublished(null) }

  return (
    <div className="mgis-tool-form">
      <Field label="数据" issues={issuesOf(check, 'path')} wide>
        <PathField value={path} onChange={(value) => { setPath(value); touch() }}
                   roots={roots} ariaLabel="表达式数据"
                   placeholder="写一个栅格路径，或点右边选" />
      </Field>

      <Field label="公式" issues={issuesOf(check, 'formula')} wide>
        <input className="mgis-tool-input is-mono" value={formula} spellCheck={false}
               aria-label="波段表达式"
               onChange={(event) => { setFormula(event.target.value); touch() }} />
        {bands > 0 && (
          <div className="mgis-tool-chips">
            {Array.from({ length: Math.min(bands, 12) }, (_, index) => index + 1).map((index) => (
              <button key={index} className="mgis-tool-chip is-btn" type="button"
                      title={names[index - 1] ?? `波段 ${index}`}
                      onClick={() => insert(`b${index}`)}>
                b{index}{names[index - 1] ? ` ${names[index - 1]}` : ''}
              </button>
            ))}
          </div>
        )}
      </Field>

      <div className="mgis-tool-grid">
        <Field label="色带" issues={issuesOf(check, 'ramp')}>
          <select className="mgis-tool-input" value={ramp} aria-label="色带"
                  onChange={(event) => { setRamp(event.target.value); touch() }}>
            {RAMPS.map((item) => <option key={item} value={item}>{item}</option>)}
          </select>
        </Field>
        <Field label="服务名" issues={[]}>
          <input className="mgis-tool-input" value={serviceName} spellCheck={false}
                 aria-label="服务名"
                 placeholder={path ? `可选，默认：表达式 ${shortName(path)}` : '可选，默认：表达式 <文件名>'}
                 onChange={(event) => setServiceName(event.target.value)} />
        </Field>
      </div>

      <div className="mgis-tool-actions">
        <button className="mgis-tool-go" disabled={blocked || busy || checking}
                onClick={() => { setPublished(null); void run(form) }}>
          {busy ? '正在发布…' : '发布'}
        </button>
        <span className="mgis-tool-hint">不落文件：只把渲染参数存成服务，发布完直接进服务列表和地图；一段出连续值，三段用分号出 RGB</span>
      </div>

      {error && <span className="mgis-tool-line is-error">{error}</span>}
      {job && <Progress job={job} />}
      {job?.state === 'error' && <span className="mgis-tool-line is-error">{job.error}</span>}

      {done && (
        <div className="mgis-tool-result">
          <div className="mgis-tool-result-head">
            <span className="mgis-tool-name">{published?.name ?? shortName(done.path)}</span>
            <span className="mgis-tool-chip is-out">
              p2/p98 {done.span.filter(Boolean)
                .map((item) => item!.map((value) => +value.toFixed(3)).join('~'))
                .join(' / ') || '—'}
            </span>
          </div>
          <span className="mgis-tool-meta">
            引用 b{done.indexes.join(', b')}
            {publishing ? ' · 正在发布…' : published ? ` · 已加入地图（v${published.rev}）` : ''}
          </span>
        </div>
      )}
      <Loose issues={issuesLoose(check)} />
    </div>
  )
}

/* -------------------------------------------------------------- DEM 转地形
 *
 * 第四个注册工具（后端 minigis/tools/terrain.py）：DEM 路径 → 自包含 .mgterrain。
 * 作业跑完自动发布成地形服务，但**不**调用 onAddService——不偷偷把地形绑进当前地图；
 * 发布完刷新服务列表，用户到「目录 → 服务」点地形服务加入三维地图，它就是地形。
 */

interface TerrainCheckDetail {
  bounds?: [[number, number], [number, number]]
  elevation?: { min: number; max: number }
  width?: number
  height?: number
  maxzoom?: number
}

interface TerrainResult extends TerrainCheckDetail {
  source: string
  target: string
  dir: string
  file: string
  name: string
  size: number
  width: number
  height: number
  maxzoom: number
  bounds: [[number, number], [number, number]]
  elevation: { min: number; max: number }
}

function terrainBoundsText(bounds: TerrainCheckDetail['bounds']): string {
  if (!bounds) return '—'
  const [[south, west], [north, east]] = bounds
  return `${west.toFixed(4)}, ${south.toFixed(4)} → ${east.toFixed(4)}, ${north.toFixed(4)}`
}

function terrainSize(bytes: number): string {
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`
}

function TerrainForm({ roots, onRefresh, notify }: FormProps) {
  const [path, setPath] = useState('')
  const [name, setName] = useState('')
  const [published, setPublished] = useState<ServiceDto | null>(null)
  const [publishing, setPublishing] = useState(false)
  const [publishError, setPublishError] = useState('')

  const form = { path, name }
  const { check, checking } = useCheck('terrain', form)
  const { job, error, busy, run, reset } = useJob('terrain')
  const done = job?.state === 'done' ? (job.result as unknown as TerrainResult) : null
  const blocked = (check?.errors.length ?? 1) > 0
  const detail = (check?.detail ?? {}) as TerrainCheckDetail
  const width = Number(detail.width ?? 0)
  const height = Number(detail.height ?? 0)
  const maxzoom = Number(detail.maxzoom ?? 0)
  const defaultName = path ? `${stemOf(shortName(path))} 地形` : ''

  /** 改源就作废上一次结果与发布状态，避免图/面板还挂着上一份 DEM */
  const touch = () => {
    reset()
    setPublished(null)
    setPublishError('')
  }

  const publish = async (result: TerrainResult) => {
    setPublishing(true)
    setPublishError('')
    try {
      const service = await api.publish(result.target, null, name.trim() || result.name)
      setPublished(service)
      notify({
        kind: 'ok',
        text: `已生成地形服务「${service.name}」：到「目录 → 服务」点它加入三维地图，就是地形`,
      })
      void onRefresh()
    } catch (cause) {
      setPublishError((cause as Error).message)
      notify({ kind: 'error', text: (cause as Error).message })
    } finally {
      setPublishing(false)
    }
  }

  // 作业交差后自动发布成地形服务（不自动加入当前地图）
  const finishedId = job?.state === 'done' ? job.id : ''
  useEffect(() => {
    if (!finishedId) return
    const result = job?.result as unknown as TerrainResult | undefined
    if (!result || published || publishing) return
    void publish(result)
    // publish 每次渲染都是新函数，靠 finishedId + published 两把锁
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [finishedId, published])

  return (
    <div className="mgis-tool-form">
      <Field label="DEM 文件" issues={issuesOf(check, 'path')} wide>
        <PathField value={path} onChange={(value) => { setPath(value); touch() }}
                   roots={roots} ariaLabel="DEM 栅格"
                   placeholder="写一个 DEM 栅格路径，或点右边选" />
      </Field>

      {width > 0 && height > 0 && detail.bounds && (
        <div className="mgis-tool-result mgis-terrain-meta" aria-label="DEM 信息">
          <div><em>范围</em><span>{terrainBoundsText(detail.bounds)}</span></div>
          <div>
            <em>高程</em>
            <span>
              {detail.elevation
                ? `${Math.round(detail.elevation.min)} ~ ${Math.round(detail.elevation.max)} m`
                : '—'}
            </span>
          </div>
          <div>
            <em>格网</em>
            <span>{width} × {height}{maxzoom ? ` · 最大 z${maxzoom}` : ''}</span>
          </div>
        </div>
      )}

      <Field label="服务名" issues={[]} wide>
        <input className="mgis-tool-input" value={name} spellCheck={false} aria-label="服务名"
               disabled={busy || publishing || !!published}
               placeholder={defaultName ? `可选，默认：${defaultName}` : '可选，默认：<文件名> 地形'}
               onChange={(event) => setName(event.target.value)} />
      </Field>

      <div className="mgis-tool-actions">
        <button className="mgis-tool-go" disabled={blocked || busy || publishing || checking}
                onClick={() => { setPublished(null); setPublishError(''); void run(form) }}>
          {busy ? '正在生成地形…' : publishing ? '正在发布地形服务…' : '生成地形并发布'}
        </button>
        <span className="mgis-tool-hint">
          生成独立 .mgterrain 地形文件，不自动加入当前地图；发布后在「目录 → 服务」点它加入三维地图
        </span>
      </div>

      {error && <span className="mgis-tool-line is-error">{error}</span>}
      {job && <Progress job={job} />}
      {job?.state === 'error' && <span className="mgis-tool-line is-error">{job.error}</span>}

      {done && (
        <div className="mgis-tool-result">
          <div className="mgis-tool-result-head">
            <span className="mgis-tool-name">{published?.name ?? done.name}</span>
            <span className="mgis-tool-chip is-out">{terrainSize(done.size)}</span>
          </div>
          <span className="mgis-tool-meta">
            {done.width} × {done.height} · 最大 z{done.maxzoom} · 独立 .mgterrain（不依赖原 DEM）
            {publishing
              ? ' · 正在发布…'
              : published
                ? ` · 已发布服务「${published.name}」：到「目录 → 服务」点它加入三维地图`
                : ''}
          </span>
          {publishError && (
            <div className="mgis-tool-actions">
              <span className="mgis-tool-line is-error">{publishError}</span>
              <button className="mgis-tool-link" disabled={publishing}
                      onClick={() => void publish(done)}>重试发布</button>
            </div>
          )}
        </div>
      )}
      <Loose issues={issuesLoose(check)} />
    </div>
  )
}

/* ------------------------------------------------------------------ 坡度
 *
 * 第五个注册工具（后端 minigis/tools/slope.py）：DEM → 独立坡度 GeoTIFF。
 * 作业跑完自动发布成栅格服务（带上后端给的 turbo 连续色带），但不调用
 * onAddService——不偷偷改相机把当前图缩到整幅范围；用户到「目录 → 服务」
 * 点它入图，再到服务可视化里随心情换色带。
 */

interface SlopeCheckDetail extends TerrainCheckDetail {
  crs?: string
  dtype?: string
  pixels?: number
  valid_ratio?: number
}

interface SlopeResult extends SlopeCheckDetail {
  source: string
  target: string
  dir: string
  file: string
  name: string
  size: number
  width: number
  height: number
  crs: string
  unit: string
  method: string
  slope: { min: number; max: number; mean: number; p2: number; p50: number; p98: number }
  render: Record<string, unknown>
}

function SlopeForm({ roots, onRefresh, notify }: FormProps) {
  const [path, setPath] = useState('')
  const [destDir, setDestDir] = useState('')
  const [filename, setFilename] = useState('')
  const [name, setName] = useState('')
  const [overwrite, setOverwrite] = useState(false)
  const [published, setPublished] = useState<ServiceDto | null>(null)
  const [publishing, setPublishing] = useState(false)
  const [publishError, setPublishError] = useState('')

  const form = { path, dest_dir: destDir, filename, name, overwrite }
  const { check, checking } = useCheck('slope', form)
  const { job, error, busy, run, reset } = useJob('slope')
  const done = job?.state === 'done' ? (job.result as unknown as SlopeResult) : null
  const blocked = (check?.errors.length ?? 1) > 0
  const detail = (check?.detail ?? {}) as SlopeCheckDetail
  const width = Number(detail.width ?? 0)
  const height = Number(detail.height ?? 0)
  const sourceDir = path ? folderOf(path) : ''
  const stem = path ? stemOf(shortName(path)) : ''
  const defaultFile = stem ? `${stem}_slope.tif` : ''
  const defaultName = stem ? `${stem} 坡度` : ''
  const disabled = busy || publishing || !!published

  const touch = () => {
    reset()
    setPublished(null)
    setPublishError('')
  }

  const publish = async (result: SlopeResult) => {
    setPublishing(true)
    setPublishError('')
    try {
      const service = await api.publish(result.target, result.render, name.trim() || result.name)
      setPublished(service)
      notify({
        kind: 'ok',
        text: `已发布坡度服务「${service.name}」：到「目录 → 服务」点它加入地图，在服务可视化里调色带`,
      })
      void onRefresh()
    } catch (cause) {
      setPublishError((cause as Error).message)
      notify({ kind: 'error', text: (cause as Error).message })
    } finally {
      setPublishing(false)
    }
  }

  // 作业交差后自动发布（不自动加入当前地图）
  const finishedId = job?.state === 'done' ? job.id : ''
  useEffect(() => {
    if (!finishedId) return
    const result = job?.result as unknown as SlopeResult | undefined
    if (!result || published || publishing) return
    void publish(result)
    // publish 每次渲染都是新函数，靠 finishedId + published 两把锁
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [finishedId, published])

  return (
    <div className="mgis-tool-form">
      <Field label="DEM 文件" issues={issuesOf(check, 'path')} wide>
        <PathField value={path} onChange={(value) => { setPath(value); touch() }}
                   roots={roots} ariaLabel="坡度 DEM 栅格"
                   placeholder="写一个 DEM 栅格路径，或点右边选" />
      </Field>

      {width > 0 && height > 0 && detail.bounds && (
        <div className="mgis-tool-result mgis-terrain-meta" aria-label="DEM 信息">
          <div><em>范围</em><span>{terrainBoundsText(detail.bounds)}</span></div>
          <div>
            <em>高程</em>
            <span>
              {detail.elevation
                ? `${Math.round(detail.elevation.min)} ~ ${Math.round(detail.elevation.max)} m`
                : '—'}
            </span>
          </div>
          <div>
            <em>格网</em>
            <span>{width} × {height}{detail.crs ? ` · ${detail.crs}` : ''}</span>
          </div>
        </div>
      )}

      <Field label="输出目录" issues={issuesOf(check, 'dest_dir')} wide>
        <input className="mgis-tool-input" value={destDir} spellCheck={false} aria-label="输出目录"
               disabled={disabled}
               placeholder={sourceDir ? `默认：${sourceDir}` : '默认：源文件所在目录'}
               onChange={(event) => { setDestDir(event.target.value); touch() }} />
      </Field>
      <Field label="文件名" issues={issuesOf(check, 'filename')} wide>
        <input className="mgis-tool-input" value={filename} spellCheck={false} aria-label="文件名"
               disabled={disabled}
               placeholder={defaultFile ? `默认：${defaultFile}` : '默认：<原名>_slope.tif'}
               onChange={(event) => { setFilename(event.target.value); touch() }} />
      </Field>
      <Field label="服务名" issues={[]} wide>
        <input className="mgis-tool-input" value={name} spellCheck={false} aria-label="服务名"
               disabled={disabled}
               placeholder={defaultName ? `可选，默认：${defaultName}` : '可选，默认：<文件名> 坡度'}
               onChange={(event) => setName(event.target.value)} />
      </Field>
      <label className="mgis-tool-check">
        <input type="checkbox" checked={overwrite} disabled={disabled}
               onChange={(event) => { setOverwrite(event.target.checked); setPublished(null) }} />
        <span>覆盖已存在的目标</span>
        {issuesOf(check, 'overwrite').map((item, index) => (
          <em key={index} className={`mgis-tool-line is-${item.level}`}>{item.message}</em>
        ))}
      </label>

      <div className="mgis-tool-actions">
        <button className="mgis-tool-go" disabled={blocked || busy || publishing || checking}
                onClick={() => { setPublished(null); setPublishError(''); void run(form) }}>
          {busy ? '正在计算坡度…' : publishing ? '正在发布坡度服务…' : '计算坡度并发布'}
        </button>
        <span className="mgis-tool-hint">
          输出带 nodata 的坡度 GeoTIFF（度），另写一份不动源；发布后在「目录 → 服务」点它加入地图，再在服务可视化里换色带
        </span>
      </div>

      {error && <span className="mgis-tool-line is-error">{error}</span>}
      {job && <Progress job={job} />}
      {job?.state === 'error' && <span className="mgis-tool-line is-error">{job.error}</span>}

      {done && (
        <div className="mgis-tool-result">
          <div className="mgis-tool-result-head">
            <span className="mgis-tool-name">{published?.name ?? done.name}</span>
            <span className="mgis-tool-chip is-out">
              坡度均值 {done.slope.mean.toFixed(1)}°
            </span>
          </div>
          <span className="mgis-tool-meta">
            {done.width} × {done.height} · {done.slope.min.toFixed(1)}°–{done.slope.max.toFixed(1)}° · {terrainSize(done.size)}
            {publishing
              ? ' · 正在发布…'
              : published
                ? ` · 已发布服务「${published.name}」：到「目录 → 服务」点它加入地图`
                : ''}
          </span>
          {publishError && (
            <div className="mgis-tool-actions">
              <span className="mgis-tool-line is-error">{publishError}</span>
              <button className="mgis-tool-link" disabled={publishing}
                      onClick={() => void publish(done)}>重试发布</button>
            </div>
          )}
        </div>
      )}
      <Loose issues={issuesLoose(check)} />
    </div>
  )
}

interface FormProps {
  roots: string[]
  onAddService: (service: ServiceDto) => void
  onRefresh: () => Promise<void>
  notify: (notice: { kind: 'ok' | 'error'; text: string }) => void
}
