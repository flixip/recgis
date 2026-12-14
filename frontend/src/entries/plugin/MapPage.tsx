/** 地图页：侧栏里看一张图的**实时**版本。
 *
 * 用的还是 `view/Viewer` 那一份内核（和分享页、工作台同一套渲染），壳只负责
 * 取投影、写顶栏、给返回。图表在这里是 `dock`——三分之一宽放不下两列。
 */
import { useEffect, useState } from 'react'
import { api } from '../../contract/api'
import type { ShareViewDto } from '../../contract/types'
import { Viewer } from '../../view/Viewer'
import { ChevronLeftIcon } from '../../view/icons'

export function MapPage({ mapId, onBack }: { mapId: string; onBack: () => void }) {
  const [view, setView] = useState<ShareViewDto | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [tick, setTick] = useState(0)

  useEffect(() => {
    let alive = true
    setError(null)
    api.mapView(mapId)
      .then((next) => { if (alive) setView(next) })
      .catch((err: Error) => { if (alive) setError(err.message) })
    return () => { alive = false }
  }, [mapId, tick])

  const header = (
    <header className="mgis-pl-mapbar">
      <button type="button" className="mgis-pl-back" onClick={onBack} title="返回地图列表">
        <ChevronLeftIcon size={13} />
      </button>
      <b className="mgis-pl-bar-title">{view?.map.name ?? '地图'}</b>
      <span className="mgis-pl-kind is-live">实时</span>
      <span className="mgis-pl-spacer" />
      <button type="button" className="mgis-pl-textbtn" onClick={() => setTick((value) => value + 1)}>
        刷新
      </button>
    </header>
  )

  if (error) {
    return (
      <div className="mgis-pl-page">
        {header}
        <div className="mgis-pl-empty is-grow">
          这张地图打不开：{error}
          <em>确认 minigis 在 8001 上跑着（`mgis serve start`）。</em>
        </div>
      </div>
    )
  }
  if (!view) {
    return (
      <div className="mgis-pl-page">
        {header}
        <div className="mgis-pl-empty is-grow">正在打开地图…</div>
      </div>
    )
  }

  return (
    <div className="mgis-pl-map">
      <Viewer view={view} header={header} charts="dock" collapsedLayers />
    </div>
  )
}
