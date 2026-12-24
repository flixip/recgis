/** 属性面板：糊满整块侧栏的那一层。
 *
 * 三个页签不是三套东西，是同一个对象的三面：
 * - general：它是谁 + 它长什么样（结构与统计直接用工作台的 `editor/info` 三个页：
 *   栅格看统计表与取值分布，矢量看几何构成与字段，表看列摘要）；
 * - 属性表：它有哪些行（只有表和矢量有；栅格没有表，就不给这个页签）；
 * - 可视化：它画成什么样（渲染摘要 + 色标 + 图例开关）。
 *
 * 这里**不另写一套读法**：通用属性面和工作台是同一份组件，插件页只是换了外壳。
 * 图例开关落在"可视化"里，是因为 `legend` 是**服务**的渲染配置——属性表是数据的表，
 * 它没有"显示不显示"这回事。
 */
import { useEffect, useRef, useState } from 'react'
import { api } from '../../contract/api'
import type {
  CogStateDto, LegendConfigDto, MapDimension, RasterInfoDto, ServiceDto, SpecDto, TableStateDto,
  VectorInfoDto, VectorStyle, ViewDto,
} from '../../contract/types'
import { TABLE_LIMIT } from '../../domain/table'
import { RenderEditor } from '../../editor/info/RenderEditor'
import { VectorVisualForm } from '../../editor/info/VectorVisualForm'
import { AttributeTab } from '../../view/info/AttributeTab'
import type { PageLike } from '../../view/info/AttributeTab'
import { RasterGeneral } from '../../view/info/RasterGeneral'
import { TableGeneral } from '../../view/info/TableGeneral'
import { VectorGeneral } from '../../view/info/VectorGeneral'
import { ChevronLeftIcon, GearIcon, TrashIcon } from '../../view/icons'
import { Btn, Empty, Field, Section, mid } from './ui'
import { KIND_LABEL, TAB_LABEL, tabsFor } from './target'
import type { PropTab, Target } from './target'

const DEFAULT_LEGEND: LegendConfigDto = {
  visible: true, title: '', position: 'bottom-left',
  direction: 'horizontal', columns: 2, numbers: true,
}

