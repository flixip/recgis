/** 新建地图：先定维度，再进工作台。
 *
 * 维度写进工程文件、之后只读——不在项目内提供 2D/3D 切换，所以选择必须发生在创建这一步。
 */
import type { ReactNode } from 'react'
import type { MapDimension } from '../contract/types'
import { GlobeIcon, MapIcon } from '../view/icons'
import { Modal } from './Modal'

interface Props {
  onPick: (dimension: MapDimension) => void
  onClose: () => void
}

const CHOICES: { dimension: MapDimension; label: string; hint: string; icon: ReactNode }[] = [
  {
    dimension: '2d',
    label: '二维地图',
    hint: '平面地图视图，适合常规二维图层与快速浏览',
    icon: <MapIcon size={32} />,
  },
  {
    dimension: '3d',
    label: '三维地图',
    hint: '三维地球视图，使用 Cesium 渲染',
    icon: <GlobeIcon size={32} />,
  },
]

export function NewMapDialog({ onPick, onClose }: Props) {
  return (
    <Modal title="新建地图" subtitle="选择地图维度，创建后不可更改" width={470} onClose={onClose}>
      <div className="mgis-modal-body mgis-newmap-body">
        <div className="mgis-newmap-grid">
          {CHOICES.map((choice) => (
            <button key={choice.dimension} className="mgis-newmap-card" onClick={() => onPick(choice.dimension)}>
              <span className="mgis-newmap-art" aria-hidden>{choice.icon}</span>
              <b>{choice.label}</b>
              <em>{choice.hint}</em>
            </button>
          ))}
        </div>
      </div>
    </Modal>
  )
}