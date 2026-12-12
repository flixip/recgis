/** 界面偏好面板：只解决"控件显不显示、摆在哪"。
 *
 * 工具条是两排：**展开**挑方向和贴哪边，**收起**挑落哪个角。
 * 两排是联动的——横条只允许收到上边或下边那两个角，竖条只允许左或右那两个，
 * 这样收起动画只走一小段，不会从底边斜穿到对角。
 *
 * 不把图例放进来：图例的位置是**服务**的事（服务详情里每人一份），
 * 这里再设一个就有两份真相，谁覆盖谁说不清。
 */
import { Modal } from './Modal'
import {
  CORNERS, cornerAllowed, type Corner, type Prefs, type SideX, type SideY,
} from '../state/prefs'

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

function CornerRow({ value, allowed, disabled, onPick }: {
  value: Corner
  allowed: (corner: Corner) => boolean
  disabled?: boolean
  onPick: (corner: Corner) => void
}) {
  return (
    <div className={`mgis-choice${disabled ? ' is-off' : ''}`}>
      {CORNERS.map((item) => (
        <Choice key={item.id} label={item.label} on={value === item.id}
                disabled={disabled || !allowed(item.id)} onClick={() => onPick(item.id)} />
      ))}
    </div>
  )
}

export function PreferenceDialog({ prefs, onChange, onClose }: Props) {
  const showX = prefs.dockAxis === 'v'   // 竖条：左右定它贴哪边
  const showY = prefs.dockAxis === 'h'   // 横条：上下定它贴哪边
  return (
    <Modal title="界面偏好" subtitle="改完立刻生效，下次打开还是这套" width={500} onClose={onClose}>
      <div className="mgis-prefs">
        <div className="mgis-pref-block">
          <div className="mgis-pref-head">
            <Switch on={prefs.dockVisible} label="工具条"
                    onToggle={() => onChange({ dockVisible: !prefs.dockVisible })} />
            <div className="mgis-pref-main">
              <span className="mgis-pref-label">工具条</span>
              <span className="mgis-pref-note">
                开关是整条显不显示；右边这对是展开还是收成角落方块
              </span>
            </div>
            <div className="mgis-seg" role="group" aria-label="工具条状态">
              <button className={`mgis-seg-btn${prefs.dockClosed ? '' : ' is-on'}`}
                      aria-pressed={!prefs.dockClosed} disabled={!prefs.dockVisible}
                      onClick={() => onChange({ dockClosed: false })}>展开</button>
              <button className={`mgis-seg-btn${prefs.dockClosed ? ' is-on' : ''}`}
                      aria-pressed={prefs.dockClosed} disabled={!prefs.dockVisible}
                      onClick={() => onChange({ dockClosed: true })}>收起</button>
            </div>
          </div>

          <div className="mgis-pref-line">
            <span className="mgis-pref-tag">形态</span>
            <div className="mgis-choice">
              <Choice label="横" disabled={!prefs.dockVisible} on={prefs.dockAxis === 'h'}
                      onClick={() => onChange({ dockAxis: 'h' })} />
              <Choice label="竖" disabled={!prefs.dockVisible} on={prefs.dockAxis === 'v'}
                      onClick={() => onChange({ dockAxis: 'v' })} />
            </div>
            <div className={`mgis-choice${showX ? '' : ' is-off'}`}>
              <Choice label="左" disabled={!prefs.dockVisible || !showX}
                      on={showX && prefs.dockX === 'left'}
                      onClick={() => onChange({ dockX: 'left' as SideX })} />
              <Choice label="右" disabled={!prefs.dockVisible || !showX}
                      on={showX && prefs.dockX === 'right'}
                      onClick={() => onChange({ dockX: 'right' as SideX })} />
            </div>
            <div className={`mgis-choice${showY ? '' : ' is-off'}`}>
              <Choice label="上" disabled={!prefs.dockVisible || !showY}
                      on={showY && prefs.dockY === 'top'}
                      onClick={() => onChange({ dockY: 'top' as SideY })} />
              <Choice label="下" disabled={!prefs.dockVisible || !showY}
                      on={showY && prefs.dockY === 'bottom'}
                      onClick={() => onChange({ dockY: 'bottom' as SideY })} />
            </div>
          </div>

          <div className="mgis-pref-line">
            <span className="mgis-pref-tag">落角</span>
            <CornerRow value={prefs.dockCorner}
                       disabled={!prefs.dockVisible}
                       allowed={(item) => cornerAllowed(item, prefs.dockAxis, prefs.dockX, prefs.dockY)}
                       onPick={(corner) => onChange({ dockCorner: corner })} />
          </div>
        </div>

        <div className="mgis-pref-row">
          <Switch on={prefs.layersVisible} label="图层管理器"
                  onToggle={() => onChange({ layersVisible: !prefs.layersVisible })} />
          <div className="mgis-pref-main">
            <span className="mgis-pref-label">图层管理器</span>
            <span className="mgis-pref-note">关掉就整块不画；开着时挑个角，躲开底图上的东西</span>
          </div>
          <CornerRow value={prefs.layers} allowed={() => true}
                     disabled={!prefs.layersVisible}
                     onPick={(corner) => onChange({ layers: corner })} />
        </div>

        <div className="mgis-pref-row">
          <Switch on={prefs.legendsVisible} label="图例区"
                  onToggle={() => onChange({ legendsVisible: !prefs.legendsVisible })} />
          <div className="mgis-pref-main">
            <span className="mgis-pref-label">图例区</span>
            <span className="mgis-pref-note">所有图例共用一个角；一份图层一份，多份竖着摞</span>
          </div>
          <CornerRow value={prefs.legends} allowed={() => true}
                     disabled={!prefs.legendsVisible}
                     onPick={(corner) => onChange({ legends: corner })} />
        </div>

        <div className="mgis-pref-row">
          <Switch on={prefs.zoomVisible} label="缩放按钮"
                  onToggle={() => onChange({ zoomVisible: !prefs.zoomVisible })} />
          <div className="mgis-pref-main">
            <span className="mgis-pref-label">缩放按钮</span>
            <span className="mgis-pref-note">Leaflet 自带的 +/−，滚轮缩放照样能用</span>
          </div>
          <CornerRow value={prefs.zoom} allowed={() => true}
                     disabled={!prefs.zoomVisible}
                     onPick={(corner) => onChange({ zoom: corner })} />
        </div>

        <div className="mgis-pref-block">
          <div className="mgis-pref-head">
            <Switch on={prefs.catalogVisible} label="目录"
                    onToggle={() => onChange({ catalogVisible: !prefs.catalogVisible })} />
            <div className="mgis-pref-main">
              <span className="mgis-pref-label">目录</span>
              <span className="mgis-pref-note">
                左边开关是整个控件显不显示；形态决定点开后是推出一列，还是浮在按钮旁边
              </span>
            </div>
            <div className="mgis-seg" role="group" aria-label="目录形式">
              <button className={`mgis-seg-btn${prefs.catalogForm === 'sidebar' ? ' is-on' : ''}`}
                      aria-pressed={prefs.catalogForm === 'sidebar'} disabled={!prefs.catalogVisible}
                      onClick={() => onChange({ catalogForm: 'sidebar' })}>sidebar</button>
              <button className={`mgis-seg-btn${prefs.catalogForm === 'dock' ? ' is-on' : ''}`}
                      aria-pressed={prefs.catalogForm === 'dock'} disabled={!prefs.catalogVisible}
                      onClick={() => onChange({ catalogForm: 'dock' })}>dock</button>
            </div>
          </div>

          <div className="mgis-pref-line">
            <span className="mgis-pref-tag">落角</span>
            <CornerRow value={prefs.catalogCorner} allowed={() => true}
                       disabled={!prefs.catalogVisible}
                       onPick={(corner) => onChange({ catalogCorner: corner })} />
          </div>
          <div className="mgis-prefs-note">
            角决定把手在哪；sidebar 形态还按左右角决定从哪一边推入。
          </div>
        </div>

        <div className="mgis-prefs-note">
          图例里"叫什么、怎么排、写不写数值"还是每个服务自己的事（服务详情 → 可视化），
          这里只管它摆哪个角、显不显示。
        </div>
      </div>
    </Modal>
  )
}
