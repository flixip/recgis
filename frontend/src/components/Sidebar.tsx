/** 侧栏：一棵树装下"文件夹 → 数据"和"服务"。
 *
 * 为什么不是"资源 / 服务"两个页签：服务不依赖你连了哪个文件夹（外部服务根本没有文件夹），
 * 但两边的行干的是同一件事——一个是"还没发布的数据"，一个是"已经能入图的服务"，
 * 所以放进同一棵树：上面是挂了哪些文件夹、下面是一组服务。点了就是入图，⤴ 就是把数据变服务。
 *
 * 目录只因为"里面有可识别的地图文件"才出现，不做成全功能文件管理器。
 */
import { useMemo, useState } from 'react'
import { BASEMAPS, baseMapUrl } from '../basemap'
import {
  ChevronIcon, FolderIcon, FolderOpenIcon, GlobeIcon, MoonIcon, MoreIcon, PanelIcon,
  PlusIcon, PublishIcon, RasterIcon, ServiceIcon, SunIcon, TrashIcon, VectorIcon, XIcon,
} from '../icons'
import { buildMounts, type DirNode, type MountNode } from '../tree'
import type { Theme } from '../theme'
import type { ResourceDto, ServiceDto, ViewDto } from '../types'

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

interface Props {
  view: ViewDto | null
  roots: string[]
  services: ServiceDto[]
  selected: ResourceDto | null
  inspecting: boolean
  busy: string | null
  baseId: string | null
  theme: Theme
  onBrowse: () => void
  onUnmount: (path: string) => void
  onSelect: (resource: ResourceDto) => void
  onPublish: (resource: ResourceDto) => void
  onAddService: (service: ServiceDto) => void
  onOpenService: (service: ServiceDto) => void
  onDeleteService: (service: ServiceDto) => void
  onPublishUrl: (url: string) => void
  onBase: (id: string | null) => void
  onTheme: () => void
  onCollapse: () => void
}

