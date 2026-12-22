/** GEE 数据集检索：用本地索引离线查官方 / 社区目录。
 *
 *  索引不是在对话框里下载的：没有索引时只提示回开始页的「GEE 凭证」下载，
 *  避免在工作台里偷偷联网。检索本身完全离线（后端只读 datasets.json）。
 *  结果先展示标题 / ID / 类型 / 提供方 / 来源 / 时间 / 标签 / 匹配理由，
 *  详情展开后给 GEE 调用片段、许可与外部目录链接；复制 ID 方便后续工具使用。
 *  非 table 结果可以直接点「发布服务」，把这个 ID 带进 GEE 只读影像服务弹窗。
 */
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { api } from '../contract/api'
import type {
  GeeDatasetDto, GeeDatasetIndexDto, GeeDatasetSearchDto, GeeDatasetSearchHitDto,
  GeeDatasetType,
} from '../contract/types'
import { GlobeIcon, KeyIcon, RasterIcon, RefreshIcon, SearchIcon } from '../view/icons'
import { Modal } from './Modal'

interface Props {
  onClose: () => void
  /** 回开始页并落到「GEE 凭证」面板 */
  onGoStart: () => void
  /** 把检索结果的数据集 ID 带进「发布 GEE 影像服务」弹窗（table 不提供发布） */
  onPublish: (payload: {
    datasetId: string
    datasetType: 'image_collection' | 'image'
    title: string
  }) => void
}

const TYPE_LABEL: Record<GeeDatasetType, string> = {
  image_collection: '影像集合',
  image: '单景影像',
  table: '表格',
}

const SOURCE_LABEL: Record<string, string> = {
  ee: '官方目录',
  community: '社区目录',
}

const TYPE_FILTERS: Array<{ value: GeeDatasetType | ''; label: string }> = [
  { value: '', label: '全部' },
  { value: 'image_collection', label: '影像集合' },
  { value: 'image', label: '单景影像' },
  { value: 'table', label: '表格' },
]

