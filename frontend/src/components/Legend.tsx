/** 图例：形态由 legend.kind 决定，不猜。
 *
 * ramp  连续色带（colormap 名字 + rescale 范围）
 * blocks 分级（颜色 + 断点）
 * entries 唯一值（值 + 颜色）；文件自带色板时服务端会把色板条目带下来
 */
import type { LegendDto } from '../types'

const RAMP_FALLBACK = ['#f7fbff', '#c6dbef', '#6baed6', '#2171b5', '#08306b']

function cssColors(legend: LegendDto): string[] {
  if (legend.colors?.length) return legend.colors
  return RAMP_FALLBACK
}

function formatSpan(legend: LegendDto): string {
  return legend.rescale ? legend.rescale.replace(':', ' – ') : ''
}

export function Legend({ legend }: { legend: LegendDto }) {
  if (legend.kind === 'none') {
    return <div className="mgis-legend mgis-legend--none">暂无图例（RGB 不成图例）</div>
  }

  if (legend.kind === 'ramp') {
    const colors = cssColors(legend)
    return (
      <div className="mgis-legend">
        <div className="mgis-legend-bar"
             style={{ background: `linear-gradient(90deg, ${colors.join(', ')})` }} />
        <div className="mgis-legend-scale">
          <span>{legend.rescale?.split(':')[0] ?? ''}</span>
          <span className="mgis-legend-name">{legend.colormap ?? ''}</span>
          <span>{legend.rescale?.split(':')[1] ?? ''}</span>
        </div>
      </div>
    )
  }

  if (legend.kind === 'blocks') {
    const colors = cssColors(legend)
    const labels = legend.labels ?? []
    return (
      <div className="mgis-legend">
        {colors.map((color, index) => (
          <div className="mgis-legend-row" key={`${color}-${index}`}>
            <i style={{ background: color }} />
            <span>{String(labels[index] ?? `第 ${index + 1} 档`)}</span>
          </div>
        ))}
      </div>
    )
  }

  const entries = legend.entries ?? []
  if (!entries.length) {
    return <div className="mgis-legend mgis-legend--none">图例：文件自带色板（服务端未导出条目）</div>
  }
  return (
    <div className="mgis-legend mgis-legend-entries">
      {entries.slice(0, 32).map((entry) => (
        <div className="mgis-legend-chip" key={entry.value} title={`值 ${entry.value}`}>
          <i style={{ background: entry.color }} />
          <span>{entry.value}</span>
        </div>
      ))}
    </div>
  )
}
