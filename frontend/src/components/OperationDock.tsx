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
 * 每个算子有固定的入参类型和出参类型（OPERATIONS），面板照签名长出来，
 * 不给每种操作各写一套判断。引擎还没接，这里先把形态和签名定死。
 */
import { useLayoutEffect, useRef, useState, type ReactElement } from 'react'
import { ChevronIcon, FormulaIcon, MosaicIcon, StackIcon, ToolIcon, XIcon } from '../icons'
import type { Corner, DockAxis, SideX, SideY } from '../state/prefs'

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

interface Props {
  axis: DockAxis
  x: SideX
  y: SideY
  /** 收起后落哪个角（已被偏好限制成与展开同侧的两个之一） */
  corner: Corner
  closed: boolean
  onClosed: (closed: boolean) => void
}

export function OperationDock({ axis, x, y, corner, closed, onClosed }: Props) {
  const [open, setOpen] = useState<string | null>(null)
  const layer = useRef<HTMLDivElement>(null)
  const barRef = useRef<HTMLDivElement>(null)
  const cubeRef = useRef<HTMLButtonElement>(null)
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
      {closed ? (
        <button ref={cubeRef} className={`mgis-dock-cube mgis-dock-cube--${corner}`}
                title="展开工具条" aria-label="展开工具条" onClick={() => toggle(false)}>
          <ToolIcon size={17} />
        </button>
      ) : (
        <div className={`mgis-dock ${place} is-${axis}`}>
          {active && (
            <div className="mgis-dock-panel" role="dialog" aria-label={active.name}>
              <div className="mgis-dock-head">
                <span className="mgis-dock-title">{active.name}</span>
                <span className="mgis-spacer" />
                <button className="mgis-icon-btn" title="收起面板" aria-label="收起面板"
                        onClick={() => setOpen(null)}>
                  <XIcon />
                </button>
              </div>
              <p className="mgis-dock-brief">{active.brief}</p>
              <div className="mgis-dock-fields">
                {active.args.map((arg) => (
                  <div className="mgis-dock-field" key={arg.name}>
                    <span className="mgis-dock-field-name">{arg.name}</span>
                    <span className="mgis-dock-type">{arg.type}</span>
                  </div>
                ))}
                <div className="mgis-dock-field is-out">
                  <span className="mgis-dock-field-name">→ {active.out.name}</span>
                  <span className="mgis-dock-type is-out">{active.out.type}</span>
                </div>
              </div>
              <div className="mgis-dock-note">引擎还没接：先定形态，签名固定、界面照它长。</div>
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
