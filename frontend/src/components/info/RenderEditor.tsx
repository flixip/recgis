/** 渲染参数编辑器：只编辑 RenderInput 那 10 个键，别的什么都不存。
 *
 * 三条规矩来自渲染契约本身，界面必须照它来，不能"看起来能填就行"：
 *  1. 按 mode 分派——切 mode 整份替换，不把旧键搬过去（rgb 的 bidx 是三波段，
 *     continuous 的是一波段，混着传就是非法组合）；
 *  2. 派生量不存：breaks / palette / rescale 都是渲染算出来的，这里只在"新建这一档"时
 *     拿统计预填一次，之后用户改什么就存什么；
 *  3. 校验交给服务端：前端只做"数字能不能解析"的粗筛，剩下的 422 原文贴在表单下面，
 *     不在前端复刻一份 Rule（两份判据必然分叉）。
 *
 * 图例（LegendFields）是这张表单的一段，不单独成块、不单独保存：它就是"这份渲染怎么
 * 解释给人看"，和波段/色带/nodata 一起还原、一起应用。一次「应用」= 一次 PATCH。
 */
import { useState } from 'react'
import type {
  BandStatDto, ClassBucketDto, LegendConfigDto, LegendDto, RenderMode, SpecDto,
} from '../../types'
import { LegendFields } from './LegendFields'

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

/** 渲染形态 → 图例形态：RGB 合成没有图例，其余四种形态各有各的画法 */
const legendKindOf = (mode: RenderMode): 'none' | 'ramp' | 'entries' | 'blocks' =>
  mode === 'rgb' ? 'none' : mode === 'continuous' ? 'ramp' : mode === 'unique' ? 'entries' : 'blocks'

/** 预览用的图例内容：从表单上正在编辑的这份参数推，而不是从已保存的 spec 拿，
 *  否则切了形态、改了色带，右边那块还是旧图。颜色名解析不了的地方用兜底色板。 */
function previewOf(draft: Config, mode: RenderMode, classes: ClassBucketDto[],
                   saved: LegendDto): LegendDto {
  if (mode === 'rgb') return { kind: 'none' }

  if (mode === 'continuous') {
    return {
      kind: 'ramp',
      colormap: String(draft.colormap ?? 'gray'),
      rescale: typeof draft.rescale === 'string' ? draft.rescale : undefined,
      colors: saved.kind === 'ramp' ? saved.colors : undefined,
    }
  }

  if (mode === 'classes') {
    const breaks = (draft.breaks as number[] | undefined) ?? []
    const colors = (draft.colors as string[] | undefined) ?? []
    return {
      kind: 'blocks',
      colors,
      labels: colors.map((_, index) =>
        breaks[index] !== undefined && breaks[index + 1] !== undefined
          ? `${fmt(breaks[index])}–${fmt(breaks[index + 1])}`
          : `第 ${index + 1} 档`),
    }
  }

  const custom = draft.colors
  if (custom && !Array.isArray(custom) && typeof custom === 'object') {
    return {
      kind: 'entries',
      entries: Object.entries(custom as Record<string, string>)
        .map(([value, color]) => ({ value: Number(value), color })),
    }
  }
  if (draft.use_file_palette && saved.kind === 'entries') return saved

  return {
    kind: 'entries',
    entries: classes.slice(0, 24).map((item, index) => ({
      value: item.value,
      color: item.color ?? CATEGORICAL_COLORS[index % CATEGORICAL_COLORS.length],
    })),
  }
}

interface Props {
  config: Config
  legend: LegendConfigDto
  meta: SpecDto['meta']
  stats: BandStatDto[] | null
  classes: ClassBucketDto[]
  /** 服务端按当前渲染算出来的图例内容（颜色来源；切形态后可能落后一步，只当兜底） */
  savedLegend: LegendDto
  /** 图例预览在没有配置标题时用它当标题，跟图上那块真图例一致 */
  serviceName: string
  saving: boolean
  error: string | null
  onSave: (config: Config, legend: LegendConfigDto) => void
}

export function RenderEditor(props: Props) {
  const { config, legend, meta, stats, classes, savedLegend, serviceName, saving, error } = props
  const [draft, setDraft] = useState<Config>(config)
  const [legendDraft, setLegendDraft] = useState<LegendConfigDto>(legend)
  const [mode, setMode] = useState<RenderMode>((config.mode as RenderMode) ?? 'continuous')

  /** 还原 = 丢掉表单上的改动，回到服务当前存着的那一份（渲染和图例一起回到） */
  const revert = () => {
    setDraft(config)
    setLegendDraft(legend)
    setMode((config.mode as RenderMode) ?? 'continuous')
  }

  const bands = meta.bands
  const bidx = (draft.bidx as number[] | undefined) ?? [1]
  const band = bidx[0] ?? 1
  /** nodata 值列表：跟形态无关，切形态要留着（它说的是"哪些值是空的"，不是怎么上色） */
  const mask = String(draft.mask_cond ?? '')

  const patch = (next: Config) => setDraft(next)
  const set = (key: string, value: unknown) => patch({ ...draft, [key]: value })

  /** 切 mode = 整份替换：旧键一个都不带过来，只有 nodata 列表是例外 */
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
          <label htmlFor="mgis-mask">nodata 值</label>
          <input id="mgis-mask" value={mask} placeholder="=1,2,3"
                 title="列出的值当没数据（透明），逗号分隔；留空就不挖。文件自己声明的 nodata 照旧起作用"
                 onChange={(event) => set('mask_cond', event.target.value)} />
        </div>

        <LegendFields legend={legendDraft} kind={legendKindOf(mode)}
                      preview={previewOf(draft, mode, classes, savedLegend)}
                      fallbackTitle={serviceName}
                      onChange={setLegendDraft} />
      </div>

      <div className="mgis-render-note">
        nodata 只做等值列表：写 <code>=0</code> 或 <code>=1,2,3</code>，逗号分隔，留空不挖。
        文件里声明的 nodata 照旧起作用；这里补的是"值合法但其实是空"的那批（比如 0 被画成白色）。
      </div>

      {error && <div className="mgis-render-error">{error}</div>}

      <div className="mgis-render-foot">
        <span className="mgis-spacer" />
        <button className="mgis-btn mgis-btn-sm" onClick={revert} disabled={saving}
                title="丢掉表单上的改动，回到服务当前存着的那一份">
          还原
        </button>
        <button className="mgis-btn mgis-btn-primary mgis-btn-sm"
                disabled={saving}
                onClick={() => props.onSave(draft, legendDraft)}>
          {saving ? '应用中…' : '应用'}
        </button>
      </div>
    </div>
  )
}

const CATEGORICAL_COLORS = [
  '#1f77b4', '#ff7f0e', '#2ca02c', '#d62728', '#9467bd', '#8c564b',
  '#e377c2', '#7f7f7f', '#bcbd22', '#17becf',
]
