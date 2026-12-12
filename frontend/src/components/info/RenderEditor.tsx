/** 渲染参数编辑器：只编辑 RenderInput 那 10 个键，别的什么都不存。
 *
 * 三条规矩来自渲染契约本身，界面必须照它来，不能"看起来能填就行"：
 *  1. 按 mode 分派——切 mode 整份替换，不把旧键搬过去（rgb 的 bidx 是三波段，
 *     continuous 的是一波段，混着传就是非法组合）；
 *  2. 派生量不存：breaks / palette / rescale 都是渲染算出来的，这里只在"新建这一档"时
 *     拿统计预填一次，之后用户改什么就存什么；
 *  3. 校验交给服务端：前端只做"数字能不能解析"的粗筛，剩下的 422 原文贴在表单下面，
 *     不在前端复刻一份 Rule（两份判据必然分叉）。
 */
import { useState } from 'react'
import type { BandStatDto, ClassBucketDto, RenderMode, SpecDto } from '../../types'

const MODE_LABEL: Record<RenderMode, string> = {
  rgb: 'RGB', continuous: '连续', unique: '唯一值', classes: '分级',
}

/** 连续色带：只做补全提示，真正的合法域由 rio-tiler 决定（写对了就能用） */
const RAMPS = [
  'gray', 'viridis', 'magma', 'inferno', 'plasma', 'cividis', 'terrain', 'rdbu', 'spectral',
  'greens', 'blues', 'reds', 'ylgnbu', 'ylorrd', 'turbo', 'jet',
]
const CATEGORICAL = ['tab20', 'tab20b', 'tab20c', 'set1', 'set2', 'set3', 'paired', 'dark2']

const DEFAULT_COLORS = ['#f7fcf5', '#c7e9c0', '#74c476', '#238b45', '#00441b']

type Config = Record<string, unknown>

const num = (value: unknown, fallback = 0): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback

const fmt = (value: number): string => {
  const text = Math.abs(value) >= 1000 ? value.toFixed(1) : value.toPrecision(4)
  return String(Number(text))
}

function spanOf(stats: BandStatDto[] | null, band: number): [number, number] {
  const row = stats?.find((item) => item.band === band)
  if (row && row.p2 !== null && row.p98 !== null && row.p98 > row.p2) return [row.p2, row.p98]
  return [0, 255]
}

/** 新建一档的默认参数：能借统计就借，借不到给个能画的档 */
function defaultConfig(mode: RenderMode, meta: SpecDto['meta'],
                       stats: BandStatDto[] | null, palette: boolean): Config {
  const bands = meta.bands
  const [low, high] = spanOf(stats, 1)
  if (mode === 'rgb') {
    return { mode, bidx: bands >= 3 ? [1, 2, 3] : [1] }
  }
  if (mode === 'continuous') {
    return { mode, bidx: [1], colormap: 'gray', rescale: `${fmt(low)}:${fmt(high)}` }
  }
  if (mode === 'unique') {
    return palette
      ? { mode, bidx: [1], use_file_palette: true }
      : { mode, bidx: [1], colormap: 'tab20' }
  }
  const breaks = Array.from({ length: 6 }, (_, index) =>
    Number((low + ((high - low) * index) / 5).toPrecision(4)))
  return { mode, bidx: [1], breaks, colors: DEFAULT_COLORS.slice() }
}

interface Props {
  config: Config
  meta: SpecDto['meta']
  stats: BandStatDto[] | null
  classes: ClassBucketDto[]
  saving: boolean
  error: string | null
  onSave: (config: Config) => void
  onReset: () => void
}

