/** GEE 下载进度展示：弹窗内的作业进度卡片，以及面板关闭后右下角的缩略进度 tip。 */
import type { GeeDownloadJobDto } from '../../contract/types'
import { describeDownloadProgress } from '../../domain/geeDownload'
import { DownloadIcon, XIcon } from '../../view/icons'

export function JobProgress({ job }: { job: GeeDownloadJobDto }) {
  const { pct, active, stage } = describeDownloadProgress(job)
  return (
    <div className={`mgis-dl-job is-${job.status}`} aria-live="polite">
      <div className="mgis-dl-job-head">
        <span className="mgis-dl-job-title">
          {active && <span className="mgis-dl-spinner" aria-hidden="true" />}
          <b>{job.filename}</b>
        </span>
        <span className="mgis-dl-job-pct">{pct}%</span>
      </div>
      <div className="mgis-dl-track" role="progressbar" aria-valuemin={0} aria-valuemax={100}
           aria-valuenow={pct}>
        <i className="mgis-dl-fill" style={{ width: `${pct}%` }} />
      </div>
      <div className="mgis-dl-job-meta">
        <span>{stage}</span>
        <span title={job.bands.length ? job.bands.join('、') : '源影像全部波段'}>
          {job.service_name} · {job.layer_name}
          {job.bands.length ? ` · ${job.bands.length} 个波段` : ' · 全部波段'}
        </span>
      </div>
      {job.status === 'done' && (
        <div className="mgis-dl-path" title={job.path}>{job.path}</div>
      )}
      {job.status === 'error' && (
        <div className="mgis-dl-job-error" role="alert">{job.error ?? '下载失败'}</div>
      )}
    </div>
  )
}

/** 面板关闭后右下角的缩略进度 tip：点一下重新打开面板 */
export function GeeDownloadTip({
  job, onOpen, onDismiss,
}: {
  job: GeeDownloadJobDto
  onOpen: () => void
  onDismiss: () => void
}) {
  const { pct, active, shortStage: sub } = describeDownloadProgress(job)
  return (
    <div className={`mgis-dl-tip is-${job.status}`} role="status"
         onClick={onOpen} title="点击打开下载面板">
      <div className="mgis-dl-tip-head">
        <span className="mgis-dl-tip-icon" aria-hidden="true">
          {active ? <span className="mgis-dl-spinner" /> : <DownloadIcon size={12} />}
        </span>
        <b>GEE 影像下载</b>
        <span className="mgis-dl-tip-pct">
          {job.status === 'done' ? '完成' : job.status === 'error' ? '失败' : `${pct}%`}
        </span>
        <button type="button" className="mgis-dl-tip-x" title="收起提示"
                onClick={(event) => { event.stopPropagation(); onDismiss() }}>
          <XIcon size={10} />
        </button>
      </div>
      <div className="mgis-dl-tip-name" title={job.filename}>{job.filename}</div>
      <div className="mgis-dl-track is-compact">
        <i className="mgis-dl-fill" style={{ width: `${pct}%` }} />
      </div>
      <div className="mgis-dl-tip-sub" title={sub}>{sub}</div>
    </div>
  )
}