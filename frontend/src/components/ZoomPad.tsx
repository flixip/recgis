/** 缩放按钮：自己画的 +/−，不再用 Leaflet 自带的那个。
 *
 * 为什么不用 Leaflet 的：它只能活在自己那四个 corner 容器里（`leaflet-top leaflet-left`），
 * 跟我们的角队列是两套坐标系——同一角放两样东西就会重叠，关掉一样另一样也不会补位。
 * 自己画成普通组件，就能像图层管理器一样排在角队列里。
 */
import { MinusIcon, PlusIcon } from '../icons'

export function ZoomPad({ onZoom }: { onZoom: (delta: 1 | -1) => void }) {
  return (
    <div className="mgis-zoom" role="group" aria-label="缩放">
      <button title="放大" aria-label="放大" onClick={() => onZoom(1)}>
        <PlusIcon size={14} />
      </button>
      <button title="缩小" aria-label="缩小" onClick={() => onZoom(-1)}>
        <MinusIcon size={14} />
      </button>
    </div>
  )
}
