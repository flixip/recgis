/** 图表渲染：只画，不算。
 *
 * 数据来自 /api/table/chart（服务端 pandas 聚合好的类目 + 系列），
 * 这里不碰表、不 groupby——前端只负责把数字画成形状。
 *
 * 为什么是手写 SVG 而不是引图表库：这东西要进只读页和大屏，体积和样式都得可控；
 * 库的默认主题跟 mgis 的变量体系对不上，改到"不打架"比自己画还费事。
 * 目前只画四种：竖柱、横条、折线、饼。够用，不够再加。
 *
 * 颜色全部走 CSS 变量（--mgis-chart-1..6），暗色主题下自动换一套。
 */
import type { ChartDataDto } from '../../contract/types'

const W = 320
const H = 180
const PAD = { left: 10, right: 10, top: 12, bottom: 26 }
const COLORS = ['var(--mgis-chart-1)', 'var(--mgis-chart-2)', 'var(--mgis-chart-3)',
  'var(--mgis-chart-4)', 'var(--mgis-chart-5)', 'var(--mgis-chart-6)']

/** 顶部留一点余量：柱子顶到框线会显得很挤 */
function ceiling(max: number): number {
  if (!Number.isFinite(max) || max <= 0) return 1
  const step = 10 ** Math.floor(Math.log10(max))
  return Math.ceil(max / step) * step
}

function clip(text: string, limit: number): string {
  return text.length <= limit ? text : text.slice(0, limit - 1) + '…'
}

/** 每类目的总量：多系列堆叠时用来算高度，单系列就是它自己 */
function totals(data: ChartDataDto): number[] {
  return data.categories.map((_, index) =>
    data.series.reduce((sum, item) => sum + (item.values[index] ?? 0), 0))
}

function Cartesian({ data }: { data: ChartDataDto }) {
  const innerW = W - PAD.left - PAD.right
  const innerH = H - PAD.top - PAD.bottom
  const base = PAD.top + innerH
  const count = data.categories.length
  const sums = totals(data)
  const top = ceiling(Math.max(...sums, 0))

  // 网格线：只要三条（0 / 中 / 顶），再多就是噪声
  const ticks = [0, 0.5, 1].map((part) => ({
    y: base - innerH * part,
    label: Math.round(top * part).toLocaleString('zh-CN'),
  }))

  if (data.kind === 'line') {
    const step = count > 1 ? innerW / (count - 1) : 0
    const points = data.series.map((item, index) => {
      const path = item.values.map((value, at) => {
        const x = PAD.left + step * at
        const y = base - (innerH * value) / top
        return `${at === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`
      }).join(' ')
      return { path, color: COLORS[index % COLORS.length], name: item.name }
    })
    return (
      <>
        {ticks.map((tick) => (
          <g key={tick.y}>
            <line className="mgis-chart-grid" x1={PAD.left} x2={W - PAD.right} y1={tick.y} y2={tick.y} />
            <text className="mgis-chart-tick" x={PAD.left - 2} y={tick.y - 2}>{tick.label}</text>
          </g>
        ))}
        {points.map((line) => (
          <path key={line.name} className="mgis-chart-line" d={line.path}
                style={{ stroke: line.color }} />
        ))}
        {data.categories.map((name, at) => (
          <text key={name} className="mgis-chart-label" x={PAD.left + step * at}
                y={base + 12} textAnchor="middle">{clip(name, 5)}</text>
        ))}
      </>
    )
  }

  // 竖柱：多系列时堆叠（城市里很少有 3 个以上系列，堆叠比分组省地方）
  const slot = innerW / Math.max(count, 1)
  const barW = Math.min(slot * 0.62, 34)
  // 一格能放几个字，就截几个字：8 个类目时一格只有 37px，
  // 再按 4 字写就会互相压住，看起来像一排噪点
  const perLabel = Math.max(2, Math.floor(slot / 11))
  return (
    <>
      {ticks.map((tick) => (
        <g key={tick.y}>
          <line className="mgis-chart-grid" x1={PAD.left} x2={W - PAD.right} y1={tick.y} y2={tick.y} />
          <text className="mgis-chart-tick" x={PAD.left - 2} y={tick.y - 2}>{tick.label}</text>
        </g>
      ))}
      {data.categories.map((name, at) => {
        const center = PAD.left + slot * at + slot / 2
        let cursor = 0
        return (
          <g key={name}>
            <title>{`${name}：${sums[at]}`}</title>
            {data.series.map((item, index) => {
              const value = item.values[at] ?? 0
              const height = (innerH * value) / top
              const y = base - height - cursor
              cursor += height
              return (
                <rect key={item.name} className="mgis-chart-bar"
                      x={center - barW / 2} y={y} width={barW} height={Math.max(height, 0)}
                      rx={1.5} style={{ fill: COLORS[index % COLORS.length] }} />
              )
            })}
            {(count <= 10 || at % Math.ceil(count / 10) === 0) && (
              <text className="mgis-chart-label" x={center} y={base + 12}
                    textAnchor="middle">{clip(name, perLabel)}</text>
            )}
          </g>
        )
      })}
    </>
  )
}

