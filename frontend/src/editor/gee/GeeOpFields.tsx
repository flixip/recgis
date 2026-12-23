/** GEE 算子参数字段：按算子类型显示对应表单项，只负责展示与把修改交回父级。 */
import type { RefObject } from 'react'
import { META_OPS, type UIOp, type VectorChoice } from '../../domain/geeChain'
import { SearchIcon } from '../../view/icons'

export interface GeeOpSeed {
  datasetId: string
  title?: string
}

/** 哪些算子带参数字段；没有字段的算子在参数区显示一句说明 */
export const OPS_WITH_FIELDS: ReadonlySet<UIOp['op']> = new Set<UIOp['op']>([
  'imageCollection', 'image', 'filterMetadata', 'select', 'clip', 'visualize', 'autovisualize',
])

function VectorSelect(props: {
  value: string
  choices: VectorChoice[]
  disabled?: boolean
  onChange: (value: string) => void
  placeholder?: string
}) {
  return (
    <select className="mgis-input" value={props.value} disabled={props.disabled}
            onChange={(event) => props.onChange(event.target.value)}>
      <option value="">{props.placeholder ?? '选择地图上的矢量图层…'}</option>
      {props.choices.map((choice) => (
        <option key={choice.id} value={choice.id}>
          {choice.name}（{choice.kindLabel}{choice.frozen ? ' · 已冻结' : ''}）
        </option>
      ))}
    </select>
  )
}

interface Props {
  inst: UIOp
  vectors: VectorChoice[]
  disabled: boolean
  datasetRef: RefObject<HTMLInputElement | null>
  initial?: GeeOpSeed | null
  updateOp: (uid: string, patch: Partial<UIOp>) => void
}

