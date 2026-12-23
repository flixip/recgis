/** 地图上的选中要素卡：只在选中要素时出现，不常驻操作提示。 */
import type { SelectedFeature } from '../view/map/types'

interface Props {
  selected: SelectedFeature | null
  selectionLayerName: string
  canDeleteSelected: boolean
  onDeleteSelected: () => void
  onClearSelection: () => void
}

const GEOM_LABEL: Record<string, string> = {
  Point: '点', MultiPoint: '多点', LineString: '折线', MultiLineString: '多线',
  Polygon: '面', MultiPolygon: '多面', GeometryCollection: '几何集合',
}

const fmt = (value: unknown): string => {
  if (value === null || value === undefined) return '—'
  if (typeof value === 'object') {
    try { return JSON.stringify(value) } catch { return String(value) }
  }
  return String(value)
}

export function VectorEditHud({
  selected, selectionLayerName, canDeleteSelected, onDeleteSelected, onClearSelection,
}: Props) {
  if (!selected) return null
  const properties = Object.entries(selected.properties ?? {}).slice(0, 7)

  return (
    <div className="mgis-edit-hud" aria-live="polite">
      <div className="mgis-select-card">
        <div className="mgis-select-head">
          <b>已选要素</b>
          <span className="mgis-tag">{selectionLayerName}</span>
          <em>{GEOM_LABEL[selected.geometry.type] ?? selected.geometry.type}</em>
          <button className="mgis-select-x" title="取消选择" onClick={onClearSelection}>×</button>
        </div>
        <div className="mgis-select-props">
          {properties.length === 0 && <span className="mgis-muted">没有属性字段</span>}
          {properties.map(([key, value]) => (
            <div className="mgis-select-prop" key={key}>
              <span>{key}</span><b title={fmt(value)}>{fmt(value)}</b>
            </div>
          ))}
          {Object.keys(selected.properties ?? {}).length > 7 && (
            <span className="mgis-muted">只显示前 7 个字段</span>
          )}
        </div>
        {canDeleteSelected && (
          <div className="mgis-select-actions">
            <button className="mgis-btn mgis-btn-sm mgis-btn-danger" onClick={onDeleteSelected}>
              删除该草稿要素
            </button>
          </div>
        )}
      </div>
    </div>
  )
}