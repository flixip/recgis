/** 属性面板的积木：纯展示，不带状态。
 *
 * 有状态的东西（选中、翻页、页签）留在各自页签或对话框里，这里只保证
 * 两个页签的标题、键值行、徽标长得一样。
 *
 * 放在 `view/` 是因为它被两处共用：工作台的 `editor/info/InfoDialog` /
 * `ServiceDialog`，和 dsh 插件页的属性面板。分层守门（`scripts/check-layers.mjs`）
 * 不许插件入口 import `editor/`，所以这组"纯渲染"组件留在 view 这一层。
 */
import type { ReactNode } from 'react'

export type Tone = 'ok' | 'warn' | null

export function Badges({ items }: { items: { text: string; tone?: Tone }[] }) {
  return (
    <div className="mgis-badges">
      {items.map((item) => (
        <span key={item.text} className={`mgis-badge${item.tone ? ` ${item.tone}` : ''}`}>
          {item.text}
        </span>
      ))}
    </div>
  )
}

export function Section({ title, extra, children }: {
  title: string; extra?: ReactNode; children: ReactNode
}) {
  return (
    <section className="mgis-sec">
      <div className="mgis-sec-head"><span>{title}</span>{extra}</div>
      {children}
    </section>
  )
}

export function Row({ label, value, title }: {
  label: string; value: ReactNode; title?: string
}) {
  return (
    <div className="mgis-kv-row">
      <span>{label}</span>
      <b title={title}>{value}</b>
    </div>
  )
}
