/** 目录的外壳：标题条 + 页签 + 底栏。
 *
 * 内容在 CatalogPanels 里（数据来源一块、服务一块），因为同一份内容有两个外壳：
 * 这里是从边上推出来 / 浮在角上的"侧栏"、"停靠"，以及主图那一列的窗格。
 * 哪个体现在由界面偏好里的 `catalogForm` 决定：sidebar / dock / pane。
 * （旧版的 showcase = 排进展示区已经撤了：展示区只属于分享页）
 *
 * 为什么侧栏里是页签：侧栏只有一列宽，并排会把树压成一条缝，
 * 所以两栏切换着看。
 *
 * 算子不进侧栏：它只会越加越多，塞这里要么滚一长条、要么挤成图标墙，
 * 所以单独立成地图上的 OperationDock。
 */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  BackIcon, BoardLeftIcon, BoardRightIcon, ChevronLeftIcon, CursorIcon, DownloadIcon, FolderIcon,
  FolderOpenIcon, FormulaIcon, GearIcon, GlobeIcon, HandIcon, LineIcon, LocateIcon, MapIcon,
  MinusIcon, MosaicIcon, MoonIcon, PaletteIcon, PanelIcon, PlusIcon, PointIcon, PolygonIcon,
  PublishIcon, RefreshIcon, SaveIcon, SearchIcon, ServiceIcon, ShareIcon, SlopeIcon, SnapIcon,
  StackIcon, SunIcon, TableIcon, TerrainIcon, ToolIcon, TrashIcon, XIcon,
} from '../view/icons'
import type { EditTool } from '../view/map/types'
import type { MapDimension, VectorStyle } from '../contract/types'
import { LineStyleFields, PointStyleFields, PolygonStyleFields } from './VectorStyleFields'
import type { Theme } from '../theme'
import { BASEMAPS } from '../domain/basemap'
import {
  defaultMapName, SHARE_COLUMN_KEYS, SHARE_WIDGET_KEYS,
  type ShareColumnKey, type ShareView, type ShareWidgetKey,
} from './state/mapdoc'
import { PaneResizer } from './PaneResizer'
import {
  onTitlebarDoubleClick, onTitlebarMouseDown, WindowControls,
} from '../view/WindowControls'
import { CORNERS, type Corner } from './state/prefs'
import {
  catalogCounts, FilesPanel, ServicesPanel, type CatalogProps,
} from './CatalogPanels'

/** 视图 → 控件里的一件东西，连同它能摆在哪儿。
 *  `on` 是"开没开"，`corner` 是它现在贴哪个角（浮着时才有意义），
 *  `corners` 收窄可选角（工具条只能贴它所在的那条边），
 *  `forms` 是角之外的那些摆法——浮层 / 停靠 / 展示区，没有就是只能贴角。 */
export interface WidgetSpec {
  key: string
  label: string
  on: boolean
  toggle: () => void
  corner: Corner
  corners?: Corner[]
  forms?: { key: string; label: string; on: boolean; hint?: string }[]
}

const REASON_TEXT: Record<string, string> = {
  hidden: '隐藏文件',
  junk: '垃圾文件',
  sidecar: '孤立旁车',
  unrecognized: '不认识',
  directory: '忽略目录',
}

type Tab = 'files' | 'services'
export type CatalogTab = Tab

/** 功能区四个页签：照 ArcGIS Pro / Office 的思路按"你在干哪一类事"分，
 *  而不是像原来那样一条横栏把几十个按钮摊平。
 *  「文件」不在里面：它不是页签，是一整页后台页（新建/打开/保存/共享那里都有）。
 *  控件开关（目录/图层/图例/缩放）还在，只是从"横栏上一排"挪到「视图」页签里——
 *  打开窗格是"视图"的事，不是"开始"的事。 */
type RibbonTab = 'home' | 'data' | 'edit' | 'analysis' | 'view' | 'share' | 'style'

const RIBBON_TABS: { id: RibbonTab; label: string; hint: string }[] = [
  { id: 'home', label: '开始', hint: '地图文件、共享、外观' },
  { id: 'data', label: '数据', hint: '添加数据与服务、连接文件夹、刷新目录、底图' },
  { id: 'edit', label: '编辑', hint: '选择、绘制点线面、捕捉、符号化、空间查询与分析' },
  { id: 'analysis', label: '分析', hint: '算子：转 COG / 镶嵌 / 波段表达式 / DEM 转地形 / 坡度' },
  { id: 'view', label: '视图', hint: '窗格开关、工具条与工具位置' },
]

/** 窗格那一组用哪张图标：键是 App 那边给的，认不出来的退回一个小方块 */
const PANE_ICONS: Record<string, ReactNode> = {
  catalog: <FolderIcon size={17} />,
  layers: <StackIcon size={17} />,
  tools: <ToolIcon size={17} />,
  legends: <PanelIcon size={17} />,
  dock: <ToolIcon size={17} />,
  zoom: <MinusIcon size={17} />,
}

/** 工具条浮着时能贴的四条边（「工具位置」那一排小按钮） */
export type DockEdge = 'top' | 'bottom' | 'left' | 'right'
const DOCK_EDGES: { id: DockEdge; label: string }[] = [
  { id: 'top', label: '贴顶' },
  { id: 'bottom', label: '贴底' },
  { id: 'left', label: '贴左' },
  { id: 'right', label: '贴右' },
]

/** 控件位置第一排的次序：左上 / 左下 / 右上 / 右下——先竖后横，
 *  和屏幕上"四角"的直觉一致，不按字母或 tl/tr/bl/br 排 */
const CORNER_ORDER: Corner[] = ['tl', 'bl', 'tr', 'br']

/** 分享页贴角控件的图标：一件一个样，一排里不用读字也分得清 */
const SHARE_ICONS: Record<ShareWidgetKey, ReactNode> = {
  zoom: <LocateIcon size={17} />,
  layers: <StackIcon size={17} />,
  catalog: <FolderIcon size={17} />,
  legend: <PanelIcon size={17} />,
  chart: <TableIcon size={17} />,
  attributor: <GlobeIcon size={17} />,
}

const TABS: { id: Tab; label: string; icon: ReactNode }[] = [
  { id: 'files', label: '数据来源', icon: <FolderIcon size={13} /> },
  { id: 'services', label: '服务', icon: <ServiceIcon size={13} /> },
]

