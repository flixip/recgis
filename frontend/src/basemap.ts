/** 底图：内置的**只读底图服务**，不是"画布自带的东西"。
 *
 * 它和别的服务一样是一串 XYZ 模板，区别只有三点：不能删、不进 layers 数组
 * （永远垫在所有图层下面）、同一时刻只可能有**一张**——所以在图层管理器里
 * 它是单选块（radio），不是叠加图层那一块（checkbox）。
 *
 * 一个底图可以是两张瓦片（影像 + 注记）：注记必须压在影像上，所以按 layers 顺序叠。
 * 单独放一个文件，是因为这些 URL 现在要出现在界面上（服务页签里能看到明文），
 * 写在 MapCanvas 里就没法给面板读了。
 */
export interface BaseMap {
  id: string
  name: string
  /** 按顺序叠的瓦片模板：第一个在最下 */
  layers: string[]
  subdomains: string[]
  maxNativeZoom: number
  attribution: string
}

const SUBDOMAINS = ['1', '2', '3', '4']
const AUTONAVI = (style: number) =>
  `https://webst0{s}.is.autonavi.com/appmaptile?style=${style}&x={x}&y={y}&z={z}`
/** style=8 是高德的路网注记：透明底，只能叠在影像上 */
const AUTONAVI_LABELS = AUTONAVI(8)

export const BASEMAPS: BaseMap[] = [
  {
    id: 'amap-img',
    name: '高德影像',
    layers: [AUTONAVI(6), AUTONAVI_LABELS],
    subdomains: SUBDOMAINS,
    maxNativeZoom: 18,
    attribution: '&copy; 高德地图',
  },
  {
    id: 'amap-vec',
    name: '高德矢量',
    layers: [AUTONAVI(7), AUTONAVI_LABELS],
    subdomains: SUBDOMAINS,
    maxNativeZoom: 18,
    attribution: '&copy; 高德地图',
  },
]

/** 界面里展示的代表 URL（服务卡上那行明文）——用第一张瓦片 */
export const baseMapUrl = (base: BaseMap): string => base.layers[0]

export const DEFAULT_BASEMAP_ID: string = BASEMAPS[0].id
