/** Chart.js 版渲染器：当前挂上去的那个实现。
 *
 * 之所以先上它：这套图最缺的不是"能不能画"，是质感——平涂色块、没有入场、
 * 没有悬停反馈、没有提示框。这些都是 Chart.js 现成做好的（动画曲线、逐个元素
 * 的悬停高亮、跟随指针的提示框）。手写要做到同一个水平，得一项项抠很久。
 *
 * 但库的默认样子也不能直接用：默认配色是给白底文档准备的，压在影像底图上一片
 * 灰绿；默认饼块带 2px 白描边，在小卡里就是一圈毛边。所以这里的活儿是"把库的
 * 默认换成我们自己的"——配色走 CSS 变量、渐变自己造、描边一律关掉、图例不交给
 * 它（中文名字在窄栏里它会挤成两行，我们自己排 DOM）。
 */
import {
  ArcElement, BarController, BarElement, CategoryScale, Chart, DoughnutController,
  Filler, LineController, LineElement, LinearScale, PointElement, Tooltip,
} from 'chart.js'
import type { ChartConfiguration, Plugin, ScriptableContext } from 'chart.js'
import type { ChartAdapter, ChartHandle, ChartInput, ChartTheme } from './adapter'
import { clip, fmt, shade, withAlpha } from './adapter'

// 只注册用得到的：全量注册会把雷达、气泡、树图一起打进来
Chart.register(
  BarController, LineController, DoughnutController,
  BarElement, LineElement, PointElement, ArcElement,
  CategoryScale, LinearScale, Filler, Tooltip,
)

type Kind = ChartInput['data']['kind']
type CanvasType = 'bar' | 'line' | 'doughnut'

function typeOf(kind: Kind): CanvasType {
  if (kind === 'line') return 'line'
  if (kind === 'pie' || kind === 'doughnut') return 'doughnut'
  return 'bar'
}

/** 占比小于这个数就不往块上写字：一格里塞个 3%，读的人还得眯眼 */
const MIN_PCT = 0.08
/** 饼块/环带窄到这个程度，字就已经压到边了 */
const MIN_ROOM = 16

/** 饼块的填充：从中心往外一点点压暗，看着像一块有厚度的瓣，而不是一张剪纸。
 *  实心饼从圆心起，环形从内半径起——不这么区分，环心上会多一个暗斑。 */
function sliceFill(ctx: ScriptableContext<'doughnut'>, color: string): string | CanvasGradient {
  const arc = ctx.chart.getDatasetMeta(ctx.datasetIndex).data[ctx.dataIndex] as unknown as {
    x: number; y: number; innerRadius: number; outerRadius: number
  } | undefined
  if (!arc?.outerRadius) return shade(color, 0.94)
  const paint = ctx.chart.ctx.createRadialGradient(
    arc.x, arc.y, arc.innerRadius ?? 0, arc.x, arc.y, arc.outerRadius)
  paint.addColorStop(0, shade(color, arc.innerRadius ? 1.16 : 1.04))
  paint.addColorStop(0.68, color)
  paint.addColorStop(1, shade(color, 0.76))
  return paint
}

/** 柱子：顶上亮、落地暗。平涂的柱子和有光的柱子，第一眼的差别就在这。
 *  渐变按**这根柱子自己**的高度铺，不按整张图的高度——否则矮柱只取到渐变最暗的
 *  一小段，同一张图里高的那根亮、矮的那根发灰，看着像两组数据。
 *
 *  拿不到坐标时退回纯色：Chart.js 第一次绘制可能发生在元素还没排版的时候，
 *  用一对 0 造出来的渐变在 canvas 上是**全透明**的，柱子会整根消失。
 *  宁可先给一块平色，等下一次 update 带上坐标再上渐变。 */
