/** 文件后台页：点「文件」整页盖上来，和 Word 的后台页一个脾气——
 *  左边一条深色导航，右边一栏内容，一屏只讲一件事。
 *
 * 为什么是一整页而不是下拉：那一页要装"最近工程 + 新建 + 打开 + 信息 + 共享"，
 * 塞进 268 宽的下拉只会挤成一列看不清的小字；而这些东西本来就是"离开地图再决定做什么"，
 * 所以盖住工作台是正确的语义，不是遮挡。
 *
 * 进出是两段动画：工作台那块（功能区 / 地图 / 底栏）渐隐，这一页从左边快速盖上来。
 * 动画只在进来时放一次（`is-in` 挂在根上），退出直接收——退出时人已经知道回去是哪一屏了，
 * 慢慢退反而拖沓。
 */
import { useEffect, useState, type ReactNode } from 'react'
import type { MapDto, MapViewDto } from '../contract/types'
import {
  ChevronLeftIcon, FileIcon, FolderOpenIcon, GlobeIcon, InfoIcon, MapIcon, PublishIcon,
  SaveIcon, ShareIcon,
} from '../view/icons'
import type { MapDoc } from './state/useMapDoc'
import { defaultMapName } from './state/mapdoc'

type Page = 'start' | 'new' | 'open' | 'info' | 'save' | 'saveas' | 'share'

/** 左栏分组：一条线隔开"做一张新的""这张图本身""收尾" */
const NAV: { id: Page; label: string; icon: ReactNode }[] = [
  { id: 'start', label: '开始', icon: <HomeMark /> },
  { id: 'new', label: '新建', icon: <FileIcon size={16} /> },
  { id: 'open', label: '打开', icon: <FolderOpenIcon size={16} /> },
  { id: 'info', label: '信息', icon: <InfoIcon size={16} /> },
  { id: 'save', label: '保存', icon: <SaveIcon size={16} /> },
  { id: 'saveas', label: '另存为', icon: <SaveIcon size={16} /> },
  { id: 'share', label: '共享', icon: <ShareIcon size={16} /> },
]

const DIVIDE_BEFORE = new Set<Page>(['info'])
const CLOSE_AFTER = new Set<Page>(['share'])

function HomeMark() {
  return (
    <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor"
         strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M3.6 11 12 4l8.4 7" />
      <path d="M6 10.2V19h12v-8.8" />
    </svg>
  )
}

/** 问候按本地时间分档：后台页第一眼该像个"今天从哪儿接着干"的落点 */
function greeting(): string {
  const hour = new Date().getHours()
  if (hour < 6) return '夜深了'
  if (hour < 11) return '早上好'
  if (hour < 13) return '中午好'
  if (hour < 18) return '下午好'
  return '晚上好'
}

