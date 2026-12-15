/** 添加数据：从这台机器上挑一个文件，加进这张图。
 *
 *  左边就三个起点——此电脑 / 默认目录 / 文件夹连接，平铺、不展开（展开这动作交给右边，
 *  免得一列上又是箭头又是缩进）。**全部按需读**：点谁才读谁，不预先扫盘（从 C: 里找 tif
 *  这种事，扫一遍能把界面拖死）；认不出来的文件服务端就不返回，所以这边只看得见能入图的
 *  东西（tif/cog、geojson/shp、csv/xlsx、.mapjson）。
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

/** 文件夹连接不是磁盘上的目录，凑一个"虚拟的一层"给右边列 */
interface Virtual {
  label: string
  entries: BrowseEntry[]
}

const baseOf = (path: string) => path.split(/[\\/]/).pop() || path
/** 同一个目录从不同地方进来要认成同一个，比的时候统一斜杠和大小写 */
const foldPath = (path: string) => path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()

function human(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`
}

export function AddDataDialog(props: Props) {
  const [listing, setListing] = useState<BrowseDto | null>(null)
  const [virtual, setVirtual] = useState<Virtual | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  /** 右边读一个目录（null = 此电脑，只回盘符）。懒：只有点到才读 */
  const load = async (path: string | null) => {
    setBusy(true)
    setError(null)
    setVirtual(null)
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
  const rows = virtual ? virtual.entries : (listing?.entries ?? [])

  const showConnected = () => {
    setError(null)
    setListing(null)
    setVirtual({
      label: `文件夹连接 ${linked.length}`,
      entries: linked.map((path) => ({
        type: 'dir', name: baseOf(path), path, mounted: true,
      }) as BrowseEntry),
    })
  }

  const starts: Array<{ key: string; label: string; title: string; on: boolean; go: () => void }> = [
    {
      key: 'pc', label: '此电脑', title: '按需读：点哪一节才列哪一节',
      on: !virtual && listing !== null && here === null,
      go: () => void load(null),
    },
    ...(props.space
      ? [{
          key: 'space', label: '默认目录', title: props.space,
          on: !virtual && !!here && foldPath(here) === foldPath(props.space),
          go: () => void load(props.space),
        }]
      : []),
    {
      key: 'connected', label: linked.length ? `文件夹连接 ${linked.length}` : '文件夹连接',
      title: linked.length ? '接进来的目录，点一个进去' : '还没接文件夹：从「此电脑」里找',
      on: !!virtual, go: showConnected,
    },
  ]

  const icon = (entry: BrowseEntry) => {
    if (entry.type === 'dir') return <FolderIcon size={13} />
    if (entry.kind === 'vector') return <VectorIcon size={13} />
    if (entry.kind === 'table') return <TableIcon size={13} />
    if (entry.kind === 'map') return <MapIcon size={13} />
    return <RasterIcon size={13} />
  }

  const where = virtual
    ? virtual.label
    : here
      ? (crumbs.length > 2 ? `…\\${crumbs.slice(-2).join('\\')}` : here)
      : '盘符'

  return (
    <Modal title="添加数据" subtitle="从这台机器上挑一个文件，加进这张图" width={760}
           onClose={props.onClose}>
      <div className="mgis-adddata">
        <div className="mgis-adddata-roots" role="list" aria-label="从哪儿找">
          {starts.map((start) => (
            <button key={start.key} type="button" title={start.title} role="listitem"
                    className={`mgis-path-row${start.on ? ' is-on' : ''}`}
                    onClick={start.go}>
              <span className="mgis-path-row-icon"><FolderIcon size={13} /></span>
              <span className="mgis-path-row-name">{start.label}</span>
            </button>
          ))}
        </div>

        <div className="mgis-adddata-main">
          <div className="mgis-path-bar">
            <button className="mgis-path-crumb" type="button"
                    onClick={() => void load(null)}>此电脑</button>
            <button className="mgis-path-up" type="button" title="上一级" aria-label="上一级"
                    disabled={virtual !== null || (!listing?.parent && !here)}
                    onClick={() => void load(listing?.parent ?? null)}>
              <ChevronIcon size={11} className="is-left" />
            </button>
            <span className="mgis-path-where" title={here ?? virtual?.label ?? ''}>{where}</span>
          </div>

          <div className="mgis-path-list mgis-adddata-list">
            {busy && <div className="mgis-path-note">读取目录…</div>}
            {error && <div className="mgis-path-note is-error">{error}</div>}
            {!busy && !error && !listing && !virtual && (
              <div className="mgis-path-note">左边挑一个起点：此电脑 / 默认目录 / 文件夹连接</div>
            )}
            {rows.map((entry) => (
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
            {!busy && !error && !listing && virtual && rows.length === 0 && (
              <div className="mgis-path-note">
                还没接文件夹：从「此电脑」里挑一个目录，或者从功能区的「数据 → 连接文件夹」接一个
              </div>
            )}
            {!busy && !error && listing && rows.length === 0 && (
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