function columnFill(ctx: ScriptableContext<'bar'>, color: string): string | CanvasGradient {
  const bar = ctx.chart.getDatasetMeta(ctx.datasetIndex).data[ctx.dataIndex] as unknown as
    { y?: number; base?: number } | undefined
  const top = Number(bar?.y)
  const bottom = Number(bar?.base)
  if (!Number.isFinite(top) || !Number.isFinite(bottom) || Math.abs(bottom - top) < 2) {
    return shade(color, 0.94)
  }
  const paint = ctx.chart.ctx.createLinearGradient(0, top, 0, bottom)
  paint.addColorStop(0, shade(color, 1.12))
  paint.addColorStop(1, shade(color, 0.7))
  return paint
}

/** 横条：从左到右渐亮，条越长越亮，视线自然被最长的那个拉过去 */
function rowFill(ctx: ScriptableContext<'bar'>, color: string): string | CanvasGradient {
  const bar = ctx.chart.getDatasetMeta(ctx.datasetIndex).data[ctx.dataIndex] as unknown as
    { x?: number; base?: number } | undefined
  const left = Number(bar?.base)
  const right = Number(bar?.x)
  if (!Number.isFinite(left) || !Number.isFinite(right) || Math.abs(right - left) < 2) {
    return shade(color, 0.94)
  }
  const paint = ctx.chart.ctx.createLinearGradient(left, 0, right, 0)
  paint.addColorStop(0, shade(color, 0.78))
  paint.addColorStop(1, shade(color, 1.14))
  return paint
}

/** 折线下的淡填充：不填显得空，填实了又盖住底图，一层很淡的渐变正好 */
function areaFill(ctx: ScriptableContext<'line'>, color: string): string | CanvasGradient {
  const { top, bottom } = ctx.chart.chartArea
  const paint = ctx.chart.ctx.createLinearGradient(0, top, 0, bottom)
  paint.addColorStop(0, withAlpha(color, 0.26))
  paint.addColorStop(1, withAlpha(color, 0))
  return paint
}

/** 饼/环块上的百分比 + 环心合计。
 *
 *  不用官方那个 datalabels 插件：又是几十 KB，只为写几个字。这里在元素画完之后
 *  抢一次 ctx，位置直接从 arc 元素上取——中心点、内外半径、起止角都是现成的，
 *  比重新算一遍几何可靠。
 */
const pieLabels: Plugin = {
  id: 'mgisPieLabels',
  afterDatasetsDraw(chart) {
    const opts = (chart.options.plugins as Record<string, unknown> | undefined)?.mgisPieLabels as
      { on?: boolean; family?: string; halo?: string; total?: string } | undefined
    if (!opts?.on) return
    const arcs = chart.getDatasetMeta(0).data as unknown as Array<{
      x: number; y: number; innerRadius: number; outerRadius: number
      startAngle: number; endAngle: number; hidden?: boolean
    }>
    if (!arcs.length) return

    const values = (chart.data.datasets[0]?.data ?? []) as unknown as number[]
    const sum = values.reduce((all, one) => all + (Number(one) || 0), 0)
    if (!sum) return

    const family = opts.family ?? 'sans-serif'
    const halo = opts.halo ?? 'rgba(6,14,24,.55)'
    const ctx = chart.ctx
    ctx.save()
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.lineJoin = 'round'

    arcs.forEach((arc, index) => {
      if (!arc || arc.hidden) return
      const share = (Number(values[index]) || 0) / sum
      const band = arc.outerRadius - arc.innerRadius
      // 字要放得下：太小的块写了是糊，环带太薄写了是压边
      if (share < MIN_PCT || band < MIN_ROOM) return
      const mid = (arc.startAngle + arc.endAngle) / 2
      const radius = arc.innerRadius + band / 2
      const x = arc.x + Math.cos(mid) * radius
      const y = arc.y + Math.sin(mid) * radius
      const text = `${Math.round(share * 100)}%`
      // 字号跟着环带厚度走：带子薄的时候字比带子还高，看着像糊上去的
      const size = Math.max(9, Math.min(11.5, band * 0.28))
      ctx.font = `600 ${size}px ${family}`
      ctx.lineWidth = 3
      ctx.strokeStyle = halo
      ctx.strokeText(text, x, y)
      ctx.fillStyle = '#ffffff'
      ctx.fillText(text, x, y)
    })

    // 环心合计：一张份额图，总数是读者第一个想知道的数
    const first = arcs[0]
    if (opts.total && first && first.innerRadius > 22) {
      const big = Math.max(10, Math.min(16, first.innerRadius * 0.44))
      ctx.font = `650 ${big}px ${family}`
      ctx.lineWidth = 3.5
      ctx.strokeStyle = halo
      ctx.strokeText(opts.total, first.x, first.y - 2)
      ctx.fillStyle = '#f2f7ff'
      ctx.fillText(opts.total, first.x, first.y - 2)

      ctx.font = `9px ${family}`
      ctx.strokeText('合计', first.x, first.y + big * 0.72 + 6)
      ctx.fillStyle = 'rgba(226,238,252,.78)'
      ctx.fillText('合计', first.x, first.y + big * 0.72 + 6)
    }
    ctx.restore()
  },
}

