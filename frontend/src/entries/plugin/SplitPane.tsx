/** 两段上下分栏，中间一条能拖的分界线。
 *
 * 为什么不用现成的：这一栏只有三分之一宽，两块都要"最小高度 + 可折叠 + 记住上次拖到哪"。
 * 高度是本地偏好（这台机器上我喜欢多高），所以存 localStorage，不进地图文档。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { ChevronDownIcon } from '../../view/icons'

const MIN_RATIO = 0.2
const MAX_RATIO = 0.8
const COLLAPSED_HEAD = 32
const GRIP = 6

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value))

export function SplitPane({ top, bottom, topTitle, bottomTitle, topActions, bottomActions, storageKey }: {
  top: ReactNode
  bottom: ReactNode
  topTitle: ReactNode
  bottomTitle: ReactNode
  topActions?: ReactNode
  bottomActions?: ReactNode
  storageKey: string
}) {
  const [ratio, setRatio] = useState(() => {
    const saved = Number(window.localStorage.getItem(`mgis-pl-split:${storageKey}`))
    return Number.isFinite(saved) && saved > 0 ? clamp(saved, MIN_RATIO, MAX_RATIO) : 0.55
  })
  const [folded, setFolded] = useState<'top' | 'bottom' | null>(
    () => (window.localStorage.getItem(`mgis-pl-fold:${storageKey}`) as 'top' | 'bottom' | null) ?? null,
  )
  const box = useRef<HTMLDivElement>(null)

  useEffect(() => {
    window.localStorage.setItem(`mgis-pl-split:${storageKey}`, String(ratio))
  }, [ratio, storageKey])

  useEffect(() => {
    if (folded) window.localStorage.setItem(`mgis-pl-fold:${storageKey}`, folded)
    else window.localStorage.removeItem(`mgis-pl-fold:${storageKey}`)
  }, [folded, storageKey])

  /** 拖分界：pointer 事件挂在 window 上，指针滑出这条 6px 也不会断 */
  const startDrag = useCallback((event: React.PointerEvent) => {
    const host = box.current
    if (!host) return
    event.preventDefault()
    const height = host.clientHeight - GRIP
    const from = event.clientY
    const base = ratio
    let moving = false
    const onMove = (moveEvent: PointerEvent) => {
      moving = true
      setRatio(clamp(base + (moveEvent.clientY - from) / Math.max(height, 1), MIN_RATIO, MAX_RATIO))
    }
    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      // 拖过分界线就自动展开：用户既然在拖，说明他想看这两块
      if (moving) setFolded(null)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }, [ratio])

  const rows = folded === 'top'
    ? `${COLLAPSED_HEAD}px ${GRIP}px 1fr`
    : folded === 'bottom'
      ? `1fr ${GRIP}px ${COLLAPSED_HEAD}px`
      : `minmax(96px, ${ratio}fr) ${GRIP}px minmax(96px, ${1 - ratio}fr)`

  const head = (which: 'top' | 'bottom', title: ReactNode, actions?: ReactNode) => {
    const isFolded = folded === which
    return (
      <div className="mgis-pl-pane-head">
        <button
          type="button"
          className="mgis-pl-pane-toggle"
          onClick={() => setFolded(isFolded ? null : which)}
          title={isFolded ? '展开' : '收起'}
        >
          <span className={`mgis-pl-caret${isFolded ? ' is-folded' : ''}`}>
            <ChevronDownIcon size={10} />
          </span>
          <span className="mgis-pl-pane-title">{title}</span>
        </button>
        {!isFolded && actions && <span className="mgis-pl-pane-actions">{actions}</span>}
      </div>
    )
  }

  return (
    <div className="mgis-pl-split" ref={box} style={{ gridTemplateRows: rows }}>
      <section className="mgis-pl-pane">
        {head('top', topTitle, topActions)}
        {folded !== 'top' && <div className="mgis-pl-pane-body">{top}</div>}
      </section>
      <div
        className="mgis-pl-grip"
        role="separator"
        aria-orientation="horizontal"
        onPointerDown={startDrag}
        onDoubleClick={() => setRatio(0.55)}
        title="拖动调整两块高度（双击复位）"
      ><span /></div>
      <section className="mgis-pl-pane">
        {head('bottom', bottomTitle, bottomActions)}
        {folded !== 'bottom' && <div className="mgis-pl-pane-body">{bottom}</div>}
      </section>
    </div>
  )
}
