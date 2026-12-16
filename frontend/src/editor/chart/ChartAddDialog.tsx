/** 「添加图表」浮层：图表区空着时点 + 打开的那一屏。
 *
 * 图表区（分享页右下那个「图表」控件）里摆的是「落点在 dock 的那些图」。这里只做一件事：
 * 把已发布的表服务逐条列出来，点谁就按服务端建议的画法出一张图、落点记成 dock。
 * 已经在图表区里的置灰——不让人点了没反应或者重复加。
 */
import type { ChartDto, ServiceDto } from '../../contract/types'
import { Modal } from '../Modal'

export function ChartAddDialog(props: {
  services: ServiceDto[]
  board: ChartDto[]
  /** 正在生成的那张表（发请求时置灰整行） */
  busyId?: string | null
  onPick: (service: ServiceDto) => void
  onClose: () => void
}) {
  const tables = props.services.filter((service) => service.kind === 'table')
  const inArea = new Set(
    props.board.filter((chart) => chart.slot === 'dock').map((chart) => chart.service))
  return (
    <Modal title="添加图表" subtitle="从已发布的表服务里挑一张，把它的图摆进图表区" width={440}
           onClose={props.onClose}>
      <div className="mgis-layerpick">
        {tables.length === 0 && (
          <div className="mgis-tool-empty">
            还没有表服务：先把一张 .csv / .xlsx 在目录里发布成服务，再回来加图表
          </div>
        )}
        {tables.map((service) => {
          const here = inArea.has(service.id)
          const busy = props.busyId === service.id
          const why = here
            ? '已经摆在图表区里了'
            : `按建议画法给「${service.name}」出一张图，摆进图表区`
          return (
            <button key={service.id} type="button"
                    className={`mgis-layerpick-row${here ? ' is-on' : ''}`}
                    disabled={here || busy || !!props.busyId}
                    title={why}
                    onClick={() => props.onPick(service)}>
              <i className="mgis-layerpick-swatch" />
              <span className="mgis-layerpick-main">
                <b>{service.name}</b>
                <em>数据表</em>
              </span>
              <span className="mgis-layerpick-tag">
                {busy ? '正在添加…' : here ? '已在图表区' : '添加图表'}
              </span>
            </button>
          )
        })}
      </div>
      <div className="mgis-layerpick-foot">
        这里只管把一张表摆进图表区；维度、指标、样式去「可视化」页里改。
      </div>
    </Modal>
  )
}