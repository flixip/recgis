/** 目录的外壳：标题条 + 页签 + 底栏。
 *
 * 内容在 CatalogPanels 里（文件夹一块、服务一块），因为同一份内容有两个外壳：
 * 这里是从边上推出来 / 浮在角上的"侧栏"，展示区那边是"两块各占一张表高"。
 * 哪个体现在由界面偏好里的 `catalogForm` 决定：sidebar / dock / showcase。
 *
 * 为什么侧栏里是页签、展示区里是上下两块：侧栏只有一列宽，并排会把树压成一条缝，
 * 所以两栏切换着看；展示区是"一屏几张表"的思维，两块各占一格才排得下。
 *
 * 算子不进侧栏：它只会越加越多，塞这里要么滚一长条、要么挤成图标墙，
 * 所以单独立成地图上的 OperationDock。
 */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  BoardLeftIcon, BoardRightIcon, ChevronLeftIcon, FolderIcon, GearIcon, MapIcon, MoonIcon,
  ServiceIcon, SunIcon, XIcon,
} from '../view/icons'
import type { Theme } from './state/theme'
import {
  catalogCounts, FilesPanel, ServicesPanel, type CatalogProps,
} from './CatalogPanels'

const REASON_TEXT: Record<string, string> = {
  hidden: '隐藏文件',
  junk: '垃圾文件',
  sidecar: '孤立旁车',
  unrecognized: '不认识',
  directory: '忽略目录',
}

type Tab = 'files' | 'services'

const TABS: { id: Tab; label: string; icon: ReactNode }[] = [
  { id: 'files', label: '文件夹', icon: <FolderIcon size={13} /> },
  { id: 'services', label: '服务', icon: <ServiceIcon size={13} /> },
]

/** 导航栏：横贯整个窗口的一条，品牌在左、两个开关在右。
 *
 * 单独成条而不是塞在侧栏头上：侧栏可能收起、也可能整体换成浮层（catalogForm），
 * 但"这是哪个应用、怎么切主题"得一直在，所以它不该跟着侧栏走。
 */
export function NavBar(props: {
  theme: Theme
  onTheme: () => void
  onPrefs: () => void
  /** 回开始页（`/`）：换一张图、看预览、接文件夹都在那一屏，工作台里得有条退路 */
  onHome: () => void
  /** 两条展示区的开关：放在这里是因为它是"界面布局"，不属于任何一块内容。
   *  栏头那个叉只关得掉自己，收起来之后就没处点了；这两个一直在。
   *  偏好里关掉的那一侧，这里连按钮都不画——一个不存在的东西不该留开关 */
  boardLeft: boolean
  boardRight: boolean
  leftOpen: boolean
  rightOpen: boolean
  onLeft: () => void
  onRight: () => void
  /** 当前这张图：名字、存没存、保存。放顶栏是因为"改完要存"得随时看得见，
   *  藏进侧栏就等于只有打开侧栏时才知道自己有未保存的改动 */
  map: {
    name: string
    draft: boolean
    dirty: boolean
    saving: boolean
    open: boolean
    onToggle: () => void
    onSave: () => void
  }
}) {
  const { map } = props
  return (
    <header className="mgis-nav">
      <div className="mgis-brand-block">
        <b className="mgis-brand">minigis</b>
        <span className="mgis-sub">目录 · 渲染 · 瓦片</span>
      </div>

      <div className="mgis-nav-map">
        <button className={`mgis-nav-maptoggle${map.open ? ' is-on' : ''}`}
                title={map.open ? '收起地图侧栏' : '展开地图侧栏'}
                aria-pressed={map.open} onClick={map.onToggle}>
          <MapIcon size={14} />
          <span className="mgis-nav-mapname">{map.name || '未命名地图'}</span>
          {map.draft
            ? <em className="mgis-nav-badge is-draft">草稿</em>
            : map.dirty
              ? <em className="mgis-nav-badge is-dirty">未保存</em>
              : <em className="mgis-nav-badge">已保存</em>}
        </button>
        <button className="mgis-btn mgis-btn-primary mgis-nav-save"
                disabled={!map.dirty || map.saving}
                title={map.dirty ? '把当前这张图写回磁盘' : '没有改动'}
                onClick={map.onSave}>
          {map.saving ? '保存中…' : '保存'}
        </button>
      </div>

      <div className="mgis-spacer" />
      {(props.boardLeft || props.boardRight) && (
        <div className="mgis-nav-pair" role="group" aria-label="展示区">
          {props.boardLeft && (
            <button className={`mgis-icon-btn mgis-icon-btn--lg${props.leftOpen ? ' is-on' : ''}`}
                    title={props.leftOpen ? '收起左侧展示区' : '展开左侧展示区'}
                    aria-label="左侧展示区" aria-pressed={props.leftOpen}
                    onClick={props.onLeft}>
              <BoardLeftIcon />
            </button>
          )}
          {props.boardRight && (
            <button className={`mgis-icon-btn mgis-icon-btn--lg${props.rightOpen ? ' is-on' : ''}`}
                    title={props.rightOpen ? '收起右侧展示区' : '展开右侧展示区'}
                    aria-label="右侧展示区" aria-pressed={props.rightOpen}
                    onClick={props.onRight}>
              <BoardRightIcon />
            </button>
          )}
        </div>
      )}
      <button className="mgis-icon-btn mgis-icon-btn--lg" title="回到开始页（最近工程 / 服务预览）"
              aria-label="开始页" onClick={props.onHome}>
        <ChevronLeftIcon />
      </button>
      <button className="mgis-icon-btn mgis-icon-btn--lg" title="界面偏好：控件摆哪"
              aria-label="界面偏好" onClick={props.onPrefs}>
        <GearIcon />
      </button>
      <button className="mgis-icon-btn mgis-icon-btn--lg" title={props.theme === 'dark' ? '切成浅色' : '切成暗色'}
              aria-label="切换主题" onClick={props.onTheme}>
        {props.theme === 'dark' ? <SunIcon /> : <MoonIcon />}
      </button>
    </header>
  )
}