/** 功能区分组：一排按钮 + 压在底下的组名（Word / ArcGIS Pro 都这么放）。
 *  `dock` 是"从按钮底下展开的那一块"：定位挂在组上，组名照旧沉底 */
function RGroup({ name, children, dock }: { name: string; children: ReactNode; dock?: ReactNode }) {
  return (
    <div className="mgis-rgroup">
      <div className="mgis-rgroup-body">{children}</div>
      <div className="mgis-rgroup-name">{name}</div>
      {dock}
    </div>
  )
}

/** 一个大按钮：图标在上、字在下。宽度靠 CSS 定，不按字数撑——一排里五个按钮得一样齐。
 *  `sel` 是"当前正在被摆弄的那一个"：控件区里选中的和开着的不是一回事——
 *  开着只说它在地图上，选中才决定「控件位置」那一组在调谁。 */
function RButton(props: {
  icon: ReactNode
  label: string
  title?: string
  on?: boolean
  sel?: boolean
  /** 主操作（如符号化最右的「保存」）：铺主色底，一眼能找到 */
  primary?: boolean
  disabled?: boolean
  /** 它底下挂着一块展开的东西：按下去的 pointerdown 别再冒到 document，
   *  否则"点一下关掉再点一下打开"会互相抵消，永远关不上 */
  hold?: boolean
  onClick: () => void
}) {
  const classes = [
    'mgis-rbtn', props.on ? 'is-on' : '', props.sel ? 'is-sel' : '',
    props.primary ? 'is-primary' : '',
  ].filter(Boolean).join(' ')
  return (
    <button className={classes}
            title={props.title ?? props.label}
            aria-pressed={props.on === undefined ? undefined : props.on}
            disabled={props.disabled}
            onPointerDown={(event) => { if (props.hold) event.stopPropagation() }}
            onClick={props.onClick}>
      {props.icon}
      <span>{props.label}</span>
    </button>
  )
}

/** 顶栏：照着 Word 主窗口那一路分两行——上一行标题栏（品牌 / 中间的图 / 右边保存与共享），
 *  下一行功能区（页签 + 分组工具，组名压在组底）。
 *
 * 为什么还是一条而不是塞侧栏：侧栏可收起、也可能整体换成浮层（catalogForm），
 * 但"这是哪个应用、改完存没存、怎么发出去"得一直在，所以它不跟着侧栏走。
 * 为什么是两行：一行放不下"文件 + 十几个动作"，硬塞就得右边排一长串图标，
 * 那又回到原来那条看不清的工具栏了。
 *
 * 为什么分成四个页签：一条横栏摊到十几个按钮就到了极限（再往里加只能缩小或用图标猜），
 * 而"连接文件夹""跑算子""开哪个窗格"本来就不是同时要看的几件事。
 * 分页之后每个页签一组到三组，宽度松了，也能往里继续加。
 */
