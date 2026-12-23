/** 地图编辑提示条：当前工具怎么操作、捕捉到哪儿、选中要素属性与查询结果摘要。 */
import type { SelectedFeature } from '../view/map/types'
import type { EditTool } from '../view/map/types'

interface Props {
  tool: EditTool
  snapLabel: string | null
  draftTotal: number
  selected: SelectedFeature | null
  selectionLayerName: string
  canDeleteSelected: boolean
  onDeleteSelected: () => void
  onClearSelection: () => void
  onSaveDraft: () => void
  querySummary: { count: number; target: string } | null
  onClearQuery: () => void
}

const TOOL_HINT: Record<EditTool, string> = {
  pan: '漫游：拖动平移地图，滚轮缩放',
  select: '选择：点击要素查看属性，点空白处取消选择',
  point: '绘点：点击地图放置点 · 开启捕捉后会吸附到已有顶点',
  line: '绘折线：单击加顶点 · 双击或 Enter 完成 · Backspace 撤回 · Esc 取消',
  polygon: '绘面：单击加顶点（至少 3 个）· 双击或 Enter 闭合 · Backspace 撤回 · Esc 取消',
  'query-point': '空间查询：点击地图选择查询点 · Esc 取消',
  'query-box': '空间查询：按住鼠标拖出一个矩形查询范围 · Esc 取消',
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
  tool, snapLabel, draftTotal, selected, selectionLayerName, canDeleteSelected,
  onDeleteSelected, onClearSelection, onSaveDraft, querySummary, onClearQuery,
}: Props) {
  const properties = selected ? Object.entries(selected.properties ?? {}).slice(0, 7) : []

  return (
    <div className="mgis-edit-hud" aria-live="polite">
      {selected && (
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
      )}

      <div className="mgis-edit-bar">
        <span className="mgis-edit-hint">{TOOL_HINT[tool]}</span>
        {snapLabel && <span className="mgis-edit-snap">捕捉：{snapLabel}</span>}
        {draftTotal > 0 && <span className="mgis-edit-count">草稿 {draftTotal}</span>}
        {draftTotal > 0 && (
          <button className="mgis-btn mgis-btn-sm" onClick={onSaveDraft}>保存草稿…</button>
        )}
        {querySummary && (
          <span className="mgis-edit-query">
            空间查询命中 <b>{querySummary.count}</b> 项
            <button className="mgis-link" onClick={onClearQuery}>清除</button>
          </span>
        )}
      </div>
    </div>
  )
}