function stamp(seconds?: number): string {
  if (!seconds) return '—'
  const at = new Date(seconds * 1000)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(at.getHours())}:${pad(at.getMinutes())}`
}

/** 路径太长时只留后两段：后台页里的路径是"认得出来就行"，不需要全文 */
function shortPath(path?: string | null): string {
  if (!path) return '还没落过盘'
  const parts = path.split(/[\\/]/).filter(Boolean)
  return parts.length <= 2 ? path : `…/${parts.slice(-2).join('/')}`
}

export function Backstage(props: {
  doc: MapDoc
  /** 这张图现在的样子：给「信息」页报数 */
  layers: number
  services: number
  camera: MapViewDto
  /** 新建地图的选择弹窗开着时，Esc 只关弹窗，不把后台页一起关掉 */
  modalOpen?: boolean
  onClose: () => void
  /** 新建地图：先弹维度选择（2D / 3D），选定后才真正开草稿 */
  onNew: () => void
  onOpenMap: () => void
  onSaveAs: () => void
  onShare: () => void
  notify: (notice: { kind: 'ok' | 'error'; text: string }) => void
}) {
  const { doc } = props
  const [page, setPage] = useState<Page>('start')
  /** 打开/发布这些动作做完要回地图：动作本身是"在这张图上干什么"，
   *  做完还杵在后台页里，人就得再点一次返回 */
  const back = props.onClose

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !props.modalOpen) back()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [back, props.modalOpen])

  const current = doc.maps.find((item) => item.id === doc.id) ?? null
  const recent = doc.maps

  const open = (item: MapDto) => { void doc.open(item.id).then(back) }

  const saveNow = () => {
    if (!doc.dirty) { props.notify({ kind: 'ok', text: '没有改动' }); return }
    void doc.save().then((saved) => {
      if (saved) props.notify({ kind: 'ok', text: `已保存 ${saved.name}` })
    })
  }

  const saveAsNow = () => {
    if (!doc.id) { props.notify({ kind: 'error', text: '草稿还没落过盘：先保存一次，再另存为' }); return }
    void doc.save(`${doc.name} 副本`)
  }

  const shareNow = () => {
    if (!doc.id) { props.notify({ kind: 'error', text: '草稿还没有工程文件：先保存，再发共享页' }); return }
    back()
    props.onShare()
  }

  return (
    <div className="mgis-bs">
      <nav className="mgis-bs-rail" aria-label="文件">
        <button className="mgis-bs-back" title="回到地图（Esc）" aria-label="回到地图" onClick={back}>
          <ChevronLeftIcon size={18} />
        </button>
        {NAV.map((item) => (
          <div key={item.id} className="mgis-bs-slot">
            {DIVIDE_BEFORE.has(item.id) && <span className="mgis-bs-rule" />}
            <button className={`mgis-bs-nav${page === item.id ? ' is-on' : ''}`}
                    aria-current={page === item.id ? 'page' : undefined}
                    onClick={() => setPage(item.id)}>
              {item.icon}
              <span>{item.label}</span>
            </button>
            {CLOSE_AFTER.has(item.id) && <span className="mgis-bs-rule" />}
            {CLOSE_AFTER.has(item.id) && (
              <button className="mgis-bs-nav" onClick={back}>
                <ChevronLeftIcon size={16} />
                <span>关闭</span>
              </button>
            )}
          </div>
        ))}
      </nav>

      <section className="mgis-bs-main">
        {page === 'start' && (
          <>
            <h1 className="mgis-bs-hello">{greeting()}</h1>
            <h2 className="mgis-bs-head">新建</h2>
            <div className="mgis-bs-cards">
              <button className="mgis-bs-card" onClick={props.onNew}>
                <span className="mgis-bs-thumb is-blank" aria-hidden><MapIcon size={30} /></span>
                <b>空白地图</b>
                <em>选择二维或三维后开一张草稿，存了才有文件</em>
              </button>
              <button className="mgis-bs-card" onClick={props.onOpenMap}>
                <span className="mgis-bs-thumb" aria-hidden><FolderOpenIcon size={30} /></span>
                <b>从文件打开</b>
                <em>挑一个 .mapjson 工程文件</em>
              </button>
              <button className="mgis-bs-card" onClick={() => setPage('share')}>
                <span className="mgis-bs-thumb" aria-hidden><GlobeIcon size={30} /></span>
                <b>共享给外面</b>
                <em>拍一版只读快照，给一条链接</em>
              </button>
            </div>

            <h2 className="mgis-bs-head is-spaced">最近</h2>
            {recent.length === 0
              ? <p className="mgis-bs-empty">还没有工程。新建一张，或者从文件夹里打开一个。</p>
              : (
                <ul className="mgis-bs-list">
                  {recent.map((item) => (
                    <li key={item.id}>
                      <button className={`mgis-bs-row${item.id === doc.id ? ' is-current' : ''}`}
                              onClick={() => open(item)}>
                        <span className="mgis-bs-row-icon" aria-hidden>
                          {item.dimension === '3d' ? <GlobeIcon size={17} /> : <MapIcon size={17} />}
                        </span>
                        <span className="mgis-bs-row-main">
                          <b>{item.name}</b>
                          <em>{shortPath(item.path)}</em>
                        </span>
                        <span className="mgis-bs-row-meta">{item.layers.length} 层</span>
                        <span className="mgis-bs-row-meta">{stamp(item.updated_at)}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
          </>
        )}

        {page === 'new' && (
          <>
            <h2 className="mgis-bs-head">新建</h2>
            <div className="mgis-bs-cards">
              <button className="mgis-bs-card is-large" onClick={props.onNew}>
                <span className="mgis-bs-thumb is-blank" aria-hidden><MapIcon size={44} /></span>
                <b>空白地图</b>
                <em>先选二维或三维，再开一张空草稿：不写盘、不占最近列表，点保存才算落地</em>
              </button>
            </div>
          </>
        )}

        {page === 'open' && (
          <>
            <h2 className="mgis-bs-head">打开</h2>
            <button className="mgis-btn is-wide-row" onClick={props.onOpenMap}>
              <FolderOpenIcon size={15} />
              <span>浏览磁盘上的 .mapjson…</span>
            </button>
            {recent.length === 0
              ? <p className="mgis-bs-empty">最近没打开过什么。</p>
              : (
                <ul className="mgis-bs-list is-spaced">
                  {recent.map((item) => (
                    <li key={item.id}>
                      <button className={`mgis-bs-row${item.id === doc.id ? ' is-current' : ''}`}
                              onClick={() => open(item)}>
                        <span className="mgis-bs-row-icon" aria-hidden>
                            {item.dimension === '3d' ? <GlobeIcon size={17} /> : <MapIcon size={17} />}
                          </span>
                        <span className="mgis-bs-row-main">
                          <b>{item.name}</b>
                          <em>{shortPath(item.path)}</em>
                        </span>
                        <span className="mgis-bs-row-meta">{stamp(item.updated_at)}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
          </>
        )}

        {page === 'info' && (
          <>
            <h2 className="mgis-bs-head">信息</h2>
            <dl className="mgis-bs-facts">
              <dt>图名</dt><dd>{doc.name || defaultMapName(doc.dimension)}</dd>
              <dt>维度</dt><dd>{doc.dimension === '3d' ? '三维地图（3D）' : '二维地图（2D）'}</dd>
              <dt>文件</dt><dd>{current?.path ?? '还没落过盘（草稿）'}</dd>
              <dt>状态</dt>
              <dd>{doc.id === null ? '草稿' : doc.dirty ? '有改动没写回磁盘' : '与磁盘一致'}</dd>
              <dt>图层</dt><dd>{props.layers} 层</dd>
              <dt>服务</dt><dd>{props.services} 个</dd>
              <dt>相机</dt>
              <dd>{props.camera.center[1].toFixed(4)}, {props.camera.center[0].toFixed(4)} · 缩放 {props.camera.zoom.toFixed(1)}</dd>
              <dt>最后保存</dt><dd>{stamp(current?.updated_at)}</dd>
            </dl>
          </>
        )}

        {page === 'save' && (
          <>
            <h2 className="mgis-bs-head">保存</h2>
            <p className="mgis-bs-text">
              把当前这张图的图层、相机、底图、图表和排版一次写回工程文件。
              保存是唯一的写入口——CLI 只管发布与分享，不回灌。
            </p>
            <div className="mgis-bs-actions">
              <button className="mgis-btn mgis-btn-primary" disabled={!doc.dirty || doc.saving}
                      onClick={saveNow}>
                <SaveIcon size={15} />
                <span>{doc.saving ? '保存中…' : doc.id ? '保存' : '保存为新地图'}</span>
              </button>
              <span className="mgis-bs-hint">
                {doc.dirty ? '当前有改动' : '当前与磁盘一致'}
              </span>
            </div>
          </>
        )}

        {page === 'saveas' && (
          <>
            <h2 className="mgis-bs-head">另存为</h2>
            <p className="mgis-bs-text">
              按当前内容另起一份工程文件。草稿还没有文件，先保存一次。
            </p>
            <div className="mgis-bs-actions">
              <button className="mgis-btn" disabled={!doc.id || doc.saving} onClick={saveAsNow}>
                <SaveIcon size={15} />
                <span>另存为「{doc.name || defaultMapName(doc.dimension)} 副本」</span>
              </button>
            </div>
          </>
        )}

        {page === 'share' && (
          <>
            <h2 className="mgis-bs-head">共享</h2>
            <p className="mgis-bs-text">
              共享页是快照：拍下这一刻的图层、相机、底图与图表，观众看到的就是这一版。
              工作区之后再改，已经发出去的链接不会跟着变；想让链接跟上，回去重拍一次（链接不变）。
            </p>
            <div className="mgis-bs-actions">
              <button className="mgis-btn mgis-btn-primary" onClick={shareNow}>
                <PublishIcon size={15} />
                <span>去共享页</span>
              </button>
              <span className="mgis-bs-hint">观众可开关图层、调透明度；看不到属性，也改不了渲染</span>
            </div>
          </>
        )}
      </section>
    </div>
  )
}