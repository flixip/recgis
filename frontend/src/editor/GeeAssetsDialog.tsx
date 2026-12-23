/** GEE 项目资产（Assets）面板：浏览 projects/<project>/assets，并直接把资产发布成服务。
 *
 *  - 列表只调用后端 listAssets（一次分页，不逐项查元数据）；
 *  - 矢量 TABLE 资产：发布时后端冻结 GeoJSON/getInfo 到本地快照，服务 kind=vector；
 *  - 单景影像 IMAGE 资产：发布为只读 GEE 影像服务，默认带一个 autovisualize 出图层；
 *  - IMAGE_COLLECTION：不在资产面板零配置发布，转入「发布服务」面板先配置筛选算子。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { api, HttpError } from '../contract/api'
import type { GeeAssetDto, GeeAssetsDto, ServiceDto } from '../contract/types'
import {
  ChevronRightIcon, FolderIcon, FolderOpenIcon, GlobeIcon,
  RasterIcon, RefreshIcon, VectorIcon,
} from '../view/icons'
import { Modal } from './Modal'

const KIND_LABEL: Record<GeeAssetDto['kind'], string> = {
  folder: '文件夹',
  table: '矢量',
  image: '单景影像',
  image_collection: '影像集合',
  other: '其他',
}

function dateText(raw: string | null): string {
  if (!raw) return ''
  const text = String(raw)
  return text.length >= 10 ? text.slice(0, 10) : text
}

function sizeText(bytes: number | null): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

interface Props {
  onClose: () => void
  /** 发布成功：交给 App 登记服务、加入地图并关闭面板 */
  onPublished: (service: ServiceDto) => void
  /** 影像集合资产：转到发布服务面板，预填资产 ID 与类型 */
  onConfigureCollection: (payload: {
    datasetId: string
    datasetType: 'image_collection'
    title?: string
  }) => void
  onGoStart: () => void
}

