/** 窗格内边那条能拖的缝：拖它改这一列有多宽。
 *
 *  为什么不做成"每条边都能拉"：窗格是一整列，上下边是屏幕边，外边贴着工作区边缘，
 *  只有朝地图的那条内边有"多宽"这回事。所以每个窗格就一条手柄，位置由它在哪边决定。
 *
 *  拖动只改渲染用的宽度（外面存一份临时值），松手才写偏好——不然每移一像素都落一次
 *  localStorage，滚动条都能听出来卡。键盘也能调：聚焦手柄后按 ← → 一次 12px。
 */
import { useRef } from 'react'

export function PaneResizer(props: {
  /** 窗格贴哪边：左边的窗格，内边在右；右边的窗格，内边在左 */
  side: 'left' | 'right'
  /** 现在的宽度（拖动起点） */
  width: number
  min: number
  max: number
  /** 拖动中，每一帧都会来 */
  onDrag: (width: number) => void
  /** 松手 / 键盘调完：这一次要落盘 */
  onDone: (width: number) => void
}) {
  const start = useRef<{ x: number; width: number; last: number } | null>(null)
  const clamp = (value: number) => Math.min(props.max, Math.max(props.min, Math.round(value)))
  /** 往右拖：左边的窗格变宽、右边的窗格变窄 */
  const widthAt = (clientX: number, from: { x: number; width: number }) =>
    clamp(from.width + (clientX - from.x) * (props.side === 'left' ? 1 : -1))

  return (
    <div className="mgis-pane-resize" role="separator" aria-orientation="vertical"
         aria-label="拖动改窗格宽度" aria-valuenow={props.width}
         aria-valuemin={props.min} aria-valuemax={props.max}
         tabIndex={0}
         title="拖动改宽度（聚焦后也可用 ← →）"
         onPointerDown={(event) => {
           event.preventDefault()
           event.currentTarget.setPointerCapture(event.pointerId)
           start.current = { x: event.clientX, width: props.width, last: props.width }
         }}
         onPointerMove={(event) => {
           const from = start.current
           if (!from) return
           const next = widthAt(event.clientX, from)
           from.last = next
           props.onDrag(next)
         }}
         onPointerUp={() => {
           const from = start.current
           if (!from) return
           start.current = null
           props.onDone(from.last)
         }}
         onPointerCancel={() => { start.current = null }}
         onKeyDown={(event) => {
           const step = event.shiftKey ? 40 : 12
           const grow = props.side === 'left' ? 'ArrowRight' : 'ArrowLeft'
           const shrink = props.side === 'left' ? 'ArrowLeft' : 'ArrowRight'
           if (event.key !== grow && event.key !== shrink) return
           event.preventDefault()
           const next = clamp(props.width + (event.key === grow ? step : -step))
           props.onDrag(next)
           props.onDone(next)
         }} />
  )
}