/** 选文件夹 / 选工程文件：服务端目录树 + 面包屑，不再让用户手打路径。
 *
 * 为什么不在浏览器里用原生文件对话框：`<input webkitdirectory>` 只会给出**浏览器那台
 * 机器**的文件句柄，拿不到服务端路径；插件/远程场景下根本对不上。目录树走服务端，
 * 桌面壳以后可以换成系统原生对话框（同样返回绝对路径），上层接口不变。
 *
 * 两种模式同一棵树：`dir` 选一个文件夹去连接；`map` 选一份 `*.map.json` 打开那张图
 * （`*.map.json` 是工程文件的格式，判据在后端 Rule 那一条，这里不另抄后缀表）。
 */
import { useEffect, useState } from 'react'
import { api } from '../contract/api'
import type { BrowseDto } from '../contract/types'
import { Modal } from './Modal'

interface Props {
  roots: string[]
  onClose: () => void
  onPick: (path: string) => void
  /** 选什么：文件夹（缺省）还是工程文件 */
  mode?: 'dir' | 'map'
}

const baseOf = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() || path

export function FolderPicker({ roots, onClose, onPick, mode = 'dir' }: Props) {
  const pickFile = mode === 'map'
  const [listing, setListing] = useState<BrowseDto | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = async (path?: string | null) => {
    setBusy(true)
    setError(null)
    try {
      setListing(await api.browse(path, pickFile))
    } catch (exc) {
      setError((exc as Error).message)
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    load(null)
  }, [])

  const current = listing?.path ?? null
  const mounted = current !== null && roots.includes(current.replace(/\\/g, '/'))
  /** 工程模式下能点的行：目录（进去看）+ 工程文件（选中就拿走） */
  const entries = (listing?.entries ?? []).filter(
    (entry) => entry.type === 'dir' || !pickFile || entry.kind === 'map',
  )

  return (
    <Modal
      title={pickFile ? '打开工程文件' : '选择文件夹'}
      width={560}
      onClose={onClose}
      footer={
        <>
          <span className="mgis-muted">
            {listing && current ? `${entries.length} 项` : ''}
          </span>
          <span className="mgis-spacer" />
          {pickFile ? (
            <button className="mgis-btn" onClick={onClose}>取消</button>
          ) : (
            <>
              <button className="mgis-btn" onClick={onClose}>取消</button>
              <button className="mgis-btn mgis-btn-primary" disabled={!current || busy || mounted}
                      onClick={() => current && onPick(current)}>
                {mounted ? '已连接' : '连接此文件夹'}
              </button>
            </>
          )}
        </>
      }
    >
      <div className="mgis-modal-body">
        {/* 已连接的文件夹排在最前：默认空间（`.minigis/workspace`）是隐藏目录，
            从"此电脑"一层层点下来根本进不去——这里给一条直路 */}
        {roots.length > 0 && (
          <div className="mgis-crumbs">
            <span className="mgis-muted">文件夹连接</span>
            {roots.map((root) => (
              <button key={root} className="mgis-btn mgis-btn-sm" title={root}
                      onClick={() => void load(root)}>
                {baseOf(root)}
              </button>
            ))}
          </div>
        )}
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
          {entries.map((entry) => (
            <li key={entry.path} className="mgis-tree-row"
                title={entry.path}
                onClick={() => (entry.type === 'file' ? onPick(entry.path) : void load(entry.path))}>
              <span className="mgis-tree-icon">{entry.type === 'dir' ? '▸' : '▪'}</span>
              <span className="mgis-tree-name">{entry.name}</span>
              {entry.mounted && <span className="mgis-tag">已连接</span>}
              {entry.kind === 'map' && <span className="mgis-tag">工程</span>}
            </li>
          ))}
          {listing && entries.length === 0 && (
            <li className="mgis-tree-empty">
              {pickFile
                ? '这个目录下没有工程文件（*.map.json）'
                : `这个目录下没有子目录${mounted ? '' : '，可以直接连接'}`}
            </li>
          )}
          {listing?.truncated && <li className="mgis-tree-empty">目录太多，只列了前 300 个</li>}
        </ul>
      </div>
    </Modal>
  )
}