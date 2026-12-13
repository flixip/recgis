/** 表的「可视化」页：把一张表配成一张图，并且能挂到大屏上。
 *
 * 这一页只做三件事，按顺序：
 *   1. 起手给个建议（后端 suggest：哪个列当维度、哪个当度量），用户随时改
 *   2. 改一次就重算一次（POST /api/table/chart，聚合在服务端），右边是预览
 *   3. 配满意了「挂到大屏」——图属于**文档**（MapDoc.charts），不属于服务：
 *      同一张表可以既画柱又画饼，服务不需要记住"当前画法"
 *
 * 为什么保存前要真算一遍：列改了、表删了，图应该当场报错，而不是存进地图
 * 之后每次打开都画一张空图。后端 _check_charts 也是这个口径。
 */
import { useEffect, useState } from 'react'
import { api } from '../../contract/api'
import type {
  ChartDataDto, ChartKindDto, ChartSlotDto, ChartSpecDto, ChartSuggestionDto,
  MapDto, ServiceDto, TableStateDto,
} from '../../contract/types'
import { ChartView } from '../chart/ChartView'

const KIND_LABEL: Record<ChartKindDto, string> = {
  bar: '竖柱', hbar: '横条', line: '折线', pie: '饼图',
}
const AGG_LABEL: Record<ChartSpecDto['agg'], string> = {
  sum: '合计', mean: '均值', count: '计数', min: '最小', max: '最大',
}
const SLOT_LABEL: Record<ChartSlotDto, string> = {
  'left-top': '左上', 'left-bottom': '左下', 'right-top': '右上', 'right-bottom': '右下',
}
const SLOTS: ChartSlotDto[] = ['left-top', 'left-bottom', 'right-top', 'right-bottom']
const LIMITS = [6, 12, 24, 60]

interface Props {
  service: ServiceDto
  table: TableStateDto
}

export function ChartTab({ service, table }: Props) {
  const [spec, setSpec] = useState<ChartSpecDto | null>(null)
  const [suggestion, setSuggestion] = useState<ChartSuggestionDto | null>(null)
  const [data, setData] = useState<ChartDataDto | null>(null)
  /** 地图列表在这一页自己拉：它只用来挑"挂到哪张图"，别让对话框多背一份状态 */
  const [maps, setMaps] = useState<MapDto[]>([])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [target, setTarget] = useState<string>('')
  const [slot, setSlot] = useState<ChartSlotDto>('right-top')
  const [attaching, setAttaching] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)

  const path = service.path as string

  // 起手：问一次"这张表能怎么画"，顺手把地图列表拿来做挂载目标
  useEffect(() => {
    let alive = true
    setSpec(null)
    setData(null)
    setError(null)
    void (async () => {
      try {
        const [was, list] = await Promise.all([
          api.tableSuggest(path, table.sheet),
          api.maps(),
        ])
        if (!alive) return
        setSuggestion(was)
        setMaps(list.maps)
        setSpec({
          by: was.by ?? table.columns[0]?.name ?? '',
          measure: was.measure, agg: was.agg, series_by: null,
          kind: was.kind, limit: was.limit, title: '',
        })
        setTarget(list.maps[0]?.id ?? '')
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

  const mine = maps.flatMap((one) =>
    (one.charts ?? []).filter((chart) => chart.service === service.id)
      .map((chart) => ({ map: one, chart })))

  const attach = async () => {
    const map = maps.find((one) => one.id === target)
    if (!map || !spec) return
    setAttaching(true)
    setError(null)
    try {
      const chartId = Math.random().toString(36).slice(2, 10)
      const updated = await api.mapUpdate(map.id, {
        charts: [...(map.charts ?? []), { id: chartId, service: service.id, spec, slot }],
      })
      setMaps((current) => current.map((one) => (one.id === updated.id ? updated : one)))
      setNotice(`已挂到「${updated.name}」的${SLOT_LABEL[slot]}`)
    } catch (failure) {
      setError((failure as Error).message)
    } finally {
      setAttaching(false)
    }
  }

  const detach = async (map: MapDto, chartId: string) => {
    setError(null)
    try {
      const updated = await api.mapUpdate(map.id, {
        charts: (map.charts ?? []).filter((chart) => chart.id !== chartId),
      })
      setMaps((current) => current.map((one) => (one.id === updated.id ? updated : one)))
      setNotice(`已从「${updated.name}」取下来`)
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
        <div className="mgis-note">建议：{suggestion.reason}（随时可改，改完以这里为准）</div>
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
            <span>标题</span>
            <input className="mgis-input" value={spec.title} placeholder="留空就用列名"
                   onChange={(event) => set({ title: event.target.value })} />
          </label>
        </div>

        <div className="mgis-chart-preview">
          {error ? (
            <div className="mgis-chart-error">{error}</div>
          ) : busy && !data ? (
            <div className="mgis-muted">算着呢…</div>
          ) : data ? (
            <>
              <ChartView data={data} />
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
        <span>挂到地图</span>
        <select className="mgis-input" value={target} onChange={(event) => setTarget(event.target.value)}>
          {maps.length === 0 && <option value="">还没有地图</option>}
          {maps.map((one) => <option key={one.id} value={one.id}>{one.name}</option>)}
        </select>
        <select className="mgis-input" value={slot}
                onChange={(event) => setSlot(event.target.value as ChartSlotDto)}>
          {SLOTS.map((one) => <option key={one} value={one}>{SLOT_LABEL[one]}</option>)}
        </select>
        <button className="mgis-btn mgis-btn-primary mgis-btn-sm"
                disabled={attaching || !target || !data || !!error}
                onClick={() => void attach()}>
          挂上去
        </button>
        {notice && <em className="mgis-chart-notice">{notice}</em>}
      </div>

      {mine.length > 0 && (
        <div className="mgis-chart-mine">
          <div className="mgis-chart-mine-head">这张表已经挂了 {mine.length} 张</div>
          {mine.map(({ map, chart }) => (
            <div key={`${map.id}-${chart.id}`} className="mgis-chart-mine-row">
              <span>{map.name}</span>
              <em>{SLOT_LABEL[chart.slot]}</em>
              <span className="mgis-chart-mine-title">{chart.spec.title || chart.spec.by}</span>
              <button className="mgis-btn mgis-btn-sm"
                      onClick={() => void detach(map, chart.id)}>取下</button>
            </div>
          ))}
        </div>
      )}

      <div className="mgis-note">
        图不是图层：它挂在地图四角，不影响图层的叠放与范围。分享出去时数据由服务端算好，
        观看者不碰表——看到的就是这里预览的这张。
      </div>
    </>
  )
}
