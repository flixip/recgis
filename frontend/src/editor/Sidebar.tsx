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
  BoardLeftIcon, BoardRightIcon, ChevronLeftIcon, FolderIcon, FolderOpenIcon, GearIcon, MapIcon,
  MinusIcon, MoonIcon, PanelIcon, PlusIcon, SaveIcon, ServiceIcon, ShareIcon, StackIcon, SunIcon,
  ToolIcon, XIcon,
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

/** 控件那一组用哪张图标：键是 App 那边给的，认不出来的退回一个小方块 */
const CONTROL_ICONS: Record<string, ReactNode> = {
  catalog: <FolderIcon size={17} />,
  layers: <StackIcon size={17} />,
  legends: <PanelIcon size={17} />,
  dock: <ToolIcon size={17} />,
  zoom: <MinusIcon size={17} />,
}

const TABS: { id: Tab; label: string; icon: ReactNode }[] = [
  { id: 'files', label: '文件夹', icon: <FolderIcon size={13} /> },
  { id: 'services', label: '服务', icon: <ServiceIcon size={13} /> },
]

/** 顶栏：照着 Word 主窗口那一路分两行——上一行标题栏（品牌 / 中间的图 / 右边保存与共享），
 *  下一行功能区（页签 + 分组工具，组名压在组底）。
 *
 * 为什么还是一条而不是塞侧栏：侧栏可收起、也可能整体换成浮层（catalogForm），
 * 但"这是哪个应用、改完存没存、怎么发出去"得一直在，所以它不跟着侧栏走。
 * 为什么是两行：一行放不下"文件 + 十几个动作"，硬塞就得右边排一长串图标，
 * 那又回到原来那条看不清的工具栏了。
 */
