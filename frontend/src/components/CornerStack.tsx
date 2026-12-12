/** 四角队列：地图四角各一块，谁先入队谁贴角，后来的顺着队尾接上。
 *
 * 为什么是队列而不是各自 absolute：absolute 各自写死 top/bottom，一个被关掉，
 * 另一个不知道自己该往前挪——角上就留个洞。排在一处，出队之后后面的自动补位。
 *
 * 一个角里不是死板的一列，而是"从哪来就往哪个方向接"：
 * 从上下相邻角挪来的（同列）竖着往下一件件摞；从左右相邻角挪来的（同行）横着排在旁边。
 * 于是左上角可以是
 *
 *     [缩放][目录]
 *     [图层]
 *
 * 而不是三件排成一条长蛇。哪个槽位走哪条线由 prefs.queue 记着。
 *
 * 顺序按"入队先后"记，不按 items 的数组位置：一样控件从这个角挪走、再挪回来，
 * 是**追加到队尾**，不会突然把它顶到最前面、把原本贴角的那件挤下去。
 */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { CORNERS, type Corner, type QueueAxis } from '../state/prefs'

export interface CornerItem {
  /** 稳定 id：React 靠它认谁是谁，出队时不至于把别人重建 */
  id: string
  corner: Corner
  /** v = 竖着排（从上下挪来的），h = 横着排（从左右挪来的）；不传按 v */
  axis?: QueueAxis
  node: ReactNode
}

type Order = Record<Corner, string[]>

const EMPTY: Order = { tl: [], tr: [], bl: [], br: [] }

export function CornerStack({ items }: { items: CornerItem[] }) {
  const [order, setOrder] = useState<Order>(EMPTY)
  const rootRef = useRef<HTMLDivElement>(null)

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

  /** 把每个角占到多大写到 :root 上：图层面板、停靠目录是从按钮旁边展开的浮层，
   *  它们得知道这个角排了多长，否则会把自己那串按钮盖住。多一件就重算一次。 */
  useEffect(() => {
    const root = rootRef.current
    const stage = root?.parentElement
    if (!root || !stage) return
    const frame = requestAnimationFrame(() => {
      const stageBox = stage.getBoundingClientRect()
      for (const { id: corner } of CORNERS) {
        const key = `--mgis-corner-${corner}`
        const cells = Array.from(
          root.querySelectorAll(`.mgis-corner--${corner} .mgis-corner-cell`),
        )
        if (!cells.length) {
          document.documentElement.style.removeProperty(key)
          continue
        }
        const boxes = cells.map((cell) => cell.getBoundingClientRect())
        // 上角量到最下面那件的下沿，下角量到最上面那件的上沿，再加 10 的角边距
        const size = corner[0] === 't'
          ? Math.max(...boxes.map((box) => box.bottom)) - stageBox.top
          : stageBox.bottom - Math.min(...boxes.map((box) => box.top))
        document.documentElement.style.setProperty(key, `${Math.round(size + 10)}px`)
      }
    })
    return () => cancelAnimationFrame(frame)
  }, [order, items])

  return (
    <div className="mgis-corners" ref={rootRef}>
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
        // 第一件贴角，后面的按各自方向接：竖的接在下面，横的接在右边
        const [head, ...rest] = ranked
        const down = rest.filter((item) => item.axis !== 'h')
        const along = rest.filter((item) => item.axis === 'h')
        const rows = 1 + down.length
        const cols = 1 + along.length
        // 逻辑坐标从角尖往外数（1 = 贴角），下角和右角再翻成真实的行/列号
        const at = (row: number, col: number) => ({
          gridRow: corner[0] === 't' ? row : rows + 1 - row,
          gridColumn: corner[1] === 'l' ? col : cols + 1 - col,
        })
        const cells = [
          { item: head, ...at(1, 1) },
          ...down.map((item, index) => ({ item, ...at(2 + index, 1) })),
          ...along.map((item, index) => ({ item, ...at(1, 2 + index) })),
        ]
        return (
          <div key={corner} className={`mgis-corner mgis-corner--${corner}`}
               style={{
                 gridTemplateRows: `repeat(${rows}, auto)`,
                 gridTemplateColumns: `repeat(${cols}, auto)`,
               }}>
            {cells.map((cell) => (
              <div key={cell.item.id} className="mgis-corner-cell"
                   style={{ gridRow: cell.gridRow, gridColumn: cell.gridColumn }}>
                {cell.item.node}
              </div>
            ))}
          </div>
        )
      })}
    </div>
  )
}
