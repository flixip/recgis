/** 目录本体：标题条下面一排页签——文件夹 / 服务，点哪栏展开哪栏，再点收起。
 *
 * 两种外壳共用这一份内容：sidebar 形态从把手那一侧推入一整列，dock 形态浮在把手旁边。
 * 差别只在"怎么出现"，树、页签、动作都一样。
 *
 * 为什么是页签而不是两块并排：两件事的粒度不一样（一堆目录、一堆服务），
 * 并排会把树压成一条缝。做成页签后每栏都能占满整条侧栏，谁也不挤谁。
 *
 * 动作按钮跟着自己的栏走：连接文件夹在文件夹栏、添加服务在服务栏，不再常驻在顶上——
 * 常驻意味着两栏都得为对方的按钮让位。
 *
 * 算子不进侧栏：它只会越加越多，塞这里要么滚一长条、要么挤成图标墙，
 * 所以单独立成地图上的 OperationDock。
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { BASEMAPS, baseMapUrl } from '../domain/basemap'
import {
  BoardLeftIcon, BoardRightIcon,
  ChevronIcon, FolderIcon, FolderOpenIcon, GearIcon, GlobeIcon, MoonIcon, MoreIcon,
  PlusIcon, PublishIcon, RasterIcon, ServiceIcon, SunIcon, TableIcon, TrashIcon,
  VectorIcon, XIcon,
} from '../icons'
import { buildMounts, type DirNode, type MountNode } from '../domain/tree'
import type { Theme } from '../state/theme'
import type { ResourceDto, ServiceDto, ViewDto } from '../contract/types'

const REASON_TEXT: Record<string, string> = {
  hidden: '隐藏文件',
  junk: '垃圾文件',
  sidecar: '孤立旁车',
  unrecognized: '不认识',
  directory: '忽略目录',
}

const MODE_LABEL: Record<string, string> = {
  rgb: 'RGB', continuous: '连续', unique: '唯一值', classes: '分级',
}

type Tab = 'files' | 'services'

const TABS: { id: Tab; label: string; icon: ReactNode }[] = [
  { id: 'files', label: '文件夹', icon: <FolderIcon size={13} /> },
  { id: 'services', label: '服务', icon: <ServiceIcon size={13} /> },
]

interface Props {
  view: ViewDto | null
  roots: string[]
  services: ServiceDto[]
  selected: ResourceDto | null
  inspecting: boolean
  busy: string | null
  baseId: string | null
  onBrowse: () => void
  onUnmount: (path: string) => void
  onSelect: (resource: ResourceDto) => void
  onPublish: (resource: ResourceDto) => void
  /** 删真源（连带旁车与服务）：放在文件行右边，不在属性浮层的底栏 */
  onDelete: (resource: ResourceDto) => void
  onAddService: (service: ServiceDto) => void
  onOpenService: (service: ServiceDto) => void
  onDeleteService: (service: ServiceDto) => void
  onPublishUrl: (url: string) => void
  onBase: (id: string | null) => void
}

