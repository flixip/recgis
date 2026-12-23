/** GEE 只读影像服务发布弹窗：数据源算子 + 可排序算子链。
 *
 *  新建从空表单/检索结果开始；已发布服务从服务面板「更多」进入时按 gee 配置反解回
 *  同一套算子链（含冻结矢量范围），改个条件即可重新发布，不用重搭算子。
 *
 *  这里只做「前端即时类型推导 + 参数完整度检查」；后端会再做一遍同样的校验，
 *  并在发布时把出图层链的 mapid 全部解一遍（失败以 422 回来，不留下坏服务）。
 *
 *  规则与 minigis/gee/operators.py 对位：
 *  - 链首是数据源算子：影像集合（内置数据集 ID + 时间 / 空间 / 数量筛选，limit 默认 500）
 *    或单景影像（数据集 ID）；发布时前端把它们展开回后端的 filterDate / filterBounds / limit；
 *  - 出图层算子 visualize / autovisualize 是旁路：输入必须是 Image，不改变后续链的图像；
 *  - 没有出图层算子时，发布后点击服务查看最终对象的 getInfo() 结果树。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../contract/api'
import type {
  GeeDatasetType, GeeRunResultDto, GeeServiceConfigDto, Layer, ServiceDto,
} from '../contract/types'
import {
  buildGeePayload, frozenVectorsFromConfig, geometryKindLabel, INPUTS_OF, isSourceOp,
  makeOp, OP_META, OP_ORDER, opSignature, opsFromGeeConfig, validateChain,
  type OpName, type UIOp, type VectorChoice,
} from '../domain/geeChain'
import { useGeeSessionPoll } from '../domain/geeSession'
import { layerTitle } from '../domain/layers'
import { ArrowDownIcon, ArrowUpIcon, PlusIcon, TrashIcon } from '../view/icons'
import { GeeOpFields, OPS_WITH_FIELDS } from './gee/GeeOpFields'
import { GeeRunResult } from './gee/GeeRunResult'
import { GeeSessionGate } from './gee/GeeSessionGate'
import { Modal } from './Modal'

interface Props {
  initial?: {
    datasetId: string
    datasetType?: GeeDatasetType
    title?: string
    /** 有值 = 编辑已发布服务：用其数据源 + 算子链回填，提交走重新发布 */
    service?: ServiceDto
  } | null
  layers: Layer[]
  onClose: () => void
  onGoStart: () => void
  onPublished: (service: ServiceDto, mode: 'created' | 'updated') => void
  /** 编辑已发布服务时保留 getInfo 结果树入口 */
  onViewInfo?: (service: ServiceDto) => void
}

