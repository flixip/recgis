/** 保存矢量草稿 / 分析结果：复用「添加数据」那种左起点 + 右目录浏览的弹窗，底部一行填文件名并保存。
 *
 * 目录走服务端目录树（和 /api/catalog/browse 同一条），不弹浏览器假文件框。
 */
import { useEffect, useMemo, useState } from 'react'
import { api } from '../contract/api'
import type { BrowseDto, BrowseEntry, FeatureCollection, VectorSaveDto } from '../contract/types'
import { ChevronIcon, FolderIcon } from '../view/icons'
import { Modal } from './Modal'

interface Props {
  geojson: FeatureCollection
  defaultName: string
  defaultDir?: string | null
  roots: string[]
  title?: string
  onClose: () => void
  onSaved: (saved: VectorSaveDto, path: string) => void | Promise<void>
}

const FORMATS: { id: 'geojson' | 'gpkg' | 'shp'; label: string; hint: string }[] = [
  { id: 'geojson', label: 'GeoJSON', hint: '支持点线面混合，Web 默认格式' },
  { id: 'gpkg', label: 'GeoPackage', hint: '单图层仅支持单一几何类型' },
  { id: 'shp', label: 'Shapefile', hint: '单图层仅支持单一几何类型' },
]

const baseOf = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() || path
const foldPath = (path: string) => path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
const sepOf = (dir: string) => (dir.includes('\\') ? '\\' : '/')
const joinPath = (dir: string, name: string) => {
  const trimmed = dir.replace(/[\\/]+$/, '')
  return `${trimmed}${sepOf(dir)}${name}`
}

const geometrySummary = (geojson: FeatureCollection) => {
  let point = 0; let line = 0; let polygon = 0; let other = 0
  for (const feature of geojson.features) {
    const type = feature.geometry?.type ?? ''
    if (type.includes('Point')) point += 1
    else if (type.includes('Line')) line += 1
    else if (type.includes('Polygon')) polygon += 1
    else other += 1
  }
  return { point, line, polygon, other, total: geojson.features.length }
}

const stemOf = (name: string) => name.replace(/\.(geojson|gpkg|shp)$/i, '')

interface Virtual {
  label: string
  entries: BrowseEntry[]
}

