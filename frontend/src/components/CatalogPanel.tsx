/** 目录面板：选文件夹 → 视图 → 列表。
 *
 * 这里只管"有哪些文件、点哪个"。属性详情是一个浮层（InfoDialog），
 * 不占侧栏；行上的 ＋ 是"看准了直接加图"的快捷路径，不用先开详情。
 */
import { useState } from 'react'
import type { ResourceDto, ViewDto } from '../types'

const REASON_TEXT: Record<string, string> = {
  hidden: '隐藏文件',
  junk: '垃圾文件',
  sidecar: '孤立旁车',
  unrecognized: '不认识',
  directory: '忽略目录',
}

interface Props {
  view: ViewDto | null
  roots: string[]
  selected: ResourceDto | null
  inspecting: boolean
  busy: string | null
  onBrowse: () => void
  onUnmount: (path: string) => void
  onSelect: (resource: ResourceDto) => void
  onAdd: (resource: ResourceDto) => void
}

function human(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`
}

export function CatalogPanel(props: Props) {
  const { view, roots, selected, inspecting, busy } = props
  const [showSkipped, setShowSkipped] = useState(false)

  return (
    <aside className="mgis-panel">
      <section className="mgis-card">
        <div className="mgis-card-title">文件夹</div>
        <div className="mgis-mount-row">
          <button className="mgis-btn mgis-btn-primary mgis-btn-wide"
                  onClick={props.onBrowse}>
            连接文件夹…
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
                  title={`${resource.path}\n点击查看属性`}
                  className={`mgis-item${selected?.path === resource.path ? ' is-active' : ''}`}
                  onClick={() => props.onSelect(resource)}>
                <span className={`mgis-kind mgis-kind--${resource.kind}`} />
                <span className="mgis-item-name">{resource.name}</span>
                {'has_external_overview' in resource && resource.has_external_overview && (
                  <span className="mgis-tag">.ovr</span>
                )}
                <span className="mgis-item-ops">
                  <button className="mgis-icon-btn"
                          title="加入地图"
                          aria-label={`加图：${resource.name}`}
                          disabled={busy === 'add'}
                          onClick={(event) => { event.stopPropagation(); props.onAdd(resource) }}>
                    ＋
                  </button>
                </span>
                <span className="mgis-item-size">
                  {inspecting && selected?.path === resource.path ? '…' : human(resource.size)}
                </span>
              </li>
            ))}
          </ul>
          <div className="mgis-note">点一行看属性；行尾 ＋ 直接加到地图</div>
        </section>
      )}
    </aside>
  )
}
