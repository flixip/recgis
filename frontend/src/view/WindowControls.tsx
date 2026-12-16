/** 桌面壳的窗口控制：收起 / 全屏（还原）/ 关闭。
 *
 * 桌面版关了系统原生标题栏（Tauri decorations(false)），把三个窗口按钮放进了我们自己的
 * 标题栏里，避免原生标题栏 + 工作台标题栏叠成两块。
 * 浏览器里没有 Tauri 注入的 __TAURI_INTERNALS__，这里直接不渲染，网页版外观不变。
 */
import type { MouseEvent as ReactMouseEvent } from 'react'
import { useEffect, useState } from 'react'
import { getCurrentWindow } from '@tauri-apps/api/window'

/** 当前页面是否跑在 Tauri 桌面壳里（不是普通浏览器页） */
export function isDesktopShell(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
}

/** 标题栏空白处按住拖动窗口。点在按钮 / 输入框上时不抢事件。 */
export function onTitlebarMouseDown(event: ReactMouseEvent<HTMLElement>) {
  if (!isDesktopShell() || event.button !== 0) return
  const target = event.target as HTMLElement | null
  if (target?.closest('button, a, input, select, textarea, [data-no-drag]')) return
  void getCurrentWindow().startDragging().catch(() => {})
}

/** 标题栏空白处双击 = 全屏 / 还原 */
export function onTitlebarDoubleClick(event: ReactMouseEvent<HTMLElement>) {
  if (!isDesktopShell()) return
  const target = event.target as HTMLElement | null
  if (target?.closest('button, a, input, select, textarea, [data-no-drag]')) return
  void getCurrentWindow().toggleMaximize().catch(() => {})
}

export function WindowControls({ className = '' }: { className?: string }) {
  if (!isDesktopShell()) return null
  return <DesktopWindowControls className={className} />
}

function DesktopWindowControls({ className }: { className: string }) {
  const [maximized, setMaximized] = useState(false)

  useEffect(() => {
    const win = getCurrentWindow()
    let alive = true
    let unlisten: (() => void) | undefined
    const sync = () => {
      void win.isMaximized()
        .then((value) => { if (alive) setMaximized(value) })
        .catch(() => {})
    }
    sync()
    void win.onResized(sync)
      .then((fn) => { if (alive) unlisten = fn; else fn() })
      .catch(() => {})
    return () => {
      alive = false
      unlisten?.()
    }
  }, [])

  const act = (run: () => Promise<unknown>) => (event: ReactMouseEvent<HTMLButtonElement>) => {
    event.stopPropagation()
    void run().catch(() => {})
  }

  return (
    <div className={`mgis-wincontrols${className ? ` ${className}` : ''}`} data-no-drag>
      <button type="button" className="mgis-wincontrol" aria-label="收起" title="收起"
              onClick={act(() => getCurrentWindow().minimize())}>
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M0.5 5h9" /></svg>
      </button>
      <button type="button" className="mgis-wincontrol"
              aria-label={maximized ? '还原' : '全屏'} title={maximized ? '还原' : '全屏'}
              onClick={act(() => getCurrentWindow().toggleMaximize())}>
        {maximized ? (
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
            <path d="M2.5 2.5h5v5h-5z" />
            <path d="M4.5 2.5V1.5h4v4h-1" />
          </svg>
        ) : (
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
            <path d="M1.5 1.5h7v7h-7z" />
          </svg>
        )}
      </button>
      <button type="button" className="mgis-wincontrol is-close" aria-label="关闭" title="关闭"
              onClick={act(() => getCurrentWindow().close())}>
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
          <path d="M1.5 1.5l7 7M8.5 1.5l-7 7" />
        </svg>
      </button>
    </div>
  )
}