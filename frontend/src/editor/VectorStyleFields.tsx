/** 点/线/面符号字段：功能区的「符号化」上下文页签和服务详情「可视化」页共用同一套字段，
 *  这样两处能调的东西永远一致；外层的布局（横排紧凑 / 竖排宽松）由各自主容器决定。 */
import type { MapDimension, VectorStyle } from '../contract/types'
import { LINE_DASHES, POINT_SHAPES } from '../domain/vectorStyle'

interface Props {
  style: VectorStyle
  onChange: (next: VectorStyle) => void
  disabled?: boolean
  /** 当前地图维度：二维地图里「3D 突起线」置灰不可选，三维地图才可选 */
  dimension?: MapDimension
}

const clamp = (value: number, min: number, max: number) =>
  Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : min

function RangeField(props: {
  label: string
  value: number
  min: number
  max: number
  step: number
  display: string
  disabled?: boolean
  onChange: (value: number) => void
}) {
  return (
    <label className="mgis-sym-field">
      <span className="mgis-sym-label">{props.label}</span>
      <span className="mgis-sym-ctl">
        <input type="range" min={props.min} max={props.max} step={props.step}
               value={props.value} disabled={props.disabled}
               aria-label={props.label}
               onChange={(event) => props.onChange(clamp(Number(event.target.value), props.min, props.max))} />
        <em>{props.display}</em>
      </span>
    </label>
  )
}

function ColorField(props: {
  label: string
  value: string
  disabled?: boolean
  onChange: (value: string) => void
}) {
  return (
    <label className="mgis-sym-field mgis-sym-field--color">
      <span className="mgis-sym-label">{props.label}</span>
      <span className="mgis-sym-ctl">
        <input type="color" value={props.value} disabled={props.disabled}
               aria-label={props.label} title={`${props.label} ${props.value}`}
               onChange={(event) => props.onChange(event.target.value)} />
      </span>
    </label>
  )
}

export function PointStyleFields({ style, onChange, disabled }: Props) {
  const point = style.point
  return (
    <div className="mgis-sym-fields mgis-sym-fields--point">
      <label className="mgis-sym-field">
        <span className="mgis-sym-label">形状</span>
        <span className="mgis-sym-ctl">
          <select className="mgis-sym-select" value={point.shape} disabled={disabled}
                  aria-label="点形状"
                  onChange={(event) => onChange({
                    ...style,
                    point: { ...point, shape: event.target.value as VectorStyle['point']['shape'] },
                  })}>
            {POINT_SHAPES.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select>
        </span>
      </label>
      <RangeField label="大小" value={point.size} min={4} max={20} step={1}
                  display={`${point.size}px`} disabled={disabled}
                  onChange={(size) => onChange({ ...style, point: { ...point, size } })} />
      <ColorField label="描边" value={point.color} disabled={disabled}
                  onChange={(color) => onChange({ ...style, point: { ...point, color } })} />
      <ColorField label="填充" value={point.fill} disabled={disabled}
                  onChange={(fill) => onChange({ ...style, point: { ...point, fill } })} />
      <RangeField label="不透明" value={point.opacity} min={0.1} max={1} step={0.05}
                  display={`${Math.round(point.opacity * 100)}%`} disabled={disabled}
                  onChange={(opacity) => onChange({ ...style, point: { ...point, opacity } })} />
    </div>
  )
}

export function LineStyleFields({ style, onChange, disabled, dimension }: Props) {
  const line = style.line
  const raised3d = line.raised3d === true
  const canRaise3d = dimension !== '2d'
  const raiseLocked = !canRaise3d || disabled
  return (
    <div className="mgis-sym-fields mgis-sym-fields--line">
      <ColorField label="颜色" value={line.color} disabled={disabled}
                  onChange={(color) => onChange({ ...style, line: { ...line, color } })} />
      <label className="mgis-sym-field">
        <span className="mgis-sym-label">线型</span>
        <span className="mgis-sym-ctl">
          <select className="mgis-sym-select" value={line.dash} disabled={disabled}
                  aria-label="线型"
                  onChange={(event) => onChange({
                    ...style,
                    line: { ...line, dash: event.target.value as VectorStyle['line']['dash'] },
                  })}>
            {LINE_DASHES.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select>
        </span>
      </label>
      <RangeField label="线宽" value={line.width} min={1} max={10} step={0.5}
                  display={`${line.width}px`} disabled={disabled}
                  onChange={(width) => onChange({ ...style, line: { ...line, width } })} />
      <RangeField label="不透明" value={line.opacity} min={0.1} max={1} step={0.05}
                  display={`${Math.round(line.opacity * 100)}%`} disabled={disabled}
                  onChange={(opacity) => onChange({ ...style, line: { ...line, opacity } })} />
      <label className={`mgis-sym-check${raiseLocked ? ' is-locked' : ''}`}
             title={canRaise3d
               ? '三维地图里把线拱起成离开球面的立体曲线；关闭则贴地显示'
               : '仅三维地图可用：二维地图里的线始终贴地绘制'}>
        <input type="checkbox" checked={raised3d} disabled={raiseLocked}
               aria-label="3D 突起线"
               onChange={(event) => onChange({
                 ...style,
                 line: { ...line, raised3d: event.target.checked },
               })} />
        <span>3D 突起线</span>
      </label>
    </div>
  )
}

export function PolygonStyleFields({ style, onChange, disabled }: Props) {
  const polygon = style.polygon
  return (
    <div className="mgis-sym-fields mgis-sym-fields--polygon">
      <ColorField label="描边" value={polygon.color} disabled={disabled}
                  onChange={(color) => onChange({ ...style, polygon: { ...polygon, color } })} />
      <ColorField label="填充" value={polygon.fill} disabled={disabled}
                  onChange={(fill) => onChange({ ...style, polygon: { ...polygon, fill } })} />
      <RangeField label="边宽" value={polygon.width} min={0} max={8} step={0.5}
                  display={`${polygon.width}px`} disabled={disabled}
                  onChange={(width) => onChange({ ...style, polygon: { ...polygon, width } })} />
      <RangeField label="填充度" value={polygon.fillOpacity} min={0} max={1} step={0.05}
                  display={`${Math.round(polygon.fillOpacity * 100)}%`} disabled={disabled}
                  onChange={(fillOpacity) => onChange({ ...style, polygon: { ...polygon, fillOpacity } })} />
      <RangeField label="不透明" value={polygon.opacity} min={0.1} max={1} step={0.05}
                  display={`${Math.round(polygon.opacity * 100)}%`} disabled={disabled}
                  onChange={(opacity) => onChange({ ...style, polygon: { ...polygon, opacity } })} />
    </div>
  )
}