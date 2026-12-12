import { useState } from 'react'

/** 色带名 → 色标：由服务端 `/api/ramps` 给，前端不自己维护色带表 */
export type RampColors = Record<string, string[]>

/** 把几个色标摊成一根渐变条；拿不到颜色时退成一条灰底，别画空白 */
export function rampBackground(colors: string[]): string {
  if (colors.length > 1) return `linear-gradient(90deg, ${colors.join(', ')})`
  return colors[0] ?? 'var(--mgis-line-soft)'
}

/** 收起时先摆三个：认得出风格，又不至于一开就顶掉半张表单 */
const PREVIEW = 3

interface Props {
  id: string
  value: string
  /** 候选名字：顺序由调用方定（连续色带 / 分类型色带各一份） */
  options: string[]
  colorsOf: (name: string) => string[]
  onChange: (name: string) => void
}

/**
 * 色带选择器：原生 select 的 option 里画不了渐变，只能纯文字，
 * 所以自己摊一块色板——每格一个色条加名字，点一下就换。
 * 默认只摊三个 + 「还有 n 个」，点开才全铺（21 个一次铺满太占版面）。
 */
export function RampPicker({ id, value, options, colorsOf, onChange }: Props) {
  const [open, setOpen] = useState(false)
  const [all, setAll] = useState(false)

  const shown = open ? (all ? options : options.slice(0, PREVIEW)) : []
  const rest = options.length - shown.length
  const close = () => { setOpen(false); setAll(false) }

  return (
    <div className="mgis-ramp">
      <button type="button" id={id} className="mgis-ramp-trigger" aria-expanded={open}
              aria-haspopup="listbox"
              onClick={() => (open ? close() : setOpen(true))}>
        <span className="mgis-ramp-bar" style={{ background: rampBackground(colorsOf(value)) }} />
        <span className="mgis-ramp-name">{value}</span>
        <svg className="mgis-ramp-caret" viewBox="0 0 8 5" aria-hidden="true">
          <path d="M0 0h8L4 5z" fill="currentColor" />
        </svg>
      </button>

      {open && (
        <div className="mgis-ramp-list" role="listbox" aria-label="色带">
          {shown.map((name) => (
            <button type="button" key={name} role="option" aria-selected={name === value}
                    data-name={name}
                    className={`mgis-ramp-item${name === value ? ' is-on' : ''}`}
                    onClick={() => { onChange(name); close() }}>
              <span className="mgis-ramp-bar" style={{ background: rampBackground(colorsOf(name)) }} />
              <span className="mgis-ramp-label">{name}</span>
            </button>
          ))}
          {rest > 0 && (
            <button type="button" className="mgis-ramp-more" onClick={() => setAll(true)}>
              还有 {rest} 个 · 展开
            </button>
          )}
          {all && options.length > PREVIEW && (
            <button type="button" className="mgis-ramp-more" onClick={() => setAll(false)}>
              收起
            </button>
          )}
        </div>
      )}
    </div>
  )
}
