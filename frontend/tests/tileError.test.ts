import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  confirmLoadedTile, describeTileFailure, extractErrorDetail, isBlankTilePlaceholder,
} from '../src/view/map/tileError'

describe('extractErrorDetail', () => {
  it('读取 FastAPI 的字符串 detail', () => {
    expect(extractErrorDetail('{"detail":"GEE 会话尚未初始化"}')).toBe('GEE 会话尚未初始化')
  })

  it('读取参数校验的 detail 数组', () => {
    expect(extractErrorDetail('{"detail":[{"msg":"字段必填"},{"msg":"超出范围"}]}')).toBe('字段必填；超出范围')
  })

  it('HTML 错误页不当作说明', () => {
    expect(extractErrorDetail('<!doctype html><html><body>502 Bad Gateway</body></html>')).toBe('')
    expect(extractErrorDetail('<html><title>404</title></html>')).toBe('')
  })

  it('过长的纯文本会被截断', () => {
    const long = extractErrorDetail('x'.repeat(400))
    expect(long.endsWith('…')).toBe(true)
    expect(long.length).toBeLessThanOrEqual(240)
  })
})

describe('describeTileFailure', () => {
  const pageOrigin = 'http://127.0.0.1:8001'

  it('ttserver 没启动的 502 翻成可操作的提示', () => {
    const body = JSON.stringify({
      detail: '连不上 ttserver（http://127.0.0.1:8000）：[WinError 10061] 由于目标计算机积极拒绝，无法连接。',
    })
    const message = describeTileFailure({
      status: 502, statusText: 'Bad Gateway', body,
      url: 'http://127.0.0.1:8001/api/services/cd1b8fe56f/tiles/2/3/1.png', pageOrigin,
    })
    expect(message).toContain('本地瓦片服务')
    expect(message).toContain('重试')
    expect(message).not.toContain('WinError')
  })

  it('GEE 409 直接给后端的原因', () => {
    const message = describeTileFailure({
      status: 409, statusText: 'Conflict',
      body: JSON.stringify({ detail: 'GEE 会话尚未初始化，请先在「GEE 凭证」页初始化会话。' }),
      url: 'http://127.0.0.1:8001/api/services/76dcb1a178/layers/layer-1/tiles/7/104/51.png', pageOrigin,
    })
    expect(message).toBe('GEE 会话尚未初始化，请先在「GEE 凭证」页初始化会话。')
  })

  it('真源不在的 404 给出路径说明', () => {
    const message = describeTileFailure({
      status: 404,
      body: JSON.stringify({ detail: '服务指向的真源不在了：F:/gisdata/a.tif' }),
      url: '/api/services/x/tiles/1/1/1.png', pageOrigin,
    })
    expect(message).toContain('真源不在了')
  })

  it('没有 detail 时退到状态码', () => {
    expect(describeTileFailure({ status: 500, statusText: 'Internal Server Error', body: '<html>oops</html>' }))
      .toBe('瓦片服务返回错误：HTTP 500 Internal Server Error')
  })

  it('本地网络失败与外部服务失联分开说', () => {
    const local = describeTileFailure({ network: true, url: 'http://127.0.0.1:8001/api/x.png', pageOrigin })
    expect(local).toContain('本地服务连不上')
    const external = describeTileFailure({ network: true, url: 'https://tiles.example.com/1/1/1.png', pageOrigin })
    expect(external).toContain('tiles.example.com')
    expect(external).toContain('外部瓦片服务')
  })

  it('HTTP 200 但是 HTML 错误页时说明不是图片', () => {
    const message = describeTileFailure({
      status: 200, body: '<!doctype html><html><body>登录</body></html>',
      url: 'https://tiles.example.com/1/1/1.png', pageOrigin,
    })
    expect(message).toContain('不是有效图片')
  })

  it('回查时服务已经恢复并返回图片', () => {
    const message = describeTileFailure({
      status: 200, imageResponse: true, url: 'http://127.0.0.1:8001/api/x.png', pageOrigin,
    })
    expect(message).toContain('重试')
  })
})

describe('confirmLoadedTile', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('识别 200 透明占位图', () => {
    expect(isBlankTilePlaceholder(new Headers({ 'X-Minigis-Cache': 'blank' }))).toBe(true)
    expect(isBlankTilePlaceholder(new Headers({ 'X-Minigis-Cache': 'hit' }))).toBe(false)
    expect(isBlankTilePlaceholder(new Headers())).toBe(false)
  })

  it('空白占位图不算恢复，不能清掉故障提示', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('x', {
      status: 200, headers: { 'content-type': 'image/png', 'x-minigis-cache': 'blank' },
    })))
    await expect(confirmLoadedTile('/api/services/x/tiles/1/1/1.png')).resolves.toBe(false)
  })

  it('真正出图的瓦片才算恢复', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('x', {
      status: 200, headers: { 'content-type': 'image/png', 'x-minigis-cache': 'hit' },
    })))
    await expect(confirmLoadedTile('/api/services/x/tiles/1/1/1.png')).resolves.toBe(true)
  })
})