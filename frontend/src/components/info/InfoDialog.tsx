/** 资源详情对话框：General / 属性表 两个页签。
 *
 * 为什么是浮层而不是侧栏里的一张卡：侧栏要留给"有哪些文件"，属性一展开
 * 就把列表挤成一条缝；而属性是"看一个东西"的动作，看完就该关掉。
 * 栅格只有 General（它没有属性表这个概念），矢量多一页属性表。
 */
import { useEffect, useState } from 'react'
import type {
  CogStateDto, RasterInfoDto, ResourceDto, TableDto, VectorInfoDto,
} from '../../contract/types'
import { Modal } from '../Modal'
import { AttributeTab } from './AttributeTab'
import { RasterGeneral } from './RasterGeneral'
import { VectorGeneral } from './VectorGeneral'

type Tab = 'general' | 'table'

interface Props {
  resource: ResourceDto
  raster: RasterInfoDto | null
  vector: VectorInfoDto | null
  table: TableDto | null
  tableBusy: boolean
  state: CogStateDto | null
  loading: boolean
  busy: string | null
  onClose: () => void
  onPublish: () => void
  onConvert: (mode: 'auto' | 'external' | 'internal' | 'cog') => void
  onDelete: () => void
  onPage: (offset: number) => void
}

export function InfoDialog(props: Props) {
  const { resource, raster, vector, table, tableBusy, state, loading, busy } = props
  const [tab, setTab] = useState<Tab>('general')

  // 换一个文件就回到 General：上一份数据停在属性表第 7 页，新文件不该继承
  useEffect(() => { setTab('general') }, [resource.path])

  const isVector = resource.kind === 'vector'
  const matching = raster ?? vector
  const ready = matching?.path === resource.path

  const tabs: { id: Tab; label: string; count?: number }[] = [
    { id: 'general', label: 'General' },
    ...(isVector ? [{ id: 'table' as Tab, label: '属性表', count: table?.total }] : []),
  ]

  const dir = resource.path.replace(/[\\/][^\\/]+$/, '')
  // 发布门槛在服务端（栅格要有概览）：界面上提前说清楚，别等点了才弹 422
  const publishable = isVector || !state || state.ready

  return (
    <Modal
      title={<>{resource.name}</>}
      subtitle={<>
        <span className={`mgis-kind mgis-kind--${resource.kind}`} />
        {isVector ? '矢量' : '栅格'} · <span title={dir}>{dir}</span>
      </>}
      width={680}
      onClose={props.onClose}
      footer={
        <>
          <button className="mgis-btn mgis-btn-primary"
                  disabled={busy === 'publish' || !publishable}
                  title={publishable
                    ? '真源只有属性；发布成服务后才带渲染参数、才能进图层'
                    : '还没有概览层：先「补概览」或「转 COG」，否则首屏要扫全图'}
                  onClick={props.onPublish}>
            发布为服务
          </button>
          {resource.kind === 'raster' && (
            <>
              <button className="mgis-btn" disabled={!state || busy === 'convert'}
                      title="内部优先：已有内嵌就继续内嵌，否则外挂"
                      onClick={() => props.onConvert('auto')}>
                补概览
              </button>
              <button className="mgis-btn" disabled={!state || busy === 'convert'}
                      onClick={() => props.onConvert('cog')}>
                转 COG
              </button>
            </>
          )}
          <span className="mgis-spacer" />
          <button className="mgis-btn mgis-btn-danger"
                  disabled={busy === 'delete'}
                  onClick={props.onDelete}>
            删除
          </button>
        </>
      }
    >
      <div className="mgis-tabs" role="tablist">
        {tabs.map((item) => (
          <button
            key={item.id}
            role="tab"
            aria-selected={tab === item.id}
            className={`mgis-tab${tab === item.id ? ' is-on' : ''}`}
            onClick={() => setTab(item.id)}
          >
            {item.label}
            {item.count !== undefined && <span className="mgis-tab-count">{item.count}</span>}
          </button>
        ))}
      </div>

      <div className="mgis-modal-body mgis-info-body">
        {loading || !ready ? (
          <div className="mgis-muted">读取属性…</div>
        ) : tab === 'general' ? (
          raster
            ? <RasterGeneral raster={raster} state={state} />
            : vector ? <VectorGeneral vector={vector} /> : null
        ) : (
          <AttributeTab table={table} busy={tableBusy} onPage={props.onPage} />
        )}
      </div>
    </Modal>
  )
}

