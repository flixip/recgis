/** 空间索引弹窗：查看矢量源的 STRtree 索引规模、范围、缓存命中与重建耗时。 */
import { useEffect, useState } from 'react'
import { api } from '../contract/api'
import type { SpatialIndexDto } from '../contract/types'
import { Modal } from './Modal'
import type { VectorTarget } from './SpatialQueryDialog'

interface Props {
  targets: VectorTarget[]
  initialTargetId?: string | null
  onClose: () => void
}

const fmtTime = (seconds: number) => {
  if (!Number.isFinite(seconds) || seconds <= 0) return '—'
  try {
    return new Date(seconds * 1000).toLocaleTimeString('zh-CN', { hour12: false })
  } catch {
    return '—'
  }
}

const fmtBounds = (bounds: SpatialIndexDto['bounds']) => {
  if (!bounds) return '—'
  const [minx, miny, maxx, maxy] = bounds
  return `${minx.toFixed(5)}, ${miny.toFixed(5)} → ${maxx.toFixed(5)}, ${maxy.toFixed(5)}`
}

export function SpatialIndexDialog({ targets, initialTargetId, onClose }: Props) {
  const [targetId, setTargetId] = useState(() => (
    initialTargetId && targets.some((item) => item.id === initialTargetId)
      ? initialTargetId
      : (targets[0]?.id ?? '')
  ))
  const [info, setInfo] = useState<SpatialIndexDto | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const target = targets.find((item) => item.id === targetId)

  const load = async (rebuild: boolean, sourceTarget?: VectorTarget) => {
    const chosen = sourceTarget ?? target
    if (!chosen) return
    setBusy(true)
    setError(null)
    try {
      setInfo(await api.spatialIndex(chosen.source, rebuild))
    } catch (exc) {
      setError((exc as Error).message)
      setInfo(null)
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    if (target) void load(false, target)
    else setInfo(null)
    // 只在目标切换时读一次；重建走按钮
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetId])

  return (
    <Modal
      title="空间索引"
      subtitle="STRtree · 按文件指纹缓存"
      width={620}
      onClose={onClose}
      footer={(
        <>
          <span className="mgis-muted">
            索引缓存按文件修改时间 + 大小失效；源文件变了会自动重建
          </span>
          <span className="mgis-spacer" />
          <button className="mgis-btn" disabled={busy} onClick={onClose}>关闭</button>
          <button className="mgis-btn mgis-btn-primary" disabled={!target || busy}
                  onClick={() => void load(true)}>
            {busy ? '构建中…' : '重建索引'}
          </button>
        </>
      )}
    >
      <div className="mgis-modal-body mgis-spatial">
        {targets.length === 0 ? (
          <div className="mgis-spatial-empty">
            地图上还没有矢量图层或草稿，暂时没有可建索引的数据。
          </div>
        ) : (
          <>
            <div className="mgis-spatial-form">
              <label className="mgis-spatial-row">
                <span>矢量数据源</span>
                <select className="mgis-input" value={targetId}
                        onChange={(event) => {
                          if (event.target.value === targetId) return
                          setTargetId(event.target.value); setInfo(null); setError(null)
                        }}>
                  {targets.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
                </select>
              </label>
            </div>

            {error && <div className="mgis-modal-error">{error}</div>}

            {info && (
              <div className="mgis-index-card">
                <div className="mgis-index-hero">
                  <div>
                    <em>索引类型</em>
                    <b>{info.index}</b>
                  </div>
                  <div>
                    <em>要素总数</em>
                    <b>{info.count}</b>
                  </div>
                  <div>
                    <em>缓存状态</em>
                    <b className={info.cached ? 'is-cached' : 'is-built'}>
                      {info.cached ? '缓存命中' : `新建 · ${info.build_ms} ms`}
                    </b>
                  </div>
                </div>
                <dl className="mgis-index-list">
                  <div><dt>几何构成</dt><dd>
                    点 {info.geometry_counts.point} · 线 {info.geometry_counts.line} · 面 {info.geometry_counts.polygon}
                    {info.geometry_counts.other > 0 ? ` · 其它 ${info.geometry_counts.other}` : ''}
                  </dd></div>
                  <div><dt>数据源</dt><dd title={info.source}>{info.source}</dd></div>
                  <div><dt>经纬度范围</dt><dd>{fmtBounds(info.bounds)}</dd></div>
                  <div><dt>构建时刻</dt><dd>{fmtTime(info.created_at)} · {info.build_ms} ms</dd></div>
                </dl>
                <div className="mgis-index-note">
                  空间查询先用索引做包围盒粗筛，再做谓词精判；同一份文件只解析一次。
                </div>
              </div>
            )}
            {!info && busy && <div className="mgis-spatial-empty">正在构建空间索引…</div>}
          </>
        )}
      </div>
    </Modal>
  )
}