function stamp(seconds: number | null): string {
  if (!seconds) return '—'
  const date = new Date(seconds * 1000)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())} `
    + `${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function dateRangeOf(hit: GeeDatasetDto): string {
  if (hit.start_date && hit.end_date) return `${hit.start_date} ~ ${hit.end_date}`
  return hit.start_date || hit.end_date || ''
}

function HitCard(props: {
  hit: GeeDatasetSearchHitDto
  expanded: boolean
  copied: boolean
  onToggle: () => void
  onCopy: () => void
  onPublish: (payload: {
    datasetId: string
    datasetType: 'image_collection' | 'image'
    title: string
  }) => void
}) {
  const { hit, expanded, copied } = props
  const range = dateRangeOf(hit)
  const tags = expanded ? hit.tags : hit.tags.slice(0, 4)
  return (
    <article className={`mgis-gee-hit${expanded ? ' is-open' : ''}`} data-dataset-id={hit.id}>
      <div className="mgis-gee-hit-thumb" aria-hidden="true">
        <span className="mgis-gee-hit-thumb-fallback"><RasterIcon size={18} /></span>
        {hit.thumbnail_url && (
          <img src={hit.thumbnail_url} alt="" loading="lazy"
               onError={(event) => { event.currentTarget.style.display = 'none' }} />
        )}
      </div>

      <div className="mgis-gee-hit-main">
        <div className="mgis-gee-hit-titleline">
          <span className="mgis-gee-hit-title" title={hit.title}>{hit.title}</span>
          <span className={`mgis-gee-type ${hit.type === 'table' ? 'is-table' : 'is-raster'}`}>
            {TYPE_LABEL[hit.type] ?? hit.type}
          </span>
        </div>
        <div className="mgis-gee-hit-id"><code>{hit.id}</code></div>
        <div className="mgis-gee-hit-meta">
          <span title={hit.provider}>{hit.provider}</span>
          <span>{SOURCE_LABEL[hit.source] ?? hit.source}</span>
          {range && <span>{range}</span>}
        </div>
        {tags.length > 0 && (
          <div className="mgis-gee-hit-tags">
            {tags.map((tag) => <span className="mgis-gee-tag" key={tag}>{tag}</span>)}
            {!expanded && hit.tags.length > tags.length && (
              <span className="mgis-gee-tag is-more">+{hit.tags.length - tags.length}</span>
            )}
          </div>
        )}
        {hit.match_reasons.length > 0 && (
          <div className="mgis-gee-hit-why">匹配：{hit.match_reasons.join(' · ')}</div>
        )}
        {expanded && (
          <div className="mgis-gee-hit-detail">
            <div className="mgis-gee-detail-row">
              <span>GEE 调用</span>
              <code>{hit.snippet}</code>
            </div>
            {hit.license && (
              <div className="mgis-gee-detail-row"><span>许可</span><span>{hit.license}</span></div>
            )}
            {hit.thematic_group && (
              <div className="mgis-gee-detail-row">
                <span>主题</span><span>{hit.thematic_group}</span>
              </div>
            )}
            {(hit.asset_url || hit.docs_url || hit.sample_code) && (
              <div className="mgis-gee-detail-links">
                {hit.asset_url && (
                  <a href={hit.asset_url} target="_blank" rel="noreferrer">数据集目录页</a>
                )}
                {hit.docs_url && (
                  <a href={hit.docs_url} target="_blank" rel="noreferrer">文档</a>
                )}
                {hit.sample_code && (
                  <a href={hit.sample_code} target="_blank" rel="noreferrer">示例代码</a>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      <div className="mgis-gee-hit-side">
        {hit.type !== 'table' && (
          <button type="button" className="mgis-btn mgis-btn-primary mgis-btn-sm"
                  title="用这个数据集创建只读 GEE 影像服务"
                  onClick={() => props.onPublish({
                    datasetId: hit.id,
                    datasetType: hit.type === 'image' ? 'image' : 'image_collection',
                    title: hit.title,
                  })}>
            发布服务
          </button>
        )}
        <button type="button" className="mgis-btn mgis-btn-sm" onClick={props.onCopy}>
          {copied ? '已复制' : '复制 ID'}
        </button>
        <button type="button" className="mgis-link mgis-gee-detail-toggle"
                aria-expanded={expanded} onClick={props.onToggle}>
          {expanded ? '收起详情' : '详情'}
        </button>
      </div>
    </article>
  )
}

export function GeeDatasetDialog({ onClose, onGoStart, onPublish }: Props) {
  const [index, setIndex] = useState<GeeDatasetIndexDto | null>(null)
  const [statusError, setStatusError] = useState<string | null>(null)
  const [statusBusy, setStatusBusy] = useState(true)

  const [input, setInput] = useState('')
  const [submittedQuery, setSubmittedQuery] = useState('')
  const [filter, setFilter] = useState<GeeDatasetType | ''>('')
  const [result, setResult] = useState<GeeDatasetSearchDto | null>(null)
  const [searching, setSearching] = useState(false)
  const [searchError, setSearchError] = useState<string | null>(null)
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [copiedId, setCopiedId] = useState<string | null>(null)

  const searchSeq = useRef(0)
  const copyTimer = useRef<number | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const indexPresent = index?.present === true

  const loadStatus = useCallback(async () => {
    setStatusBusy(true)
    setStatusError(null)
    try {
      setIndex(await api.geeDatasetIndexStatus())
    } catch (error) {
      setStatusError((error as Error).message || '检查本地索引状态失败')
    } finally {
      setStatusBusy(false)
    }
  }, [])

  useEffect(() => { void loadStatus() }, [loadStatus])

  /* 从开始页回来时下载可能还在后台跑：缺索引且下载中时轮询，完成后自动进入检索界面 */
  useEffect(() => {
    if (!index?.downloading || index.present) return
    let stopped = false
    let timer = 0
    const tick = () => {
      timer = window.setTimeout(() => {
        void api.geeDatasetIndexStatus()
          .then((next) => {
            if (stopped) return
            setIndex(next)
            if (next.downloading && !next.present) tick()
          })
          .catch(() => { /* 轮询偶尔失败时保持等待，用户可手动重新检查 */ })
      }, 500)
    }
    tick()
    return () => { stopped = true; window.clearTimeout(timer) }
  }, [index?.downloading, index?.present])

  useEffect(() => {
    if (indexPresent) inputRef.current?.focus()
  }, [indexPresent])

  useEffect(() => () => {
    if (copyTimer.current !== null) window.clearTimeout(copyTimer.current)
  }, [])

  const doSearch = useCallback(async (rawQuery: string, nextFilter: GeeDatasetType | '') => {
    const text = rawQuery.trim()
    if (!text) return
    const seq = ++searchSeq.current
    setSubmittedQuery(text)
    setFilter(nextFilter)
    setSearching(true)
    setSearchError(null)
    setExpandedId(null)
    try {
      const data = await api.geeDatasetSearch(text, nextFilter)
      if (seq !== searchSeq.current) return
      setResult(data)
    } catch (error) {
      if (seq !== searchSeq.current) return
      setResult(null)
      setSearchError((error as Error).message || '检索失败')
    } finally {
      if (seq === searchSeq.current) setSearching(false)
    }
  }, [])

  const submitSearch = (event: FormEvent) => {
    event.preventDefault()
    void doSearch(input, filter)
  }

  const pickPreset = (query: string) => {
    setInput(query)
    void doSearch(query, '')
  }

  const pickFilter = (value: GeeDatasetType | '') => {
    if (value === filter) return
    if (submittedQuery) void doSearch(submittedQuery, value)
    else setFilter(value)
  }

  const copyId = async (id: string) => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(id)
      } else {
        throw new Error('clipboard unavailable')
      }
    } catch {
      const area = document.createElement('textarea')
      area.value = id
      area.style.position = 'fixed'
      area.style.opacity = '0'
      document.body.appendChild(area)
      area.select()
      try { document.execCommand('copy') } finally { area.remove() }
    }
    setCopiedId(id)
    if (copyTimer.current !== null) window.clearTimeout(copyTimer.current)
    copyTimer.current = window.setTimeout(() => {
      setCopiedId((current) => (current === id ? null : current))
      copyTimer.current = null
    }, 1500)
  }

  const recommendations = index?.recommendations ?? []
  const recBlock = recommendations.length > 0 && (
    <div className="mgis-gee-recs">
      <div className="mgis-gee-recs-title">推荐检索</div>
      <div className="mgis-gee-rec-list">
        {recommendations.map((rec) => (
          <button key={rec.id} type="button" className="mgis-gee-rec"
                  title={`检索：${rec.query}`} onClick={() => pickPreset(rec.query)}>
            {rec.label}
          </button>
        ))}
      </div>
    </div>
  )

  const renderBody = () => {
    if (statusBusy && !index) {
      return (
        <div className="mgis-gee-state" role="status">
          <span className="mgis-gee-spinner" aria-hidden="true" />
          <span>正在检查本地 GEE 数据集索引…</span>
        </div>
      )
    }
    if (!index) {
      return (
        <div className="mgis-gee-state is-error" role="alert">
          <span>{statusError ?? '读不到本地 GEE 数据集索引状态'}</span>
          <button type="button" className="mgis-btn" onClick={() => void loadStatus()}>
            <RefreshIcon size={13} /><span>重试</span>
          </button>
        </div>
      )
    }
    if (!index.present) {
      if (index.downloading) {
        return (
          <div className="mgis-gee-state" role="status">
            <span className="mgis-gee-spinner" aria-hidden="true" />
            <span>
              数据集索引正在下载中（已等待 {Math.max(1, Math.round(index.elapsed_ms / 1000))} 秒），
              完成后会自动进入检索…
            </span>
          </div>
        )
      }
      const failed = index.state === 'error'
      return (
        <div className="mgis-gee-empty" data-testid="gee-index-missing">
          <span className="mgis-gee-empty-icon" aria-hidden="true"><KeyIcon size={24} /></span>
          <h3>{failed ? '本地 GEE 数据集索引不可用' : '还没有本地 GEE 数据集索引'}</h3>
          <p>
            {failed && index.detail
              ? index.detail
              : '请回到开始页的「GEE 凭证」里下载 GEE 数据集索引，再回到这里检索。'}
          </p>
          <p className="mgis-gee-empty-hint">
            索引只保存官方与社区数据集的目录元数据，下载一次后可在「数据 → 检索」离线查询，不会在检索时联网。
          </p>
          <div className="mgis-gee-empty-actions">
            <button type="button" className="mgis-btn mgis-btn-primary" onClick={onGoStart}>
              <GlobeIcon size={13} /><span>回到开始页的「GEE 凭证」</span>
            </button>
            <button type="button" className="mgis-btn" onClick={() => void loadStatus()}>
              <RefreshIcon size={13} /><span>重新检查</span>
            </button>
          </div>
        </div>
      )
    }

    return (
      <div className="mgis-gee">
        <div className="mgis-gee-top">
          <form className="mgis-gee-searchrow" onSubmit={submitSearch}>
            <div className="mgis-gee-searchbox">
              <SearchIcon size={14} />
              <input
                ref={inputRef}
                className="mgis-gee-input"
                value={input}
                placeholder="检索 GEE 数据集，如 Sentinel-2、高程 DEM、夜间灯光"
                aria-label="检索 GEE 数据集"
                onChange={(event) => setInput(event.target.value)}
              />
            </div>
            <button type="submit" className="mgis-btn mgis-btn-primary"
                    disabled={!input.trim() || searching}>
              {searching && <span className="mgis-gee-spinner is-small" aria-hidden="true" />}
              <span>{searching ? '检索中…' : '检索'}</span>
            </button>
          </form>

          <div className="mgis-gee-toolbar">
            <div className="mgis-gee-filters" role="group" aria-label="按数据集类型筛选">
              {TYPE_FILTERS.map((item) => (
                <button key={item.value || 'all'} type="button"
                        className={`mgis-gee-filter${filter === item.value ? ' is-on' : ''}`}
                        aria-pressed={filter === item.value}
                        onClick={() => pickFilter(item.value)}>
                  {item.label}
                </button>
              ))}
            </div>
            <span className="mgis-gee-indexmeta" title={`索引文件：${index.path}`}>
              本地索引 {index.count.toLocaleString()} 条 · 更新于 {stamp(index.updated_at)}
              {index.downloading ? ' · 后台更新中' : ''}
            </span>
          </div>
          {index.detail && (
            <div className="mgis-gee-notice is-warn">
              上次更新索引失败：{index.detail}；当前继续使用已有索引。
            </div>
          )}
        </div>

        <div className="mgis-gee-body">
          {searchError ? (
            <div className="mgis-gee-state is-error" role="alert">
              <span>{searchError}</span>
              <button type="button" className="mgis-btn"
                      onClick={() => void doSearch(submittedQuery || input, filter)}>
                <RefreshIcon size={13} /><span>重试</span>
              </button>
            </div>
          ) : searching ? (
            <div className="mgis-gee-state" role="status">
              <span className="mgis-gee-spinner" aria-hidden="true" />
              <span>正在本地检索…</span>
            </div>
          ) : result ? (
            <>
              <div className="mgis-gee-resulthead">
                <span>
                  “{result.query}” 找到 <b>{result.total.toLocaleString()}</b> 条
                  {result.total > result.returned ? `，显示前 ${result.returned} 条` : ''}
                </span>
                {filter && <span className="mgis-gee-resultfilter">已筛选：{TYPE_LABEL[filter]}</span>}
              </div>
              {result.results.length > 0 ? (
                <>
                  <div className="mgis-gee-list">
                    {result.results.map((hit) => (
                      <HitCard
                        key={hit.id}
                        hit={hit}
                        expanded={expandedId === hit.id}
                        copied={copiedId === hit.id}
                        onToggle={() => setExpandedId(expandedId === hit.id ? null : hit.id)}
                        onCopy={() => void copyId(hit.id)}
                        onPublish={onPublish}
                      />
                    ))}
                  </div>
                  {result.total > result.returned && (
                    <div className="mgis-gee-more">
                      仅显示前 {result.returned} 条；缩小关键词或加类型筛选会更精确。
                    </div>
                  )}
                </>
              ) : (
                <div className="mgis-gee-empty is-compact">
                  <span className="mgis-gee-empty-icon" aria-hidden="true"><SearchIcon size={20} /></span>
                  <h3>没有找到匹配的数据集</h3>
                  <p>换个关键词，或放宽类型筛选；也可以点下面的推荐检索。</p>
                </div>
              )}
              {result.results.length === 0 && recBlock}
            </>
          ) : (
            <>
              {recBlock}
              <div className="mgis-gee-hint">
                本地离线检索：支持英文关键词、多词组合，以及中文意图词（如「高程」「地表温度」「夜间灯光」）。
                点击推荐或输入关键词开始。
              </div>
            </>
          )}
        </div>
      </div>
    )
  }

  return (
    <Modal
      title="GEE 数据集检索"
      subtitle="本地索引 · 离线查找官方与社区数据集"
      width={613}
      onClose={onClose}
      footer={
        <div className="mgis-gee-footer">
          <span className="mgis-gee-footnote">
            索引只含目录元数据；检索在本机离线完成，不调用 GEE 接口。
          </span>
          <button type="button" className="mgis-btn" onClick={onClose}>关闭</button>
        </div>
      }>
      <div className="mgis-gee-dialog">
        {renderBody()}
      </div>
    </Modal>
  )
}