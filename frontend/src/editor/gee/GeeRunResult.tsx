/** 发布前试运行结果区：图层缩略图 / getInfo 对象树 / 运行中与失败提示。 */
import type { RefObject } from 'react'
import type { GeeRunResultDto } from '../../contract/types'
import { GeeReprTree } from '../GeeInfoDialog'

interface Props {
  running: boolean
  result: GeeRunResultDto | null
  error: string | null
  stale: boolean
  durationMs: number | null
  resultRef: RefObject<HTMLDivElement | null>
}

export function GeeRunResult({
  running, result, error, stale, durationMs, resultRef,
}: Props) {
  if (!result && !error && !running) return null
  return (
    <div ref={resultRef}
         className={`mgis-gee-run-result${stale ? ' is-stale' : ''}${running && result ? ' is-running' : ''}`}
         aria-live="polite">
      <div className="mgis-gee-run-head">
        <b>运行结果</b>
        {running ? (
          <span className="mgis-gee-run-meta">
            <span className="mgis-gee-spinner is-inline" aria-hidden="true" />
            正在向 GEE 求值…
          </span>
        ) : error ? (
          <span className="mgis-gee-run-meta is-error">运行失败</span>
        ) : result ? (
          <span className="mgis-gee-run-meta">
            {result.layers.length > 0
              ? `${result.layers.length} 个图层预览`
              : `${result.result_type} · getInfo 对象树`}
            {durationMs !== null && ` · 用时 ${(durationMs / 1000).toFixed(1)}s`}
          </span>
        ) : null}
        {stale && !running && (
          <span className="mgis-gee-run-stale">配置已变更，再运行一次更新结果</span>
        )}
      </div>
      {running && !result && (
        <div className="mgis-gee-run-loading">
          <span className="mgis-gee-spinner is-inline" aria-hidden="true" />
          <span>正在执行当前数据源与算子链，第一次求值可能要等几秒…</span>
        </div>
      )}
      {error && (
        <div className="mgis-gee-svc-error" role="alert">
          <span>{error}</span>
        </div>
      )}
      {result && result.layers.length > 0 && (
        <div className={`mgis-gee-run-layers${stale ? ' is-stale' : ''}`}>
          {result.layers.map((layer) => (
            <figure key={layer.id} className="mgis-gee-run-layer">
              <div className="mgis-gee-run-thumb">
                <img src={layer.preview} alt={`${layer.name} 运行预览`} />
              </div>
              <figcaption>
                <b title={layer.name}>{layer.name}</b>
                <span>{layer.kind === 'visualize' ? '可视化' : '自动拉伸'}</span>
              </figcaption>
            </figure>
          ))}
        </div>
      )}
      {result && result.layers.length === 0 && (
        <div className={`mgis-gee-run-info${stale ? ' is-stale' : ''}`}>
          <div className="mgis-gee-run-summary">
            <span>结果类型</span>
            <b>{result.result_type}</b>
            <span>按 eerepr 对象树展示，点节点可展开</span>
          </div>
          <div className="mgis-gee-repr mgis-gee-run-repr"
               aria-label="运行结果 getInfo 对象树">
            <GeeReprTree value={result.info} />
          </div>
        </div>
      )}
    </div>
  )
}