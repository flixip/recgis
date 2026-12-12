/** 图例：形态由 legend.kind 决定，不猜；排版由服务的图例配置决定。
 *
 * ramp  连续色带（colormap 名字 + rescale 范围）
 * blocks 分级（颜色 + 断点）
 * entries 唯一值（值 + 颜色）；文件自带色板时服务端会把色板条目带下来
 *
 * 三个排版开关来自服务（见 types.ts 的 LegendConfigDto）：
 * direction 横向/纵向、columns 列数（1–3）、numbers 要不要把数值写出来。
 */
import type { CSSProperties } from 'react'
import { legendAxis, legendCount } from '../../domain/legendLayout'
import type { LegendConfigDto, LegendDto } from '../../contract/types'

const RAMP_FALLBACK = ['#f7fbff', '#c6dbef', '#6baed6', '#2171b5', '#08306b']

/** 数字怎么写成图例上的字：和 RenderEditor 的 fmt 同一套（改一处得改两处，别分叉） */
const num = (value: number): string => {
  const text = Math.abs(value) >= 1000 ? value.toFixed(1) : value.toPrecision(4)
  return String(Number(text))
}

function cssColors(legend: LegendDto): string[] {
  if (legend.colors?.length) return legend.colors
  return RAMP_FALLBACK
}

/** 分级段名：labels 是数组；不是数组（唯一值的 dict）就当没有 */
function listLabels(legend: LegendDto): (string | number)[] {
  return Array.isArray(legend.labels) ? legend.labels : []
}

/** 网格：横向数排（往下铺满 N 排再开下一列），纵向数列（N 条竖列） */
function gridStyle(config: LegendConfigDto): CSSProperties {
  const count = legendCount(config)
  if (legendAxis(config) === 'rows') {
    return {
      display: 'grid',
      gridTemplateRows: `repeat(${count}, auto)`,
      gridAutoFlow: 'column',
      columnGap: 8,
      rowGap: 2,
    }
  }
  return {
    display: 'grid',
    gridTemplateColumns: `repeat(${count}, minmax(0, 1fr))`,
    columnGap: 8,
    rowGap: 2,
  }
}

export function Legend({ legend, config }: { legend: LegendDto; config: LegendConfigDto }) {
  if (legend.kind === 'none') {
    return <div className="mgis-legend mgis-legend--none">暂无图例（RGB 不成图例）</div>
  }

  if (legend.kind === 'ramp') {
    const colors = cssColors(legend)
    const angle = config.direction === 'vertical' ? '180deg' : '90deg'
    const [low, high] = legend.rescale ? legend.rescale.split(':') : ['', '']
    return (
      <div className="mgis-legend">
        <div className="mgis-legend-bar"
             style={{ background: `linear-gradient(${angle}, ${colors.join(', ')})` }} />
        <div className="mgis-legend-scale">
          {config.numbers && <span>{low}</span>}
          <span className="mgis-legend-name">{legend.colormap ?? ''}</span>
          {config.numbers && <span>{high}</span>}
        </div>
      </div>
    )
  }

  if (legend.kind === 'blocks') {
    const colors = cssColors(legend)
    const labels = listLabels(legend)
    const breaks = legend.breaks ?? []
    const textOf = (index: number): string => {
      const alias = String(labels[index] ?? '')
      if (alias) return alias
      const low = breaks[index]
      const high = breaks[index + 1]
      return low !== undefined && high !== undefined
        ? `${num(low)}–${num(high)}`
        : `第 ${index + 1} 档`
    }
    return (
      <div className="mgis-legend" style={gridStyle(config)}>
        {colors.map((color, index) => (
          <div className="mgis-legend-row" key={`${color}-${index}`}>
            <i style={{ background: color }} />
            {config.numbers && <span>{textOf(index)}</span>}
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
    <div className="mgis-legend mgis-legend-entries" style={gridStyle(config)}>
      {entries.slice(0, 32).map((entry) => (
        <div className="mgis-legend-chip" key={entry.value} title={`值 ${entry.value}`}>
          <i style={{ background: entry.color }} />
          {config.numbers && <span>{entry.label || entry.value}</span>}
        </div>
      ))}
    </div>
  )
}