export function NavBar(props: {
  theme: Theme
  onTheme: () => void
  onPrefs: () => void
  /** 回开始页（`/`）：换一张图、接文件夹都在那一屏，工作台里得有条退路 */
  onHome: () => void
  /** 当前这张图：名字、存没存、保存。放标题栏是因为"改完要存"得随时看得见，
   *  藏进侧栏就等于只有打开侧栏时才知道自己有未保存的改动 */
  map: {
    name: string
    dimension: MapDimension
    draft: boolean
    dirty: boolean
    saving: boolean
    onSave: () => void
  }
  /** 文件区那一批：新建 / 打开工程 / 另存为 / 共享页。
   *  「开始」页签是唯一入口：左边那条「最近工程」栏去掉之后，这里就是新建/打开的家 */
  onNew: () => void
  onOpenMap: () => void
  onSaveAs: () => void
  onShare: () => void
  /** 「文件」不是一个下拉：它开一整页后台页（地图渐隐、从左边盖上来），
   *  和 Word 一样——那一页要装的东西一屏放不下，塞进 268 宽的下拉只会挤成一列小字 */
  onBackstage: () => void

  /** 「数据」页签：接文件夹、重扫一遍、开目录侧栏。都是"往工作区里搬东西"的动作 */
  onConnect: () => void
  /** 直接按路径接一个文件夹（「添加数据」旁边那块小表单） */
  onAddPath: (path: string) => void
  /** 添加数据：一层浮层，列的是**已经发过的服务**——"添加数据"在这里就是"从服务加到地图" */
  onAddData: () => void
  /** 添加服务：粘一个 XYZ 模板建外部服务（从按钮底下掉出来的那块） */
  onPublishUrl: (url: string) => void
  /** GEE 数据集：打开离线检索面板（数据来自开始页下载的本地索引） */
  onSearchGeeDatasets: () => void
  /** GEE 项目资产：查看当前项目下 Assets 并直接发布成服务 */
  onOpenGeeAssets: () => void
  /** GEE 服务：手填数据集 ID + 算子链发布只读影像服务 */
  onPublishGeeService: () => void
  /** GEE 影像下载：从已发布 GEE 服务下载 GeoTIFF（后台作业 + 进度 tip） */
  onDownloadGeeImage: () => void
  /** 外面（目录里的 +）要把「添加服务」那块叫出来时，换一个数传进来 */
  wantAddService?: number

  /** 现在看的是哪一面：主图（作者视角）/ 分享页（观众视角）。
   *  分享页上不出 开始/数据/分析/视图 四个页签，只留「文件」加一个临时页签「分享」 */
  mode: 'map' | 'share'
  /** 分享页摆哪些控件：分享页上一切皆控件——六件贴角的（缩放/图层/目录/图例/图表/署名）
   *  和两条展示区（左区/右区），全部归「分享」页签管 */
  shareView: ShareView
  onShareWidget: (key: ShareWidgetKey, on: boolean) => void
  onShareCorner: (key: ShareWidgetKey, corner: Corner) => void
  /** 分享页左右展示区：只有开关（左区贴左、右区贴右，位置天生定死） */
  onShareBoard: (key: ShareColumnKey, on: boolean) => void
  /** 分享页签里「返回工作区」：从分享预览回到主图（底部视图开关之外的快捷口） */
  onWorkspace: () => void
  /** 共享链接：没发过是 null；发布中 disabled */
  shareToken: string | null
  shareBusy: boolean
  onPublishShare: () => void
  onOpenShare: () => void
  onRevokeShare: () => void
  onRefresh: () => void
  catalogOpen: boolean
  onCatalog: () => void
  /** 底图活在图层窗格里（单选那一块）；这里只留一个"去那个窗格"的入口在浮层脚下 */
  onBasemap: () => void
  /** 这张图上已经挂着的底图（点过的就在里面）。底图也是只读服务，加进来才有那一层 */
  basemapIds: string[]
  /** 点一张底图 = 把这个底图服务加到这张图，再把它显示出来 */
  onBasemapPick: (id: string) => void

  /** 「分析」页签：算子直接点名打开工具条，不用先在条上再找一遍 */
  onTool: (op: 'cog' | 'mosaic' | 'expression' | 'terrain' | 'slope') => void
  /** 「分析」页签的快捷入口：工具箱窗格（右侧窗格那一列）开没开、点它开/关 */
  toolsOn: boolean
  onTools: () => void

  /** 「编辑」页签：选择/漫游、点线面创建、捕捉、符号化、空间查询/分析/索引 */
  edit: {
    tool: EditTool
    onTool: (tool: EditTool) => void
    snap: boolean
    onSnap: () => void
    draftCount: number
    onSaveDraft: () => void
    onClearDraft: () => void
    styleOpen: boolean
    onStyle: () => void
    /** 当前被符号化的矢量图层名（没选中矢量图层时为 null；按钮此时禁用） */
    styleTarget: string | null
    /** 正在编辑的符号样式草稿（没有矢量图层选中时为 null） */
    style: VectorStyle | null
    styleDirty: boolean
    styleSaving: boolean
    onStyleChange: (next: VectorStyle) => void
    onStyleReset: () => void
    onStyleSave: () => void
    onQuery: () => void
    onAnalysis: () => void
    onIndex: () => void
  }

  /** 「视图」页签的「工具」组：工具条是工作区里唯一的"控件"——只在本工作区出现，不跟共享页出去。
   *  toolOn = 浮条形态开着；工具箱（窗格形态）在 panes 里，和图层/目录排在一起 */
  toolOn: boolean
  onToolBar: () => void
  /** 工具条浮着时贴哪条边 */
  dockAt: DockEdge
  onDockAt: (at: DockEdge) => void

  /** 「视图」页签分成两拨，界线是"它在哪儿"：
 *  窗格 = 占工作区一列（图层、目录），开出来和工作区一起排，地图让位；
 *  控件 = 浮在地图上的小件（目录 / 图层 / 图例 / 工具条 / 缩放），不占列、盖在画布上。
 *  顺序是"图层在前、目录在后"：图层默认停左边、目录默认停右边，和栏的左右对得上。 */
  panes: { key: string; label: string; on: boolean; toggle: () => void }[]
  /** 控件已经整体搬到分享页签：工作区不再有"控件"这一路 */
  widgets?: WidgetSpec[]
  onWidgetCorner?: (key: string, corner: Corner) => void
  onWidgetForm?: (key: string, form: string) => void
}) {
  const { map } = props
  const [tab, setTab] = useState<RibbonTab>('home')
  /** 分享页签里正在摆的那件控件（决定「控件位置」在调谁） */
  const [sharePick, setSharePick] = useState<ShareWidgetKey>('zoom')
  const activeTab: RibbonTab = props.mode === 'share' ? 'share' : tab
  /** 符号化是 Word 那种“选中对象才冒出来的上下文页签”：只在主图、开着符号化且
      当前确实选中了一个矢量图层时出现；没选中矢量图层时「符号化」按钮本身是禁用的 */
  const styleTabOn = props.mode === 'map' && props.edit.styleOpen
    && !!props.edit.styleTarget && !!props.edit.style

  useEffect(() => {
    if (styleTabOn) setTab('style')
  }, [styleTabOn])
  useEffect(() => {
    if (!styleTabOn && tab === 'style') setTab('edit')
  }, [styleTabOn, tab])

  /** 功能区底下那块小表单：现在只有两处会掉——「添加数据」是接文件夹，「添加服务」是
   *  粘 XYZ 模板。同时只开一个，点外面 / Esc 都收 */
  const [pop, setPop] = useState<'data' | 'service' | 'base' | null>(null)
  const [addPath, setAddPath] = useState('')
  const [addUrl, setAddUrl] = useState('')
  const [addError, setAddError] = useState<string | null>(null)
  const dataRef = useRef<HTMLDivElement>(null)
  const svcRef = useRef<HTMLDivElement>(null)
  const baseRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!pop) return
    const onDown = (event: MouseEvent) => {
      const node = event.target as HTMLElement | null
      if (!node) return
      if (dataRef.current?.contains(node) || svcRef.current?.contains(node)
          || baseRef.current?.contains(node)) return
      setPop(null)
    }
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setPop(null) }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [pop])
  /** 目录里「数据服务 +」按的也是这一条：跳到「数据」页签再把添加服务那块叫出来 */
  useEffect(() => {
    if (!props.wantAddService) return
    setTab('data')
    setPop('service')
  }, [props.wantAddService])

  const submitPath = () => {
    const text = addPath.trim()
    if (!text) return
    props.onAddPath(text)
    setAddPath('')
    setPop(null)
  }
  const submitUrl = () => {
    const text = addUrl.trim()
    if (!text) {
      setAddError('先粘一个瓦片模板')
      return
    }
    const missing = ['{z}', '{x}', '{y}'].filter((token) => !text.includes(token))
    if (missing.length > 0) {
      setAddError(`模板里缺 ${missing.join(' / ')}（形如 …/{z}/{x}/{y}.png）`)
      return
    }
    setAddError(null)
    setAddUrl('')
    setPop(null)
    props.onPublishUrl(text)
  }

  return (
    <header className="mgis-nav">
      <div className="mgis-titlebar" onMouseDown={onTitlebarMouseDown} onDoubleClick={onTitlebarDoubleClick}>
        <div className="mgis-brand-block">
          <div className="mgis-brand-row">
            <img className="mgis-brand-icon" src="/icon.png" alt="" />
            <b className="mgis-brand">recgis</b>
          </div>
          <span className="mgis-sub">目录 · 渲染 · 瓦片</span>
        </div>

        {/* 当前这张图的名字 + 存没存。纯标签，不是按钮：左边那条「最近工程」栏已经去掉了，
            新建/打开/另存为都在功能区「开始」页和「文件」后台页里 */}
        <div className="mgis-nav-map" title={map.name || defaultMapName(map.dimension)}>
          {map.dimension === '3d' ? <GlobeIcon size={14} /> : <MapIcon size={14} />}
          <span className="mgis-nav-mapname">{map.name || defaultMapName(map.dimension)}</span>
          {map.draft
            ? <em className="mgis-nav-badge is-draft">草稿</em>
            : map.dirty
              ? <em className="mgis-nav-badge is-dirty">未保存</em>
              : <em className="mgis-nav-badge">已保存</em>}
        </div>

        <div className="mgis-title-actions">
          <button className="mgis-btn mgis-btn-primary mgis-nav-save"
                  disabled={!map.dirty || map.saving}
                  title={map.dirty ? '把当前这张图写回磁盘' : '没有改动'}
                  onClick={map.onSave}>
            {map.saving ? '保存中…' : '保存'}
          </button>
          <button className="mgis-btn mgis-title-share" title="共享页：拍一版快照，只读对外"
                  onClick={props.onShare}>
            <ShareIcon size={13} />
            <span>共享</span>
          </button>
          <WindowControls />
        </div>
      </div>

      <div className="mgis-ribbon">
        <div className="mgis-ribbon-tabs">
          <button className="mgis-rtab mgis-rtab--file" title="文件后台页：新建 / 打开 / 保存 / 共享"
                  onClick={props.onBackstage}>文件</button>
          {props.mode === 'share' ? (
            /* Word 那种"选中对象才冒出来的临时页签"：位置在最后、用强调色，
               一眼看得出这是"另一套东西"，不是第五个常驻页签 */
            <button className="mgis-rtab mgis-rtab--temp is-on"
                    aria-current="page"
                    title="分享页：观众看到的那一屏，控件在这摆">
              分享
            </button>
          ) : (
            <>
              {RIBBON_TABS.map((item) => (
                <button key={item.id}
                        className={`mgis-rtab${tab === item.id ? ' is-on' : ''}`}
                        aria-current={tab === item.id ? 'page' : undefined}
                        title={item.hint}
                        onClick={() => setTab(item.id)}>{item.label}</button>
              ))}
              {styleTabOn && (
                <button className={`mgis-rtab mgis-rtab--temp${tab === 'style' ? ' is-on' : ''}`}
                        aria-current={tab === 'style' ? 'page' : undefined}
                        title={`符号化：正在调整「${props.edit.styleTarget}」的点 / 线 / 面样式`}
                        onClick={() => setTab('style')}>
                  符号化
                </button>
              )}
            </>
          )}
          <span className="mgis-spacer" />
          <span className="mgis-ribbon-note">
            {props.mode === 'share'
              ? '分享页 · 观众看到的就是这一屏'
              : activeTab === 'style' && props.edit.styleTarget
                ? `符号化 · ${props.edit.styleTarget}${props.edit.styleDirty ? ' · 有改动未保存到服务' : ''}`
                : map.draft ? '草稿：存一次才有文件' : map.dirty ? '有改动没写回磁盘' : '与磁盘一致'}
          </span>
        </div>

        <div className={`mgis-ribbon-tools${activeTab === 'style' ? ' is-style' : ''}`}>
          {activeTab === 'home' && (
            <>
              <RGroup name="地图">
                <RButton icon={<PlusIcon size={17} />} label="新建" title="新建一张地图（草稿）"
                         onClick={props.onNew} />
                <RButton icon={<FolderOpenIcon size={17} />} label="打开"
                         title="从磁盘打开一个 .mapjson" onClick={props.onOpenMap} />
                <RButton icon={<SaveIcon size={17} />} label="另存为"
                         title="另存为：复制一份另起名字" onClick={props.onSaveAs} />
              </RGroup>
              <span className="mgis-rsep" />
              <RGroup name="共享">
                <RButton icon={<ShareIcon size={17} />} label="共享页"
                         title="拍一版快照，只读对外分享" onClick={props.onShare} />
              </RGroup>
              <span className="mgis-rsep" />
              <RGroup name="外观">
                <RButton icon={props.theme === 'dark' ? <SunIcon size={17} /> : <MoonIcon size={17} />}
                         label={props.theme === 'dark' ? '浅色' : '暗色'}
                         title={props.theme === 'dark' ? '切成浅色' : '切成暗色'}
                         onClick={props.onTheme} />
                <RButton icon={<GearIcon size={17} />} label="界面偏好"
                         title="界面偏好：控件摆哪" onClick={props.onPrefs} />
                <RButton icon={<ChevronLeftIcon size={17} />} label="开始页"
                         title="回到开始页（最近工程 / 数据服务）" onClick={props.onHome} />
              </RGroup>
            </>
          )}

          {activeTab === 'data' && (
            <>
              {/* 「添加数据」：两个入口并着——添加数据是"从服务加到地图"（开浮层挑一条），
                  添加服务是"粘一个模板造外部服务"（表单从按钮底下掉出来）。目录里两个 + 也走这两条 */}
              <RGroup name="添加数据" dock={(
                <>
                  {pop === 'data' && (
                    <div className="mgis-rpop" ref={dataRef} role="dialog" aria-label="接文件夹">
                      <div className="mgis-rpop-row">
                        <input className="mgis-input" autoFocus value={addPath}
                               placeholder="粘贴绝对路径，如 D:\gisdata"
                               aria-label="文件夹路径"
                               onChange={(event) => setAddPath(event.target.value)}
                               onKeyDown={(event) => { if (event.key === 'Enter') submitPath() }} />
                        <button className="mgis-btn" disabled={!addPath.trim()}
                                onClick={submitPath}>连接</button>
                      </div>
                      <div className="mgis-rpop-foot">
                        <button className="mgis-link"
                                onClick={() => { setPop(null); props.onConnect() }}>浏览…</button>
                        <span>接进来后出现在「数据来源 → 文件夹连接」</span>
                      </div>
                    </div>
                  )}
                  {pop === 'service' && (
                    <div className="mgis-rpop" ref={svcRef} role="dialog" aria-label="添加服务">
                      <div className="mgis-rpop-row">
                        <input className="mgis-input" autoFocus value={addUrl}
                               placeholder="https://…/{z}/{x}/{y}.png"
                               aria-label="外部瓦片模板"
                               onChange={(event) => { setAddUrl(event.target.value); setAddError(null) }}
                               onKeyDown={(event) => { if (event.key === 'Enter') submitUrl() }} />
                        <button className="mgis-btn" disabled={!addUrl.trim()}
                                onClick={submitUrl}>添加</button>
                      </div>
                      {addError && <div className="mgis-note mgis-note--error">{addError}</div>}
                      <div className="mgis-rpop-foot">
                        <span>模板要有 {'{z} {x} {y}'} 三个占位符；建出来是一个只读的外部服务</span>
                      </div>
                    </div>
                  )}
                </>
              )}>
                <RButton icon={<PlusIcon size={17} />} label="添加数据"
                         title="从已发布的服务里挑一条加到地图"
                         onClick={() => { props.onAddData(); setPop(null) }} />
                <RButton icon={<ServiceIcon size={17} />} label="添加服务" hold on={pop === 'service'}
                         title="粘一个 XYZ 模板，建一个外部服务"
                         onClick={() => {
                           setPop(pop === 'service' ? null : 'service')
                           setAddError(null)
                         }} />
              </RGroup>
              <span className="mgis-rsep" />
              <RGroup name="工作空间">
                <RButton icon={<FolderIcon size={17} />} label="连接文件夹"
                         title="把本地一个文件夹接进目录" onClick={props.onConnect} />
                <RButton icon={<RefreshIcon size={17} />} label="刷新"
                         title="重扫一遍已连接的文件夹" onClick={props.onRefresh} />
                <RButton icon={<PanelIcon size={17} />} label="目录"
                         on={props.catalogOpen} title="展开 / 收起目录侧栏"
                         onClick={props.onCatalog} />
              </RGroup>
              <span className="mgis-rsep" />
              <RGroup name="GEE">
                <RButton icon={<SearchIcon size={17} />} label="检索"
                         title="检索 GEE 数据集（本地离线索引，不联网）"
                         onClick={props.onSearchGeeDatasets} />
                <RButton icon={<FolderOpenIcon size={17} />} label="资产"
                         title="查看当前 GEE 项目下的 Assets，并直接发布成服务"
                         onClick={props.onOpenGeeAssets} />
                <RButton icon={<PublishIcon size={17} />} label="发布服务"
                         title="GEE 数据集 ID + 算子链，发布只读影像服务"
                         onClick={props.onPublishGeeService} />
                <RButton icon={<DownloadIcon size={17} />} label="下载影像"
                         title="从已发布 GEE 服务下载 GeoTIFF 到目录"
                         onClick={props.onDownloadGeeImage} />
              </RGroup>
              <span className="mgis-rsep" />
              <RGroup name="底图" dock={pop === 'base' && (
                <div className="mgis-rpop mgis-rpop--base" ref={baseRef} role="dialog" aria-label="底图">
                  <div className="mgis-rpop-list">
                    {BASEMAPS.map((base) => {
                      const on = props.basemapIds.includes(base.id)
                      return (
                        <button key={base.id} type="button"
                                className={`mgis-rpop-item${on ? ' is-on' : ''}`}
                                title={`${base.layers[0]}\n底图是一张只读服务，点一次才挂到这张图上`}
                                onClick={() => props.onBasemapPick(base.id)}>
                          <span className="mgis-rpop-item-main">
                            <b>{base.name}</b>
                            <em>{on ? '已在这张图上 · 点它切过去' : '点它把这张底图加进来'}</em>
                          </span>
                          <span className="mgis-rpop-item-tag">{on ? '已加入' : '加入'}</span>
                        </button>
                      )
                    })}
                  </div>
                  <div className="mgis-rpop-foot">
                    <span>底图也是只读服务：加进来之后在「图上数据」窗格里能撤掉</span>
                    <button className="mgis-link"
                            onClick={() => { setPop(null); props.onBasemap() }}>图上数据…</button>
                  </div>
                </div>
              )}>
                <RButton icon={<GlobeIcon size={17} />} label="底图" hold on={pop === 'base'}
                         title="加一张底图：点击出现下拉，选一张挂到这张图上"
                         onClick={() => setPop(pop === 'base' ? null : 'base')} />
              </RGroup>
            </>
          )}

          {activeTab === 'edit' && (
            <>
              <RGroup name="选择与漫游">
                <RButton icon={<CursorIcon size={17} />} label="选择"
                         on={props.edit.tool === 'select'}
                         title="选择工具：点击要素查看属性"
                         onClick={() => props.edit.onTool('select')} />
                <RButton icon={<HandIcon size={17} />} label="漫游"
                         on={props.edit.tool === 'pan'}
                         title="漫游工具：拖动平移地图"
                         onClick={() => props.edit.onTool('pan')} />
              </RGroup>
              <span className="mgis-rsep" />
              <RGroup name="创建图元">
                <RButton icon={<PointIcon size={17} />} label="点"
                         on={props.edit.tool === 'point'}
                         title="绘点：点击地图放置点"
                         onClick={() => props.edit.onTool('point')} />
                <RButton icon={<LineIcon size={17} />} label="折线"
                         on={props.edit.tool === 'line'}
                         title="绘折线：单击加顶点，双击或 Enter 完成"
                         onClick={() => props.edit.onTool('line')} />
                <RButton icon={<PolygonIcon size={17} />} label="面"
                         on={props.edit.tool === 'polygon'}
                         title="绘面：单击加顶点，双击或 Enter 闭合"
                         onClick={() => props.edit.onTool('polygon')} />
              </RGroup>
              <span className="mgis-rsep" />
              <RGroup name="草稿">
                <RButton icon={<SaveIcon size={17} />} label="保存草稿"
                         disabled={props.edit.draftCount === 0}
                         title="把草稿保存为 GeoJSON / GPKG / SHP 并发布成服务"
                         onClick={props.edit.onSaveDraft} />
                <RButton icon={<TrashIcon size={17} />} label="清空"
                         disabled={props.edit.draftCount === 0}
                         title="清空未保存的草稿要素"
                         onClick={props.edit.onClearDraft} />
              </RGroup>
              <span className="mgis-rsep" />
              <RGroup name="捕捉与符号">
                <RButton icon={<SnapIcon size={17} />} label="捕捉"
                         on={props.edit.snap}
                         title={props.edit.snap
                           ? '对象捕捉已开启：绘制时吸附到已有顶点/边（再点关闭）'
                           : '对象捕捉已关闭：点击开启，绘制时吸附到顶点/边'}
                         onClick={props.edit.onSnap} />
                <RButton icon={<PaletteIcon size={17} />} label="符号化"
                         on={props.edit.styleOpen}
                         disabled={!props.edit.styleTarget}
                         title={props.edit.styleTarget
                           ? `符号化「${props.edit.styleTarget}」：在顶部「符号化」页签调点 / 线 / 面样式，保存后写入服务`
                           : '先在「图上数据」里选中一个矢量图层，符号化才可选'}
                         onClick={props.edit.onStyle} />
              </RGroup>
              <span className="mgis-rsep" />
              <RGroup name="空间工具">
                <RButton icon={<SearchIcon size={17} />} label="空间查询"
                         title="拾取点 / 框选 / 当前视野 / 已选要素，走 STRtree 查目标图层"
                         onClick={props.edit.onQuery} />
                <RButton icon={<ToolIcon size={17} />} label="空间分析"
                         title="缓冲区、裁剪、相交、合并、差集"
                         onClick={props.edit.onAnalysis} />
                <RButton icon={<StackIcon size={17} />} label="空间索引"
                         title="查看或重建矢量源的空间索引"
                         onClick={props.edit.onIndex} />
              </RGroup>
            </>
          )}

          {activeTab === 'style' && props.edit.style && props.edit.styleTarget && (
            <>
              <RGroup name="点">
                <PointStyleFields style={props.edit.style} onChange={props.edit.onStyleChange}
                                  disabled={props.edit.styleSaving} />
              </RGroup>
              <span className="mgis-rsep" />
              <RGroup name="线">
                <LineStyleFields style={props.edit.style} onChange={props.edit.onStyleChange}
                                 dimension={props.map.dimension}
                                 disabled={props.edit.styleSaving} />
              </RGroup>
              <span className="mgis-rsep" />
              <RGroup name="面">
                <PolygonStyleFields style={props.edit.style} onChange={props.edit.onStyleChange}
                                    disabled={props.edit.styleSaving} />
              </RGroup>
              <span className="mgis-rspacer" />
              <span className="mgis-rsep" />
              <RGroup name="保存到服务">
                <RButton icon={<RefreshIcon size={17} />} label="恢复默认"
                         title="把点 / 线 / 面恢复默认样式；还要点「保存」才会写入服务"
                         disabled={props.edit.styleSaving}
                         onClick={props.edit.onStyleReset} />
                <RButton icon={<SaveIcon size={17} />}
                         label={props.edit.styleSaving ? '保存中…' : '保存'}
                         primary
                         disabled={!props.edit.styleDirty || props.edit.styleSaving}
                         title={props.edit.styleDirty
                           ? `把符号化写入服务「${props.edit.styleTarget}」：以后入图和分享页都按这一套画`
                           : '样式和服务上存的一样，没有改动'}
                         onClick={props.edit.onStyleSave} />
              </RGroup>
            </>
          )}

          {activeTab === 'analysis' && (
            <>
              <RGroup name="算子">
                <RButton icon={<StackIcon size={17} />} label="转 COG"
                         title="重排成云优化栅格（平铺 + 压缩 + 内嵌概览）"
                         onClick={() => props.onTool('cog')} />
                <RButton icon={<MosaicIcon size={17} />} label="镶嵌"
                         title="多块 COG 拼一张虚拟栅格，出 .mosjson"
                         onClick={() => props.onTool('mosaic')} />
                <RButton icon={<FormulaIcon size={17} />} label="表达式"
                         title="读瓦片后算一步 band math（如 NDVI）"
                         onClick={() => props.onTool('expression')} />
                <RButton icon={<TerrainIcon size={17} />} label="DEM转地形"
                         title="单波段 EPSG:4326 DEM 生成 .mgterrain 地形文件并发布为独立地形服务；地形服务加入三维地图就是地形"
                         onClick={() => props.onTool('terrain')} />
                <RButton icon={<SlopeIcon size={17} />} label="坡度"
                         title="单波段 DEM 算坡度（度）出独立 GeoTIFF，发布成栅格服务；到服务可视化里换色带就能当贴图"
                         onClick={() => props.onTool('slope')} />
              </RGroup>
              <span className="mgis-rsep" />
              {/* 快捷入口：和「数据 → 目录」一个路子——一点就把工具箱窗格（右侧那一列）亮出来，
                  再点收起；开着时按钮亮着 */}
              <RGroup name="窗格">
                <RButton icon={<ToolIcon size={17} />} label="工具箱"
                         on={props.toolsOn}
                         title={props.toolsOn
                           ? '工具箱窗格开着，再点一下收起来'
                           : '打开工具箱窗格（右侧那一列：工具 | 目录）'}
                         onClick={props.onTools} />
              </RGroup>
            </>
          )}

          {activeTab === 'view' && (
            <>
              {/* 窗格里现在有三样：图层、目录、工具箱（工具条的窗格形态，贴地图列下沿占一整条） */}
              <RGroup name="窗格">
                {props.panes.map((item) => (
                  <RButton key={item.key} on={item.on}
                           icon={PANE_ICONS[item.key] ?? <span className="mgis-rbtn-dot" aria-hidden />}
                           label={item.label}
                           title={item.on ? `收起${item.label}窗格` : `把${item.label}开成窗格（占一条）`}
                           onClick={item.toggle} />
                ))}
              </RGroup>
              <span className="mgis-rsep" />
              {/* 展示区不在这里：左右展示区是分享页专属的（归「分享」页签的「展示区」组管），
                  工作区不画展示区，所以「视图」这一页只剩窗格 + 工作区自己的工具条 */}
              {/* 工作区内控件：工具条只在本工作区出现、不跟共享页出去；开了就浮在地图边上 */}
              <RGroup name="工具">
                <RButton icon={<ToolIcon size={17} />} label="工具条"
                         on={props.toolOn}
                         title={props.toolOn
                           ? '工具条开着，再点一下收起来'
                           : '把工具条摆到工作区里（只有本工作区看得见，不进共享页）'}
                         onClick={props.onToolBar} />
              </RGroup>
              <span className="mgis-rsep" />
              <RGroup name="工具位置">
                <div className="mgis-rpos" role="group" aria-label="工具条位置">
                  <div className="mgis-rpos-row">
                    {DOCK_EDGES.map((edge) => {
                      const on = props.dockAt === edge.id
                      return (
                        <button key={edge.id}
                                className={`mgis-rpos-btn${on ? ' is-on' : ''}`}
                                aria-pressed={on}
                                disabled={!props.toolOn}
                                title={`把工具条贴到${edge.label.slice(1)}边`}
                                onClick={() => props.onDockAt(edge.id)}>{edge.label}</button>
                      )
                    })}
                  </div>
                </div>
              </RGroup>
            </>
          )}

          {activeTab === 'share' && (
            <>
              <RGroup name="控件">
                {/* 分享页上一切皆控件：六件都是"贴哪个角"，同角的叠成一列。
                    这里只负责**选中**（选谁，「控件位置」就在调谁）；开没开归旁边「显隐」那一组——
                    选中是选中、显隐是显隐，不再混在一个按钮里 */}
                {SHARE_WIDGET_KEYS.map((item) => (
                  <RButton key={item.key} sel={sharePick === item.key}
                           icon={SHARE_ICONS[item.key]}
                           label={item.label}
                           title={`选中${item.label}，在「控件位置」里把它挪到某个角`}
                           onClick={() => setSharePick(item.key)} />
                ))}
              </RGroup>
              <span className="mgis-rsep" />
              <RGroup name="控件位置">
                {/* 只有一排：贴哪个角。分享页上的控件都是浮在角上的小件，
                    没有"浮层/停靠/展示区"那一套，所以不再有第二排 */}
                <div className="mgis-rpos" role="group"
                     aria-label={`${SHARE_WIDGET_KEYS.find((w) => w.key === sharePick)?.label ?? '控件'}位置`}>
                  <div className="mgis-rpos-row">
                    {CORNER_ORDER.map((corner) => {
                      const label = CORNERS.find((item) => item.id === corner)?.label ?? corner
                      const on = props.shareView[sharePick].corner === corner
                      return (
                        <button key={corner}
                                className={`mgis-rpos-btn${on ? ' is-on' : ''}`}
                                aria-pressed={on}
                                title={`贴到${label}`}
                                onClick={() => props.onShareCorner(sharePick, corner)}>{label}</button>
                      )
                    })}
                  </div>
                </div>
              </RGroup>
              <span className="mgis-rsep" />
              <RGroup name="显隐">
                {/* 显|隐：和「控件位置」同一副分段键，只对「控件」里选中的那一件生效——
                    点显就显、点隐就隐；亮着的那一半就是它现在的状态 */}
                <div className="mgis-rpos mgis-rvis" role="group"
                     aria-label={`${SHARE_WIDGET_KEYS.find((w) => w.key === sharePick)?.label ?? '控件'}显隐`}>
                  <div className="mgis-rpos-row">
                    {(() => {
                      const picked = SHARE_WIDGET_KEYS.find((w) => w.key === sharePick)
                      const label = picked?.label ?? '控件'
                      const on = props.shareView[sharePick].on
                      return (
                        <>
                          <button className={`mgis-rpos-btn${on ? ' is-on' : ''}`}
                                  aria-pressed={on}
                                  title={`把「${label}」显示在分享页上`}
                                  onClick={() => props.onShareWidget(sharePick, true)}>显</button>
                          <button className={`mgis-rpos-btn${on ? '' : ' is-on'}`}
                                  aria-pressed={!on}
                                  title={`把「${label}」从分享页上隐掉`}
                                  onClick={() => props.onShareWidget(sharePick, false)}>隐</button>
                        </>
                      )
                    })()}
                  </div>
                </div>
              </RGroup>
              <span className="mgis-rsep" />
              <RGroup name="展示区">
                {/* 展示区也是分享页的控件，只是它们天生是"列"：左区贴左、右区贴右，
                    没有角位可选，所以只有开关放在这一组，不进「控件位置」 */}
                {SHARE_COLUMN_KEYS.map((item) => {
                  const cur = props.shareView[item.key]
                  return (
                    <RButton key={item.key} on={cur.on}
                             icon={item.key === 'boardLeft'
                               ? <BoardLeftIcon size={17} /> : <BoardRightIcon size={17} />}
                             label={item.label}
                             title={cur.on
                               ? `${item.label === '左区' ? '左侧' : '右侧'}展示区开着，再点一下收起来`
                               : `把图表摆回${item.label === '左区' ? '左侧' : '右侧'}展示区那一列`}
                             onClick={() => props.onShareBoard(item.key, !cur.on)} />
                  )
                })}
              </RGroup>
              <span className="mgis-rsep" />
              <RGroup name="共享">
                {/* 发布才产生链接：没发过显示"发布"，发过显示"重拍快照"（链接不变、内容换新） */}
                <RButton icon={<ShareIcon size={17} />}
                         on={!!props.shareToken}
                         label={props.shareBusy ? '发布中…' : props.shareToken ? '重拍快照' : '发布共享页'}
                         title={props.shareToken
                           ? '把当前这一屏重拍成快照，链接不变'
                           : '生成一条只读链接，观众看到的就是这一屏'}
                         onClick={props.onPublishShare} />
                <RButton icon={<GlobeIcon size={17} />} label="打开链接"
                         disabled={!props.shareToken}
                         title={props.shareToken ? '新窗口打开只读页' : '还没发布，没有链接'}
                         onClick={props.onOpenShare} />
                <RButton icon={<XIcon size={17} />} label="取消分享"
                         disabled={!props.shareToken}
                         title={props.shareToken ? '撤销这条链接，别人就打不开了' : '还没发布'}
                         onClick={props.onRevokeShare} />
                {/* 回主图的快捷口摆在共享区最后：分享页是"另一身衣服"，改数据、摆控件都得回工作区 */}
                <RButton icon={<BackIcon size={17} />} label="返回工作区"
                         title="回到主图（工作区）：编辑数据、摆控件"
                         onClick={props.onWorkspace} />
              </RGroup>
            </>
          )}

        </div>
      </div>
    </header>
  )
}
/** 目录控件的外壳：侧栏形态是贴边一列（从按钮那一侧推出来），
 *  dock 形态是浮在按钮旁边的一块，能抓标题条中间那条短横拖走，
 *  pane 形态是像图层窗格那样贴一边占一整列（默认右边），地图让位。
 *  三种形态共用一份内容，只有外壳和标题条上的按钮不一样。 */