/** 横条右端的数值。竖柱不写：窄卡里一排数字会连成一条虚线，比不写更乱 */
const rowValues: Plugin = {
  id: 'mgisRowValues',
  afterDatasetsDraw(chart) {
    const opts = (chart.options.plugins as Record<string, unknown> | undefined)?.mgisRowValues as
      { on?: boolean; font?: string; color?: string; inside?: string; halo?: string } | undefined
    if (!opts?.on) return
    const ctx = chart.ctx
    ctx.save()
    ctx.font = opts.font ?? '10px sans-serif'
    ctx.textBaseline = 'middle'
    chart.data.datasets.forEach((dataset, at) => {
      const meta = chart.getDatasetMeta(at)
      if (meta.hidden) return
      meta.data.forEach((element, index) => {
        const raw = dataset.data[index]
        if (raw == null) return
        const text = fmt(raw)
        const bar = element as unknown as { x: number; y: number }
        const room = chart.chartArea.right - bar.x - 6
        ctx.lineWidth = 2.6
        ctx.strokeStyle = opts.halo ?? 'rgba(6,14,24,.5)'
        if (ctx.measureText(text).width <= room) {
          ctx.textAlign = 'left'
          ctx.strokeText(text, bar.x + 5, bar.y)
          ctx.fillStyle = opts.color ?? '#dce8f7'
          ctx.fillText(text, bar.x + 5, bar.y)
        } else {
          // 条太长、右边放不下：贴到条里面去，宁可压着颜色也别飞出画幅
          ctx.textAlign = 'right'
          ctx.strokeText(text, bar.x - 5, bar.y)
          ctx.fillStyle = opts.inside ?? '#0d1a2b'
          ctx.fillText(text, bar.x - 5, bar.y)
        }
      })
    })
    ctx.restore()
  },
}

function tooltipOf(theme: ChartTheme, data: ChartInput['data']): Record<string, unknown> {
  const share = data.kind === 'pie' || data.kind === 'doughnut'
  const total = data.series[0]?.values.reduce((all, one) => all + (Number(one) || 0), 0) ?? 0
  return {
    backgroundColor: theme.tip.background,
    borderColor: theme.tip.border,
    borderWidth: 1,
    cornerRadius: 8,
    padding: 8,
    caretSize: 5,
    caretPadding: 6,
    displayColors: true,
    boxWidth: 8,
    boxHeight: 8,
    boxPadding: 4,
    titleColor: theme.tip.title,
    titleFont: { size: 11, weight: 600, family: theme.font },
    bodyColor: theme.tip.body,
    bodyFont: { size: 11, family: theme.font },
    callbacks: {
      label(item: { label?: string; raw?: unknown; dataset?: { label?: string } }) {
        const value = fmt(item.raw)
        if (share && total > 0) {
          const part = ((Number(item.raw) || 0) / total) * 100
          return ` ${item.label}：${value}（${part.toFixed(1)}%）`
        }
        const name = item.dataset?.label
        return name ? ` ${name}：${value}` : ` ${value}`
      },
    },
  }
}

