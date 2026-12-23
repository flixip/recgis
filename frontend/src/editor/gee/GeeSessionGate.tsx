/** GEE 弹窗共用会话门禁：未初始化 / 初始化中 / 失败时占住主体，就绪后返回 null。 */
import type { GeeSessionDto } from '../../contract/types'
import { GlobeIcon, KeyIcon, RefreshIcon } from '../../view/icons'

interface Props {
  session: GeeSessionDto | null
  busy: boolean
  error: string | null
  /** 会话未就绪时说明为什么需要它（发布校验 / 下载影像） */
  purpose: string
  /** 是否显示首次初始化的耗时说明（发布弹窗有、下载弹窗原先没有） */
  showHint?: boolean
  onReload: () => void
  onGoStart: () => void
}

export function GeeSessionGate({
  session, busy, error, purpose, showHint = false, onReload, onGoStart,
}: Props) {
  if (busy && !session) {
    return (
      <div className="mgis-gee-state" role="status">
        <span className="mgis-gee-spinner" aria-hidden="true" />
        <span>正在检查 GEE 会话…</span>
      </div>
    )
  }
  if (error && !session) {
    return (
      <div className="mgis-gee-state is-error" role="alert">
        <span>{error}</span>
        <button type="button" className="mgis-btn" onClick={onReload}>
          <RefreshIcon size={13} /><span>重新检查</span>
        </button>
      </div>
    )
  }
  if (!session || session.state !== 'ready') {
    const initializing = session?.state === 'initializing'
    const failed = session?.state === 'error'
    return (
      <div className="mgis-gee-empty">
        <span className="mgis-gee-empty-icon" aria-hidden="true"><KeyIcon size={24} /></span>
        <h3>
          {initializing ? 'GEE 会话正在初始化…' : failed ? 'GEE 会话初始化失败' : 'GEE 会话还没初始化'}
        </h3>
        {initializing ? (
          <p><span className="mgis-gee-spinner is-inline" aria-hidden="true" /> 等 ee 延迟导入与 Initialize 完成，好了会自动进入。</p>
        ) : (
          <p>
            {failed && session?.detail
              ? session.detail
              : purpose}
          </p>
        )}
        {showHint && !initializing && (
          <p className="mgis-gee-empty-hint">
            首次初始化会延迟导入 ee，需要几秒；初始化完成后会话会保留在当前后端进程里。
          </p>
        )}
        <div className="mgis-gee-empty-actions">
          <button type="button" className="mgis-btn mgis-btn-primary" onClick={onGoStart}>
            <GlobeIcon size={13} /><span>去开始页的「GEE 凭证」</span>
          </button>
          <button type="button" className="mgis-btn" onClick={onReload}>
            <RefreshIcon size={13} /><span>重新检查</span>
          </button>
        </div>
      </div>
    )
  }
  return null
}