/** 目录内容体：顶部「数据来源 / 服务」两个页签 + 当前面板 + 页脚统计。
 *  侧栏、窗格、右侧窗格（底部「工具 | 目录」的"目录"页）共用这一份，不各写一遍。
 *  tab 给 null = 两个页签都收起，只剩页签条和页脚（侧栏老行为）。 */
export function CatalogBody(props: CatalogProps & {
  tab: Tab | null
  onTab: (next: Tab) => void
}) {
  const { view } = props
  const [showSkipped, setShowSkipped] = useState(false)
  const counts = catalogCounts(props.roots, view)
  const tabCount: Record<Tab, number> = {
    files: counts.mounts,
    services: props.services.length,
  }
  return (
    <>
      <nav className="mgis-side-tabs" role="tablist" aria-label="侧栏分区">
        {TABS.map((item) => (
          <button key={item.id} role="tab" aria-selected={props.tab === item.id}
                  className={`mgis-side-tab${props.tab === item.id ? ' is-on' : ''}`}
                  onClick={() => props.onTab(item.id)}>
            <span className="mgis-side-tab-icon">{item.icon}</span>
            <span>{item.label}</span>
            <em>{tabCount[item.id]}</em>
          </button>
        ))}
      </nav>

      {props.tab === 'files' && <FilesPanel {...props} />}
      {props.tab === 'services' && <ServicesPanel {...props} />}

      <footer className="mgis-side-foot">
        <div className="mgis-counts">
          <span>栅格 {counts.raster}</span>
          <span>矢量 {counts.vector}</span>
          {counts.table > 0 && <span>表 {counts.table}</span>}
          <span>挡掉 {view?.counts.skipped ?? 0}</span>
          {(view?.skipped.length ?? 0) > 0 && props.tab === 'files' && (
            <button className="mgis-link" onClick={() => setShowSkipped((value) => !value)}>
              {showSkipped ? '收起' : '看看'}
            </button>
          )}
        </div>
        {showSkipped && props.tab === 'files' && view && (
          <ul className="mgis-skipped">
            {view.skipped.slice(0, 40).map((item) => (
              <li key={item.path} title={item.path}>
                {item.name} <em>{REASON_TEXT[item.reason] ?? item.reason}</em>
              </li>
            ))}
          </ul>
        )}
      </footer>
    </>
  )
}

