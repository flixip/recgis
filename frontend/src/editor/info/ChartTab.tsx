/** 表的「可视化」页：把一张表配成一张图，并且放到这张图的分享页展示区/图表区上。
 *
 * 这一页只做三件事，按顺序：
 *   1. 起手给个建议（后端 suggest：哪个列当维度、哪个当度量），用户随时改
 *   2. 改一次就重算一次（POST /api/table/chart，聚合在服务端），右边是预览
 *   3. 配满意了「放上去」——图属于**文档**（MapDoc.charts），不属于服务：
 *      同一张表可以既画柱又画饼，服务不需要记住"当前画法"
 *
 * 落点有三处：左区、右区（都是分享页专属的展示区）、图表区（图表控件；主图里浮在地图上）。
 * 表和图都不需要先有底图——所以"放上去"这一步不经过地图图层，直接写文档。
 * 放上去的同时，这张表也进了「图上数据」的「表」区（表不进图层，只看属性、给图出数）。
 */
import { useEffect, useState } from 'react'
import { api } from '../../contract/api'
import type {
  ChartDataDto, ChartDto, ChartKindDto, ChartSlotDto, ChartSpecDto,
  ChartSuggestionDto, ServiceDto, TableStateDto,
} from '../../contract/types'
import { ChartView } from '../../view/chart/ChartView'

const KIND_LABEL: Record<ChartKindDto, string> = {
  bar: '竖柱', hbar: '横条', line: '折线', pie: '饼图', doughnut: '环形',
}
const AGG_LABEL: Record<ChartSpecDto['agg'], string> = {
  sum: '合计', mean: '均值', count: '计数', min: '最小', max: '最大',
}
const SLOT_LABEL: Record<ChartSlotDto, string> = {
  left: '左侧展示区', right: '右侧展示区', dock: '图表区',
}
const SLOTS: ChartSlotDto[] = ['left', 'right', 'dock']
const LIMITS = [6, 12, 24, 60]

/** 宽高比。宽度是展示区给的，所以能控制的只有"多高"——这就是同一件事的两种说法。
 *  默认 4:3：16:9 放进 200 宽的栏只有 110 高，柱子和类目名会挤到一起。 */
const ASPECTS: { label: string; value: number }[] = [
  { label: '16:9 扁平', value: 16 / 9 },
  { label: '3:2', value: 3 / 2 },
  { label: '4:3', value: 4 / 3 },
  { label: '1:1 方形', value: 1 },
  { label: '4:5 竖版', value: 4 / 5 },
]
const DEFAULT_ASPECT = 4 / 3

/** 存进去的是精确小数，显示成"4:3"。认不出就按默认说 */
function aspectLabel(aspect: number): string {
  const hit = ASPECTS.find((one) => Math.abs(one.value - aspect) < 0.02)
  return hit ? hit.label : `${aspect.toFixed(2)}:1`
}

interface Props {
  service: ServiceDto
  table: TableStateDto
  /** 展示区里已经有的图：这一页只管"属于这张表的"，别人的不碰 */
  charts: ChartDto[]
  onAttach: (service: string, spec: ChartSpecDto, slot: ChartSlotDto) => Promise<void>
  onRemove: (chartId: string) => Promise<void>
}

