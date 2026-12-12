/** 目录面板：文件夹 → 两个页签（资源 / 服务）。
 *
 * 资源 = 数据真源，点开看属性、发布成服务；
 * 服务 = 入图的唯一入口。服务页签里再分两组，因为它们的"能干什么"不一样：
 *  - 底图服务：内置在 BASEMAPS 里的只读瓦片，不能删、不能改渲染、不进图层（单选）；
 *  - 数据服务：发布出来的栅格（有渲染参数）或矢量（有属性表），一个服务一层。
 * 两张表各管一件事，不在这里做渲染——渲染属于服务，见 ServiceDialog。
 */
import { useState } from 'react'
import { BASEMAPS, baseMapUrl } from '../basemap'
import type { ResourceDto, ServiceDto, ViewDto } from '../types'

const REASON_TEXT: Record<string, string> = {
  hidden: '隐藏文件',
  junk: '垃圾文件',
  sidecar: '孤立旁车',
  unrecognized: '不认识',
  directory: '忽略目录',
}

const MODE_LABEL: Record<string, string> = {
  rgb: 'RGB', continuous: '连续', unique: '唯一值', classes: '分级',
}

interface Props {
  view: ViewDto | null
  roots: string[]
  services: ServiceDto[]
  selected: ResourceDto | null
  inspecting: boolean
  busy: string | null
  baseId: string | null
  onBrowse: () => void
  onUnmount: (path: string) => void
  onSelect: (resource: ResourceDto) => void
  onPublish: (resource: ResourceDto) => void
  onAddService: (service: ServiceDto) => void
  onOpenService: (service: ServiceDto) => void
  onDeleteService: (service: ServiceDto) => void
  onPublishUrl: (url: string) => void
  onBase: (id: string | null) => void
}

