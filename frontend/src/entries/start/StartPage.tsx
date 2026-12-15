/** 开始页：进工作台之前的那一屏（Office 后台页那一路的皮）。
 *
 * 为什么要多这一屏（以前 `/` 直接就是工作台）：工程化以后"当前这张图"不再是唯一的东西，
 * 进来第一件事是**选**——最近做过哪几张、目录里有哪些、服务发了哪些。
 * 把这件事塞进工作台，等于每张图都要先开一个空的才能换到另一张。
 *
 * 分五栏（左栏是导航，右栏是内容，同一时刻只看一栏）：
 *  1. **开始**：打招呼 + 新建卡片 + 最近工程（`*.mapjson` 是真源，列表只是快捷方式）；
 *  2. **新建**：一张空地图；
 *  3. **打开**：从盘符往下走，`.mapjson` 点开就是那张图，数据文件选起来可以发布；
 *  4. **数据服务**：发出去的服务在本机都有哪些；
 *  5. **选项**：默认空间、服务地址这类"这一台机器的事实"。
 *
 * **这一版没有预览**：以前右半边挂着一块只读地图，既是视觉上的第二种语言（亮底、
 * 有瓦片、有图例），又和"入口页"这件事打架。先把入口做干净，预览怎么回来另议。
 *
 * 皮的口径：Office 那种深色后台页——深灰底、左栏大图标、白卡片、细分割线，
 * 不用立体边框、不用菜单栏。所有规则都关在 `.bs` 里，不碰工作台的样式。
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { api } from '../../contract/api'
import {
  ArrowUpIcon, ChevronDownIcon, ChevronRightIcon, FileIcon, FolderIcon, FolderOpenIcon,
  GearIcon, HomeIcon, MapIcon, PublishIcon, RasterIcon, RefreshIcon, ServiceIcon, TableIcon,
  VectorIcon,
} from '../../view/icons'
import type {
  BrowseDto, BrowseEntry, MapDto, ResourceKind, ServiceDto, SpaceDto,
} from '../../contract/types'

/** 进工作台：`/map/{id}`；`draft` 是一张还没存过的新图 */
const enter = (id: string) => { window.location.href = `/map/${encodeURIComponent(id)}` }

type Pane = 'start' | 'new' | 'open' | 'services' | 'options'

/** 要发布的东西：从"打开"那栏里选出来的一个数据文件 */
interface Picked { path: string; name: string; kind: ResourceKind }

/** 路径太长只看尾巴：右边两段就够认人，全路径留给 tooltip */
function tail(path: string, keep = 2): string {
  const parts = path.split(/[\\/]/).filter(Boolean)
  return parts.length <= keep ? path : `…\\${parts.slice(-keep).join('\\')}`
}

/** 服务端给的是 epoch 秒：列表里只关心"哪一天" */
function when(seconds: number): string {
  if (!seconds) return '—'
  const date = new Date(seconds * 1000)
  const now = new Date()
  const same = date.getFullYear() === now.getFullYear()
  return same ? `${date.getMonth() + 1}月${date.getDate()}日`
    : `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()}`
}

function greeting(): string {
  const hour = new Date().getHours()
  if (hour < 6) return '夜深了'
  if (hour < 12) return '上午好'
  if (hour < 14) return '中午好'
  if (hour < 18) return '下午好'
  return '晚上好'
}

const KIND_LABEL: Record<ResourceKind, string> = {
  raster: '栅格', vector: '矢量', mosaic: '镶嵌', table: '表', map: '工程',
}

const KIND_ICON: Record<ResourceKind, typeof MapIcon> = {
  raster: RasterIcon, vector: VectorIcon, mosaic: RasterIcon, table: TableIcon, map: MapIcon,
}

