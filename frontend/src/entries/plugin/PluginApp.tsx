/** 插件页：三分之一宽的那一块，要装下 minigis 的"能力面"。
 *
 * 结构只有一层：**两页签 + 一个栈**。
 *   [catalog] [mapdoc]  ← 页签
 *   栈里三种页：列表 / 属性面板 / 地图；都是整块替换，左上角返回。
 * 窄栏里不叠浮层、不做 dock——一层浮一层就没法退了。
 *
 * 唯一的例外是"地图里点开一个服务"：那一页**盖在地图上**（`.mgis-pl-cover`），
 * 底下那张图不卸载——草稿、相机、已经画出来的瓦片都还在，返回就是原样。
 * 把一个改了一半的草稿因为"去看一眼渲染参数"就丢掉，比多一层要糟得多。
 *
 * 破坏性动作（删服务 / 删地图 / 断文件夹）都走页内确认层：插件页在 sandbox
 * iframe 里，原生 confirm 会被丢掉，按钮看起来就"没反应"。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '../../contract/api'
import type { MapDimension, MapDto, ServiceDto, ViewDto } from '../../contract/types'
import { CatalogTab } from './CatalogTab'
import { FolderPicker } from './FolderPicker'
import { MapDocTab } from './MapDocTab'
import { MapPage } from './MapPage'
import { PropertyPanel } from './PropertyPanel'
import type { Target } from './target'
import type { PropTab } from './target'
import { Btn, ConfirmSheet } from './ui'

type Page =
  | { name: 'tabs' }
  | { name: 'props'; target: Target; tab?: PropTab }
  /** id = null 是还没存过的新草稿；seed 变一次 = 重新打开一张（MapPage 按它重挂） */
  | { name: 'map'; id: string | null; seed: number }
  | { name: 'picker' }

type Tab = 'catalog' | 'mapdoc'

/** 待确认的破坏性动作；文案与执行都在这里，行/面板只负责"提出请求" */
type Pending =
  | { kind: 'service'; service: ServiceDto }
  | { kind: 'map'; map: MapDto }
  | { kind: 'folder'; path: string }

function confirmLabel(pending: Pending): string {
  return pending.kind === 'folder' ? '断开' : '删除'
}

function confirmTitle(pending: Pending): string {
  switch (pending.kind) {
    case 'service': return `删除服务「${pending.service.name}」？`
    case 'map': return `删除地图「${pending.map.name}」？`
    case 'folder': return `断开文件夹「${pending.path}」？`
  }
}

function confirmDetail(pending: Pending): string {
  switch (pending.kind) {
    case 'service': return '用到它的地图会少这一层。磁盘上的真源文件不动。'
    case 'map': return '挂出去的分享链接会一起作废，删了就找不回来。'
    case 'folder': return '只是从 catalog 断开，磁盘上的文件不动。'
  }
}

