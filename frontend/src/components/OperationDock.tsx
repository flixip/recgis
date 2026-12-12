/** 工具条：浮在地图上的工具条，点哪个算子就展开它的小面板。
 *
 * 三种样子（prefs）：横条贴上/下边中间、竖条贴左/右边中间、收起成角落一个小方块。
 * 整条显不显示由 App 决定（prefs.dockVisible），这里只管"展开还是收着"。
 *
 * 收起/展开有个真的位移：一个空壳（ghost）从旧矩形的尺寸和位置，缩/长到新矩形，
 * 到站之后真按钮才淡进来。只换 DOM 不做这个过渡，看起来就是"啪一下没了"。
 *
 * 为什么不放侧栏：算子只会越加越多，塞进侧栏要么滚一长条、要么挤成图标墙；
 * 而且算子是"就地试一下"的轻动作，贴着地图更顺手。
 *
 * 每个算子有固定的入参类型和出参类型（OPERATIONS），面板照签名长出来。
 * 面板里的表单就是签名的落地：选源、填公式、按执行；结果区照 out 的类型显示
 * ——镶嵌/表达式能直接「加入地图」，转 COG 的产物在目录里（刷新后可见）。
 */
import { useLayoutEffect, useRef, useState, type ReactElement, type RefObject } from 'react'
import { api } from '../contract/api'
import type { ConversionDto, ExpressionDto, MosaicDto, ResourceDto, ServiceDto } from '../contract/types'
import { ChevronIcon, FormulaIcon, MosaicIcon, StackIcon, XIcon } from '../icons'
import type { DockAxis, SideX, SideY } from '../state/prefs'

/** 一个算子的签名：几样入参、一样出参。类型是有限几种，界面只照签名画。 */
interface OpArg {
  name: string
  type: string
}

interface Operation {
  id: string
  name: string
  label: string
  brief: string
  /** 图标各不相同：三个算子都长一个样，条上就只剩三个同样的方块 */
  Icon: (props: { size?: number }) => ReactElement
  args: OpArg[]
  out: OpArg
}

const OPERATIONS: Operation[] = [
  {
    id: 'mosaic',
    name: '镶嵌',
    label: '镶嵌',
    brief: '多个 COG 拼成一张虚拟栅格，出 .mosjson；取瓦片时按 quadkey 只读相交的那几块，不落像素。',
    Icon: MosaicIcon,
    args: [{ name: '源栅格', type: '栅格 ×n' }],
    out: { name: '镶嵌描述', type: '.mosjson' },
  },
  {
    id: 'cog',
    name: '转 COG',
    label: '转 COG',
    brief: '镶嵌只吃 COG：重排成云优化布局并补上概览，产出新文件，不动源。',
    Icon: StackIcon,
    args: [{ name: '源栅格', type: '栅格' }],
    out: { name: '云优化栅格', type: '栅格' },
  },
  {
    id: 'expression',
    name: '波段表达式',
    label: '表达式',
    brief: '读 tile 之后、上色之前算一步 band math（如 NDVI），出单波段连续值，源不动。',
    Icon: FormulaIcon,
    args: [{ name: '数据', type: '栅格 | 服务' }, { name: '公式', type: '表达式' }],
    out: { name: '渲染参数', type: '渲染' },
  },
]

/** 走这一趟要多久：太快像闪一下，太慢挡操作 */
const FLY_MS = 280
/** 面板里能列几行：再多就滚，不为了"全列出来"把面板撑成一张表 */
const LIST_LIMIT = 40

const shortName = (path: string) => path.split(/[\\/]/).pop() || path

interface Props {
  axis: DockAxis
  x: SideX
  y: SideY
  closed: boolean
  onClosed: (closed: boolean) => void
  /** 收起后那个方块画在角队列里（App 那边），这里只借它的矩形演展开/收起那一段位移 */
  cubeRef: RefObject<HTMLButtonElement | null>
  /** 目录里的栅格：三个算子的源都从这里挑（不另开一套文件选择器） */
  rasters: ResourceDto[]
  onAddService: (service: ServiceDto) => void
  onRefresh: () => Promise<void>
  notify: (notice: { kind: 'ok' | 'error'; text: string }) => void
}