export function StartPage() {
  const [pane, setPane] = useState<Pane>('start')
  const [roots, setRoots] = useState<string[]>([])
  const [services, setServices] = useState<ServiceDto[]>([])
  const [maps, setMaps] = useState<MapDto[]>([])
  const [space, setSpace] = useState<SpaceDto | null>(null)
  /** "打开"那一栏里正在看的目录（null = 此电脑） */
  const [browse, setBrowse] = useState<BrowseDto | null>(null)
  const [browsing, setBrowsing] = useState(false)
  const [picked, setPicked] = useState<Picked | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [notice, setNotice] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)

  const say = (kind: 'ok' | 'error', text: string) => setNotice({ kind, text })

  /* 提示四秒后自己走掉：后台页没有状态栏，不该留一条永久的字 */
  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(null), 4000)
    return () => window.clearTimeout(timer)
  }, [notice])

  const load = useCallback(async (quiet = false) => {
    try {
      const [catalog, svc, docs, home] = await Promise.all([
        api.catalog(), api.services(), api.maps(), api.space(),
      ])
      setRoots(catalog.roots)
      setServices(svc.services)
      setMaps(docs.maps)
      setSpace(home)
      if (!quiet) say('ok', '已刷新')
    } catch (error) {
      say('error', `读不到服务端：${(error as Error).message}`)
    }
  }, [])

  useEffect(() => { void load(true) }, [load])

  /** 走目录。判据在后端 Rule 那一条，这里只负责把结果摆出来 */
  const go = useCallback(async (path: string | null) => {
    setBrowsing(true)
    try {
      setBrowse(await api.browse(path, true))
    } catch (error) {
      say('error', `打不开这个目录：${(error as Error).message}`)
    } finally {
      setBrowsing(false)
    }
  }, [])

  /* 第一次切到"打开"才去读目录：开始页刷一次就够，别替用户翻他的盘 */
  useEffect(() => {
    if (pane === 'open' && browse === null) void go(null)
  }, [pane, browse, go])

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

  const connect = (path: string) => run('mount', async () => {
    await api.mount(path)
    await load(true)
    await go(path)
    say('ok', `已连接 ${tail(path, 1)}`)
  })

  const publish = () => {
    if (!picked) return
    void run('publish', async () => {
      const service = await api.publish(picked.path)
      setServices((current) => [service, ...current.filter((item) => item.id !== service.id)])
      setPicked(null)
      say('ok', `已发布服务：${service.name}`)
    })
  }

  const entries = browse?.entries ?? []
  const mounted = browse?.path ? roots.includes(browse.path) : false

  const navItems: { key: Pane; label: string; icon: typeof HomeIcon }[] = [
    { key: 'start', label: '开始', icon: HomeIcon },
    { key: 'new', label: '新建', icon: FileIcon },
    { key: 'open', label: '打开', icon: FolderOpenIcon },
    { key: 'services', label: '数据服务', icon: ServiceIcon },
  ]

  /* ------------------------------------------------------------ 开始那一栏 */

  const cards = [
    { key: 'blank', name: '空白地图', icon: <MapIcon size={40} />, run: () => enter('draft'),
      hint: '先开一张草稿，保存时再决定存哪儿' },
    { key: 'open', name: '打开工程', icon: <FolderOpenIcon size={40} />, run: () => setPane('open'),
      hint: '从盘里找一份 .mapjson' },
    { key: 'connect', name: '连接文件夹', icon: <FolderIcon size={40} />, run: () => setPane('open'),
      hint: '把数据目录接进目录树' },
  ]

  const startPane = (
    <>
      <header className="bs-head">
        <h1>{greeting()}</h1>
      </header>

      <section className="bs-sec">
        <h2 className="bs-sec-title"><ChevronDownIcon size={12} />新建</h2>
        <div className="bs-cards">
          {cards.map((card) => (
            <button key={card.key} className="bs-card" title={card.hint} onClick={card.run}>
              <span className="bs-card-art">{card.icon}</span>
              <span className="bs-card-name">{card.name}</span>
            </button>
          ))}
        </div>
        <div className="bs-more">
          <button className="bs-link" onClick={() => setPane('open')}>
            从文件夹里找 <span className="bs-arrow">→</span>
          </button>
        </div>
      </section>

      <section className="bs-sec">
        <div className="bs-tabs">
          <button className="bs-tab is-on">最近<span className="bs-tab-count">{maps.length}</span></button>
        </div>
        <div className="bs-table-head">
          <span>名称</span>
          <span className="bs-col-when">已修改</span>
        </div>
        {maps.length === 0 ? (
          <p className="bs-empty">还没有工程。上面新建一张，保存下来就会出现在这儿。</p>
        ) : (
          <div className="bs-files">
            {maps.map((doc) => (
              <button key={doc.id} className="bs-file" onClick={() => enter(doc.id)}
                      title={doc.path ?? '还没落盘'}>
                <span className="bs-file-icon is-map"><MapIcon size={22} /></span>
                <span className="bs-file-text">
                  <span className="bs-file-name">{doc.name}</span>
                  <span className="bs-file-sub">
                    {doc.path ? tail(doc.path, 3) : '未落盘'}
                    {` · ${doc.layers.length} 层`}
                  </span>
                </span>
                <span className="bs-col-when">{when(doc.updated_at)}</span>
              </button>
            ))}
          </div>
        )}
      </section>
    </>
  )

  /* ------------------------------------------------------------ 新建那一栏 */

  const newPane = (
    <>
      <header className="bs-head"><h1>新建</h1></header>
      <section className="bs-sec">
        <div className="bs-cards is-big">
          <button className="bs-card" onClick={() => enter('draft')}
                  title="新建一张空地图：先是一张草稿，保存时再决定存哪个目录">
            <span className="bs-card-art"><MapIcon size={48} /></span>
            <span className="bs-card-name">空白地图</span>
          </button>
        </div>
        <p className="bs-note">
          新建出来的是<b>草稿</b>：还没有文件、也没有 id。在工作台里按「保存」，才落成一份
          <code>*.mapjson</code>——落盘之后它才会进「最近」，也才能被拷走、被分享。
        </p>
      </section>
    </>
  )

  /* ------------------------------------------------------------ 打开那一栏 */

  const row = (entry: BrowseEntry) => {
    if (entry.type === 'dir') {
      return (
        <button key={entry.path} className="bs-file" onClick={() => void go(entry.path)}
                title={entry.mounted ? `${entry.path}\n这个目录已经在目录树里` : entry.path}>
          <span className="bs-file-icon is-dir"><FolderIcon size={22} /></span>
          <span className="bs-file-text">
            <span className="bs-file-name">{entry.name}</span>
            {entry.mounted && <span className="bs-file-sub">已在目录树里</span>}
          </span>
          <span className="bs-col-when">文件夹</span>
        </button>
      )
    }
    const kind = (entry.kind ?? 'raster') as ResourceKind
    const Icon = KIND_ICON[kind]
    const isMap = kind === 'map'
    const on = picked?.path === entry.path
    return (
      <button key={entry.path} className={`bs-file${on ? ' is-on' : ''}`}
              title={isMap ? `${entry.path}\n打开这张图` : `${entry.path}\n选中后可发布为服务`}
              onClick={() => (isMap ? openProject(entry.path)
                : setPicked({ path: entry.path, name: entry.name, kind }))}>
        <span className={`bs-file-icon is-${kind}`}><Icon size={22} /></span>
        <span className="bs-file-text">
          <span className="bs-file-name">{entry.name}</span>
          <span className="bs-file-sub">{isMap ? '点一下打开' : '点一下选中'}</span>
        </span>
        <span className="bs-col-when">{KIND_LABEL[kind]}</span>
      </button>
    )
  }

  const openPane = (
    <>
      <header className="bs-head">
        <h1>打开</h1>
        <button className="bs-btn" onClick={() => void go(browse?.path ?? null)}
                disabled={browsing || busy !== null}>
          <RefreshIcon size={13} /><span>刷新</span>
        </button>
      </header>

      <div className="bs-tools">
        {/* 盘符根再往上没有"父目录"，但应该回得到"此电脑"——不然从 E: 进来就出不去 */}
        <button className="bs-btn" disabled={!browse?.path}
                title={browse?.path ? `回到 ${browse.parent ?? '此电脑'}` : '已经在最外层'}
                onClick={() => void go(browse?.parent ?? null)}>
          <ArrowUpIcon size={13} /><span>上级</span>
        </button>
        <span className="bs-crumb" title={browse?.path ?? '此电脑'}>
          {browse?.path ?? '此电脑'}
        </span>
        <span className="bs-tools-gap" />
        <button className="bs-btn" disabled={!browse?.path || mounted || busy !== null}
                title={browse?.path ? (mounted ? '这个目录已经在目录树里' : `把 ${browse.path} 接进目录树`)
                  : '先在下面进到一个目录里'}
                onClick={() => browse?.path && connect(browse.path)}>
          <FolderOpenIcon size={13} /><span>连接此文件夹</span>
        </button>
        <button className="bs-btn is-primary" disabled={!picked || busy !== null}
                title={picked ? `把 ${picked.name} 发布成服务` : '先在下面选一个数据文件'}
                onClick={publish}>
          <PublishIcon size={13} /><span>发布服务</span>
        </button>
      </div>

      {browse === null ? (
        <p className="bs-empty">{browsing ? '正在读…' : '还没有读到目录'}</p>
      ) : (
        <>
          {browse.path === null && (
            <section className="bs-sec is-tight">
              <h2 className="bs-sec-title"><FolderIcon size={12} />常用位置</h2>
              {space && (
                <button className="bs-file" onClick={() => void go(space.path)}
                        title={space.path}>
                  <span className="bs-file-icon is-dir"><FolderOpenIcon size={22} /></span>
                  <span className="bs-file-text">
                    <span className="bs-file-name">默认空间</span>
                    <span className="bs-file-sub">{space.path}</span>
                  </span>
                  <ChevronRightIcon size={12} className="bs-file-caret" />
                </button>
              )}
              {roots.filter((root) => root !== space?.path).map((root) => (
                <button key={root} className="bs-file" onClick={() => void go(root)} title={root}>
                  <span className="bs-file-icon is-dir"><FolderOpenIcon size={22} /></span>
                  <span className="bs-file-text">
                    <span className="bs-file-name">{tail(root, 1)}</span>
                    <span className="bs-file-sub">目录树里已连接</span>
                  </span>
                  <ChevronRightIcon size={12} className="bs-file-caret" />
                </button>
              ))}
            </section>
          )}
          <div className="bs-table-head">
            <span>{browse.path === null ? '位置' : '名称'}</span>
            <span className="bs-col-when">类型</span>
          </div>
          {entries.length === 0 ? (
            <p className="bs-empty">这个目录里没有能打开的东西（只认数据文件和 .mapjson）</p>
          ) : (
            <div className="bs-files">{entries.map(row)}</div>
          )}
        </>
      )}

      <footer className="bs-foot">
        {picked ? `已选：${picked.name}（${KIND_LABEL[picked.kind]}）` : `共 ${entries.length} 项`}
        {browse?.truncated ? '（太多，只列了一部分）' : ''}
      </footer>
    </>
  )

  /* -------------------------------------------------------- 数据服务那一栏 */

  const servicesPane = (
    <>
      <header className="bs-head">
        <h1>数据服务<span className="bs-head-count">{services.length}</span></h1>
        <button className="bs-btn" onClick={() => void load()} disabled={busy !== null}>
          <RefreshIcon size={13} /><span>刷新</span>
        </button>
      </header>
      <div className="bs-tools">
        <button className="bs-btn" onClick={() => setPane('open')}>
          <FolderOpenIcon size={13} /><span>去挑一个文件</span>
        </button>
        <button className="bs-btn is-primary" disabled={!picked || busy !== null}
                title={picked ? `把 ${picked.name} 发布成服务` : '先在「打开」里选一个数据文件'}
                onClick={publish}>
          <PublishIcon size={13} /><span>发布服务</span>
        </button>
        <span className="bs-tools-gap" />
        {picked && <span className="bs-crumb is-quiet">已选：{picked.name}</span>}
      </div>
      {services.length === 0 ? (
        <p className="bs-empty">还没有服务。到「打开」里选一个数据文件，按「发布服务」。</p>
      ) : (
        <>
          <div className="bs-table-head">
            <span>名称</span>
            <span className="bs-col-when">版本</span>
          </div>
          <div className="bs-files">
            {services.map((service) => {
              /* 外部服务没有本地文件：path 是 null，别拼进去 */
              const source = service.source === 'external'
                ? '外部服务' : tail(service.path ?? '', 2)
              return (
                <div key={service.id} className={`bs-file is-static${service.stale ? ' is-stale' : ''}`}
                     title={(service.source === 'external' ? service.url : service.path) ?? ''}>
                  <span className={`bs-file-icon is-${service.kind}`}><ServiceIcon size={22} /></span>
                  <span className="bs-file-text">
                    <span className="bs-file-name">{service.name}</span>
                    <span className="bs-file-sub">
                      {KIND_LABEL[service.kind]}
                      {` · ${source}`}
                      {service.stale ? ' · 真源不在' : ''}
                    </span>
                  </span>
                  <span className="bs-col-when">{service.kind === 'table' ? '—' : `v${service.rev}`}</span>
                </div>
              )
            })}
          </div>
        </>
      )}
    </>
  )

  /* ------------------------------------------------------------ 选项那一栏 */

  const optionsPane = (
    <>
      <header className="bs-head"><h1>选项</h1></header>
      <section className="bs-sec">
        <h2 className="bs-sec-title">这一台机器</h2>
        <dl className="bs-kv">
          <dt>默认空间</dt>
          <dd><code>{space?.path ?? '…'}</code>{space?.mounted ? '（已挂进目录树）' : '（未挂载）'}</dd>
          <dt>服务地址</dt>
          <dd><code>{window.location.origin}</code></dd>
          <dt>目录树</dt>
          <dd>{roots.length} 个根{roots.length > 0 ? `：${roots.map((root) => tail(root, 1)).join('、')}` : ''}</dd>
          <dt>工程文件</dt>
          <dd>一张图 = 一份 <code>*.mapjson</code>，谁都能打开它</dd>
        </dl>
      </section>
      <section className="bs-sec">
        <h2 className="bs-sec-title">还没做的</h2>
        <p className="bs-note">
          预览（选一个服务就地看一眼）、控件主题、收藏夹——这些先留空，等口径定下来再放回来。
        </p>
      </section>
    </>
  )

  const paneBody = pane === 'start' ? startPane
    : pane === 'new' ? newPane
      : pane === 'open' ? openPane
        : pane === 'services' ? servicesPane : optionsPane

  return (
    <div className="bs">
      <aside className="bs-rail">
        <div className="bs-brand">minigis</div>
        <nav className="bs-nav">
          {navItems.map((item) => {
            const Icon = item.icon
            return (
              <button key={item.key} className={`bs-nav-item${pane === item.key ? ' is-on' : ''}`}
                      onClick={() => setPane(item.key)}>
                <span className="bs-nav-icon"><Icon size={26} /></span>
                <span className="bs-nav-label">{item.label}</span>
              </button>
            )
          })}
        </nav>
        <div className="bs-rail-foot">
          <button className={`bs-nav-item is-small${pane === 'options' ? ' is-on' : ''}`}
                  onClick={() => setPane('options')}>
            <span className="bs-nav-icon"><GearIcon size={18} /></span>
            <span className="bs-nav-label">选项</span>
          </button>
        </div>
      </aside>

      <main className={`bs-main${browsing ? ' is-busy' : ''}`}>{paneBody}</main>

      {notice && (
        <div className={`bs-toast${notice.kind === 'error' ? ' is-error' : ''}`}>{notice.text}</div>
      )}
    </div>
  )
}