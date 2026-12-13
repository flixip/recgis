/** 展示区：工作台左右两侧那两条，专门放图。
 *
 * 它和侧栏不是一类东西——侧栏放"资源"（文件夹、服务列表），会推地图；
 * 展示区放"作品"，浮在地图边上，不占地图的宽度。所以表服务发布完，
 * 它默认落到这里：不需要先有底图，也不需要先进图层。
 *
 * 一张图自己取数（/api/chart 按 service 出），拿到什么画什么，
 * 算不出来就把原因写在卡里，不连坐旁边那张。
 *
 * 除了图，这里还能排"块"（ShowcaseBlock）：目录的文件夹与服务、图层管理器。
 * 块和图表卡一个量级——各占一张表的高，一屏几张是几何问题，不是权限问题。
 * 块是外壳，里面装什么由调用方给，这里不认识目录也不认识图层。
 */
import { useEffect, useState, type ReactNode } from 'react'
import { api } from '../contract/api'
import type { ChartDataDto, ChartDto, ChartSlotDto, ServiceDto } from '../contract/types'
import { ChartCard } from './chart/ChartCard'
import { ChevronLeftIcon, ChevronRightIcon, XIcon } from '../icons'

/** 展示区是个"取景框"，不是等比缩放台。
 *
 *  一条栏的宽度是定死的（26vw），高度却是天生紧张的：作者按 4:3 排的图，
 *  在栏里一张就吃掉半屏，一屏最多看两张。所以这里给宽高比设一个下限——
 *  比它更"方"的一律按它铺开（图会变扁，宽度撑满），比它更扁的（16:9、2:1）
 *  按作者写的来。配置面板里的预览不夹这一刀，那里看的是"作者设的比例"；
 *  上墙时以"一屏能放下几张"为准。
 *
 *  这个数不是审美挑的，是反推的：1920×1200、26vw=499 的栏宽下，
 *  "一块 + 三张图"要在一屏里站齐——(499/2) × 3 + 20 × 3 + 8 × 3 ≈ 1084，
 *  刚好卡进 1091 的栏高。1.8 的时候是 1182，第三张会被顶出屏外。
 *  栏再宽也还是这个比例，一屏几张不会因为换显示器而变。
 *
 *  块（目录、图层）也吃这个数：一块 = 一张表的高，两块并排下去刚好两张。
 */
const SIDE_MIN_ASPECT = 2

/** 只读分享页也吃这个数：那边是同一套"一屏几张"的取景框，不是另一种排版 */
export { SIDE_MIN_ASPECT }

/** 一块：和图表卡同高的格子，里面装的是列表不是画布。
 *  高度用同一个宽高比换出来，所以"两块 = 两张图"这层对齐是自然成立的。 */
export function ShowcaseBlock({ title, count, action, children }: {
  title: string
  count?: number
  action?: ReactNode
  children: ReactNode
}) {
  return (
    <section className="mgis-showcase-card mgis-showcase-block"
             style={{ aspectRatio: SIDE_MIN_ASPECT }}>
      <header className="mgis-chart-card-head mgis-showcase-block-head">
        <b>{title}</b>
        {typeof count === 'number' && <span className="mgis-showcase-block-count">{count}</span>}
        {action}
      </header>
      <div className="mgis-showcase-block-body">{children}</div>
    </section>
  )
}

interface Props {
  side: 'left' | 'right'
  charts: ChartDto[]
  services: ServiceDto[]
  open: boolean
  onRemove: (chartId: string) => void
  onMove: (chartId: string, slot: ChartSlotDto) => void
  /** 排在图前面的一摞块：左栏是目录的两块，右栏是图层那一块 */
  blocks?: ReactNode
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

export function Showcase({ side, charts, services, open, onRemove, onMove, blocks }: Props) {
  const here = charts.filter((chart) => chart.slot === side)

  /* 收起时不是"不渲染"而是"宽度收成 0"：留着节点，宽度才有得过渡。
     里面那层固定成栏宽，这样动画过程中卡片不会先被挤扁再消失。
     收起之后不留方块——开关在顶栏和界面偏好里，位置固定，不跟着栏一起消失。 */
  return (
    <aside className={`mgis-showcase is-${side} ${open ? 'is-open' : 'is-closed'}`}
           aria-label={`${side === 'left' ? '左' : '右'}侧展示区`}
           aria-hidden={!open}>
      <div className="mgis-showcase-inner">
        <header className="mgis-showcase-head">
          <b>{side === 'left' ? '左侧展示区' : '右侧展示区'}</b>
          <span className="mgis-showcase-count">{here.length}</span>
          {/* 关掉这块的入口在顶栏（一对小开关）：栏头再放个叉，就变成
              "收起来之后找不着地方再展开"，而且它贴着图层面板，容易被当成本层的东西 */}
        </header>
        <div className="mgis-showcase-body">
          {blocks}
          {here.length === 0 && !blocks && (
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
      </div>
    </aside>
  )
}