export function RenderEditor(props: Props) {
  const { config, meta, stats, classes, saving, error } = props
  const [draft, setDraft] = useState<Config>(config)
  const [mode, setMode] = useState<RenderMode>((config.mode as RenderMode) ?? 'continuous')

  const bands = meta.bands
  const bidx = (draft.bidx as number[] | undefined) ?? [1]
  const band = bidx[0] ?? 1
  /** 条件式 nodata：跟形态无关，切形态要留着（它说的是"哪些像元没数据"，不是怎么上色） */
  const mask = String(draft.mask_cond ?? '')

  const patch = (next: Config) => setDraft(next)
  const set = (key: string, value: unknown) => patch({ ...draft, [key]: value })

  /** 切 mode = 整份替换：旧键一个都不带过来，只有 nodata 条件是例外 */
  const switchMode = (next: RenderMode) => {
    setMode(next)
    patch({ ...defaultConfig(next, meta, stats, meta.palette), mask_cond: mask })
  }

  const bandOptions = Array.from({ length: bands }, (_, index) => index + 1)

  const breaks = (draft.breaks as number[] | undefined) ?? []
  const colors = (draft.colors as string[] | undefined) ?? []

  const splitLast = () => {
    if (breaks.length < 2) return
    const low = breaks[breaks.length - 2]
    const high = breaks[breaks.length - 1]
    const mid = Number(((low + high) / 2).toPrecision(4))
    patch({
      ...draft,
      breaks: [...breaks.slice(0, -1), mid, high],
      colors: [...colors, DEFAULT_COLORS[colors.length % DEFAULT_COLORS.length]],
    })
  }

  const dropLast = () => {
    if (breaks.length <= 2) return
    patch({ ...draft, breaks: breaks.slice(0, -1), colors: colors.slice(0, -1) })
  }

  const rescaleText = typeof draft.rescale === 'string' ? draft.rescale : ''
  const [low, high] = rescaleText.split(':')
  const setRescale = (nextLow: string, nextHigh: string) =>
    set('rescale', `${nextLow || '0'}:${nextHigh || '255'}`)

  return (
    <div className="mgis-render">
      <div className="mgis-render-modes" role="radiogroup" aria-label="渲染形态">
        {(['rgb', 'continuous', 'unique', 'classes'] as RenderMode[]).map((item) => (
          <button key={item} role="radio" aria-checked={mode === item}
                  className={`mgis-render-mode${mode === item ? ' is-on' : ''}`}
                  disabled={item === 'rgb' && bands < 3}
                  title={item === 'rgb' && bands < 3 ? '少于 3 个波段做不了 RGB 合成' : ''}
                  onClick={() => switchMode(item)}>
            {MODE_LABEL[item]}
          </button>
        ))}
      </div>

      <div className="mgis-render-grid">
        {mode === 'rgb' && bands >= 3 ? (
          <div className="mgis-render-row">
            <label>波段 R / G / B</label>
            <div className="mgis-render-triple">
              {[0, 1, 2].map((slot) => (
                <select key={slot} value={bidx[slot] ?? 1}
                        onChange={(event) => {
                          const next = [...bidx]
                          next[slot] = Number(event.target.value)
                          set('bidx', next)
                        }}>
                  {bandOptions.map((value) => <option key={value} value={value}>{value}</option>)}
                </select>
              ))}
            </div>
          </div>
        ) : (
          <div className="mgis-render-row">
            <label htmlFor="mgis-band">波段</label>
            <select id="mgis-band" value={band}
                    onChange={(event) => set('bidx', [Number(event.target.value)])}>
              {bandOptions.map((value) => <option key={value} value={value}>{value}</option>)}
            </select>
          </div>
        )}

        {mode === 'continuous' && (
          <>
            <div className="mgis-render-row">
              <label htmlFor="mgis-ramp">色带</label>
              <input id="mgis-ramp" list="mgis-ramps" value={String(draft.colormap ?? 'gray')}
                     onChange={(event) => set('colormap', event.target.value)} />
              <datalist id="mgis-ramps">
                {RAMPS.map((item) => <option key={item} value={item} />)}
              </datalist>
            </div>
            <div className="mgis-render-row">
              <label>拉伸</label>
              <input className="mgis-render-num" value={low ?? ''} aria-label="低值"
                     onChange={(event) => setRescale(event.target.value, high ?? '')} />
              <span className="mgis-render-sep">:</span>
              <input className="mgis-render-num" value={high ?? ''} aria-label="高值"
                     onChange={(event) => setRescale(low ?? '', event.target.value)} />
              <button className="mgis-btn mgis-btn-sm" title="按这条波段的 p2/p98 填"
                      onClick={() => {
                        const [p2, p98] = spanOf(stats, band)
                        setRescale(fmt(p2), fmt(p98))
                      }}>
                用统计
              </button>
            </div>
          </>
        )}

        {mode === 'unique' && (
          <>
            <div className="mgis-render-row">
              <label>上色</label>
              <div className="mgis-render-choice">
                {meta.palette && (
                  <label className="mgis-check">
                    <input type="radio" name="unique-source"
                           checked={Boolean(draft.use_file_palette)}
                           onChange={() => {
                             const next = { mode: 'unique', bidx: [band], use_file_palette: true }
                             patch(next)
                           }} />
                    文件调色板
                  </label>
                )}
                <label className="mgis-check">
                  <input type="radio" name="unique-source"
                         checked={!draft.use_file_palette && Boolean(draft.colormap)}
                         onChange={() => patch({ mode: 'unique', bidx: [band], colormap: 'tab20' })} />
                  按色带上色
                </label>
                <label className="mgis-check">
                  <input type="radio" name="unique-source"
                         checked={!draft.use_file_palette && !draft.colormap}
                         onChange={() => {
                           const entries: Record<string, string> = {}
                           classes.forEach((item, index) => {
                             entries[String(item.value)] =
                               item.color ?? CATEGORICAL_COLORS[index % CATEGORICAL_COLORS.length]
                           })
                           patch({ mode: 'unique', bidx: [band], colors: entries })
                         }} />
                  逐值指定
                </label>
              </div>
            </div>

            {!draft.use_file_palette && Boolean(draft.colormap) && (
              <div className="mgis-render-row">
                <label htmlFor="mgis-cat">色带</label>
                <input id="mgis-cat" list="mgis-categorical"
                       value={String(draft.colormap ?? 'tab20')}
                       onChange={(event) => set('colormap', event.target.value)} />
                <datalist id="mgis-categorical">
                  {CATEGORICAL.map((item) => <option key={item} value={item} />)}
                </datalist>
              </div>
            )}

            {!draft.use_file_palette && !draft.colormap && (
              <div className="mgis-render-row mgis-render-row--top">
                <label>逐值</label>
                <div className="mgis-unique-list">
                  {Object.entries((draft.colors as Record<string, string>) ?? {}).map(([value, color]) => (
                    <label className="mgis-unique-item" key={value}>
                      <input type="color" value={color}
                             onChange={(event) => set('colors', {
                               ...(draft.colors as Record<string, string>), [value]: event.target.value,
                             })} />
                      <span>{value}</span>
                    </label>
                  ))}
                </div>
              </div>
            )}
          </>
        )}

        {mode === 'classes' && (
          <>
            <div className="mgis-render-row mgis-render-row--top">
              <label>分段值</label>
              <textarea rows={2} value={breaks.join(', ')}
                        placeholder="用逗号分隔，必须递增；n 段要 n+1 个值"
                        onChange={(event) => {
                          const next = event.target.value.split(/[,，\s]+/)
                            .filter(Boolean).map(Number)
                          patch({ ...draft, breaks: next })
                        }} />
            </div>
            <div className="mgis-render-row mgis-render-row--top">
              <label>颜色</label>
              <div className="mgis-render-colors">
                {colors.map((color, index) => (
                  <label className="mgis-class-color" key={index}>
                    <input type="color" value={color}
                           onChange={(event) => {
                             const next = colors.slice()
                             next[index] = event.target.value
                             patch({ ...draft, colors: next })
                           }} />
                    <span>{breaks[index] !== undefined && breaks[index + 1] !== undefined
                      ? `${fmt(breaks[index])}–${fmt(breaks[index + 1])}`
                      : `第 ${index + 1} 段`}</span>
                  </label>
                ))}
                <div className="mgis-render-steps">
                  <button className="mgis-btn mgis-btn-sm" onClick={splitLast}
                          disabled={breaks.length < 2}>＋ 段</button>
                  <button className="mgis-btn mgis-btn-sm" onClick={dropLast}
                          disabled={breaks.length <= 2}>－ 段</button>
                </div>
              </div>
            </div>
          </>
        )}

        <div className="mgis-render-row">
          <label htmlFor="mgis-mask">nodata 条件</label>
          <input id="mgis-mask" value={mask} placeholder="<=0"
                 title="命中的像元当没数据（透明）。能用 < <= > >= = !=；= 后面可接一串值，如 =1,2,3"
                 onChange={(event) => set('mask_cond', event.target.value)} />
        </div>
      </div>

      <div className="mgis-render-note">
        nodata 条件留空就不挖。文件自己声明的 nodata 照旧起作用；这里补的是"值合法但其实是空"的那批，
        写 <code>&lt;=0</code>、<code>&gt;=9999</code> 或 <code>=1,2,3</code>。
      </div>

      {error && <div className="mgis-render-error">{error}</div>}

      <div className="mgis-render-foot">
        <span className="mgis-note">保存后 rev + 1，瓦片地址跟着变，图上直接换成新渲染</span>
        <span className="mgis-spacer" />
        <button className="mgis-btn mgis-btn-sm" onClick={props.onReset} disabled={saving}
                title="丢掉现在这份参数，重新按推荐档算一遍">
          重置为推荐
        </button>
        <button className="mgis-btn mgis-btn-primary mgis-btn-sm"
                disabled={saving} onClick={() => props.onSave(draft)}>
          {saving ? '保存中…' : '保存渲染'}
        </button>
      </div>
    </div>
  )
}

const CATEGORICAL_COLORS = [
  '#1f77b4', '#ff7f0e', '#2ca02c', '#d62728', '#9467bd', '#8c564b',
  '#e377c2', '#7f7f7f', '#bcbd22', '#17becf',
]
