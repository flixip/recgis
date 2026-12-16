/** 界面偏好面板：只解决"控件显不显示、摆在哪"。
 *
 * 每一块都是同一种条子：一行控件（开关 + 名字 + 按钮组），说明文字压在这块最底下，
 * 不挤在名字后面——说明一长就把控件推走，眼睛还得在中间列里找断行。
 *
 * 工具条是两排：**展开**挑方向和贴哪边，**收起**挑落哪个角。
 * 两排是联动的——横条只允许收到上边或下边那两个角，竖条只允许左或右那两个，
 * 这样收起动画只走一小段，不会从底边斜穿到对角。
 *
 * 不把图例的样式放进来：图例的位置是**控件**的事（这里挑角），
 * 内容（叫什么、怎么排）是**服务**的事（服务详情 → 可视化），两份真相不混。
 */
import { Modal } from './Modal'
import {
  CORNERS, cornerAllowed, type Corner, type Prefs, type SideX, type SideY,
} from './state/prefs'

interface Props {
  prefs: Prefs
  onChange: (patch: Partial<Prefs>) => void
  onClose: () => void
  /** 两条展示区的开关：和顶栏那对是同一个状态，两处点哪处都一样 */
  leftOpen: boolean
  rightOpen: boolean
  onLeft: () => void
  onRight: () => void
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

export function PreferenceDialog({
  prefs, onChange, onClose, leftOpen, rightOpen, onLeft, onRight,
}: Props) {
  const showX = prefs.dockAxis === 'v'   // 竖条：左右定它贴哪边
  const showY = prefs.dockAxis === 'h'   // 横条：上下定它贴哪边
  return (
    <Modal title="界面偏好" subtitle="改完立刻生效，下次打开还是这套" width={500} onClose={onClose}>
      <div className="mgis-prefs">
        <div className="mgis-pref-block">
          <div className="mgis-pref-head">
            <Switch on={prefs.dockVisible} label="工具条"
                    onToggle={() => onChange({ dockVisible: !prefs.dockVisible })} />
            <span className="mgis-pref-label">工具条</span>
            <div className="mgis-seg" role="group" aria-label="工具条状态">
              <button className={`mgis-seg-btn${prefs.dockClosed ? '' : ' is-on'}`}
                      aria-pressed={!prefs.dockClosed} disabled={!prefs.dockVisible || prefs.dockForm === 'right'}
                      onClick={() => onChange({ dockClosed: false })}>展开</button>
              <button className={`mgis-seg-btn${prefs.dockClosed ? ' is-on' : ''}`}
                      aria-pressed={prefs.dockClosed} disabled={!prefs.dockVisible || prefs.dockForm === 'right'}
                      onClick={() => onChange({ dockClosed: true })}>收起</button>
            </div>
          </div>

          <div className="mgis-pref-line">
            <span className="mgis-pref-tag">摆法</span>
            <div className="mgis-seg" role="group" aria-label="工具条摆法">
              <button className={`mgis-seg-btn${prefs.dockForm === 'float' ? ' is-on' : ''}`}
                      aria-pressed={prefs.dockForm === 'float'} disabled={!prefs.dockVisible}
                      onClick={() => onChange({ dockForm: 'float' })}>浮条</button>
              <button className={`mgis-seg-btn${prefs.dockForm === 'pane' ? ' is-on' : ''}`}
                      aria-pressed={prefs.dockForm === 'pane'} disabled={!prefs.dockVisible}
                      onClick={() => onChange({ dockForm: 'pane' })}>底部窗格</button>
              <button className={`mgis-seg-btn${prefs.dockForm === 'right' ? ' is-on' : ''}`}
                      aria-pressed={prefs.dockForm === 'right'} disabled={!prefs.dockVisible}
                      onClick={() => onChange({ dockForm: 'right', rightTab: 'tools' })}>右侧窗格</button>
            </div>
            <span className="mgis-pref-note mgis-pref-note--inline">
              {prefs.dockForm === 'pane' ? '贴地图列下沿占一整条，地图让位'
                : prefs.dockForm === 'right' ? '右边那一列：底部页签切 工具 | 目录'
                  : '浮在地图边上'}
            </span>
          </div>

          {prefs.dockForm === 'float' && (
            <>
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
            </>
          )}
          <p className="mgis-pref-note">
            工具条是工作区内控件：只在主图出现，不进共享页。开关是整条显不显示；右边这对是展开还是收成角落方块。
            浮条能贴四条边；底部窗格贴地图列下沿占一整条，选了算子表单在块里往上长、地图让位；
            右侧窗格和目录共用右边那一列，底部页签在「工具 | 目录」之间切。
            收起时的方块也进角队列，跟别的控件一起排队。
          </p>
        </div>

        <div className="mgis-pref-block">
          <div className="mgis-pref-head">
            <Switch on={prefs.boardLeft} label="左侧展示区"
                    onToggle={() => onChange({ boardLeft: !prefs.boardLeft })} />
            <span className="mgis-pref-label">左侧展示区</span>
            <div className="mgis-seg" role="group" aria-label="左侧展示区状态">
              <button className={`mgis-seg-btn${prefs.boardLeft && leftOpen ? ' is-on' : ''}`}
                      aria-pressed={prefs.boardLeft && leftOpen} disabled={!prefs.boardLeft}
                      onClick={() => { if (!leftOpen) onLeft() }}>展开</button>
              <button className={`mgis-seg-btn${prefs.boardLeft && !leftOpen ? ' is-on' : ''}`}
                      aria-pressed={prefs.boardLeft && !leftOpen} disabled={!prefs.boardLeft}
                      onClick={() => { if (leftOpen) onLeft() }}>收起</button>
            </div>
          </div>
          <div className="mgis-pref-head">
            <Switch on={prefs.boardRight} label="右侧展示区"
                    onToggle={() => onChange({ boardRight: !prefs.boardRight })} />
            <span className="mgis-pref-label">右侧展示区</span>
            <div className="mgis-seg" role="group" aria-label="右侧展示区状态">
              <button className={`mgis-seg-btn${prefs.boardRight && rightOpen ? ' is-on' : ''}`}
                      aria-pressed={prefs.boardRight && rightOpen} disabled={!prefs.boardRight}
                      onClick={() => { if (!rightOpen) onRight() }}>展开</button>
              <button className={`mgis-seg-btn${prefs.boardRight && !rightOpen ? ' is-on' : ''}`}
                      aria-pressed={prefs.boardRight && !rightOpen} disabled={!prefs.boardRight}
                      onClick={() => { if (rightOpen) onRight() }}>收起</button>
            </div>
          </div>
          <p className="mgis-pref-note">
            放图的那两条。它们只浮着，不推地图；栏开得越宽，四角控件和工具条往里让得越多。
            开关是整条显不显示——关掉之后栏不渲染、顶栏那个小按钮也一起消失，
            要它回来只能在偏好里开。右边这对是展开还是收成 0 宽（收着也占位置）。
          </p>
        </div>

        <div className="mgis-pref-block">
          <div className="mgis-pref-head">
            <Switch on={prefs.layersVisible} label="图层管理器"
                    onToggle={() => onChange({ layersVisible: !prefs.layersVisible })} />
            <span className="mgis-pref-label">图层管理器</span>
            <div className="mgis-seg" role="group" aria-label="图层管理器形式">
              <button className={`mgis-seg-btn${prefs.layersForm === 'float' ? ' is-on' : ''}`}
                      aria-pressed={prefs.layersForm === 'float'} disabled={!prefs.layersVisible}
                      onClick={() => onChange({ layersForm: 'float' })}>浮层</button>
              <button className={`mgis-seg-btn${prefs.layersForm === 'pane' ? ' is-on' : ''}`}
                      aria-pressed={prefs.layersForm === 'pane'} disabled={!prefs.layersVisible}
                      onClick={() => onChange({ layersForm: 'pane' })}>窗格</button>
              <button className={`mgis-seg-btn${prefs.layersForm === 'showcase' ? ' is-on' : ''}`}
                      aria-pressed={prefs.layersForm === 'showcase'} disabled={!prefs.layersVisible}
                      onClick={() => onChange({ layersForm: 'showcase' })}>展示区</button>
            </div>
          </div>
          {prefs.layersForm === 'float' && (
            <div className="mgis-pref-line">
              <span className="mgis-pref-tag">落角</span>
              <CornerRow value={prefs.layers} allowed={() => true}
                         disabled={!prefs.layersVisible}
                         onPick={(corner) => onChange({ layers: corner })} />
            </div>
          )}
          {prefs.layersForm === 'pane' && (
            <div className="mgis-pref-line">
              <span className="mgis-pref-tag">停靠</span>
              <div className="mgis-seg" role="group" aria-label="图层窗格停靠边">
                <button className={`mgis-seg-btn${prefs.layersPane === 'left' ? ' is-on' : ''}`}
                        aria-pressed={prefs.layersPane === 'left'} disabled={!prefs.layersVisible}
                        onClick={() => onChange({ layersPane: 'left' })}>左侧</button>
                <button className={`mgis-seg-btn${prefs.layersPane === 'right' ? ' is-on' : ''}`}
                        aria-pressed={prefs.layersPane === 'right'} disabled={!prefs.layersVisible}
                        onClick={() => onChange({ layersPane: 'right' })}>右侧</button>
              </div>
            </div>
          )}
          <p className="mgis-pref-note">
            浮层：角上那个按钮常驻，亮着就是面板开着，再点一下收起。
            窗格：占地图外侧一整列（像 ArcGIS 的内容窗格），地图跟着让位而不是被盖住。
            展示区：图层作为一块排进右侧展示区，角上按钮收掉——栏一收就跟块一起不见，切回浮层就回来。
          </p>
        </div>

        <div className="mgis-pref-row">
          <Switch on={prefs.legendsVisible} label="图例区"
                  onToggle={() => onChange({ legendsVisible: !prefs.legendsVisible })} />
          <span className="mgis-pref-label">图例区</span>
          <CornerRow value={prefs.legends} allowed={() => true}
                     disabled={!prefs.legendsVisible}
                     onPick={(corner) => onChange({ legends: corner })} />
          <p className="mgis-pref-note">所有图例共用一个角；一份图层一份，多份竖着摞</p>
        </div>

        <div className="mgis-pref-row">
          <Switch on={prefs.zoomVisible} label="缩放按钮"
                  onToggle={() => onChange({ zoomVisible: !prefs.zoomVisible })} />
          <span className="mgis-pref-label">缩放按钮</span>
          <CornerRow value={prefs.zoom} allowed={() => true}
                     disabled={!prefs.zoomVisible}
                     onPick={(corner) => onChange({ zoom: corner })} />
          <p className="mgis-pref-note">自己画的 +/−，滚轮缩放照样能用</p>
        </div>

        <div className="mgis-pref-block">
          <div className="mgis-pref-head">
            <Switch on={prefs.catalogVisible} label="目录"
                    onToggle={() => onChange({ catalogVisible: !prefs.catalogVisible })} />
            <span className="mgis-pref-label">目录</span>
            <div className="mgis-seg" role="group" aria-label="目录形式">
              <button className={`mgis-seg-btn${prefs.catalogForm === 'pane' ? ' is-on' : ''}`}
                      aria-pressed={prefs.catalogForm === 'pane'} disabled={!prefs.catalogVisible}
                      onClick={() => onChange({ catalogForm: 'pane' })}>窗格</button>
              <button className={`mgis-seg-btn${prefs.catalogForm === 'sidebar' ? ' is-on' : ''}`}
                      aria-pressed={prefs.catalogForm === 'sidebar'} disabled={!prefs.catalogVisible}
                      onClick={() => onChange({ catalogForm: 'sidebar' })}>侧栏</button>
              <button className={`mgis-seg-btn${prefs.catalogForm === 'dock' ? ' is-on' : ''}`}
                      aria-pressed={prefs.catalogForm === 'dock'} disabled={!prefs.catalogVisible}
                      onClick={() => onChange({ catalogForm: 'dock' })}>停靠</button>
              <button className={`mgis-seg-btn${prefs.catalogForm === 'showcase' ? ' is-on' : ''}`}
                      aria-pressed={prefs.catalogForm === 'showcase'} disabled={!prefs.catalogVisible}
                      onClick={() => onChange({ catalogForm: 'showcase' })}>展示区</button>
            </div>
          </div>

          {prefs.catalogForm === 'pane' && (
            <div className="mgis-pref-line">
              <span className="mgis-pref-tag">停靠</span>
              <div className="mgis-seg" role="group" aria-label="目录窗格停靠边">
                <button className={`mgis-seg-btn${prefs.catalogPane === 'left' ? ' is-on' : ''}`}
                        aria-pressed={prefs.catalogPane === 'left'} disabled={!prefs.catalogVisible}
                        onClick={() => onChange({ catalogPane: 'left' })}>左侧</button>
                <button className={`mgis-seg-btn${prefs.catalogPane === 'right' ? ' is-on' : ''}`}
                        aria-pressed={prefs.catalogPane === 'right'} disabled={!prefs.catalogVisible}
                        onClick={() => onChange({ catalogPane: 'right' })}>右侧</button>
              </div>
            </div>
          )}

          {prefs.catalogForm === 'sidebar' || prefs.catalogForm === 'dock' ? (
            <div className="mgis-pref-line">
              <span className="mgis-pref-tag">落角</span>
              <CornerRow value={prefs.catalogCorner} allowed={() => true}
                         disabled={!prefs.catalogVisible}
                         onPick={(corner) => onChange({ catalogCorner: corner })} />
            </div>
          ) : null}
          <p className="mgis-pref-note">
            窗格：贴一边占一整列（默认右边），地图跟着让位、不盖上去——和左边图层窗格对称。
            侧栏：从角那一侧推入，开合靠宽度推。
            停靠：浮在把手旁边，标题条上的短横能拖。
            展示区：把目录劈成"文件夹""服务"两块排进左侧展示区，各占一张表的高，
            栏一收两块就跟着收。
          </p>
        </div>

        <div className="mgis-prefs-note">
          图例里"叫什么、怎么排、写不写数值"还是每个服务自己的事（服务详情 → 可视化），
          这里只管它摆哪个角、显不显示。
        </div>
      </div>
    </Modal>
  )
}
