/** 图例栈：把"要显示图例的图层"按各自配置的位置摆到四个角上。
 *
 * 以前是"只给最上面/选中的那层画一个图例"——那是临时做法；现在图例是服务自己的
 * 展示参数（见 types.ts: LegendConfigDto），开着就该出现在图上，位置也由它说。
 * 同一个角有多份就竖着摞，顺序按叠放顺序（下层的图例在上）。
 */
import type { Layer } from '../types'
import { Legend } from './Legend'

const POSITIONS = ['top-left', 'top-right', 'bottom-left', 'bottom-right'] as const

const CORNER_CLASS = {
  'top-left': 'tl',
  'top-right': 'tr',
  'bottom-left': 'bl',
  'bottom-right': 'br',
} as const

export function LegendStack({ layers }: { layers: Layer[] }) {
  const shown = layers.filter((layer) => layer.visible && layer.service.legend?.visible)

  return (
    <>
      {POSITIONS.map((position) => {
        const group = shown.filter((layer) => layer.service.legend.position === position)
        if (!group.length) return null
        return (
          <div key={position} className={`mgis-legend-stack mgis-legend-stack--${CORNER_CLASS[position]}`}>
            {group.map((layer) => {
              const config = layer.service.legend
              return (
                <div className="mgis-legend-box" key={layer.id}>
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
            })}
          </div>
        )
      })}
    </>
  )
}
