/** 插件页的三种小件：行、标签、空态。
 *
 * 只有三分之一宽，所以行里能放的东西是固定的：左边一个图标、中间名字撑开、
 * 右边最多两个动作。多出来的信息一律进属性面板，不往行里堆。
 */
import { useEffect, useRef, useState } from 'react'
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

/** 属性面板的分段标题：标识 / 数据 / 渲染… 之间靠一条淡线断开 */
export function Section({ title, aside }: { title: string; aside?: ReactNode }) {
  return (
    <div className="mgis-pl-section">
      <span>{title}</span>
      {aside && <span className="mgis-pl-section-aside">{aside}</span>}
    </div>
  )
}

/**
 * 页内确认层。插件页跑在 sandbox iframe 里（没有 allow-modals），
 * `window.confirm` 会被浏览器直接丢掉、返回 false——删除按钮看起来就"没反应"。
 * 所以所有破坏性动作都走这一层，不碰原生弹窗。
 */
export function ConfirmSheet({ title, detail, confirmLabel, busy, error, onCancel, onConfirm }: {
  title: string
  detail?: ReactNode
  confirmLabel: string
  busy?: boolean
  error?: string | null
  onCancel: () => void
  onConfirm: () => void
}) {
  return (
    <div className="mgis-pl-sheet-backdrop" onClick={() => { if (!busy) onCancel() }}>
      <div
        className="mgis-pl-sheet"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="mgis-pl-sheet-title">{title}</div>
        {detail && <div className="mgis-pl-sheet-detail">{detail}</div>}
        {error && <div className="mgis-pl-sheet-error">{error}</div>}
        <div className="mgis-pl-sheet-actions">
          <Btn tone="ghost" onClick={onCancel} disabled={busy}>取消</Btn>
          <Btn tone="danger" onClick={onConfirm} disabled={busy}>
            {busy ? '处理中…' : confirmLabel}
          </Btn>
        </div>
      </div>
    </div>
  )
}

/**
 * 多选一的确认层。`ConfirmSheet` 是"取消 + 一件事"，而**丢草稿**这件事有三个
 * 正当选择（留下 / 不保存 / 保存），三个都得能点，所以另开一个。
 * Esc 和点背景都等于"留下"——在问"要不要丢掉改动"的时候，安全的默认是不丢。
 */
export function ChoiceSheet({ title, detail, options, error, onDismiss }: {
  title: string
  detail?: ReactNode
  options: { label: string; tone?: 'primary' | 'ghost'; onPick: () => void }[]
  error?: string | null
  onDismiss: () => void
}) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onDismiss() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onDismiss])

  return (
    <div className="mgis-pl-sheet-backdrop" onClick={onDismiss}>
      <div className="mgis-pl-sheet" role="dialog" aria-modal="true" aria-label={title}
           onClick={(event) => event.stopPropagation()}>
        <div className="mgis-pl-sheet-title">{title}</div>
        {detail && <div className="mgis-pl-sheet-detail">{detail}</div>}
        {error && <div className="mgis-pl-sheet-error">{error}</div>}
        <div className="mgis-pl-sheet-actions">
          {options.map((option) => (
            <Btn key={option.label} tone={option.tone ?? 'ghost'} onClick={option.onPick}>
              {option.label}
            </Btn>
          ))}
        </div>
      </div>
    </div>
  )
}

/**
 * 保存前先起名字。名字是这张图在 mapdoc 里的唯一标识，所以**保存必须有名字**：
 * 草稿进来时是空的，已经存过的图带着上次那个名字（改名字也走这一层）。
 */
export function NameSheet({ title, detail, initial, placeholder, submitLabel = '保存', busy, error, onSubmit, onCancel }: {
  title: string
  detail?: ReactNode
  initial: string
  placeholder?: string
  submitLabel?: string
  busy?: boolean
  error?: string | null
  onSubmit: (name: string) => void
  onCancel: () => void
}) {
  const [name, setName] = useState(initial)
  const [local, setLocal] = useState<string | null>(null)
  const field = useRef<HTMLInputElement>(null)

  useEffect(() => {
    field.current?.focus()
    field.current?.select()
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape' && !busy) onCancel() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy, onCancel])

  const submit = () => {
    if (busy) return
    const clean = name.trim()
    if (!clean) { setLocal('给这张图起个名字'); return }
    setLocal(null)
    onSubmit(clean)
  }

  return (
    <div className="mgis-pl-sheet-backdrop" onClick={() => { if (!busy) onCancel() }}>
      <div className="mgis-pl-sheet" role="dialog" aria-modal="true" aria-label={title}
           onClick={(event) => event.stopPropagation()}>
        <div className="mgis-pl-sheet-title">{title}</div>
        {detail && <div className="mgis-pl-sheet-detail">{detail}</div>}
        <input
          ref={field}
          className="mgis-pl-input"
          value={name}
          placeholder={placeholder ?? '这张图叫什么'}
          onChange={(event) => setName(event.target.value)}
          onKeyDown={(event) => { if (event.key === 'Enter') submit() }}
        />
        {(local ?? error) && <div className="mgis-pl-sheet-error">{local ?? error}</div>}
        <div className="mgis-pl-sheet-actions">
          <Btn tone="ghost" onClick={onCancel} disabled={busy}>取消</Btn>
          <Btn tone="primary" onClick={submit} disabled={busy}>
            {busy ? '保存中…' : submitLabel}
          </Btn>
        </div>
      </div>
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