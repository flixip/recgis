import type { ReactNode } from 'react'

/**
 * 图例卡片：一张说明牌的外壳（标题、类型标签、右侧操作位、内容）。
 *
 * 纯展示，不碰编辑器状态——只读分享页（Viewer）和编辑态（LegendBox）共用这一副壳，
 * 差别只在传不传操作按钮。根节点只是 div，操作按钮放在自己的 .mgis-legend-acts 里，
 * 不搞整卡 role=button 里再套按钮那套嵌套语义。
 */
export function LegendCard({ title, tag, actions, onClick, titleAttr, children }: {
  title: ReactNode
  tag?: ReactNode
  /** 卡片头右侧的操作按钮（编辑 / 撤掉）；只读页不传 */
  actions?: ReactNode
  /** 传入 = 整卡可点（编辑态点图例打开可视化页）；只读页不传 */
  onClick?: () => void
  titleAttr?: string
  children: ReactNode
}) {
  return (
    <div className={`mgis-legend-box${onClick ? ' is-editable' : ''}`}
         title={titleAttr}
         onClick={onClick}>
      <div className="mgis-legend-head">
        <span className="mgis-legend-head-name">{title}</span>
        {tag && <em>{tag}</em>}
        {actions && <span className="mgis-legend-acts">{actions}</span>}
      </div>
      {children}
    </div>
  )
}