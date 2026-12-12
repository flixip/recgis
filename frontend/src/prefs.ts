/** 界面偏好：控件摆在哪、dock 是横是竖。只记"这一屏怎么用"。
 *
 * 和主题分开存两个 key：主题是天天切的东西，这里一年改一回，混在一起谁改都得重写整串。
 * 也不进服务、不进项目文件——换个仓库打开还是这套摆放，跟数据无关。
 */
export type Corner = 'tl' | 'tr' | 'bl' | 'br'

/** 展开时的形态：横条贴底边中间 / 竖条贴右边中间。收起统一是右边一个小方块。 */
export type DockLayout = 'bottom' | 'right'

export interface Prefs {
  dockLayout: DockLayout
  dockClosed: boolean
  layers: Corner
  /** 图层管理器整体显不显示（有时候只想看地图） */
  layersVisible: boolean
  zoom: Corner
  zoomVisible: boolean
}

export const DEFAULT_PREFS: Prefs = {
  dockLayout: 'bottom',
  dockClosed: false,
  layers: 'tr',
  layersVisible: true,
  zoom: 'tl',
  zoomVisible: true,
}

export const CORNERS: { id: Corner; label: string }[] = [
  { id: 'tl', label: '左上' },
  { id: 'tr', label: '右上' },
  { id: 'bl', label: '左下' },
  { id: 'br', label: '右下' },
]

const KEY = 'minigis-prefs'
const LAYOUTS: DockLayout[] = ['bottom', 'right']

/** 存下来的东西可能是上一版的形状：只认自己认识的枚举，其余退回默认。 */
function clean(raw: Partial<Prefs>): Prefs {
  const corner = (value: unknown, fallback: Corner): Corner =>
    CORNERS.some((item) => item.id === value) ? (value as Corner) : fallback
  return {
    dockLayout: LAYOUTS.includes(raw.dockLayout as DockLayout)
      ? (raw.dockLayout as DockLayout)
      : DEFAULT_PREFS.dockLayout,
    dockClosed: raw.dockClosed === true,
    layers: corner(raw.layers, DEFAULT_PREFS.layers),
    layersVisible: raw.layersVisible !== false,
    zoom: corner(raw.zoom, DEFAULT_PREFS.zoom),
    zoomVisible: raw.zoomVisible !== false,
  }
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
