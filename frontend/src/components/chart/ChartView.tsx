/** 图表渲染：只画，不算。
 *
 * 数据来自 /api/table/chart（服务端 pandas 聚合好的类目 + 系列），
 * 这里不碰表、不 groupby——前端只负责把数字画成形状。
 *
 * 为什么是手写 SVG 而不是引图表库：这东西要进只读页和大屏，体积和样式都得可控；
 * 库的默认主题跟 mgis 的变量体系对不上，改到"不打架"比自己画还费事。
 * 目前只画四种：竖柱、横条、折线、饼。够用，不够再加。
 *
 * 坐标系跟着容器走，不用固定 viewBox：固定 320×180 再等比缩放，在 176 宽的
 * 展示区里字会被缩到 4px 多，看着是一团灰的糊字。现在量出真实宽度当 viewBox，
 * 图上每个 px 等于屏幕一个 px，字号写多少就是多少，缩放不再碰字。
 *
 * 颜色全部走 CSS 变量（--mgis-chart-1..6），暗色主题下自动换一套。
 */
import { useEffect, useRef, useState } from 'react'
import type { ChartDataDto } from '../../contract/types'

const COLORS = [
  'var(--mgis-chart-1)', 'var(--mgis-chart-2)', 'var(--mgis-chart-3)',
  'var(--mgis-chart-4)', 'var(--mgis-chart-5)', 'var(--mgis-chart-6)',
  'var(--mgis-chart-7)', 'var(--mgis-chart-8)', 'var(--mgis-chart-9)',
  'var(--mgis-chart-10)', 'var(--mgis-chart-11)', 'var(--mgis-chart-12)',
]

/** 第 n 块的颜色：十二色够一张饼摊开用了；再多就回到开头，
 *  但至少不会出现"两块同色紧挨着"那种一眼看不下去的情况 */
function colorAt(index: number): string {
  return COLORS[index % COLORS.length]
}

/** 内容框：左边留给刻度数字，下边留给类目名 */
const PAD = { left: 34, right: 10, top: 12, bottom: 22 }
const LABEL_FS = 10.5
const TICK_FS = 10
/** 一个类目名要占多宽才不至于和隔壁打架（4 个汉字 + 一点空隙） */
const LABEL_ROOM = 46

/** 量容器宽度。首帧还没量到时按 320 估一版，量到就换成真的 */
function useWidth() {
  const ref = useRef<HTMLDivElement | null>(null)
  const [width, setWidth] = useState(0)
  useEffect(() => {
    const host = ref.current
    if (!host) return
    const read = () => {
      const next = Math.round(host.getBoundingClientRect().width)
      setWidth((was) => (Math.abs(was - next) > 1 ? next : was))
    }
    read()
    const observer = new ResizeObserver(read)
    observer.observe(host)
    return () => observer.disconnect()
  }, [])
  return { ref, width }
}

/** 高度由"容器宽 ÷ 宽高比"算出来：宽度是展示区给的，作者只能定多高。
 *  上下夹一道——太扁柱子和类目名会叠在一起，太竖一张图吃掉半屏。 */
function heightFor(width: number, aspect: number): number {
  const ratio = Number.isFinite(aspect) && aspect > 0 ? aspect : 4 / 3
  return Math.max(110, Math.min(360, Math.round(width / ratio)))
}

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

interface BodyProps {
  data: ChartDataDto
  w: number
  h: number
}

