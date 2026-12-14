/** 图表的壳：标题 + 图 + 一行注脚。工作台预览和只读页共用这一块皮。
 *
 * 数据可以是"算不出来"（表改了列名、服务失效）：那种时候画一张空图没有意义，
 * 直接把原因写在卡里——图是给人看数据的，不是给人看"加载中"的。
 */
import type { ChartDataDto } from '../../contract/types'
import { ChartView } from './ChartView'

interface Props {
  title: string
  data: (ChartDataDto & { error?: undefined }) | { error: string } | null
  /** 分享页不显示"多少行参与"这类编辑期信息，只要一句来源 */
  note?: string
  /** 宽 / 高。宽度归容器，高度由它换出来——预览和上墙用的是同一个数 */
  aspect?: number
}

export function ChartCard({ title, data, note, aspect }: Props) {
  const failed = data && 'error' in data && typeof data.error === 'string'
  return (
    <section className="mgis-chart-card">
      <header className="mgis-chart-card-head">
        <b title={title}>{title}</b>
      </header>
      <div className="mgis-chart-card-body">
        {failed ? (
          <div className="mgis-chart-error">{data.error}</div>
        ) : data ? (
          <ChartView data={data as ChartDataDto} aspect={aspect} />
        ) : (
          <div className="mgis-muted">没有数据</div>
        )}
      </div>
      {note && <footer className="mgis-chart-card-foot">{note}</footer>}
    </section>
  )
}
