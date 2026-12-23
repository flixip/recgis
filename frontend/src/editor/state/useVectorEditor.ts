/** 矢量编辑草稿状态：绘制出来的点/线/面、选中要素、捕捉与符号化草稿样式。 */
import { useCallback, useMemo, useRef, useState } from 'react'
import type { FeatureCollection, VectorStyle } from '../../contract/types'
import { DEFAULT_DRAFT_COLOR, defaultVectorStyle } from '../../domain/vectorStyle'
import type { GeoJsonFeature, GeoJsonGeometry, SelectedFeature } from '../../view/map/types'

export const DRAFT_LAYER_ID = '__draft__'

const GEOMETRY_LABEL: Record<string, string> = {
  Point: '点', MultiPoint: '点', LineString: '折线', MultiLineString: '折线',
  Polygon: '面', MultiPolygon: '面',
}

const countByGeometry = (features: GeoJsonFeature[]) => {
  const counts = { point: 0, line: 0, polygon: 0 }
  for (const feature of features) {
    const type = feature.geometry?.type ?? ''
    if (type.includes('Point')) counts.point += 1
    else if (type.includes('Line')) counts.line += 1
    else if (type.includes('Polygon')) counts.polygon += 1
  }
  return counts
}

export function useVectorEditor() {
  const [draft, setDraft] = useState<FeatureCollection>({ type: 'FeatureCollection', features: [] })
  const [selected, setSelected] = useState<SelectedFeature | null>(null)
  const [snap, setSnap] = useState(true)
  const [draftStyle, setDraftStyle] = useState<VectorStyle>(() => defaultVectorStyle(DEFAULT_DRAFT_COLOR))
  const nextId = useRef(1)
  const idOf = () => `d${nextId.current++}`

  const addGeometry = useCallback((geometry: GeoJsonGeometry) => {
    const id = idOf()
    setDraft((current) => {
      const counts = countByGeometry(current.features)
      const type = geometry.type
      const label = GEOMETRY_LABEL[type] ?? '要素'
      const n = type.includes('Point') ? counts.point : type.includes('Line') ? counts.line : counts.polygon
      const feature: GeoJsonFeature = {
        type: 'Feature',
        id,
        geometry,
        properties: { id: nextId.current - 1, name: `${label} ${n + 1}` },
      }
      return { ...current, features: [...current.features, feature] }
    })
  }, [])

  const addFeatures = useCallback((features: GeoJsonFeature[], note?: string) => {
    if (features.length === 0) return 0
    setDraft((current) => {
      const merged = [...current.features]
      for (const feature of features) {
        if (!feature.geometry) continue
        const id = idOf()
        const numeric = nextId.current - 1
        const props = { ...(feature.properties ?? {}) }
        if (props.id === undefined || props.id === null) props.id = numeric
        if (props.name === undefined || props.name === null) props.name = `${note ?? '要素'} ${numeric}`
        merged.push({
          type: 'Feature', id, geometry: feature.geometry, properties: props,
        })
      }
      return { ...current, features: merged }
    })
    return features.length
  }, [])

  const removeDraftFeature = useCallback((draftId: string) => {
    setDraft((current) => ({
      ...current,
      features: current.features.filter((feature) => String(feature.id ?? '') !== draftId),
    }))
    setSelected((current) => (current?.draftId === draftId ? null : current))
  }, [])

  const clearDraft = useCallback(() => {
    setDraft({ type: 'FeatureCollection', features: [] })
    setSelected((current) => (current?.layerId === DRAFT_LAYER_ID ? null : current))
    nextId.current = 1
  }, [])

  const counts = useMemo(() => countByGeometry(draft.features), [draft])
  const empty = draft.features.length === 0

  return {
    draft,
    selected,
    setSelected,
    snap,
    setSnap,
    draftStyle,
    setDraftStyle,
    addGeometry,
    addFeatures,
    removeDraftFeature,
    clearDraft,
    counts,
    empty,
    total: draft.features.length,
  }
}