export function ChartTab({ service, table, charts, onAttach, onRemove }: Props) {
  const [spec, setSpec] = useState<ChartSpecDto | null>(null)
  const [suggestion, setSuggestion] = useState<ChartSuggestionDto | null>(null)
  const [data, setData] = useState<ChartDataDto | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [slot, setSlot] = useState<ChartSlotDto>('left')
  const [attaching, setAttaching] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)

  const path = service.path as string

  // 起手：问一次"这张表能怎么画"
  useEffect(() => {
    let alive = true
    setSpec(null)
    setData(null)
    setError(null)
    void (async () => {
      try {
        const was = await api.tableSuggest(path, table.sheet)
        if (!alive) return
        setSuggestion(was)
        setSpec({
          by: was.by ?? table.columns[0]?.name ?? '',
          measure: was.measure, agg: was.agg, series_by: null,
          kind: was.kind, limit: was.limit, title: '', aspect: DEFAULT_ASPECT,
        })
      } catch (failure) {
        if (alive) setError((failure as Error).message)
      }
    })()
    return () => { alive = false }
  }, [path, table.sheet])

  // 每改一次就重算：220ms 内连续改动只发最后一次
  useEffect(() => {
    if (!spec?.by) return
    let alive = true
    const timer = setTimeout(() => {
      void (async () => {
        setBusy(true)
        try {
          const made = await api.tableChart(path, table.sheet, spec)
          if (!alive) return
          setData(made)
          setError(null)
        } catch (failure) {
          if (alive) {
            setData(null)
            setError((failure as Error).message)
          }
        } finally {
          if (alive) setBusy(false)
        }
      })()
    }, 220)
    return () => { alive = false; clearTimeout(timer) }
  }, [path, table.sheet, spec])

  const mine = charts.filter((chart) => chart.service === service.id)

  const attach = async () => {
    if (!spec) return
    setAttaching(true)
    setError(null)
    try {
      await onAttach(service.id, spec, slot)
      setNotice(`已放到${SLOT_LABEL[slot]}`)
    } catch (failure) {
      setError((failure as Error).message)
    } finally {
      setAttaching(false)
    }
  }

  const detach = async (chartId: string) => {
    setError(null)
    try {
      await onRemove(chartId)
      setNotice('已从展示区取下')
    } catch (failure) {
      setError((failure as Error).message)
    }
  }

  if (!spec) {
    return <div className="mgis-muted">{error ?? '读取表的画像…'}</div>
  }

  const set = (patch: Partial<ChartSpecDto>) => setSpec({ ...spec, ...patch })
  const measures = suggestion?.measures ?? []
  const dimensions = table.columns.map((column) => column.name)

  return (
    <>
      {suggestion?.reason && (
        <div className="mgis-chart-hint" title={`建议：${suggestion.reason}（随时可改，改完以这里为准）`}>
          建议：{suggestion.reason}
        </div>
      )}

      <div className="mgis-chart-grid">
        <div className="mgis-chart-form">
          <label className="mgis-chart-field">
            <span>维度</span>
            <select className="mgis-input" value={spec.by}
                    onChange={(event) => set({ by: event.target.value })}>
              {dimensions.map((name) => <option key={name} value={name}>{name}</option>)}
            </select>
          </label>

          <label className="mgis-chart-field">
            <span>度量</span>
            <select className="mgis-input" value={spec.measure ?? ''}
                    onChange={(event) => {
                      const value = event.target.value || null
                      set({ measure: value, ...(value ? {} : { agg: 'count' as const }) })
                    }}>
              <option value="">（不选，数行数）</option>
              {measures.map((name) => <option key={name} value={name}>{name}</option>)}
            </select>
          </label>

          <label className="mgis-chart-field">
            <span>聚合</span>
            <select className="mgis-input" value={spec.agg}
                    disabled={!spec.measure}
                    onChange={(event) => set({ agg: event.target.value as ChartSpecDto['agg'] })}>
              {(Object.keys(AGG_LABEL) as ChartSpecDto['agg'][])
                .filter((one) => spec.measure || one === 'count')
                .map((one) => <option key={one} value={one}>{AGG_LABEL[one]}</option>)}
            </select>
          </label>

          <label className="mgis-chart-field">
            <span>图型</span>
            <select className="mgis-input" value={spec.kind}
                    onChange={(event) => set({ kind: event.target.value as ChartKindDto })}>
              {(Object.keys(KIND_LABEL) as ChartKindDto[])
                .map((one) => <option key={one} value={one}>{KIND_LABEL[one]}</option>)}
            </select>
          </label>

          <label className="mgis-chart-field">
            <span>最多几组</span>
            <select className="mgis-input" value={spec.limit}
                    onChange={(event) => set({ limit: Number(event.target.value) })}>
              {LIMITS.map((one) => <option key={one} value={one}>{one}</option>)}
            </select>
          </label>

          <label className="mgis-chart-field">
            <span>宽高比</span>
            <select className="mgis-input" value={String(spec.aspect)}
                    onChange={(event) => set({ aspect: Number(event.target.value) })}>
              {ASPECTS.map((one) => (
                <option key={one.label} value={String(one.value)}>{one.label}</option>
              ))}
            </select>
          </label>

          <label className="mgis-chart-field is-wide">
            <span>标题</span>
            <input className="mgis-input" value={spec.title} placeholder="留空就用服务名"
                   onChange={(event) => set({ title: event.target.value })} />
          </label>
        </div>

        <div className="mgis-chart-preview">
          <div className="mgis-chart-preview-head">
            <span>预览</span>
            <b>{KIND_LABEL[spec.kind]} · {aspectLabel(spec.aspect)}</b>
          </div>
          {error ? (
            <div className="mgis-chart-error">{error}</div>
          ) : busy && !data ? (
            <div className="mgis-muted">算着呢…</div>
          ) : data ? (
            <>
              <ChartView data={data} aspect={spec.aspect} maxHeight={176} />
              <div className="mgis-chart-caption">
                {data.rows} 行参与 · {data.truncated
                  ? `共 ${data.groups} 组，显示前 ${data.categories.length} 组`
                  : `${data.groups} 组`}
                {data.dropped > 0 && ` · ${data.dropped} 行没有维度/度量值，已跳过`}
              </div>
            </>
          ) : (
            <div className="mgis-muted">选个维度就能画</div>
          )}
        </div>
      </div>

      <div className="mgis-chart-attach">
        <span>放到</span>
        <select className="mgis-input" value={slot}
                onChange={(event) => setSlot(event.target.value as ChartSlotDto)}>
          {SLOTS.map((one) => <option key={one} value={one}>{SLOT_LABEL[one]}</option>)}
        </select>
        <button className="mgis-btn mgis-btn-primary mgis-btn-sm"
                disabled={attaching || !data || !!error}
                onClick={() => void attach()}>
          放上去
        </button>
        {notice && <em className="mgis-chart-notice">{notice}</em>}
      </div>

      {mine.length > 0 && (
        <div className="mgis-chart-mine">
          <div className="mgis-chart-mine-head">这张表已经放了 {mine.length} 张</div>
          {mine.map((chart) => (
            <div key={chart.id} className="mgis-chart-mine-row">
              <em>{SLOT_LABEL[chart.slot]}</em>
              <span className="mgis-chart-mine-title">{chart.spec.title || chart.spec.by}</span>
              <button className="mgis-btn mgis-btn-sm"
                      onClick={() => void detach(chart.id)}>取下</button>
            </div>
          ))}
        </div>
      )}

      <div className="mgis-chart-hint">
        图不是图层：挂在分享页的展示区/图表区，不占地图宽度，也不需要先有底图。这儿定的只有高矮。
      </div>
    </>
  )
}
