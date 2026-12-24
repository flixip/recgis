/** 地图页：侧栏里看一张图的**实时**版本，并且能编辑它。
 *
 * 两种身份，一个页面：
 * - 打开一张已存的地图 → **浏览态**：只读，图层管理器只留显隐、透明度、定位、服务详情；
 * - 按「编辑」 → **编辑态**：加层 / 移层 / 换叠放顺序只改这一份草稿（`draft.ts`），
 *   右上角出现「保存」，保存时才写回服务端——按错了能撤销，翻别人的图不会顺手改掉它。
 *
 * 草稿还有第二个入口：mapdoc 的「新建地图」不再当场建文档，而是直接进这一页的空草稿。
 * 一张空图在列表里没有意义，存下来才该占一行。
 *
 * 离开时如果草稿有改动，先问一句（保存 / 不保存 / 留下）：这是唯一会丢东西的地方。
 *
 * 用的还是 `view/Viewer` 那一份内核（和分享页、工作台同一套渲染），壳只负责
 * 取投影、写顶栏、给返回、问保存。
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../../contract/api'
import type {
  LegendDto, MapDimension, MapDto, MapViewDto, ServiceDto, ShareLayerDto, ShareViewDto,
} from '../../contract/types'
import { Viewer } from '../../view/Viewer'
import {
  ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon, FolderOpenIcon, MosaicIcon, PlusIcon,
  RasterIcon, TableIcon, VectorIcon, XIcon,
} from '../../view/icons'
import {
  draftFromMap, draftFromProjection, draftLayers, emptyDraft, layerTemplate, projectDraft,
  sameDraft, type Draft,
} from './draft'
import { KIND_LABEL, KIND_TONE } from './target'
import { ChoiceSheet, NameSheet } from './ui'

/** 图上改的显隐 / 透明度：Viewer 自己拿着画，壳只把"最后的样子"记下来存进文档 */
type Override = { visible?: boolean; opacity?: number }

