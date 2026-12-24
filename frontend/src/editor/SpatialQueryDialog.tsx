/** 空间查询弹窗：选目标图层与谓词，用拾取点/框选/当前视野/已选要素发起 STRtree 查询。 */
import type { SpatialQueryDto, SpatialSourceDto } from '../contract/types'
import { Modal } from './Modal'

export interface VectorTarget {
  id: string
  label: string
  source: SpatialSourceDto
}

interface Props {
  targets: VectorTarget[]
  targetId: string
  onTargetId: (id: string) => void
  predicate: 'intersects' | 'within' | 'contains'
  onPredicate: (value: 'intersects' | 'within' | 'contains') => void
  result: SpatialQueryDto | null
  error: string | null
  busy: boolean
  hasSelection: boolean
  viewportAvailable: boolean
  onPickPoint: () => void
  onPickBox: () => void
  onRunViewport: () => void
  onRunSelected: () => void
  onAddToDraft: () => void
  onClose: () => void
}

const PREDICATES: { id: 'intersects' | 'within' | 'contains'; label: string; hint: string }[] = [
  { id: 'intersects', label: '相交（intersects）', hint: '要素与查询范围有接触就算' },
  { id: 'within', label: '落在范围内（within）', hint: '要素完全落在查询范围里' },
  { id: 'contains', label: '包含查询对象（contains）', hint: '要素完全包住查询范围/查询点' },
]

const TYPE_LABEL: Record<string, string> = {
  Point: '点', MultiPoint: '多点', LineString: '线', MultiLineString: '多线',
  Polygon: '面', MultiPolygon: '多面',
}

const previewOf = (properties: Record<string, unknown> | null): string => {
  if (!properties) return '无属性'
  const entries = Object.entries(properties).slice(0, 4)
  if (entries.length === 0) return '无属性'
  return entries.map(([key, value]) => `${key}: ${value === null || value === undefined ? '—' : String(value)}`).join(' · ')
}

export function SpatialQueryDialog({
  targets, targetId, onTargetId, predicate, onPredicate, result, error, busy,
  hasSelection, viewportAvailable, onPickPoint, onPickBox, onRunViewport, onRunSelected,
  onAddToDraft, onClose,
}: Props) {
  const target = targets.find((item) => item.id === targetId)
  const rows = result?.matches.features.slice(0, 150) ?? []

  return (
    <Modal
      title="空间查询"
      subtitle={target ? `目标：${target.label}` : '还没有可查询的矢量数据'}
      width={560}
      onClose={onClose}
      footer={(
        <>
          <span className="mgis-muted">
            {result
              ? `索引扫描 ${result.source_count} 个要素 · 命中 ${result.count} 个 (${result.elapsed_ms} ms)`
              : '查询在后端走 STRtree 空间索引'}
          </span>
          <span className="mgis-spacer" />
          <button className="mgis-btn" disabled={busy} onClick={onClose}>关闭</button>
          <button className="mgis-btn mgis-btn-primary"
                  disabled={busy || !result || result.count === 0}
                  onClick={onAddToDraft}>
            命中结果加入草稿
          </button>
        </>
      )}
    >
      <div className="mgis-modal-body mgis-spatial">
        {targets.length === 0 ? (
          <div className="mgis-spatial-empty">
            地图上还没有矢量图层，草稿也是空的。<br />
            先在「编辑」里画几个要素，或从「数据」添加一份矢量服务。
          </div>
        ) : (
          <>
            <div className="mgis-spatial-form">
              <label className="mgis-spatial-row">
                <span>查询目标</span>
                <select className="mgis-input" value={targetId}
                        onChange={(event) => onTargetId(event.target.value)}>
                  {targets.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
                </select>
              </label>
              <label className="mgis-spatial-row">
                <span>空间关系</span>
                <select className="mgis-input" value={predicate}
                        onChange={(event) => onPredicate(event.target.value as typeof predicate)}>
                  {PREDICATES.map((item) => (
                    <option key={item.id} value={item.id} title={item.hint}>{item.label}</option>
                  ))}
                </select>
              </label>
              <div className="mgis-spatial-modes">
                <button className="mgis-btn" disabled={busy} onClick={onPickPoint}
                        title="临时关掉弹窗，在地图上点一个位置作为查询几何">
                  在地图上拾取点
                </button>
                <button className="mgis-btn" disabled={busy} onClick={onPickBox}
                        title="临时关掉弹窗，在地图上拖一个矩形范围">
                  在地图上框选范围
                </button>
                <button className="mgis-btn" disabled={busy || !viewportAvailable}
                        title={viewportAvailable ? '用当前地图视野范围去查' : '3D 地图暂不支持视野范围查询'}
                        onClick={onRunViewport}>
                  当前视野范围
                </button>
                <button className="mgis-btn" disabled={busy || !hasSelection}
                        title={hasSelection ? '用当前选中的要素作为查询几何' : '先在地图上选择一个要素'}
                        onClick={onRunSelected}>
                  用已选要素
                </button>
              </div>
              <div className="mgis-spatial-note">
                {PREDICATES.find((item) => item.id === predicate)?.hint}
                {' · '}发起查询后可以关闭弹窗，地图上的命中高亮会保留，切换条件或重新查询时自动清除。
              </div>
            </div>

            {error && <div className="mgis-modal-error">{error}</div>}
            {busy && <div className="mgis-spatial-empty">正在查询…</div>}

            {result && (
              <div className="mgis-spatial-result">
                <div className="mgis-spatial-stats">
                  <span>命中 <b>{result.count}</b> 个要素</span>
                  {result.truncated && <em>返回前 {result.returned} 个</em>}
                  <span className="mgis-spacer" />
                  <span className="mgis-muted" title={result.source}>查询源：{result.source}</span>
                </div>
                <ul className="mgis-spatial-list">
                  {rows.map((feature, index) => (
                    <li key={`${feature.id ?? index}-${index}`} className="mgis-spatial-item">
                      <span className="mgis-spatial-item-id">#{feature.id ?? index}</span>
                      <span className="mgis-tag">{TYPE_LABEL[feature.geometry?.type ?? ''] ?? feature.geometry?.type ?? '—'}</span>
                      <span className="mgis-spatial-item-props" title={previewOf(feature.properties)}>
                        {previewOf(feature.properties)}
                      </span>
                    </li>
                  ))}
                  {rows.length === 0 && <li className="mgis-tree-empty">没有命中的要素</li>}
                </ul>
                {result.returned > rows.length && (
                  <div className="mgis-spatial-note">只列出前 {rows.length} 条，加入草稿时仍会带上返回的全部 {result.returned} 个要素。</div>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </Modal>
  )
}