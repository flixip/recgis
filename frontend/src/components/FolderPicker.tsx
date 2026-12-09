/** 选文件夹：服务端目录树 + 面包屑，不再让用户手打路径。
 *
 * 为什么不在浏览器里用原生文件对话框：`<input webkitdirectory>` 只会给出**浏览器那台
 * 机器**的文件句柄，拿不到服务端路径；插件/远程场景下根本对不上。目录树走服务端，
 * 桌面壳以后可以换成系统原生对话框（同样返回绝对路径），上层接口不变。
 */
import { useEffect, useState } from 'react'
import { api } from '../api'
import type { BrowseDto } from '../types'

interface Props {
  roots: string[]
  onClose: () => void
  onPick: (path: string) => void
}

export function FolderPicker({ roots, onClose, onPick }: Props) {
  const [listing, setListing] = useState<BrowseDto | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = async (path?: string | null) => {
    setBusy(true)
    setError(null)
    try {
      setListing(await api.browse(path))
    } catch (exc) {
      setError((exc as Error).message)
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    load(null)
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const current = listing?.path ?? null
  const mounted = current !== null && roots.includes(current.replace(/\\/g, '/'))

  return (
    <div className="mgis-modal-mask" onClick={onClose}>
      <div className="mgis-modal" onClick={(event) => event.stopPropagation()}>
        <div className="mgis-modal-head">
          <span>选择文件夹</span>
          <button className="mgis-modal-x" onClick={onClose}>×</button>
        </div>

        <div className="mgis-crumbs">
          <button className="mgis-btn mgis-btn-sm" disabled={!listing?.parent}
                  onClick={() => load(listing?.parent ?? null)}>
            上一级
          </button>
          <button className="mgis-btn mgis-btn-sm" disabled={!current}
                  onClick={() => load(null)}>
            此电脑
          </button>
          <span className="mgis-crumb-path" title={current ?? ''}>{current ?? '此电脑'}</span>
        </div>

        {error && <div className="mgis-modal-error">{error}</div>}

        <ul className="mgis-tree">
          {listing?.entries.map((entry) => (
            <li key={entry.path} className="mgis-tree-row" onClick={() => load(entry.path)}>
              <span className="mgis-tree-icon">▸</span>
              <span className="mgis-tree-name">{entry.name}</span>
              {entry.mounted && <span className="mgis-tag">已连接</span>}
            </li>
          ))}
          {listing && listing.entries.length === 0 && (
            <li className="mgis-tree-empty">这个目录下没有子目录{mounted ? '' : '，可以直接连接'}</li>
          )}
          {listing?.truncated && <li className="mgis-tree-empty">目录太多，只列了前 300 个</li>}
        </ul>

        <div className="mgis-modal-foot">
          <span className="mgis-muted">
            {listing && current ? `${listing.files} 个文件` : ''}
          </span>
          <span className="mgis-spacer" />
          <button className="mgis-btn" onClick={onClose}>取消</button>
          <button className="mgis-btn mgis-btn-primary" disabled={!current || busy || mounted}
                  onClick={() => current && onPick(current)}>
            {mounted ? '已连接' : '连接此文件夹'}
          </button>
        </div>
      </div>
    </div>
  )
}