function human(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`
}

export function Sidebar(props: Props) {
  const { view, roots, services, selected, inspecting, busy } = props
  const [adding, setAdding] = useState(false)
  const [url, setUrl] = useState('')
  const [urlError, setUrlError] = useState<string | null>(null)
  const [showSkipped, setShowSkipped] = useState(false)
  const [folded, setFolded] = useState<Set<string>>(new Set())   // 记"收起来的"，默认全展开
  const [svcOpen, setSvcOpen] = useState(true)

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
          {isRoot && (mount.raster > 0 || mount.vector > 0) && (
            <span className="mgis-row-count">
              {mount.raster > 0 && <em title={`${mount.raster} 个栅格`}>{mount.raster} 栅</em>}
              {mount.vector > 0 && <em title={`${mount.vector} 个矢量`}>{mount.vector} 矢</em>}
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
          {resource.kind === 'vector' ? <VectorIcon /> : <RasterIcon />}
        </span>
        <span className="mgis-row-name">{resource.name}</span>
        {'has_external_overview' in resource && resource.has_external_overview && (
          <span className="mgis-tag">.ovr</span>
        )}
        <span className="mgis-row-ops">
          <button className="mgis-icon-btn" title="发布为服务" disabled={busy === 'publish'}
                  aria-label={`发布：${resource.name}`}
                  onClick={(event) => { event.stopPropagation(); props.onPublish(resource) }}>
            <PublishIcon />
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

  return (
    <aside className="mgis-side">
      <header className="mgis-side-head">
        <div className="mgis-brand-block">
          <b className="mgis-brand">minigis</b>
          <span className="mgis-sub">目录 · 渲染 · 瓦片</span>
        </div>
        <div className="mgis-spacer" />
        <button className="mgis-icon-btn mgis-icon-btn--lg" title={props.theme === 'dark' ? '切成浅色' : '切成暗色'}
                aria-label="切换主题" onClick={props.onTheme}>
          {props.theme === 'dark' ? <SunIcon /> : <MoonIcon />}
        </button>
        <button className="mgis-icon-btn mgis-icon-btn--lg" title="收起侧栏"
                aria-label="收起侧栏" onClick={props.onCollapse}>
          <PanelIcon />
        </button>
      </header>

      <div className="mgis-side-actions">
        <button className="mgis-btn mgis-btn-primary mgis-btn-flex" onClick={props.onBrowse}>
          <PlusIcon /><span>连接文件夹</span>
        </button>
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
        {mounts.length === 0 && (
          <div className="mgis-empty">
            <FolderIcon size={22} />
            <div>还没有连接文件夹</div>
            <span>连上以后这里会列出能识别的栅格与矢量</span>
          </div>
        )}
        {mounts.map((mount) => dirRow(mount.tree, 0, mount, true))}

        <div className="mgis-row mgis-row--group" onClick={() => setSvcOpen((value) => !value)}>
          <span className={`mgis-row-caret${svcOpen ? ' is-open' : ''}`}><ChevronIcon /></span>
          <span className="mgis-row-icon is-service"><ServiceIcon /></span>
          <span className="mgis-row-name">服务</span>
          <span className="mgis-row-count">{BASEMAPS.length + services.length}</span>
        </div>

        {svcOpen && (
          <>
            <div className="mgis-subhead">底图<em>只读 · 单选</em></div>
            {BASEMAPS.map((base) => {
              const on = props.baseId === base.id
              return (
                <div key={base.id} role="radio" aria-checked={on}
                     className={`mgis-row mgis-row--base${on ? ' is-on' : ''}`}
                     title={`${baseMapUrl(base)}\n内置底图服务，不进图层`}
                     onClick={() => props.onBase(base.id)}>
                  <span className="mgis-row-caret" />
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
              <span className="mgis-row-caret" />
              <span className="mgis-row-icon is-none"><XIcon /></span>
              <span className="mgis-row-name">无底图</span>
            </div>

            <div className="mgis-subhead">数据服务<em>{services.length}</em></div>
            {services.length === 0 && (
              <div className="mgis-tree-empty">还没有服务：点数据行的 ⤴ 发布，或「添加服务」</div>
            )}
            {services.map((service) => (
              <div key={service.id}
                   className={`mgis-row mgis-row--svc${service.stale ? ' is-stale' : ''}`}
                   title={service.source === 'external'
                     ? `${service.url}\n点击加入地图`
                     : `${service.path}\n点击加入地图`}
                   onClick={() => props.onAddService(service)}>
                <span className="mgis-row-caret" />
                <span className={`mgis-row-icon is-service${service.source === 'external' ? ' is-external' : ''}`}>
                  <ServiceIcon />
                </span>
                <span className="mgis-row-name">{service.name}</span>
                {service.source === 'external'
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
                <span className="mgis-row-size">v{service.rev}</span>
              </div>
            ))}
          </>
        )}
      </div>

      <footer className="mgis-side-foot">
        <div className="mgis-counts">
          <span>栅格 {totalRaster}</span>
          <span>矢量 {totalVector}</span>
          <span>挡掉 {view?.counts.skipped ?? 0}</span>
          {(view?.skipped.length ?? 0) > 0 && (
            <button className="mgis-link" onClick={() => setShowSkipped((value) => !value)}>
              {showSkipped ? '收起' : '看看'}
            </button>
          )}
        </div>
        {showSkipped && view && (
          <ul className="mgis-skipped">
            {view.skipped.slice(0, 40).map((item) => (
              <li key={item.path} title={item.path}>
                {item.name} <em>{REASON_TEXT[item.reason] ?? item.reason}</em>
              </li>
            ))}
          </ul>
        )}
        <div className="mgis-side-hint">⤴ 发布成服务 · 点服务入图</div>
      </footer>
    </aside>
  )
}
