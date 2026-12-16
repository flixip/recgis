/** Cesium 预构建包的懒加载入口：只插 script/link，不 import 'cesium'。
 *
 * 脚本与资源由 gisserver 托管在 `/cesium/`（主站构建时 Vite 把
 * `node_modules/cesium/Build/Cesium` 原样拷进产物）；运行前先设
 * `window.CESIUM_BASE_URL`，Worker/Assets/Widgets 才会从本地目录取。
 */
const DEFAULT_BASE = '/cesium/'

let loading: Promise<any> | null = null

export function cesiumBaseUrl(): string {
  const override = (window as unknown as { __MGIS_CESIUM_BASE__?: string }).__MGIS_CESIUM_BASE__
  if (override) return override.endsWith('/') ? override : `${override}/`
  return DEFAULT_BASE
}

export function loadCesium(): Promise<any> {
  if (loading) return loading
  loading = new Promise((resolve, reject) => {
    const existing = (window as unknown as { Cesium?: any }).Cesium
    if (existing) {
      resolve(existing)
      return
    }
    const base = cesiumBaseUrl()
    ;(window as unknown as { CESIUM_BASE_URL?: string }).CESIUM_BASE_URL = base

    if (!document.getElementById('mgis-cesium-widgets')) {
      const link = document.createElement('link')
      link.id = 'mgis-cesium-widgets'
      link.rel = 'stylesheet'
      link.href = `${base}Widgets/widgets.css`
      document.head.appendChild(link)
    }

    const script = document.createElement('script')
    script.src = `${base}Cesium.js`
    script.async = true
    script.dataset.mgisCesium = '1'
    script.onload = () => {
      const api = (window as unknown as { Cesium?: any }).Cesium
      if (api) resolve(api)
      else {
        loading = null
        reject(new Error('Cesium.js 已加载，但没挂出 window.Cesium'))
      }
    }
    script.onerror = () => {
      loading = null
      script.remove()
      reject(new Error('Cesium 预构建包加载失败（/cesium/Cesium.js）'))
    }
    document.head.appendChild(script)
  })
  return loading
}