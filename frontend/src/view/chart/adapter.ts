/** 图表渲染适配层：只管"把一份已经算好的数据画成形状"。
 *
 * 上层（ChartView）不做任何绘制，只做三件事：量出宽高、读出配色、把数据交给
 * 当前选中的适配器。适配器自己负责建画布、重绘、销毁。
 *
 * 为什么要这一层：图表的样子（配色、渐变、动画、悬停、提示框）会被反复推翻重做，
 * 每换一次实现就把上层连带改一遍，等于每次都从头再来。有这层之后，换实现只是
 * 换掉 `chartRenderer` 的赋值——现在挂的是 Chart.js，手写 SVG 版照样能挂回来。
 *
 * 契约里刻意不出现任何具体图形库的类型：数据是 ChartDataDto，尺寸是像素，
 * 配色是颜色字符串。适配器想怎么用这些随它。
 */
import type { ChartDataDto } from '../../contract/types'

/** 一版配色和字色。
 *
 *  canvas 不会跟着 CSS 走：主题从亮切到暗，DOM 里的字自己变色，画布上的还是老颜色。
 *  所以上层每次主题变了就重新读一遍 CSS 变量，连同一份尺寸一起喂给适配器。
 */
export interface ChartTheme {
  /** 系列色，至少 12 个；超出的按位置取模 */
  palette: string[]
  /** 文字与网格：label 是类目名，tick 是刻度数字，grid 是网格线，halo 是压在彩色上的暗描边 */
  ink: { label: string; tick: string; grid: string; halo: string }
  /** 字体族：canvas 不吃继承，得显式给 */
  font: string
  /** 提示框配色（只有能画提示框的适配器用得上，手写版可以忽略整块） */
  tip: { background: string; border: string; title: string; body: string }
}

export interface ChartInput {
  data: ChartDataDto
  /** 画布尺寸，单位 px。上层已经把"宽高比/封顶"算完了 */
  width: number
  height: number
  theme: ChartTheme
}

export interface ChartHandle {
  /** 尺寸、数据或主题变了：就地重画，不要重建（重建会重播入场动画，看着像闪） */
  update(input: ChartInput): void
  /** 图例点到某一项：把那一组隐掉/放回来 */
  setItemVisible(index: number, visible: boolean): void
  destroy(): void
}

export interface ChartAdapter {
  /** 实现名，调试时能一眼看出这张图是谁画的 */
  readonly id: string
  /** host 的尺寸已经定好，适配器把画布塞进去 */
  mount(host: HTMLElement, input: ChartInput): ChartHandle
}

/** 一串颜色 → 明暗。k < 1 压暗，k > 1 提亮；不是 #rrggbb 就原样返回。
 *
 *  渐变全靠它：柱子从顶到脚一点点压暗、饼块从中心往外压暗，
 *  一条平涂的色块和一个有明暗的色块，观感差的就是这百分之十几。
 */
export function shade(color: string, k: number): string {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color.trim())
  if (!hex) return color
  const raw = hex[1].length === 3
    ? hex[1].split('').map((c) => c + c).join('')
    : hex[1]
  const part = (at: number) => parseInt(raw.slice(at, at + 2), 16)
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)))
  return `rgb(${clamp(part(0) * k)}, ${clamp(part(2) * k)}, ${clamp(part(4) * k)})`
}

/** 同一个颜色的半透明版：面积填充、渐变收尾都要它 */
export function withAlpha(color: string, alpha: number): string {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color.trim())
  if (!hex) return color
  const raw = hex[1].length === 3
    ? hex[1].split('').map((c) => c + c).join('')
    : hex[1]
  const part = (at: number) => parseInt(raw.slice(at, at + 2), 16)
  return `rgba(${part(0)}, ${part(2)}, ${part(4)}, ${alpha})`
}

/** 数字怎么写给人看：大数用千分位，整数不拖小数，小数留一位就够 */
export function fmt(value: unknown): string {
  const n = Number(value)
  if (!Number.isFinite(n)) return '—'
  if (Math.abs(n) >= 1000) return Math.round(n).toLocaleString('zh-CN')
  if (Number.isInteger(n)) return n.toLocaleString('zh-CN')
  return (Math.round(n * 10) / 10).toLocaleString('zh-CN')
}

/** 名字按可用宽度截断：窄卡里"驻马店"三个字塞不进两格，宁可写"驻马…"也别挤成一团 */
export function clip(text: string, limit: number): string {
  return text.length <= limit ? text : text.slice(0, Math.max(1, limit - 1)) + '…'
}
