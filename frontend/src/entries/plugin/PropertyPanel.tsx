/** 属性面板：糊满整块侧栏的那一层。
 *
 * 三个页签不是三套东西，是同一个对象的三面：
 * - general：它是谁（路径/种类/大小/服务 id）；
 * - 属性表：它有哪些行（只有表和矢量有；栅格没有表，就不给这个页签）；
 * - 可视化：它画成什么样（渲染摘要 + 色标 + 图例开关）。
 *
 * 图例开关落在"可视化"里，是因为 `legend` 是**服务**的渲染配置——属性表是数据的表，
 * 它没有"显示不显示"这回事。
 */
import { useEffect, useState } from 'react'
import { api } from '../../contract/api'
import type {
  LegendConfigDto, ServiceDto, SpecDto, TablePageDto, ViewDto,
} from '../../contract/types'
import { ChevronLeftIcon, GearIcon, TrashIcon } from '../../view/icons'
import { Legend } from '../../view/legend/Legend'
import { Btn, Empty, Field, bytes, mid } from './ui'
import { KIND_LABEL, TAB_LABEL, tabsFor } from './target'
import type { PropTab, Target } from './target'

const PAGE = 20

const DEFAULT_LEGEND: LegendConfigDto = {
  visible: true, title: '', position: 'bottom-left',
  direction: 'horizontal', columns: 2, numbers: true,
}