export function GeeAssetsDialog({
  onClose, onPublished, onConfigureCollection, onGoStart,
}: Props) {
  const [data, setData] = useState<GeeAssetsDto | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<{ message: string; status: number | null } | null>(null)
  const [publishing, setPublishing] = useState<string | null>(null)
  const [publishError, setPublishError] = useState<{ id: string; message: string } | null>(null)
  const seq = useRef(0)

  const loadFolder = useCallback(async (parent: string | null) => {
    const ticket = ++seq.current
    setLoading(true)
    setError(null)
    setPublishError(null)
    try {
      const next = await api.geeAssets(parent ?? undefined)
      if (ticket !== seq.current) return
      setData(next)
    } catch (caught) {
      if (ticket !== seq.current) return
      setData(null)
      setError({
        message: (caught as Error).message || '读取 GEE 项目资产失败',
        status: caught instanceof HttpError ? caught.status : null,
      })
    } finally {
      if (ticket === seq.current) setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadFolder(null)
    return () => { seq.current += 1 }
  }, [loadFolder])

  const enterFolder = (asset: GeeAssetDto) => {
    setData(null)
    void loadFolder(asset.id)
  }

  const publish = async (asset: GeeAssetDto) => {
    if (publishing) return
    setPublishing(asset.id)
    setPublishError(null)
    try {
      const service = await api.geeAssetPublish({ asset_id: asset.id })
      setPublishing(null)
      onPublished(service)
    } catch (caught) {
      setPublishing(null)
      setPublishError({
        id: asset.id,
        message: (caught as Error).message || '发布资产失败',
      })
    }
  }

  const segments = (() => {
    if (!data || data.parent === data.root) return []
    const tail = data.parent.slice(data.root.length).replace(/^\/+/, '')
    return tail ? tail.split('/').filter(Boolean) : []
  })()

  const crumbParentFor = (index: number) => (
    index < 0 ? data?.root ?? null : `${data?.root ?? ''}/${segments.slice(0, index + 1).join('/')}`
  )

  const renderBody = () => {
    if (loading && !data) {
      return (
        <div className="mgis-gee-state" role="status">
          <span className="mgis-gee-spinner" aria-hidden="true" />
          <span>正在读取 GEE 项目资产列表…</span>
        </div>
      )
    }
    if (error && !data) {
      const sessionIssue = error.status === 409
      return (
        <div className="mgis-gee-state is-error" role="alert">
          <span>{error.message}</span>
          {sessionIssue && (
            <span className="mgis-gee-info-error-hint">
              后端 GEE 会话还没就绪：请到开始页的「GEE 凭证」初始化会话后再试。
            </span>
          )}
          <div className="mgis-gee-empty-actions">
            <button type="button" className="mgis-btn" onClick={() => void loadFolder(null)}>
              <RefreshIcon size={13} /><span>重试</span>
            </button>
            <button type="button" className="mgis-btn mgis-btn-primary" onClick={onGoStart}>
              <GlobeIcon size={13} /><span>去「GEE 凭证」</span>
            </button>
          </div>
        </div>
      )
    }
    if (!data) return null
    const assets = data.assets
    return (
      <div className="mgis-gee-assets">
        <div className="mgis-gee-assets-head">
          <div className="mgis-gee-assets-project">
            项目 <code>{data.project}</code>
            <span className="mgis-gee-assets-count">{assets.length} 项</span>
          </div>
          <div className="mgis-gee-assets-tools">
            <button type="button" className="mgis-btn"
                    disabled={loading || !!publishing}
                    onClick={() => void loadFolder(data.parent)}>
              {loading
                ? <span className="mgis-gee-spinner is-small" aria-hidden="true" />
                : <RefreshIcon size={13} />}
              <span>刷新</span>
            </button>
          </div>
        </div>

        <nav className="mgis-gee-assets-crumbs" aria-label="资产路径">
          <button type="button" className="mgis-gee-crumb"
                  disabled={data.parent === data.root}
                  title={data.root}
                  onClick={() => void loadFolder(data.root)}>
            资产根
          </button>
          {segments.map((part, index) => (
            <span key={`${part}-${index}`} className="mgis-gee-crumb-item">
              <ChevronRightIcon size={10} />
              <button type="button" className="mgis-gee-crumb"
                      disabled={index === segments.length - 1}
                      title={crumbParentFor(index) ?? undefined}
                      onClick={() => void loadFolder(crumbParentFor(index))}>
                {part}
              </button>
            </span>
          ))}
        </nav>

        {error && (
          <div className="mgis-gee-notice is-warn" role="alert">
            {error.message}；当前列表可能不是最新，可点「刷新」重试。
          </div>
        )}

        {assets.length === 0 ? (
          <div className="mgis-gee-empty is-compact">
            <span className="mgis-gee-empty-icon" aria-hidden="true"><FolderOpenIcon size={22} /></span>
            <h3>这个文件夹里没有资产</h3>
            <p>回到上一级看看，或点「刷新」重新读取当前项目。</p>
          </div>
        ) : (
          <div className="mgis-gee-asset-list">
            {assets.map((asset) => {
              const isFolder = asset.is_folder
              const canPublish = asset.kind === 'table' || asset.kind === 'image'
              const canConfigure = asset.kind === 'image_collection'
              const busy = publishing === asset.id
              const typeClass = asset.kind === 'table' || asset.kind === 'folder'
                ? 'is-table' : (asset.kind === 'other' ? 'is-table' : 'is-raster')
              return (
                <div key={asset.id}
                     className={`mgis-gee-asset${isFolder ? ' is-folder' : ''}`}
                     data-asset-id={asset.id}
                     onClick={isFolder ? () => enterFolder(asset) : undefined}>
                  <span className="mgis-gee-asset-icon" aria-hidden="true">
                    {isFolder
                      ? <FolderIcon size={18} />
                      : asset.kind === 'table'
                        ? <VectorIcon size={18} />
                        : <RasterIcon size={18} />}
                  </span>
                  <div className="mgis-gee-asset-main">
                    <div className="mgis-gee-asset-titleline">
                      <span className="mgis-gee-asset-title">{asset.name}</span>
                      <span className={`mgis-gee-type ${typeClass}`}>
                        {KIND_LABEL[asset.kind] ?? asset.type}
                      </span>
                    </div>
                    <div className="mgis-gee-asset-id"><code>{asset.id}</code></div>
                    <div className="mgis-gee-asset-meta">
                      {asset.update_time && <span>更新于 {dateText(asset.update_time)}</span>}
                      {asset.size_bytes !== null && asset.size_bytes !== undefined && (
                        <span>{sizeText(asset.size_bytes)}</span>
                      )}
                      {asset.kind === 'table' && <span>发布时冻结本地 GeoJSON 快照</span>}
                      {asset.kind === 'image' && <span>发布为只读 GEE 影像服务（自动拉伸）</span>}
                    </div>
                    {publishError?.id === asset.id && (
                      <div className="mgis-gee-asset-error" role="alert">
                        发布失败：{publishError.message}
                      </div>
                    )}
                  </div>
                  <div className="mgis-gee-asset-side">
                    {isFolder && (
                      <button type="button" className="mgis-btn"
                              onClick={(event) => { event.stopPropagation(); enterFolder(asset) }}>
                        <span>进入</span><ChevronRightIcon size={11} />
                      </button>
                    )}
                    {canPublish && (
                      <button type="button" className="mgis-btn mgis-btn-primary"
                              disabled={!!publishing}
                              onClick={() => void publish(asset)}>
                        {busy && <span className="mgis-gee-spinner is-small" aria-hidden="true" />}
                        <span>{busy ? '发布中…' : '发布服务'}</span>
                      </button>
                    )}
                    {canConfigure && (
                      <button type="button" className="mgis-btn"
                              disabled={!!publishing}
                              title="影像集合需要先配置时间范围、空间范围等筛选算子"
                              onClick={() => onConfigureCollection({
                                datasetId: asset.id,
                                datasetType: 'image_collection',
                                title: asset.name,
                              })}>
                        <span>配置发布</span>
                      </button>
                    )}
                    {!isFolder && !canPublish && !canConfigure && (
                      <span className="mgis-gee-tag">暂不支持</span>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        )}
        {data.truncated && (
          <div className="mgis-gee-more">当前文件夹资产过多，只显示了前 {assets.length} 项。</div>
        )}
      </div>
    )
  }

  return (
    <Modal
      title="GEE 项目资产"
      subtitle="查看当前项目下的 Assets，并直接发布成服务"
      width={720}
      onClose={onClose}
      footer={
        <div className="mgis-gee-footer">
          <span className="mgis-gee-footnote">
            矢量资产发布时冻结 getInfo 与本地 GeoJSON 快照；单景影像发布为只读 GEE 影像服务，发布后自动加入地图。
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