/** 一张图上墙：自己取数、自己画、自己带两个动作按钮。
 *
 * 这一格是"图"这个内容自己的事——问哪个服务、按什么 spec 聚合、挪到哪侧、删掉，
 * 全都是图表的语义。所以取数留在这里，不留在外壳里：展示区（Showcase）只负责
 * 取景框（暗带、开合、栏头），浮在地图上的 dock 和左右两条展示区共用这一格，
 * 差别只有外面那层容器。
 *
 * 以后往展示区里插别的内容（一段说明、一张量条），抄的是 ShowcaseBlock 那一路，
 * 不是这里——这里只回答"一张图表怎么站上墙"。
 */
import { useEffect, useState } from 'react'
import { api } from '../../contract/api'
import type { ChartDataDto, ChartDto, ChartSlotDto, ServiceDto } from '../../contract/types'
import { SIDE_MIN_ASPECT } from '../../view/Showcase'
import { ChevronLeftIcon, ChevronRightIcon, XIcon } from '../../view/icons'
import { ChartCard } from '../../view/chart/ChartCard'

function nameOf(services: ServiceDto[], id: string): string {
  return services.find((service) => service.id === id)?.name ?? id
}

/** 一张图：自己去问数。spec 变了才重问，别每次父组件一渲染就打一次接口。 */
export function ChartTile({ chart, services, onRemove, onMove }: {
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
  }, [chart.service, specKey])    // eslint-disable-next-line react-hooks/exhaustive-deps

  const other: ChartSlotDto = chart.slot === 'left' ? 'right' : 'left'

  return (
    <div className="mgis-showcase-card">
      <ChartCard title={chart.spec.title || serviceName} data={data}
                 aspect={Math.max(chart.spec.aspect ?? 4 / 3, SIDE_MIN_ASPECT)} />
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

/** 一串图。slot 过滤归调用方（展示区那条栏挑 left/right，dock 挑 dock），
 *  这里只负责把同一批图按顺序排出来——"哪一侧有哪些图"是文档的事，不是格子的事 */
export function ChartTiles({ charts, services, onRemove, onMove }: {
  charts: ChartDto[]
  services: ServiceDto[]
  onRemove: (chartId: string) => void
  onMove: (chartId: string, slot: ChartSlotDto) => void
}) {
  return (
    <>
      {charts.map((chart) => (
        <ChartTile key={chart.id} chart={chart} services={services}
                   onRemove={onRemove} onMove={onMove} />
      ))}
    </>
  )
}
