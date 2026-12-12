/** 矢量服务的可视化页：没有渲染表单，只剩图例。
 *
 * 为什么还要带「还原 / 应用」：图例虽然只是展示参数，但它是服务上唯一可写的东西，
 * 和栅格那边保持同一套手感——改完点应用，不符合的写法由服务端 422 原文贴回来。
 */
import { useState } from 'react'
import type { LegendConfigDto, LegendDto } from '../../contract/types'
import { LegendFields } from './LegendFields'

/** 矢量的图例就一条：图层颜色 + 要素数。预览里画一个色块说明"就长这样" */
const VECTOR_PREVIEW: LegendDto = { kind: 'blocks', colors: ['#17a06d'], labels: ['要素'] }

interface Props {
  legend: LegendConfigDto
  /** 图例名空着时用它，跟图上那块真图例一致 */
  serviceName: string
  saving: boolean
  error: string | null
  onSave: (legend: LegendConfigDto) => void
}

export function LegendOnlyForm({ legend, serviceName, saving, error, onSave }: Props) {
  const [draft, setDraft] = useState<LegendConfigDto>(legend)

  return (
    <div className="mgis-render">
      <div className="mgis-render-grid">
        <LegendFields legend={draft} kind="entries" fallbackTitle={serviceName}
                      preview={VECTOR_PREVIEW} onChange={setDraft} />
      </div>

      {error && <div className="mgis-render-error">{error}</div>}

      <div className="mgis-render-foot">
        <span className="mgis-spacer" />
        <button className="mgis-btn mgis-btn-sm" onClick={() => setDraft(legend)} disabled={saving}
                title="丢掉表单上的改动，回到服务当前存着的那一份">
          还原
        </button>
        <button className="mgis-btn mgis-btn-primary mgis-btn-sm"
                disabled={saving} onClick={() => onSave(draft)}>
          {saving ? '应用中…' : '应用'}
        </button>
      </div>
    </div>
  )
}