function human(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`
}

/** 导航栏：横贯整个窗口的一条，品牌在左、两个开关在右。
 *
 * 单独成条而不是塞在侧栏头上：侧栏可能收起、也可能整体换成浮层（catalogForm），
 * 但"这是哪个应用、怎么切主题"得一直在，所以它不该跟着侧栏走。
 *
 * 目录不在这：它变成地图角落的一个小按钮（CatalogButton），
 * 按钮在哪一角、点开是推入侧栏还是浮层（dock），都在界面偏好里定。
 */
export function NavBar(props: {
  theme: Theme
  onTheme: () => void
  onPrefs: () => void
  /** 两条展示区的开关：放在这里是因为它是"界面布局"，不属于任何一块内容。
   *  栏头那个叉只关得掉自己，收起来之后就没处点了；这两个一直在。 */
  leftOpen: boolean
  rightOpen: boolean
  onLeft: () => void
  onRight: () => void
}) {
  return (
    <header className="mgis-nav">
      <div className="mgis-brand-block">
        <b className="mgis-brand">minigis</b>
        <span className="mgis-sub">目录 · 渲染 · 瓦片</span>
      </div>
      <div className="mgis-spacer" />
      <div className="mgis-nav-pair" role="group" aria-label="展示区">
        <button className={`mgis-icon-btn mgis-icon-btn--lg${props.leftOpen ? ' is-on' : ''}`}
                title={props.leftOpen ? '收起左侧展示区' : '展开左侧展示区'}
                aria-label="左侧展示区" aria-pressed={props.leftOpen}
                onClick={props.onLeft}>
          <BoardLeftIcon />
        </button>
        <button className={`mgis-icon-btn mgis-icon-btn--lg${props.rightOpen ? ' is-on' : ''}`}
                title={props.rightOpen ? '收起右侧展示区' : '展开右侧展示区'}
                aria-label="右侧展示区" aria-pressed={props.rightOpen}
                onClick={props.onRight}>
          <BoardRightIcon />
        </button>
      </div>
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

/** 目录控件本体：侧栏形态是贴边一列（从按钮那一侧推出来），
 *  dock 形态是浮在按钮旁边的一块，能抓标题条中间那条短横拖走。
 *  两种形态共用这一份内容，只有外壳和标题条上的按钮不一样。 */
export function Sidebar(props: Props & {
  form?: 'sidebar' | 'dock'
  side?: 'left' | 'right'
  corner?: string
  open?: boolean
  onClose?: () => void
}) {
  const { view, roots, services, selected, inspecting, busy } = props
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
  const [adding, setAdding] = useState(false)
  const [url, setUrl] = useState('')
  const [urlError, setUrlError] = useState<string | null>(null)
  const [showSkipped, setShowSkipped] = useState(false)
  const [folded, setFolded] = useState<Set<string>>(new Set())   // 记"收起来的"，默认全展开

  const mounts = useMemo(
    () => buildMounts(roots, view?.resources ?? []),
    [roots, view?.resources],
  )

  const toggleDir = (path: string) => setFolded((current) => {
    const next = new Set(current)
    if (next.has(path)) next.delete(path)
    else next.add(path)
    return next
  })

  /** 同一个页签再点一次就收起，只剩标题条 */
  const pick = (next: Tab) => {
    setTab((current) => (current === next ? null : next))
    setAdding(false)
    setUrlError(null)
  }

  const submitUrl = () => {
    const text = url.trim()
    if (!text) {
      setUrlError('先粘一个瓦片模板')
      return
    }
    const missing = ['{z}', '{x}', '{y}'].filter((token) => !text.includes(token))
    if (missing.length > 0) {
      setUrlError(`模板里缺 ${missing.join(' / ')}（形如 …/{z}/{x}/{y}.png）`)
      return
    }
    setUrlError(null)
    setUrl('')
    setAdding(false)
    props.onPublishUrl(text)
  }

  const dirRow = (node: DirNode, depth: number, mount: MountNode, isRoot: boolean) => {
    const key = `${mount.root}::${node.path}`
    const open = !folded.has(key)
    const count = node.files.length + node.dirs.length

    return (
      <div key={key}>
        <div className={`mgis-row mgis-row--dir${isRoot ? ' is-mount' : ''}`}
             style={{ paddingLeft: 6 + depth * 13 }}
             title={isRoot ? `${mount.root}\n点击收起/展开` : `${node.name}\n点击收起/展开`}
             onClick={() => toggleDir(key)}>
          <span className={`mgis-row-caret${open ? ' is-open' : ''}`}>
            {count > 0 && <ChevronIcon />}
          </span>
          <span className="mgis-row-icon is-dir">
            {open ? <FolderOpenIcon /> : <FolderIcon />}
          </span>
          <span className="mgis-row-name">{node.name}</span>
          {isRoot && (mount.raster > 0 || mount.vector > 0 || mount.table > 0) && (
            <span className="mgis-row-count">
              {mount.raster > 0 && <em title={`${mount.raster} 个栅格`}>{mount.raster} 栅</em>}
              {mount.vector > 0 && <em title={`${mount.vector} 个矢量`}>{mount.vector} 矢</em>}
              {mount.table > 0 && <em title={`${mount.table} 张表`}>{mount.table} 表</em>}
            </span>
          )}
          <span className="mgis-row-ops">
            {isRoot && (
              <button className="mgis-icon-btn is-danger" title="断开这个文件夹"
                      onClick={(event) => { event.stopPropagation(); props.onUnmount(mount.root) }}>
                <XIcon />
              </button>
            )}
          </span>
        </div>

        {open && (
          <>
            {node.dirs.map((child) => dirRow(child, depth + 1, mount, false))}
            {node.files.map((file) => fileRow(file, depth + 1))}
          </>
        )}
      </div>
    )
  }

  const fileRow = (resource: ResourceDto, depth: number) => {
    const active = selected?.path === resource.path
    return (
      <div key={resource.path}
           className={`mgis-row mgis-row--file${active ? ' is-active' : ''}`}
           style={{ paddingLeft: 6 + depth * 13 }}
           title={`${resource.path}\n点击看属性`}
           onClick={() => props.onSelect(resource)}>
        <span className="mgis-row-caret" />
        <span className={`mgis-row-icon is-${resource.kind}`}>
          {resource.kind === 'vector'
            ? <VectorIcon />
            : resource.kind === 'table' ? <TableIcon /> : <RasterIcon />}
        </span>
        <span className="mgis-row-name">{resource.name}</span>
        {resource.kind === 'mosaic' && <span className="mgis-tag">镶嵌</span>}
        {resource.kind === 'table' && <span className="mgis-tag">表</span>}
        {'has_external_overview' in resource && resource.has_external_overview && (
          <span className="mgis-tag">.ovr</span>
        )}
        <span className="mgis-row-ops">
          <button className="mgis-icon-btn" title="发布为服务" disabled={busy === 'publish'}
                  aria-label={`发布：${resource.name}`}
                  onClick={(event) => { event.stopPropagation(); props.onPublish(resource) }}>
            <PublishIcon />
          </button>
          <button className="mgis-icon-btn is-danger" title="删除数据集（连带旁车与服务）"
                  aria-label={`删除：${resource.name}`}
                  onClick={(event) => { event.stopPropagation(); props.onDelete(resource) }}>
            <TrashIcon />
          </button>
        </span>
        <span className="mgis-row-size">
          {inspecting && active ? '…' : human(resource.size)}
        </span>
      </div>
    )
  }

  const totalRaster = mounts.reduce((sum, item) => sum + item.raster, 0)
  const totalVector = mounts.reduce((sum, item) => sum + item.vector, 0)
  const totalTable = mounts.reduce((sum, item) => sum + item.table, 0)
  const tabCount: Record<Tab, number> = {
    files: mounts.length,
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

      {tab === 'files' && (
        <section className="mgis-panel" role="tabpanel" aria-label="文件夹">
          <div className="mgis-side-actions">
            <button className="mgis-btn mgis-btn-primary mgis-btn-flex" onClick={props.onBrowse}>
              <PlusIcon /><span>连接文件夹</span>
            </button>
          </div>
          <div className="mgis-tree">
            {mounts.length === 0 && (
              <div className="mgis-empty">
                <FolderIcon size={22} />
                <div>还没有连接文件夹</div>
                <span>连上以后这里会列出能识别的栅格、矢量与表</span>
              </div>
            )}
            {mounts.map((mount) => dirRow(mount.tree, 0, mount, true))}
          </div>
        </section>
      )}

      {tab === 'services' && (
        <section className="mgis-panel" role="tabpanel" aria-label="服务">
          <div className="mgis-side-actions">
            <button className={`mgis-btn mgis-btn-flex${adding ? ' is-on' : ''}`}
                    title="粘一个 XYZ 模板，建一个外部服务"
                    onClick={() => { setAdding((value) => !value); setUrlError(null) }}>
              <ServiceIcon /><span>添加服务</span>
            </button>
          </div>

          {adding && (
            <div className="mgis-side-add">
              <input className="mgis-input" autoFocus placeholder="https://…/{z}/{x}/{y}.png"
                     value={url} aria-label="外部瓦片模板"
                     onChange={(event) => { setUrl(event.target.value); setUrlError(null) }}
                     onKeyDown={(event) => { if (event.key === 'Enter') submitUrl() }} />
              <button className="mgis-btn mgis-btn-sm" onClick={submitUrl}>添加</button>
            </div>
          )}
          {urlError && <div className="mgis-note mgis-note--error mgis-side-add-note">{urlError}</div>}

          <div className="mgis-tree">
            <div className="mgis-subhead">底图<em>只读 · 单选</em></div>
            {BASEMAPS.map((base) => {
              const on = props.baseId === base.id
              return (
                <div key={base.id} role="radio" aria-checked={on}
                     className={`mgis-row mgis-row--base${on ? ' is-on' : ''}`}
                     title={`${baseMapUrl(base)}\n内置底图服务，不进图层`}
                     onClick={() => props.onBase(base.id)}>
                  <span className="mgis-row-icon is-base"><GlobeIcon /></span>
                  <span className="mgis-row-name">{base.name}</span>
                  <span className="mgis-row-state">{on ? '显示中' : ''}</span>
                </div>
              )
            })}
            <div role="radio" aria-checked={props.baseId === null}
                 className={`mgis-row mgis-row--base${props.baseId === null ? ' is-on' : ''}`}
                 title="不挂底图，只看自己的数据"
                 onClick={() => props.onBase(null)}>
              <span className="mgis-row-icon is-none"><XIcon /></span>
              <span className="mgis-row-name">无底图</span>
            </div>

            <div className="mgis-subhead">数据服务<em>{services.length}</em></div>
            {services.length === 0 && (
              <div className="mgis-tree-empty">还没有服务：点数据行的 ⤴ 发布，或「添加服务」</div>
            )}
            {services.map((service) => {
              const isTable = service.kind === 'table'
              return (
              <div key={service.id}
                   className={`mgis-row mgis-row--svc${service.stale ? ' is-stale' : ''}`}
                   title={`${service.name}\n${service.source === 'external'
                     ? service.url : service.path}\n${isTable
                     ? '表不是地理数据：点开看结构与列摘要' : '点击加入地图'}`}
                   onClick={() => (isTable ? props.onOpenService(service) : props.onAddService(service))}>
                <span className={`mgis-row-icon is-service${service.source === 'external' ? ' is-external' : ''}`}>
                  <ServiceIcon />
                </span>
                <span className="mgis-row-name">{service.name}</span>
                {isTable
                  ? <span className="mgis-tag">表</span>
                  : service.source === 'external'
                    ? <span className="mgis-tag">外部</span>
                    : service.mode && <span className="mgis-tag">{MODE_LABEL[service.mode] ?? service.mode}</span>}
                {service.stale && <span className="mgis-tag mgis-tag--warn">失效</span>}
                <span className="mgis-row-ops">
                  <button className="mgis-icon-btn" title="属性与渲染参数"
                          aria-label={`打开服务：${service.name}`}
                          onClick={(event) => { event.stopPropagation(); props.onOpenService(service) }}>
                    <MoreIcon />
                  </button>
                  <button className="mgis-icon-btn is-danger" title="删除服务（不动真源）"
                          aria-label={`删除服务：${service.name}`}
                          onClick={(event) => { event.stopPropagation(); props.onDeleteService(service) }}>
                    <TrashIcon />
                  </button>
                </span>
                <span className="mgis-row-size">{isTable ? '表' : `v${service.rev}`}</span>
              </div>
              )
            })}
          </div>
        </section>
      )}

      <footer className="mgis-side-foot">
        <div className="mgis-counts">
          <span>栅格 {totalRaster}</span>
          <span>矢量 {totalVector}</span>
          {totalTable > 0 && <span>表 {totalTable}</span>}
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