export function PropertyPanel({ target, services, onBack, onChanged, onUnmount, onDeleteService, onPublish }: {
  target: Target
  services: ServiceDto[]
  onBack: () => void
  onChanged: () => void
  onUnmount: (path: string) => void
  onDeleteService: (service: ServiceDto) => void
  onPublish: (path: string) => Promise<ServiceDto>
}) {
  const service = target.kind === 'service'
    ? services.find((item) => item.id === target.id) ?? null
    : null
  const kind = target.kind === 'file' ? target.resource.kind : target.kind === 'root' ? 'root' : service?.kind
  const tabs = tabsFor((kind ?? 'raster') as never)
  const [tab, setTab] = useState<PropTab>('general')

  const title = target.kind === 'root'
    ? target.path
    : target.kind === 'file'
      ? target.resource.name
      : service?.name ?? target.id

  return (
    <div className="mgis-pl-page">
      <div className="mgis-pl-bar">
        <button type="button" className="mgis-pl-back" onClick={onBack} title="返回">
          <ChevronLeftIcon size={13} />
        </button>
        <b className="mgis-pl-bar-title" title={title}>{title}</b>
        {target.kind === 'service' && service && (
          <span className="mgis-pl-bar-actions">
            <Btn tone="ghost" onClick={() => onDeleteService(service)}>删除</Btn>
          </span>
        )}
        {target.kind === 'root' && (
          <span className="mgis-pl-bar-actions">
            <Btn tone="ghost" onClick={() => onUnmount(target.path)}>断开</Btn>
          </span>
        )}
      </div>

      <div className="mgis-pl-tabs">
        {tabs.map((item) => (
          <button
            key={item}
            type="button"
            className={`mgis-pl-tab${tab === item ? ' is-on' : ''}`}
            onClick={() => setTab(item)}
          >{TAB_LABEL[item]}</button>
        ))}
      </div>

      <div className="mgis-pl-body">
        {tab === 'general' && (
          <GeneralTab target={target} service={service} onChanged={onChanged} onPublish={onPublish} />
        )}
        {tab === 'attrs' && <AttrsTab target={target} service={service} />}
        {tab === 'visual' && <VisualTab target={target} service={service} onChanged={onChanged} />}
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ general */

function GeneralTab({ target, service, onChanged, onPublish }: {
  target: Target
  service: ServiceDto | null
  onChanged: () => void
  onPublish: (path: string) => Promise<ServiceDto>
}) {
  const [view, setView] = useState<ViewDto | null>(null)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | null>(null)

  useEffect(() => {
    if (target.kind !== 'root') return
    let alive = true
    api.view(target.path).then((next) => { if (alive) setView(next) }).catch(() => {})
    return () => { alive = false }
  }, [target])

  if (target.kind === 'root') {
    const counts = view?.counts
    return (
      <div className="mgis-pl-fields">
        <Field label="类型">文件夹连接（catalog 根）</Field>
        <Field label="路径">{mid(target.path, 46)}</Field>
        <Field label="资源">
          {counts
            ? `栅 ${counts.raster} · 矢 ${counts.vector} · 镶 ${counts.mosaic} · 表 ${counts.table}`
            : '读取中…'}
        </Field>
        <p className="mgis-pl-hint">
          一个连接对所有地图都有效——catalog 是真源，地图只是"挑几个服务来显示"。
        </p>
      </div>
    )
  }

  if (target.kind === 'file') {
    const { resource } = target
    async function publish() {
      setBusy(true)
      setNote(null)
      try {
        const made = await onPublish(resource.path)
        setNote(`已发布：${made.name}（${made.id}）`)
        onChanged()
      } catch (err) {
        setNote((err as Error).message)
      } finally {
        setBusy(false)
      }
    }
    return (
      <div className="mgis-pl-fields">
        <Field label="种类">{KIND_LABEL[resource.kind]}（{resource.kind}）</Field>
        <Field label="大小">{bytes(resource.size)}</Field>
        <Field label="路径">{mid(resource.path, 46)}</Field>
        {resource.sidecars.length > 0 && (
          <Field label="附属">{resource.sidecars.length} 个（.ovr/.aux 之类）</Field>
        )}
        {note && <p className="mgis-pl-note">{note}</p>}
        <div className="mgis-pl-actions">
          <Btn tone="primary" onClick={publish} disabled={busy}>
            {busy ? '发布中…' : '发布成服务'}
          </Btn>
        </div>
        <p className="mgis-pl-hint">
          发布 = 真源 + 一份渲染参数。渲染用服务端推荐档；要改成 RGB/分级那张图，回工作台。
        </p>
      </div>
    )
  }

  if (!service) return <Empty>这个服务已经不在了（可能被删了）。</Empty>
  return (
    <div className="mgis-pl-fields">
      <Field label="种类">{KIND_LABEL[service.kind as never] ?? service.kind}</Field>
      <Field label="服务 id">{service.id}</Field>
      <Field label="来源">{service.source === 'local' ? '本地真源' : '外部模板'}</Field>
      <Field label="真源">{mid(service.path ?? service.url ?? '—', 44)}</Field>
      <Field label="版本">rev {service.rev}</Field>
      <Field label="渲染档">{service.mode ?? '未设置（用推荐档）'}</Field>
      {service.stale && <p className="mgis-pl-note is-warn">真源不在磁盘上了：这张图里这一层会失效。</p>}
    </div>
  )
}

/* ---------------------------------------------------------------- 属性表 */

function AttrsTab({ target, service }: { target: Target; service: ServiceDto | null }) {
  const kind = target.kind === 'file' ? target.resource.kind : service?.kind
  const path = target.kind === 'file' ? target.resource.path : service?.path ?? null
  const [offset, setOffset] = useState(0)
  const [page, setPage] = useState<TablePageDto | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!path || (kind !== 'table' && kind !== 'vector')) return
    let alive = true
    setError(null)
    const task = kind === 'table'
      ? api.tablePage(path, null, offset, PAGE)
      : api.vectorTable(path, null, offset, PAGE)
    task.then((next) => { if (alive) setPage(next as TablePageDto) })
      .catch((err: Error) => { if (alive) { setPage(null); setError(err.message) } })
    return () => { alive = false }
  }, [path, kind, offset])

  if (kind !== 'table' && kind !== 'vector') {
    return <Empty>栅格没有属性表——能看的只有结构、范围和统计，去"可视化"里看。</Empty>
  }
  if (error) return <Empty>{error}</Empty>
  if (!page) return <Empty>读取中…</Empty>

  // 表和矢量的列描述是两个形状（ColumnSpecDto / FieldSpecDto），这里只要名字与类型
  const columns = page.columns as unknown as Array<{ name: string; dtype?: string; kind?: string }>
  const total = page.total ?? 0
  return (
    <div className="mgis-pl-attrs">
      <div className="mgis-pl-attrs-head">
        <span>{total} 行 · {columns.length} 列</span>
        <span className="mgis-pl-pager">
          <Btn tone="ghost" onClick={() => setOffset(Math.max(0, offset - PAGE))} disabled={offset === 0}>上一页</Btn>
          <Btn tone="ghost" onClick={() => setOffset(offset + PAGE)} disabled={offset + PAGE >= total}>下一页</Btn>
        </span>
      </div>
      <div className="mgis-pl-table-wrap">
        <table className="mgis-pl-table">
          <thead>
            <tr>{columns.map((column) => <th key={column.name} title={column.dtype ?? column.kind}>{column.name}</th>)}</tr>
          </thead>
          <tbody>
            {page.rows.map((row, index) => (
              <tr key={`${offset}-${index}`}>
                {row.map((cell, cellIndex) => (
                  <td key={cellIndex}>{cell === null ? <i>null</i> : String(cell)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

/* ---------------------------------------------------------------- 可视化 */

function VisualTab({ target, service, onChanged }: {
  target: Target
  service: ServiceDto | null
  onChanged: () => void
}) {
  const [spec, setSpec] = useState<SpecDto | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [legend, setLegend] = useState<LegendConfigDto | null>(null)

  const path = target.kind === 'file' ? target.resource.path : service?.path ?? null
  const kind = target.kind === 'file' ? target.resource.kind : service?.kind

  useEffect(() => {
    setSpec(null)
    setError(null)
    let alive = true
    const task = target.kind === 'service' && service && service.kind !== 'table' && service.kind !== 'vector'
      ? api.serviceSpec(service.id)
      : path && (kind === 'raster' || kind === 'mosaic')
        ? api.spec(path)
        : null
    if (!task) return
    task.then((next) => { if (alive) setSpec(next as SpecDto) })
      .catch((err: Error) => { if (alive) setError(err.message) })
    return () => { alive = false }
  }, [target, service, path, kind])

  useEffect(() => {
    setLegend(service?.legend ?? null)
  }, [service])

  if (kind === 'vector') {
    return (
      <div className="mgis-pl-fields">
        <Field label="画法">矢量不上渲染档：按要素直接画，颜色跟图层面板走</Field>
        <Field label="要素">{service ? '要素从服务取' : '要素从真源取'}</Field>
        <p className="mgis-pl-hint">矢量没有色标，所以没有图例开关。</p>
      </div>
    )
  }
  if (kind === 'table') {
    return <Empty>表不上地图：它的画法是"图表"，编排在地图里（下一版做）。</Empty>
  }
  if (error) return <Empty>{error}</Empty>
  if (!spec) return <Empty>计算渲染档…</Empty>

  const config = spec.config as Record<string, unknown>
  const mode = String(config.mode ?? '—')
  const expression = typeof config.expression === 'string' ? config.expression : null
  const bidx = Array.isArray(config.bidx) ? (config.bidx as unknown[]).join(',') : null
  const rescale = typeof config.rescale === 'string' ? config.rescale : '—'
  const ramp = typeof config.colormap === 'string' ? config.colormap : null
  const colors = config.colors
    ? Array.isArray(config.colors)
      ? `${(config.colors as unknown[]).length} 档`
      : `${Object.keys(config.colors as object).length} 个值`
    : null

  async function toggleLegend(next: boolean) {
    if (!service) return
    setBusy(true)
    try {
      const saved = await api.updateService(service.id, { legend: { ...(legend ?? DEFAULT_LEGEND), visible: next } })
      setLegend(saved.legend)
      onChanged()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="mgis-pl-fields">
      <Field label="形态">{mode}</Field>
      <Field label="波段">{expression ? <code className="mgis-pl-code">{expression}</code> : bidx ?? '—'}</Field>
      <Field label="拉伸">{rescale}</Field>
      {ramp && <Field label="色带">{ramp}</Field>}
      {colors && <Field label="配色">{colors}</Field>}
      <Field label="图例">
        {service
          ? (
            <label className="mgis-pl-switch">
              <input
                type="checkbox"
                checked={Boolean((legend ?? service.legend)?.visible)}
                disabled={busy}
                onChange={(event) => toggleLegend(event.target.checked)}
              />
              <span>{(legend ?? service.legend)?.visible ? '显示' : '不显示'}</span>
            </label>
          )
          : <span className="mgis-pl-hint is-inline">服务才有图例配置（先发布）</span>}
      </Field>
      {spec.legend && (
        <div className="mgis-pl-legend">
          <Legend legend={spec.legend} config={legend ?? DEFAULT_LEGEND} />
        </div>
      )}
      {service && (
        <p className="mgis-pl-hint">
          这里只开关图例，不改画法。要改波段/拉伸/色带，回工作台的属性面板。
        </p>
      )}
      {!service && (
        <div className="mgis-pl-actions">
          <span className="mgis-pl-hint is-inline"><GearIcon size={11} /> 发布成服务后才有图例开关</span>
        </div>
      )}
    </div>
  )
}