function Cartesian({ data, w, h }: BodyProps) {
  const innerW = Math.max(w - PAD.left - PAD.right, 10)
  const innerH = Math.max(h - PAD.top - PAD.bottom, 10)
  const base = PAD.top + innerH
  const count = data.categories.length
  const sums = totals(data)
  const top = ceiling(Math.max(...sums, 0))

  // 网格线：只要三条（0 / 中 / 顶），再多就是噪声
  const ticks = [0, 0.5, 1].map((part) => ({
    y: base - innerH * part,
    label: Math.round(top * part).toLocaleString('zh-CN'),
  }))
  const grid = ticks.map((tick) => (
    <g key={tick.y}>
      <line className="mgis-chart-grid" x1={PAD.left} x2={w - PAD.right} y1={tick.y} y2={tick.y} />
      <text className="mgis-chart-tick" x={PAD.left - 6} y={tick.y + 3}
            textAnchor="end" fontSize={TICK_FS}>{tick.label}</text>
    </g>
  ))

  if (data.kind === 'line') {
    const step = count > 1 ? innerW / (count - 1) : 0
    const points = data.series.map((item, index) => {
      const coords = item.values.map((value, at) => ({
        x: PAD.left + step * at,
        y: base - (innerH * value) / top,
        value,
      }))
      const path = coords
        .map((one, at) => `${at === 0 ? 'M' : 'L'}${one.x.toFixed(1)},${one.y.toFixed(1)}`)
        .join(' ')
      return { path, coords, color: colorAt(index), name: item.name }
    })
    const every = Math.max(1, Math.ceil(count / Math.max(2, Math.floor(innerW / LABEL_ROOM))))
    return (
      <>
        {grid}
        {points.map((line) => (
          <g key={line.name}>
            <path className="mgis-chart-line" d={line.path} style={{ stroke: line.color }} />
            {/* 折线要有"点"：只有一条线的时候，读者说不清某个城市到底落在哪儿，
                也悬停不到。点单独成组，指上去会亮起来 */}
            {line.coords.map((one, at) => (
              <circle key={at} className="mgis-chart-dot" cx={one.x} cy={one.y} r={2.6}
                      style={{ fill: line.color }}>
                <title>{`${data.categories[at]}：${one.value}`}</title>
              </circle>
            ))}
          </g>
        ))}
        {data.categories.map((name, at) => (at % every === 0 ? (
          <text key={name} className="mgis-chart-label" x={PAD.left + step * at}
                y={base + 14} textAnchor="middle" fontSize={LABEL_FS}>
            {clip(name, Math.max(2, Math.floor((step * every) / 11)))}
          </text>
        ) : null))}
      </>
    )
  }

  // 竖柱：多系列时堆叠（城市里很少有 3 个以上系列，堆叠比分组省地方）
  const slot = innerW / Math.max(count, 1)
  const barW = Math.max(3, Math.min(slot * 0.66, 46))
  // 一格放不下一个类目名就别硬塞：隔几个才标一个，字不打架才读得出是什么
  const every = Math.max(1, Math.ceil(count / Math.max(2, Math.floor(innerW / LABEL_ROOM))))
  const roomChars = Math.max(2, Math.floor((slot * every - 2) / 11))
  return (
    <>
      {grid}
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
                      rx={1.5} style={{ fill: colorAt(index) }} />
              )
            })}
            {at % every === 0 && (
              <text className="mgis-chart-label" x={center} y={base + 14}
                    textAnchor="middle" fontSize={LABEL_FS}>{clip(name, roomChars)}</text>
            )}
          </g>
        )
      })}
    </>
  )
}

/** 横条：中文类目名长，横着排比竖着挤着读得清 */
function HorizontalBars({ data, w, h }: BodyProps) {
  const labelW = w < 240 ? 38 : 54
  const innerW = Math.max(w - PAD.right - labelW, 10)
  // 条只吃 82%：右边要留出"26,509"这种五六位数的位置，
  // 不然最长的条会把数字顶出画幅，卡片里看就是被切掉半截
  const barMax = innerW * 0.8
  const count = Math.max(data.categories.length, 1)
  const rowH = Math.min(26, (h - 8) / count)
  const barH = Math.max(rowH * 0.54, 4)
  const fs = Math.min(LABEL_FS, Math.max(9, rowH * 0.76))
  const sums = totals(data)
  const top = ceiling(Math.max(...sums, 0))

  return (
    <>
      {data.categories.map((name, at) => {
        const y = 4 + at * rowH
        const width = (barMax * (sums[at] ?? 0)) / top
        return (
          <g key={name}>
            <title>{`${name}：${sums[at]}`}</title>
            <text className="mgis-chart-label" x={2} y={y + rowH * 0.5 + fs * 0.36}
                  fontSize={fs}>{clip(name, w < 240 ? 3 : 5)}</text>
            <rect className="mgis-chart-bar" x={labelW} y={y + (rowH - barH) / 2}
                  width={Math.max(width, 1)} height={barH} rx={2}
                  style={{ fill: COLORS[0] }} />
            <text className="mgis-chart-tick" fontSize={fs}
                  x={Math.min(labelW + width + 4, w - PAD.right - 28)}
                  y={y + rowH * 0.5 + fs * 0.36}>{(sums[at] ?? 0).toLocaleString('zh-CN')}</text>
          </g>
        )
      })}
    </>
  )
}