export function GeeServiceDialog({
  initial, layers, onClose, onGoStart, onPublished, onViewInfo,
}: Props) {
  const editingService = initial?.service ?? null
  const editingGee = editingService?.gee ?? null
  const frozenVectors = useMemo(() => frozenVectorsFromConfig(editingGee), [editingGee])
  const vectors = useMemo<VectorChoice[]>(() => {
    const fromMap: VectorChoice[] = layers
      .filter((layer) => layer.kind === 'vector' && layer.feature)
      .map((layer) => {
        const info = geometryKindLabel(layer.feature)
        return {
          id: layer.service.id,
          name: layerTitle(layer),
          kindLabel: info.label,
          polygonOnly: info.polygonOnly,
          hasGeometry: info.hasGeometry,
        }
      })
    const seen = new Set(fromMap.map((item) => item.id))
    for (const frozen of frozenVectors) {
      if (seen.has(frozen.id)) continue
      seen.add(frozen.id)
      const info = geometryKindLabel(frozen.geometry)
      fromMap.push({
        id: frozen.id,
        name: frozen.name,
        kindLabel: info.label,
        polygonOnly: info.polygonOnly,
        hasGeometry: info.hasGeometry,
        frozen: true,
      })
    }
    return fromMap
  }, [layers, frozenVectors])
  const frozenById = useMemo(
    () => new Map(frozenVectors.map((item) => [item.id, item])),
    [frozenVectors])
  const loadedOps = useMemo<UIOp[] | null>(() => (
    editingGee ? opsFromGeeConfig(editingGee, frozenVectors) : null
  ), [editingGee, frozenVectors])
  const loadedSource = loadedOps?.find((item) => isSourceOp(item.op))

  const initialSourceOp: OpName = editingGee
    ? (editingGee.dataset_type === 'image' ? 'image' : 'imageCollection')
    : (initial?.datasetType === 'image' ? 'image' : 'imageCollection')
  const [serviceName, setServiceName] = useState(editingService?.name ?? '')
  const [ops, setOps] = useState<UIOp[]>(() => (
    loadedOps ?? [makeOp(initialSourceOp, vectors, { datasetId: initial?.datasetId ?? '' })]
  ))
  const [selectedUid, setSelectedUid] = useState<string | null>(null)
  const [addOp, setAddOp] = useState<OpName | ''>('')
  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [running, setRunning] = useState(false)
  const [runError, setRunError] = useState<string | null>(null)
  const [runResult, setRunResult] = useState<GeeRunResultDto | null>(null)
  const [runSignature, setRunSignature] = useState<string | null>(null)
  const [runDurationMs, setRunDurationMs] = useState<number | null>(null)
  const runResultRef = useRef<HTMLDivElement>(null)

  /* 打开弹窗先看 GEE 会话：未初始化就提示去开始页；正在初始化则 1s 轮询等它好 */
  const {
    session, busy: sessionBusy, error: sessionError, reload: reloadSession,
  } = useGeeSessionPoll({ intervalMs: 1000 })
  const datasetRef = useRef<HTMLInputElement>(null)
  const lastSourceId = useRef(loadedSource?.datasetId ?? initial?.datasetId ?? '')
  const lastIcFilters = useRef<{
    start: string; end: string; vectorId: string; limit: string
    vectorGeometry?: unknown; vectorName?: string
  }>({
    start: loadedSource?.start ?? '',
    end: loadedSource?.end ?? '',
    vectorId: loadedSource?.vectorId ?? vectors[0]?.id ?? '',
    limit: loadedSource?.limit ?? '500',
    vectorGeometry: loadedSource?.vectorGeometry,
    vectorName: loadedSource?.vectorName,
  })

  useEffect(() => {
    if (session?.state === 'ready') datasetRef.current?.focus()
  }, [session?.state])

  const validation = useMemo(
    () => validateChain(ops, vectors),
    [ops, vectors])

  /** 当前前端链序列化后的指纹：运行结果回来时记下它，用来提示「配置已变更」 */
  const currentSignature = useMemo(() => {
    const payload = buildGeePayload(ops, vectors)
    return payload ? JSON.stringify(payload) : ''
  }, [ops, vectors])
  const runStale = !!runResult && runSignature !== currentSignature

  useEffect(() => {
    setRunError(null)
  }, [currentSignature])

  useEffect(() => {
    if (!runResult && !runError) return
    const frame = window.requestAnimationFrame(() => {
      runResultRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    })
    return () => window.cancelAnimationFrame(frame)
  }, [runResult, runError])

  const activeUid = selectedUid && ops.some((item) => item.uid === selectedUid)
    ? selectedUid
    : (ops[0]?.uid ?? null)
  const activeSource = ops.find((item) => isSourceOp(item.op)) ?? null
  const sourceCount = ops.filter((item) => isSourceOp(item.op)).length

  /** 下拉级联：没有数据源时只列两个数据源算子；否则只列入参类型匹配当前输出的算子 */
  const eligibleAddOps = useMemo(() => {
    if (sourceCount === 0 || !validation.finalType) {
      return OP_ORDER.filter((name) => isSourceOp(name))
    }
    const finalType = validation.finalType
    return OP_ORDER.filter((name) => (
      !isSourceOp(name) && INPUTS_OF(OP_META[name]).includes(finalType)
    ))
  }, [sourceCount, validation.finalType])

  useEffect(() => {
    if (addOp && !eligibleAddOps.includes(addOp)) setAddOp('')
  }, [addOp, eligibleAddOps])

  const addOperator = () => {
    if (!addOp) return
    if (!eligibleAddOps.includes(addOp)) return
    if (isSourceOp(addOp)) {
      const inst = makeOp(addOp, vectors, {
        datasetId: activeSource?.datasetId ?? lastSourceId.current,
      })
      if (addOp === 'imageCollection') {
        const saved = lastIcFilters.current
        const vectorId = vectors.some((item) => item.id === saved.vectorId)
          ? saved.vectorId
          : (vectors[0]?.id ?? '')
        inst.start = saved.start
        inst.end = saved.end
        inst.vectorId = vectorId
        inst.limit = saved.limit || '500'
        if (vectorId === saved.vectorId && saved.vectorGeometry) {
          inst.vectorGeometry = saved.vectorGeometry
          inst.vectorName = saved.vectorName
        } else {
          const frozen = frozenById.get(vectorId)
          inst.vectorGeometry = frozen?.geometry
          inst.vectorName = frozen?.name
        }
      }
      setOps((current) => [inst, ...current.filter((item) => !isSourceOp(item.op))])
      setSelectedUid(inst.uid)
    } else {
      const inst = makeOp(addOp, vectors, { sourceOp: activeSource?.op ?? null })
      setOps((current) => [...current, inst])
      setSelectedUid(inst.uid)
    }
    setAddOp('')
    setSubmitError(null)
  }

  const updateOp = (uid: string, patch: Partial<UIOp>) => {
    if (patch.datasetId !== undefined) lastSourceId.current = patch.datasetId
    let nextPatch = patch
    // 选到已发布时冻结的矢量范围：沿用原几何快照；换别的矢量则清空，重新从矢量服务取
    if (patch.vectorId !== undefined && !('vectorGeometry' in patch)) {
      const frozen = frozenById.get(patch.vectorId)
      nextPatch = {
        ...nextPatch,
        vectorGeometry: frozen?.geometry,
        vectorName: frozen?.name,
      }
    }
    if (patch.clipVectorId !== undefined && !('clipGeometry' in patch)) {
      const frozen = frozenById.get(patch.clipVectorId)
      nextPatch = {
        ...nextPatch,
        clipGeometry: frozen?.geometry,
        clipVectorName: frozen?.name,
      }
    }
    const target = ops.find((item) => item.uid === uid)
    if (target?.op === 'imageCollection') {
      const next = { ...target, ...nextPatch }
      lastIcFilters.current = {
        start: next.start ?? '',
        end: next.end ?? '',
        vectorId: next.vectorId ?? '',
        limit: next.limit ?? '500',
        vectorGeometry: next.vectorGeometry,
        vectorName: next.vectorName,
      }
    }
    setOps((current) => current.map((item) => (item.uid === uid ? { ...item, ...nextPatch } : item)))
    setSubmitError(null)
  }

  const moveOp = (index: number, delta: number) => {
    const target = index + delta
    if (target < 0 || target >= ops.length) return
    const moving = ops[index]
    const sourceIndex = ops.findIndex((item) => isSourceOp(item.op))
    if (moving && isSourceOp(moving.op) && target !== 0) {
      setSubmitError(null)
      return
    }
    if (!moving || sourceIndex >= 0 && target <= sourceIndex && !isSourceOp(moving.op)) {
      return
    }
    setOps((current) => {
      const next = current.slice()
      const [item] = next.splice(index, 1)
      next.splice(target, 0, item)
      return next
    })
    setSubmitError(null)
  }

  const removeOp = (uid: string) => {
    const index = ops.findIndex((item) => item.uid === uid)
    const removed = index >= 0 ? ops[index] : null
    if (removed && isSourceOp(removed.op)) lastSourceId.current = removed.datasetId ?? ''
    const next = ops.filter((item) => item.uid !== uid)
    setOps(next)
    if (activeUid === uid) {
      const neighbor = next.length > 0 ? next[Math.min(Math.max(index, 0), next.length - 1)] : null
      setSelectedUid(neighbor?.uid ?? null)
    }
    setSubmitError(null)
  }

  const duplicateNames = [...new Set(validation.layers.map((item) => item.name))]
    .filter((name) => validation.layers.filter((item) => item.name === name).length > 1)

  const sessionReady = session?.state === 'ready'
  const busy = submitting || running
  const canRun = sessionReady && !busy && validation.valid
  const canPublish = sessionReady && !busy && validation.valid

  const runPreview = useCallback(async () => {
    if (!canRun) return
    setRunning(true)
    setRunError(null)
    const startedAt = Date.now()
    const signature = currentSignature
    try {
      const payload = buildGeePayload(ops, vectors)
      if (!payload) {
        setRunError('先添加数据源算子')
        return
      }
      const result = await api.geeRun(payload)
      setRunResult(result)
      setRunSignature(signature)
      setRunDurationMs(Math.max(0, Date.now() - startedAt))
    } catch (error) {
      setRunResult(null)
      setRunSignature(null)
      setRunDurationMs(null)
      setRunError((error as Error).message || '运行失败')
    } finally {
      setRunning(false)
    }
  }, [canRun, currentSignature, ops, vectors])

  const submit = useCallback(async () => {
    if (!canPublish) return
    setSubmitting(true)
    setSubmitError(null)
    try {
      const payload = buildGeePayload(ops, vectors)
      if (!payload) {
        setSubmitError('先添加数据源算子')
        return
      }
      const body = {
        dataset_id: payload.dataset_id,
        dataset_type: payload.dataset_type,
        name: serviceName.trim() || undefined,
        operators: payload.operators,
      }
      const service = editingService
        ? await api.geeServiceUpdate(editingService.id, body)
        : await api.geeServiceCreate(body)
      onPublished(service, editingService ? 'updated' : 'created')
    } catch (error) {
      setSubmitError((error as Error).message || (editingService ? '重新发布失败' : '发布失败'))
    } finally {
      setSubmitting(false)
    }
  }, [canPublish, editingService, ops, onPublished, serviceName, vectors])

  const selectedIndex = activeUid ? ops.findIndex((item) => item.uid === activeUid) : -1
  const selectedOp = selectedIndex >= 0 ? ops[selectedIndex] : null
  const selectedMeta = selectedOp ? OP_META[selectedOp.op] : null
  const selectedStep = selectedIndex >= 0 ? validation.steps[selectedIndex] : null
  const selectedError = selectedOp ? (validation.rowErrors[selectedOp.uid] ?? '') : ''
  const sourceIndex = ops.findIndex((item) => isSourceOp(item.op))

  /** 右侧参数区：只显示当前选中的算子；级联字段随右侧表单更新 */
  const renderParamPanel = () => {
    if (!selectedOp || !selectedMeta || !selectedStep) {
      return (
        <div className="mgis-gee-param-box">
          <div className="mgis-gee-param-empty">
            <b>{ops.length > 0 ? '选一个算子填参数' : '还没有算子'}</b>
            <span>
              {ops.length > 0
                ? '在左侧算子链表点一个算子，它的参数会显示在这里。'
                : '先在左侧添加算子；加完会在右侧显示参数。'}
            </span>
          </div>
        </div>
      )
    }
    const meta = selectedMeta
    const step = selectedStep
    const error = selectedError
    const signatureTitle = meta.source
      ? `数据源 → 输出：${meta.output}`
      : `输入：${INPUTS_OF(meta).join(' / ')} → 输出：${meta.output === 'SAME' ? '原类型' : meta.output}`
    const fields = OPS_WITH_FIELDS.has(selectedOp.op)
    return (
      <div className={`mgis-gee-param-box${error ? ' is-invalid' : ''}`}>
        <div className="mgis-gee-param-head">
          <div className="mgis-gee-op-head">
            <span className="mgis-gee-op-idx">{selectedIndex + 1}</span>
            <b>{meta.label}</b>
            <span className="mgis-gee-op-gname">{selectedOp.op}</span>
            {meta.source && <span className="mgis-gee-op-badge is-source">数据源</span>}
            {meta.layer && <span className="mgis-gee-op-badge">出图层</span>}
            <span className="mgis-spacer" />
            <button type="button" className="mgis-icon-btn" title="上移一位"
                    disabled={selectedIndex === 0 || busy
                      || (!meta.source && sourceIndex >= 0 && selectedIndex === sourceIndex + 1)}
                    onClick={() => moveOp(selectedIndex, -1)}>
              <ArrowUpIcon size={12} />
            </button>
            <button type="button" className="mgis-icon-btn" title="下移一位"
                    disabled={meta.source || selectedIndex === ops.length - 1 || busy}
                    onClick={() => moveOp(selectedIndex, 1)}>
              <ArrowDownIcon size={12} />
            </button>
            <button type="button" className="mgis-icon-btn is-danger" title="移除算子"
                    disabled={busy} onClick={() => removeOp(selectedOp.uid)}>
              <TrashIcon size={12} />
            </button>
          </div>
          <div className="mgis-gee-param-sub">
            <span className={`mgis-gee-op-type${step.allowed ? '' : ' is-bad'}`}
                  title={signatureTitle}>
              {step.typeLabel}
            </span>
            <span className="mgis-gee-param-desc">{meta.summary}</span>
          </div>
        </div>
        {fields
          ? (
            <div className="mgis-gee-op-params">
              <GeeOpFields inst={selectedOp} vectors={vectors} disabled={busy}
                           datasetRef={datasetRef} initial={initial} updateOp={updateOp} />
            </div>
          )
          : <div className="mgis-gee-param-noopts">该算子没有可调参数，按顺序直接生效。</div>}
        {error && <div className="mgis-gee-op-error" role="alert">{error}</div>}
      </div>
    )
  }

  const gate = session?.state === 'ready' ? null : (
    <GeeSessionGate
      session={session}
      busy={sessionBusy}
      error={sessionError}
      purpose="发布与校验都要用后端的 GEE 会话。请先到开始页的「GEE 凭证」里初始化会话。"
      showHint
      onReload={reloadSession}
      onGoStart={onGoStart}
    />
  )
  const isIc = activeSource?.op === 'imageCollection'
  const sourceNotice = sourceCount === 0
    ? '还缺数据源算子：请添加影像集合或单景影像。'
    : sourceCount > 1
      ? '只能保留一个数据源算子。'
      : ''

  return (
    <Modal
      title="GEE 只读影像服务"
      subtitle={editingService
        ? `编辑已发布配置 · 改完重新发布（${editingService.name}）`
        : '数据源算子 + 算子链 · 输出瓦片图层或 getInfo 结果'}
      width={780}
      onClose={onClose}
      footer={
        <div className="mgis-gee-svc-footer">
          <span className="mgis-gee-footnote">
            {validation.layers.length > 0
              ? `将产出 ${validation.layers.length} 个瓦片图层：${validation.layers.map((item) => item.name).join('、')}`
              : `没有出图层算子：${editingService ? '重新发布后' : '运行或发布后'}点击服务查看 getInfo 结果树`}
          </span>
          <div className="mgis-gee-svc-actions">
            {editingService && onViewInfo && (
              <button type="button" className="mgis-btn" disabled={busy}
                      onClick={() => onViewInfo(editingService)}>
                查看 getInfo
              </button>
            )}
            <button type="button" className="mgis-btn" onClick={onClose} disabled={submitting}>
              取消
            </button>
            <button type="button" className="mgis-btn" disabled={!canRun}
                    onClick={() => void runPreview()}>
              {running && <span className="mgis-gee-spinner is-small" aria-hidden="true" />}
              <span>
                {running ? '正在运行…'
                  : (runResult || runError) ? '重新运行' : '运行'}
              </span>
            </button>
            <button type="button" className="mgis-btn mgis-btn-primary"
                    disabled={!canPublish} onClick={() => void submit()}>
              {submitting && <span className="mgis-gee-spinner is-small" aria-hidden="true" />}
              <span>
                {submitting
                  ? (editingService ? '正在校验并重新发布…' : '正在校验并发布…')
                  : (editingService ? '重新发布' : '发布服务')}
              </span>
            </button>
          </div>
        </div>
      }
    >
      <div className="mgis-gee-svc-dialog">
        {gate ? gate : (
          <div className="mgis-gee-svc-body">
            <section className="mgis-gee-svc-top">
              <div className="mgis-gee-svc-servicebar">
                <label className="mgis-gee-field mgis-gee-svc-name">
                  <span>服务名称（可选）</span>
                  <input className="mgis-input" value={serviceName} disabled={busy}
                         placeholder={editingService ? '留空保持当前名称' : '留空用数据集 ID'}
                         onChange={(event) => setServiceName(event.target.value)} />
                </label>
                <span className="mgis-gee-svc-hint">
                  数据源与筛选在算子链第一个「影像集合 / 单景影像」算子里配置
                </span>
              </div>
            </section>

            <section className="mgis-gee-svc-chain">
              <div className="mgis-gee-svc-split">
                <div className="mgis-gee-svc-left">
                  <div className="mgis-gee-svc-sectionhead">
                    <b>算子链</b>
                    <span>
                      {sourceCount === 0
                        ? '按顺序执行 · 先添加数据源算子'
                        : isIc
                          ? '按顺序执行 · 影像集合已包含必填筛选'
                          : '按顺序执行 · 出图层不改变后续图像'}
                    </span>
                  </div>

                  <div className={`mgis-gee-op-table${ops.length <= 2 ? ' is-compact' : ''}`}
                       role="listbox" aria-label="算子链">
                    {ops.length === 0 ? (
                      <div className="mgis-gee-ops-empty">
                        还没有算子：从下面添加数据源算子（影像集合 / 单景影像）开始。
                      </div>
                    ) : (
                      <>
                        <div className="mgis-gee-op-table-head" aria-hidden="true">
                          <span>#</span><span>算子</span><span />
                        </div>
                        {ops.map((inst, index) => {
                          const meta = OP_META[inst.op]
                          const error = validation.rowErrors[inst.uid]
                          const selected = inst.uid === activeUid
                          return (
                            <button key={inst.uid} type="button" role="option" aria-selected={selected}
                                    title={error || meta.summary}
                                    className={`mgis-gee-op-row${selected ? ' is-selected' : ''}${error ? ' is-invalid' : ''}${meta.source ? ' is-source' : ''}`}
                                    onClick={() => setSelectedUid(inst.uid)}>
                              <span className="mgis-gee-op-row-idx">{index + 1}</span>
                              <span className="mgis-gee-op-row-name">{meta.label}</span>
                              {error && <span className="mgis-gee-op-row-dot" aria-label="参数待补" />}
                            </button>
                          )
                        })}
                      </>
                    )}
                  </div>

                  <div className="mgis-gee-addop">
                    <select className="mgis-input" value={addOp} disabled={busy}
                            aria-label="选择要添加的算子"
                            onChange={(event) => setAddOp(event.target.value as OpName | '')}>
                      <option value="">选择算子…</option>
                      {eligibleAddOps.map((name) => {
                        const meta = OP_META[name]
                        return (
                          <option key={name} value={name}>
                            {meta.label}（{opSignature(meta)}）
                          </option>
                        )
                      })}
                    </select>
                    <button type="button" className="mgis-btn" disabled={!addOp || busy}
                            onClick={addOperator}>
                      <PlusIcon size={13} /><span>添加</span>
                    </button>
                  </div>
                </div>

                <div className="mgis-gee-svc-right">
                  {renderParamPanel()}
                </div>
              </div>

              {sourceNotice && (
                <div className="mgis-gee-notice is-warn">{sourceNotice}</div>
              )}

              {duplicateNames.length > 0 && (
                <div className="mgis-gee-notice is-warn">
                  输出图层重名：{duplicateNames.join('、')}；建议改图层名，加入地图时更好区分。
                </div>
              )}

              <div className="mgis-gee-svc-output">
                <b>发布结果</b>
                {validation.layers.length > 0 ? (
                  <span>
                    {validation.layers.length} 个瓦片图层（加入地图时分别成为独立图层）：
                    {validation.layers.map((item, index) => (
                      <em key={`${item.name}-${index}`}>
                        {item.name}
                      </em>
                    ))}
                  </span>
                ) : validation.finalType ? (
                  <span>
                    当前没有 visualize / autovisualize：运行或发布后点击服务会请求最终 {validation.finalType} 的
                    getInfo()，按可折叠对象树展示。
                  </span>
                ) : (
                  <span>还没有可用的数据源：先添加影像集合或单景影像。</span>
                )}
              </div>

              <GeeRunResult
                running={running}
                result={runResult}
                error={runError}
                stale={runStale}
                durationMs={runDurationMs}
                resultRef={runResultRef}
              />

              {submitError && (
                <div className="mgis-gee-svc-error" role="alert">
                  <b>发布失败</b>
                  <span>{submitError}</span>
                </div>
              )}
            </section>
          </div>
        )}
      </div>
    </Modal>
  )
}