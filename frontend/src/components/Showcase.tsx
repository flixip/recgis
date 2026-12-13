/** 展示区：工作台左右两侧那两条，专门放图。
 *
 * 它和侧栏不是一类东西——侧栏放"资源"（文件夹、服务列表），会推地图；
 * 展示区放"作品"，浮在地图边上，不占地图的宽度。所以表服务发布完，
 * 它默认落到这里：不需要先有底图，也不需要先进图层。
 *
 * 一张图自己取数（/api/chart 按 service 出），拿到什么画什么，
 * 算不出来就把原因写在卡里，不连坐旁边那张。
 */
import { useEffect, useState } from 'react'
import { api } from '../contract/api'
import type { ChartDataDto, ChartDto, ChartSlotDto, ServiceDto } from '../contract/types'
import { ChartCard } from './chart/ChartCard'
import { ChevronLeftIcon, ChevronRightIcon, StackIcon, XIcon } from '../icons'

interface Props {
  side: 'left' | 'right'
  charts: ChartDto[]
  services: ServiceDto[]
  open: boolean
  onToggle: () => void
  onRemove: (chartId: string) => void
  onMove: (chartId: string, slot: ChartSlotDto) => void
}

function nameOf(services: ServiceDto[], id: string): string {
  return services.find((service) => service.id === id)?.name ?? id
}

/** 一张图：自己去问数。spec 变了才重问，别每次父组件一渲染就打一次接口。
 *  展示区和"浮在地图上"两种落点共用它——差别只有外面那层容器的样式。 */
export function ChartOnBoard({ chart, services, onRemove, onMove }: {
  chart: ChartDto
  services: ServiceDto[]
  onRemove: (chartId: string) => void
  onMove: (chartId: string, slot: ChartSlotDto) => void
}) {
  const [data, setData] = useState<ChartDataDto | { error: string } | null>(null)
  const serviceName = nameOf(services, chart.service)
  const specKey = JSON.stringify(chart.spec)

  useEffect(() => {
    let alive = true
    void (async () => {
      try {
        const made = await api.chartFor(chart.service, chart.spec)
        if (alive) setData(made.data)
      } catch (failure) {
        if (alive) setData({ error: (failure as Error).message })
      }
    })()
    return () => { alive = false }
  }, [chart.service, specKey])    // eslint-disable-line react-hooks/exhaustive-deps

  const other: ChartSlotDto = chart.slot === 'left' ? 'right' : 'left'

  return (
    <div className="mgis-showcase-card">
      <ChartCard title={chart.spec.title || serviceName} data={data} />
      <div className="mgis-showcase-tools">
        {chart.slot === 'dock' ? (
          /* 浮在地图上的图也得有退路：不给它方向按钮，它就只能被删掉 */
          <button className="mgis-icon-btn" title="放回左侧展示区" aria-label="放回左侧展示区"
                  onClick={() => onMove(chart.id, 'left')}>
            <ChevronLeftIcon size={12} />
          </button>
        ) : (
          <button className="mgis-icon-btn"
                  title={other === 'left' ? '挪到左侧' : '挪到右侧'}
                  aria-label={other === 'left' ? '挪到左侧' : '挪到右侧'}
                  onClick={() => onMove(chart.id, other)}>
            {other === 'left' ? <ChevronLeftIcon size={12} /> : <ChevronRightIcon size={12} />}
          </button>
        )}
        <button className="mgis-icon-btn" title="从展示区移除" aria-label="从展示区移除"
                onClick={() => onRemove(chart.id)}>
          <XIcon size={12} />
        </button>
      </div>
    </div>
  )
}

export function Showcase({ side, charts, services, open, onToggle, onRemove, onMove }: Props) {
  const here = charts.filter((chart) => chart.slot === side)

  if (!open) {
    return (
      <button className={`mgis-cube mgis-showcase-cube is-${side}`}
              title={`展开${side === 'left' ? '左' : '右'}侧展示区`}
              aria-label={`展开${side === 'left' ? '左' : '右'}侧展示区`}
              onClick={onToggle}>
        <StackIcon size={16} />
      </button>
    )
  }

  return (
    <aside className={`mgis-showcase is-${side}`} aria-label={`${side === 'left' ? '左' : '右'}侧展示区`}>
      <header className="mgis-showcase-head">
        <b>{side === 'left' ? '左侧展示区' : '右侧展示区'}</b>
        <span className="mgis-showcase-count">{here.length}</span>
        <span className="mgis-spacer" />
        <button className="mgis-icon-btn" title="收起展示区" aria-label="收起展示区"
                onClick={onToggle}>
          <XIcon size={12} />
        </button>
      </header>
      <div className="mgis-showcase-body">
        {here.length === 0 && (
          <div className="mgis-showcase-empty">
            还没有图
            <em>发布表服务会自动落到这里</em>
          </div>
        )}
        {here.map((chart) => (
          <ChartOnBoard key={chart.id} chart={chart} services={services}
                        onRemove={onRemove} onMove={onMove} />
        ))}
      </div>
    </aside>
  )
}
