/** 底图：一个内置服务，不是一个"画布自带的东西"。
 *
 * 它和别的服务一样是一串 XYZ 模板（两张：影像 + 注记），区别只有两点：
 * 不能删、不进图层数组——它永远垫在所有图层下面，只切换显隐。
 * 单独放一个文件，是因为这个 URL 现在要出现在界面上（服务列表里能看到它），
 * 写在 MapCanvas 里就没法给面板读了。
 */
export interface BaseMap {
  id: string
  name: string
  url: string
  /** 第二层：路网注记。叠在影像上，跟着主图一起显隐 */
  labels: string
  subdomains: string[]
  maxNativeZoom: number
  attribution: string
}

export const BASEMAP: BaseMap = {
  id: 'basemap-autonavi',
  name: '高德影像·注记',
  url: 'https://webst0{s}.is.autonavi.com/appmaptile?style=6&x={x}&y={y}&z={z}',
  labels: 'https://webst0{s}.is.autonavi.com/appmaptile?style=8&x={x}&y={y}&z={z}',
  subdomains: ['1', '2', '3', '4'],
  maxNativeZoom: 18,
  attribution: '&copy; 高德地图',
}
