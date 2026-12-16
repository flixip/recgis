/** 图例盒子：一个图层一份说明牌。
 *
 * 位置不归它管了——原来每份图例自己在服务里挑角（`legend.position`），现在统一由
 * 「界面偏好 → 图例区」定一个角，所有图例排进同一条角队列：加载两个图层就有两块，
 * 竖着摞在一起。服务那边只剩"叫什么、怎么排、写不写数值"。
 */
import type { Layer } from '../../contract/types'
import { Legend } from '../../view/legend/Legend'
import { GearIcon, XIcon } from '../../view/icons'

export function LegendBox({ layer, onEdit, onRemove, busy }: {
  layer: Layer
  /** 传入 = 允许编辑：点这份图例（或头里那颗小齿轮）打开对应服务的「可视化」页 */
  onEdit?: () => void
  /** 传入 = 头里多一个 ×：从图例区撤掉（关掉这个服务的 legend.visible） */
  onRemove?: () => void
  busy?: boolean
}) {
  const config = layer.service.legend
  if (!config) return null
  return (
    <div className={`mgis-legend-box${onEdit ? ' is-editable' : ''}`}
         role={onEdit ? 'button' : undefined}
         tabIndex={onEdit ? 0 : undefined}
         title={onEdit ? '编辑图例：打开这个服务的「可视化」页' : undefined}
         onClick={onEdit}
         onKeyDown={onEdit ? (event) => {
           if (event.target !== event.currentTarget) return
           if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onEdit() }
         } : undefined}>
      <div className="mgis-legend-head">
        <span className="mgis-legend-head-name">{config.title || layer.service.name}</span>
        <em>{layer.kind === 'vector'
          ? '矢量'
          : layer.service.source === 'external'
            ? '外部服务'
            : layer.spec?.render_helper === 'recommend' ? '服务端推荐' : '服务渲染'}</em>
        {(onEdit || onRemove) && (
          <span className="mgis-legend-acts">
            {onEdit && (
              <button type="button" className="mgis-legend-act mgis-legend-edit"
                      title="编辑图例：打开这个服务的「可视化」页" aria-label="编辑图例"
                      onClick={(event) => { event.stopPropagation(); onEdit() }}>
                <GearIcon size={12} />
              </button>
            )}
            {onRemove && (
              <button type="button" className="mgis-legend-act is-danger mgis-legend-remove"
                      disabled={busy}
                      title="从图例区撤掉（关掉这个服务的图例）" aria-label="从图例区撤掉"
                      onClick={(event) => { event.stopPropagation(); onRemove() }}>
                <XIcon size={11} />
              </button>
            )}
          </span>
        )}
      </div>
      {layer.kind === 'vector' ? (
        <>
          <div className="mgis-legend">
            <div className="mgis-legend-row">
              <i style={{ background: layer.color }} />
              <span>{layer.feature?.features.length ?? 0} 个要素</span>
            </div>
          </div>
          <div className="mgis-legend-meta">描边与填充同色 · 悬停看名称</div>
        </>
      ) : layer.service.source === 'external' ? (
        <div className="mgis-legend-meta">{layer.service.url}</div>
      ) : (
        <>
          {layer.spec && <Legend legend={layer.spec.legend} config={config} />}
          <div className="mgis-legend-meta">
            {layer.spec?.meta.bands} 波段 · {layer.spec?.meta.shape[1]}×{layer.spec?.meta.shape[0]}
            {(layer.spec?.meta.ovrs.length ?? 0) > 0 && ` · ovr ${layer.spec?.meta.ovrs.join('/')}`}
          </div>
        </>
      )}
    </div>
  )
}
