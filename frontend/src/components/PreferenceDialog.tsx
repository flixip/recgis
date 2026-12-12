/** 界面偏好面板：只解决"控件显不显示、摆哪"。
 *
 * 每行一个开关 + 一组角位：关掉就整块不渲染（不是藏起来占位），角位选择跟着变灰。
 * dock 那行没有开关——它的"收起"本身就是关，而且收起来还要能点开。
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
  disabled?: boolean
  onClick: () => void
}

function Choice({ label, on, disabled, onClick }: ChoiceProps) {
  return (
    <button className={`mgis-choice-btn${on ? ' is-on' : ''}`} aria-pressed={on}
            disabled={disabled} onClick={onClick}>
      {label}
    </button>
  )
}

function Switch({ on, label, onToggle }: { on: boolean; label: string; onToggle: () => void }) {
  return (
    <button className={`mgis-switch${on ? ' is-on' : ''}`} role="switch" aria-checked={on}
            aria-label={label} title={on ? `隐藏${label}` : `显示${label}`} onClick={onToggle} />
  )
}

function CornerRow({ value, disabled, onPick }: {
  value: Corner
  disabled: boolean
  onPick: (corner: Corner) => void
}) {
  return (
    <div className={`mgis-choice${disabled ? ' is-off' : ''}`}>
      {CORNERS.map((item) => (
        <Choice key={item.id} label={item.label} on={value === item.id} disabled={disabled}
                onClick={() => onPick(item.id)} />
      ))}
    </div>
  )
}

export function PreferenceDialog({ prefs, onChange, onClose }: Props) {
  return (
    <Modal title="界面偏好" subtitle="改完立刻生效，下次打开还是这套" width={460} onClose={onClose}>
      <div className="mgis-prefs">
        <div className="mgis-pref-row">
          <Switch on={!prefs.dockClosed} label="操作 dock"
                  onToggle={() => onChange({ dockClosed: !prefs.dockClosed })} />
          <div className="mgis-pref-main">
            <span className="mgis-pref-label">操作 dock</span>
            <span className="mgis-pref-note">横条贴底边中间，竖条贴右边中间；收起是右边一个小方块</span>
          </div>
          <div className="mgis-choice">
            <Choice label="横" disabled={prefs.dockClosed}
                    on={!prefs.dockClosed && prefs.dockLayout === 'bottom'}
                    onClick={() => onChange({ dockLayout: 'bottom', dockClosed: false })} />
            <Choice label="竖" disabled={prefs.dockClosed}
                    on={!prefs.dockClosed && prefs.dockLayout === 'right'}
                    onClick={() => onChange({ dockLayout: 'right', dockClosed: false })} />
            <Choice label="收起" on={prefs.dockClosed}
                    onClick={() => onChange({ dockClosed: true })} />
          </div>
        </div>

        <div className="mgis-pref-row">
          <Switch on={prefs.layersVisible} label="图层管理器"
                  onToggle={() => onChange({ layersVisible: !prefs.layersVisible })} />
          <div className="mgis-pref-main">
            <span className="mgis-pref-label">图层管理器</span>
            <span className="mgis-pref-note">关掉就整块不画；开着时挑个角，躲开底图上的东西</span>
          </div>
          <CornerRow value={prefs.layers} disabled={!prefs.layersVisible}
                     onPick={(corner) => onChange({ layers: corner })} />
        </div>

        <div className="mgis-pref-row">
          <Switch on={prefs.zoomVisible} label="缩放按钮"
                  onToggle={() => onChange({ zoomVisible: !prefs.zoomVisible })} />
          <div className="mgis-pref-main">
            <span className="mgis-pref-label">缩放按钮</span>
            <span className="mgis-pref-note">Leaflet 自带的 +/−，滚轮缩放照样能用</span>
          </div>
          <CornerRow value={prefs.zoom} disabled={!prefs.zoomVisible}
                     onPick={(corner) => onChange({ zoom: corner })} />
        </div>

        <div className="mgis-prefs-note">
          图例不在这里调：它的位置属于每个服务（服务详情 → 可视化 → 图例）。
        </div>
      </div>
    </Modal>
  )
}
