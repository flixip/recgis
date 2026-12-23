/** 空间分析弹窗：缓冲区 / 裁剪 / 相交 / 合并 / 差集，结果可加入草稿或另存为文件。 */
import { useMemo, useState } from 'react'
import { api } from '../contract/api'
import type { SpatialAnalysisDto, SpatialAnalysisOp } from '../contract/types'
import { Modal } from './Modal'
import type { VectorTarget } from './SpatialQueryDialog'

interface Props {
  targets: VectorTarget[]
  onClose: () => void
  onShowOnMap: (result: SpatialAnalysisDto) => void
  onSave: (result: SpatialAnalysisDto) => void
}

const OPS: { id: SpatialAnalysisOp; label: string; hint: string; binary: boolean }[] = [
  { id: 'buffer', label: '缓冲区', hint: '按给定距离（米）把要素向外扩一圈', binary: false },
  { id: 'clip', label: '裁剪', hint: '用 B 的面范围裁剪 A，保留 A 落在 B 里的部分', binary: true },
  { id: 'intersect', label: '相交', hint: '保留 A 与 B 重叠的部分（属性合并）', binary: true },
  { id: 'union', label: '合并', hint: '把 A 与 B 叠在一起合并成一份要素', binary: true },
  { id: 'difference', label: '差集', hint: 'A 减去与 B 重叠的部分（擦除）', binary: true },
]

const fmtArea = (area: number) => (area >= 1e6 ? `${(area / 1e6).toFixed(3)} km²` : `${area.toFixed(1)} m²`)
const fmtLength = (length: number) => (length >= 1000 ? `${(length / 1000).toFixed(3)} km` : `${length.toFixed(1)} m`)

export function SpatialAnalysisDialog({ targets, onClose, onShowOnMap, onSave }: Props) {
  const [op, setOp] = useState<SpatialAnalysisOp>('buffer')
  const [aId, setAId] = useState(targets[0]?.id ?? '')
  const [bId, setBId] = useState(targets[1]?.id ?? targets[0]?.id ?? '')
  const [distance, setDistance] = useState('1000')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<SpatialAnalysisDto | null>(null)

  const current = useMemo(() => OPS.find((item) => item.id === op) ?? OPS[0], [op])
  const sourceA = targets.find((item) => item.id === aId)
  const sourceB = targets.find((item) => item.id === bId)
  const needsTwo = current.binary
  const canRun = !!sourceA && (!needsTwo || (!!sourceB && sourceB.id !== sourceA.id)) && !busy

  const resetResult = () => { setResult(null); setError(null) }

  const run = async () => {
    if (!sourceA) return
    if (needsTwo && (!sourceB || sourceB.id === sourceA.id)) {
      setError('请选择两个不同的数据源（A 与 B）')
      return
    }
    let meters: number | undefined
    if (op === 'buffer') {
      meters = Number(distance)
      if (!Number.isFinite(meters) || meters <= 0) {
        setError('缓冲区距离要填大于 0 的数字（单位：米）')
        return
      }
    }
    setBusy(true)
    setError(null)
    setResult(null)
    try {
      const data = await api.spatialAnalysis({
        op,
        source_a: sourceA.source,
        source_b: needsTwo && sourceB ? sourceB.source : null,
        distance: meters,
      })
      setResult(data)
    } catch (exc) {
      setError((exc as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      title="空间分析"
      subtitle="缓冲区 / 裁剪 / 相交 / 合并 / 差集"
      width={640}
      onClose={onClose}
      footer={(
        <>
          <span className="mgis-muted">
            距离与面积按数据所在 UTM 带以米计算，结果统一输出 WGS84
          </span>
          <span className="mgis-spacer" />
          <button className="mgis-btn" disabled={busy} onClick={onClose}>关闭</button>
          <button className="mgis-btn mgis-btn-primary" disabled={!canRun} onClick={() => void run()}>
            {busy ? '计算中…' : '运行分析'}
          </button>
        </>
      )}
    >
      <div className="mgis-modal-body mgis-spatial">
        {targets.length === 0 ? (
          <div className="mgis-spatial-empty">
            地图上还没有矢量图层或草稿，先添加数据或画几个要素再做空间分析。
          </div>
        ) : (
          <>
            <div className="mgis-spatial-form">
              <div className="mgis-op-tabs" role="tablist" aria-label="空间分析算子">
                {OPS.map((item) => (
                  <button key={item.id}
                          className={`mgis-op-tab${op === item.id ? ' is-on' : ''}`}
                          title={item.hint}
                          onClick={() => { setOp(item.id); resetResult() }}>
                    {item.label}
                  </button>
                ))}
              </div>
              <div className="mgis-spatial-note">{current.hint}</div>

              <label className="mgis-spatial-row">
                <span>{needsTwo ? '数据源 A' : '输入数据'}</span>
                <select className="mgis-input" value={aId}
                        onChange={(event) => { setAId(event.target.value); resetResult() }}>
                  {targets.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
                </select>
              </label>

              {needsTwo ? (
                <label className="mgis-spatial-row">
                  <span>数据源 B</span>
                  <select className="mgis-input" value={bId}
                          onChange={(event) => { setBId(event.target.value); resetResult() }}>
                    <option value="">选择第二个数据源…</option>
                    {targets.filter((item) => item.id !== aId).map((item) => (
                      <option key={item.id} value={item.id}>{item.label}</option>
                    ))}
                  </select>
                </label>
              ) : (
                <label className="mgis-spatial-row">
                  <span>缓冲距离</span>
                  <input className="mgis-input" type="number" min={1} step={100} value={distance}
                         onChange={(event) => { setDistance(event.target.value); resetResult() }} />
                  <em className="mgis-spatial-unit">米</em>
                </label>
              )}
              {needsTwo && targets.length < 2 && (
                <div className="mgis-spatial-note">
                  这个算子需要地图上至少有两个矢量数据源（图层或草稿）；当前只有 {targets.length} 个。
                </div>
              )}
            </div>

            {error && <div className="mgis-modal-error">{error}</div>}

            {result && (
              <div className="mgis-analysis-result">
                <div className="mgis-analysis-grid">
                  <div className="mgis-analysis-stat">
                    <em>结果要素</em><b>{result.result_count}</b>
                    <span>输入 {result.input_count}{result.second_count !== null ? ` + ${result.second_count}` : ''}</span>
                  </div>
                  {result.area_m2 > 0 && (
                    <div className="mgis-analysis-stat">
                      <em>总面积</em><b>{fmtArea(result.area_m2)}</b>
                    </div>
                  )}
                  {result.length_m > 0 && (
                    <div className="mgis-analysis-stat">
                      <em>总长度</em><b>{fmtLength(result.length_m)}</b>
                    </div>
                  )}
                  <div className="mgis-analysis-stat">
                    <em>耗时</em><b>{result.elapsed_ms} ms</b>
                  </div>
                </div>
                <div className="mgis-analysis-counts">
                  几何构成：点 {result.geometry_counts.point} · 线 {result.geometry_counts.line} · 面 {result.geometry_counts.polygon}
                  {result.geometry_counts.other > 0 ? ` · 其它 ${result.geometry_counts.other}` : ''}
                </div>
                <div className="mgis-analysis-actions">
                  <button className="mgis-btn" onClick={() => onShowOnMap(result)}>
                    显示到地图（加入草稿）
                  </button>
                  <button className="mgis-btn" onClick={() => onSave(result)}>
                    保存为文件…
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </Modal>
  )
}