import { useEffect, useState } from 'react'
import { api } from './api'
import { MapCanvas } from './components/MapCanvas'
import { CatalogPanel } from './components/CatalogPanel'
import { FolderPicker } from './components/FolderPicker'
import { LayerPanel } from './components/LayerPanel'
import { Legend } from './components/Legend'
import { InfoDialog } from './components/info/InfoDialog'
import type {
  CogStateDto, Layer, RasterInfoDto, ResourceDto, TableDto, VectorInfoDto, ViewDto,
} from './types'

type Notice = { kind: 'ok' | 'error'; text: string } | null

/** 属性表一页的行数：面板窄，50 行足够翻，再多是滚动不是阅读 */
const TABLE_LIMIT = 50

/** 图层配色：按加入顺序轮转，同一层重画还是同一个颜色。 */
const LAYER_COLORS = ['#17a06d', '#e8590c', '#7048e8', '#c2255c', '#0c8599', '#a16207']

/** 外部瓦片层叫什么：域名就够认人了，认不出就退回原串。 */
function urlLabel(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '') || '外部瓦片'
  } catch {
    return url.replace(/^https?:\/\//, '').slice(0, 24) || '外部瓦片'
  }
}

export function App() {
  const [roots, setRoots] = useState<string[]>([])
  const [view, setView] = useState<ViewDto | null>(null)
  const [selected, setSelected] = useState<ResourceDto | null>(null)
  const [infoOpen, setInfoOpen] = useState(false)
  const [state, setState] = useState<CogStateDto | null>(null)
  const [rasterInfo, setRasterInfo] = useState<RasterInfoDto | null>(null)
  const [vectorInfo, setVectorInfo] = useState<VectorInfoDto | null>(null)
  const [table, setTable] = useState<TableDto | null>(null)
  const [tableBusy, setTableBusy] = useState(false)
  const [layers, setLayers] = useState<Layer[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [notice, setNotice] = useState<Notice>(null)
  const [fit, setFit] = useState<{ id: string; key: number } | null>(null)
  const [picking, setPicking] = useState(false)

  const refresh = async () => {
    const next = await api.view()
    setView(next)
    setRoots(next.roots)
  }

  useEffect(() => {
    api.catalog()
      .then(({ roots: known }) => {
        setRoots(known)
        if (known.length > 0) return refresh()
      })
      .catch((error: Error) => setNotice({ kind: 'error', text: `连不上服务：${error.message}` }))
  }, [])

  const run = async (tag: string, action: () => Promise<void>) => {
    setBusy(tag)
    setNotice(null)
    try {
      await action()
    } catch (error) {
      setNotice({ kind: 'error', text: (error as Error).message })
    } finally {
      setBusy(null)
    }
  }

  const onMount = (path: string) => run('mount', async () => {
    await api.mount(path)
    await refresh()
    setNotice({ kind: 'ok', text: `已连接 ${path}` })
  })

  const onPick = (path: string) => {
    setPicking(false)
    onMount(path)
  }

  const onUnmount = (path: string) => run('unmount', async () => {
    await api.unmount(path)
    await refresh()
  })

  /** 点一行 = 打开详情浮层；数据没回来时浮层自己显示"读取属性…" */
  const onSelect = (resource: ResourceDto) => {
    setInfoOpen(true)
    void run('inspect', async () => {
      setSelected(resource)
      setState(null)
      setRasterInfo(null)
      setVectorInfo(null)
      setTable(null)
      if (resource.kind === 'vector') {
        const info = await api.vectorInfo(resource.path)
        setVectorInfo(info)
        setTable(await api.vectorTable(resource.path, info.layer, 0, TABLE_LIMIT))
        return
      }
      const [cog, info] = await Promise.all([
        api.inspect(resource.path), api.rasterInfo(resource.path),
      ])
      setState(cog)
      setRasterInfo(info)
    })
  }

  const closeInfo = () => setInfoOpen(false)

  /** 属性表翻页：只换表，不动选中态，失败也不清空当前页 */
  const onTablePage = async (offset: number) => {
    if (!selected || !vectorInfo) return
    setTableBusy(true)
    try {
      setTable(await api.vectorTable(selected.path, vectorInfo.layer, offset, TABLE_LIMIT))
    } catch (error) {
      setNotice({ kind: 'error', text: (error as Error).message })
    } finally {
      setTableBusy(false)
    }
  }

  /** 新层一律插到最上面；同 id 再加 = 原位置替换（保留已有的显隐/透明度/颜色） */
  const addLayer = (layer: Layer) => {
    setLayers((current) => {
      const index = current.findIndex((item) => item.id === layer.id)
      if (index < 0) {
        const used = new Set(current.map((item) => item.color))
        const color = LAYER_COLORS.find((item) => !used.has(item))
          ?? LAYER_COLORS[current.length % LAYER_COLORS.length]
        return [...current, { ...layer, color }]
      }
      const next = current.slice()
      next[index] = {
        ...layer,
        color: current[index].color,
        visible: current[index].visible,
        opacity: current[index].opacity,
      }
      return next
    })
    setActiveId(layer.id)
  }

  /** 加入地图：栅格要渲染参数，矢量要要素（服务端已转 WGS84）。 */
  const onAdd = (resource: ResourceDto) => run('add', async () => {
    if (resource.kind === 'vector') {
      const dto = await api.vector(resource.path)
      addLayer({
        id: resource.path, path: resource.path, name: resource.name,
        kind: 'vector', source: 'catalog', visible: true, opacity: 1,
        spec: null, feature: dto.features.geojson, url: null, color: LAYER_COLORS[0],
      })
      setFit({ id: resource.path, key: Date.now() })
      setInfoOpen(false)
      const { returned, truncated } = dto.features
      setNotice({
        kind: 'ok',
        text: truncated
          ? `已加入地图：只画了前 ${returned} 个要素（共 ${dto.state.features} 个）`
          : `已加入地图：${returned} 个要素（${dto.state.geometry ?? '未知几何'}）`,
      })
      return
    }

    const spec = await api.spec(resource.path)
    addLayer({
      id: resource.path, path: resource.path, name: resource.name,
      kind: 'raster', source: 'catalog', visible: true, opacity: 1,
      spec, feature: null, url: null, color: LAYER_COLORS[0],
    })
    setFit({ id: resource.path, key: Date.now() })
    setInfoOpen(false)
    setNotice({
      kind: 'ok',
      text: spec.render_helper === 'recommend'
        ? '已加入地图：服务端按规则推荐了渲染参数'
        : '已加入地图：按调用方参数渲染',
    })
  })

  /** 手填一层瓦片：合法性和连通性都不在这里查，报错会出现在瓦片请求里 */
  const onAddUrl = (url: string) => {
    const id = `url:${url}`
    addLayer({
      id, path: null, name: urlLabel(url), kind: 'raster', source: 'url',
      visible: true, opacity: 1, spec: null, feature: null, url, color: LAYER_COLORS[0],
    })
    setNotice({ kind: 'ok', text: `已加入外部瓦片：${urlLabel(url)}` })
  }

  const onToggle = (id: string) => setLayers((current) =>
    current.map((item) => (item.id === id ? { ...item, visible: !item.visible } : item)))

  const onOpacity = (id: string, opacity: number) => setLayers((current) =>
    current.map((item) => (item.id === id ? { ...item, opacity } : item)))

  const onRename = (id: string, name: string) => setLayers((current) =>
    current.map((item) => (item.id === id ? { ...item, name } : item)))

  const onMove = (id: string, delta: number) => setLayers((current) => {
    const from = current.findIndex((item) => item.id === id)
    const to = from + delta
    if (from < 0 || to < 0 || to >= current.length) return current
    const next = current.slice()
    const [moving] = next.splice(from, 1)
    next.splice(to, 0, moving)
    return next
  })

  /** 拖拽结果是"上层在前"的 id 表，这里翻回叠放顺序（0 在最下） */
  const onReorder = (idsTopFirst: string[]) => setLayers((current) => {
    const byId = new Map(current.map((item) => [item.id, item]))
    const next = idsTopFirst
      .map((id) => byId.get(id))
      .filter((item): item is Layer => Boolean(item))
      .reverse()
    return next.length === current.length ? next : current
  })

  const onRemoveLayer = (id: string) => {
    setLayers((current) => current.filter((item) => item.id !== id))
    setActiveId((current) => (current === id ? null : current))
  }

  const onLocate = (id: string) => setFit({ id, key: Date.now() })

  const onConvert = (mode: 'auto' | 'external' | 'internal' | 'cog') => {
    if (!selected) return
    run('convert', async () => {
      const result = await api.convert(selected.path, mode)
      setState(await api.inspect(selected.path))
      await refresh()
      setNotice({
        kind: 'ok',
        text: result.created
          ? `${result.mode}：生成了 ${result.target.split(/[\\/]/).pop()}`
          : '已经有概览，什么都没动',
      })
    })
  }

  const onDelete = (resource: ResourceDto) => {
    if (!window.confirm(`删除 ${resource.name} 及其旁车（.ovr/.aux.xml 等）？`)) return
    run('delete', async () => {
      const result = await api.remove(resource.path)
      setLayers((current) => current.filter((layer) => layer.path !== resource.path))
      setActiveId((current) => (current === resource.path ? null : current))
      setSelected(null)
      setInfoOpen(false)
      setState(null)
      setRasterInfo(null)
      setVectorInfo(null)
      setTable(null)
      await refresh()
      setNotice({
        kind: 'ok',
        text: `删了 ${result.removed.length} 个文件，释放 ${(result.freed_bytes / 1024 ** 2).toFixed(2)} MB`,
      })
    })
  }

  /** 图例跟着"选中的那层"；没选就退到最上面一层可见的 */
  const shown = layers.find((layer) => layer.id === activeId && layer.visible)
    ?? [...layers].reverse().find((layer) => layer.visible)

  return (
    <div className="mgis-app">
      <header className="mgis-head">
        <div className="mgis-brand">minigis</div>
        <div className="mgis-sub">目录 · 渲染 · 瓦片</div>
        {notice && (
          <div className={`mgis-notice mgis-notice--${notice.kind}`}>{notice.text}</div>
        )}
        <div className="mgis-spacer" />
        <div className="mgis-stat">
          {layers.length} 层 · {view ? `${view.counts.resources} 资源` : '未连接'}
        </div>
      </header>

      <main className="mgis-body">
        <CatalogPanel
          view={view}
          roots={roots}
          selected={selected}
          inspecting={busy === 'inspect'}
          busy={busy}
          onBrowse={() => setPicking(true)}
          onUnmount={onUnmount}
          onSelect={onSelect}
          onAdd={onAdd}
        />

        <div className="mgis-stage">
          <MapCanvas layers={layers} fit={fit} />

          <LayerPanel
            layers={layers}
            activeId={activeId}
            onActive={setActiveId}
            onToggle={onToggle}
            onOpacity={onOpacity}
            onMove={onMove}
            onReorder={onReorder}
            onRename={onRename}
            onLocate={onLocate}
            onRemove={onRemoveLayer}
            onAddUrl={onAddUrl}
            onClear={() => { setLayers([]); setActiveId(null) }}
          />

          {shown && (
            <div className="mgis-legend-box">
              <div className="mgis-legend-head">
                {shown.name}
                <em>{shown.kind === 'vector'
                  ? '矢量'
                  : shown.source === 'url'
                    ? '外部瓦片'
                    : shown.spec?.render_helper === 'recommend' ? '服务端推荐' : '调用方指定'}</em>
              </div>
              {shown.kind === 'vector' ? (
                <div className="mgis-legend">
                  <div className="mgis-legend-row">
                    <i style={{ background: shown.color }} />
                    <span>{shown.feature?.features.length ?? 0} 个要素</span>
                  </div>
                  <div className="mgis-legend-meta">描边与填充同色 · 悬停看名称</div>
                </div>
              ) : shown.source === 'url' ? (
                <div className="mgis-legend-meta">{shown.url}</div>
              ) : (
                <>
                  {shown.spec && <Legend legend={shown.spec.legend} />}
                  <div className="mgis-legend-meta">
                    {shown.spec?.meta.bands} 波段 · {shown.spec?.meta.shape[1]}×{shown.spec?.meta.shape[0]}
                    {(shown.spec?.meta.ovrs.length ?? 0) > 0 && ` · ovr ${shown.spec?.meta.ovrs.join('/')}`}
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      </main>

      {picking && (
        <FolderPicker roots={roots} onClose={() => setPicking(false)} onPick={onPick} />
      )}

      {infoOpen && selected && (
        <InfoDialog
          resource={selected}
          raster={rasterInfo}
          vector={vectorInfo}
          table={table}
          tableBusy={tableBusy}
          state={state}
          loading={busy === 'inspect'}
          busy={busy}
          onClose={closeInfo}
          onAdd={() => onAdd(selected)}
          onConvert={onConvert}
          onDelete={() => onDelete(selected)}
          onPage={onTablePage}
        />
      )}
    </div>
  )
}
