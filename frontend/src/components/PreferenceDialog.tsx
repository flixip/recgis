/** 界面偏好面板：只解决"控件摆哪"。
 *
 * 不把图例放进来：图例的位置是**服务**的事（服务详情里每人一份），
 * 这里再设一个就有两份真相，谁覆盖谁说不清。
 */
import { Modal } from './Modal'
import { CORNERS, type Corner, type Prefs } from '../prefs'

interface Props {
  prefs: Prefs
  onChange: (patch: Partial<Prefs>) => void
  onClose: () => void
}

interface ChoiceProps {
  label: string
  on: boolean
  onClick: () => void
}

function Choice({ label, on, onClick }: ChoiceProps) {
  return (
    <button className={`mgis-choice-btn${on ? ' is-on' : ''}`} aria-pressed={on} onClick={onClick}>
      {label}
    </button>
  )
}

function CornerRow({ value, onPick }: { value: Corner; onPick: (corner: Corner) => void }) {
  return (
    <div className="mgis-choice">
      {CORNERS.map((item) => (
        <Choice key={item.id} label={item.label} on={value === item.id}
                onClick={() => onPick(item.id)} />
      ))}
    </div>
  )
}

export function PreferenceDialog({ prefs, onChange, onClose }: Props) {
  return (
    <Modal title="界面偏好" subtitle="改完立刻生效，下次打开还是这套" width={430} onClose={onClose}>
      <div className="mgis-prefs">
        <div className="mgis-pref-row">
          <div className="mgis-pref-main">
            <span className="mgis-pref-label">操作 dock</span>
            <span className="mgis-pref-note">横条贴底边中间，竖条贴右边中间；收起是右边一个小方块</span>
          </div>
          <div className="mgis-choice">
            <Choice label="横" on={!prefs.dockClosed && prefs.dockLayout === 'bottom'}
                    onClick={() => onChange({ dockLayout: 'bottom', dockClosed: false })} />
            <Choice label="竖" on={!prefs.dockClosed && prefs.dockLayout === 'right'}
                    onClick={() => onChange({ dockLayout: 'right', dockClosed: false })} />
            <Choice label="收起" on={prefs.dockClosed}
                    onClick={() => onChange({ dockClosed: true })} />
          </div>
        </div>

        <div className="mgis-pref-row">
          <div className="mgis-pref-main">
            <span className="mgis-pref-label">图层管理器</span>
            <span className="mgis-pref-note">放在哪个角，躲开底图上的东西</span>
          </div>
          <CornerRow value={prefs.layers} onPick={(corner) => onChange({ layers: corner })} />
        </div>

        <div className="mgis-pref-row">
          <div className="mgis-pref-main">
            <span className="mgis-pref-label">缩放按钮</span>
            <span className="mgis-pref-note">Leaflet 自带的 +/−</span>
          </div>
          <CornerRow value={prefs.zoom} onPick={(corner) => onChange({ zoom: corner })} />
        </div>

        <div className="mgis-prefs-note">
          图例不在这里调：它的位置属于每个服务（服务详情 → 可视化 → 图例）。
        </div>
      </div>
    </Modal>
  )
}
