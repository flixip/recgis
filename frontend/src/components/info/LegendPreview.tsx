/** 图例预览：一块 canvas，画"这份图例摆出来长什么样"。
 *
 * 为什么用 canvas 不用 DOM：预览要严格按图例配置（横竖、几排几列）缩放画，
 * 用 DOM 就得让 CSS 再猜一遍排版，和真图例分叉；canvas 只看图纸尺寸，尺寸一变
 * 就按同一套规则重画，和 LegendStack 上摆的那份是同一套参数。
 *
 * 画法对齐 Legend.tsx：ramp 画渐变条 + 两端值，blocks/entries 画色块网格，
 * numbers 关掉就不写值。颜色取自服务端给的 legend（就是渲染算出来的那批），
 * 不由前端重新解析色带名。
 */
import { useEffect, useRef } from 'react'
import { legendColumns } from '../../legendLayout'
import type { LegendConfigDto, LegendDto } from '../../types'

const RAMP_FALLBACK = ['#f7fbff', '#c6dbef', '#6baed6', '#2171b5', '#08306b']

const truncate = (ctx: CanvasRenderingContext2D, text: string, max: number): string => {
  if (ctx.measureText(text).width <= max) return text
  let out = text
  while (out.length > 1 && ctx.measureText(`${out}…`).width > max) out = out.slice(0, -1)
  return `${out}…`
}

function draw(canvas: HTMLCanvasElement, legend: LegendDto, config: LegendConfigDto,
              title: string): void {
  const box = canvas.getBoundingClientRect()
  const width = Math.max(120, Math.round(box.width))
  const height = Math.max(90, Math.round(box.height))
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
  ctx.textBaseline = 'alphabetic'
  ctx.fillText(truncate(ctx, title, width), 0, y)
  y += 10

  if (legend.kind === 'none') {
    ctx.font = `10px ${family}`
    ctx.fillStyle = text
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

  /** 色块条目：唯一值 / 分级；列数只对"一堆小方块"有意义 */
  const colors = legend.colors?.length ? legend.colors : RAMP_FALLBACK
  const items: { color: string; label: string }[] = legend.kind === 'blocks'
    ? colors.map((color, index) => ({
        color,
        label: String((legend.labels ?? [])[index] ?? `第 ${index + 1} 档`),
      }))
    : (legend.entries ?? []).map((entry) => ({ color: entry.color, label: String(entry.value) }))

  if (!items.length) {
    ctx.font = `10px ${family}`
    ctx.fillStyle = text
    ctx.globalAlpha = 0.7
    ctx.fillText('服务端没导出条目', 0, y + 16)
    ctx.globalAlpha = 1
    return
  }

  const columns = legendColumns(config)
  const gap = 6
  const columnWidth = (width - gap * (columns - 1)) / columns
  const rowHeight = 20
  const swatch = 11
  const limit = Math.max(1, Math.floor((height - y) / rowHeight) * columns)

  ctx.font = `9px ${family}`
  items.slice(0, limit).forEach((item, index) => {
    const column = index % columns
    const row = Math.floor(index / columns)
    const x = column * (columnWidth + gap)
    const top = y + row * rowHeight

    ctx.fillStyle = item.color
    ctx.beginPath()
    ctx.roundRect(x, top, swatch, swatch, 2)
    ctx.fill()
    ctx.strokeStyle = 'rgba(255,255,255,0.16)'
    ctx.lineWidth = 0.6
    ctx.stroke()

    if (config.numbers) {
      ctx.fillStyle = text
      ctx.fillText(truncate(ctx, item.label, columnWidth - swatch - 5), x + swatch + 5, top + swatch)
    }
  })

  if (items.length > limit) {
    ctx.fillStyle = text
    ctx.globalAlpha = 0.6
    ctx.fillText(`… 还有 ${items.length - limit} 项`, 0, height - 2)
    ctx.globalAlpha = 1
  }
}

interface Props {
  legend: LegendDto
  config: LegendConfigDto
  /** 标题：配置里没写就用服务名，跟图上那块真图例保持一致 */
  title: string
}

export function LegendPreview({ legend, config, title }: Props) {
  const ref = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = ref.current
    if (!canvas) return
    draw(canvas, legend, config, config.title || title)

    /** 面板宽度会随"侧栏收起/窗口缩放"变，画布重画一次就够，不用监听每一帧 */
    const observer = new ResizeObserver(() => draw(canvas, legend, config, config.title || title))
    observer.observe(canvas)
    return () => observer.disconnect()
  }, [legend, config, title])

  return (
    <div className="mgis-legend-preview">
      <canvas ref={ref} aria-label="图例预览" />
      <div className="mgis-legend-preview-note">
        {config.direction === 'vertical' ? '纵向' : '横向'}
        {(legend.kind === 'entries' || legend.kind === 'blocks') && ` · ${legendColumns(config)} 列`}
      </div>
    </div>
  )
}
