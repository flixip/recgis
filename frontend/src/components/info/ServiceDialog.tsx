/** 服务详情浮层：General / 可视化 / 属性表。
 *
 * 和 InfoDialog 的分工：那边是"看一个真源"（只有属性，没有渲染），
 * 这边是"看一个服务"——General 与属性表都从真源继承，只有可视化页是服务自己的东西。
 * 所以栅格服务三页里，属性表没有、可视化有；矢量服务正好相反。
 */
import { useEffect, useState } from 'react'
import { api } from '../../api'
import type {
  RasterInfoDto, ServiceDto, SpecDto, TableDto, VectorInfoDto,
} from '../../types'
import { Modal } from '../Modal'
import { AttributeTab } from './AttributeTab'
import { RasterGeneral } from './RasterGeneral'
import { Row, Section } from './parts'
import { RenderEditor } from './RenderEditor'
import { VectorGeneral } from './VectorGeneral'

type Tab = 'general' | 'render' | 'table'

interface Props {
  service: ServiceDto
  onClose: () => void
  onSaved: (service: ServiceDto) => void
  onAddToMap: (service: ServiceDto) => void
}

const MODE_LABEL: Record<string, string> = {
  rgb: 'RGB', continuous: '连续', unique: '唯一值', classes: '分级',
}

const TABLE_LIMIT = 50

export function ServiceDialog({ service, onClose, onSaved, onAddToMap }: Props) {
  const isExternal = service.source === 'external'
  const isVector = service.kind === 'vector'

  const [tab, setTab] = useState<Tab>('general')
  const [spec, setSpec] = useState<SpecDto | null>(null)
  const [raster, setRaster] = useState<RasterInfoDto | null>(null)
  const [vector, setVector] = useState<VectorInfoDto | null>(null)
  const [table, setTable] = useState<TableDto | null>(null)
  const [tableBusy, setTableBusy] = useState(false)
  const [loading, setLoading] = useState(!isExternal)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)

  useEffect(() => {
    if (isExternal || !service.path) return
    let alive = true
    setLoading(true)
    setError(null)
    const load = async () => {
      try {
        if (isVector) {
          const info = await api.vectorInfo(service.path as string)
          const page = await api.vectorTable(service.path as string, info.layer, 0, TABLE_LIMIT)
          if (!alive) return
          setVector(info)
          setTable(page)
          return
        }
        const [info, own] = await Promise.all([
          api.rasterInfo(service.path as string),
          api.serviceSpec(service.id),
        ])
        if (!alive) return
        setRaster(info)
        setSpec(own)
      } catch (failure) {
        if (alive) setError((failure as Error).message)
      } finally {
        if (alive) setLoading(false)
      }
    }
    void load()
    return () => { alive = false }
  }, [service.id, service.path, isExternal, isVector])

  const pageTable = async (offset: number) => {
    if (!service.path) return
    setTableBusy(true)
    try {
      setTable(await api.vectorTable(service.path, vector?.layer, offset, TABLE_LIMIT))
    } catch (failure) {
      setError((failure as Error).message)
    } finally {
      setTableBusy(false)
    }
  }

  /** 渲染参数是服务唯一可写的东西：存回去就拿新的 rev 与 spec */
  const saveRender = async (config: Record<string, unknown> | null) => {
    setSaving(true)
    setError(null)
    try {
      const updated = await api.updateService(service.id, { render: config })
      const own = await api.serviceSpec(updated.id)
      setSpec(own)
      onSaved(updated)
      setNotice(config ? '渲染已更新，图上按新参数重画' : '已重置为推荐档')
    } catch (failure) {
      setError((failure as Error).message)
      setNotice(null)          // 失败就别留着上一次的成功提示
    } finally {
      setSaving(false)
    }
  }

  const tabs: { id: Tab; label: string; count?: number }[] = [
    { id: 'general', label: 'General' },
    ...(!isExternal && !isVector ? [{ id: 'render' as Tab, label: '可视化' }] : []),
    ...(!isExternal && isVector ? [{ id: 'table' as Tab, label: '属性表', count: table?.total }] : []),
  ]

  const subtitle = (
    <>
      <span className={`mgis-kind mgis-kind--${service.kind}`} />
      {isVector ? '矢量服务' : '栅格服务'} ·{' '}
      {isExternal ? '外部（只读）' : `v${service.rev}`}
      {service.mode && <> · {MODE_LABEL[service.mode] ?? service.mode}</>}
      {service.stale && <span className="mgis-tag mgis-tag--warn">真源失效</span>}
    </>
  )

  return (
    <Modal
      title={<>{service.name}</>}
      subtitle={subtitle}
      width={780}
      onClose={onClose}
      footer={
        <>
          <button className="mgis-btn" onClick={() => onAddToMap(service)}>
            加入地图
          </button>
          <span className="mgis-spacer" />
          <button className="mgis-btn" onClick={onClose}>关闭</button>
        </>
      }
    >
      <div className="mgis-tabs" role="tablist">
        {tabs.map((item) => (
          <button key={item.id} role="tab" aria-selected={tab === item.id}
                  className={`mgis-tab${tab === item.id ? ' is-on' : ''}`}
                  onClick={() => setTab(item.id)}>
            {item.label}
            {item.count !== undefined && <span className="mgis-tab-count">{item.count}</span>}
          </button>
        ))}
      </div>

      <div className="mgis-modal-body mgis-info-body">
        {tab === 'general' && (
          isExternal ? (
            <Section title="外部服务">
              <div className="mgis-kv">
                <Row label="URL" value={service.url} />
                <Row label="来源" value="粘进来的 XYZ 模板" />
              </div>
              <div className="mgis-note">
                它没有真源：没有属性、没有渲染参数，也不能改。要改就去改上游的瓦片服务。
              </div>
            </Section>
          ) : loading || !(raster || vector) ? (
            <div className="mgis-muted">{error ? error : '读取真源属性…'}</div>
          ) : raster ? (
            <RasterGeneral raster={raster} state={null} />
          ) : vector ? (
            <VectorGeneral vector={vector} />
          ) : null
        )}

        {tab === 'render' && (
          spec ? (
            <>
              {notice && <div className="mgis-note mgis-note--ok">{notice}</div>}
              <RenderEditor
                key={`${service.rev}-${JSON.stringify(spec.config)}`}
                config={spec.config}
                meta={spec.meta}
                stats={raster?.stats ?? null}
                classes={raster?.classes ?? []}
                saving={saving}
                error={error}
                onSave={(config) => void saveRender(config)}
                onReset={() => void saveRender(null)}
              />
            </>
          ) : (
            <div className="mgis-muted">{error ?? '读取服务渲染参数…'}</div>
          )
        )}

        {tab === 'table' && (
          <AttributeTab table={table} busy={tableBusy} onPage={(offset) => void pageTable(offset)} />
        )}
      </div>
    </Modal>
  )
}



