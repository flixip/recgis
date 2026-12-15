/** 添加数据：从这台机器上挑一个文件，加进这张图。
 *
 *  三个入口——此电脑 / 默认目录 / 文件夹连接。**一律按需读**：点开哪个目录才去列哪个，
 *  不预先扫盘（从 C: 里找 tif 这种事，扫一遍能把界面拖死）；认不出来的文件服务端就
 *  不返回，所以这边只看得见能入图的东西（tif/cog、geojson/shp、csv/xlsx、.mapjson）。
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

const baseOf = (path: string) => path.split(/[\\/]/).pop() || path

function human(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`
}

export function AddDataDialog(props: Props) {
  const [listing, setListing] = useState<BrowseDto | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  /** 读一个目录（null = 此电脑，只回盘符）。懒：只有点了才读 */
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

  const linked = props.roots.filter((root) => root !== props.space)
  const here = listing?.path ?? null
  const crumbs = (here ?? '').split(/[\\/]/).filter(Boolean)

  const icon = (entry: BrowseEntry) => {
    if (entry.type === 'dir') return <FolderIcon size={13} />
    if (entry.kind === 'vector') return <VectorIcon size={13} />
    if (entry.kind === 'table') return <TableIcon size={13} />
    if (entry.kind === 'map') return <MapIcon size={13} />
    return <RasterIcon size={13} />
  }

  const rootRow = (opts: {
    label: string
    title: string
    on: boolean
    onClick: () => void
    sub?: boolean
  }) => (
    <button type="button" title={opts.title}
            className={`mgis-path-row${opts.sub ? ' is-sub' : ''}${opts.on ? ' is-on' : ''}`}
            onClick={opts.onClick}>
      <span className="mgis-path-row-icon"><FolderIcon size={13} /></span>
      <span className="mgis-path-row-name">{opts.label}</span>
    </button>
  )

  return (
    <Modal title="添加数据" subtitle="从这台机器上挑一个文件，加进这张图" width={720}
           onClose={props.onClose}>
      <div className="mgis-adddata">
        <div className="mgis-adddata-roots" role="tree" aria-label="从哪儿找">
          {rootRow({
            label: '此电脑', title: '按需读盘符和目录，不会预先扫盘',
            on: listing !== null && here === null,
            onClick: () => void load(null),
          })}
          {props.space && rootRow({
            label: '默认目录', title: props.space, sub: true,
            on: here !== null && here === props.space,
            onClick: () => void load(props.space),
          })}
          <div className="mgis-path-group">
            <span className="mgis-path-group-name">文件夹连接 <em>{linked.length}</em></span>
          </div>
          {linked.map((root) => rootRow({
            label: baseOf(root), title: root, sub: true, on: here === root,
            onClick: () => void load(root),
          }))}
          {linked.length === 0 && (
            <div className="mgis-path-note">还没连文件夹：从「此电脑」里找</div>
          )}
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