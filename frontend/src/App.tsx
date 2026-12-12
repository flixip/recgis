import { useEffect, useRef, useState } from 'react'
import { api } from './api'
import { BASEMAPS, DEFAULT_BASEMAP_ID } from './basemap'
import { MapCanvas } from './components/MapCanvas'
import { CornerStack } from './components/CornerStack'
import { ZoomPad } from './components/ZoomPad'
import { FolderPicker } from './components/FolderPicker'
import { LayerPanel } from './components/LayerPanel'
import { LegendBox } from './components/LegendBox'
import { OperationDock } from './components/OperationDock'
import { Sidebar } from './components/Sidebar'
import { PreferenceDialog } from './components/PreferenceDialog'
import { InfoDialog } from './components/info/InfoDialog'
import { ServiceDialog } from './components/info/ServiceDialog'
import { GearIcon, MoonIcon, PanelIcon, SunIcon } from './icons'
import { applyTheme, initialTheme, type Theme } from './theme'
import { initialPrefs, resolveCorner, savePrefs, type Prefs } from './prefs'
import type {
  CogStateDto, Layer, RasterInfoDto, ResourceDto, ServiceDto, TableDto, VectorInfoDto,
  ViewDto,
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
  const [services, setServices] = useState<ServiceDto[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [notice, setNotice] = useState<Notice>(null)
  const [fit, setFit] = useState<{ id: string; key: number } | null>(null)
  const [picking, setPicking] = useState(false)
  /** 底图是单选：null = 不要底图；换一张就换一张 */
  const [baseId, setBaseId] = useState<string | null>(DEFAULT_BASEMAP_ID)
  const [serviceOpen, setServiceOpen] = useState<ServiceDto | null>(null)
  /** 侧栏收起后地图占满，左上一个竖条按钮能再拉出来 */
  const [sideOpen, setSideOpen] = useState(true)
  const [theme, setTheme] = useState<Theme>(initialTheme)
  /** 控件摆哪：dock 横竖、图层管理器与缩放按钮在哪个角。落 localStorage */
  const [prefs, setPrefs] = useState<Prefs>(initialPrefs)
  const [prefsOpen, setPrefsOpen] = useState(false)
  /** 自己画的缩放按钮要摸到地图实例（Leaflet 的 zoomControl 关掉了） */
  const zoomApi = useRef<{ in: () => void; out: () => void } | null>(null)

  const updatePrefs = (patch: Partial<Prefs>) => setPrefs((current) => {
    const merged = { ...current, ...patch }
    // 轴或贴边变了，原来挑的收起角可能已经不合法，跟着挪到同侧
    const next: Prefs = 'dockAxis' in patch || 'dockX' in patch || 'dockY' in patch
      ? { ...merged, dockCorner: resolveCorner(merged) }
      : merged
    savePrefs(next)
    return next
  })

  useEffect(() => { applyTheme(theme) }, [theme])
  const flipTheme = () => setTheme((value) => (value === 'dark' ? 'light' : 'dark'))

  /** 提示条自己收：5 秒不点下一个动作就挂着，挡地图中间那块 */
  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(null), 5000)
    return () => window.clearTimeout(timer)
  }, [notice])

  const refresh = async () => {
    const next = await api.view()
    setView(next)
    setRoots(next.roots)
  }

  /** 服务列表是另一个真源（落盘），刷新页面/发布之后都要重读 */
  const refreshServices = async () => {
    setServices((await api.services()).services)
  }

  useEffect(() => {
    api.catalog()
      .then(({ roots: known }) => {
        setRoots(known)
        if (known.length > 0) return refresh()
      })
      .catch((error: Error) => setNotice({ kind: 'error', text: `连不上服务：${error.message}` }))
    refreshServices().catch((error: Error) =>
      setNotice({ kind: 'error', text: `读服务列表失败：${error.message}` }))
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

  /** 新层一律插到最上面；同一服务再加 = 原位置刷新（保留显隐/透明度/颜色） */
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

  /** 服务的瓦片地址：外部服务直接用它的模板；本地服务走代理，rev 破缓存 */
  const tilesOf = (service: ServiceDto) =>
    service.source === 'external' && service.url
      ? service.url
      : api.tileUrl(service.id, service.rev)

  /** 服务入图：本地栅格要 spec（图例+meta），本地矢量要要素页，外部服务什么都没有 */
  const onAddService = (service: ServiceDto) => run('add', async () => {
    if (service.source === 'external') {
      addLayer({
        id: service.id, service, kind: 'raster', visible: true, opacity: 1,
        spec: null, feature: null, tiles: service.url ?? '', color: LAYER_COLORS[0],
      })
      setNotice({ kind: 'ok', text: `已加入外部服务：${service.name}` })
      return
    }
    if (service.stale || !service.path) throw new Error('这个服务的真源不在了，先重新发布')

    if (service.kind === 'vector') {
      const dto = await api.vector(service.path)
      addLayer({
        id: service.id, service, kind: 'vector', visible: true, opacity: 1,
        spec: null, feature: dto.features.geojson, tiles: '', color: LAYER_COLORS[0],
      })
      setFit({ id: service.id, key: Date.now() })
      const { returned, truncated } = dto.features
      setNotice({
        kind: 'ok',
        text: truncated
          ? `已加入地图：只画了前 ${returned} 个要素（共 ${dto.state.features} 个）`
          : `已加入地图：${returned} 个要素（${dto.state.geometry ?? '未知几何'}）`,
      })
      return
    }

    const spec = await api.serviceSpec(service.id)
    addLayer({
      id: service.id, service, kind: 'raster', visible: true, opacity: 1,
      spec, feature: null, tiles: tilesOf(service), color: LAYER_COLORS[0],
    })
    setFit({ id: service.id, key: Date.now() })
    setNotice({
      kind: 'ok',
      text: spec.render_helper === 'recommend'
        ? `已加入服务：${service.name}（服务端推荐渲染）`
        : `已加入服务：${service.name}`,
    })
  })

  /** 发布真源为服务：发布成功就把这层加到地图上，省一次点击 */
  const onPublish = (resource: ResourceDto) => run('publish', async () => {
    const service = await api.publish(resource.path)
    await refreshServices()
    setInfoOpen(false)
    await onAddService(service)
  })

  /** 粘一个 XYZ 模板 = 建一个外部服务（只读），不是直接塞一层 */
  const onPublishUrl = (url: string) => run('publish', async () => {
    const service = await api.publishUrl(url)
    await refreshServices()
    setNotice({ kind: 'ok', text: `已添加外部服务：${service.name}` })
  })

  const onDeleteService = (service: ServiceDto) => {
    if (!window.confirm(`删除服务「${service.name}」？真源文件不会被删。`)) return
    run('service-delete', async () => {
      await api.deleteService(service.id)
      setLayers((current) => current.filter((item) => item.id !== service.id))
      setActiveId((current) => (current === service.id ? null : current))
      await refreshServices()
      setNotice({ kind: 'ok', text: `已删除服务：${service.name}` })
    })
  }

  /** 服务详情里改完渲染：服务表换成新对象，已在图上的那层换瓦片与图例 */
  const onServiceSaved = async (updated: ServiceDto) => {
    setServices((current) => current.map((item) => (item.id === updated.id ? updated : item)))
    setServiceOpen(updated)
    if (!layers.some((layer) => layer.id === updated.id)) return
    try {
      const spec = updated.source === 'external' ? null : await api.serviceSpec(updated.id)
      setLayers((current) => current.map((layer) => (layer.id === updated.id
        ? { ...layer, service: updated, tiles: tilesOf(updated), spec: spec ?? layer.spec }
        : layer)))
    } catch (error) {
      setNotice({ kind: 'error', text: (error as Error).message })
    }
  }

  const onToggle = (id: string) => setLayers((current) =>
    current.map((item) => (item.id === id ? { ...item, visible: !item.visible } : item)))

  const onOpacity = (id: string, opacity: number) => setLayers((current) =>
    current.map((item) => (item.id === id ? { ...item, opacity } : item)))

  /** 图层改名 = 改服务名（图层没有自己的名字，名字只在服务上） */
  const onRename = async (id: string, name: string) => {
    try {
      const service = await api.updateService(id, { name })
      setServices((current) => current.map((item) => (item.id === id ? service : item)))
      setLayers((current) => current.map((item) => (item.id === id ? { ...item, service } : item)))
    } catch (error) {
      setNotice({ kind: 'error', text: (error as Error).message })
    }
  }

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
    if (!window.confirm(`删除 ${resource.name} 及其旁车（.ovr/.aux.xml 等）？\n指向它的服务也会一起删掉。`)) return
    run('delete', async () => {
      const result = await api.remove(resource.path)
      // 服务被级联删了：图层跟着下掉（手动挪文件不会走到这里，那种情况靠 stale）
      const { services: next } = await api.services()
      setServices(next)
      const alive = new Set(next.map((item) => item.id))
      setLayers((current) => current.filter((layer) => alive.has(layer.id)))
      setActiveId((current) => (current && !alive.has(current) ? null : current))
      setSelected(null)
      setInfoOpen(false)
      setState(null)
      setRasterInfo(null)
      setVectorInfo(null)
      setTable(null)
      await refresh()
      const cascaded = result.services_removed?.length ?? 0
      setNotice({
        kind: 'ok',
        text: `删了 ${result.removed.length} 个文件，释放 ${(result.freed_bytes / 1024 ** 2).toFixed(2)} MB`
          + (cascaded > 0 ? `，连带 ${cascaded} 个服务` : ''),
      })
    })
  }

  const base = BASEMAPS.find((item) => item.id === baseId) ?? null

  return (
    <div className="mgis-app">
      {sideOpen && (
        <Sidebar
          view={view}
          roots={roots}
          services={services}
          selected={selected}
          inspecting={busy === 'inspect'}
          busy={busy}
          baseId={baseId}
          theme={theme}
          onBrowse={() => setPicking(true)}
          onUnmount={onUnmount}
          onSelect={onSelect}
          onPublish={onPublish}
          onAddService={onAddService}
          onOpenService={setServiceOpen}
          onDeleteService={onDeleteService}
          onPublishUrl={onPublishUrl}
          onBase={setBaseId}
          onTheme={flipTheme}
          onPrefs={() => setPrefsOpen(true)}
          onCollapse={() => setSideOpen(false)}
        />
      )}

      <div className="mgis-stage">
        {!sideOpen && (
          <div className="mgis-rail">
            <button className="mgis-rail-btn" title="展开侧栏" aria-label="展开侧栏"
                    onClick={() => setSideOpen(true)}>
              <PanelIcon />
            </button>
            <button className="mgis-rail-btn" title="界面偏好" aria-label="界面偏好"
                    onClick={() => setPrefsOpen(true)}>
              <GearIcon />
            </button>
            <button className="mgis-rail-btn" title="切换主题" aria-label="切换主题"
                    onClick={flipTheme}>
              {theme === 'dark' ? <SunIcon /> : <MoonIcon />}
            </button>
          </div>
        )}

        {notice && (
          <div className={`mgis-toast mgis-toast--${notice.kind}`}>{notice.text}</div>
        )}

        <MapCanvas layers={layers} fit={fit} base={base}
                   onMap={(map) => {
                     zoomApi.current = map
                       ? { in: () => map.zoomIn(), out: () => map.zoomOut() }
                       : null
                   }} />

        {/* 四角一列一个队列：先入队的贴角，谁被关掉后面的自动补位 */}
        <CornerStack items={[
          ...(prefs.zoomVisible ? [{
            id: 'zoom',
            corner: prefs.zoom,
            node: <ZoomPad onZoom={(delta) => {
              if (delta > 0) zoomApi.current?.in()
              else zoomApi.current?.out()
            }} />,
          }] : []),
          ...(prefs.layersVisible ? [{
            id: 'layers',
            corner: prefs.layers,
            node: (
              <LayerPanel
                layers={layers}
                activeId={activeId}
                baseId={baseId}
                onBase={setBaseId}
                onActive={setActiveId}
                onToggle={onToggle}
                onOpacity={onOpacity}
                onMove={onMove}
                onReorder={onReorder}
                onRename={onRename}
                onLocate={onLocate}
                onOpen={setServiceOpen}
                onRemove={onRemoveLayer}
                onClear={() => { setLayers([]); setActiveId(null) }}
              />
            ),
          }] : []),
          // 图例也排队：一个图层一份，都在「图例区」挑的那个角里摞着
          ...(prefs.legendsVisible ? layers
            .filter((layer) => layer.visible && layer.service.legend?.visible)
            .map((layer) => ({
              id: `legend-${layer.id}`,
              corner: prefs.legends,
              node: <LegendBox layer={layer} />,
            })) : []),
        ]} />

        {prefs.dockVisible && (
          <OperationDock
            axis={prefs.dockAxis}
            x={prefs.dockX}
            y={prefs.dockY}
            corner={prefs.dockCorner}
            closed={prefs.dockClosed}
            onClosed={(dockClosed) => updatePrefs({ dockClosed })}
          />
        )}
      </div>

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
          onPublish={() => onPublish(selected)}
          onConvert={onConvert}
          onDelete={() => onDelete(selected)}
          onPage={onTablePage}
        />
      )}

      {serviceOpen && (
        <ServiceDialog
          service={serviceOpen}
          onClose={() => setServiceOpen(null)}
          onSaved={onServiceSaved}
          onAddToMap={(service) => { setServiceOpen(null); void onAddService(service) }}
        />
      )}

      {prefsOpen && (
        <PreferenceDialog prefs={prefs} onChange={updatePrefs} onClose={() => setPrefsOpen(false)} />
      )}
    </div>
  )
}



