/** 目录的两个面板：文件夹、服务。
 *
 * 侧栏（sidebar / dock）和展示区（showcase）共用这一份内容，差别只在外壳：
 *  - 侧栏是"一条整列 + 页签"，两栏切换着看，每栏独占整列；
 *  - 展示区是"两块上下排"，各占一张表的高，所以两块必须能各自独立渲染。
 * 外壳换、内容不换，是这个文件存在的全部理由。
 *
 * 折叠状态、添加服务的输入框都归面板自己——它们只描述"这一栏现在长什么样"，
 * 不是应用级状态，换个外壳不该跟过去。
 */
import { useMemo, useState } from 'react'
import { BASEMAPS, baseMapUrl } from '../domain/basemap'
import {
  ChevronIcon, FolderIcon, FolderOpenIcon, GlobeIcon, MapIcon, MoreIcon, PlusIcon, PublishIcon,
  RasterIcon, ServiceIcon, TableIcon, TrashIcon, VectorIcon, XIcon,
} from '../view/icons'
import { buildMounts, type DirNode, type MountNode } from '../domain/tree'
import type { ResourceDto, ServiceDto, ViewDto } from '../contract/types'

export const MODE_LABEL: Record<string, string> = {
  rgb: 'RGB', continuous: '连续', unique: '唯一值', classes: '分级',
}

/** 目录这一整件事要用的东西。侧栏和展示区块都收这一份，别各要各的 */
export interface CatalogProps {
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
  onDelete: (resource: ResourceDto) => void
  onAddService: (service: ServiceDto) => void
  onOpenService: (service: ServiceDto) => void
  onDeleteService: (service: ServiceDto) => void
  onPublishUrl: (url: string) => void
  onBase: (id: string | null) => void
  /** 目录里的工程文件（`*.map.json`）：点一下 = 打开这张图。不传就当普通文件看属性 */
  onOpenMap?: (path: string) => void
}

function human(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`
}

/** 三个总数：侧栏底栏和展示区块头都要显示，算一份传着用 */
export function catalogCounts(roots: string[], view: ViewDto | null) {
  const mounts = buildMounts(roots, view?.resources ?? [])
  return mounts.reduce(
    (sum, item) => ({
      mounts: sum.mounts + 1,
      raster: sum.raster + item.raster,
      vector: sum.vector + item.vector,
      table: sum.table + item.table,
    }),
    { mounts: 0, raster: 0, vector: 0, table: 0 },
  )
}

/** 文件夹：连接按钮 + 一棵树。点目录行收起/展开，点文件行看属性 */
export function FilesPanel(props: CatalogProps) {
  const { view, roots, selected, inspecting, busy } = props
  const mounts = useMemo(
    () => buildMounts(roots, view?.resources ?? []),
    [roots, view?.resources],
  )
  const [folded, setFolded] = useState<Set<string>>(new Set())   // 记"收起来的"，默认全展开

  const toggleDir = (path: string) => setFolded((current) => {
    const next = new Set(current)
    if (next.has(path)) next.delete(path)
    else next.add(path)
    return next
  })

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
    const project = resource.kind === 'map'
    const openable = project && Boolean(props.onOpenMap)
    return (
      <div key={resource.path}
           className={`mgis-row mgis-row--file${active ? ' is-active' : ''}`}
           style={{ paddingLeft: 6 + depth * 13 }}
           title={openable
             ? `${resource.path}\n点一下打开这张图`
             : `${resource.path}\n点击看属性`}
           onClick={() => (openable ? props.onOpenMap?.(resource.path) : props.onSelect(resource))}>
        <span className="mgis-row-caret" />
        <span className={`mgis-row-icon is-${resource.kind}`}>
          {resource.kind === 'vector'
            ? <VectorIcon />
            : resource.kind === 'table' ? <TableIcon />
              : resource.kind === 'map' ? <MapIcon /> : <RasterIcon />}
        </span>
        <span className="mgis-row-name">{resource.name}</span>
        {resource.kind === 'mosaic' && <span className="mgis-tag">镶嵌</span>}
        {resource.kind === 'table' && <span className="mgis-tag">表</span>}
        {resource.kind === 'map' && <span className="mgis-tag">工程</span>}
        {'has_external_overview' in resource && resource.has_external_overview && (
          <span className="mgis-tag">.ovr</span>
        )}
        {!project && (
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
        )}
        {project && openable && (
          <span className="mgis-row-ops">
            <button className="mgis-icon-btn" title="打开这张图"
                    aria-label={`打开工程：${resource.name}`}
                    onClick={(event) => { event.stopPropagation(); props.onOpenMap?.(resource.path) }}>
              <MapIcon />
            </button>
          </span>
        )}
        <span className="mgis-row-size">
          {inspecting && active ? '…' : human(resource.size)}
        </span>
      </div>
    )
  }

  return (
    <div className="mgis-panel mgis-catalog-panel" role="tabpanel" aria-label="文件夹">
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
    </div>
  )
}

/** 服务：添加外部模板 + 底图单选 + 数据服务列表。表不进地图，点开看结构与列摘要 */
export function ServicesPanel(props: CatalogProps) {
  const { services, baseId } = props
  const [adding, setAdding] = useState(false)
  const [url, setUrl] = useState('')
  const [urlError, setUrlError] = useState<string | null>(null)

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

  return (
    <div className="mgis-panel mgis-catalog-panel" role="tabpanel" aria-label="服务">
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
          const on = baseId === base.id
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
        <div role="radio" aria-checked={baseId === null}
             className={`mgis-row mgis-row--base${baseId === null ? ' is-on' : ''}`}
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
    </div>
  )
}
