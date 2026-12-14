/** 图表的上层：量尺寸、读配色、排图例，画交给适配器。
 *
 * 这里一行绘制代码都没有，也不认识 Chart.js——它只知道"有个东西能把数据画进
 * 一个定好尺寸的 div"。换实现就是换 `RENDERER` 的赋值，这一层不用动。
 *
 * 为什么图例留在 DOM 里而不是让库画：图例是一列中文名字，窄栏里要截断、要按行数
 * 收尾巴成"+N 项"、要能点掉某一项。库的图例是画在画布上的，这三件事都得跟它
 * 的排版规则较劲；排成 DOM 之后，字号、行距、对比度全是 CSS 说了算。
 *
 * 尺寸：高度 = 宽 ÷ 宽高比，宽是展示区给的，作者只能定多高。上下夹一道——
 * 太扁柱子和类目名会叠在一起，太竖一张图吃掉半屏。
 */
import { useEffect, useRef, useState } from 'react'
import type { ChartDataDto } from '../../contract/types'
import type { ChartAdapter, ChartHandle, ChartTheme } from './adapter'
import { chartJsAdapter } from './chartjsAdapter'

/** 现在挂的是哪个实现。想换回手写 SVG，把这一行改成对应的适配器就行 */
const RENDERER: ChartAdapter = chartJsAdapter

/** CSS 变量没读到时的兜底：和 styles.css 里的亮色那套一致 */
const FALLBACK_PALETTE = [
  '#2f6fe4', '#0e9f6e', '#d98a0b', '#c0338a', '#1799b8', '#6f5bd6',
  '#d1502b', '#0f8f7a', '#8b4bc4', '#b0790a', '#3a63c8', '#a83a5b',
]

/** 从页面上下文里读一版配色和字色。
 *
 *  读 CSS 变量而不是写死：主题从亮切到暗时 DOM 会自己变，画布不会，
 *  所以主题一变就得重读一遍再喂给适配器。
 *  压在展示区/浮窗里的卡片底下是影像，深底浅字那套已经写在 CSS 里了，
 *  这里跟着取同一组亮色，卡片里的图和图例才是一致的。
 */
function readTheme(host: HTMLElement | null): ChartTheme {
  // 压在影像或渐隐暗带上的卡片一律走"深底浅字 + 暗描边"：展示区、浮窗、
  // 分享页左右那两条列都是这种底，跟 CSS 里同一处写的字色是一套
  const overImage = !!host?.closest('.mgis-showcase, .mgis-chart-dock, .mgis-share-side')
  const style = host ? getComputedStyle(host) : null
  const pick = (name: string, fallback: string) =>
    style?.getPropertyValue(name).trim() || fallback

  const palette = FALLBACK_PALETTE.map((fallback, index) =>
    pick(`--mgis-chart-${index + 1}`, fallback))

  if (overImage) {
    return {
      palette,
      ink: {
        label: '#eef5ff', tick: '#dce8f7',
        grid: 'rgba(150,190,235,.26)', halo: 'rgba(6,14,24,.55)',
      },
      font: style?.fontFamily || 'system-ui, sans-serif',
      tip: {
        background: 'rgba(10,18,30,.94)', border: 'rgba(120,170,240,.32)',
        title: '#dbe8fa', body: '#f2f7ff',
      },
    }
  }
  return {
    palette,
    ink: {
      label: pick('--mgis-text-mid', '#c8d8ec'),
      tick: pick('--mgis-text-weak', '#8fa3ba'),
      grid: pick('--mgis-line-soft', 'rgba(120,150,190,.18)'),
      halo: 'rgba(6,14,24,.5)',
    },
    font: style?.fontFamily || 'system-ui, sans-serif',
    tip: {
      background: 'rgba(10,18,30,.94)', border: 'rgba(120,170,240,.32)',
      title: '#dbe8fa', body: '#f2f7ff',
    },
  }
}

function sameTheme(a: ChartTheme, b: ChartTheme): boolean {
  return a.palette.join() === b.palette.join()
    && a.ink.label === b.ink.label && a.ink.tick === b.ink.tick
    && a.ink.grid === b.ink.grid && a.font === b.font
}

/** 量容器宽度。首帧还没量到时是 0，这一帧先不画——按 320 猜一版再换回真实宽度，
 *  等于每张图都要重播一遍入场动画，看着像闪了一下 */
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

/** 高度由"容器宽 ÷ 宽高比"算出来，上下夹一道 */
function heightFor(width: number, aspect: number): number {
  const ratio = Number.isFinite(aspect) && aspect > 0 ? aspect : 4 / 3
  return Math.max(110, Math.min(360, Math.round(width / ratio)))
}

