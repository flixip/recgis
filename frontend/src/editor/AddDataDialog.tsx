/** 添加数据：从这台机器上挑一个文件，加进这张图。
 *
 *  左边是一棵树，三个起点平级——此电脑 / 默认目录 / 文件夹连接。**全部按需读**：哪一节
 *  展开才去列哪一节（从 C: 里找 tif 这种事，扫一遍能把界面拖死），认不出来的文件服务端
 *  就不返回，所以这边只看得见能入图的东西（tif/cog、geojson/shp、csv/xlsx、.mapjson）。
 *
 *  选中之后：地图工程（.mapjson）走"打开这张图"，其它走"发布成服务并上图"——
 *  图上的一层本来就是服务，这条链路和目录里点 ⤴ 是同一条。
 */
import { useState } from 'react'
import { api } from '../contract/api'
import { Modal } from './Modal'
import type { BrowseDto, BrowseEntry } from '../contract/types'
import {
  ChevronIcon, FolderIcon, MapIcon, RasterIcon, TableIcon, VectorIcon,
} from '../view/icons'

interface Props {
  /** 默认目录（工具输出的默认落点）：和「文件夹连接」分开列 */
  space: string
  /** 已连接的文件夹 */
  roots: string[]
  /** 选中一个文件：工程交给 "打开"，数据交给 "发布并上图" */
  onPick: (path: string, kind: string) => void
  onClose: () => void
}

interface Node {
  key: string
  label: string
  /** 这一节要读的目录；null = 只读盘符 */
  path: string | null
  title?: string
  /** 子节点是现成的（文件夹连接那几个根），不用读盘 */
  fixed?: string[]
  /** 连一个子节点都不许展开（文件夹连接为空时） */
  leaf?: boolean
}

const PC = '@pc'
const CONNECTED = '@connected'

const baseOf = (path: string) => path.split(/[\\/]/).pop() || path
/** 同一个目录从不同地方进来要认成同一个节点，键里统一斜杠和大小写 */
const foldPath = (path: string) => path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()