export function Sidebar(props: CatalogProps & {
  form: 'sidebar' | 'dock' | 'pane'
  side?: 'left' | 'right'
  corner?: string
  open?: boolean
  /** 窗格形态的列宽（偏好里存着，拖动时是临时值） */
  width?: number
  onResize?: (width: number) => void
  onResizeDone?: (width: number) => void
  onClose?: () => void
  /** 看到哪一栏由外面说了算：功能区的「数据 → 目录」要能直接指到服务那一栏，
   *  几个外壳（侧栏 / 浮层 / 窗格）也得是同一个页签，不然切形态就各记各的 */
  tab?: Tab | null
  onTab?: (tab: Tab | null) => void
}) {
  const dock = props.form === 'dock'
  const pane = props.form === 'pane'
  const [shift, setShift] = useState({ x: 0, y: 0 })
  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(null)
  // 侧栏是"推入"的：先以移出屏幕那一帧渲染，下一帧再挂 is-open，过渡才有起点
  const [entered, setEntered] = useState(false)
  useEffect(() => {
    const id = requestAnimationFrame(() => setEntered(true))
    return () => cancelAnimationFrame(id)
  }, [])
  /** 没人管的时候自己记：同一个页签再点一次就收起，只剩标题条 */
  const [ownTab, setOwnTab] = useState<Tab | null>('files')
  const tab = props.tab !== undefined ? props.tab : ownTab
  const setTab = (next: Tab | null) => (props.onTab ? props.onTab(next) : setOwnTab(next))

  const pick = (next: Tab) => setTab(tab === next ? null : next)

  const startDrag = (event: React.PointerEvent<HTMLSpanElement>) => {
    if (!dock) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    drag.current = { x: event.clientX, y: event.clientY, left: shift.x, top: shift.y }
  }
  const moveDrag = (event: React.PointerEvent<HTMLSpanElement>) => {
    const from = drag.current
    if (!from) return
    setShift({ x: from.left + event.clientX - from.x, y: from.top + event.clientY - from.y })
  }
  const endDrag = () => { drag.current = null }

  /** 窗格形态：贴一边占一整列，抬头换成"目录 + 收起"，没有拖动手柄 */
  const inner = (
    <aside className="mgis-side">
      <header className="mgis-side-head">
        <span className="mgis-side-title">目录</span>
        {dock && (
          <span className="mgis-side-grip" role="separator" aria-label="拖动目录"
                title="按住拖动" onPointerDown={startDrag}
                onPointerMove={moveDrag} onPointerUp={endDrag}
                onPointerCancel={endDrag} />
        )}
        <div className="mgis-spacer" />
        {(dock || pane) && props.onClose && (
          <button className="mgis-icon-btn" title="关闭目录" aria-label="关闭目录"
                  onClick={props.onClose}>
            <XIcon />
          </button>
        )}
      </header>

      <CatalogBody {...props} tab={tab} onTab={pick} />
    </aside>
  )

  if (pane) {
    const side = props.side ?? 'right'
    return (
      <aside className={`mgis-pane mgis-pane--${side} mgis-pane--cat`}
             aria-label="目录窗格"
             style={props.width ? { width: `${props.width}px` } : undefined}>
        <PaneResizer side={side} width={props.width ?? 316} min={200} max={620}
                     onDrag={(width) => props.onResize?.(width)}
                     onDone={(width) => props.onResizeDone?.(width)} />
        {inner}
      </aside>
    )
  }

  return (
    <div
      className={`mgis-cat${dock
        ? ` mgis-cat--dock mgis-cat--${props.corner ?? 'bl'}`
        : ` mgis-cat--sidebar mgis-cat--${props.side ?? 'left'}${entered && props.open !== false ? ' is-open' : ''}`}`}
      style={dock && (shift.x || shift.y)
        ? { transform: `translate(${shift.x}px, ${shift.y}px)` }
        : undefined}
    >
      {inner}
    </div>
  )
}
