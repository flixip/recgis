/** catalog 页：上"文件夹连接"，下"服务"。
 *
 * 这两块的关系是这一页的全部语义：文件夹是**真源**（跨地图共用，连接一次全局都在），
 * 服务是**一次发布**（真源 + 渲染，入图的唯一入口）。发布动作只发生在文件上，
 * 所以文件行的动作是"属性"，发布按钮在属性面板里——窄栏的行放不下第三个按钮。
 */
import { useState } from 'react'
import type { ResourceDto, ResourceKind, ServiceDto } from '../../contract/types'
import {
  ChevronDownIcon, ChevronRightIcon, FolderIcon, MosaicIcon, PanelIcon,
  RasterIcon, ServiceIcon, TableIcon, TrashIcon, VectorIcon, PlusIcon,
} from '../../view/icons'
import { SplitPane } from './SplitPane'
import { Empty, IconBtn, Row, mid } from './ui'
import type { Target } from './target'
import { KIND_LABEL, KIND_TONE, toneOf } from './target'

function kindIcon(kind: ResourceKind, size = 13) {
  if (kind === 'vector') return <VectorIcon size={size} />
  if (kind === 'table') return <TableIcon size={size} />
  if (kind === 'mosaic') return <MosaicIcon size={size} />
  return <RasterIcon size={size} />
}

const baseName = (path: string) => path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path

/** 文件在根下的一级子目录（根直接放文件就是空串，不占一行小字） */
function subFolder(root: string, path: string): string {
  const rest = path.slice(root.length).replace(/^[\\/]+/, '')
  const cut = rest.search(/[\\/]/)
  return cut < 0 ? '' : rest.slice(0, cut)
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
  const [open, setOpen] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(roots.map((root) => [root, true])))

  const toggle = (root: string) => setOpen((prev) => ({ ...prev, [root]: !prev[root] }))

  const folderPane = roots.length === 0
    ? <Empty>还没有连接文件夹。点右上角的 ＋ 选一个目录，里面的栅格/矢量/表就会被认出来。</Empty>
    : (
      <div className="mgis-pl-tree">
        {roots.map((root) => {
          const children = resources
            .filter((item) => item.path.startsWith(root))
            .sort((left, right) => left.name.localeCompare(right.name))
          const expanded = open[root] !== false
          return (
            <div key={root} className="mgis-pl-tree-group">
              <Row
                icon={expanded ? <FolderIcon size={13} /> : <FolderIcon size={13} />}
                name={(
                  <span className="mgis-pl-caret-inline">
                    {expanded ? <ChevronDownIcon size={9} /> : <ChevronRightIcon size={9} />}
                    {baseName(root)}
                  </span>
                )}
                meta={<span title={root}>{children.length} 个资源</span>}
                onClick={() => toggle(root)}
                actions={(
                  <>
                    <IconBtn title="属性" onClick={() => onOpenProps({ kind: 'root', path: root })}>
                      <PanelIcon size={12} />
                    </IconBtn>
                    <IconBtn title="断开这个文件夹" danger onClick={() => onUnmount(root)}>
                      <TrashIcon size={12} />
                    </IconBtn>
                  </>
                )}
              />
              {expanded && children.length === 0 && (
                <div className="mgis-pl-empty is-inset">这个目录里没有认得出的数据</div>
              )}
              {expanded && children.map((item) => {
                const folder = subFolder(root, item.path)
                return (
                  <Row
                    key={item.path}
                    icon={kindIcon(item.kind)}
                    name={item.name}
                    badge={(
                      <span className={`mgis-pl-kind is-${KIND_TONE[item.kind]}`}>{KIND_LABEL[item.kind]}</span>
                    )}
                    meta={folder || undefined}
                    onClick={() => onOpenProps({ kind: 'file', resource: item })}
                    actions={(
                      <IconBtn title="属性" onClick={() => onOpenProps({ kind: 'file', resource: item })}>
                        <PanelIcon size={12} />
                      </IconBtn>
                    )}
                  />
                )
              })}
            </div>
          )
        })}
      </div>
    )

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
            <PanelIcon size={12} />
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
      storageKey="catalog"
      topTitle="文件夹连接"
      bottomTitle={`服务 · ${services.length}`}
      topActions={(
        <IconBtn title="连接文件夹" onClick={onOpenPicker}>
          <PlusIcon size={12} />
        </IconBtn>
      )}
      top={<div className={busy ? 'is-busy' : undefined}>{folderPane}</div>}
      bottom={servicePane}
    />
  )
}
