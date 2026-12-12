/** 操作 dock：浮在地图上的工具条，点哪个算子就展开它的小面板。
 *
 * 两种展开形态（prefs.dockLayout）：横条贴底边中间、竖条贴右边中间；
 * 收起后是右边一个小方块，点一下原样回来。
 *
 * 为什么不放侧栏：算子只会越加越多，塞进侧栏要么滚一长条、要么挤成图标墙；
 * 而且算子是"就地试一下"的轻动作，贴着地图更顺手。
 * 选文件夹那种重活仍然走 modal——它要整块地方挑路径，dock 不需要。
 *
 * 每个算子有固定的入参类型和出参类型（OPERATIONS），面板照签名长出来，
 * 不给每种操作各写一套判断。引擎还没接，这里先把形态和签名定死。
 */
import { useState } from 'react'
import { ChevronIcon, SwapIcon, ToolIcon, XIcon } from '../icons'
import type { DockLayout } from '../prefs'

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
  args: OpArg[]
  out: OpArg
}

const OPERATIONS: Operation[] = [
  {
    id: 'mosaic',
    name: '镶嵌',
    label: '镶嵌',
    brief: '多个 COG 拼成一张虚拟栅格，出 .mosjson；取瓦片时按 quadkey 只读相交的那几块，不落像素。',
    args: [{ name: '源栅格', type: '栅格 ×n' }],
    out: { name: '镶嵌描述', type: '.mosjson' },
  },
  {
    id: 'cog',
    name: '转 COG',
    label: '转 COG',
    brief: '镶嵌只吃 COG：重排成云优化布局并补上概览，产出新文件，不动源。',
    args: [{ name: '源栅格', type: '栅格' }],
    out: { name: '云优化栅格', type: '栅格' },
  },
  {
    id: 'expression',
    name: '波段表达式',
    label: '表达式',
    brief: '读 tile 之后、上色之前算一步 band math（如 NDVI），出单波段连续值，源不动。',
    args: [{ name: '数据', type: '栅格 | 服务' }, { name: '公式', type: '表达式' }],
    out: { name: '渲染参数', type: '渲染' },
  },
]

interface Props {
  layout: DockLayout
  closed: boolean
  onLayout: (layout: DockLayout) => void
  onClosed: (closed: boolean) => void
}

export function OperationDock({ layout, closed, onLayout, onClosed }: Props) {
  const [open, setOpen] = useState<string | null>(null)
  const active = OPERATIONS.find((item) => item.id === open) ?? null

  if (closed) {
    return (
      <div className="mgis-dock mgis-dock--hidden">
        <button className="mgis-dock-cube" title="展开操作" aria-label="展开操作"
                onClick={() => onClosed(false)}>
          <ToolIcon size={17} />
        </button>
      </div>
    )
  }

  return (
    <div className={`mgis-dock mgis-dock--${layout}`}>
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

      <div className="mgis-dock-bar" role="toolbar" aria-label="操作">
        {OPERATIONS.map((item) => (
          <button key={item.id}
                  className={`mgis-dock-btn${open === item.id ? ' is-on' : ''}`}
                  title={item.name} aria-label={item.name}
                  onClick={() => setOpen(open === item.id ? null : item.id)}>
            <ToolIcon size={15} />
            <span>{item.label}</span>
          </button>
        ))}
        <span className="mgis-dock-sep" />
        <button className="mgis-dock-mini" title="横排 / 竖排"
                aria-label="横排 / 竖排" onClick={() => onLayout(layout === 'bottom' ? 'right' : 'bottom')}>
          <SwapIcon />
        </button>
        <button className="mgis-dock-mini" title="收起成方块"
                aria-label="收起成方块" onClick={() => { setOpen(null); onClosed(true) }}>
          <ChevronIcon className={layout === 'bottom' ? 'is-down' : undefined} />
        </button>
      </div>
    </div>
  )
}
