/** 目录控件的地图把手：角上的一个小方块，点开 / 收起目录。
 *
 * 为什么不在导航栏：目录是"地图上的控件"，和缩放、图层管理器、图例一样按角落排；
 * 摆哪个角还能决定侧栏从哪一侧推出来（见 prefs.catalogCorner）。
 */
import { FolderIcon } from '../view/icons'

export function CatalogButton({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  const label = open ? '收起目录' : '打开目录'
  return (
    <button className={`mgis-catalog-btn${open ? ' is-on' : ''}`}
            title={label} aria-label={label} aria-pressed={open} onClick={onToggle}>
      <FolderIcon />
    </button>
  )
}
