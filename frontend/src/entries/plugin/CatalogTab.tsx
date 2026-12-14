/** catalog 页：上"服务"，下"文件夹连接"。
 *
 * 这两块的关系是这一页的全部语义：文件夹是**真源**（跨地图共用，连接一次全局都在），
 * 服务是**一次发布**（真源 + 渲染，入图的唯一入口）。发布动作只发生在文件上，
 * 所以文件行的动作是"属性"，发布按钮在属性面板里——窄栏的行放不下第三个按钮。
 *
 * 服务在上：真正天天点的是已发布的那几张（进图、看渲染、删掉重来），
 * 文件夹连接是一次性的配置，跌到下面去，收起也行、拖小也行。
 *
 * 下面那棵是**真树**：目录只因里面有能识别的数据才存在，空目录不占位置；
 * 行的标记、缩进（6 + depth×13）、caret/文件夹图标、行列摘要全部照搬工作台
 * `editor/CatalogPanels.tsx` 的 FilesPanel，插件页只是换了两颗动作按钮。
 * （之前按"根 + 平铺文件"渲染，子目录只作为小字排在名字下面——层级丢了。）
 */
import { useMemo, useState } from 'react'
import type { ResourceDto, ResourceKind, ServiceDto } from '../../contract/types'
import { buildMounts, type DirNode, type MountNode } from '../../domain/tree'
import {
  AttributesIcon, ChevronDownIcon, ChevronRightIcon, FolderIcon, FolderOpenIcon, MosaicIcon,
  PlusIcon, RasterIcon, ServiceIcon, TableIcon, TrashIcon, VectorIcon,
} from '../../view/icons'
import { SplitPane } from './SplitPane'
import { Btn, Empty, IconBtn, Row, bytes, mid } from './ui'
import type { Target } from './target'
import { KIND_LABEL, toneOf } from './target'

function kindIcon(kind: ResourceKind, size = 13) {
  if (kind === 'vector') return <VectorIcon size={size} />
  if (kind === 'table') return <TableIcon size={size} />
  if (kind === 'mosaic') return <MosaicIcon size={size} />
  return <RasterIcon size={size} />
}

