/** 开始页：进工作台之前的那一屏。
 *
 * 为什么要多这一屏（以前 `/` 直接就是工作台）：工程化以后"当前这张图"不再是唯一的东西，
 * 进来第一件事是**选**——最近做过哪几张、目录里有哪些、哪个服务值得先看一眼。
 * 把这件事塞进工作台，等于每张图都要先开一个空的才能换到另一张。
 *
 * 这一页只做四件事：
 *  1. 列**最近工程**（`*.map.json` 是真源，列表只是快捷方式），点开进 `/map/{id}`；
 *  2. 列**文件夹连接**的树（工程文件也在里面，点一下就是打开那张图）；
 *  3. 列**数据服务**，选了就地预览——不用先建一张图；
 *  4. 能把一个数据文件**发布成服务**（开始页就能把数据接进来，不用先进地图）。
 *
 * 皮肤是**经典微软**那一路（灰底、立体边框、Tahoma、菜单栏 + 工具条 + 状态栏）：
 * 这一页是"入口"，不该和地图页抢视觉；控件主题以后统一安排，这里先不发明新东西。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../../contract/api'
import { buildMounts, type DirNode, type MountNode } from '../../domain/tree'
import { FolderPicker } from '../../editor/FolderPicker'
import { Viewer } from '../../view/Viewer'
import {
  ChevronIcon, FolderIcon, FolderOpenIcon, GlobeIcon, MapIcon, PublishIcon, RasterIcon,
  ServiceIcon, TableIcon, VectorIcon, XIcon,
} from '../../view/icons'
import type {
  MapDto, ResourceDto, ServiceDto, ShareViewDto, SpaceDto, ViewDto,
} from '../../contract/types'

/** 进工作台：`/map/{id}`；`draft` 是一张还没存过的新图 */
const enter = (id: string) => { window.location.href = `/map/${encodeURIComponent(id)}` }

/** 路径太长只看尾巴：右边两段就够认人，全路径留给 tooltip */
function tail(path: string, keep = 2): string {
  const parts = path.split(/[\\/]/).filter(Boolean)
  return parts.length <= keep ? path : `…\\${parts.slice(-keep).join('\\')}`
}

