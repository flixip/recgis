/** 「添加图例」浮层：图例区空着时点 + 打开的那一屏。
 *
 * 图例区（分享页那个图例窗口）里摆的是「哪些图层的图例」——图例开关本身是服务上的
 * `legend.visible`（和渲染参数一起存在可视化页），所以这里只做一件事：把当前图层逐层
 * 列出来，点谁就把谁的 `legend.visible` 打开。已经在图例区里的、图层本身被隐藏的
 * （隐藏图层的图例不会显示）都置灰，不让人点了没反应。
 */
import type { Layer } from '../../contract/types'
import { RasterIcon, VectorIcon } from '../../view/icons'
import { Modal } from '../Modal'

function kindLabel(layer: Layer): string {
  if (layer.kind === 'vector') return '矢量'
  if (layer.service.kind === 'mosaic') return '镶嵌栅格'
  if (layer.service.source === 'external') return '外部服务'
  return '栅格'
}

export function LegendAddDialog(props: {
  layers: Layer[]
  /** 正在提交的那一层（发请求时置灰整行） */
  busyId?: string | null
  onPick: (layer: Layer) => void
  onClose: () => void
}) {
  return (
    <Modal title="添加图例" subtitle="从当前图层里选一个服务，把它的图例摆进图例区" width={440}
           onClose={props.onClose}>
      <div className="mgis-layerpick">
        {props.layers.length === 0 && (
          <div className="mgis-tool-empty">图上还没有图层：先把数据加到地图上，再回来加图例</div>
        )}
        {props.layers.map((layer) => {
          const inArea = !!layer.service.legend?.visible
          const hidden = !layer.visible
          const why = inArea ? '已经摆在图例区里了'
            : hidden ? '图层是关掉的：先在图层面板把它打开，图例才显示'
              : `把「${layer.service.name}」的图例加进图例区`
          return (
            <button key={layer.id} type="button"
                    className={`mgis-layerpick-row${inArea ? ' is-on' : ''}`}
                    disabled={inArea || hidden || props.busyId === layer.id}
                    title={why}
                    onClick={() => props.onPick(layer)}>
              <span className="mgis-layerpick-glyph" style={{ color: layer.color }}>
                {layer.kind === 'vector' ? <VectorIcon size={14} /> : <RasterIcon size={14} />}
              </span>
              <span className="mgis-layerpick-main">
                <b>{layer.service.name}</b>
                <em>{kindLabel(layer)}</em>
              </span>
              <span className="mgis-layerpick-tag">
                {props.busyId === layer.id ? '正在添加…'
                  : inArea ? '已在图例区'
                    : hidden ? '图层已隐藏' : '添加图例'}
              </span>
            </button>
          )
        })}
      </div>
      <div className="mgis-layerpick-foot">
        图例的名字、排布、数值在「可视化」页的图例栏里改；这里只管加不加进图例区。
      </div>
    </Modal>
  )
}