/** 服务详情浮层：General / 可视化 / 属性表。
 *
 * 和 InfoDialog 的分工：那边是"看一个真源"（只有属性，没有渲染），
 * 这边是"看一个服务"——General 与属性表都从真源继承，只有可视化页是服务自己的东西。
 * 所以栅格服务三页里属性表没有、可视化有；矢量服务的可视化以点/线/面符号化为主，
 * 图例收在底下的折叠块里（矢量本质就是点线面的可视化）。
 *
 * 可视化的写入口只有一个：底部的「应用」。渲染参数、矢量符号化与图例一起发 PATCH，
 * rev 只在栅格渲染真的变了时才涨（图例/符号化影响的是显示，不是瓦片）。
 */
import { useEffect, useState } from 'react'
import { api } from '../../contract/api'
import type {
  ChartDto, ChartSlotDto, ChartSpecDto, LegendConfigDto, MapDimension, RasterInfoDto, ServiceDto,
  SpecDto, TableDto, TablePageDto, TableStateDto, VectorInfoDto, VectorStyle,
} from '../../contract/types'
import { TABLE_LIMIT } from '../../domain/table'
import { Modal } from '../Modal'
import { AttributeTab } from '../../view/info/AttributeTab'
import { ChartTab } from './ChartTab'
import { VectorVisualForm } from './VectorVisualForm'
import { RasterGeneral } from '../../view/info/RasterGeneral'
import { Row, Section } from '../../view/info/parts'
import { RenderEditor } from './RenderEditor'
import { TableGeneral } from '../../view/info/TableGeneral'
import { VectorGeneral } from '../../view/info/VectorGeneral'

export type ServiceTab = 'general' | 'render' | 'table'
type Tab = ServiceTab

interface Props {
  service: ServiceDto
  /** 打开弹窗时地图的维度：二维地图的线符号面板里「3D 突起线」置灰 */
  dimension?: MapDimension
  /** 打开时落在哪一页：从图上数据里点「表」那一行进来时直接落在「属性表」 */
  initialTab?: Tab
  onClose: () => void
  onSaved: (service: ServiceDto) => void
  onAddToMap: (service: ServiceDto) => void
  /** 展示区里已经有的图 + 两个写口：表服务的「可视化」页靠这三个把图挂上/取下 */
  charts: ChartDto[]
  onAttachChart: (service: string, spec: ChartSpecDto, slot: ChartSlotDto) => Promise<void>
  onDetachChart: (chartId: string) => Promise<void>
}

const MODE_LABEL: Record<string, string> = {
  rgb: 'RGB', continuous: '连续', unique: '唯一值', classes: '分级',
}

