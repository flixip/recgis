/** 插件页的三种小件：行、标签、空态。
 *
 * 只有三分之一宽，所以行里能放的东西是固定的：左边一个图标、中间名字撑开、
 * 右边最多两个动作。多出来的信息一律进属性面板，不往行里堆。
 */
import type { ReactNode } from 'react'

export function Row({ icon, name, meta, badge, actions, onClick, disabled, tone }: {
  icon?: ReactNode
  name: ReactNode
  /** 名字下面那一行小字（路径、层数、token…）；没有就不占位 */
  meta?: ReactNode
  /** 名字右边的一个短标记（"栅" "已挂出"） */
  badge?: ReactNode
  /** 右侧动作区：图标按钮，最多两个 */
  actions?: ReactNode
  onClick?: () => void
  disabled?: boolean
  tone?: 'warn' | 'muted'
}) {
  const body = (
    <>
      {icon && <span className="mgis-pl-row-icon">{icon}</span>}
      <span className="mgis-pl-row-main">
        <span className="mgis-pl-row-name">
          {name}
          {badge && <span className="mgis-pl-row-badge">{badge}</span>}
        </span>
        {meta && <span className="mgis-pl-row-meta">{meta}</span>}
      </span>
      {actions && <span className="mgis-pl-row-actions">{actions}</span>}
    </>
  )
  if (!onClick) {
    return <div className={`mgis-pl-row is-static${tone ? ` is-${tone}` : ''}`}>{body}</div>
  }
  return (
    <button type="button" className={`mgis-pl-row${tone ? ` is-${tone}` : ''}`}
      onClick={onClick} disabled={disabled}>{body}</button>
  )
}

export function IconBtn({ title, children, onClick, danger }: {
  title: string
  children: ReactNode
  onClick: (event: React.MouseEvent) => void
  danger?: boolean
}) {
  return (
    <span
      role="button"
      tabIndex={0}
      title={title}
      aria-label={title}
      className={`mgis-pl-iconbtn${danger ? ' is-danger' : ''}`}
      onClick={(event) => { event.stopPropagation(); onClick(event) }}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.stopPropagation()
          onClick(event as unknown as React.MouseEvent)
        }
      }}
    >{children}</span>
  )
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="mgis-pl-empty">{children}</div>
}

export function Btn({ children, onClick, tone, disabled }: {
  children: ReactNode
  onClick: () => void
  tone?: 'primary' | 'danger' | 'ghost'
  disabled?: boolean
}) {
  return (
    <button type="button" className={`mgis-pl-btn${tone ? ` is-${tone}` : ''}`}
      onClick={onClick} disabled={disabled}>{children}</button>
  )
}

/** 属性面板里的一行"键: 值" */
export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="mgis-pl-field">
      <span className="mgis-pl-field-label">{label}</span>
      <span className="mgis-pl-field-value">{children}</span>
    </div>
  )
}

/** 字节数：与工作台同一口径，<1MB 给 KB */
export function bytes(size: number): string {
  if (!size) return '—'
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
  return `${(size / 1024 / 1024).toFixed(1)} MB`
}

/** 路径太长就掐中间：窄栏里尾部比头部更重要（文件名在尾） */
export function mid(path: string, max = 42): string {
  if (path.length <= max) return path
  const head = Math.ceil((max - 1) / 3)
  const tail = max - 1 - head
  return `${path.slice(0, head)}…${path.slice(-tail)}`
}