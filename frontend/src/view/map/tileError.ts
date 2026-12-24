/** 瓦片故障说明：把 tileerror 之后回查到的 HTTP 响应翻成一句人能直接看懂的话。
 *
 * Leaflet / Cesium 的瓦片错误事件只告诉"这张图没加载出来"，拿不到状态码与
 * 后端的 detail；所以适配层报错后，外壳用失败瓦片的地址再 fetch 一次，把
 * FastAPI 的 `{detail}`（GEE 409/502、本地真源 404、ttserver 连不上 502）
 * 读出来。这里只放纯函数，便于单测。 */

export interface TileFailureInput {
  /** HTTP 状态码；undefined / null 表示网络层就没通 */
  status?: number | null
  statusText?: string
  body?: string
  /** 出错的瓦片地址（已展开 z/x/y） */
  url?: string
  network?: boolean
  /** 当前页面 origin：用来区分"本地服务挂了"与"外部服务连不上" */
  pageOrigin?: string
  /** 回查时 HTTP 200 且确实是图片：多半是一次偶发失败 */
  imageResponse?: boolean
}

const truncate = (text: string, max = 240): string =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text

/** 从 FastAPI 错误响应体里取可读说明：优先 `{detail}`，支持字符串与校验数组。 */
export function extractErrorDetail(body: string | undefined | null): string {
  const text = (body ?? '').trim()
  if (!text) return ''
  if (text.startsWith('{') || text.startsWith('[')) {
    try {
      const data = JSON.parse(text) as { detail?: unknown; message?: unknown; error?: unknown }
      const detail = data?.detail ?? data?.message ?? data?.error
      if (typeof detail === 'string' && detail.trim()) return truncate(detail.trim())
      if (Array.isArray(detail)) {
        const parts = detail
          .map((item) => (item && typeof item === 'object' && 'msg' in item
            ? String((item as { msg?: unknown }).msg ?? '')
            : typeof item === 'string' ? item : ''))
          .filter(Boolean)
        if (parts.length) return truncate(parts.join('；'))
      }
    } catch {
      /* 不是合法 JSON：继续当纯文本处理 */
    }
  }
  if (/^<!doctype\s+html|^<html|^<(head|body)\b/i.test(text)) return ''
  const singleLine = text.replace(/\s+/g, ' ').trim()
  return singleLine ? truncate(singleLine) : ''
}

function hostOf(url: string | undefined, pageOrigin: string | undefined): {
  host: string
  local: boolean
} {
  if (!url) return { host: '', local: true }
  try {
    const resolved = new URL(url, pageOrigin || 'http://127.0.0.1')
    const local = !pageOrigin || resolved.origin === new URL(pageOrigin).origin
    return { host: resolved.host, local }
  } catch {
    return { host: '', local: true }
  }
}

/** 把一次瓦片失败翻成用户可读的说明。 */
export function describeTileFailure(input: TileFailureInput): string {
  const { status, statusText, body, url, network, pageOrigin } = input
  if (network || status == null || status === 0) {
    const { host, local } = hostOf(url, pageOrigin)
    if (local) {
      return '本地服务连不上，可能没有启动或已退出；启动后点「重试」。'
    }
    return `连不上外部瓦片服务 ${host || '（地址未知）'}：检查网络或跨域限制后点「重试」。`
  }

  const detail = extractErrorDetail(body)
  if (status >= 400) {
    if (/连不上\s*(ttserver|tileserver|titiler)|ECONNREFUSED|10061|目标计算机积极拒绝/i.test(detail)) {
      return '本地瓦片服务（ttserver）没有启动或已退出；启动后点「重试」。'
    }
    if (detail) return detail
    const label = statusText ? `HTTP ${status} ${statusText}` : `HTTP ${status}`
    return `瓦片服务返回错误：${label}`
  }

  if (input.imageResponse) {
    return '瓦片第一次没加载出来，但服务现在有响应了；点「重试」重新加载。'
  }
  return '瓦片返回的内容不是有效图片，可能是一个错误页；请检查服务地址。'
}

/** 后端对"数据不在这块瓦片上"回 200 透明占位图（X-Minigis-Cache: blank）。
 * 它只能说明代理还活着，不能证明这一层真能出图；探活清障时别把它当成功。 */
export function isBlankTilePlaceholder(headers: { get(name: string): string | null }): boolean {
  return (headers.get('x-minigis-cache') ?? '').trim().toLowerCase() === 'blank'
}

/** 瓦片 ok 后确认这不是空白占位：只有真出图的响应才允许清掉故障提示。 */
export async function confirmLoadedTile(url: string, signal?: AbortSignal): Promise<boolean> {
  try {
    const response = await fetch(url, { cache: 'no-store', signal })
    if (!response.ok) return false
    return !isBlankTilePlaceholder(response.headers)
  } catch (error) {
    if (signal?.aborted || (error as Error | undefined)?.name === 'AbortError') return false
    return false
  }
}

/** 失败瓦片回查：再请求一次同一张瓦片，读出状态码与错误说明。 */
export async function probeTileFailure(
  url: string,
  pageOrigin?: string,
  signal?: AbortSignal,
): Promise<string> {
  let response: Response
  try {
    response = await fetch(url, { cache: 'no-store', signal })
  } catch (error) {
    if (signal?.aborted || (error as Error | undefined)?.name === 'AbortError') throw error
    return describeTileFailure({ url, network: true, pageOrigin })
  }

  let body = ''
  try {
    body = await response.text()
  } catch {
    /* 读不到响应体就按状态码说话 */
  }
  if (response.ok) {
    const contentType = response.headers.get('content-type') ?? ''
    if (/^image\//i.test(contentType)) {
      return describeTileFailure({ status: response.status, imageResponse: true, url, pageOrigin })
    }
    return describeTileFailure({
      status: response.status, statusText: response.statusText, body, url, pageOrigin,
    })
  }
  return describeTileFailure({
    status: response.status,
    statusText: response.statusText,
    body,
    url,
    pageOrigin,
  })
}