/** 饼 / 环形：只用第一条系列。
 *
 * 观感照 Chart.js 那一套，不是随手画个圆：
 *   - **不描边**。一块饼的外圈如果被 stroke 描一圈，那就是一个环形的黑框——
 *     块与块之间的缝是需要的，环绕整张饼的一圈边框是难看的。分开靠颜色本身，
 *     选中才描一道白边。
 *   - 悬停时这块**沿自己的角平分线往外挪**（不是原地放大）。
 *   - 图例把块**全部列出来**（放不下就把尾巴合成"+N 项"）。
 *   - 占比够大的块，直接把百分比写在块上：小屏没有悬停的机会。
 *   - donut 的时候中间空出来放合计——一张"份额"图，总数是读者第一个想知道的数。
 */
function Pie({ data, w, h, donut }: BodyProps & { donut?: boolean }) {
  const values = data.series[0]?.values ?? []
  const sum = values.reduce((total, value) => total + value, 0)
  if (sum <= 0) {
    return (
      <text className="mgis-chart-label" x={w / 2} y={h / 2} textAnchor="middle" fontSize={LABEL_FS}>
        数值全是 0
      </text>
    )
  }

  // 饼占左边一块见方，右边留给图例。小卡里 54% / 46% 是最不挤的分法
  const box = Math.max(40, Math.min(w * 0.54, h - 4))
  const r = box / 2
  const cx = r + 2
  const cy = h / 2
  const r0 = donut ? r * 0.58 : 0

  let angle = -Math.PI / 2
  const slices = values.map((value, index) => {
    const part = (value / sum) * Math.PI * 2
    const start = angle
    angle += part
    const end = angle
    const large = part > Math.PI ? 1 : 0
    const at = (radius: number, a: number) =>
      `${(cx + radius * Math.cos(a)).toFixed(1)},${(cy + radius * Math.sin(a)).toFixed(1)}`

    let d: string
    if (values.length === 1) {
      // 一整圈：弧不能首尾同点（大弧判定会退化），用两段半弧拼
      d = donut
        ? `M${cx - r},${cy} a${r},${r} 0 1,1 ${r * 2},0 a${r},${r} 0 1,1 ${-r * 2},0 `
          + `M${cx - r0},${cy} a${r0},${r0} 0 1,0 ${r0 * 2},0 a${r0},${r0} 0 1,0 ${-r0 * 2},0`
        : `M${cx - r},${cy} a${r},${r} 0 1,1 ${r * 2},0 a${r},${r} 0 1,1 ${-r * 2},0`
    } else if (donut) {
      d = `M${at(r, start)} A${r},${r} 0 ${large},1 ${at(r, end)} `
        + `L${at(r0, end)} A${r0},${r0} 0 ${large},0 ${at(r0, start)} Z`
    } else {
      d = `M${cx},${cy} L${at(r, start)} A${r},${r} 0 ${large},1 ${at(r, end)} Z`
    }

    // 悬停往哪挪：沿角平分线，四个像素——挪出边界才看得出来是哪一块
    const mid = (start + end) / 2
    const out = 4
    return {
      d, value, share: value / sum,
      mid, color: colorAt(index),
      dx: Math.cos(mid) * out, dy: Math.sin(mid) * out,
      // 百分比写在哪：环形的字要贴中间那条"带子"上，不能还按实心饼的位置放
      labelR: donut ? (r + r0) / 2 : r * 0.62,
      // 环形的块窄，字容易压到内外边：带子够厚才写
      room: donut ? (r - r0) > 16 : r > 34,
    }
  })

  // 图例：一行一项，行距固定 12.5，能放几行就列几项；尾巴合成"+N 项"
  const legendAt = cx + r + 9
  const legendW = Math.max(w - legendAt - 2, 24)
  const gap = 12.5
  const rows = Math.max(2, Math.floor((h - 4) / gap))
  const listed = data.categories.length <= rows
    ? data.categories.length
    : Math.max(1, rows - 1)          // 留一行给"+N 项"
  const nameChars = Math.max(2, Math.floor((legendW - 11) / 10.5))
  const hidden = data.categories.length - listed

  const total = Math.round(sum).toLocaleString('zh-CN')
  const totalFs = Math.max(9, Math.min(15, r0 * 0.42))

  return (
    <>
      {slices.map((slice, index) => (
        <path key={index} className="mgis-chart-slice" d={slice.d}
              style={{
                fill: slice.color,
                ['--mgis-dx' as string]: `${slice.dx.toFixed(1)}px`,
                ['--mgis-dy' as string]: `${slice.dy.toFixed(1)}px`,
              }}>
          <title>{`${data.categories[index]}：${slice.value}（${(slice.share * 100).toFixed(1)}%）`}</title>
        </path>
      ))}
      {/* 块上的百分比：只给放得下字的块，太小的地方写了也是糊 */}
      {slices.map((slice, index) => ((slice.share >= (donut ? 0.09 : 0.08) && slice.room) ? (
        <text key={`pct${index}`} className="mgis-chart-pct" pointerEvents="none"
              x={cx + Math.cos(slice.mid) * slice.labelR}
              y={cy + Math.sin(slice.mid) * slice.labelR + 3.2}
              textAnchor="middle" fontSize={9.5}>
          {Math.round(slice.share * 100)}%
        </text>
      ) : null))}
      {/* 环心：合计。这是"份额图"里读者第一个想知道的数 */}
      {donut && r0 > 22 && (
        <g pointerEvents="none">
          <text className="mgis-chart-total" x={cx} y={cy + totalFs * 0.34}
                textAnchor="middle" fontSize={totalFs}>{total}</text>
          <text className="mgis-chart-total-cap" x={cx} y={cy + totalFs * 0.34 + 12}
                textAnchor="middle" fontSize={9}>合计</text>
        </g>
      )}
      {data.categories.slice(0, listed).map((name, index) => (
        <g key={name}>
          <rect x={legendAt} y={2 + index * gap} width={7} height={7} rx={1.5}
                style={{ fill: colorAt(index) }} />
          <text className="mgis-chart-label" x={legendAt + 10} y={2 + index * gap + 6.6}
                fontSize={LABEL_FS}>
            {clip(name, nameChars)}
          </text>
        </g>
      ))}
      {hidden > 0 && (
        <text className="mgis-chart-tick" x={legendAt} y={2 + listed * gap + 6.6}
              fontSize={LABEL_FS}>
          {`+${hidden} 项`}
        </text>
      )}
    </>
  )
}

