/** 矢量服务的「可视化」页：主位是点/线/面符号化，图例收在底下的折叠块里。
 *
 * 矢量本质就是点线面的可视化，所以服务详情和功能区「符号化」页签共用同一套字段；
 * 图例只是“这份样式怎么解释给人看”的附属项，不该占主位。
 * 和栅格那边保持同一套手感：改完点应用，不合法的写法由服务端 422 原文贴回来。
 */
import { useState } from 'react'
import type { LegendConfigDto, LegendDto, MapDimension, VectorStyle } from '../../contract/types'
import { defaultVectorStyle } from '../../domain/vectorStyle'
import { LineStyleFields, PointStyleFields, PolygonStyleFields } from '../VectorStyleFields'
import { LegendFields } from '../legend/LegendFields'

interface Props {
  /** 服务里存着的符号化；没存过就用默认样式打底 */
  style: VectorStyle | null
  legend: LegendConfigDto
  /** 图例名空着时用它，跟图上那块真图例一致 */
  serviceName: string
  saving: boolean
  error: string | null
  /** 地图维度：二维地图里线符号的「3D 突起线」置灰 */
  dimension?: MapDimension
  onSave: (style: VectorStyle, legend: LegendConfigDto) => void
}

const VECTOR_DEFAULT_COLOR = '#17a06d'

export function VectorVisualForm({
  style, legend, serviceName, saving, error, dimension, onSave,
}: Props) {
  const baseline = style ?? defaultVectorStyle(VECTOR_DEFAULT_COLOR)
  const [draftStyle, setDraftStyle] = useState<VectorStyle>(baseline)
  const [draftLegend, setDraftLegend] = useState<LegendConfigDto>(legend)

  const reset = () => {
    setDraftStyle(baseline)
    setDraftLegend(legend)
  }

  const preview: LegendDto = {
    kind: 'blocks', colors: [draftStyle.line.color], labels: ['要素'],
  }

  return (
    <div className="mgis-render mgis-vec-vis">
      <div className="mgis-vec-vis-head">
        <b>符号化</b>
        <span>点 / 线 / 面样式保存到服务后，以后入图和分享页都按这一套画</span>
      </div>

      <div className="mgis-vec-style-grid">
        <section className="mgis-vec-style-card">
          <header>
            <i style={{ background: draftStyle.point.fill, borderColor: draftStyle.point.color }} />
            点符号
          </header>
          <PointStyleFields style={draftStyle} onChange={setDraftStyle} disabled={saving} />
        </section>
        <section className="mgis-vec-style-card">
          <header>
            <i style={{ background: draftStyle.line.color }} />
            线符号
          </header>
          <LineStyleFields style={draftStyle} onChange={setDraftStyle} disabled={saving}
                           dimension={dimension} />
        </section>
        <section className="mgis-vec-style-card">
          <header>
            <i style={{ background: draftStyle.polygon.fill, borderColor: draftStyle.polygon.color }} />
            面符号
          </header>
          <PolygonStyleFields style={draftStyle} onChange={setDraftStyle} disabled={saving} />
        </section>
      </div>

      <details className="mgis-vec-legend">
        <summary>
          图例设置
          <em>排布 / 列数 / 数值 — 次要项，按需展开</em>
        </summary>
        <div className="mgis-vec-legend-body">
          <LegendFields legend={draftLegend} kind="entries" fallbackTitle={serviceName}
                        preview={preview} onChange={setDraftLegend} />
        </div>
      </details>

      {error && <div className="mgis-render-error">{error}</div>}

      <div className="mgis-render-foot">
        <span className="mgis-render-hint">符号化与图例都是展示参数：不改数据、不升 rev</span>
        <span className="mgis-spacer" />
        <button className="mgis-btn mgis-btn-sm" onClick={reset} disabled={saving}
                title="丢掉表单上的改动，回到服务当前存着的那一份">
          还原
        </button>
        <button className="mgis-btn mgis-btn-primary mgis-btn-sm"
                disabled={saving}
                title="把符号化与图例写回服务"
                onClick={() => onSave(draftStyle, draftLegend)}>
          {saving ? '应用中…' : '应用'}
        </button>
      </div>
    </div>
  )
}