export function GeeOpFields({
  inst, vectors, disabled, datasetRef, initial, updateOp,
}: Props) {
  switch (inst.op) {
    case 'imageCollection':
      return (
        <>
          <label className="mgis-gee-field is-wide">
            <span>数据集 ID</span>
            <div className="mgis-gee-svc-datasetline">
              <div className="mgis-gee-searchbox">
                <SearchIcon size={14} />
                <input ref={datasetRef} className="mgis-gee-input"
                       value={inst.datasetId ?? ''} disabled={disabled}
                       placeholder="如 COPERNICUS/S2_SR_HARMONIZED"
                       aria-label="GEE 数据集 ID"
                       onChange={(event) => updateOp(inst.uid, { datasetId: event.target.value })} />
              </div>
            </div>
            {initial?.title && initial.datasetId === (inst.datasetId ?? '').trim() && (
              <em>{initial.title}</em>
            )}
          </label>
          <label className="mgis-gee-field">
            <span>开始日期</span>
            <input className="mgis-input" type="date" value={inst.start ?? ''} disabled={disabled}
                   onChange={(event) => updateOp(inst.uid, { start: event.target.value })} />
          </label>
          <label className="mgis-gee-field">
            <span>结束日期（不含）</span>
            <input className="mgis-input" type="date" value={inst.end ?? ''} disabled={disabled}
                   onChange={(event) => updateOp(inst.uid, { end: event.target.value })} />
          </label>
          <div className="mgis-gee-fieldrow">
            <label className="mgis-gee-field">
              <span>空间范围（矢量图层）</span>
              <VectorSelect value={inst.vectorId ?? ''} choices={vectors} disabled={disabled}
                            placeholder={vectors.length > 0 ? '选择矢量图层…' : '地图上还没有矢量图层'}
                            onChange={(value) => updateOp(inst.uid, { vectorId: value })} />
              <em>点 / 线 / 面都可以；选中时的几何会冻结进服务，之后改矢量文件不影响。</em>
            </label>
            <label className="mgis-gee-field">
              <span>场景数量上限</span>
              <input className="mgis-input" type="number" min={1} max={1000000} value={inst.limit ?? ''}
                     disabled={disabled}
                     onChange={(event) => updateOp(inst.uid, { limit: event.target.value })} />
              <em>默认 500，不排序</em>
            </label>
          </div>
        </>
      )
    case 'image':
      return (
        <label className="mgis-gee-field is-wide">
          <span>数据集 ID</span>
          <div className="mgis-gee-svc-datasetline">
            <div className="mgis-gee-searchbox">
              <SearchIcon size={14} />
              <input ref={datasetRef} className="mgis-gee-input"
                     value={inst.datasetId ?? ''} disabled={disabled}
                     placeholder="如 COPERNICUS/S2_SR_HARMONIZED"
                     aria-label="GEE 数据集 ID"
                     onChange={(event) => updateOp(inst.uid, { datasetId: event.target.value })} />
            </div>
          </div>
          {initial?.title && initial.datasetId === (inst.datasetId ?? '').trim() && (
            <em>{initial.title}</em>
          )}
          <em>单景 Image 数据源；后面可接波段选择、裁剪、可视化等算子。</em>
        </label>
      )
    case 'filterMetadata':
      return (
        <>
          <label className="mgis-gee-field">
            <span>属性名</span>
            <input className="mgis-input" value={inst.prop ?? ''} disabled={disabled}
                   placeholder="如 CLOUDY_PIXEL_PERCENTAGE"
                   onChange={(event) => updateOp(inst.uid, { prop: event.target.value })} />
          </label>
          <label className="mgis-gee-field">
            <span>比较方式</span>
            <select className="mgis-input" value={inst.metaOp ?? 'equals'} disabled={disabled}
                    onChange={(event) => updateOp(inst.uid, { metaOp: event.target.value })}>
              {META_OPS.map((item) => (
                <option key={item.value} value={item.value}>{item.label}</option>
              ))}
            </select>
          </label>
          <label className="mgis-gee-field is-wide">
            <span>比较值</span>
            <input className="mgis-input" value={inst.metaValue ?? ''} disabled={disabled}
                   placeholder="如 20 / true / COLLECTING"
                   onChange={(event) => updateOp(inst.uid, { metaValue: event.target.value })} />
            <em>数字、true/false、字符串自动识别。</em>
          </label>
        </>
      )
    case 'select':
      return (
        <label className="mgis-gee-field is-wide">
          <span>波段名（逗号分隔）</span>
          <input className="mgis-input" value={inst.bands ?? ''} disabled={disabled}
                 placeholder="如 B4, B3, B2"
                 onChange={(event) => updateOp(inst.uid, { bands: event.target.value })} />
        </label>
      )
    case 'clip': {
      const mode = inst.clipMode ?? 'same'
      const polygonChoices = vectors.filter((item) => item.polygonOnly)
      return (
        <>
          <label className="mgis-gee-field">
            <span>裁剪范围</span>
            <select className="mgis-input" value={mode} disabled={disabled}
                    onChange={(event) => updateOp(inst.uid, {
                      clipMode: event.target.value as 'same' | 'custom',
                    })}>
              <option value="same">同影像集合范围</option>
              <option value="custom">另选面图层…</option>
            </select>
          </label>
          {mode === 'custom' && (
            <label className="mgis-gee-field">
              <span>面图层</span>
              <VectorSelect value={inst.clipVectorId ?? ''} choices={polygonChoices}
                            disabled={disabled}
                            placeholder={polygonChoices.length > 0
                              ? '选择面图层…' : '地图上还没有面状矢量图层'}
                            onChange={(value) => updateOp(inst.uid, { clipVectorId: value })} />
            </label>
          )}
        </>
      )
    }
    case 'visualize':
      return (
        <>
          <label className="mgis-gee-field">
            <span>图层名（可选）</span>
            <input className="mgis-input" value={inst.layerName ?? ''} disabled={disabled}
                   placeholder="默认如 可视化 1"
                   onChange={(event) => updateOp(inst.uid, { layerName: event.target.value })} />
          </label>
          <label className="mgis-gee-field">
            <span>波段 bands（可选）</span>
            <input className="mgis-input" value={inst.bands ?? ''} disabled={disabled}
                   placeholder="如 B4, B3, B2"
                   onChange={(event) => updateOp(inst.uid, { bands: event.target.value })} />
          </label>
          <label className="mgis-gee-field">
            <span>最小值 min（可选）</span>
            <input className="mgis-input" value={inst.min ?? ''} disabled={disabled}
                   placeholder="单个值或逗号分隔"
                   onChange={(event) => updateOp(inst.uid, { min: event.target.value })} />
          </label>
          <label className="mgis-gee-field">
            <span>最大值 max（可选）</span>
            <input className="mgis-input" value={inst.max ?? ''} disabled={disabled}
                   placeholder="单个值或逗号分隔"
                   onChange={(event) => updateOp(inst.uid, { max: event.target.value })} />
          </label>
          <label className="mgis-gee-field">
            <span>gamma（可选）</span>
            <input className="mgis-input" value={inst.gamma ?? ''} disabled={disabled}
                   placeholder="如 1.2"
                   onChange={(event) => updateOp(inst.uid, { gamma: event.target.value })} />
          </label>
          <label className="mgis-gee-field">
            <span>调色板 palette（可选）</span>
            <input className="mgis-input" value={inst.palette ?? ''} disabled={disabled}
                   placeholder="black, red, yellow, white"
                   onChange={(event) => updateOp(inst.uid, { palette: event.target.value })} />
            <em>palette 只用于单波段：bands 里只能选 1 个（或留空让 GEE 取首波段）。</em>
          </label>
        </>
      )
    case 'autovisualize':
      return (
        <>
          <label className="mgis-gee-field">
            <span>图层名（可选）</span>
            <input className="mgis-input" value={inst.layerName ?? ''} disabled={disabled}
                   placeholder="默认如 自动拉伸 1"
                   onChange={(event) => updateOp(inst.uid, { layerName: event.target.value })} />
          </label>
          <label className="mgis-gee-field">
            <span>波段 bands（可选）</span>
            <input className="mgis-input" value={inst.bands ?? ''} disabled={disabled}
                   placeholder="留空默认最多前 3 个波段"
                   onChange={(event) => updateOp(inst.uid, { bands: event.target.value })} />
          </label>
          <label className="mgis-gee-field is-wide">
            <span>调色板 palette（可选）</span>
            <input className="mgis-input" value={inst.palette ?? ''} disabled={disabled}
                   placeholder="black, red, yellow, white"
                   onChange={(event) => updateOp(inst.uid, { palette: event.target.value })} />
            <em>在影像集合的空间范围（或 clip）内采样直方图，按每波段 2%–98% 分位自动定 min/max，不需要填拉伸。</em>
          </label>
        </>
      )
    default:
      return null
  }
}