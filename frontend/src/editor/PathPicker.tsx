/** 选一个数据集：输入框 + 「选择」按钮，点开是一棵真的文件树。
 *
 * 为什么不用原生 datalist：它的弹层由浏览器画，宽度按最长选项撑、样式不受控，
 * 一条 100 多字符的绝对路径能把弹层拉得比面板还宽（项目里真出过）。这里自己画，
 * 尺寸、行高、省略号都在手上。
 *
 * 为什么弹层是一棵树而不是"只列已连接的栅格"：源路径本来就可以是任何位置的
 * 栅格（发布服务时并不要求它在 catalog 里），下拉只是快捷入口。所以树从一个
 * 逻辑根开始——「此电脑」和「文件夹连接」，后者就是 catalog 里已挂的那几个。
 *
 * 形状与 catalog 的 browse 一份契约：`type=dir` 进目录，`type=file` 选中回填。
 */
import { useEffect, useRef, useState } from 'react'
import { api } from '../contract/api'
import type { BrowseDto, BrowseEntry } from '../contract/types'
import {
  ChevronIcon, FolderIcon, FolderOpenIcon, RasterIcon, VectorIcon,
} from '../view/icons'

interface Props {
  value: string
  onChange: (value: string) => void
  /** 已连接的文件夹：树的第二个根 */
  roots: string[]
  /** 只列这类文件；缺省两种都列 */
  kind?: 'raster' | 'vector'
  placeholder?: string
  ariaLabel?: string
}

type View =
  | { at: 'roots' }
  | { at: 'listing'; path: string | null }

const dirOf = (path: string) => {
  const cut = Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/'))
  return cut > 1 ? path.slice(0, cut) : ''
}
const baseOf = (path: string) => path.split(/[\\/]/).pop() || path

function human(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`
}

export function PathPicker({ value, onChange, roots, kind, placeholder, ariaLabel }: Props) {
  const [open, setOpen] = useState(false)
  const [view, setView] = useState<View>({ at: 'roots' })
  const [listing, setListing] = useState<BrowseDto | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const host = useRef<HTMLDivElement>(null)

  const load = async (path: string | null) => {
    setBusy(true)
    setError(null)
    try {
      setListing(await api.browse(path, true))
      setView({ at: 'listing', path })
    } catch (cause) {
      setError((cause as Error).message)
    } finally {
      setBusy(false)
    }
  }

  /** 打开：输入框里已经指到一个目录就从那儿列，否则从两个根开始 */
  const toggle = () => {
    if (open) {
      setOpen(false)
      return
    }
    setOpen(true)
    setListing(null)
    setError(null)
    const near = value ? dirOf(value) : ''
    if (near) void load(near)
    else setView({ at: 'roots' })
  }

  // 点面板外面就关：表单里空格子多，留着弹层挡视线
  useEffect(() => {
    if (!open) return
    const onDown = (event: PointerEvent) => {
      if (!host.current?.contains(event.target as Node)) setOpen(false)
    }
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false) }
    document.addEventListener('pointerdown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  const pick = (entry: BrowseEntry) => {
    onChange(entry.path)
    setOpen(false)
  }

  const wanted = (entry: BrowseEntry) =>
    entry.type === 'file' && (kind ? entry.kind === kind : true)

  const entries = (listing?.entries ?? []).filter(
    (entry) => entry.type === 'dir' || wanted(entry),
  )

  const crumbs = (listing?.path ?? '').split(/[\\/]/).filter(Boolean)

  return (
    <div className="mgis-path" ref={host}>
      <input
        className="mgis-tool-input mgis-path-input"
        value={value}
        spellCheck={false}
        placeholder={placeholder}
        aria-label={ariaLabel}
        onChange={(event) => onChange(event.target.value)}
      />
      <button className={`mgis-path-btn${open ? ' is-on' : ''}`} type="button"
              title="选择文件" aria-label={ariaLabel ? `选择：${ariaLabel}` : '选择文件'}
              aria-expanded={open} onClick={toggle}>
        <FolderOpenIcon size={13} />
      </button>

      {open && (
        <div className="mgis-path-pop" role="dialog" aria-label="选择文件">
          <div className="mgis-path-bar">
            {view.at === 'roots' ? (
              <span className="mgis-path-crumb is-here">此电脑</span>
            ) : (
              <>
                <button className="mgis-path-crumb" type="button"
                        onClick={() => setView({ at: 'roots' })}>此电脑</button>
                <button className="mgis-path-up" type="button" title="上一级" aria-label="上一级"
                        disabled={!listing?.parent && !listing?.path}
                        onClick={() => void load(listing?.parent ?? null)}>
                  <ChevronIcon size={11} className="is-left" />
                </button>
                <span className="mgis-path-where" title={listing?.path ?? ''}>
                  {crumbs.length > 2 ? `…\\${crumbs.slice(-2).join('\\')}` : (listing?.path ?? '此电脑')}
                </span>
              </>
            )}
          </div>

          <div className="mgis-path-list">
            {busy && <div className="mgis-path-note">读取目录…</div>}
            {error && <div className="mgis-path-note is-error">{error}</div>}

            {view.at === 'roots' && (
              <>
                <button className="mgis-path-row" type="button" onClick={() => void load(null)}>
                  <span className="mgis-path-row-icon"><FolderIcon size={13} /></span>
                  <span className="mgis-path-row-name">此电脑</span>
                  <span className="mgis-path-row-meta">盘符</span>
                </button>
                <div className="mgis-path-group">
                  <span className="mgis-path-group-name">
                    文件夹连接 <em>{roots.length}</em>
                  </span>
                </div>
                {roots.map((root) => (
                  <button key={root} className="mgis-path-row is-sub" type="button"
                          title={root} onClick={() => void load(root)}>
                    <span className="mgis-path-row-icon"><FolderIcon size={13} /></span>
                    <span className="mgis-path-row-name">{baseOf(root)}</span>
                    <span className="mgis-path-row-meta">已连接</span>
                  </button>
                ))}
                {roots.length === 0 && (
                  <div className="mgis-path-note">还没连文件夹：从「此电脑」里找</div>
                )}
              </>
            )}

            {view.at === 'listing' && (
              <>
                {entries.map((entry) => (
                  <button key={entry.path} className="mgis-path-row" type="button"
                          title={entry.path}
                          onClick={() => (entry.type === 'dir' ? void load(entry.path) : pick(entry))}>
                    <span className="mgis-path-row-icon">
                      {entry.type === 'dir'
                        ? <FolderIcon size={13} />
                        : entry.kind === 'vector' ? <VectorIcon size={13} /> : <RasterIcon size={13} />}
                    </span>
                    <span className="mgis-path-row-name">{entry.name}</span>
                    <span className="mgis-path-row-meta">
                      {entry.type === 'dir'
                        ? (entry.mounted ? '已连接' : '')
                        : entry.size !== undefined ? human(entry.size) : ''}
                    </span>
                  </button>
                ))}
                {!busy && !error && entries.length === 0 && (
                  <div className="mgis-path-note">
                    这里没有{kind === 'raster' ? '栅格' : kind === 'vector' ? '矢量' : '数据'}，换个目录
                  </div>
                )}
                {listing?.truncated && <div className="mgis-path-note">条目太多，只列了前 300 个</div>}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
