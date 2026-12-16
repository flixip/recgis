/** 界面偏好：控件摆在哪、工具条是横是竖。只记"这一屏怎么用"。
 *
 * 和主题分开存两个 key：主题是天天切的东西，这里一年改一回，混在一起谁改都得重写整串。
 * 也不进服务、不进项目文件——换个仓库打开还是这套摆放，跟数据无关。
 */
export type Corner = 'tl' | 'tr' | 'bl' | 'br'

/** 工具条（工作区内控件，不进共享页）的摆法：
 *  float = 浮在地图边上的一条（贴哪边由 dockAxis/dockX/dockY 定，可收成方块）；
 *  pane  = 「工具箱」底部窗格：贴地图列下沿占一整条，不浮、不压图；
 *  right = 「工具箱」右侧窗格：和目录共用右边那一列，底部页签在「工具 | 目录」之间切。 */
export type DockForm = 'float' | 'pane' | 'right'

/** 右侧窗格底部页签：工具 / 目录（切换这一列显示哪一页） */
export type RightTab = 'tools' | 'catalog'

/** 工具条展开时的方向：横条贴上下边，竖条贴左右边 */
export type DockAxis = 'h' | 'v'
/** 横条时它决定收起角的左右；竖条时它决定展开贴哪边 */
export type SideX = 'left' | 'right'
/** 横条时它决定展开贴哪边；竖条时它决定收起角的上下 */
export type SideY = 'top' | 'bottom'

/** 目录控件（catalog）的开法：
 *  sidebar = 贴着屏幕左/右边整列推出来；dock = 在角落那个小按钮旁边浮一块，凭手柄拖走；
 *  showcase = 整个交给展示区：劈成"文件夹""服务"两块，跟着图一起排，角上那个小按钮就不画了；
 *  pane = 像图层窗格一样贴一边占一整列（默认右边），常年在那儿，地图跟着让位。
 *  前两种都是"点按钮才出现"，按钮在哪个角由 `catalogCorner` 决定。 */
export type CatalogForm = 'sidebar' | 'dock' | 'showcase' | 'pane'

/** 图层管理器的开法：
 *  float = 角上按钮 + 贴角浮层（原来那套，按钮常驻）；
 *  showcase = 交给右侧展示区，图层块和图一起排，角上按钮收掉；
 *  pane = 像 ArcGIS Pro 的内容窗格：贴左边（或右边）占一整列，地图跟着让位，
 *         常年在那儿、不跟角上的按钮抢地方。 */
export type LayerForm = 'float' | 'showcase' | 'pane'

/** 角队列里的槽位：图例区一份（多份图例共用一条线） */
export type QueueSlot = 'zoom' | 'layers' | 'legends' | 'catalog' | 'dock'

/** 这件控件在角里顺着哪条线排：v = 竖着往下摞，h = 横着往旁边排。
 *  不是用户直接选的，是从"它从哪个角挪过来"推出来的——见 App 的 updatePrefs。 */
export type QueueAxis = 'v' | 'h'

export interface Prefs {
  /** 两条展示区整条显不显示。关掉 = 这一侧彻底不存在：栏不渲染、顶栏那个小按钮也不画，
   *  不是"收成 0 宽"。想让它回来，只有界面偏好这一条路——顶栏按钮跟它同生共死。 */
  boardLeft: boolean
  boardRight: boolean
  /** 工具条是浮条、底部窗格还是右侧窗格 */
  dockForm: DockForm
  /** 右侧窗格当前停在哪个底部页签（工具 / 目录） */
  rightTab: RightTab
  dockAxis: DockAxis
  dockX: SideX
  dockY: SideY
  /** 收起后的角：只能落在工具条所在的那条边上（见 cornerAllowed） */
  dockCorner: Corner
  /** 展开 / 收起（收起 = 角落里一个小方块） */
  dockClosed: boolean
  /** 整条显不显示——关掉地图上什么都没有 */
  dockVisible: boolean
  layers: Corner
  /** 图层管理器整体显不显示（有时候只想看地图） */
  layersVisible: boolean
  /** 收成角落里一个小方块：286 宽的长条太占地方，看图时收起来 */
  layersClosed: boolean
  /** 图层管理器是浮层、展示区块还是停靠窗格 */
  layersForm: LayerForm
  /** 停靠窗格贴哪边（只对 layersForm = pane 有意义） */
  layersPane: SideX
  /** 图层窗格的列宽（拖窗格内边改，只对 layersForm = pane 有意义） */
  layersW: number
  /** 图例区：所有图例共用这一个角落，同一角里多份图例竖着摞（加载两个图层就有两个） */
  legends: Corner
  legendsVisible: boolean
  zoom: Corner
  zoomVisible: boolean
  /** 目录控件开成什么形态 */
  catalogForm: CatalogForm
  /** 目录窗格停靠哪边（只对 catalogForm = pane 有意义） */
  catalogPane: SideX
  /** 目录窗格的列宽（拖窗格内边改） */
  catalogW: number
  /** 目录控件整体显不显示：关掉连那个小按钮都不画 */
  catalogVisible: boolean
  /** 小按钮落哪个角：左角 → 从左边推进来；右角 → 从右边 */
  catalogCorner: Corner
  /** 各槽位在角里是竖排还是横排。挪控件时自动改，不单独给开关 */
  queue: Record<QueueSlot, QueueAxis>
}