function human(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`
}

export function AddDataDialog(props: Props) {
  const [listing, setListing] = useState<BrowseDto | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  /** 树上展开过的节点：键是目录，值是那一层的子目录（只留目录，文件在右边） */
  const [kids, setKids] = useState<Record<string, BrowseEntry[] | 'loading'>>({})
  const [openSet, setOpenSet] = useState<Record<string, boolean>>({})

  /** 右边读一个目录（null = 此电脑，只回盘符）。懒：只有点到才读 */
  const load = async (path: string | null) => {
    setBusy(true)
    setError(null)
    try {
      setListing(await api.browse(path, true))
    } catch (cause) {
      setError((cause as Error).message)
    } finally {
      setBusy(false)
    }
  }

  /** 展开一节：第一次展开才去读，之后走缓存 */
  const expand = async (key: string, path: string | null) => {
    setOpenSet((prev) => ({ ...prev, [key]: true }))
    if (kids[key]) return
    setKids((prev) => ({ ...prev, [key]: 'loading' }))
    try {
      const data = await api.browse(path, true)
      setKids((prev) => ({ ...prev, [key]: data.entries.filter((entry) => entry.type === 'dir') }))
    } catch {
      setKids((prev) => ({ ...prev, [key]: [] }))
    }
  }

  const toggle = (key: string, path: string | null) => {
    if (openSet[key]) {
      setOpenSet((prev) => ({ ...prev, [key]: false }))
      return
    }
    void expand(key, path)
  }

  const linked = props.roots.filter((root) => root !== props.space)
  const here = listing?.path ?? null
  const crumbs = (here ?? '').split(/[\\/]/).filter(Boolean)

  const roots: Node[] = [
    { key: PC, label: '此电脑', path: null, title: '按需读：展开哪一节，才列哪一节' },
    ...(props.space
      ? [{ key: foldPath(props.space), label: '默认目录', path: props.space, title: props.space }]
      : []),
    {
      key: CONNECTED,
      label: linked.length ? `文件夹连接 ${linked.length}` : '文件夹连接',
      path: null,
      title: linked.length ? '接进来的目录，展开才读' : '还没接文件夹：从「此电脑」里找',
      fixed: linked,
      leaf: linked.length === 0,
    },
  ]

  const icon = (entry: BrowseEntry) => {
    if (entry.type === 'dir') return <FolderIcon size={13} />
    if (entry.kind === 'vector') return <VectorIcon size={13} />
    if (entry.kind === 'table') return <TableIcon size={13} />
    if (entry.kind === 'map') return <MapIcon size={13} />
    return <RasterIcon size={13} />
  }

  /** 树的一行 + 它展开出来的子行 */
  const treeRow = (node: Node, depth: number) => {
    const open = !!openSet[node.key]
    const fixed = node.fixed
    const children: Node[] = fixed
      ? fixed.map((path) => ({
          key: foldPath(path), label: baseOf(path), path, title: path,
        }))
      : (kids[node.key] && kids[node.key] !== 'loading' ? kids[node.key] as BrowseEntry[] : [])
          .map((entry) => ({ key: foldPath(entry.path), label: entry.name, path: entry.path }))
    const canOpen = !node.leaf
    const on = node.path
      ? !!here && foldPath(here) === foldPath(node.path)
      : node.key === PC && listing !== null && here === null
    const loadingKid = kids[node.key] === 'loading'

    return (
      <div key={`${node.key}:${depth}`}>
        <div className={`mgis-ad-node${on ? ' is-on' : ''}`}
             style={{ paddingLeft: 4 + depth * 13 }}>
          {canOpen ? (
            <button type="button" className={`mgis-ad-caret${open ? ' is-open' : ''}`}
                    aria-label={open ? '收起' : '展开'} aria-expanded={open}
                    onClick={() => toggle(node.key, node.path)}>
              <ChevronIcon size={10} />
            </button>
          ) : <span className="mgis-ad-caret is-blank" />}
          <button type="button" className="mgis-ad-name" title={node.title ?? node.label}
                  onClick={() => {
                    if (node.path || node.key === PC) void load(node.path)
                    if (canOpen && !open) void expand(node.key, node.path)
                  }}>
            <FolderIcon size={13} />
            <span>{node.label}</span>
          </button>
        </div>
        {open && loadingKid && <div className="mgis-path-note" style={{ paddingLeft: 22 + depth * 13 }}>读取…</div>}
        {open && !loadingKid && children.length === 0 && (
          <div className="mgis-path-note" style={{ paddingLeft: 22 + depth * 13 }}>没有子目录</div>
        )}
        {open && children.map((child) => treeRow(child, depth + 1))}
      </div>
    )
  }

  return (
    <Modal title="添加数据" subtitle="从这台机器上挑一个文件，加进这张图" width={760}
           onClose={props.onClose}>
      <div className="mgis-adddata">
        <div className="mgis-adddata-roots" role="tree" aria-label="从哪儿找">
          {roots.map((node) => treeRow(node, 0))}
        </div>

        <div className="mgis-adddata-main">
          <div className="mgis-path-bar">
            <button className="mgis-path-crumb" type="button"
                    onClick={() => void load(null)}>此电脑</button>
            <button className="mgis-path-up" type="button" title="上一级" aria-label="上一级"
                    disabled={!listing?.parent && !here}
                    onClick={() => void load(listing?.parent ?? null)}>
              <ChevronIcon size={11} className="is-left" />
            </button>
            <span className="mgis-path-where" title={here ?? ''}>
              {here
                ? (crumbs.length > 2 ? `…\\${crumbs.slice(-2).join('\\')}` : here)
                : '盘符'}
            </span>
          </div>

          <div className="mgis-path-list mgis-adddata-list">
            {busy && <div className="mgis-path-note">读取目录…</div>}
            {error && <div className="mgis-path-note is-error">{error}</div>}
            {!busy && !error && !listing && (
              <div className="mgis-path-note">左边挑一个起点：此电脑 / 默认目录 / 文件夹连接</div>
            )}
            {(listing?.entries ?? []).map((entry) => (
              <button key={entry.path} type="button" className="mgis-path-row"
                      title={entry.path}
                      onClick={() => (entry.type === 'dir'
                        ? void load(entry.path)
                        : props.onPick(entry.path, entry.kind ?? 'raster'))}>
                <span className="mgis-path-row-icon">{icon(entry)}</span>
                <span className="mgis-path-row-name">{entry.name}</span>
                <span className="mgis-path-row-meta">
                  {entry.type === 'dir'
                    ? (entry.mounted ? '已连接' : '')
                    : entry.size !== undefined ? human(entry.size) : ''}
                </span>
              </button>
            ))}
            {!busy && !error && listing && listing.entries.length === 0 && (
              <div className="mgis-path-note">
                这里没有能入图的文件（tif / geojson / csv / .mapjson …）
              </div>
            )}
            {listing?.truncated && <div className="mgis-path-note">条目太多，只列了前 300 个</div>}
          </div>
        </div>
      </div>
    </Modal>
  )
}