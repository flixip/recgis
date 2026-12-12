/** 图例预览：一块 canvas，画"这份图例摆出来长什么样"。
 *
 * 为什么用 canvas 不用 DOM：预览要严格按图例配置（排/列、每排几个）缩放画，
 * 用 DOM 就得让 CSS 再猜一遍排版，和真图例分叉；canvas 只看图纸尺寸，尺寸一变
 * 就按同一套规则重画，和 LegendStack 上摆的那份是同一套参数。
 *
 * 装不下的条目：底下给一个「还有 n 项 · 展开」，点开画布按内容长高，
 * 把全部条目画出来（再点收起）。截断不是"藏起来"，是"先说清楚还剩多少"。
 *
 * 画法对齐 Legend.tsx：ramp 画渐变条 + 两端值，blocks/entries 画色块网格，
 * numbers 关掉就不写值。颜色取自服务端给的 legend（就是渲染算出来的那批），
 * 不由前端重新解析色带名。
 */
import { useEffect, useRef, useState } from 'react'
import { legendAxis, legendCount } from '../../domain/legendLayout'
import type { LegendConfigDto, LegendDto } from '../../contract/types'

const RAMP_FALLBACK = ['#f7fbff', '#c6dbef', '#6baed6', '#2171b5', '#08306b']

/** 版式常量：标题一行 + 每条 20px 高，收起时固定 132px（五排） */
const HEAD = 22
const ROW = 20
const PAD = 6
const COLLAPSED_HEIGHT = 132
const SWATCH = 11

const truncate = (ctx: CanvasRenderingContext2D, text: string, max: number): string => {
  if (ctx.measureText(text).width <= max) return text
  let out = text
  while (out.length > 1 && ctx.measureText(`${out}…`).width > max) out = out.slice(0, -1)
  return `${out}…`
}

/** 数字怎么写成图例上的字：和 RenderEditor 的 fmt 同一套 */
const num = (value: number): string => {
  const text = Math.abs(value) >= 1000 ? value.toFixed(1) : value.toPrecision(4)
  return String(Number(text))
}

/** 条目：唯一值走 entries，分级走 colors+labels；色带和 RGB 没有条目 */
function itemsOf(legend: LegendDto): { color: string; label: string }[] {
  if (legend.kind === 'blocks') {
    const colors = legend.colors?.length ? legend.colors : RAMP_FALLBACK
    const labels = Array.isArray(legend.labels) ? legend.labels : []
    const breaks = legend.breaks ?? []
    return colors.map((color, index) => {
      const alias = String(labels[index] ?? '')
      const low = breaks[index]
      const high = breaks[index + 1]
      return {
        color,
        label: alias || (low !== undefined && high !== undefined
          ? `${num(low)}–${num(high)}`
          : `第 ${index + 1} 档`),
      }
    })
  }
  if (legend.kind === 'entries') {
    return (legend.entries ?? []).map((entry) => ({
      color: entry.color,
      label: entry.label || String(entry.value),
    }))
  }
  return []
}

interface Props {
  legend: LegendDto
  config: LegendConfigDto
  /** 标题：配置里没写就用服务名，跟图上那块真图例保持一致 */
  title: string
}