export const DEFAULT_PREFS: Prefs = {
  boardLeft: true,
  boardRight: true,
  // 默认：右侧窗格（工具 | 目录 共用右边那一列，底部页签切）
  dockForm: 'right',
  rightTab: 'catalog',
  dockAxis: 'h',
  dockX: 'left',
  dockY: 'bottom',
  dockCorner: 'bl',
  dockClosed: false,
  dockVisible: true,
  layers: 'tr',
  layersVisible: true,
  layersClosed: false,
  layersForm: 'float',
  layersPane: 'left',
  layersW: 264,
  legends: 'bl',
  legendsVisible: true,
  zoom: 'tl',
  zoomVisible: true,
  catalogForm: 'pane',
  // 目录默认钉在右边：左边留给图层窗格，中间给画布——照 ArcGIS/PS 那种"工具在两侧"的摆法
  catalogPane: 'right',
  catalogW: 316,
  catalogVisible: true,
  catalogCorner: 'bl',
  // 默认都竖着摞：老样子，横向排列只在用户把控件从左右相邻角挪过来时才出现
  queue: { zoom: 'v', layers: 'v', legends: 'v', catalog: 'v', dock: 'v' },
}

export const CORNERS: { id: Corner; label: string }[] = [
  { id: 'tl', label: '左上' },
  { id: 'tr', label: '右上' },
  { id: 'bl', label: '左下' },
  { id: 'br', label: '右下' },
]

/**
 * 收起后能落在哪些角：只落在工具条所在的那条边上。
 * 横条贴上/下边 → 只有上面或下面两个角；竖条贴左/右边 → 只有左边或右边两个角。
 * 这样收起就是"顺着条往最近的那个角滑过去"，不斜穿地图，也不会横条贴底却收到左上。
 */
export function cornerAllowed(
  corner: Corner, axis: DockAxis, x: SideX, y: SideY,
): boolean {
  if (axis === 'h') return corner[0] === (y === 'top' ? 't' : 'b')
  return corner[1] === (x === 'left' ? 'l' : 'r')
}

/** 当前这一组设置里，收起角应该落在哪个角（原来那个还能用就不动它）。
 *  不能用的时候保留"不受限制的那一维"，只把它挪到新边上去。 */
export function resolveCorner(
  prefs: Pick<Prefs, 'dockAxis' | 'dockX' | 'dockY' | 'dockCorner'>,
): Corner {
  const { dockAxis, dockX, dockY, dockCorner } = prefs
  if (cornerAllowed(dockCorner, dockAxis, dockX, dockY)) return dockCorner
  const row = dockAxis === 'h' ? (dockY === 'top' ? 't' : 'b') : dockCorner[0]
  const col = dockAxis === 'h' ? dockCorner[1] : (dockX === 'left' ? 'l' : 'r')
  return `${row}${col}` as Corner
}

