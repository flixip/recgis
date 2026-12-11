import { useEffect, useMemo, useState } from 'react'
import { api } from './api'
import { MapCanvas } from './components/MapCanvas'
import { CatalogPanel } from './components/CatalogPanel'
import { FolderPicker } from './components/FolderPicker'
import { Legend } from './components/Legend'
import type {
  CogStateDto, Layer, ResourceDto, VectorStateDto, ViewDto,
} from './types'

type Notice = { kind: 'ok' | 'error'; text: string } | null

/** 矢量描边色：按加入顺序轮转，同一层重画还是同一个颜色。 */
const LAYER_COLORS = ['#17a06d', '#e8590c', '#7048e8', '#c2255c', '#0c8599', '#a16207']

export function App() {
  const [roots, setRoots] = useState<string[]>([])
  const [view, setView] = useState<ViewDto | null>(null)
  const [selected, setSelected] = useState<ResourceDto | null>(null)
  const [state, setState] = useState<CogStateDto | null>(null)
  const [vector, setVector] = useState<VectorStateDto | null>(null)
  const [layers, setLayers] = useState<Layer[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const [notice, setNotice] = useState<Notice>(null)
  const [fit, setFit] = useState<{ path: string; key: number } | null>(null)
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

  const onSelect = (resource: ResourceDto) => run('inspect', async () => {
    setSelected(resource)
    setState(null)
    setVector(null)
    if (resource.kind === 'vector') {
      setVector(await api.vectorState(resource.path))
      return
    }
    setState(await api.inspect(resource.path))
  })

  /** 加入地图：栅格要渲染参数，矢量要要素（服务端已转 WGS84）。 */
  const onAdd = (resource: ResourceDto) => run('add', async () => {
    if (resource.kind === 'vector') {
      const dto = await api.vector(resource.path)
      const layer: Layer = {
        id: resource.path, path: resource.path, name: resource.name,
        kind: 'vector', visible: true, spec: null, feature: dto.features.geojson,
        color: LAYER_COLORS[layers.length % LAYER_COLORS.length],
      }
      setLayers((current) => [...current.filter((item) => item.id !== layer.id), layer])
      setFit({ path: resource.path, key: Date.now() })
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
    const layer: Layer = {
      id: resource.path, path: resource.path, name: resource.name,
      kind: 'raster', visible: true, spec, feature: null,
      color: LAYER_COLORS[layers.length % LAYER_COLORS.length],
    }
    setLayers((current) => {
      const index = current.findIndex((item) => item.id === layer.id)
      if (index < 0) return [...current, layer]
      const next = current.slice()
      next[index] = layer
      return next
    })
    setFit({ path: resource.path, key: Date.now() })
    setNotice({
      kind: 'ok',
      text: spec.render_helper === 'recommend'
        ? '已加入地图：服务端按规则推荐了渲染参数'
        : '已加入地图：按调用方参数渲染',
    })
  })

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
      setLayers((current) => current.filter((layer) => layer.id !== resource.path))
      setSelected(null)
      setState(null)
      setVector(null)
      await refresh()
      setNotice({
        kind: 'ok',
        text: `删了 ${result.removed.length} 个文件，释放 ${(result.freed_bytes / 1024 ** 2).toFixed(2)} MB`,
      })
    })
  }

  const top = useMemo(() => [...layers].reverse().find((layer) => layer.visible), [layers])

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
          state={state}
          vector={vector}
          busy={busy}
          onBrowse={() => setPicking(true)}
          onUnmount={onUnmount}
          onSelect={onSelect}
          onAdd={onAdd}
          onConvert={onConvert}
          onDelete={onDelete}
        />

        <div className="mgis-stage">
          <MapCanvas layers={layers} fit={fit} />

          {layers.length > 0 && (
            <div className="mgis-layers">
              {layers.map((layer) => (
                <div className="mgis-layer" key={layer.id}>
                  <button className="mgis-eye" title={layer.visible ? '隐藏' : '显示'}
                          onClick={() => setLayers((current) =>
                            current.map((item) => item.id === layer.id
                              ? { ...item, visible: !item.visible } : item))}>
                    {layer.visible ? '◉' : '○'}
                  </button>
                  <span className={`mgis-kind mgis-kind--${layer.kind}`} />
                  <span className="mgis-layer-name" title={layer.path}>{layer.name}</span>
                  <button className="mgis-link" onClick={() => setFit({ path: layer.path, key: Date.now() })}>
                    定位
                  </button>
                  <button className="mgis-link" title="从地图移除"
                          onClick={() => setLayers((current) => current.filter((item) => item.id !== layer.id))}>
                    ×
                  </button>
                </div>
              ))}
            </div>
          )}

          {top && (
            <div className="mgis-legend-box">
              <div className="mgis-legend-head">
                {top.name}
                <em>{top.kind === 'vector'
                  ? '矢量'
                  : top.spec?.render_helper === 'recommend' ? '服务端推荐' : '调用方指定'}</em>
              </div>
              {top.kind === 'vector' ? (
                <div className="mgis-legend">
                  <div className="mgis-legend-row">
                    <i style={{ background: top.color }} />
                    <span>{top.feature?.features.length ?? 0} 个要素</span>
                  </div>
                  <div className="mgis-legend-meta">描边与填充同色 · 悬停看名称</div>
                </div>
              ) : (
                <>
                  {top.spec && <Legend legend={top.spec.legend} />}
                  <div className="mgis-legend-meta">
                    {top.spec?.meta.bands} 波段 · {top.spec?.meta.shape[1]}×{top.spec?.meta.shape[0]}
                    {(top.spec?.meta.ovrs.length ?? 0) > 0 && ` · ovr ${top.spec?.meta.ovrs.join('/')}`}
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
    </div>
  )
}