export function OperationDock(props: Props) {
  const { axis, x, y, closed, onClosed, cubeRef } = props
  const [open, setOpen] = useState<string | null>(null)
  const layer = useRef<HTMLDivElement>(null)
  const barRef = useRef<HTMLDivElement>(null)
  /** 换形态之前那一帧的矩形，换完拿它当动画起点 */
  const flight = useRef<DOMRect | null>(null)

  const active = OPERATIONS.find((item) => item.id === open) ?? null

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

  // 横条贴上/下边，竖条贴左/右边；面板永远朝地图内侧长
  const place = axis === 'h'
    ? `mgis-dock--h-${y === 'top' ? 'top' : 'bottom'}`
    : `mgis-dock--v-${x}`

  return (
    <div className="mgis-dock-layer" ref={layer}>
      {/* 收起时这里空着：方块在角队列里，和缩放、目录、图层一起排队 */}
      {!closed && (
        <div className={`mgis-dock ${place} is-${axis}`}>
          {active && (
            <div className="mgis-dock-panel" role="dialog" aria-label={active.name}>
              <div className="mgis-dock-head">
                <span className="mgis-dock-title">{active.name}</span>
                <span className="mgis-dock-sign">
                  {active.args.map((arg) => arg.type).join(' + ')} → {active.out.type}
                </span>
                <button className="mgis-icon-btn" title="收起面板" aria-label="收起面板"
                        onClick={() => setOpen(null)}>
                  <XIcon />
                </button>
              </div>
              <p className="mgis-dock-brief">{active.brief}</p>
              {active.id === 'cog' && <CogForm {...props} />}
              {active.id === 'mosaic' && <MosaicForm {...props} />}
              {active.id === 'expression' && <ExpressionForm {...props} />}
            </div>
          )}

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

/* ------------------------------------------------------------ 三个算子的表单
 *
 * 每个表单自己管"选了哪几个源、跑出来什么"，报错压在按钮下面一行。
 * 结果留在组件里：切到别的算子再切回来，产物还在（重跑才换）。
 */

interface FormProps {
  rasters: ResourceDto[]
  onAddService: (service: ServiceDto) => void
  onRefresh: () => Promise<void>
  notify: (notice: { kind: 'ok' | 'error'; text: string }) => void
}

function useRun() {
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState('')
  const run = async (tag: string, action: () => Promise<void>) => {
    setBusy(tag)
    setError('')
    try {
      await action()
    } catch (cause) {
      setError((cause as Error).message)
    } finally {
      setBusy(null)
    }
  }
  return { busy, error, run }
}

function SourceSelect({ rasters, value, onChange }: {
  rasters: ResourceDto[]
  value: string
  onChange: (path: string) => void
}) {
  if (!rasters.length) {
    return <div className="mgis-dock-empty">目录里还没有栅格：先在侧栏挂一个文件夹。</div>
  }
  return (
    <select className="mgis-dock-input" value={value}
            aria-label="选择源栅格"
            onChange={(event) => onChange(event.target.value)}>
      {rasters.map((item) => (
        <option key={item.path} value={item.path}>{item.name}</option>
      ))}
    </select>
  )
}

function CogForm({ rasters, onRefresh, notify }: FormProps) {
  const { busy, error, run } = useRun()
  const [picked, setPicked] = useState('')
  const [done, setDone] = useState<ConversionDto | null>(null)
  const source = picked || rasters[0]?.path || ''

  const exec = () => run('cog', async () => {
    const result = await api.convert(source, 'cog')
    setDone(result)
    await onRefresh()
    notify({
      kind: 'ok',
      text: result.created ? `已生成 ${shortName(result.target)}` : `${shortName(result.source)} 已经是 COG`,
    })
  })

  return (
    <div className="mgis-dock-body">
      <SourceSelect rasters={rasters} value={source} onChange={setPicked} />
      <div className="mgis-dock-run">
        <button className="mgis-dock-go" disabled={!source || busy !== null} onClick={exec}>
          {busy === 'cog' ? '正在重排…' : '转成 COG'}
        </button>
        <span className="mgis-dock-hint">产物写在源旁边，不覆盖源</span>
      </div>
      {error && <div className="mgis-dock-err">{error}</div>}
      {done && (
        <div className="mgis-dock-result">
          <span className="mgis-dock-field-name">{shortName(done.target)}</span>
          <span className="mgis-dock-type is-out">{done.created ? '已生成' : '已有'}</span>
          {done.created && (
            <button className="mgis-dock-link" onClick={() => { setDone(null); void onRefresh() }}>
              刷新目录
            </button>
          )}
        </div>
      )}
    </div>
  )
}

function MosaicForm({ rasters, onAddService, onRefresh, notify }: FormProps) {
  const { busy, error, run } = useRun()
  const [picked, setPicked] = useState<string[]>([])
  const [done, setDone] = useState<{ mosaic: MosaicDto; service: ServiceDto } | null>(null)
  const rows = rasters.slice(0, LIST_LIMIT)

  const flip = (path: string) =>
    setPicked((current) => current.includes(path)
      ? current.filter((item) => item !== path)
      : [...current, path])

  const exec = () => run('mosaic', async () => {
    const result = await api.mosaic(picked)
    setDone(result)
    await onRefresh()
    notify({ kind: 'ok', text: `镶嵌：${result.mosaic.count} 块 → ${result.mosaic.name}` })
  })

  if (!rasters.length) {
    return <div className="mgis-dock-body"><div className="mgis-dock-empty">
      目录里还没有栅格：先在侧栏挂一个文件夹。
    </div></div>
  }

  return (
    <div className="mgis-dock-body">
      <div className="mgis-dock-list" role="group" aria-label="选择要拼的 COG">
        {rows.map((item) => (
          <label key={item.path} className="mgis-dock-opt">
            <input type="checkbox" checked={picked.includes(item.path)}
                   onChange={() => flip(item.path)} />
            <span className="mgis-dock-field-name">{item.name}</span>
          </label>
        ))}
      </div>
      {rasters.length > rows.length && (
        <div className="mgis-dock-hint">只列了前 {rows.length} 个，其余在目录里逐个转 COG 后再拼</div>
      )}
      <div className="mgis-dock-run">
        <button className="mgis-dock-go" disabled={picked.length < 2 || busy !== null} onClick={exec}>
          {busy === 'mosaic' ? '正在索引…' : `拼成虚拟栅格（${picked.length}）`}
        </button>
        <span className="mgis-dock-hint">源要在同一个文件夹里</span>
      </div>
      {error && <div className="mgis-dock-err">{error}</div>}
      {done && (
        <div className="mgis-dock-result">
          <span className="mgis-dock-field-name">{done.mosaic.name}</span>
          <span className="mgis-dock-type is-out">{done.mosaic.tiles} 个索引</span>
          <button className="mgis-dock-link" onClick={() => onAddService(done.service)}>
            加入地图
          </button>
        </div>
      )}
    </div>
  )
}

function ExpressionForm({ rasters, onAddService, notify }: FormProps) {
  const { busy, error, run } = useRun()
  const [picked, setPicked] = useState('')
  const [formula, setFormula] = useState('(b4-b3)/(b4+b3)')
  const [ramp, setRamp] = useState('rdylgn')
  const [done, setDone] = useState<ExpressionDto | null>(null)
  const source = picked || rasters[0]?.path || ''

  const exec = () => run('expr', async () => {
    const result = await api.expression(source, formula.trim(), ramp)
    setDone(result)
  })

  const publish = () => run('publish', async () => {
    if (!done) return
    const service = await api.publish(source, done.config, `表达式 ${shortName(source)}`)
    onAddService(service)
    notify({ kind: 'ok', text: `已发布表达式服务：${service.name}` })
  })

  return (
    <div className="mgis-dock-body">
      <SourceSelect rasters={rasters} value={source} onChange={setPicked} />
      <div className="mgis-dock-row">
        <input className="mgis-dock-input is-mono" value={formula} spellCheck={false}
               aria-label="波段表达式" onChange={(event) => { setFormula(event.target.value); setDone(null) }} />
      </div>
      <div className="mgis-dock-run">
        <select className="mgis-dock-input is-narrow" value={ramp} aria-label="色带"
                onChange={(event) => { setRamp(event.target.value); setDone(null) }}>
          {RAMPS.map((item) => <option key={item} value={item}>{item}</option>)}
        </select>
        <button className="mgis-dock-go" disabled={!source || !formula.trim() || busy !== null} onClick={exec}>
          {busy === 'expr' ? '正在算…' : '试算'}
        </button>
      </div>
      <div className="mgis-dock-hint">
        一段出连续值（如 NDVI），三段用分号分隔出 RGB；波段引用写 b1、b2…
      </div>
      {error && <div className="mgis-dock-err">{error}</div>}
      {done && (
        <div className="mgis-dock-result is-stack">
          <img className="mgis-dock-shot" src={api.absolute(done.preview)} alt="表达式预览" />
          <div className="mgis-dock-meta">
            <span className="mgis-dock-type is-out">
              p2/p98 {done.span.filter(Boolean).map((item) => item!.map((v) => +v.toFixed(3)).join('~')).join(' / ') || '—'}
            </span>
            <button className="mgis-dock-link" disabled={busy !== null} onClick={publish}>
              {busy === 'publish' ? '正在发布…' : '发布为服务'}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

/** 表达式面板的色带清单：只放几条适合连续值的，挑色不在这里做全量 */
const RAMPS = ['rdylgn', 'spectral', 'viridis', 'magma', 'terrain', 'gray']