export function PropertyPanel({ target, services, initialTab, backLabel, onBack, onChanged, onUnmount, onDeleteService, onPublish, dimension }: {
  target: Target
  services: ServiceDto[]
  /** 从地图里覆盖打开时带上那张图的维度：二维地图里线符号的「3D 突起线」置灰 */
  dimension?: MapDimension
  /** 从图层行尾那个 ⋯ 进来时直接落在"可视化"上 */
  initialTab?: PropTab
  /** 从地图里点开时回到地图，不回到列表：按钮上带个字，写清楚退回哪儿去 */
  backLabel?: string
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
  /** 从图层行尾 ⋯ 进来时落在"可视化"；那一页不适用（比如表）就退回 general */
  const first = initialTab && tabs.includes(initialTab) ? initialTab : 'general'
  const [tab, setTab] = useState<PropTab>(first)

  const title = target.kind === 'root'
    ? target.path
    : target.kind === 'file'
      ? target.resource.name
      : service?.name ?? target.id

  return (
    <div className="mgis-pl-page">
      <div className="mgis-pl-bar">
        <button
          type="button"
          className={`mgis-pl-back${backLabel ? ' is-named' : ''}`}
          onClick={onBack}
          title={backLabel ? `返回${backLabel}` : '返回'}
          aria-label={backLabel ? `返回${backLabel}` : '返回'}
        >
          <ChevronLeftIcon size={13} />
          {backLabel && <span>{backLabel}</span>}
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
          <GeneralTab
            target={target}
            service={service}
            onChanged={onChanged}
            onPublish={onPublish}
            hasAttrs={tabs.includes('attrs')}
            onOpenAttrs={() => setTab('attrs')}
          />
        )}
        {tab === 'attrs' && <AttrsTab target={target} service={service} />}
        {tab === 'visual' && <VisualTab target={target} service={service} dimension={dimension} onChanged={onChanged} />}
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ general */

function GeneralTab({ target, service, onChanged, onPublish, hasAttrs, onOpenAttrs }: {
  target: Target
  service: ServiceDto | null
  onChanged: () => void
  onPublish: (path: string) => Promise<ServiceDto>
  hasAttrs: boolean
  onOpenAttrs: () => void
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
        <Section title="标识" />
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
        <Section title="标识" />
        <Field label="种类">{KIND_LABEL[resource.kind]}（{resource.kind}）</Field>
        <Field label="路径">{mid(resource.path, 46)}</Field>
        {resource.sidecars.length > 0 && (
          <Field label="附属">{resource.sidecars.length} 个（.ovr/.aux 之类）</Field>
        )}

        <Facts path={resource.path} kind={resource.kind} inspect />

        <div className="mgis-pl-actions">
          <Btn tone="primary" onClick={publish} disabled={busy}>
            {busy ? '发布中…' : '发布成服务'}
          </Btn>
          {hasAttrs && <Btn tone="ghost" onClick={onOpenAttrs}>看属性表 →</Btn>}
        </div>
        {note && <p className="mgis-pl-note">{note}</p>}
        <p className="mgis-pl-hint">
          发布 = 真源 + 一份渲染参数。渲染用服务端推荐档；要改成 RGB/分级那张图，回工作台。
        </p>
      </div>
    )
  }

  if (!service) return <Empty>这个服务已经不在了（可能被删了）。</Empty>
  return (
    <div className="mgis-pl-fields">
      <Section title="标识" />
      <Field label="种类">{KIND_LABEL[service.kind as never] ?? service.kind}</Field>
      <Field label="服务 id">{service.id}</Field>
      <Field label="来源">{service.source === 'local' ? '本地真源' : '外部模板'}</Field>
      <Field label="真源">{mid(service.path ?? service.url ?? '—', 44)}</Field>
      <Field label="版本">rev {service.rev}</Field>
      <Field label="渲染档">{service.mode ?? '未设置（用推荐档）'}</Field>
      {service.stale && <p className="mgis-pl-note is-warn">真源不在磁盘上了：这张图里这一层会失效。</p>}

      {service.path
        ? (
          <Facts
            path={service.path}
            kind={service.kind}
            inspect={false}
            expression={(service.render?.expression as string | undefined) ?? null}
          />
        )
        : (
          <p className="mgis-pl-hint">外部模板没有真源：没有可读的结构、统计与属性表。</p>
        )}

      {hasAttrs && (
        <div className="mgis-pl-actions">
          <Btn tone="ghost" onClick={onOpenAttrs}>看属性表 →</Btn>
        </div>
      )}
    </div>
  )
}

/* ------------------------------------------------------------- 数据属性 */

/** 结构与统计：直接用工作台属性面板那三个组件。
 *
 * 插件页以前自己拼了一版"结构摘要"（尺寸/波段/范围几行），和工作台差得太多：
 * 少了统计表的全部列、少了取值分布、少了几何构成与字段清单。这些组件本来就是
 * 纯展示、只吃 DTO，插件页 import 进来就是同一份东西，不再维护第二套读法。
 *
 * `inspect` 只在"真源"（文件）上有意义：它查的是 COG 概览齐不齐。服务不带这个
 * 查询——服务能发布就意味着真源已经过了那道门槛（工作台的 ServiceDialog 也是
 * 传 null）。
 */
