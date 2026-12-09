/** 目录面板：mount → 视图 → 选中 → 查资格 → 转化/删除 → 加入地图。 */
import { useState } from 'react'
import type { CogStateDto, ResourceDto, ViewDto } from '../types'

const REASON_TEXT: Record<string, string> = {
  hidden: '隐藏文件',
  junk: '垃圾文件',
  sidecar: '孤立旁车',
  unrecognized: '不认识',
  directory: '忽略目录',
}

const SOURCE_TEXT: Record<string, string> = {
  internal: '内嵌概览',
  external: '外挂 .ovr',
  none: '无概览',
}

interface Props {
  view: ViewDto | null
  roots: string[]
  selected: ResourceDto | null
  state: CogStateDto | null
  busy: string | null
  onMount: (path: string) => void
  onUnmount: (path: string) => void
  onSelect: (resource: ResourceDto) => void
  onAdd: (resource: ResourceDto) => void
  onConvert: (mode: 'auto' | 'external' | 'internal' | 'cog') => void
  onDelete: (resource: ResourceDto) => void
}

function human(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`
}

export function CatalogPanel(props: Props) {
  const { view, roots, selected, state, busy } = props
  const [draft, setDraft] = useState('')
  const [showSkipped, setShowSkipped] = useState(false)

  const connect = () => {
    const path = draft.trim()
    if (path) props.onMount(path)
  }

  return (
    <aside className="mgis-panel">
      <section className="mgis-card">
        <div className="mgis-card-title">连接文件夹</div>
        <div className="mgis-mount-row">
          <input
            className="mgis-input"
            value={draft}
            placeholder="E:\data\影像 或 /data/tifs"
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => { if (event.key === 'Enter') connect() }}
          />
          <button className="mgis-btn mgis-btn-primary" onClick={connect} disabled={busy === 'mount'}>
            连接
          </button>
        </div>
        {roots.length > 0 && (
          <div className="mgis-roots">
            {roots.map((root) => (
              <span className="mgis-root" key={root} title={root}>
                <span className="mgis-root-text">{root}</span>
                <button className="mgis-root-x" title="摘掉" onClick={() => props.onUnmount(root)}>×</button>
              </span>
            ))}
          </div>
        )}
        {view && (
          <div className="mgis-counts">
            栅格 {view.counts.raster} · 矢量 {view.counts.vector} · 挡掉 {view.counts.skipped}
            {view.skipped.length > 0 && (
              <button className="mgis-link" onClick={() => setShowSkipped((value) => !value)}>
                {showSkipped ? '收起' : '看看挡掉了什么'}
              </button>
            )}
          </div>
        )}
        {showSkipped && view && (
          <ul className="mgis-skipped">
            {view.skipped.slice(0, 40).map((item) => (
              <li key={item.path} title={item.path}>
                {item.name} <em>{REASON_TEXT[item.reason] ?? item.reason}</em>
              </li>
            ))}
          </ul>
        )}
      </section>

      {view && view.resources.length > 0 && (
        <section className="mgis-card mgis-grow">
          <div className="mgis-card-title">资源（{view.resources.length}）</div>
          <ul className="mgis-list">
            {view.resources.map((resource) => (
              <li key={resource.path}
                  className={`mgis-item${selected?.path === resource.path ? ' is-active' : ''}`}
                  onClick={() => props.onSelect(resource)}>
                <span className={`mgis-kind mgis-kind--${resource.kind}`} />
                <span className="mgis-item-name" title={resource.path}>{resource.name}</span>
                {'has_external_overview' in resource && resource.has_external_overview && (
                  <span className="mgis-tag">.ovr</span>
                )}
                <span className="mgis-item-size">{human(resource.size)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {selected && (
        <section className="mgis-card">
          <div className="mgis-card-title" title={selected.path}>{selected.name}</div>
          {busy === 'inspect' && <div className="mgis-muted">检查中…</div>}
          {state && (
            <>
              <div className="mgis-badges">
                <span className={`mgis-badge${state.ready ? ' ok' : ' warn'}`}>
                  {state.ready ? '可入图' : '缺概览'}
                </span>
                <span className="mgis-badge">{SOURCE_TEXT[state.source]}</span>
                <span className="mgis-badge">{state.is_cog ? 'COG' : '非 COG'}</span>
                {state.overviews.length > 0 && (
                  <span className="mgis-badge">ovr {state.overviews.join('/')}</span>
                )}
              </div>
              <div className="mgis-meta">
                {state.shape[1]} × {state.shape[0]} · {state.bands} 波段 · {state.driver ?? '未知驱动'}
              </div>
              {state.advice && <div className="mgis-advice">{state.advice}</div>}
            </>
          )}
          <div className="mgis-actions">
            <button className="mgis-btn mgis-btn-primary"
                    disabled={busy === 'add'}
                    onClick={() => props.onAdd(selected)}>
              加入地图
            </button>
            <button className="mgis-btn" disabled={!state || busy === 'convert'}
                    title="内部优先：已有内嵌就继续内嵌，否则外挂"
                    onClick={() => props.onConvert('auto')}>
              补概览
            </button>
            <button className="mgis-btn" disabled={!state || busy === 'convert'}
                    onClick={() => props.onConvert('cog')}>
              转 COG
            </button>
            <button className="mgis-btn mgis-btn-danger" disabled={busy === 'delete'}
                    onClick={() => props.onDelete(selected)}>
              删除
            </button>
          </div>
        </section>
      )}
    </aside>
  )
}
