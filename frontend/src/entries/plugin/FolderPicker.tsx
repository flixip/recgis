/** 连接文件夹：在侧栏里直接点目录。
 *
 * 浏览器拿不到绝对路径，所以浏览走服务端 `GET /api/catalog/browse`——那条路由空 path
 * 就是"此电脑"（列盘符），所以这里不需要任何上传/选择框。
 */
import { useEffect, useState } from 'react'
import { api } from '../../contract/api'
import type { BrowseDto } from '../../contract/types'
import { ChevronLeftIcon, FolderIcon } from '../../view/icons'
import { Btn, Empty, Row, mid } from './ui'

export function FolderPicker({ onCancel, onMount }: {
  onCancel: () => void
  onMount: (path: string) => Promise<void>
}) {
  const [data, setData] = useState<BrowseDto | null>(null)
  const [path, setPath] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let alive = true
    api.browse(path, false)
      .then((next) => { if (alive) { setData(next); setError(null) } })
      .catch((err: Error) => { if (alive) setError(err.message) })
    return () => { alive = false }
  }, [path])

  const dirs = (data?.entries ?? []).filter((entry) => entry.type === 'dir')

  async function mount() {
    if (!data?.path) return
    setBusy(true)
    try {
      await onMount(data.path)
    } catch (err) {
      setError((err as Error).message)
      setBusy(false)
    }
  }

  return (
    <div className="mgis-pl-page">
      <div className="mgis-pl-bar">
        <button type="button" className="mgis-pl-back" onClick={onCancel} title="返回">
          <ChevronLeftIcon size={13} />
        </button>
        <b className="mgis-pl-bar-title">连接文件夹</b>
      </div>
      <div className="mgis-pl-crumb">
        <button type="button" className="mgis-pl-crumb-btn"
          onClick={() => setPath(data?.parent ?? null)} disabled={!data || data.path === null}>
          <ChevronLeftIcon size={11} /> 上一级
        </button>
        <span className="mgis-pl-crumb-path">{data?.path ? mid(data.path, 38) : '此电脑'}</span>
      </div>
      <div className="mgis-pl-list is-grow">
        {error && <Empty>{error}</Empty>}
        {!error && dirs.length === 0 && <Empty>这个目录下面没有子目录</Empty>}
        {dirs.map((entry) => (
          <Row
            key={entry.path}
            icon={<FolderIcon size={13} />}
            name={entry.name}
            meta={entry.mounted ? '已在 catalog 里' : undefined}
            onClick={() => setPath(entry.path)}
          />
        ))}
      </div>
      <div className="mgis-pl-footer">
        <Btn onClick={mount} tone="primary" disabled={!data?.path || busy}>
          {busy ? '连接中…' : '连接这个文件夹'}
        </Btn>
      </div>
    </div>
  )
}
