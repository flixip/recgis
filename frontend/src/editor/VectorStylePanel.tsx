/** 符号化面板：点/线/面各自的形状、颜色、线宽、填充，改动立即写回草稿或矢量图层。 */
import { useMemo, useState } from 'react'
import type { Layer, VectorStyle } from '../contract/types'
import {
  LINE_DASHES, POINT_SHAPES, defaultVectorStyle, styleOfLayer,
} from '../domain/vectorStyle'
import { DRAFT_LAYER_ID } from './state/useVectorEditor'

interface Props {
  layers: Layer[]
  activeId: string | null
  draftCount: number
  draftStyle: VectorStyle
  onDraftStyle: (next: VectorStyle) => void
  onLayerStyle: (layerId: string, next: VectorStyle) => void
  onClose: () => void
}

const clamp = (value: number, min: number, max: number) =>
  Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : min

export function VectorStylePanel({
  layers, activeId, draftCount, draftStyle, onDraftStyle, onLayerStyle, onClose,
}: Props) {
  const vectorLayers = useMemo(() => layers.filter((layer) => layer.kind === 'vector'), [layers])
  const options = useMemo(() => {
    const list: { id: string; label: string }[] = []
    if (draftCount > 0) list.push({ id: DRAFT_LAYER_ID, label: `绘图草稿（${draftCount} 个要素）` })
    for (const layer of vectorLayers) {
      list.push({
        id: layer.id,
        label: layer.sublayerName ? `${layer.service.name} · ${layer.sublayerName}` : layer.service.name,
      })
    }
    return list
  }, [draftCount, vectorLayers])

  const [picked, setPicked] = useState(() => (
    draftCount > 0 ? DRAFT_LAYER_ID : (vectorLayers.find((layer) => layer.id === activeId)?.id ?? vectorLayers[0]?.id ?? '')
  ))
  const targetId = options.some((item) => item.id === picked)
    ? picked
    : (options.find((item) => item.id === activeId)?.id ?? options[0]?.id ?? '')
  const draftTarget = targetId === DRAFT_LAYER_ID
  const targetLayer = vectorLayers.find((layer) => layer.id === targetId) ?? null
  const style = draftTarget ? draftStyle : styleOfLayer(targetLayer ?? { color: '#2f6fed' })

  if (!targetId) {
    return (
      <div className="mgis-style-panel" role="dialog" aria-label="符号化">
        <div className="mgis-style-head">
          <b>符号化</b>
          <button className="mgis-style-x" title="关闭" onClick={onClose}>×</button>
        </div>
        <div className="mgis-style-empty">地图上还没有矢量图层或草稿。<br />先用「编辑 → 点 / 折线 / 面」画几个要素，或添加一份矢量数据。</div>
      </div>
    )
  }

  const commit = (next: VectorStyle) => {
    if (draftTarget) onDraftStyle(next)
    else if (targetLayer) onLayerStyle(targetLayer.id, next)
  }

  return (
    <div className="mgis-style-panel" role="dialog" aria-label="符号化">
      <div className="mgis-style-head">
        <b>符号化</b>
        <button className="mgis-style-x" title="关闭" onClick={onClose}>×</button>
      </div>
      <label className="mgis-style-target">
        <span>作用于</span>
        <select className="mgis-input" value={targetId}
                onChange={(event) => setPicked(event.target.value)}>
          {options.map((item) => (
            <option key={item.id} value={item.id}>{item.label}</option>
          ))}
        </select>
      </label>

      <div className="mgis-style-scroll">
        <section className="mgis-style-sec">
          <header><i style={{ background: style.point.fill }} />点符号</header>
          <label className="mgis-style-row">
            <span>形状</span>
            <select className="mgis-input" value={style.point.shape}
                    onChange={(event) => commit({
                      ...style,
                      point: { ...style.point, shape: event.target.value as VectorStyle['point']['shape'] },
                    })}>
              {POINT_SHAPES.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
            </select>
          </label>
          <label className="mgis-style-row">
            <span>大小</span>
            <input type="range" min={4} max={20} step={1} value={style.point.size}
                   onChange={(event) => commit({
                     ...style, point: { ...style.point, size: clamp(Number(event.target.value), 4, 20) },
                   })} />
            <em>{style.point.size}px</em>
          </label>
          <div className="mgis-style-row">
            <span>描边</span>
            <input type="color" value={style.point.color}
                   onChange={(event) => commit({ ...style, point: { ...style.point, color: event.target.value } })} />
            <span className="mgis-style-sub">填充</span>
            <input type="color" value={style.point.fill}
                   onChange={(event) => commit({ ...style, point: { ...style.point, fill: event.target.value } })} />
          </div>
          <label className="mgis-style-row">
            <span>不透明</span>
            <input type="range" min={0.1} max={1} step={0.05} value={style.point.opacity}
                   onChange={(event) => commit({
                     ...style, point: { ...style.point, opacity: clamp(Number(event.target.value), 0, 1) },
                   })} />
            <em>{Math.round(style.point.opacity * 100)}%</em>
          </label>
        </section>

        <section className="mgis-style-sec">
          <header><i style={{ background: style.line.color }} />线符号</header>
          <div className="mgis-style-row">
            <span>颜色</span>
            <input type="color" value={style.line.color}
                   onChange={(event) => commit({ ...style, line: { ...style.line, color: event.target.value } })} />
            <span className="mgis-style-sub">线型</span>
            <select className="mgis-input" value={style.line.dash}
                    onChange={(event) => commit({
                      ...style, line: { ...style.line, dash: event.target.value as VectorStyle['line']['dash'] },
                    })}>
              {LINE_DASHES.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
            </select>
          </div>
          <label className="mgis-style-row">
            <span>线宽</span>
            <input type="range" min={1} max={10} step={0.5} value={style.line.width}
                   onChange={(event) => commit({
                     ...style, line: { ...style.line, width: clamp(Number(event.target.value), 1, 10) },
                   })} />
            <em>{style.line.width}px</em>
          </label>
          <label className="mgis-style-row">
            <span>不透明</span>
            <input type="range" min={0.1} max={1} step={0.05} value={style.line.opacity}
                   onChange={(event) => commit({
                     ...style, line: { ...style.line, opacity: clamp(Number(event.target.value), 0, 1) },
                   })} />
            <em>{Math.round(style.line.opacity * 100)}%</em>
          </label>
        </section>

        <section className="mgis-style-sec">
          <header><i style={{ background: style.polygon.fill }} />面符号</header>
          <div className="mgis-style-row">
            <span>描边</span>
            <input type="color" value={style.polygon.color}
                   onChange={(event) => commit({ ...style, polygon: { ...style.polygon, color: event.target.value } })} />
            <span className="mgis-style-sub">填充</span>
            <input type="color" value={style.polygon.fill}
                   onChange={(event) => commit({ ...style, polygon: { ...style.polygon, fill: event.target.value } })} />
          </div>
          <label className="mgis-style-row">
            <span>边宽</span>
            <input type="range" min={0} max={8} step={0.5} value={style.polygon.width}
                   onChange={(event) => commit({
                     ...style, polygon: { ...style.polygon, width: clamp(Number(event.target.value), 0, 8) },
                   })} />
            <em>{style.polygon.width}px</em>
          </label>
          <label className="mgis-style-row">
            <span>填充度</span>
            <input type="range" min={0} max={1} step={0.05} value={style.polygon.fillOpacity}
                   onChange={(event) => commit({
                     ...style, polygon: { ...style.polygon, fillOpacity: clamp(Number(event.target.value), 0, 1) },
                   })} />
            <em>{Math.round(style.polygon.fillOpacity * 100)}%</em>
          </label>
          <label className="mgis-style-row">
            <span>不透明</span>
            <input type="range" min={0.1} max={1} step={0.05} value={style.polygon.opacity}
                   onChange={(event) => commit({
                     ...style, polygon: { ...style.polygon, opacity: clamp(Number(event.target.value), 0, 1) },
                   })} />
            <em>{Math.round(style.polygon.opacity * 100)}%</em>
          </label>
        </section>
      </div>
      <button className="mgis-link mgis-style-reset"
              onClick={() => commit(defaultVectorStyle(targetLayer?.color ?? draftStyle.polygon.fill))}>
        恢复默认样式
      </button>
    </div>
  )
}