export function MapPage({ mapId, map, services, roots, onBack, onChanged, onCreated, onOpenService }: {
  /** null = 还没存过的新草稿 */
  mapId: string | null
  /** 已存地图的文档（mapdoc 列表里那一行）：草稿以它为准，投影只当模板用 */
  map: MapDto | null
  services: ServiceDto[]
  roots: string[]
  onBack: () => void
  onChanged: () => void
  /** 新草稿存下来了：以后从属性面板"返回地图"要认得这个 id */
  onCreated: (id: string) => void
  /** 行尾 ⋯：去那个服务的属性面板（可视化页），返回时回到这张图 */
  onOpenService: (id: string, dimension: MapDimension) => void
}) {
  const [projection, setProjection] = useState<ShareViewDto | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  /** 上一次保存（或刚打开）时的样子：算"有没有改动"、也能一键撤回去 */
  const [base, setBase] = useState<Draft | null>(null)
  const [docId, setDocId] = useState<string | null>(mapId)
  const [editing, setEditing] = useState(false)
  const [overrides, setOverrides] = useState<Record<string, Override>>({})
  /** 撤销时用：投影本身可能一个字都没变，靠它把 Viewer 里那份本地开关也拉回来 */
  const [resetTick, setResetTick] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [version, setVersion] = useState(0)
  const [picker, setPicker] = useState(false)
  const [sheet, setSheet] = useState<'name' | 'leave' | null>(null)
  const [thenLeave, setThenLeave] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  /** 新加进来的层要现拼一份模板：色标得问服务要，缓存住，别每次渲染都问 */
  const [legends, setLegends] = useState<Record<string, LegendDto | null>>({})
  const asked = useRef<Set<string>>(new Set())
  /** 当前取景：浏览态只记不用，进编辑态时当成草稿的起点相机 */
  const camera = useRef<MapViewDto | null>(null)

  /* 取投影：母组件按"打开的是哪一张"重新挂载这一页，所以这里只认挂载那一刻的那张图。 */
  useEffect(() => {
    let alive = true
    setError(null)
    setNote(null)
    setPicker(false)
    setEditing(false)
    setOverrides({})
    setDocId(mapId)
    asked.current = new Set()
    if (mapId === null) {
      const fresh = emptyDraft()
      setProjection(null)
      setDraft(fresh)
      setBase(fresh)
      return () => { alive = false }
    }
    api.mapView(mapId)
      .then((next) => {
        if (!alive) return
        const doc = map ? draftFromMap(map) : draftFromProjection(next)
        setProjection(next)
        setDraft(doc)
        setBase(doc)
      })
      .catch((err: Error) => { if (alive) setError(err.message) })
    return () => { alive = false }
  }, [version])   // eslint-disable-line react-hooks/exhaustive-deps

  /** 图上每一层的模板：已存的地图用服务端投影里那一份（带色标与范围），
      新加进来的层现拼（地址规则和 `_live_tiles` / `_live_features` 同一套）。 */
  const templates = useMemo(() => {
    const known = new Map<string, ShareLayerDto>()
    for (const layer of projection?.layers ?? []) known.set(layer.service, layer)
    for (const service of services) {
      if (known.has(service.id)) continue
      const made = layerTemplate(service, legends[service.id] ?? null)
      if (made) known.set(service.id, made)
    }
    return known
  }, [projection, services, legends])

  /** 草稿 → 投影。**不跟着相机变**：相机只是文档里的一个字段，
      跟着它重算就等于每拖一下地图都让图层面板里的本地开关重来一遍。 */
  const layersKey = draft ? JSON.stringify([draft.name, draft.basemap, draft.layers]) : ''
  const projected = useMemo(
    () => (draft ? projectDraft(draft, templates, projection?.charts ?? []) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [layersKey, templates, projection, resetTick],
  )

  /** 新层没有服务端投影可参考：问一次 `/spec` 把色标补上（矢量没有色标，不问） */
  useEffect(() => {
    if (!draft) return
    const fromServer = new Set(projection?.layers.map((layer) => layer.service) ?? [])
    for (const item of draft.layers) {
      if (fromServer.has(item.service) || asked.current.has(item.service)) continue
      const service = services.find((candidate) => candidate.id === item.service)
      if (!service || service.kind === 'vector' || service.source !== 'local') continue
      asked.current.add(item.service)
      api.serviceSpec(service.id)
        .then((spec) => setLegends((current) => ({ ...current, [service.id]: spec.legend })))
        .catch(() => setLegends((current) => ({ ...current, [service.id]: null })))
    }
  }, [draft, services, projection])

  /** 现在这一刻的草稿（含图上改过的显隐/透明度）：算改动与保存都用它 */
  const live = draft ? { ...draft, layers: draftLayers(draft, overrides) } : null
  const dirty = Boolean(live && base && !sameDraft(live, base))

  const startEditing = () => {
    const now = camera.current
    if (now) {
      // 从"我正看着的这一屏"开始编辑：不然进编辑态第一下就会因为视野不同被判成有改动
      setDraft((current) => (current ? { ...current, view: now } : current))
      setBase((current) => (current ? { ...current, view: now } : current))
    }
    setEditing(true)
    setNote(null)
  }

  const revert = () => {
    if (!base) return
    setDraft(base)
    setOverrides({})
    setResetTick((value) => value + 1)
    // 相机一起退：不然"撤销"之后地图还停在刚才拖到的位置，
    // 再存一次却把旧的取景写回去——屏幕上是 A，文档里存的是 B。
    camera.current = base.view
    // 退回"已存的那一版"就等于没在编辑了：顶栏回到 刷新/编辑，别留一颗灰着的撤销
    setEditing(false)
    setNote('已回到上次保存的样子')
  }

  const patch = (service: string, change: Override) => {
    setOverrides((current) => ({ ...current, [service]: { ...current[service], ...change } }))
  }

  /** 任何"改这张图"的动作都**自动进编辑态**：控件不该点着没反应，也不该逼人先按一下「编辑」。
      浏览态那一下不是被吞掉，而是当场起草稿（顶栏换成 撤销/保存，徽标变「未保存」），
      写盘仍然只发生在「保存」。 */
  const beginEdit = () => { if (!editing) startEditing() }

  const addLayer = (service: string) => {
    beginEdit()
    setDraft((current) => (current && !current.layers.some((item) => item.service === service)
      ? { ...current, layers: [...current.layers, { service, visible: true, opacity: 1 }] }
      : current))
  }

  const removeLayer = (service: string) => {
    beginEdit()
    setDraft((current) => (current
      ? { ...current, layers: current.layers.filter((item) => item.service !== service) }
      : current))
    setOverrides((current) => {
      if (!(service in current)) return current
      const next = { ...current }
      delete next[service]
      return next
    })
  }

  /** 叠放顺序就是 layers 数组的顺序（0 在最下）：换位 = 数组里换位置，不碰服务端 */
  const moveLayer = (service: string, delta: 1 | -1) => {
    beginEdit()
    setDraft((current) => {
      if (!current) return current
      const index = current.layers.findIndex((item) => item.service === service)
      const target = index + delta
      if (index < 0 || target < 0 || target >= current.layers.length) return current
      const next = [...current.layers]
      const [moved] = next.splice(index, 1)
      next.splice(target, 0, moved)
      return { ...current, layers: next }
    })
  }

  const onCamera = (view: MapViewDto) => {
    camera.current = view
    if (editing) setDraft((current) => (current ? { ...current, view } : current))
  }

  /** 唯一的写入口：一次把名字、图层、相机写进文档（新建就建一张新的） */
  async function save(name: string): Promise<boolean> {
    if (!live) return false
    setSaving(true)
    setSaveError(null)
    try {
      const body = {
        name,
        dimension: live.dimension,
        layers: live.layers,
        view: live.view,
        basemap: live.basemap,
      }
      if (docId) {
        await api.mapUpdate(docId, body)
      } else {
        const made = await api.mapCreate({ ...body, charts: [] })
        setDocId(made.id)
        onCreated(made.id)
      }
      const saved: Draft = { ...live, name }
      setDraft(saved)
      setBase(saved)
      setOverrides({})
      setPicker(false)
      setSheet(null)
      setEditing(false)
      setNote(`已保存「${name}」`)
      onChanged()
      return true
    } catch (err) {
      setSaveError((err as Error).message)
      return false
    } finally {
      setSaving(false)
    }
  }

  const requestBack = () => {
    if (editing && dirty) {
      setSaveError(null)
      setSheet('leave')
      return
    }
    onBack()
  }

  const header = (
    <header className="mgis-pl-mapbar">
      <button type="button" className="mgis-pl-back" onClick={requestBack}
        title={editing && dirty ? '先处理未保存的改动' : '返回地图列表'}>
        <ChevronLeftIcon size={13} />
      </button>
      <b className="mgis-pl-bar-title">{live?.name || '未命名草稿'}</b>
      {docId === null
        ? <span className="mgis-pl-kind is-draft">草稿</span>
        : dirty
          ? <span className="mgis-pl-kind is-dirty">未保存</span>
          : <span className="mgis-pl-kind is-live">实时</span>}
      <span className="mgis-pl-spacer" />
      {editing ? (
        <>
          <button type="button" className="mgis-pl-textbtn" onClick={revert} disabled={!dirty}
            title="把这一页改回去，草稿不动服务端">
            撤销
          </button>
          <button type="button" className="mgis-pl-btn is-primary is-save" onClick={() => {
            setSaveError(null)
            setThenLeave(false)
            setSheet('name')
          }}>
            保存
          </button>
        </>
      ) : (
        <>
          <button type="button" className="mgis-pl-textbtn" onClick={() => setVersion((v) => v + 1)}>
            刷新
          </button>
          <button type="button" className="mgis-pl-textbtn" onClick={startEditing}
            title="进入编辑：改动先落在草稿里，保存才写回">
            编辑
          </button>
        </>
      )}
    </header>
  )

  if (error) {
    return (
      <div className="mgis-pl-page">
        {header}
        <div className="mgis-pl-empty is-grow">
          这张地图打不开：{error}
          <em>确认 recgis 在 8001 上跑着（`mgis serve start`）。</em>
        </div>
      </div>
    )
  }
  if (!draft || !projected) {
    return (
      <div className="mgis-pl-page">
        {header}
        <div className="mgis-pl-empty is-grow">正在打开地图…</div>
      </div>
    )
  }

  const present = new Set(draft.layers.map((item) => item.service))

  return (
    <div className="mgis-pl-map">
      {note && <div className="mgis-pl-toast is-floating">{note}</div>}

      {/* 图层管理器里的控件**两态都在**：浏览态按一下不是没反应，是当场起草稿。
          少一颗按钮比多一次确认更让人困惑——上一版把 ↑↓ 藏了，第一反应就是"箭头没了"。 */}
      <Viewer
        view={projected.view}
        header={header}
        charts="dock"
        control
        layerActions={(
          <button
            type="button"
            className={`mgis-icon-btn is-add-layer${picker ? ' is-on' : ''}`}
            title={picker ? '收起数据服务' : '从数据服务添加图层'}
            aria-label="从数据服务添加图层"
            aria-expanded={picker}
            onClick={() => { setNote(null); setPicker((value) => !value) }}
          >
            <PlusIcon size={13} />
          </button>
        )}
        layerDock={picker
          ? (
            <LayerDock
              services={services}
              roots={roots}
              present={present}
              onPick={(id) => { setNote(null); addLayer(id) }}
              onClose={() => setPicker(false)}
            />
          )
          : undefined}
        onLayerRemove={removeLayer}
        onLayerMove={moveLayer}
        onLayerMore={(id) => onOpenService(id, draft?.dimension === '3d' ? '3d' : '2d')}
        onLayerState={editing ? patch : undefined}
        onCamera={onCamera}
      />

      {sheet === 'name' && (
        <NameSheet
          title={docId ? '保存这张地图' : '保存成一张新地图'}
          detail={docId
            ? '改动会写回这张图，分享链接跟着看最新这一版。'
            : '它会出现在 mapdoc 列表里，之后还能接着改、也能挂出去分享。'}
          initial={live?.name ?? ''}
          placeholder="给这张图起个名字"
          busy={saving}
          error={saveError}
          onSubmit={(name) => {
            void save(name).then((done) => {
              if (done && thenLeave) onBack()
            })
          }}
          onCancel={() => { setSheet(null); setSaveError(null) }}
        />
      )}

      {sheet === 'leave' && (
        <ChoiceSheet
          title="这张图还没保存"
          detail="改动只在这一页里——离开就没了。存下来，还是丢掉？"
          error={saveError}
          onDismiss={() => setSheet(null)}
          options={[
            { label: '留下', onPick: () => setSheet(null) },
            { label: '不保存', onPick: onBack },
            {
              label: '保存并离开',
              tone: 'primary',
              onPick: () => { setThenLeave(true); setSaveError(null); setSheet('name') },
            },
          ]}
        />
      )}
    </div>
  )
}

/** 图层管理器旁的停靠卡：照 dsh-vrms 右栏地图那个「从数据服务添加」来。
 *
 * 它是**贴着图层面板左边的一张卡**（`.mgis-pl-dock`，绝对定位在同一个托盘里），
 * 不是整页浮层——地图还在旁边，加一层能立刻看到结果。
 *
 * 只列能上地图的（表被明确挡在外面：后端 `_check_new_layers` 也拒表，失效的层也不列），
 * 已经在图上的不藏起来，标成「已添加」。服务按它所在的目录分组——目录就是
 * "数据服务"的说法，和 VRMS 描述符里的 `group` 一个意思（空 = 直接挂在根上，排最前）。
 */
function LayerDock({ services, roots, present, onPick, onClose }: {
  services: ServiceDto[]
  roots: string[]
  present: Set<string>
  onPick: (service: string) => void
  onClose: () => void
}) {
  const [query, setQuery] = useState('')
  const [folded, setFolded] = useState<Set<string>>(() => new Set())
  const keyword = query.trim().toLowerCase()

  const candidates = services
    .filter((service) => !keyword
      || service.name.toLowerCase().includes(keyword)
      || service.id.toLowerCase().includes(keyword))
  const layers = candidates.filter((service) => service.kind !== 'table' && !service.stale)
  /** 已经在图上的不藏起来：标成「已添加」，用户才知道这一层为什么不是它 */
  const addable = layers.filter((service) => !present.has(service.id)).length

  const groups = new Map<string, ServiceDto[]>()
  for (const service of layers) {
    const key = groupOf(service, roots)
    const bucket = groups.get(key)
    if (bucket) bucket.push(service)
    else groups.set(key, [service])
  }
  const loose = groups.get('') ?? []
  const named = [...groups.entries()]
    .filter(([key]) => key !== '')
    .sort(([left], [right]) => left.localeCompare(right))

  const toggle = (key: string) => setFolded((current) => {
    const next = new Set(current)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    return next
  })

  const row = (service: ServiceDto, child: boolean) => {
    const added = present.has(service.id)
    return (
      <button
        key={service.id}
        type="button"
        className={`mgis-pl-picker-row${child ? ' is-child' : ''}${added ? ' is-added' : ''}`}
        disabled={added}
        title={`${service.name}\n${service.path ?? service.url ?? ''}\n${added ? '已经在这张图里' : '点击加入图层'}`}
        onClick={() => { if (!added) onPick(service.id) }}
      >
        <span className="mgis-pl-picker-glyph">{glyphOf(service.kind)}</span>
        <span className="mgis-pl-picker-name">{service.name}</span>
        {added
          ? <span className="mgis-pl-kind is-muted">已添加</span>
          : <span className={`mgis-pl-kind is-${KIND_TONE[service.kind] ?? 'muted'}`}>
            {KIND_LABEL[service.kind] ?? service.kind}
          </span>}
        {!added && <PlusIcon size={12} />}
      </button>
    )
  }

  return (
    <div className="mgis-pl-dock" role="dialog" aria-label="从数据服务添加">
      <div className="mgis-pl-dock-head">
        <b>从数据服务添加</b>
        <span className="mgis-pl-picker-count">{addable}</span>
        <span className="mgis-pl-spacer" />
        <button type="button" className="mgis-pl-iconbtn" title="关闭" aria-label="关闭" onClick={onClose}>
          <XIcon size={12} />
        </button>
      </div>

      {services.length > 8 && (
        <div className="mgis-pl-picker-search">
          <input
            autoFocus
            className="mgis-pl-input"
            value={query}
            placeholder="按名字或 id 过滤…"
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
      )}

      <div className="mgis-pl-picker-list">
        {layers.length === 0 && (
          <div className="mgis-pl-empty">
            {keyword && candidates.length === 0 ? '没有匹配的服务。' : '暂无可导入的服务图层。'}
          </div>
        )}

        {loose.map((service) => row(service, false))}

        {named.map(([key, items]) => {
          const open = !folded.has(key)
          return (
            <div key={key} className="mgis-pl-picker-group-box">
              <button type="button" className="mgis-pl-picker-group" title={key}
                onClick={() => toggle(key)}>
                {open ? <ChevronDownIcon size={9} /> : <ChevronRightIcon size={9} />}
                <FolderOpenIcon size={12} />
                <span className="mgis-pl-picker-group-name">{key}</span>
                <span className="mgis-pl-picker-count">{items.length}</span>
              </button>
              {open && items.map((service) => row(service, true))}
            </div>
          )
        })}
      </div>
    </div>
  )
}

/** 服务落在哪个"数据服务"分组：catalog 根下的相对目录（空 = 根上直接放的） */
function groupOf(service: ServiceDto, roots: string[]): string {
  if (!service.path) return ''
  const path = service.path.replace(/\\/g, '/')
  const dir = path.replace(/\/[^/]+$/, '')
  let best = ''
  for (const root of roots) {
    const base = root.replace(/\\/g, '/').replace(/\/+$/, '')
    if (dir !== base && !dir.startsWith(`${base}/`)) continue
    if (base.length > best.length) best = base
  }
  if (!best) return dir.split('/').pop() ?? ''
  return dir.slice(best.length).replace(/^\/+/, '')
}

function glyphOf(kind: string) {
  if (kind === 'vector') return <VectorIcon size={13} />
  if (kind === 'table') return <TableIcon size={13} />
  if (kind === 'mosaic') return <MosaicIcon size={13} />
  return <RasterIcon size={13} />
}