function human(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`
}

export function CatalogPanel(props: Props) {
  const { view, roots, services, selected, inspecting, busy } = props
  const [tab, setTab] = useState<'catalog' | 'services'>('catalog')
  const [showSkipped, setShowSkipped] = useState(false)
  const [url, setUrl] = useState('')
  const [urlError, setUrlError] = useState<string | null>(null)

  const submitUrl = () => {
    const text = url.trim()
    if (!text) {
      setUrlError('先粘一个瓦片模板')
      return
    }
    const missing = ['{z}', '{x}', '{y}'].filter((token) => !text.includes(token))
    if (missing.length > 0) {
      setUrlError(`模板里缺 ${missing.join(' / ')}（形如 …/{z}/{x}/{y}.png）`)
      return
    }
    setUrlError(null)
    setUrl('')
    props.onPublishUrl(text)
  }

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

      <div className="mgis-tabs mgis-tabs--panel" role="tablist">
        <button role="tab" aria-selected={tab === 'catalog'}
                className={`mgis-tab${tab === 'catalog' ? ' is-on' : ''}`}
                onClick={() => setTab('catalog')}>
          资源<span className="mgis-tab-count">{view?.resources.length ?? 0}</span>
        </button>
        <button role="tab" aria-selected={tab === 'services'}
                className={`mgis-tab${tab === 'services' ? ' is-on' : ''}`}
                onClick={() => setTab('services')}>
          服务<span className="mgis-tab-count">{services.length}</span>
        </button>
      </div>

      {tab === 'catalog' && (
        <section className="mgis-card mgis-grow">
          {view && view.resources.length > 0 ? (
            <>
              <ul className="mgis-list">
                {view.resources.map((resource) => (
                  <li key={resource.path}
                      title={`${resource.path}\n点击看属性`}
                      className={`mgis-item${selected?.path === resource.path ? ' is-active' : ''}`}
                      onClick={() => props.onSelect(resource)}>
                    <span className={`mgis-kind mgis-kind--${resource.kind}`} />
                    <span className="mgis-item-name">{resource.name}</span>
                    {'has_external_overview' in resource && resource.has_external_overview && (
                      <span className="mgis-tag">.ovr</span>
                    )}
                    <span className="mgis-item-ops">
                      <button className="mgis-icon-btn" title="发布为服务"
                              aria-label={`发布：${resource.name}`}
                              disabled={busy === 'publish'}
                              onClick={(event) => { event.stopPropagation(); props.onPublish(resource) }}>
                        ⤴
                      </button>
                    </span>
                    <span className="mgis-item-size">
                      {inspecting && selected?.path === resource.path ? '…' : human(resource.size)}
                    </span>
                  </li>
                ))}
              </ul>
              <div className="mgis-note">点一行看属性；行尾 ⤴ 直接发布成服务</div>
            </>
          ) : (
            <div className="mgis-muted">还没连文件夹，或者这里没有能识别的地图文件</div>
          )}
        </section>
      )}

      {tab === 'services' && (
        <section className="mgis-card mgis-grow">
          {/* 底图服务单独一组：只读、单选、不能删；URL 摆出来才说得清它是什么 */}
          <div className="mgis-group-head">
            底图服务<em>只读 · 单选</em>
          </div>
          <div className="mgis-bm-cards">
            {BASEMAPS.map((base) => {
              const on = props.baseId === base.id
              return (
                <div key={base.id}
                     className={`mgis-bm-card${on ? ' is-on' : ''}`}
                     title={`${baseMapUrl(base)}\n内置底图服务，不进图层；点击设为当前底图`}
                     onClick={() => props.onBase(base.id)}>
                  <div className="mgis-bm-card-row">
                    <span className={`mgis-radio${on ? ' is-on' : ''}`} />
                    <span className="mgis-item-name">{base.name}</span>
                    <span className="mgis-tag">底图</span>
                    <span className="mgis-item-flex" />
                    <span className="mgis-item-size">{on ? '显示中' : '未使用'}</span>
                  </div>
                  <div className="mgis-bm-card-url">{baseMapUrl(base)}</div>
                </div>
              )
            })}
          </div>

          <div className="mgis-group-head">
            数据服务<em>{services.length}</em>
          </div>
          {services.length > 0 ? (
            <ul className="mgis-list">
              {services.map((service) => (
                <li key={service.id}
                    title={service.source === 'external'
                      ? `${service.url}\n点击加入地图`
                      : `${service.path}\n点击加入地图`}
                    className={`mgis-item mgis-item--service${service.stale ? ' is-stale' : ''}`}
                    onClick={() => props.onAddService(service)}>
                  <span className={`mgis-kind mgis-kind--${service.kind}`} />
                  <span className="mgis-item-name">{service.name}</span>
                  {service.source === 'external'
                    ? <span className="mgis-layer-tag">外部</span>
                    : service.mode && <span className="mgis-tag">{MODE_LABEL[service.mode] ?? service.mode}</span>}
                  {service.stale && <span className="mgis-tag mgis-tag--warn">失效</span>}
                  <span className="mgis-item-flex" />
                  <span className="mgis-item-size">v{service.rev}</span>
                  <span className="mgis-item-ops">
                    <button className="mgis-icon-btn" title="属性与渲染参数"
                            aria-label={`打开服务：${service.name}`}
                            onClick={(event) => { event.stopPropagation(); props.onOpenService(service) }}>
                      ≡
                    </button>
                    <button className="mgis-icon-btn is-danger" title="删除服务（不动真源）"
                            aria-label={`删除服务：${service.name}`}
                            onClick={(event) => { event.stopPropagation(); props.onDeleteService(service) }}>
                      ×
                    </button>
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <div className="mgis-muted">还没有服务：从「资源」里发布一个，或在下面粘个 XYZ 模板</div>
          )}

          <div className="mgis-service-add">
            <input className="mgis-input" placeholder="https://…/{z}/{x}/{y}.png"
                   value={url} aria-label="外部瓦片模板"
                   onChange={(event) => { setUrl(event.target.value); setUrlError(null) }}
                   onKeyDown={(event) => { if (event.key === 'Enter') submitUrl() }} />
            <button className="mgis-btn mgis-btn-sm" onClick={submitUrl}>添加服务</button>
          </div>
          {urlError
            ? <div className="mgis-note mgis-note--error">{urlError}</div>
            : <div className="mgis-note">粘贴的 URL 一律按外部服务处理（只读，没有属性和渲染参数）</div>}
        </section>
      )}
    </aside>
  )
}

