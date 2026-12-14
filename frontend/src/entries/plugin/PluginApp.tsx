/** 插件页：三分之一宽的那一块，要装下 minigis 的"能力面"。
 *
 * 结构只有一层：**两页签 + 一个栈**。
 *   [catalog] [mapdoc]  ← 页签
 *   栈里三种页：列表 / 属性面板 / 地图；都是整块替换，左上角返回。
 * 窄栏里不叠浮层、不做 dock——一层浮一层就没法退了。
 */
import { useCallback, useEffect, useState } from 'react'
import { api } from '../../contract/api'
import type { MapDto, ServiceDto, ViewDto } from '../../contract/types'
import { CatalogTab } from './CatalogTab'
import { FolderPicker } from './FolderPicker'
import { MapDocTab } from './MapDocTab'
import { MapPage } from './MapPage'
import { PropertyPanel } from './PropertyPanel'
import type { Target } from './target'
import { Btn } from './ui'

type Page =
  | { name: 'tabs' }
  | { name: 'props'; target: Target }
  | { name: 'map'; id: string }
  | { name: 'picker' }

type Tab = 'catalog' | 'mapdoc'

export function PluginApp() {
  const [page, setPage] = useState<Page>({ name: 'tabs' })
  const [tab, setTab] = useState<Tab>('catalog')
  const [view, setView] = useState<ViewDto | null>(null)
  const [services, setServices] = useState<ServiceDto[]>([])
  const [maps, setMaps] = useState<MapDto[]>([])
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)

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

  async function mountFolder(path: string) {
    await api.mount(path)
    await load()
    setPage({ name: 'tabs' })
  }

  async function unmountFolder(path: string) {
    try {
      await api.unmount(path)
      await load()
      setPage({ name: 'tabs' })
    } catch (err) {
      setError((err as Error).message)
    }
  }

  async function deleteService(service: ServiceDto) {
    if (!window.confirm(`删除服务「${service.name}」？用到它的图会少这一层。`)) return
    try {
      await api.deleteService(service.id)
      setPage({ name: 'tabs' })
      await load()
    } catch (err) {
      setError((err as Error).message)
    }
  }

  async function publish(path: string) {
    const made = await api.publish(path)
    await load()
    return made
  }

  if (error && !view) {
    return (
      <div className="mgis-pl">
        <div className="mgis-pl-offline">
          <b>连不上 minigis 服务</b>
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
                  onUnmount={unmountFolder}
                  onDeleteService={deleteService}
                />
              )
              : (
                <MapDocTab
                  maps={maps}
                  onOpen={(id) => setPage({ name: 'map', id })}
                  onChanged={refresh}
                />
              )}
          </div>
        </>
      )}

      {page.name === 'picker' && (
        <FolderPicker onCancel={() => setPage({ name: 'tabs' })} onMount={mountFolder} />
      )}

      {page.name === 'props' && (
        <PropertyPanel
          target={page.target}
          services={services}
          onBack={() => setPage({ name: 'tabs' })}
          onChanged={refresh}
          onUnmount={unmountFolder}
          onDeleteService={deleteService}
          onPublish={publish}
        />
      )}

      {page.name === 'map' && (
        <MapPage mapId={page.id} onBack={() => setPage({ name: 'tabs' })} />
      )}
    </div>
  )
}
