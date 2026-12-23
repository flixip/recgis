/** 保存矢量草稿 / 分析结果：选目录、起名、选格式，写盘后交给上层发布入图。
 *
 * 目录走服务端目录树（和 FolderPicker 同一条 /api/catalog/browse），不弹浏览器假文件框。
 */
import { useEffect, useMemo, useState } from 'react'
import { api } from '../contract/api'
import type { BrowseDto, FeatureCollection, VectorSaveDto } from '../contract/types'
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
  { id: 'geojson', label: 'GeoJSON (.geojson)', hint: '支持点线面混合，Web 默认格式' },
  { id: 'gpkg', label: 'GeoPackage (.gpkg)', hint: '单图层仅支持单一几何类型' },
  { id: 'shp', label: 'Shapefile (.shp)', hint: '单图层仅支持单一几何类型' },
]

const baseOf = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() || path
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

export function VectorSaveDialog({
  geojson, defaultName, defaultDir, roots, title = '保存矢量数据', onClose, onSaved,
}: Props) {
  const summary = useMemo(() => geometrySummary(geojson), [geojson])
  const [dir, setDir] = useState<string | null>(defaultDir || null)
  const [listing, setListing] = useState<BrowseDto | null>(null)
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

  const filename = `${stem.trim()}.${format}`
  const targetPath = dir ? joinPath(dir, filename) : ''
  const existingFile = useMemo(() => {
    if (!listing || !stem.trim()) return false
    const lower = filename.toLowerCase()
    return (listing.entries ?? []).some((entry) => entry.type === 'file' && entry.name.toLowerCase() === lower)
  }, [listing, filename, stem])

  const dirs = useMemo(
    () => (listing?.entries ?? []).filter((entry) => entry.type === 'dir'),
    [listing],
  )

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
      width={620}
      onClose={onClose}
      footer={(
        <>
          <span className="mgis-muted mgis-vec-save-path" title={targetPath}>{targetPath || '未选目录'}</span>
          <span className="mgis-spacer" />
          <button className="mgis-btn" disabled={busy} onClick={onClose}>取消</button>
          <button className="mgis-btn mgis-btn-primary" disabled={busy || !dir || summary.total === 0}
                  onClick={() => void submit()}>
            {busy ? '保存中…' : '保存并发布服务'}
          </button>
        </>
      )}
    >
      <div className="mgis-modal-body mgis-vec-save">
        {roots.length > 0 && (
          <div className="mgis-crumbs">
            <span className="mgis-muted">已连接目录</span>
            {roots.map((root) => (
              <button key={root} className="mgis-btn mgis-btn-sm" title={root}
                      onClick={() => void load(root)}>{baseOf(root)}</button>
            ))}
            <button className="mgis-link" onClick={() => void load(null)}>此电脑</button>
          </div>
        )}
        <div className="mgis-crumbs">
          <button className="mgis-btn mgis-btn-sm" disabled={!listing?.parent || browseBusy}
                  onClick={() => void load(listing?.parent ?? null)}>上一级</button>
          <span className="mgis-crumb-path" title={dir ?? ''}>{dir ?? '此电脑'}</span>
        </div>

        {(browseError || error) && (
          <div className="mgis-modal-error">{error ?? browseError}</div>
        )}

        <ul className="mgis-tree mgis-vec-save-dirs">
          {dirs.map((entry) => (
            <li key={entry.path} className="mgis-tree-row" title={entry.path}
                onClick={() => void load(entry.path)}>
              <span className="mgis-tree-icon">▸</span>
              <span className="mgis-tree-name">{entry.name}</span>
              {entry.mounted && <span className="mgis-tag">已连接</span>}
            </li>
          ))}
          {!browseBusy && listing && dirs.length === 0 && (
            <li className="mgis-tree-empty">这个目录下没有子目录，可以直接保存到这里</li>
          )}
          {browseBusy && <li className="mgis-tree-empty">读取目录…</li>}
          {listing?.truncated && <li className="mgis-tree-empty">目录项太多，只列了前 300 项</li>}
        </ul>

        <div className="mgis-vec-save-form">
          <label className="mgis-vec-save-row">
            <span>文件名</span>
            <input className="mgis-input" autoFocus value={stem}
                   onChange={(event) => { setStem(event.target.value); setError(null) }}
                   onKeyDown={(event) => { if (event.key === 'Enter') void submit() }} />
            <em>.{format}</em>
          </label>
          <label className="mgis-vec-save-row">
            <span>格式</span>
            <select className="mgis-input" value={format}
                    onChange={(event) => changeFormat(event.target.value as typeof format)}>
              {FORMATS.map((item) => (
                <option key={item.id} value={item.id}>{item.label}</option>
              ))}
            </select>
          </label>
          <div className="mgis-vec-save-note">
            {FORMATS.find((item) => item.id === format)?.hint}
            {' · '}坐标系 WGS84 (EPSG:4326)
          </div>
          {existingFile && (
            <label className="mgis-check mgis-vec-save-overwrite">
              <input type="checkbox" checked={overwrite}
                     onChange={(event) => setOverwrite(event.target.checked)} />
              <span>覆盖已存在的同名文件</span>
            </label>
          )}
        </div>
      </div>
    </Modal>
  )
}