export function ChartView({ data, aspect, maxHeight, className }: {
  data: ChartDataDto
  /** 宽 / 高。不传就按 4:3——和卡片里同一个默认，预览和上墙看到的是同一张 */
  aspect?: number
  /** 配置面板里给图封个顶：比例不能改（改了就"所见非所得"），超了就把整张图
   *  按比例缩小、居中放——宁可两边留白，也要让人一眼看到完整的一张 */
  maxHeight?: number
  className?: string
}) {
  const { ref, width } = useWidth()
  // 首帧还没量到就是 0：先按 320 画，量到之后重画一版清楚的
  const full = width > 0 ? width : 320
  const ratio = aspect ?? 4 / 3
  const tall = heightFor(full, ratio)
  const capped = maxHeight && tall > maxHeight
  const w = capped ? Math.round(maxHeight * ratio) : full
  const h = capped ? maxHeight : tall

  const body = data.kind === 'pie'
    ? <Pie data={data} w={w} h={h} />
    : data.kind === 'doughnut'
      ? <Pie data={data} w={w} h={h} donut />
      : data.kind === 'hbar'
      ? <HorizontalBars data={data} w={w} h={h} />
      : <Cartesian data={data} w={w} h={h} />

  return (
    <div ref={ref} className={capped ? 'mgis-chart-wrap is-capped' : 'mgis-chart-wrap'}>
      <svg className={`mgis-chart ${className ?? ''}`} viewBox={`0 0 ${w} ${h}`}
           width={w} height={h} role="img" aria-label={`${data.by} 的图`}>
        {body}
      </svg>
    </div>
  )
}