/** 换了 key 是为了让"目录默认钉右边 + 卡片留白"这一版的新默认真的落地：
 *  旧偏好里存的是 catalogForm: 'sidebar'，只改 DEFAULT_PREFS 的话，老浏览器里
 *  永远还是侧栏，用户会以为没改。代价是角位/形态那一套要重摆一次，一次而已。
 *  v3：工具条默认从浮条改成「右侧窗格」（工具 | 目录 共用右边一列，底部页签切换）。 */
const KEY = 'minigis-prefs-v3'
const AXES: DockAxis[] = ['h', 'v']

/** 列宽只收一个数：越界（或老偏好里没有）就回默认，别让一列撑满整屏 */
function clampW(value: unknown, min: number, max: number, fallback: number): number {
  const number = typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : fallback
  return Math.min(max, Math.max(min, number))
}

function clean(raw: Partial<Prefs>): Prefs {
  const corner = (value: unknown, fallback: Corner): Corner =>
    CORNERS.some((item) => item.id === value) ? (value as Corner) : fallback
  const queue = (raw.queue ?? {}) as Partial<Record<QueueSlot, QueueAxis>>
  const axis = (value: QueueAxis | undefined): QueueAxis => (value === 'h' ? 'h' : 'v')
  const base: Prefs = {
    boardLeft: raw.boardLeft !== false,
    boardRight: raw.boardRight !== false,
    dockForm: raw.dockForm === 'pane' ? 'pane'
      : raw.dockForm === 'float' ? 'float' : DEFAULT_PREFS.dockForm,
    rightTab: raw.rightTab === 'tools' ? 'tools' : 'catalog',
    dockAxis: AXES.includes(raw.dockAxis as DockAxis) ? (raw.dockAxis as DockAxis) : DEFAULT_PREFS.dockAxis,
    dockX: raw.dockX === 'right' ? 'right' : 'left',
    dockY: raw.dockY === 'top' ? 'top' : 'bottom',
    dockCorner: corner(raw.dockCorner, DEFAULT_PREFS.dockCorner),
    dockClosed: raw.dockClosed === true,
    dockVisible: raw.dockVisible !== false,
    layers: corner(raw.layers, DEFAULT_PREFS.layers),
    layersVisible: raw.layersVisible !== false,
    layersClosed: raw.layersClosed === true,
    layersForm: raw.layersForm === 'showcase' ? 'showcase'
      : raw.layersForm === 'pane' ? 'pane' : 'float',
    layersPane: raw.layersPane === 'right' ? 'right' : 'left',
    layersW: clampW(raw.layersW, 180, 560, DEFAULT_PREFS.layersW),
    legends: corner(raw.legends, DEFAULT_PREFS.legends),
    legendsVisible: raw.legendsVisible !== false,
    zoom: corner(raw.zoom, DEFAULT_PREFS.zoom),
    zoomVisible: raw.zoomVisible !== false,
    catalogForm: raw.catalogForm === 'dock' ? 'dock'
      : raw.catalogForm === 'showcase' ? 'showcase'
        : raw.catalogForm === 'sidebar' ? 'sidebar'
          : raw.catalogForm === 'pane' ? 'pane' : DEFAULT_PREFS.catalogForm,
    catalogPane: raw.catalogPane === 'left' ? 'left' : 'right',
    catalogW: clampW(raw.catalogW, 200, 620, DEFAULT_PREFS.catalogW),
    catalogVisible: raw.catalogVisible !== false,
    catalogCorner: corner(raw.catalogCorner, DEFAULT_PREFS.catalogCorner),
    queue: {
      zoom: axis(queue.zoom),
      layers: axis(queue.layers),
      legends: axis(queue.legends),
      catalog: axis(queue.catalog),
      dock: axis(queue.dock),
    },
  }
  // 轴/边改过之后，以前那个角可能已经不合法了
  return { ...base, dockCorner: resolveCorner(base) }
}

export function initialPrefs(): Prefs {
  try {
    const raw = localStorage.getItem(KEY)
    if (raw) return clean(JSON.parse(raw) as Partial<Prefs>)
  } catch {
    /* 隐私模式或存坏了：按默认走，不拦启动 */
  }
  return DEFAULT_PREFS
}

export function savePrefs(prefs: Prefs): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(prefs))
  } catch {
    /* 记不住就记不住，这一屏照样是用户选的摆法 */
  }
}
