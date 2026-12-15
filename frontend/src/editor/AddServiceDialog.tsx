/** 添加服务：一个浮层干两件事——从已发布里挑一个入图，或粘一个 XYZ 模板新建外部服务。
 *
 *  为什么是浮层而不是面板里的一行输入框：这两件事都不常做，却都要"看着服务列表"做
 *  （挑一个、或者确认真没有重复的）。塞在目录里会把树挤掉半屏，而且目录随时可能收起，
 *  收起来就找不到入口了。功能区「数据 → 添加服务」和目录「服务 → 数据服务 +」开的是同一层。
 */
import { useState } from 'react'
import { Modal } from './Modal'
import { ServiceIcon, TrashIcon } from '../view/icons'
import type { ServiceDto } from '../contract/types'
import { MODE_LABEL } from './CatalogPanels'

export function AddServiceDialog(props: {
  services: ServiceDto[]
  /** 一点就入图（表走 onOpen，它进不了地图） */
  onAdd: (service: ServiceDto) => void
  onOpen: (service: ServiceDto) => void
  onDelete: (service: ServiceDto) => void
  onPublishUrl: (url: string) => void
  onClose: () => void
}) {
  const [url, setUrl] = useState('')
  const [error, setError] = useState<string | null>(null)

  const submit = () => {
    const text = url.trim()
    if (!text) {
      setError('先粘一个瓦片模板')
      return
    }
    const missing = ['{z}', '{x}', '{y}'].filter((token) => !text.includes(token))
    if (missing.length > 0) {
      setError(`模板里缺 ${missing.join(' / ')}（形如 …/{z}/{x}/{y}.png）`)
      return
    }
    setError(null)
    setUrl('')
    props.onPublishUrl(text)
  }

  return (
    <Modal title="添加服务" subtitle="粘一个瓦片模板，或从已发布的里挑一个" width={560}
           onClose={props.onClose}>
      <div className="mgis-addsvc">
        <div className="mgis-addsvc-url">
          <input className="mgis-input" placeholder="https://…/{z}/{x}/{y}.png"
                 aria-label="外部瓦片模板" value={url}
                 onChange={(event) => { setUrl(event.target.value); setError(null) }}
                 onKeyDown={(event) => { if (event.key === 'Enter') submit() }} />
          <button className="mgis-btn" onClick={submit}>添加</button>
        </div>
        {error && <div className="mgis-note mgis-note--error">{error}</div>}
        <div className="mgis-addsvc-hint">
          模板里要有 {'{z} {x} {y}'} 三个占位符；建出来是一个只读的外部服务，真源在别人那儿。
        </div>

        <div className="mgis-addsvc-head">
          已发布的服务<em>{props.services.length}</em>
        </div>
        <div className="mgis-addsvc-list">
          {props.services.length === 0 && (
            <div className="mgis-tree-empty">
              还没有服务：在目录里选中一个数据行，点行尾的 ⤴ 发布成服务
            </div>
          )}
          {props.services.map((service) => {
            const isTable = service.kind === 'table'
            return (
              <div key={service.id}
                   className={`mgis-row mgis-row--svc${service.stale ? ' is-stale' : ''}`}
                   title={isTable
                     ? `${service.name}\n表不是地理数据：点开看结构与列摘要`
                     : `${service.name}\n点一下加入地图`}
                   onClick={() => (isTable ? props.onOpen(service) : props.onAdd(service))}>
                <span className={`mgis-row-icon is-service${service.source === 'external' ? ' is-external' : ''}`}>
                  <ServiceIcon />
                </span>
                <span className="mgis-row-name">{service.name}</span>
                {isTable
                  ? <span className="mgis-tag">表</span>
                  : service.source === 'external'
                    ? <span className="mgis-tag">外部</span>
                    : service.mode && <span className="mgis-tag">{MODE_LABEL[service.mode] ?? service.mode}</span>}
                {service.stale && <span className="mgis-tag mgis-tag--warn">失效</span>}
                <span className="mgis-row-ops">
                  <button className="mgis-icon-btn is-danger" title="删除服务（不动真源）"
                          aria-label={`删除服务：${service.name}`}
                          onClick={(event) => { event.stopPropagation(); props.onDelete(service) }}>
                    <TrashIcon />
                  </button>
                </span>
                <span className="mgis-row-size">{isTable ? '表' : `v${service.rev}`}</span>
              </div>
            )
          })}
        </div>
      </div>
    </Modal>
  )
}