function Facts({ path, kind, inspect, expression }: {
  path: string
  kind: string | undefined
  inspect: boolean
  expression?: string | null
}) {
  const [raster, setRaster] = useState<RasterInfoDto | null>(null)
  const [cog, setCog] = useState<CogStateDto | null>(null)
  const [vector, setVector] = useState<VectorInfoDto | null>(null)
  const [table, setTable] = useState<TableStateDto | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let alive = true
    setLoading(true)
    setError(null)
    setRaster(null)
    setCog(null)
    setVector(null)
    setTable(null)
    const run = async () => {
      try {
        if (kind === 'vector') {
          const info = await api.vectorInfo(path)
          if (alive) setVector(info)
        } else if (kind === 'table') {
          const info = await api.tableState(path)
          if (alive) setTable(info)
        } else {
          const [info, state] = await Promise.all([
            api.rasterInfo(path, expression ?? null),
            inspect ? api.inspect(path).catch(() => null) : Promise.resolve(null),
          ])
          if (alive) { setRaster(info); setCog(state) }
        }
      } catch (err) {
        if (alive) setError((err as Error).message)
      } finally {
        if (alive) setLoading(false)
      }
    }
    void run()
    return () => { alive = false }
  }, [path, kind, inspect, expression])

  if (error) return <p className="mgis-pl-hint is-error">结构读取失败：{error}</p>
  if (loading) return <p className="mgis-pl-hint">读取属性…</p>
  if (vector) return <VectorGeneral vector={vector} />
  if (table) return <TableGeneral table={table} />
  if (raster) return <RasterGeneral raster={raster} state={cog} />
  return null
}

/* ---------------------------------------------------------------- 属性表 */

/** 属性表一页：分页与列描述都交给工作台的 AttributeTab，插件只负责取数。
 *  矢量的 layer 先问一次 vectorInfo——多图层文件不指名就分不清读哪一层。 */
function AttrsTab({ target, service }: { target: Target; service: ServiceDto | null }) {
  const kind = target.kind === 'file' ? target.resource.kind : service?.kind
  const path = target.kind === 'file' ? target.resource.path : service?.path ?? null
  const [offset, setOffset] = useState(0)
  const [page, setPage] = useState<PageLike | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const layer = useRef<string | null | undefined>(undefined)

  useEffect(() => {
    if (!path || (kind !== 'table' && kind !== 'vector')) return
    let alive = true
    setBusy(true)
    setError(null)
    const run = async () => {
      try {
        if (kind === 'table') {
          const next = await api.tablePage(path, null, offset, TABLE_LIMIT)
          if (alive) setPage(next)
        } else {
          if (layer.current === undefined) {
            const info = await api.vectorInfo(path)
            layer.current = info.layer
          }
          const next = await api.vectorTable(path, layer.current ?? null, offset, TABLE_LIMIT)
          if (alive) setPage(next)
        }
      } catch (err) {
        if (alive) { setPage(null); setError((err as Error).message) }
      } finally {
        if (alive) setBusy(false)
      }
    }
    void run()
    return () => { alive = false }
  }, [path, kind, offset])

  if (kind !== 'table' && kind !== 'vector') {
    return <Empty>栅格没有属性表——能看的只有结构、范围和统计，去"可视化"里看。</Empty>
  }
  if (error) return <Empty>{error}</Empty>
  return (
    <div className="mgis-pl-attrs">
      <AttributeTab table={page} busy={busy} onPage={setOffset} />
    </div>
  )
}

/* ---------------------------------------------------------------- 可视化 */

/** 可视化页：直接挂工作台那套渲染表单（`editor/info/RenderEditor`）。
 *
 * 插件里唯一"改画法"的地方：形态（RGB / 连续 / 唯一值 / 分级）、波段、拉伸、色带、
 * 分级断点、图例，一次「应用」= 一次 PATCH；服务 rev 涨了，图就按新参数重画。
 * 矢量的点/线/面符号化也是服务的可视化内容（`VectorVisualForm`，和工作台共用）。
 * 文件（还没发布）没有渲染档可存：只报服务端推荐档，发布按钮在 general 页。
 */