export function LegendPreview({ legend, config, title }: Props) {
  const ref = useRef<HTMLCanvasElement>(null)
  const [expanded, setExpanded] = useState(false)

  const axis = legendAxis(config)
  const count = legendCount(config)
  const items = itemsOf(legend)
  /** 横向数排：N 排，每列挤 N 个；纵向数列：N 条竖列 */
  const columns = axis === 'columns'
    ? Math.max(1, count)
    : Math.max(1, Math.ceil(items.length / Math.max(1, count)))
  const rows = axis === 'columns' ? Math.ceil(items.length / columns) : count
  const perRow = Math.max(1, Math.floor((COLLAPSED_HEIGHT - HEAD - PAD) / ROW))
  const expandable = axis === 'columns' && rows > perRow
  const height = expandable && expanded ? HEAD + rows * ROW + PAD : COLLAPSED_HEIGHT
  const limit = expandable && !expanded ? perRow * columns : items.length

  useEffect(() => {
    const canvas = ref.current
    if (!canvas) return

    const paint = () => {
      const box = canvas.getBoundingClientRect()
      const width = Math.max(120, Math.round(box.width))
      const dpr = window.devicePixelRatio || 1
      canvas.width = Math.round(width * dpr)
      canvas.height = Math.round(height * dpr)

      const ctx = canvas.getContext('2d')
      if (!ctx) return
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.clearRect(0, 0, width, height)

      const styles = getComputedStyle(canvas)
      const family = styles.fontFamily || 'sans-serif'
      const text = styles.color || '#8b93a1'

      let y = 12
      ctx.fillStyle = text
      ctx.font = `600 11px ${family}`
      ctx.fillText(truncate(ctx, config.title || title, width), 0, y)
      y += 10

      if (legend.kind === 'none') {
        ctx.font = `10px ${family}`
        ctx.globalAlpha = 0.7
        ctx.fillText('RGB 合成没有图例', 0, y + 16)
        ctx.globalAlpha = 1
        return
      }

      if (legend.kind === 'ramp') {
        const colors = legend.colors?.length ? legend.colors : RAMP_FALLBACK
        const gradient = config.direction === 'vertical'
          ? ctx.createLinearGradient(0, y, 0, height - 8)
          : ctx.createLinearGradient(0, 0, width, 0)
        colors.forEach((color, index) =>
          gradient.addColorStop(colors.length === 1 ? 0 : index / (colors.length - 1), color))

        if (config.direction === 'vertical') {
          const barWidth = 16
          ctx.fillStyle = gradient
          ctx.fillRect(0, y, barWidth, height - y - 8)
          if (config.numbers) {
            const [low, high] = (legend.rescale ?? '').split(':')
            ctx.font = `9px ${family}`
            ctx.fillStyle = text
            ctx.fillText(truncate(ctx, high ?? '', width - barWidth - 8), barWidth + 8, y + 8)
            ctx.fillText(truncate(ctx, low ?? '', width - barWidth - 8), barWidth + 8, height - 8)
          }
        } else {
          ctx.fillStyle = gradient
          ctx.fillRect(0, y, width, 16)
          if (config.numbers) {
            const [low, high] = (legend.rescale ?? '').split(':')
            ctx.font = `9px ${family}`
            ctx.fillStyle = text
            ctx.fillText(truncate(ctx, low ?? '', width / 2 - 4), 0, y + 30)
            const highText = truncate(ctx, high ?? '', width / 2 - 4)
            ctx.fillText(highText, width - ctx.measureText(highText).width, y + 30)
          }
        }
        return
      }

      if (!items.length) {
        ctx.font = `10px ${family}`
        ctx.fillStyle = text
        ctx.globalAlpha = 0.7
        ctx.fillText('服务端没导出条目', 0, y + 16)
        ctx.globalAlpha = 1
        return
      }

      const gap = 6
      const columnWidth = (width - gap * (columns - 1)) / columns
      ctx.font = `9px ${family}`
      items.slice(0, limit).forEach((item, index) => {
        const column = axis === 'rows' ? Math.floor(index / count) : index % columns
        const row = axis === 'rows' ? index % count : Math.floor(index / columns)
        const x = column * (columnWidth + gap)
        const top = y + row * ROW

        ctx.fillStyle = item.color
        ctx.beginPath()
        ctx.roundRect(x, top, SWATCH, SWATCH, 2)
        ctx.fill()
        ctx.strokeStyle = 'rgba(255,255,255,0.16)'
        ctx.lineWidth = 0.6
        ctx.stroke()

        if (config.numbers) {
          ctx.fillStyle = text
          ctx.fillText(truncate(ctx, item.label, columnWidth - SWATCH - 5), x + SWATCH + 5, top + SWATCH)
        }
      })
    }

    paint()
    /** 面板宽度会随"侧栏收起/窗口缩放"变，画布重画一次就够，不用监听每一帧 */
    const observer = new ResizeObserver(paint)
    observer.observe(canvas)
    return () => observer.disconnect()
  }, [legend, config, title, columns, items, height, limit])

  return (
    <div className="mgis-legend-preview">
      <canvas ref={ref} style={{ height }} aria-label="图例预览" />
      <div className="mgis-legend-preview-foot">
        <span className="mgis-legend-preview-note">{layoutNote(legend, config)}</span>
        {expandable && (
          <button className="mgis-legend-more" onClick={() => setExpanded((value) => !value)}>
            {expanded ? '收起' : `还有 ${items.length - perRow * columns} 项 · 展开`}
          </button>
        )}
      </div>
    </div>
  )
}

/** 说清当前排法：色带只谈横竖，条目谈排/列 */
function layoutNote(legend: LegendDto, config: LegendConfigDto): string {
  if (legend.kind === 'ramp') return config.direction === 'vertical' ? '纵向' : '横向'
  if (legend.kind === 'entries' || legend.kind === 'blocks') {
    return legendAxis(config) === 'rows' ? `${legendCount(config)} 排` : `${legendCount(config)} 列`
  }
  return ''
}