function build(input: ChartInput): ChartConfiguration {
  const { data, width, theme } = input
  const type = typeOf(data.kind)
  const color = (at: number) => theme.palette[at % theme.palette.length]
  const tickFont = { size: 10, family: theme.font }
  const labelFont = { size: 10.5, family: theme.font }
  // 一个类目能占多宽：窄栏里 12 个城市，名字得截到两三个字才不打架
  const slots = Math.max(1, Math.min(data.categories.length, 12))
  const nameChars = Math.max(2, Math.floor((width - 30) / slots / 11))

  const options: Record<string, unknown> = {
    responsive: true,
    maintainAspectRatio: false,
    animation: { duration: 420, easing: 'easeOutQuart' },
    layout: { padding: { top: 3, right: 3, bottom: 0, left: 1 } },
    plugins: {
      legend: { display: false },
      tooltip: tooltipOf(theme, data),
      mgisPieLabels: {
        on: type === 'doughnut',
        family: theme.font,
        halo: theme.ink.halo,
        total: data.kind === 'doughnut'
          ? fmt(data.series[0]?.values.reduce((all, one) => all + (Number(one) || 0), 0) ?? 0)
          : '',
      },
      mgisRowValues: {
        on: data.kind === 'hbar',
        font: `10px ${theme.font}`,
        color: theme.ink.tick,
        inside: '#0d1a2b',
        halo: theme.ink.halo,
      },
    },
  }

  if (type === 'doughnut') {
    return {
      type: 'doughnut',
      // 自己写的两层（百分比/环心合计、横条数值）必须显式挂到配置上：
      // Chart.register 是全局注册控制器和元素，自定义插件走这里
      plugins: [pieLabels, rowValues],
      data: {
        labels: [...data.categories],
        datasets: [{
          data: [...(data.series[0]?.values ?? [])],
          // 一块一个渐变：scriptable 拿得到自己那块 arc 的几何，颜色只能这么给
          backgroundColor: (ctx: ScriptableContext<'doughnut'>) => sliceFill(ctx, color(ctx.dataIndex)),
          // 描边一律关掉：整块描一圈，外弧也会被描上，整张饼就套了个黑框
          borderWidth: 0,
          hoverBorderWidth: 0,
          // 指到的那块沿自己的角平分线外移——原地放大只会和隔壁挤在一起
          hoverOffset: 6,
          spacing: 0,
        }],
      },
      options: {
        ...options,
        // 实心饼就是"内半径 0 的环"，两条路径共用一份代码。
        // 55% 是试出来的：再细环带放不下百分比，再粗就快成实心饼了
        cutout: data.kind === 'doughnut' ? '55%' : 0,
        radius: '96%',
      },
    } as unknown as ChartConfiguration
  }

  const stacked = data.series.length > 1
  const horizontal = data.kind === 'hbar'
  const datasets = data.series.map((series, at) => {
    const tone = color(at)
    if (type === 'line') {
      return {
        label: series.name,
        data: [...series.values],
        borderColor: tone,
        borderWidth: 2,
        tension: 0.34,
        cubicInterpolationMode: 'monotone',
        // 只有一条线才铺面积：多条线各铺一层，中间会糊成一片色
        fill: !stacked,
        backgroundColor: (ctx: ScriptableContext<'line'>) => areaFill(ctx, tone),
        pointRadius: 2.6,
        pointHoverRadius: 5.2,
        pointBorderWidth: 0,
        pointBackgroundColor: tone,
        pointHoverBackgroundColor: '#ffffff',
        pointHoverBorderColor: tone,
      }
    }
    return {
      label: series.name,
      data: [...series.values],
      backgroundColor: (ctx: ScriptableContext<'bar'>) => (
        horizontal ? rowFill(ctx, tone) : columnFill(ctx, tone)),
      // 悬停整根提亮：柱子不挪位置，靠颜色告诉人"这根是我"
      hoverBackgroundColor: (ctx: ScriptableContext<'bar'>) => (
        horizontal ? rowFill(ctx, shade(tone, 1.1)) : columnFill(ctx, shade(tone, 1.18))),
      borderRadius: 3,
      borderSkipped: false,
      barPercentage: 0.7,
      categoryPercentage: 0.92,
      maxBarThickness: 46,
    }
  })

  // 横条最长只占 82%：右边得给"26,509"这种数字留个位置
  const peak = data.categories.reduce((all, _, index) => Math.max(
    all, data.series.reduce((sum, item) => sum + (Number(item.values[index]) || 0), 0)), 1)

  return {
    type,
    plugins: [pieLabels, rowValues],
    data: { labels: [...data.categories], datasets },
    options: {
      ...options,
      indexAxis: horizontal ? 'y' : 'x',
      scales: {
        x: horizontal
          ? { stacked, display: false, max: Math.ceil(peak / 0.82) }
          : {
            stacked,
            grid: { display: false, drawTicks: false },
            border: { display: false },
            ticks: {
              color: theme.ink.tick, font: labelFont,
              maxRotation: 0, minRotation: 0, autoSkip: true, autoSkipPadding: 6,
              callback(this: { getLabelForValue: (v: number) => string }, value: unknown) {
                return clip(this.getLabelForValue(Number(value)), nameChars)
              },
            },
          },
        y: horizontal
          ? {
            stacked,
            grid: { display: false, drawTicks: false },
            border: { display: false },
            ticks: {
              color: theme.ink.label, font: tickFont, autoSkip: false,
              callback(this: { getLabelForValue: (v: number) => string }, value: unknown) {
                return clip(this.getLabelForValue(Number(value)), width < 240 ? 3 : 5)
              },
            },
          }
          : {
            stacked,
            beginAtZero: true,
            grid: { color: theme.ink.grid, drawTicks: false },
            border: { display: false },
            // 只要三档：0、中间、顶。再多就是噪声
            ticks: {
              color: theme.ink.tick, font: tickFont, maxTicksLimit: 3,
              callback: (value: unknown) => fmt(value),
            },
          },
      },
    },
  } as unknown as ChartConfiguration
}