export function CatalogTab({ roots, resources, services, busy, onOpenProps, onOpenPicker, onUnmount, onDeleteService }: {
  roots: string[]
  resources: ResourceDto[]
  services: ServiceDto[]
  busy: boolean
  onOpenProps: (target: Target) => void
  onOpenPicker: () => void
  onUnmount: (path: string) => void
  onDeleteService: (service: ServiceDto) => void
}) {
  /** 记"收起来的"，默认全展开：和侧栏树同一套约定 */
  const [folded, setFolded] = useState<Set<string>>(() => new Set())
  const mounts = useMemo(() => buildMounts(roots, resources), [roots, resources])

  const toggle = (key: string) => setFolded((current) => {
    const next = new Set(current)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    return next
  })

  const fileRow = (resource: ResourceDto, depth: number) => (
    <div
      key={resource.path}
      className="mgis-row mgis-row--file"
      style={{ paddingLeft: 6 + depth * 13 }}
      title={`${resource.path}\n点击看属性`}
      onClick={() => onOpenProps({ kind: 'file', resource })}
    >
      <span className="mgis-row-caret" />
      <span className={`mgis-row-icon is-${resource.kind}`}>{kindIcon(resource.kind)}</span>
      <span className="mgis-row-name">{resource.name}</span>
      {resource.kind === 'mosaic' && <span className="mgis-tag">镶嵌</span>}
      {resource.kind === 'table' && <span className="mgis-tag">表</span>}
      {resource.has_external_overview && <span className="mgis-tag">.ovr</span>}
      <span className="mgis-row-ops">
        <button
          type="button"
          className="mgis-icon-btn"
          title="属性"
          aria-label={`属性：${resource.name}`}
          onClick={(event) => {
            event.stopPropagation()
            onOpenProps({ kind: 'file', resource })
          }}
        >
          <AttributesIcon size={12} />
        </button>
      </span>
      <span className="mgis-row-size">{bytes(resource.size)}</span>
    </div>
  )

  const dirRow = (node: DirNode, depth: number, mount: MountNode, isRoot: boolean) => {
    const key = `${mount.root}::${node.path}`
    const open = !folded.has(key)
    const count = node.files.length + node.dirs.length

    return (
      <div key={key}>
        <div
          className={`mgis-row mgis-row--dir${isRoot ? ' is-mount' : ''}`}
          style={{ paddingLeft: 6 + depth * 13 }}
          title={isRoot ? `${mount.root}\n点击收起/展开` : `${node.name}\n点击收起/展开`}
          onClick={() => toggle(key)}
        >
          <span className={`mgis-row-caret${open ? ' is-open' : ''}`}>
            {count > 0 && <ChevronRightIcon size={9} />}
          </span>
          <span className="mgis-row-icon is-dir">
            {open ? <FolderOpenIcon size={13} /> : <FolderIcon size={13} />}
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
            <button
              type="button"
              className="mgis-icon-btn"
              title="属性"
              onClick={(event) => {
                event.stopPropagation()
                onOpenProps({ kind: 'root', path: mount.root })
              }}
            >
              <AttributesIcon size={12} />
            </button>
            {isRoot && (
              <button
                type="button"
                className="mgis-icon-btn is-danger"
                title="断开这个文件夹"
                onClick={(event) => {
                  event.stopPropagation()
                  onUnmount(mount.root)
                }}
              >
                <TrashIcon size={12} />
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

  const folderPane = mounts.length === 0
    ? (
      <Empty>
        <span>还没有连接文件夹。选一个目录，里面的栅格 / 矢量 / 表就会被认出来。</span>
        <Btn tone="ghost" onClick={onOpenPicker}><PlusIcon size={11} /> 连接文件夹</Btn>
      </Empty>
    )
    : <div className="mgis-pl-tree">{mounts.map((mount) => dirRow(mount.tree, 0, mount, true))}</div>

  const alive = services.filter((service) => !service.stale)
  const stale = services.filter((service) => service.stale)
  const [showStale, setShowStale] = useState(false)

  const serviceRow = (service: ServiceDto) => (
    <Row
      key={service.id}
      icon={<ServiceIcon size={13} />}
      name={service.name}
      badge={service.stale
        ? <span className="mgis-pl-kind is-danger">真源不在</span>
        : <span className={`mgis-pl-kind is-${toneOf(service.kind)}`}>
          {KIND_LABEL[service.kind as ResourceKind] ?? service.kind}
        </span>}
      meta={<span title={service.path ?? service.url ?? ''}>
        {service.id} · rev{service.rev}{service.path ? ` · ${mid(service.path, 24)}` : ''}
      </span>}
      onClick={() => onOpenProps({ kind: 'service', id: service.id })}
      actions={(
        <>
          <IconBtn title="属性" onClick={() => onOpenProps({ kind: 'service', id: service.id })}>
            <AttributesIcon size={12} />
          </IconBtn>
          <IconBtn title="删除服务" danger onClick={() => onDeleteService(service)}>
            <TrashIcon size={12} />
          </IconBtn>
        </>
      )}
    />
  )

  const servicePane = services.length === 0
    ? <Empty>还没有服务。文件 → 属性 → 发布成服务，它才会出现在这里、才进得了地图。</Empty>
    : (
      <div className="mgis-pl-tree">
        {alive.map(serviceRow)}
        {stale.length > 0 && (
          <>
            <Row
              icon={showStale ? <ChevronDownIcon size={10} /> : <ChevronRightIcon size={10} />}
              name={`真源不在（${stale.length}）`}
              meta="这些服务指向的文件已经不在磁盘上：删掉它们，或者把文件放回去"
              onClick={() => setShowStale((value) => !value)}
            />
            {showStale && stale.map(serviceRow)}
          </>
        )}
      </div>
    )

  return (
    <SplitPane
      // 换过一次上下顺序：旧的 `catalog` 里存的是"树占多少"，挪过来就成了
      // "树还是占大头"，跟这次调整的意图反着来。换个键，让新布局从头用默认 0.55。
      storageKey="catalog-v2"
      topTitle={`服务 · ${services.length}`}
      bottomTitle="文件夹连接"
      bottomActions={(
        <IconBtn title="连接文件夹" onClick={onOpenPicker}>
          <PlusIcon size={12} />
        </IconBtn>
      )}
      top={servicePane}
      bottom={<div className={busy ? 'is-busy' : undefined}>{folderPane}</div>}
    />
  )
}