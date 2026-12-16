/** 右侧窗格：主图右边那一列，同一块地放两页——「工具」和「目录」。
 *
 *  为什么合成一列两页，而不是各占一列：左边给图层、右边给目录，中间整块是画布；
 *  再单独开一列工具箱会把地图挤得太窄，而工具和目录也很少要同时摊开看。
 *  抬头显示当前页的名字 + 收起；底部页签切换这两页（哪页开着才画哪个页签）。
 *  窗格只管外壳：两页的内容由 App 交进来（工具页是 OperationDock form="right"，
 *  目录页是 CatalogBody），这里不认识算子也不认识目录的字段。 */
import type { ReactNode } from 'react'
import { PaneResizer } from './PaneResizer'
import { XIcon } from '../view/icons'
import type { RightTab } from './state/prefs'

export interface RightTabSpec {
  key: RightTab
  label: string
  icon: ReactNode
}

export function RightPane(props: {
  /** 开着的那几页，按显示顺序（工具、目录） */
  tabs: RightTabSpec[]
  /** 当前停在哪一页；不在 tabs 里时退到第一页 */
  tab: RightTab
  onTab: (tab: RightTab) => void
  tools: ReactNode
  catalog: ReactNode
  width?: number
  onResize?: (width: number) => void
  onResizeDone?: (width: number) => void
  onClose: () => void
}) {
  const active = props.tabs.find((item) => item.key === props.tab) ?? props.tabs[0]
  return (
    <aside className="mgis-pane mgis-pane--right mgis-pane--cat" aria-label="右侧窗格"
           style={props.width ? { width: `${props.width}px` } : undefined}>
      <PaneResizer side="right" width={props.width ?? 316} min={240} max={620}
                   onDrag={(width) => props.onResize?.(width)}
                   onDone={(width) => props.onResizeDone?.(width)} />
      <header className="mgis-pane-head">
        <span className="mgis-pane-icon">{active.icon}</span>
        <span className="mgis-pane-title">{active.label}</span>
        <span className="mgis-spacer" />
        <button className="mgis-icon-btn" title="收起右侧窗格" aria-label="收起右侧窗格"
                onClick={props.onClose}>
          <XIcon />
        </button>
      </header>
      <div className="mgis-panepage">
        {active.key === 'tools' ? props.tools : props.catalog}
      </div>
      {/* 只有一页时不画底部页签：单个页签切不了谁，白占一行还和抬头重复。
          多窗格（工具 + 目录）才开始有页签切换 */}
      {props.tabs.length > 1 && (
        <nav className="mgis-panetabs" role="tablist" aria-label="右侧窗格页签">
          {props.tabs.map((item) => (
            <button key={item.key} role="tab" aria-selected={active.key === item.key}
                    className={`mgis-panetab${active.key === item.key ? ' is-on' : ''}`}
                    onClick={() => props.onTab(item.key)}>
              <span className="mgis-panetab-icon">{item.icon}</span>
              <span>{item.label}</span>
            </button>
          ))}
        </nav>
      )}
    </aside>
  )
}