export function PluginApp() {
  const [page, setPage] = useState<Page>({ name: 'tabs' })
  const [tab, setTab] = useState<Tab>('catalog')
  const [view, setView] = useState<ViewDto | null>(null)
  const [services, setServices] = useState<ServiceDto[]>([])
  const [maps, setMaps] = useState<MapDto[]>([])
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [pending, setPending] = useState<Pending | null>(null)
  const [pendingBusy, setPendingBusy] = useState(false)
  const [pendingError, setPendingError] = useState<string | null>(null)
  /** 地图页上面那层属性面板（服务详情 / 渲染参数）；不占页栈，关掉就回到原图 */
  const [cover, setCover] = useState<{ target: Target; tab?: PropTab; dimension?: MapDimension } | null>(null)
  const seed = useRef(0)

  const load = useCallback(async () => {
    try {
      const [catalog, serviceList, mapList] = await Promise.all([
        api.view(), api.services(), api.maps(),
      ])
      setView(catalog)
      setServices(serviceList.services)
      setMaps(mapList.maps)
      setError(null)
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { void load() }, [load])

  const refresh = useCallback(() => { void load() }, [load])

  /** 打开一张地图 / 开一张空草稿：seed 每次 +1，同一张图再打开也重新取一遍投影 */
  const openMap = (id: string | null) => {
    seed.current += 1
    setPage({ name: 'map', id, seed: seed.current })
  }

  /** 三种破坏性动作共用一张确认层，点"取消"或 Esc 就退掉 */
  const ask = (next: Pending) => {
    setPendingError(null)
    setPending(next)
  }

  const askDeleteService = (service: ServiceDto) => ask({ kind: 'service', service })
  const askDeleteMap = (map: MapDto) => ask({ kind: 'map', map })
  const askUnmount = (path: string) => ask({ kind: 'folder', path })

  useEffect(() => {
    if (!pending) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !pendingBusy) setPending(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [pending, pendingBusy])

  async function runPending() {
    if (!pending) return
    setPendingBusy(true)
    setPendingError(null)
    try {
      if (pending.kind === 'service') {
        await api.deleteService(pending.service.id)
        setCover(null)
        setPage({ name: 'tabs' })
      } else if (pending.kind === 'map') {
        await api.mapDelete(pending.map.id)
        setCover(null)
      } else {
        await api.unmount(pending.path)
        setCover(null)
        setPage({ name: 'tabs' })
      }
      setPending(null)
      await load()
    } catch (err) {
      setPendingError((err as Error).message)
    } finally {
      setPendingBusy(false)
    }
  }

  async function mountFolder(path: string) {
    await api.mount(path)
    await load()
    setPage({ name: 'tabs' })
  }

  async function publish(path: string) {
    const made = await api.publish(path)
    await load()
    return made
  }

  /** 属性面板：catalog 里点开是整页；从地图里点开是盖在图上的一层（底下的草稿不动） */
  const propsPanel = (target: Target, tab2: PropTab | undefined, onBack: () => void,
    backLabel?: string, dimension?: MapDimension) => (
    <PropertyPanel
      target={target}
      initialTab={tab2}
      backLabel={backLabel}
      dimension={dimension}
      services={services}
      onBack={onBack}
      onChanged={refresh}
      onUnmount={askUnmount}
      onDeleteService={askDeleteService}
      onPublish={publish}
    />
  )

  if (error && !view) {
    return (
      <div className="mgis-pl">
        <div className="mgis-pl-offline">
          <b>连不上 recgis 服务</b>
          <p>先在本机起服务：<code>mgis serve start</code></p>
          <p className="is-weak">{error}</p>
          <Btn onClick={refresh}>重试</Btn>
        </div>
      </div>
    )
  }

  return (
    <div className="mgis-pl">
      {error && view && <div className="mgis-pl-toast">{error}</div>}

      {page.name === 'tabs' && (
        <>
          <div className="mgis-pl-tabbar">
            <button type="button" className={`mgis-pl-tab${tab === 'catalog' ? ' is-on' : ''}`}
              onClick={() => setTab('catalog')}>catalog</button>
            <button type="button" className={`mgis-pl-tab${tab === 'mapdoc' ? ' is-on' : ''}`}
              onClick={() => setTab('mapdoc')}>mapdoc</button>
            <span className="mgis-pl-spacer" />
            <button type="button" className="mgis-pl-textbtn" onClick={refresh} title="重新读取">刷新</button>
          </div>
          <div className="mgis-pl-content">
            {tab === 'catalog'
              ? (
                <CatalogTab
                  roots={view?.roots ?? []}
                  resources={view?.resources ?? []}
                  services={services}
                  busy={loading}
                  onOpenProps={(target) => setPage({ name: 'props', target })}
                  onOpenPicker={() => setPage({ name: 'picker' })}
                  onUnmount={askUnmount}
                  onDeleteService={askDeleteService}
                />
              )
              : (
                <MapDocTab
                  maps={maps}
                  onOpen={openMap}
                  onCreate={() => openMap(null)}
                  onChanged={refresh}
                  onDelete={askDeleteMap}
                />
              )}
          </div>
        </>
      )}

      {page.name === 'picker' && (
        <FolderPicker onCancel={() => setPage({ name: 'tabs' })} onMount={mountFolder} />
      )}

      {page.name === 'props' && propsPanel(page.target, page.tab, () => setPage({ name: 'tabs' }))}

      {page.name === 'map' && (
        <>
          <MapPage
            key={page.seed}
            mapId={page.id}
            map={maps.find((item) => item.id === page.id) ?? null}
            services={services}
            roots={view?.roots ?? []}
            onBack={() => setPage({ name: 'tabs' })}
            onChanged={refresh}
            onCreated={(id) => setPage((current) => (
              current.name === 'map' ? { ...current, id } : current))}
            onOpenService={(id, dimension) => setCover({
              target: { kind: 'service', id }, tab: 'visual', dimension,
            })}
          />
          {cover && (
            <div className="mgis-pl-cover">
              {propsPanel(cover.target, cover.tab, () => setCover(null), '地图', cover.dimension)}
            </div>
          )}
        </>
      )}

      {pending && (
        <ConfirmSheet
          title={confirmTitle(pending)}
          detail={confirmDetail(pending)}
          confirmLabel={confirmLabel(pending)}
          busy={pendingBusy}
          error={pendingError}
          onCancel={() => { if (!pendingBusy) setPending(null) }}
          onConfirm={() => { void runPending() }}
        />
      )}
    </div>
  )
}