/** 图例一行占多高：字号 10.5 + 一点行距，和 CSS 里那条对齐 */
const LEGEND_ROW = 13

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
  const plot = useRef<HTMLDivElement | null>(null)
  const handle = useRef<ChartHandle | null>(null)
  const [theme, setTheme] = useState<ChartTheme>(() => readTheme(null))
  const [hidden, setHidden] = useState<number[]>([])

  const ratio = aspect ?? 4 / 3
  const tall = width > 0 ? heightFor(width, ratio) : 0
  const capped = !!maxHeight && tall > maxHeight
  const w = width === 0 ? 0 : (capped ? Math.round(maxHeight * ratio) : width)
  const h = width === 0 ? 0 : (capped ? maxHeight : tall)

  // 份额图才有图例：柱/条/折线的类目名已经写在轴上了，再列一遍是重复
  const share = data.kind === 'pie' || data.kind === 'doughnut'
  // 图例 42%：12 个两字到三字的名字刚好放得下，再宽就是从饼身上割肉
  const legendW = share ? Math.max(64, Math.round(w * 0.42)) : 0
  const plotW = Math.max(w - (share ? legendW + 6 : 0), 10)
  const rows = Math.max(2, Math.floor((h - 4) / LEGEND_ROW))
  const listed = data.categories.length <= rows
    ? data.categories.length
    : Math.max(1, rows - 1)          // 留一行给"+N 项"
  const hiddenTail = data.categories.length - listed

  // 主题跟着 <html data-theme> 走：读一次，变了再读一次
  useEffect(() => {
    const read = () => {
      const next = readTheme(ref.current)
      setTheme((was) => (sameTheme(was, next) ? was : next))
    }
    read()
    const watcher = new MutationObserver(read)
    watcher.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    return () => watcher.disconnect()
  }, [])

  // 画：尺寸或数据或主题变了就交给适配器，它自己决定重画还是重建
  useEffect(() => {
    const host = plot.current
    if (!host || !w || !h) return
    const input = { data, width: plotW, height: h, theme }
    if (!handle.current) {
      handle.current = RENDERER.mount(host, input)
      // 第一次挂上去时，图例上可能已经有被点掉的项（组件重建了、适配器是新的），
      // 得把这些状态补给它，不然图例灰着、饼却全在
      data.categories.forEach((_, index) => {
        handle.current?.setItemVisible(index, !hidden.includes(index))
      })
    } else {
      handle.current.update(input)
    }
    // hidden 不进依赖：点击图例走下面的 toggle，重跑这个 effect 等于白重画一遍
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, w, h, plotW, theme])

  // 卸载才销毁：图表实例挂在这个 div 上，div 没了实例也得跟着走
  useEffect(() => () => {
    handle.current?.destroy()
    handle.current = null
  }, [])

  /* 换了数据（同一张卡换了服务、改了分组列）就复位图例：类目都换了一批，
     再沿用"第 3 项被点掉"这种索引，藏掉的是另一个类目，人还以为是数据丢了 */
  const seriesKey = data.categories.join('\u0001')
  useEffect(() => {
    setHidden([])
    data.categories.forEach((_, index) => handle.current?.setItemVisible(index, true))
    // categories 才是"同一批类目"，签名相同就别白重画一遍
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seriesKey])

  const toggle = (index: number) => {
    const visible = hidden.includes(index)
    // 先让适配器把那一组隐掉/放回来，再改自己的状态去灰掉图例那一行
    handle.current?.setItemVisible(index, visible)
    setHidden((was) => (visible ? was.filter((one) => one !== index) : [...was, index]))
  }

  return (
    <div ref={ref} className={capped ? 'mgis-chart-wrap is-capped' : 'mgis-chart-wrap'}>
      <div className={`mgis-chart-box ${className ?? ''}`} style={{ width: w || '100%', height: h || 110 }}>
        <div className="mgis-chart-plot" ref={plot} style={share ? { flex: `0 0 ${plotW}px` } : undefined} />
        {share && (
          <ul className="mgis-chart-legend" style={{ width: legendW }}>
            {data.categories.slice(0, listed).map((name, index) => (
              <li key={`${index}-${name}`}
                  className={hidden.includes(index) ? 'is-off' : undefined}
                  onClick={() => toggle(index)}
                  title={`${name}：${data.series[0]?.values[index] ?? 0}`}>
                <i style={{ background: theme.palette[index % theme.palette.length] }} />
                <b>{name}</b>
              </li>
            ))}
            {hiddenTail > 0 && <li className="is-more">+{hiddenTail} 项</li>}
          </ul>
        )}
      </div>
    </div>
  )
}