export function VectorSaveDialog({
  geojson, defaultName, defaultDir, roots, title = '保存矢量数据', onClose, onSaved,
}: Props) {
  const summary = useMemo(() => geometrySummary(geojson), [geojson])
  const [dir, setDir] = useState<string | null>(defaultDir || null)
  const [listing, setListing] = useState<BrowseDto | null>(null)
  const [virtual, setVirtual] = useState<Virtual | null>(null)
  const [browseBusy, setBrowseBusy] = useState(false)
  const [browseError, setBrowseError] = useState<string | null>(null)
  const [stem, setStem] = useState(stemOf(defaultName))
  const [format, setFormat] = useState<'geojson' | 'gpkg' | 'shp'>('geojson')
  const [overwrite, setOverwrite] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = async (path?: string | null) => {
    setBrowseBusy(true)
    setBrowseError(null)
    setVirtual(null)
    try {
      const data = await api.browse(path, true)
      setListing(data)
      setDir(data.path)
    } catch (exc) {
      if (path) {
        // 初始目录失效：退回此电脑，不让弹窗卡死
        try {
          const fallback = await api.browse(null, true)
          setListing(fallback)
          setDir(fallback.path)
          return
        } catch {
          /* 落到下面报错 */
        }
      }
      setBrowseError((exc as Error).message)
    } finally {
      setBrowseBusy(false)
    }
  }

  useEffect(() => {
    void load(defaultDir || null)
    // 初始目录只读一次；之后换目录走列表点击
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const linked = useMemo(
    () => roots.filter((root) => !defaultDir || foldPath(root) !== foldPath(defaultDir)),
    [roots, defaultDir],
  )
  const here = virtual ? null : (listing?.path ?? null)
  const crumbs = (here ?? '').split(/[\\/]/).filter(Boolean)
  const dirs = useMemo(() => (
    virtual ? virtual.entries : (listing?.entries ?? []).filter((entry) => entry.type === 'dir')
  ), [virtual, listing])

  const showConnected = () => {
    setBrowseError(null)
    setListing(null)
    setDir(null)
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
    ...(defaultDir
      ? [{
          key: 'space', label: '默认目录', title: defaultDir,
          on: !virtual && !!here && foldPath(here) === foldPath(defaultDir),
          go: () => void load(defaultDir),
        }]
      : []),
    {
      key: 'connected', label: linked.length ? `文件夹连接 ${linked.length}` : '文件夹连接',
      title: linked.length ? '接进来的目录，点一个进去' : '还没接文件夹：从「此电脑」里找',
      on: !!virtual, go: showConnected,
    },
  ]

  const where = virtual
    ? virtual.label
    : here
      ? (crumbs.length > 2 ? `…\\${crumbs.slice(-2).join('\\')}` : here)
      : '盘符'

  const filename = `${stem.trim()}.${format}`
  const targetPath = dir ? joinPath(dir, filename) : ''
  const existingFile = useMemo(() => {
    if (!listing || !stem.trim()) return false
    const lower = filename.toLowerCase()
    return (listing.entries ?? []).some((entry) => entry.type === 'file' && entry.name.toLowerCase() === lower)
  }, [listing, filename, stem])

  const changeFormat = (next: 'geojson' | 'gpkg' | 'shp') => {
    setFormat(next)
    setError(null)
    setOverwrite(false)
  }

  const submit = async () => {
    const clean = stem.trim()
    if (!clean) { setError('先填文件名'); return }
    if (/[\\/:*?"<>|]/.test(clean)) { setError('文件名不能包含 \\ / : * ? " < > |'); return }
    if (!dir) { setError('先选一个保存目录'); return }
    if (summary.total === 0) { setError('草稿里还没有要素'); return }
    if (format !== 'geojson') {
      const kinds = [summary.point > 0, summary.line > 0, summary.polygon > 0, summary.other > 0].filter(Boolean).length
      if (kinds > 1) {
        setError('GPKG / SHP 同一图层不支持点线面混合，请改用 .geojson 或按单一几何类型保存')
        return
      }
    }
    setBusy(true)
    setError(null)
    try {
      const saved = await api.vectorSave({ path: targetPath, geojson, overwrite })
      await onSaved(saved, targetPath)
    } catch (exc) {
      const message = (exc as Error).message
      setError(message)
      if (/已存在/.test(message)) setOverwrite(true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      title={title}
      subtitle={summary.total > 0
        ? `${summary.total} 个要素 · ${[summary.point && `点 ${summary.point}`, summary.line && `线 ${summary.line}`, summary.polygon && `面 ${summary.polygon}`, summary.other && `其它 ${summary.other}`].filter(Boolean).join(' / ')}`
        : '没有要素'}
      width={760}
      onClose={onClose}
    >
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
            <span className="mgis-path-where mgis-vec-save-where" title={here ?? virtual?.label ?? ''}>{where}</span>
          </div>

          <div className="mgis-path-list mgis-adddata-list">
            {browseBusy && <div className="mgis-path-note">读取目录…</div>}
            {browseError && <div className="mgis-path-note is-error">{browseError}</div>}
            {!browseBusy && !browseError && !listing && !virtual && (
              <div className="mgis-path-note">左边挑一个起点：此电脑 / 默认目录 / 文件夹连接</div>
            )}
            {dirs.map((entry) => (
              <button key={entry.path} type="button" className="mgis-path-row"
                      title={entry.path} onClick={() => void load(entry.path)}>
                <span className="mgis-path-row-icon"><FolderIcon size={13} /></span>
                <span className="mgis-path-row-name">{entry.name}</span>
                <span className="mgis-path-row-meta">{entry.mounted ? '已连接' : ''}</span>
              </button>
            ))}
            {!browseBusy && !browseError && virtual && dirs.length === 0 && (
              <div className="mgis-path-note">
                还没接文件夹：从「此电脑」里挑一个目录，或者从功能区的「数据 → 连接文件夹」接一个
              </div>
            )}
            {!browseBusy && !browseError && !virtual && listing && dirs.length === 0 && (
              <div className="mgis-path-note">这个目录下没有子目录，可以直接保存到这里</div>
            )}
            {listing?.truncated && <div className="mgis-path-note">条目太多，只列了前 300 项</div>}
          </div>
        </div>
      </div>

      <div className="mgis-vec-save-foot">
        {(error || browseError) && (
          <div className="mgis-vec-save-error">{error ?? browseError}</div>
        )}
        <div className="mgis-vec-save-line">
          <div className="mgis-vec-save-name">
            <input className="mgis-input" aria-label="文件名" placeholder="文件名" autoFocus value={stem}
                   title={targetPath || '先选一个保存目录'}
                   onChange={(event) => { setStem(event.target.value); setError(null) }}
                   onKeyDown={(event) => { if (event.key === 'Enter') void submit() }} />
            <em className="mgis-vec-save-ext">.{format}</em>
          </div>
          <select className="mgis-input mgis-vec-save-fmt" aria-label="格式" value={format}
                  title={FORMATS.find((item) => item.id === format)?.hint}
                  onChange={(event) => changeFormat(event.target.value as typeof format)}>
            {FORMATS.map((item) => (
              <option key={item.id} value={item.id}>{item.label}</option>
            ))}
          </select>
          {existingFile && (
            <label className="mgis-check mgis-vec-save-overwrite" title="目录里已有同名文件">
              <input type="checkbox" checked={overwrite}
                     onChange={(event) => setOverwrite(event.target.checked)} />
              <span>覆盖同名</span>
            </label>
          )}
          <button className="mgis-btn" disabled={busy} onClick={onClose}>取消</button>
          <button className="mgis-btn mgis-btn-primary" disabled={busy || !dir || summary.total === 0}
                  onClick={() => void submit()}>
            {busy ? '保存中…' : '保存并发布服务'}
          </button>
        </div>
      </div>
    </Modal>
  )
}