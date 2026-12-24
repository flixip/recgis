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
import { useMemo, useState, type ReactNode } from 'react'
import { BASEMAPS, baseMapUrl } from '../domain/basemap'
import {
  ChevronIcon, FolderIcon, FolderOpenIcon, GlobeIcon, MapIcon, MoreIcon, PlusIcon, PublishIcon,
  RasterIcon, ServiceIcon, TableIcon, TerrainIcon, TrashIcon, VectorIcon, XIcon,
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
  /** 默认目录（工具输出默认落点）：目录里单独一棵树，不和用户连的文件夹混着 */
  space?: string
  services: ServiceDto[]
  selected: ResourceDto | null
  inspecting: boolean
  busy: string | null
  baseId: string | null
  onBrowse: () => void
  /** 直接挂一个路径（默认目录被断掉之后点它接回来） */
  onMount?: (path: string) => void
  onUnmount: (path: string) => void
  onSelect: (resource: ResourceDto) => void
  onPublish: (resource: ResourceDto) => void
  onDelete: (resource: ResourceDto) => void
  onAddService: (service: ServiceDto) => void
  onOpenService: (service: ServiceDto) => void
  onDeleteService: (service: ServiceDto) => void
  /** 添加服务的入口：面板里只在「数据服务」抬头留一个 +，表单在浮层里 */
  onAddServiceOpen?: () => void
  onPublishUrl: (url: string) => void
  onBase: (id: string | null) => void
  /** 目录里的工程文件（`*.mapjson`）：点一下 = 打开这张图。不传就当普通文件看属性 */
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

/** 数据来源：两棵树——默认目录（工具输出的默认落点）与文件夹连接。
 *
 *  以前顶上挂一个大「连接文件夹」按钮，占掉一整行，而它只在"还没连过"时有意义；
 *  现在两件事都是树里的一行：接文件夹 = 「文件夹连接」抬头右边那个 +，
 *  默认目录被断掉时点它自己就接回来。目录因此只剩"树"，没有动作条。 */
export function FilesPanel(props: CatalogProps) {
  const { view, roots, selected, inspecting, busy, space } = props
  const mounts = useMemo(
    () => buildMounts(roots, view?.resources ?? []),
    [roots, view?.resources],
  )
  const [folded, setFolded] = useState<Set<string>>(new Set())   // 记"收起来的"，默认全展开
  const [shut, setShut] = useState<Set<string>>(new Set())       // 两个组抬头自己的开合

  /** 服务端给的路径和 roots 里的可能是 `\` 也可能是 `/`：比之前先归一 */
  const norm = (path: string) => path.replace(/\\/g, '/').replace(/\/+$/, '')
  const spaceKey = space ? norm(space) : ''
  const home = spaceKey ? mounts.find((item) => item.root === spaceKey) : undefined
  const linked = mounts.filter((item) => item.root !== spaceKey)

  const toggleDir = (path: string) => setFolded((current) => {
    const next = new Set(current)
    if (next.has(path)) next.delete(path)
    else next.add(path)
    return next
  })
  const toggleGroup = (id: string) => setShut((current) => {
    const next = new Set(current)
    if (next.has(id)) next.delete(id)
    else next.add(id)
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
              : resource.kind === 'map' ? <MapIcon />
                : resource.kind === 'terrain' ? <TerrainIcon /> : <RasterIcon />}
        </span>
        <span className="mgis-row-name">{resource.name}</span>
        {resource.kind === 'mosaic' && <span className="mgis-tag">镶嵌</span>}
        {resource.kind === 'table' && <span className="mgis-tag">表</span>}
        {resource.kind === 'map' && <span className="mgis-tag">工程</span>}
        {resource.kind === 'terrain' && <span className="mgis-tag">地形</span>}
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

  /** 组抬头：caret + 图标 + 名字 + 计数，右边可选一个 +（这棵树的"添加"就在这儿） */
  const groupRow = (opts: {
    label: string
    icon: ReactNode
    open: boolean
    count?: number
    state?: string
    title?: string
    onRow: () => void
    onPlus?: () => void
    plusTitle?: string
  }) => (
    <div className="mgis-row mgis-row--group" title={opts.title} onClick={opts.onRow}>
      <span className={`mgis-row-caret${opts.open ? ' is-open' : ''}`}>
        <ChevronIcon />
      </span>
      <span className="mgis-row-icon is-group">{opts.icon}</span>
      <span className="mgis-row-name">{opts.label}</span>
      {opts.count !== undefined && (
        <span className="mgis-row-count"><em>{opts.count}</em></span>
      )}
      {opts.state && <span className="mgis-row-state">{opts.state}</span>}
      {opts.onPlus && (
        <button className="mgis-icon-btn mgis-row-add" title={opts.plusTitle ?? '添加'}
                aria-label={opts.plusTitle ?? '添加'}
                onClick={(event) => { event.stopPropagation(); opts.onPlus?.() }}>
          <PlusIcon />
        </button>
      )}
    </div>
  )

  const homeOpen = !shut.has('default')
  const linksOpen = !shut.has('links')
  const homeEmpty = home ? home.tree.dirs.length + home.tree.files.length === 0 : true
  const mountsCount = home ? 1 + linked.length : linked.length

  return (
    <div className="mgis-panel mgis-catalog-panel" role="tree" aria-label="数据来源">
      <div className="mgis-tree">
        {space && (
          <>
            {groupRow({
              label: '默认目录',
              icon: homeOpen ? <FolderOpenIcon /> : <FolderIcon />,
              open: homeOpen,
              count: home ? home.raster + home.vector + home.table + home.map : undefined,
              state: home ? undefined : '未挂载',
              title: `${space}\n工具输出的默认落点；点行展开，断掉后点它接回来`,
              onRow: () => {
                if (!home) props.onMount?.(space)
                else toggleGroup('default')
              },
            })}
            {homeOpen && home && (
              <>
                {home.tree.dirs.map((child) => dirRow(child, 1, home, false))}
                {home.tree.files.map((file) => fileRow(file, 1))}
                {homeEmpty && (
                  <div className="mgis-tree-empty">空目录：工具输出默认落这儿</div>
                )}
              </>
            )}
          </>
        )}

        {groupRow({
          label: '文件夹连接',
          icon: linksOpen ? <FolderOpenIcon /> : <FolderIcon />,
          open: linksOpen,
          count: linked.length,
          title: '接进来的本地文件夹；+ 就是「连接文件夹」',
          onRow: () => toggleGroup('links'),
          onPlus: props.onBrowse,
          plusTitle: '连接文件夹',
        })}
        {linksOpen && (
          <>
            {linked.map((mount) => dirRow(mount.tree, 1, mount, true))}
            {linked.length === 0 && (
              <div className="mgis-tree-empty">还没有连文件夹，点这一行右边的 + 接一个</div>
            )}
          </>
        )}
      </div>
    </div>
  )
}

/** 服务：底图单选 + 数据服务列表。表不进地图，点开看结构与列摘要。
 *  添加服务的表单搬去了浮层（功能区「数据 → 添加服务」也开那一层），
 *  这里只在「数据服务」抬头留一个 + 当快捷入口。 */
export function ServicesPanel(props: CatalogProps) {
  const { services, baseId } = props

  return (
    <div className="mgis-panel mgis-catalog-panel" role="tabpanel" aria-label="服务">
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
             title="先不显示底图：底图组还在，切回来点一张就行"
             onClick={() => props.onBase(null)}>
          <span className="mgis-row-icon is-none"><XIcon /></span>
          <span className="mgis-row-name">无底图</span>
        </div>

        <div className="mgis-subhead mgis-subhead--add">数据服务<em>{services.length}</em>
          {props.onAddServiceOpen && (
            <button className="mgis-icon-btn mgis-row-add" title="添加服务：粘 URL 或从已发布里挑"
                    aria-label="添加服务" onClick={props.onAddServiceOpen}>
              <PlusIcon />
            </button>
          )}
        </div>
        {services.length === 0 && (
          <div className="mgis-tree-empty">还没有服务：点数据行的 ⤴ 发布，或用「数据 → 添加服务」</div>
        )}
        {services.map((service) => {
          const isTable = service.kind === 'table'
          const isTerrain = service.kind === 'terrain'
          const isGee = service.source === 'gee'
          const isGeeVector = isGee && service.kind === 'vector'
          const geeLayers = isGee ? (service.gee?.layers ?? []) : []
          const geeInfoOnly = isGee && geeLayers.length === 0
          const sourceLine = isGeeVector
            ? `GEE 矢量资产：${service.gee?.dataset_id ?? '未知'}`
            : isGee
              ? `GEE 数据集：${service.gee?.dataset_id ?? '未知'}`
              : (service.source === 'external' ? service.url : service.path)
          const clickHint = isTable
            ? '表不是地理数据：点开看结构与列摘要'
            : isTerrain
              ? '点击加入三维地图：直接作为地形（不进叠加图层）'
              : isGeeVector
                ? '点击加入地图（本地 GeoJSON 快照）'
                : geeInfoOnly
                  ? '点击查看 getInfo 结果树'
                  : isGee
                    ? `点击加入地图（${geeLayers.length} 个输出图层）`
                    : '点击加入地图'
          return (
            <div key={service.id}
                 className={`mgis-row mgis-row--svc${service.stale ? ' is-stale' : ''}`}
                 title={`${service.name}\n${sourceLine}\n${clickHint}`}
                 onClick={() => (isTable ? props.onOpenService(service) : props.onAddService(service))}>
              <span className={`mgis-row-icon is-service${service.source === 'external' ? ' is-external' : ''}`}>
                {isTerrain ? <TerrainIcon /> : <ServiceIcon />}
              </span>
              <span className="mgis-row-name">{service.name}</span>
              {isTable
                ? <span className="mgis-tag">表</span>
                : isTerrain
                  ? <span className="mgis-tag">地形</span>
                  : isGee
                  ? <span className="mgis-tag">{isGeeVector ? 'GEE 矢量' : (geeInfoOnly ? 'GEE 结果' : `GEE ${geeLayers.length}`)}</span>
                  : service.source === 'external'
                    ? <span className="mgis-tag">外部</span>
                    : service.mode && <span className="mgis-tag">{MODE_LABEL[service.mode] ?? service.mode}</span>}
              {service.stale && <span className="mgis-tag mgis-tag--warn">失效</span>}
              <span className="mgis-row-ops">
                <button className="mgis-icon-btn"
                        title={isGeeVector ? '查看 GEE 矢量资产快照与 getInfo' : (isGee ? '编辑 GEE 服务（基于已发布配置重新发布）' : isTerrain ? '查看地形服务' : '属性与渲染参数')}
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