export function StartPage() {
  const [view, setView] = useState<ViewDto | null>(null)
  const [roots, setRoots] = useState<string[]>([])
  const [services, setServices] = useState<ServiceDto[]>([])
  const [maps, setMaps] = useState<MapDto[]>([])
  const [space, setSpace] = useState<SpaceDto | null>(null)
  /** 树里选中的数据文件（发布的对象） */
  const [picked, setPicked] = useState<ResourceDto | null>(null)
  /** 预览的那一个服务 + 它的投影 */
  const [preview, setPreview] = useState<{ service: ServiceDto; view: ShareViewDto } | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [notice, setNotice] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  const [menu, setMenu] = useState<string | null>(null)
  const [pickingDir, setPickingDir] = useState(false)
  const [pickingMap, setPickingMap] = useState(false)
  /** 视图菜单里能关掉的三块 */
  const [show, setShow] = useState({ recents: true, files: true, services: true })
  const [about, setAbout] = useState(false)

  const say = (kind: 'ok' | 'error', text: string) => setNotice({ kind, text })

  const load = useCallback(async () => {
    try {
      const [catalog, listing, svc, docs, home] = await Promise.all([
        api.catalog(), api.view(), api.services(), api.maps(), api.space(),
      ])
      setRoots(catalog.roots)
      setView({ ...listing, roots: catalog.roots })
      setServices(svc.services)
      setMaps(docs.maps)
      setSpace(home)
      say('ok', '就绪')
    } catch (error) {
      say('error', `读不到服务端：${(error as Error).message}`)
    }
  }, [])

  useEffect(() => { void load() }, [load])

  /* 菜单：点开一个，点别处收起（原生菜单的行为，别做成"再点一次才关"） */
  useEffect(() => {
    if (!menu) return
    const close = () => setMenu(null)
    window.addEventListener('pointerdown', close)
    return () => window.removeEventListener('pointerdown', close)
  }, [menu])

  const mounts = useMemo(
    () => buildMounts(roots, view?.resources ?? []),
    [roots, view?.resources],
  )

  const run = async (tag: string, action: () => Promise<void>) => {
    setBusy(tag)
    try {
      await action()
    } catch (error) {
      say('error', (error as Error).message)
    } finally {
      setBusy(null)
    }
  }

  /** 打开一份工程文件：先让服务端"认下它"，拿到 id 再进工作台 */
  const openProject = (path: string) => run('open', async () => {
    const doc = await api.mapOpen(path)
    enter(doc.id)
  })

  /** 连点两个服务时，只认最后一次（先发的那个回来晚了不许盖新的） */
  const inFlight = useRef('')

  /** 选一个服务就地看一眼：表没有地图，说清楚而不报错 */
  const look = (service: ServiceDto) => run('preview', async () => {
    if (service.kind === 'table') {
      setPreview(null)
      say('ok', `${service.name} 是表：没有地图可预览，进工作台去「可视化」里放成图`)
      return
    }
    inFlight.current = service.id
    const doc = await api.servicePreview(service.id)
    if (inFlight.current !== service.id) return
    setPreview({ service, view: doc })
    say('ok', `预览：${service.name}`)
  })

  const publish = (resource: ResourceDto) => run('publish', async () => {
    const service = await api.publish(resource.path)
    setServices((current) => [service, ...current.filter((item) => item.id !== service.id)])
    say('ok', `已发布服务：${service.name}`)
    if (service.kind !== 'table') await look(service)
  })

  const connect = (path: string) => {
    setPickingDir(false)
    void run('mount', async () => {
      await api.mount(path)
      await load()
      say('ok', `已连接 ${tail(path)}`)
    })
  }

  /* ------------------------------------------------------------ 左栏三块 */

  const recents = show.recents && (
    <section className="nt-sec">
      <header className="nt-sec-head">
        <MapIcon size={13} />
        <b>最近工程</b>
        <span className="nt-sec-count">{maps.length}</span>
      </header>
      <div className="nt-sec-body is-sunken">
        {maps.length === 0 && <div className="nt-empty">还没有工程：新建一张，存下来就会出现在这儿</div>}
        {maps.map((doc) => (
          <button key={doc.id} className="nt-row nt-row--map"
                  title={`${doc.path ?? ''}\n${doc.layers.length} 层`}
                  onClick={() => enter(doc.id)}>
            <span className="nt-row-icon"><MapIcon size={13} /></span>
            <span className="nt-row-text">
              <span className="nt-row-name">{doc.name}</span>
              <span className="nt-row-sub">{doc.path ? tail(doc.path) : '未落盘'}</span>
            </span>
            <span className="nt-row-meta">{doc.layers.length} 层</span>
          </button>
        ))}
      </div>
    </section>
  )

  /** 树：目录行收起/展开，工程文件行点开就进工作台，数据文件行选起来准备发布 */
  const fileRow = (resource: ResourceDto, depth: number) => {
    const isMap = resource.kind === 'map'
    return (
      <button key={resource.path}
              className={`nt-row nt-row--file${picked?.path === resource.path ? ' is-picked' : ''}`}
              style={{ paddingLeft: 8 + depth * 14 }}
              title={isMap ? `${resource.path}\n打开这张图` : `${resource.path}\n选中后可发布为服务`}
              onClick={() => (isMap ? openProject(resource.path) : setPicked(resource))}>
        <span className="nt-row-caret" />
        <span className={`nt-row-icon is-${resource.kind}`}>
          {resource.kind === 'vector' ? <VectorIcon size={13} />
            : resource.kind === 'table' ? <TableIcon size={13} />
              : isMap ? <MapIcon size={13} /> : <RasterIcon size={13} />}
        </span>
        <span className="nt-row-text"><span className="nt-row-name">{resource.name}</span></span>
        {isMap && <span className="nt-tag">工程</span>}
      </button>
    )
  }

  const dirRow = (node: DirNode, depth: number, mount: MountNode, folded: Set<string>, flip: (key: string) => void) => {
    const key = `${mount.root}::${node.path}`
    const open = !folded.has(key)
    return (
      <div key={key}>
        <button className="nt-row nt-row--dir" style={{ paddingLeft: 8 + depth * 14 }}
                title={node.path ? `${mount.root}/${node.path}` : mount.root}
                onClick={() => flip(key)}>
          <span className={`nt-row-caret${open ? ' is-open' : ''}`}>
            {(node.dirs.length + node.files.length) > 0 && <ChevronIcon size={10} />}
          </span>
          <span className="nt-row-icon is-dir">
            {open ? <FolderOpenIcon size={13} /> : <FolderIcon size={13} />}
          </span>
          <span className="nt-row-text"><span className="nt-row-name">{node.name}</span></span>
        </button>
        {open && (
          <>
            {node.dirs.map((child) => dirRow(child, depth + 1, mount, folded, flip))}
            {node.files.map((file) => fileRow(file, depth + 1))}
          </>
        )}
      </div>
    )
  }

  const [folded, setFolded] = useState<Set<string>>(new Set())
  const flip = (key: string) => setFolded((current) => {
    const next = new Set(current)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    return next
  })

  const files = show.files && (
    <section className="nt-sec">
      <header className="nt-sec-head">
        <FolderIcon size={13} />
        <b>文件夹</b>
        <span className="nt-sec-count">{mounts.length}</span>
        <span className="nt-sec-gap" />
        <button className="nt-mini" title="连接一个文件夹到目录里"
                onClick={() => setPickingDir(true)}>连接…</button>
      </header>
      <div className="nt-sec-body is-sunken">
        {mounts.length === 0 && <div className="nt-empty">还没连文件夹</div>}
        {mounts.map((mount) => dirRow(mount.tree, 0, mount, folded, flip))}
      </div>
    </section>
  )

  const serviceList = show.services && (
    <section className="nt-sec">
      <header className="nt-sec-head">
        <ServiceIcon size={13} />
        <b>数据服务</b>
        <span className="nt-sec-count">{services.length}</span>
      </header>
      <div className="nt-sec-body is-sunken">
        {services.length === 0 && (
          <div className="nt-empty">还没有服务：在左边选一个数据文件，按工具条上的「发布服务」</div>
        )}
        {services.map((service) => (
          <button key={service.id}
                  className={`nt-row nt-row--svc${preview?.service.id === service.id ? ' is-picked' : ''}`
                    + `${service.stale ? ' is-stale' : ''}`}
                  title={`${service.name}\n${service.source === 'external' ? service.url : service.path}`}
                  onClick={() => void look(service)}>
            <span className="nt-row-icon"><ServiceIcon size={13} /></span>
            <span className="nt-row-text">
              <span className="nt-row-name">{service.name}</span>
              <span className="nt-row-sub">
                {service.kind === 'table' ? '表' : service.kind === 'vector' ? '矢量' : '栅格'}
                {service.source === 'external' ? ' · 外部' : ''}
                {service.stale ? ' · 真源不在' : ''}
              </span>
            </span>
            <span className="nt-row-meta">{service.kind === 'table' ? '表' : `v${service.rev}`}</span>
          </button>
        ))}
      </div>
    </section>
  )

  /* --------------------------------------------------------------- 菜单 */

  const menus: Record<string, { label: string; run?: () => void; check?: boolean; sep?: boolean }[]> = {
    文件: [
      { label: '新建地图', run: () => enter('draft') },
      { label: '打开工程文件…', run: () => setPickingMap(true) },
      { label: '连接文件夹…', run: () => setPickingDir(true) },
      { label: 'sep', sep: true },
      { label: '刷新', run: () => void load() },
    ],
    视图: [
      { label: '最近工程', check: show.recents, run: () => setShow((s) => ({ ...s, recents: !s.recents })) },
      { label: '文件夹连接', check: show.files, run: () => setShow((s) => ({ ...s, files: !s.files })) },
      { label: '数据服务', check: show.services, run: () => setShow((s) => ({ ...s, services: !s.services })) },
    ],
    帮助: [
      { label: '关于 minigis 开始页', run: () => setAbout(true) },
    ],
  }

  return (
    <div className="nt" onClick={() => setMenu(null)}>
      {/* 标题栏：经典那一版是深蓝 + 白字 + 右边三个方按钮 */}
      <div className="nt-title">
        <span className="nt-title-icon"><MapIcon size={13} /></span>
        <span className="nt-title-text">minigis — 开始</span>
        <span className="nt-title-gap" />
        <button className="nt-title-btn" title="最小化" aria-label="最小化" tabIndex={-1}>_</button>
        <button className="nt-title-btn" title="最大化" aria-label="最大化" tabIndex={-1}>□</button>
        <button className="nt-title-btn is-close" title="关闭" aria-label="关闭" tabIndex={-1}>×</button>
      </div>

      <nav className="nt-menu">
        {Object.entries(menus).map(([name, items]) => (
          <div key={name} className="nt-menu-slot">
            <button className={`nt-menu-btn${menu === name ? ' is-open' : ''}`}
                    onClick={(event) => {
                      event.stopPropagation()
                      setMenu(menu === name ? null : name)
                    }}>
              {name}
            </button>
            {menu === name && (
              <div className="nt-drop" onPointerDown={(event) => event.stopPropagation()}>
                {items.map((item, index) => (item.sep ? (
                  <div className="nt-drop-sep" key={`sep-${index}`} />
                ) : (
                  <button key={item.label} className="nt-drop-item"
                          onClick={() => { setMenu(null); item.run?.() }}>
                    <span className="nt-drop-check">{item.check ? '✓' : ''}</span>
                    {item.label}
                  </button>
                )))}
              </div>
            )}
          </div>
        ))}
      </nav>

      <div className="nt-tools">
        <button className="nt-btn" onClick={() => enter('draft')} title="新建一张空地图（草稿）">
          <MapIcon size={14} /><span>新建地图</span>
        </button>
        <button className="nt-btn" onClick={() => setPickingMap(true)} title="从任意目录打开一份 *.map.json">
          <FolderOpenIcon size={14} /><span>打开工程…</span>
        </button>
        <button className="nt-btn" onClick={() => setPickingDir(true)} title="把一个文件夹接进目录">
          <FolderIcon size={14} /><span>连接文件夹…</span>
        </button>
        <span className="nt-sep" />
        <button className="nt-btn" disabled={!picked || busy === 'publish'}
                title={picked ? `发布 ${picked.name} 为服务` : '先在下面选一个数据文件'}
                onClick={() => picked && void publish(picked)}>
          <PublishIcon size={14} /><span>发布服务</span>
        </button>
        <span className="nt-sep" />
        <button className="nt-btn" onClick={() => void load()} disabled={Boolean(busy)}>
          <GlobeIcon size={14} /><span>刷新</span>
        </button>
        <span className="nt-tools-gap" />
        {picked && (
          <span className="nt-picked" title={picked.path}>
            已选：{picked.name}
            <button className="nt-mini" title="取消选择" onClick={() => setPicked(null)}>
              <XIcon size={10} />
            </button>
          </span>
        )}
      </div>

      <div className="nt-body">
        <aside className="nt-left">
          {recents}
          {files}
          {serviceList}
        </aside>

        <main className="nt-main">
          <div className="nt-main-head">
            <b>{preview ? preview.service.name : '预览'}</b>
            {preview && <span className="nt-tag">只读</span>}
            <span className="nt-sec-gap" />
            {preview && (
              <span className="nt-main-meta">
                {preview.view.layers.length} 层 · {preview.service.source === 'external' ? '外部服务' : '服务渲染'}
              </span>
            )}
          </div>
          <div className="nt-main-body is-sunken">
            {preview ? (
              <Viewer view={preview.view} charts="none" />
            ) : (
              <div className="nt-blank">
                <MapIcon size={40} />
                <p>选一个数据服务就地看一眼，或者从左边打开一张图</p>
                <span>这里只是预览：看中了再进工作台改它</span>
              </div>
            )}
          </div>
        </main>
      </div>

      <div className="nt-status">
        <span className={`nt-status-cell is-main${notice?.kind === 'error' ? ' is-error' : ''}`}>
          {busy === 'publish' ? '正在发布…'
            : busy === 'open' ? '正在打开工程…'
              : busy === 'preview' ? '正在算预览…'
                : busy === 'mount' ? '正在连接…'
                  : notice?.text ?? '就绪'}
        </span>
        <span className="nt-status-cell">服务 {services.length}</span>
        <span className="nt-status-cell">最近工程 {maps.length}</span>
        <span className="nt-status-cell is-path" title={space?.path ?? ''}>
          默认空间 {space ? tail(space.path, 1) : '—'}{space?.mounted ? '（已挂载）' : ''}
        </span>
      </div>

      {pickingDir && (
        <FolderPicker roots={roots} mode="dir"
                      onClose={() => setPickingDir(false)} onPick={connect} />
      )}
      {pickingMap && (
        <FolderPicker roots={roots} mode="map"
                      onClose={() => setPickingMap(false)}
                      onPick={(path) => { setPickingMap(false); openProject(path) }} />
      )}

      {about && (
        <div className="nt-about-mask" onClick={() => setAbout(false)}>
          <div className="nt-about" onClick={(event) => event.stopPropagation()}>
            <div className="nt-title">
              <span className="nt-title-text">关于 minigis</span>
              <span className="nt-title-gap" />
              <button className="nt-title-btn" onClick={() => setAbout(false)}>×</button>
            </div>
            <div className="nt-about-body">
              <p><b>minigis</b> — 本地 GIS 工作台。</p>
              <p>一张图 = 一份 <code>*.map.json</code> 工程文件，谁都能打开它。</p>
              <p>默认空间：<code>{space?.path ?? '…'}</code></p>
            </div>
            <div className="nt-about-foot">
              <button className="nt-btn" onClick={() => setAbout(false)}>确定</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}