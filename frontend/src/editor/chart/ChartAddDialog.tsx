/** 「添加图表」浮层：分享页上两处 + 打开的是同一屏——
 *  - 左右展示区栏头的 +：把图摆进那一栏（左区 / 右区）；
 *  - 图表区空 dock 上的 +：把图摆进图表区（落点 dock）。
 *
 * 只列「图上数据」里的表（`tables` = 这张图上挂着的表 ∪ 图表在用的表），
 * 不再翻全部已发布的服务：图是这张图的东西，从这张图上有什么开始挑。
 * 同一栏里已经有这张表的图就置灰——不让人点了没反应或者重复加。
 */
import type { ChartDto, ChartSlotDto, ServiceDto } from '../../contract/types'
import { TableIcon } from '../../view/icons'
import { Modal } from '../Modal'

/** 三个落点在界面上的叫法（和分享页控件、图上数据窗格同一套） */
export const CHART_SLOT_LABEL: Record<ChartSlotDto, string> = {
  left: '左侧展示区', right: '右侧展示区', dock: '图表区',
}

/** 已经在那一栏里时，行尾那个灰标签怎么写 */
const IN_SLOT: Record<ChartSlotDto, string> = {
  left: '已在左侧展示区', right: '已在右侧展示区', dock: '已在图表区',
}

export function ChartAddDialog(props: {
  /** 这一张要摆进哪一格 */
  slot: ChartSlotDto
  /** 图上数据里的表（只列这些） */
  tables: ServiceDto[]
  board: ChartDto[]
  /** 正在生成的那张表（发请求时置灰整行） */
  busyId?: string | null
  onPick: (service: ServiceDto) => void
  onClose: () => void
}) {
  const slotLabel = CHART_SLOT_LABEL[props.slot]
  const inArea = new Set(
    props.board.filter((chart) => chart.slot === props.slot).map((chart) => chart.service))
  return (
    <Modal title="添加图表" subtitle={`从图上数据里挑一张表，把它的图摆进${slotLabel}`} width={440}
           onClose={props.onClose}>
      <div className="mgis-layerpick">
        {props.tables.length === 0 && (
          <div className="mgis-tool-empty">
            图上还没有表：在「目录 → 服务」里点开一张表，点「加入图上数据」；或在表服务的「可视化」里放一张图
          </div>
        )}
        {props.tables.map((service) => {
          const here = inArea.has(service.id)
          const busy = props.busyId === service.id
          const why = here
            ? `已经摆在${slotLabel}里了`
            : `按建议画法给「${service.name}」出一张图，摆进${slotLabel}`
          return (
            <button key={service.id} type="button"
                    className={`mgis-layerpick-row${here ? ' is-on' : ''}`}
                    disabled={here || busy || !!props.busyId}
                    title={why}
                    onClick={() => props.onPick(service)}>
              <span className="mgis-layerpick-glyph"><TableIcon size={14} /></span>
              <span className="mgis-layerpick-main">
                <b>{service.name}</b>
                <em>图上数据的表</em>
              </span>
              <span className="mgis-layerpick-tag">
                {busy ? '正在添加…' : here ? IN_SLOT[props.slot] : '添加图表'}
              </span>
            </button>
          )
        })}
      </div>
      <div className="mgis-layerpick-foot">
        只列图上的表（图上数据）；维度、指标、样式去「可视化」页里改。
      </div>
    </Modal>
  )
}