/** 横条：中文类目名长，横着排比竖着挤着读得清 */
function HorizontalBars({ data }: { data: ChartDataDto }) {
  const labelW = 46
  const innerW = W - PAD.left - PAD.right - labelW
  // 条只吃 82%：右边要留出"26,509"这种五六位数的位置，
  // 不然最长的条会把数字顶出 viewBox，卡片里看就是被切掉半截
  const barMax = innerW * 0.82
  const rowH = Math.min(22, (H - 16) / Math.max(data.categories.length, 1))
  const sums = totals(data)
  const top = ceiling(Math.max(...sums, 0))

  return (
    <>
      {data.categories.map((name, at) => {
        const y = 10 + at * rowH
        const width = (barMax * (sums[at] ?? 0)) / top
        return (
          <g key={name}>
            <title>{`${name}：${sums[at]}`}</title>
            <text className="mgis-chart-label" x={PAD.left} y={y + rowH * 0.62}>{clip(name, 5)}</text>
            <rect className="mgis-chart-bar" x={PAD.left + labelW} y={y + 2}
                  width={Math.max(width, 1)} height={Math.max(rowH * 0.56, 4)} rx={2}
                  style={{ fill: COLORS[0] }} />
            <text className="mgis-chart-tick"
                  x={Math.min(PAD.left + labelW + width + 3, W - PAD.right - 34)}
                  y={y + rowH * 0.62}>{(sums[at] ?? 0).toLocaleString('zh-CN')}</text>
          </g>
        )
      })}
    </>
  )
}

/** 饼：只用第一条系列；每块一个 title，鼠标停上去能看到数和占比 */
function Pie({ data }: { data: ChartDataDto }) {
  const values = data.series[0]?.values ?? []
  const sum = values.reduce((total, value) => total + value, 0)
  if (sum <= 0) return <text className="mgis-chart-label" x={W / 2} y={H / 2} textAnchor="middle">数值全是 0</text>

  const cx = W * 0.34
  const cy = H / 2
  const r = Math.min(H / 2 - 12, W * 0.28)
  let angle = -Math.PI / 2
  const slices = values.map((value, index) => {
    const part = (value / sum) * Math.PI * 2
    const start = angle
    angle += part
    const end = angle
    const large = part > Math.PI ? 1 : 0
    const x1 = cx + r * Math.cos(start)
    const y1 = cy + r * Math.sin(start)
    const x2 = cx + r * Math.cos(end)
    const y2 = cy + r * Math.sin(end)
    const d = values.length === 1
      ? `M${cx - r},${cy} a${r},${r} 0 1,1 ${r * 2},0 a${r},${r} 0 1,1 ${-r * 2},0`
      : `M${cx},${cy} L${x1.toFixed(1)},${y1.toFixed(1)} A${r},${r} 0 ${large},1 ${x2.toFixed(1)},${y2.toFixed(1)} Z`
    return { d, value, color: COLORS[index % COLORS.length] }
  })

  return (
    <>
      {slices.map((slice, index) => (
        <path key={index} className="mgis-chart-slice" d={slice.d}
              style={{ fill: slice.color }}>
          <title>{`${data.categories[index]}：${slice.value}（${((slice.value / sum) * 100).toFixed(1)}%）`}</title>
        </path>
      ))}
      {data.categories.slice(0, 6).map((name, index) => (
        <g key={name}>
          <rect x={W * 0.62} y={16 + index * 15} width={7} height={7} rx={1.5}
                style={{ fill: COLORS[index % COLORS.length] }} />
          <text className="mgis-chart-label" x={W * 0.62 + 11} y={16 + index * 15 + 6.5}>
            {clip(name, 7)}
          </text>
        </g>
      ))}
    </>
  )
}

export function ChartView({ data, className }: { data: ChartDataDto; className?: string }) {
  const body = data.kind === 'pie'
    ? <Pie data={data} />
    : data.kind === 'hbar'
      ? <HorizontalBars data={data} />
      : <Cartesian data={data} />

  return (
    <svg className={`mgis-chart ${className ?? ''}`} viewBox={`0 0 ${W} ${H}`}
         preserveAspectRatio="xMidYMid meet" role="img"
         aria-label={`${data.by} 的图`}>
      {body}
    </svg>
  )
}
