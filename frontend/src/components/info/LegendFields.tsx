/** 图例字段：渲染表单里的一组行，不自己带保存按钮。
 *
 * 图例是"这份渲染怎么解释给人看"，所以和波段/色带/nodata 并排在同一张表单里，
 * 一起还原、一起提交。整块用虚线圆角框圈起来，左右分区：左边是选项，右边是一块
 * canvas 实时预览——改横竖、改列数，预览立刻跟着变，不用先应用再看图。
 *
 * 字段和 VRMS 的白名单对齐（见 minigis/catalog/legend.py）：visible / title /
 * position 是地图级那三个，direction / columns / numbers 是条目级那三个。
 */
import { legendAxis, legendCount } from '../../legendLayout'
import type { LegendConfigDto, LegendDto } from '../../types'
import { LegendPreview } from './LegendPreview'

const POSITION_LABEL: Record<LegendConfigDto['position'], string> = {
  'top-left': '左上',
  'top-right': '右上',
  'bottom-left': '左下',
  'bottom-right': '右下',
}

interface Props {
  legend: LegendConfigDto
  /** 图例形态：RGB 没有图例；色带只认方向，唯一值/分级才谈列数 */
  kind: LegendDto['kind']
  /** 预览用的图例内容（服务端按当前渲染算出来的那份） */
  preview: LegendDto
  /** 配置里没写图例名时的兜底标题（服务名） */
  fallbackTitle: string
  onChange: (next: LegendConfigDto) => void
}

export function LegendFields({ legend, kind, preview, fallbackTitle, onChange }: Props) {
  const set = <K extends keyof LegendConfigDto>(key: K, value: LegendConfigDto[K]) =>
    onChange({ ...legend, [key]: value })

  const showColumns = kind === 'entries' || kind === 'blocks'

  const setDirection = (value: LegendConfigDto['direction']) => set('direction', value)

  return (
    <>
      {/* 开关在外、框在里面：不勾就没有这一整块，勾上才长出虚线框。
          开关留在框外，收起后还找得到它——否则关一次就再也打不开了。 */}
      <div className="mgis-render-row mgis-legend-switch">
        <label htmlFor="mgis-legend-visible">图例</label>
        <input id="mgis-legend-visible" type="checkbox" checked={legend.visible}
               title="勾上才出图例；不勾整块框一起收起来"
               onChange={(event) => set('visible', event.target.checked)} />
      </div>

      {legend.visible && (
        <div className="mgis-legend-block">
          <div className="mgis-legend-block-body">
            <div className="mgis-legend-block-fields">
              <div className="mgis-render-row">
                <label htmlFor="mgis-legend-title">图例名</label>
                <input id="mgis-legend-title" value={legend.title} placeholder={fallbackTitle}
                       onChange={(event) => set('title', event.target.value)} />
              </div>

              <div className="mgis-render-row">
                <label htmlFor="mgis-legend-pos">位置</label>
                <select id="mgis-legend-pos" value={legend.position}
                        onChange={(event) =>
                          set('position', event.target.value as LegendConfigDto['position'])}>
                  {(Object.keys(POSITION_LABEL) as LegendConfigDto['position'][]).map((value) => (
                    <option key={value} value={value}>{POSITION_LABEL[value]}</option>
                  ))}
                </select>
              </div>

              <div className="mgis-render-row">
                <label>排布</label>
                <div className="mgis-render-choice">
                  {(['horizontal', 'vertical'] as const).map((value) => {
                    const horizontal = value === 'horizontal'
                    // 条目谈"排/列"，色带只谈横竖：色带没有排的概念
                    const caption = showColumns
                      ? (horizontal ? '排' : '列')
                      : (horizontal ? '横向' : '纵向')
                    return (
                      <label className="mgis-check" key={value}
                             title={showColumns
                               ? (horizontal ? '横着铺，一排放几个，往下换排' : '一列到底')
                               : (horizontal ? '色带横着放' : '色带竖着放')}>
                        <input type="radio" name="mgis-legend-dir"
                               checked={legend.direction === value}
                               onChange={() => setDirection(value)} />
                        {caption}
                      </label>
                    )
                  })}
                </div>
              </div>

              {showColumns && (
                <div className="mgis-render-row">
                  <label htmlFor="mgis-legend-cols">
                    {legendAxis(legend) === 'rows' ? '排数' : '列数'}
                  </label>
                  <select id="mgis-legend-cols" value={legendCount(legend)}
                          title={legendAxis(legend) === 'rows'
                            ? '竖着数几排；一列挤满 N 个再往右开下一列'
                            : '几条竖列，条目按列往下铺'}
                          onChange={(event) => set('columns', Number(event.target.value))}>
                    {[1, 2, 3].map((value) => (
                      <option key={value} value={value}>{value} {legendAxis(legend) === 'rows' ? '排' : '列'}</option>
                    ))}
                  </select>
                </div>
              )}

              <div className="mgis-render-row">
                <label>数值</label>
                <label className="mgis-check"
                       title={kind === 'ramp' ? '色带两端写出最小/最大值' : '条目后面跟着数值'}>
                  <input type="checkbox" checked={legend.numbers}
                         onChange={(event) => set('numbers', event.target.checked)} />
                  显示数值
                </label>
              </div>
            </div>

            <LegendPreview legend={preview} config={legend} title={legend.title || fallbackTitle} />
          </div>
        </div>
      )}
    </>
  )
}