function VisualTab({ target, service, dimension, onChanged }: {
  target: Target
  service: ServiceDto | null
  dimension?: MapDimension
  onChanged: () => void
}) {
  const [spec, setSpec] = useState<SpecDto | null>(null)
  const [raster, setRaster] = useState<RasterInfoDto | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const path = target.kind === 'file' ? target.resource.path : service?.path ?? null
  const kind = target.kind === 'file' ? target.resource.kind : service?.kind
  /** 只有"指向真源的、没失效的服务"能改：文件没有渲染档，外部模板没有真源 */
  const editable = target.kind === 'service' && service !== null && !service.stale && Boolean(service.path)

  useEffect(() => {
    if (!path || (kind !== 'raster' && kind !== 'mosaic')) return
    let alive = true
    setSpec(null)
    setRaster(null)
    setError(null)
    const task = target.kind === 'service' && service
      ? api.serviceSpec(service.id)
      : api.spec(path)
    Promise.all([task, api.rasterInfo(path).catch(() => null)])
      .then(([next, info]) => {
        if (!alive) return
        setSpec(next as SpecDto)
        setRaster(info)
      })
      .catch((err: Error) => { if (alive) setError(err.message) })
    return () => { alive = false }
  }, [target, service, path, kind])

  /** 唯一的写入口：渲染（矢量没有）、符号化与图例一起发，rev 只跟栅格渲染走 */
  async function save(
    config: Record<string, unknown> | null,
    legend: LegendConfigDto,
    vectorStyle?: VectorStyle,
  ) {
    if (!service) return
    setSaving(true)
    setError(null)
    setNotice(null)
    try {
      const updated = await api.updateService(
        service.id,
        kind === 'vector'
          ? { legend, vector_style: vectorStyle ?? service.vector_style ?? null }
          : { render: config, legend },
      )
      if (kind !== 'vector') setSpec(await api.serviceSpec(updated.id))
      setNotice(updated.rev !== service.rev
        ? `渲染已更新（rev ${updated.rev}），图上按新参数重画`
        : '已保存，图上不用重画')
      onChanged()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setSaving(false)
    }
  }

  if (kind === 'table') {
    return <Empty>表不上地图：它的画法是"图表"，编排在地图里（下一版做）。</Empty>
  }

  if (kind === 'vector') {
    if (!editable || !service) {
      return (
        <div className="mgis-pl-fields">
          <p className="mgis-pl-hint">矢量不上渲染档：按要素直接画。发布成服务后才能改符号化与图例。</p>
        </div>
      )
    }
    return (
      <div className="mgis-pl-fields">
        {notice && <p className="mgis-pl-note is-ok">{notice}</p>}
        <VectorVisualForm
          key={`${JSON.stringify(service.vector_style ?? null)}-${JSON.stringify(service.legend)}`}
          style={service.vector_style ?? null}
          legend={service.legend ?? DEFAULT_LEGEND}
          serviceName={service.name}
          dimension={dimension}
          saving={saving}
          error={error}
          onSave={(style, legend) => { void save(null, legend, style) }}
        />
      </div>
    )
  }

  if (error && !spec) return <Empty>{error}</Empty>
  if (!spec) return <Empty>计算渲染档…</Empty>

  if (!editable || !service) {
    const config = spec.config as Record<string, unknown>
    return (
      <div className="mgis-pl-fields">
        <Field label="形态">{String(config.mode ?? '—')}</Field>
        <Field label="波段">
          {Array.isArray(config.bidx) ? (config.bidx as unknown[]).join(',') : String(config.bidx ?? '—')}
        </Field>
        <Field label="拉伸">{typeof config.rescale === 'string' ? config.rescale : '—'}</Field>
        {typeof config.colormap === 'string' && <Field label="色带">{config.colormap}</Field>}
        <p className="mgis-pl-hint">
          <GearIcon size={11} /> 这是服务端推荐档。发布成服务后才能改波段 / 分级 / 色带。
        </p>
      </div>
    )
  }

  return (
    <div className="mgis-pl-fields">
      {notice && <p className="mgis-pl-note is-ok">{notice}</p>}
      <RenderEditor
        key={`${service.rev}-${JSON.stringify(spec.config)}-${JSON.stringify(service.legend)}`}
        config={spec.config}
        legend={service.legend ?? DEFAULT_LEGEND}
        meta={spec.meta}
        stats={raster?.stats ?? null}
        classes={raster?.classes ?? []}
        path={service.path}
        savedLegend={spec.legend}
        serviceName={service.name}
        saving={saving}
        error={error}
        onSave={(config, legend) => { void save(config, legend) }}
      />
    </div>
  )
}