export function NavBar(props: {
  theme: Theme
  onTheme: () => void
  onPrefs: () => void
  /** 回开始页（`/`）：换一张图、接文件夹都在那一屏，工作台里得有条退路 */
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
  /** 当前这张图：名字、存没存、保存。放标题栏是因为"改完要存"得随时看得见，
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
  /** 文件区那一批：新建 / 打开工程 / 另存为 / 共享页。
   *  地图侧栏里也有入口，但"打开一张图"是最高频的动作，不该先展开侧栏才能点到 */
  onNew: () => void
  onOpenMap: () => void
  onSaveAs: () => void
  onShare: () => void
  /** 控件显隐（目录 / 图层 / 图例 / 工具条 / 缩放）：和界面偏好是同一份开关，
   *  功能区只是个更快的入口。由外面组装，这里不关心有哪些 */
  controls: { key: string; label: string; on: boolean; toggle: () => void }[]
}) {
  const { map } = props
  /** 'file' 是下拉菜单，不常驻工具行——Word 的"文件"页签点开也是一整页菜单 */
  const [tab, setTab] = useState<'start' | 'file'>('start')
  const menu = useRef<HTMLDivElement>(null)

  // 点菜单外面就收：下拉挂在功能区里，别指望用户去点第二次页签
  useEffect(() => {
    if (tab !== 'file') return
    const onDown = (event: PointerEvent) => {
      if (!menu.current?.contains(event.target as Node)) setTab('start')
    }
    window.addEventListener('pointerdown', onDown)
    return () => window.removeEventListener('pointerdown', onDown)
  }, [tab])

  const fileItems: { label: string; hint: string; run: () => void }[] = [
    { label: '新建地图', hint: '开一张草稿，存了才有文件', run: props.onNew },
    { label: '打开地图…', hint: '从磁盘挑一个 .mapjson', run: props.onOpenMap },
    { label: '保存', hint: 'Ctrl+S 同效', run: map.onSave },
    { label: '另存为…', hint: '复制一份，另起名字', run: props.onSaveAs },
    { label: '共享页…', hint: '拍一版快照，只读对外', run: props.onShare },
  ]

  const runFromMenu = (run: () => void) => () => { setTab('start'); run() }

  return (
    <header className="mgis-nav">
      <div className="mgis-titlebar">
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
        </div>

        <div className="mgis-title-actions">
          <button className="mgis-btn mgis-btn-primary mgis-nav-save"
                  disabled={!map.dirty || map.saving}
                  title={map.dirty ? '把当前这张图写回磁盘' : '没有改动'}
                  onClick={map.onSave}>
            {map.saving ? '保存中…' : '保存'}
          </button>
          <button className="mgis-btn mgis-title-share" title="共享页：拍一版快照，只读对外"
                  onClick={props.onShare}>
            <ShareIcon size={13} />
            <span>共享</span>
          </button>
        </div>
      </div>

      <div className="mgis-ribbon">
        <div className="mgis-ribbon-tabs" ref={menu}>
          <button className={`mgis-rtab${tab === 'file' ? ' is-on' : ''}`}
                  aria-expanded={tab === 'file'}
                  onClick={() => setTab(tab === 'file' ? 'start' : 'file')}>文件</button>
          <button className={`mgis-rtab${tab === 'start' ? ' is-on' : ''}`}
                  onClick={() => setTab('start')}>开始</button>
          <span className="mgis-spacer" />
          <span className="mgis-ribbon-note">
            {map.draft ? '草稿：存一次才有文件' : map.dirty ? '有改动没写回磁盘' : '与磁盘一致'}
          </span>
        </div>

        <div className={`mgis-ribbon-tools${tab === 'file' ? ' is-dim' : ''}`}>
          <div className="mgis-rgroup">
            <div className="mgis-rgroup-body">
              <button className="mgis-rbtn" title="新建一张地图（草稿）" onClick={props.onNew}>
                <PlusIcon size={17} /><span>新建</span>
              </button>
              <button className="mgis-rbtn" title="从磁盘打开一个 .mapjson" onClick={props.onOpenMap}>
                <FolderOpenIcon size={17} /><span>打开</span>
              </button>
              <button className="mgis-rbtn" title="另存为：复制一份另起名字" onClick={props.onSaveAs}>
                <SaveIcon size={17} /><span>另存为</span>
              </button>
            </div>
            <div className="mgis-rgroup-name">地图</div>
          </div>

          <span className="mgis-rsep" />

          <div className="mgis-rgroup">
            <div className="mgis-rgroup-body">
              <button className="mgis-rbtn" title="拍一版快照，只读对外分享" onClick={props.onShare}>
                <ShareIcon size={17} /><span>共享页</span>
              </button>
              {props.boardLeft && (
                <button className={`mgis-rbtn${props.leftOpen ? ' is-on' : ''}`}
                        aria-pressed={props.leftOpen}
                        title={props.leftOpen ? '收起左侧展示区' : '展开左侧展示区'}
                        onClick={props.onLeft}>
                  <BoardLeftIcon size={17} /><span>左区</span>
                </button>
              )}
              {props.boardRight && (
                <button className={`mgis-rbtn${props.rightOpen ? ' is-on' : ''}`}
                        aria-pressed={props.rightOpen}
                        title={props.rightOpen ? '收起右侧展示区' : '展开右侧展示区'}
                        onClick={props.onRight}>
                  <BoardRightIcon size={17} /><span>右区</span>
                </button>
              )}
            </div>
            <div className="mgis-rgroup-name">视图</div>
          </div>

          <span className="mgis-rsep" />

          <div className="mgis-rgroup">
            <div className="mgis-rgroup-body">
              {props.controls.map((item) => (
                <button key={item.key} className={`mgis-rbtn${item.on ? ' is-on' : ''}`}
                        aria-pressed={item.on} title={`${item.on ? '隐藏' : '显示'}${item.label}`}
                        onClick={item.toggle}>
                  {CONTROL_ICONS[item.key] ?? <span className="mgis-rbtn-dot" aria-hidden />}
                  <span>{item.label}</span>
                </button>
              ))}
            </div>
            <div className="mgis-rgroup-name">控件</div>
          </div>

          <span className="mgis-rsep" />

          <div className="mgis-rgroup">
            <div className="mgis-rgroup-body">
              <button className="mgis-rbtn" title={props.theme === 'dark' ? '切成浅色' : '切成暗色'}
                      onClick={props.onTheme}>
                {props.theme === 'dark' ? <SunIcon size={17} /> : <MoonIcon size={17} />}
                <span>{props.theme === 'dark' ? '浅色' : '暗色'}</span>
              </button>
              <button className="mgis-rbtn" title="界面偏好：控件摆哪" onClick={props.onPrefs}>
                <GearIcon size={17} /><span>界面偏好</span>
              </button>
              <button className="mgis-rbtn" title="回到开始页（最近工程 / 数据服务）"
                      onClick={props.onHome}>
                <ChevronLeftIcon size={17} /><span>开始页</span>
              </button>
            </div>
            <div className="mgis-rgroup-name">外观</div>
          </div>
        </div>

        {tab === 'file' && (
          <div className="mgis-ribbon-menu" role="menu">
            {fileItems.map((item) => (
              <button key={item.label} className="mgis-rmenu-item" role="menuitem"
                      onClick={runFromMenu(item.run)}>
                <b>{item.label}</b>
                <em>{item.hint}</em>
              </button>
            ))}
          </div>
        )}
      </div>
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
