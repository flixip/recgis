/** 浮层外壳：遮罩 + 面板 + 标题栏 + 可选底栏。
 *
 * 只负责"怎么浮起来"这一件事——点遮罩关、按 Esc 关、关掉后焦点回到原处。
 * 里面装什么由调用方决定：选文件夹和资源详情共用同一层壳，样式也只写一份。
 *
 * 不做拖动：能拖的那块是地图上的目录控件（Sidebar 的 dock 形态），
 * 浮层是"必须处理完才走"的东西，能拖走反而容易飘到看不见的地方丢掉。
 */
import { useEffect, useRef, type ReactNode } from 'react'

interface Props {
  title: ReactNode
  subtitle?: ReactNode
  /** 面板宽度：内容需要的宽度，不是"屏幕多宽就用多宽" */
  width?: number
  onClose: () => void
  footer?: ReactNode
  children: ReactNode
}

export function Modal({ title, subtitle, width, onClose, footer, children }: Props) {
  const panel = useRef<HTMLDivElement>(null)
  // close 每次渲染都是新函数，放进 ref 里，免得 effect 重跑把焦点抢回来
  const close = useRef(onClose)
  close.current = onClose

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null
    panel.current?.focus()
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      close.current()
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      before?.focus?.()
    }
  }, [])

  return (
    <div className="mgis-modal-mask" onClick={onClose}>
      <div
        className="mgis-modal"
        ref={panel}
        tabIndex={-1}
        style={width ? { width: `min(${width}px, 94vw)` } : undefined}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="mgis-modal-head">
          <div className="mgis-modal-head-main">
            <span className="mgis-modal-head-title">{title}</span>
            {subtitle && <span className="mgis-modal-head-sub">{subtitle}</span>}
          </div>
          <button className="mgis-modal-x" title="关闭（Esc）" onClick={onClose}>×</button>
        </div>
        {children}
        {footer && <div className="mgis-modal-foot">{footer}</div>}
      </div>
    </div>
  )
}
