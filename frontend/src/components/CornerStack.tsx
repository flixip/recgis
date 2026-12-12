/** 四角队列：地图四角各一列，谁先入队谁贴角，后来的依次跟在后面。
 *
 * 为什么是队列而不是各自 absolute：absolute 各自写死 top/bottom，一个被关掉，
 * 另一个不知道自己该往前挪——角上就留个洞。用 flex 排成一列，出队之后后面的
 * 自动补位。
 *
 * 顺序按"入队先后"记，不按 items 的数组位置：一样控件从这个角挪走、再挪回来，
 * 是**追加到队尾**，不会突然把它顶到最前面、把原本贴角的那件挤下去。
 */
import { useEffect, useState, type ReactNode } from 'react'
import { CORNERS, type Corner } from '../state/prefs'

export interface CornerItem {
  /** 稳定 id：React 靠它认谁是谁，出队时不至于把别人重建 */
  id: string
  corner: Corner
  node: ReactNode
}

type Order = Record<Corner, string[]>

const EMPTY: Order = { tl: [], tr: [], bl: [], br: [] }

export function CornerStack({ items }: { items: CornerItem[] }) {
  const [order, setOrder] = useState<Order>(EMPTY)

  /** 只调"谁在这个角、按什么顺序"：出去的从名单里划掉，新来的接在末尾 */
  useEffect(() => {
    setOrder((prev) => {
      const next = { ...prev }
      for (const { id: corner } of CORNERS) {
        const here = items.filter((item) => item.corner === corner).map((item) => item.id)
        const kept = prev[corner].filter((id) => here.includes(id))
        const added = here.filter((id) => !kept.includes(id))
        next[corner] = [...kept, ...added]
      }
      return next
    })
  }, [items])

  return (
    <div className="mgis-corners">
      {CORNERS.map(({ id: corner }) => {
        const here = items.filter((item) => item.corner === corner)
        if (!here.length) return null
        // 名单里还没有的（这一帧刚出现）先按 items 顺序垫在后面，effect 之后归位
        const ranked = [
          ...order[corner]
            .map((id) => here.find((item) => item.id === id))
            .filter((item): item is CornerItem => Boolean(item)),
          ...here.filter((item) => !order[corner].includes(item.id)),
        ]
        return (
          <div key={corner} className={`mgis-corner mgis-corner--${corner}`}>
            {ranked.map((cell) => (
              <div key={cell.id} className="mgis-corner-cell">{cell.node}</div>
            ))}
          </div>
        )
      })}
    </div>
  )
}
