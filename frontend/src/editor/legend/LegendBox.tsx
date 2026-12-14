/** 图例盒子：一个图层一份说明牌。
 *
 * 位置不归它管了——原来每份图例自己在服务里挑角（`legend.position`），现在统一由
 * 「界面偏好 → 图例区」定一个角，所有图例排进同一条角队列：加载两个图层就有两块，
 * 竖着摞在一起。服务那边只剩"叫什么、怎么排、写不写数值"。
 */
import type { Layer } from '../../contract/types'
import { Legend } from '../../view/legend/Legend'

export function LegendBox({ layer }: { layer: Layer }) {
  const config = layer.service.legend
  if (!config) return null
  return (
    <div className="mgis-legend-box">
      <div className="mgis-legend-head">
        {config.title || layer.service.name}
        <em>{layer.kind === 'vector'
          ? '矢量'
          : layer.service.source === 'external'
            ? '外部服务'
            : layer.spec?.render_helper === 'recommend' ? '服务端推荐' : '服务渲染'}</em>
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