export const chartJsAdapter: ChartAdapter = {
  id: 'chartjs',
  mount(host: HTMLElement, input: ChartInput): ChartHandle {
    const canvas = document.createElement('canvas')
    host.appendChild(canvas)
    let chart = new Chart(canvas, build(input))
    // 自己记着当前画的是哪一类：config.type 在 Chart.js 的类型里是可选的，
    // 而且 kind→type 本来就是我们自己的映射，拿自己的更准
    let drawn = typeOf(input.data.kind)
    const hidden = new Set<number>()
    const spread = () => (chart.data.labels ?? []).length

    const replay = () => {
      hidden.forEach((index) => {
        if (index < spread() && chart.getDataVisibility(index)) {
          chart.toggleDataVisibility(index)
        }
      })
    }

    return {
      update(next: ChartInput) {
        // type 变了 Chart.js 不肯就地换（元素和比例尺都不是一套），只能重建
        if (typeOf(next.data.kind) !== drawn) {
          chart.destroy()
          chart = new Chart(canvas, build(next))
          drawn = typeOf(next.data.kind)
          replay()
          return
        }
        // 其余情况就地换一份配置再 update：动画从当前状态补过去，
        // 不会像重建那样从零播一遍，拖窗口改尺寸时才不闪
        const config = build(next)
        chart.config.data = config.data
        chart.config.options = config.options
        chart.update()
        replay()
      },
      setItemVisible(index: number, visible: boolean) {
        if (!Number.isInteger(index) || index < 0 || index >= spread()) return
        // 已经是这个状态就别重画：挂载后要把"之前点掉的那几项"重放一遍，
        // 十二项各 update 一次会把入场动画排成一队，看着像卡住
        if (chart.getDataVisibility(index) === visible) return
        if (visible) hidden.delete(index); else hidden.add(index)
        chart.toggleDataVisibility(index)
        chart.update()
      },
      destroy() {
        chart.destroy()
        canvas.remove()
      },
    }
  },
}