export function ServiceDialog({
  service, dimension, initialTab, onClose, onSaved, onAddToMap, charts, onAttachChart, onDetachChart,
}: Props) {
  const isExternal = service.source === 'external'
  const isVector = service.kind === 'vector'
  /** 表服务：和矢量一样"属性从真源继承"，但它连渲染页都没有（图表是文档的事） */
  const isTable = service.kind === 'table'
  /** 地形服务：由「DEM 转地形」从 DEM 生成的自包含 .mgterrain + terrain 服务；不是叠加图层 */
  const isTerrain = service.kind === 'terrain'

  const [tab, setTab] = useState<Tab>(initialTab ?? 'general')
  const [spec, setSpec] = useState<SpecDto | null>(null)
  const [raster, setRaster] = useState<RasterInfoDto | null>(null)
  const [vector, setVector] = useState<VectorInfoDto | null>(null)
  const [tableState, setTableState] = useState<TableStateDto | null>(null)
  const [table, setTable] = useState<TableDto | TablePageDto | null>(null)
  const [tableBusy, setTableBusy] = useState(false)
  const [loading, setLoading] = useState(!isExternal && !isTerrain)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)

  useEffect(() => {
    if (isExternal || !service.path || isTerrain) return
    let alive = true
    setLoading(true)
    setError(null)
    const load = async () => {
      try {
        if (isTable) {
          const [state, first] = await Promise.all([
            api.tableState(service.path as string, null),
            api.tablePage(service.path as string, null, 0, TABLE_LIMIT),
          ])
          if (!alive) return
          setTableState(state)
          setTable(first)
          return
        }
        if (isVector) {
          const info = await api.vectorInfo(service.path as string)
          const page = await api.vectorTable(service.path as string, info.layer, 0, TABLE_LIMIT)
          if (!alive) return
          setVector(info)
          setTable(page)
          return
        }
        // 表达式服务：服务不落文件，General 页该显示公式算出来的那一段，
        // 不是源文件那几个波段（否则 12 行统计和图上单波段对不上）
        const formula = service.render?.expression as string | undefined
        const [info, own] = await Promise.all([
          api.rasterInfo(service.path as string, formula ?? null),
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
  }, [service.id, service.path, isExternal, isVector, isTable, isTerrain])

  const pageTable = async (offset: number) => {
    if (!service.path) return
    setTableBusy(true)
    try {
      setTable(isTable
        ? await api.tablePage(service.path, tableState?.sheet ?? null, offset, TABLE_LIMIT)
        : await api.vectorTable(service.path, vector?.layer, offset, TABLE_LIMIT))
    } catch (failure) {
      setError((failure as Error).message)
    } finally {
      setTableBusy(false)
    }
  }

  /** 可视化页唯一的写入口：渲染（矢量没有）、符号化与图例一次发出去，rev 只跟栅格渲染走 */
  const saveService = async (
    config: Record<string, unknown> | null,
    legend: LegendConfigDto,
    vectorStyle?: VectorStyle,
  ) => {
    setSaving(true)
    setError(null)
    try {
      const updated = await api.updateService(
        service.id,
        isVector
          ? { legend, vector_style: vectorStyle ?? service.vector_style ?? null }
          : { render: config, legend })
      if (!isVector) setSpec(await api.serviceSpec(updated.id))
      onSaved(updated)
      const sameLegend = JSON.stringify(updated.legend) === JSON.stringify(service.legend)
      const sameStyle = JSON.stringify(updated.vector_style ?? null)
        === JSON.stringify(service.vector_style ?? null)
      setNotice(updated.rev !== service.rev
        ? '渲染已更新，图上按新参数重画'
        : isVector
          ? (sameLegend && sameStyle
            ? '表单和服务上存的一样，没改动'
            : '矢量符号化 / 图例已更新，图上与分享页按新样式显示')
          : sameLegend ? '表单和服务上存的一样，没改动' : '图例已更新，图上按新名字/位置重摆')
    } catch (failure) {
      setError((failure as Error).message)
      setNotice(null)          // 失败就别留着上一次的成功提示
    } finally {
      setSaving(false)
    }
  }

  const tabs: { id: Tab; label: string; count?: number }[] = [
    { id: 'general', label: 'General' },
    // 表的顺序按用户的说法：general / 属性表 / 可视化——先看数据，再决定怎么画
    ...(!isExternal && !isTable && !isTerrain ? [{ id: 'render' as Tab, label: '可视化' }] : []),
    ...(!isExternal && (isVector || isTable)
      ? [{ id: 'table' as Tab, label: '属性表', count: table?.total }]
      : []),
    ...(!isExternal && isTable ? [{ id: 'render' as Tab, label: '可视化' }] : []),
  ]

  const subtitle = (
    <>
      <span className={`mgis-kind mgis-kind--${service.kind}`} />
      {isTable ? '表服务' : isTerrain ? '地形服务' : isVector ? '矢量服务' : '栅格服务'} ·{' '}
      {isExternal ? '外部（只读）' : `v${service.rev}`}
      {service.mode && <> · {MODE_LABEL[service.mode] ?? service.mode}</>}
      {service.stale && <span className="mgis-tag mgis-tag--warn">真源失效</span>}
    </>
  )

  return (
    <Modal
      title={<>{service.name}</>}
      subtitle={subtitle}
      width={isVector ? 880 : undefined}
      onClose={onClose}
      footer={
        <>
          {/* 表不进图层：同样的位置换个说法——「加入图上数据」只是把表挂到这张图上
              （看属性、给图表出数），不会变成一层 */}
          <button className="mgis-btn" onClick={() => onAddToMap(service)}
                  title={isTable
                    ? '表不进图层：只挂在图上，看属性、给图表出数'
                    : isTerrain
                      ? '加入三维地图后直接作为地形，不进叠加图层'
                      : undefined}>
            {isTable ? '加入图上数据' : isTerrain ? '加入三维地图' : '加入地图'}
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
          ) : isTerrain ? (
            <Section title="地形服务">
              <div className="mgis-kv">
                <Row label="类型" value="独立地形服务（DEM 转地形生成）" />
                <Row label="地形文件" value={service.path} />
                <Row label="版本" value={`v${service.rev}`} />
              </div>
              <div className="mgis-note">
                自包含 .mgterrain 文件，已不依赖原 DEM。点「加入三维地图」后它就是这张图的地形，
                不会作为叠加图层出现；可在图层管理器的「地形」里撤掉。
              </div>
            </Section>
          ) : isTable ? (
            tableState
              ? <TableGeneral table={tableState} />
              : <div className="mgis-muted">{error ?? '读取表结构…'}</div>
          ) : loading || !(raster || vector) ? (
            <div className="mgis-muted">{error ? error : '读取真源属性…'}</div>
          ) : raster ? (
            <RasterGeneral raster={raster} state={null} />
          ) : vector ? (
            <VectorGeneral vector={vector} />
          ) : null
        )}

        {tab === 'render' && (
          isTable ? (
            tableState
              ? <ChartTab service={service} table={tableState} charts={charts}
                          onAttach={onAttachChart} onRemove={onDetachChart} />
              : <div className="mgis-muted">{error ?? '读取表结构…'}</div>
          ) : isVector ? (
            <>
              {notice && <div className="mgis-note mgis-note--ok">{notice}</div>}
              <VectorVisualForm
                key={`${JSON.stringify(service.vector_style ?? null)}-${JSON.stringify(service.legend)}`}
                style={service.vector_style ?? null}
                legend={service.legend}
                serviceName={service.name}
                dimension={dimension}
                saving={saving}
                error={error}
                onSave={(style, legend) => void saveService(null, legend, style)}
              />
            </>
          ) : spec ? (
            <>
              {notice && <div className="mgis-note mgis-note--ok">{notice}</div>}
              <RenderEditor
                key={`${service.rev}-${JSON.stringify(spec.config)}-${JSON.stringify(service.legend)}`}
                config={spec.config}
                legend={service.legend}
                meta={spec.meta}
                stats={raster?.stats ?? null}
                classes={raster?.classes ?? []}
                path={service.path}
                savedLegend={spec.legend}
                serviceName={service.name}
                saving={saving}
                error={error}
                onSave={(config, legend) => void saveService(config, legend)}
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



