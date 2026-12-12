/** 四角队列：地图四角各一列，谁先入队谁贴角，后来的依次跟在后面。
 *
 * 为什么是队列而不是各自 absolute：absolute 各自写死 top/bottom，一个被关掉，
 * 另一个不知道自己该往前挪——角上就留个洞。用 flex 排成一列，出队之后后面的
 * 自动补位，也就不存在"缩放出队了，底下的还排不上去"。
 *
 * items 的数组顺序就是入队顺序；同角内先出现的贴角（下角靠底、上角靠顶）。
 */
import type { ReactNode } from 'react'
import { CORNERS, type Corner } from '../prefs'

export interface CornerItem {
  /** 稳定 id：React 靠它认谁是谁，出队时不至于把别人重建 */
  id: string
  corner: Corner
  node: ReactNode
}

export function CornerStack({ items }: { items: CornerItem[] }) {
  return (
    <div className="mgis-corners">
      {CORNERS.map(({ id }) => {
        const cells = items.filter((item) => item.corner === id)
        if (!cells.length) return null
        return (
          <div key={id} className={`mgis-corner mgis-corner--${id}`}>
            {cells.map((cell) => (
              <div key={cell.id} className="mgis-corner-cell">{cell.node}</div>
            ))}
          </div>
        )
      })}
    </div>
  )
}