/** 目录控件的外壳：侧栏形态是贴边一列（从按钮那一侧推出来），
 *  dock 形态是浮在按钮旁边的一块，能抓标题条中间那条短横拖走。
 *  两种形态共用一份内容，只有外壳和标题条上的按钮不一样。 */
export function Sidebar(props: CatalogProps & {
  form: 'sidebar' | 'dock'
  side?: 'left' | 'right'
  corner?: string
  open?: boolean
  onClose?: () => void
}) {
  const { view, services } = props
  const dock = props.form === 'dock'
  const [shift, setShift] = useState({ x: 0, y: 0 })
  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(null)
  // 侧栏是"推入"的：先以移出屏幕那一帧渲染，下一帧再挂 is-open，过渡才有起点
  const [entered, setEntered] = useState(false)
  useEffect(() => {
    const id = requestAnimationFrame(() => setEntered(true))
    return () => cancelAnimationFrame(id)
  }, [])
  const [tab, setTab] = useState<Tab | null>('files')
  const [showSkipped, setShowSkipped] = useState(false)

  /** 同一个页签再点一次就收起，只剩标题条 */
  const pick = (next: Tab) => setTab((current) => (current === next ? null : next))

  const counts = catalogCounts(props.roots, view)
  const tabCount: Record<Tab, number> = {
    files: counts.mounts,
    services: services.length,
  }
  const hint = tab === 'services' ? '点服务入图 · ⋯ 打开渲染' : '⤴ 发布成服务 · 点文件看属性'

  const startDrag = (event: React.PointerEvent<HTMLSpanElement>) => {
    if (!dock) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    drag.current = { x: event.clientX, y: event.clientY, left: shift.x, top: shift.y }
  }
  const moveDrag = (event: React.PointerEvent<HTMLSpanElement>) => {
    const from = drag.current
    if (!from) return
    setShift({ x: from.left + event.clientX - from.x, y: from.top + event.clientY - from.y })
  }
  const endDrag = () => { drag.current = null }

  return (
    <div
      className={`mgis-cat${dock
        ? ` mgis-cat--dock mgis-cat--${props.corner ?? 'bl'}`
        : ` mgis-cat--sidebar mgis-cat--${props.side ?? 'left'}${entered && props.open !== false ? ' is-open' : ''}`}`}
      style={dock && (shift.x || shift.y)
        ? { transform: `translate(${shift.x}px, ${shift.y}px)` }
        : undefined}
    >
      <aside className="mgis-side">
      <header className="mgis-side-head">
        <span className="mgis-side-title">目录</span>
        {dock && (
          <span className="mgis-side-grip" role="separator" aria-label="拖动目录"
                title="按住拖动" onPointerDown={startDrag}
                onPointerMove={moveDrag} onPointerUp={endDrag}
                onPointerCancel={endDrag} />
        )}
        <div className="mgis-spacer" />
        {dock && props.onClose && (
          <button className="mgis-icon-btn" title="关闭目录" aria-label="关闭目录"
                  onClick={props.onClose}>
            <XIcon />
          </button>
        )}
      </header>

      <nav className="mgis-side-tabs" role="tablist" aria-label="侧栏分区">
        {TABS.map((item) => (
          <button key={item.id} role="tab" aria-selected={tab === item.id}
                  className={`mgis-side-tab${tab === item.id ? ' is-on' : ''}`}
                  onClick={() => pick(item.id)}>
            <span className="mgis-side-tab-icon">{item.icon}</span>
            <span>{item.label}</span>
            <em>{tabCount[item.id]}</em>
          </button>
        ))}
      </nav>

      {tab === 'files' && <FilesPanel {...props} />}
      {tab === 'services' && <ServicesPanel {...props} />}

      <footer className="mgis-side-foot">
        <div className="mgis-counts">
          <span>栅格 {counts.raster}</span>
          <span>矢量 {counts.vector}</span>
          {counts.table > 0 && <span>表 {counts.table}</span>}
          <span>挡掉 {view?.counts.skipped ?? 0}</span>
          {(view?.skipped.length ?? 0) > 0 && tab === 'files' && (
            <button className="mgis-link" onClick={() => setShowSkipped((value) => !value)}>
              {showSkipped ? '收起' : '看看'}
            </button>
          )}
        </div>
        {showSkipped && tab === 'files' && view && (
          <ul className="mgis-skipped">
            {view.skipped.slice(0, 40).map((item) => (
              <li key={item.path} title={item.path}>
                {item.name} <em>{REASON_TEXT[item.reason] ?? item.reason}</em>
              </li>
            ))}
          </ul>
        )}
        <div className="mgis-side-hint">{hint}</div>
      </footer>
      </aside>
    </div>
  )
}
