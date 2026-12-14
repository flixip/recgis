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
import { useEffect, useState } from 'react'
import { api } from '../../contract/api'
import type {
  BandStatDto, ClassBucketDto, LegendConfigDto, LegendDto, RenderMode, SpecDto,
} from '../../contract/types'
import { LegendFields } from '../legend/LegendFields'
import { RampPicker, type RampColors } from './RampPicker'

const MODE_LABEL: Record<RenderMode, string> = {
  rgb: 'RGB', continuous: '连续', unique: '唯一值', classes: '分级',
}

/** 连续色带：rio-tiler 的色带名，选错了服务端会 422（前端只做下拉，不解析颜色） */
const RAMPS = [
  'gray', 'viridis', 'magma', 'inferno', 'plasma', 'cividis', 'terrain', 'turbo', 'jet',
  'rdbu', 'rdylbu', 'rdylgn', 'spectral', 'greens', 'blues', 'reds', 'ylgnbu', 'ylorrd',
  'brbg', 'piyg', 'puor',
]
/** 分类型色带：条目多时一眼分得开的那种；tab 系列颜色最多 */
const CATEGORICAL = [
  'tab20', 'tab20b', 'tab20c', 'tab10', 'set1', 'set2', 'set3',
  'paired', 'accent', 'dark2', 'pastel1', 'pastel2',
]

/** 分级方法：和 minigis/core/classify.py 的 METHODS 一一对应，改一处必须改另一处 */
const CLASS_METHODS: { id: 'jenks' | 'equal' | 'quantile'; label: string }[] = [
  { id: 'jenks', label: '自然间断' },
  { id: 'equal', label: '等间距' },
  { id: 'quantile', label: '分位数' },
]
const CLASS_COUNTS = Array.from({ length: 10 }, (_, index) => index + 3)
/** 分级色带下拉里的第一项：不是色带，是"回到默认暖色阶" */
const DEFAULT_RAMP = '默认'

/** 分级配色：从浅到深的一条，够 12 段用；用户还能逐段改 */
const CLASS_PALETTE = [
  '#fde0b2', '#fdc27a', '#fd9d4e', '#f27434', '#e34a33', '#c62f2f',
  '#b02333', '#8f1a2c', '#6f1226', '#520d20', '#3a081a', '#240412',
]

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
  const values = Array.from({ length: 6 }, (_, index) =>
    Number((low + ((high - low) * index) / 5).toPrecision(4)))
  return {
    mode, bidx: [1], breaks: values,
    labels: breakLabels(values).map((item) => item.label),
    colors: classColors(values.length - 1),
  }
}

const classColors = (count: number): string[] =>
  Array.from({ length: count }, (_, index) => CLASS_PALETTE[index % CLASS_PALETTE.length])

/** 断点 -> 「a–b」标签：图例上写的就是这个，别让服务端和前端各格式化一次 */
function breakLabels(breaks: number[]): { low: number; high: number; label: string }[] {
  return breaks.slice(0, -1).map((low, index) => ({
    low,
    high: breaks[index + 1],
    label: `${fmt(low)}–${fmt(breaks[index + 1])}`,
  }))
}

/** 渲染形态 → 图例形态：RGB 合成没有图例，其余四种形态各有各的画法 */
const legendKindOf = (mode: RenderMode): 'none' | 'ramp' | 'entries' | 'blocks' =>
  mode === 'rgb' ? 'none' : mode === 'continuous' ? 'ramp' : mode === 'unique' ? 'entries' : 'blocks'

/** 预览用的图例内容：从表单上正在编辑的这份参数推，而不是从已保存的 spec 拿，
 *  否则切了形态、改了色带，右边那块还是旧图。颜色名解析不了的地方用兜底色板。 */
function previewOf(draft: Config, mode: RenderMode, classes: ClassBucketDto[],
                   saved: LegendDto, ramps: RampColors): LegendDto {
  if (mode === 'rgb') return { kind: 'none' }

  if (mode === 'continuous') {
    const name = String(draft.colormap ?? 'gray')
    return {
      kind: 'ramp',
      colormap: name,
      rescale: typeof draft.rescale === 'string' ? draft.rescale : undefined,
      // 色带表拿到后按草稿上的名字解析：换了色带没应用，预览也该跟着换
      colors: ramps[name] ?? (saved.kind === 'ramp' ? saved.colors : undefined),
    }
  }

  if (mode === 'classes') {
    const breaks = (draft.breaks as number[] | undefined) ?? []
    const colors = (draft.colors as string[] | undefined) ?? []
    const aliases = Array.isArray(draft.labels) ? (draft.labels as string[]) : []
    return {
      kind: 'blocks',
      colors,
      // 用户起的别名优先；没起名就写区间（图例上看到的是同一句话）
      labels: colors.map((_, index) =>
        String(aliases[index] ?? (breaks[index] !== undefined && breaks[index + 1] !== undefined
          ? `${fmt(breaks[index])}–${fmt(breaks[index + 1])}`
          : `第 ${index + 1} 档`))),
    }
  }

  const custom = draft.colors
  if (custom && !Array.isArray(custom) && typeof custom === 'object') {
    const aliases = (!Array.isArray(draft.labels) && draft.labels && typeof draft.labels === 'object'
      ? draft.labels : {}) as Record<string, string>
    return {
      kind: 'entries',
      entries: Object.entries(custom as Record<string, string>)
        .map(([value, color]) => ({ value: Number(value), color, label: aliases[value] ?? '' })),
    }
  }
  if (draft.use_file_palette && saved.kind === 'entries') return saved

  // 到这里说明 /api/legend 还没回来（或者根本拿不到）。先给个"值和颜色都还没有"
  // 的条目壳，别拿 CATEGORICAL_COLORS 冒充：那套十色和地图上的类目半毛钱关系没有。
  return {
    kind: 'entries',
    entries: classes
      .filter((item) => item.color)
      .slice(0, 24)
      .map((item) => ({ value: item.value, color: item.color as string })),
  }
}

interface Props {
  config: Config
  legend: LegendConfigDto
  meta: SpecDto['meta']
  stats: BandStatDto[] | null
  classes: ClassBucketDto[]
  /** 真源路径：分级要回服务端从像元上算断点 */
  path: string | null
  /** 服务端按当前渲染算出来的图例内容（颜色来源；切形态后可能落后一步，只当兜底） */
  savedLegend: LegendDto
  /** 图例预览在没有配置标题时用它当标题，跟图上那块真图例一致 */
  serviceName: string
  saving: boolean
  error: string | null
  onSave: (config: Config, legend: LegendConfigDto) => void
}

export function RenderEditor(props: Props) {
  const { config, legend, meta, stats, classes, path, savedLegend, serviceName, saving, error } = props
  const [draft, setDraft] = useState<Config>(config)
  const [legendDraft, setLegendDraft] = useState<LegendConfigDto>(legend)
  const [mode, setMode] = useState<RenderMode>((config.mode as RenderMode) ?? 'continuous')
  const [classMethod, setClassMethod] = useState<(typeof CLASS_METHODS)[number]['id']>('jenks')
  const [classCount, setClassCount] = useState(() => {
    const saved = (config.breaks as number[] | undefined)?.length
    return saved ? Math.min(12, Math.max(3, saved - 1)) : 5
  })
  const [classBusy, setClassBusy] = useState(false)
  const [classError, setClassError] = useState<string | null>(null)
  /** 色带名 -> 色标：一次拉全表，选择器画色条、图例预览解析颜色都用它 */
  const [ramps, setRamps] = useState<RampColors>({})

  useEffect(() => {
    let alive = true
    api.ramps()
      .then((data) => {
        if (!alive) return
        const table: RampColors = {}
        data.ramps.forEach((item) => { table[item.name] = item.colors })
        setRamps(table)
      })
      .catch(() => { /* 拉不到就只剩名字：选择器仍能用，别把表单拦下来 */ })
    return () => { alive = false }
  }, [])

  const colorsOf = (name: string) => ramps[name] ?? []

  /**
   * 草稿态的图例内容问服务端（`/api/legend`）：唯一值要按色带给每个值分色，
   * 这条规则只该有一份实现（瓦片也是它），前端不拿 8 个色标去猜。
   * 改动停下 220ms 再问，免得敲分段值时一路刷请求。
   */
  const [expectedLegend, setExpectedLegend] = useState<LegendDto | null>(null)
  const draftKey = JSON.stringify([
    mode, draft.mode, draft.bidx, draft.colormap, draft.colors, draft.rescale,
    draft.breaks, draft.labels, draft.use_file_palette, draft.mask_cond,
  ])

  useEffect(() => {
    if (!path || mode === 'rgb') {
      setExpectedLegend(null)
      return
    }
    let alive = true
    const timer = window.setTimeout(() => {
      api.legend(path, draft)
        .then((data) => { if (alive) setExpectedLegend(data.legend) })
        .catch(() => { if (alive) setExpectedLegend(null) })
    }, 220)
    return () => { alive = false; window.clearTimeout(timer) }
    // draft 整体当依赖会每敲一个字都重发，这里只认上面那份快照
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftKey, path, mode])

  /** 分级用的色带：null = 默认暖色阶；选了色带就按段数从它身上取色 */
  const [classRamp, setClassRamp] = useState<string | null>(null)

  /** 从一条色带上按段数均匀取色；拿不到就退回默认配色，别让表单空着 */
  const rampColorsFor = async (name: string, count: number): Promise<string[]> => {
    try {
      const data = await api.ramps(count, name)
      const picked = data.ramps[0]?.colors ?? []
      return picked.length === count ? picked : classColors(count)
    } catch {
      return classColors(count)
    }
  }

  /**
   * 断点回服务端算：等间距/分位数/自然间断三种口径都落在像元上，
   * 前端只拿 p2/p50/p98 插值的话，"自然间断"就是假的。
   * 颜色如果在用色带，就按新的段数重新取（段数变了颜色条也得跟着变）。
   */
  const applyClassify = async (method: string, count: number, targetBand = 1) => {
    if (!path) return
    setClassBusy(true)
    setClassError(null)
    try {
      const result = await api.classify(path, targetBand, method, count)
      const segments = result.breaks.length - 1
      const colors = classRamp
        ? await rampColorsFor(classRamp, segments)
        : classColors(segments)
      setDraft((previous) => ({
        ...previous, mode: 'classes', bidx: [targetBand],
        breaks: result.breaks,
        labels: breakLabels(result.breaks).map((item) => item.label),
        colors,
      }))
      // 请求的是"要几段"，回来的是"真分得出几段"：窄簇去重会少一段，下拉跟着实际值走
      setClassCount(segments)
    } catch (failure) {
      setClassError((failure as Error).message)
    } finally {
      setClassBusy(false)
    }
  }

  /** 还原 = 丢掉表单上的改动，回到服务当前存着的那一份（渲染和图例一起回到） */
  const revert = () => {
    setDraft(config)
    setLegendDraft(legend)
    setMode((config.mode as RenderMode) ?? 'continuous')
    setClassRamp(null)
  }

  const bands = meta.bands
  const bidx = (draft.bidx as number[] | undefined) ?? [1]
  const band = bidx[0] ?? 1
  /** nodata 值列表：跟形态无关，切形态要留着（它说的是"哪些值是空的"，不是怎么上色） */
  const mask = String(draft.mask_cond ?? '')

  const patch = (next: Config) => setDraft(next)
  const set = (key: string, value: unknown) => patch({ ...draft, [key]: value })

  /** 输入框里不写等号：纯值列表自动补 `=`；带比较符（<=0）的原样传，让服务端报原文 */
  const maskText = mask.replace(/^=/, '')
  const setMaskText = (text: string) => {
    const body = text.trim()
    const bare = body === '' || /^[-\d.,\s]+$/.test(body)
    set('mask_cond', bare ? (body ? `=${body}` : '') : body)
  }

  /** 切 mode = 整份替换：旧键一个都不带过来，只有 nodata 列表是例外。
   *  切到分级时顺手按当前方法/段数回服务端算一遍断点（默认的自然间断）。 */
  const switchMode = (next: RenderMode) => {
    setMode(next)
    patch({ ...defaultConfig(next, meta, stats, meta.palette), mask_cond: mask })
    if (next === 'classes') void applyClassify(classMethod, classCount, band)
  }

  /** 分级：换方法、换段数、换波段都重算断点；手改分段值不受影响 */
  const pickClassMethod = (next: (typeof CLASS_METHODS)[number]['id']) => {
    setClassMethod(next)
    void applyClassify(next, classCount, band)
  }

  const pickClassCount = (next: number) => {
    setClassCount(next)
    void applyClassify(classMethod, next, band)
  }

  const bandOptions = Array.from({ length: bands }, (_, index) => index + 1)

  const breaks = (draft.breaks as number[] | undefined) ?? []
  const colors = (draft.colors as string[] | undefined) ?? []
  /** 分级段数的唯一真源是断点：n 段 = n+1 个值；断点还没填时才退回颜色个数 */
  const segmentCount = breaks.length >= 2 ? breaks.length - 1 : colors.length
  /** 分级段名：与 colors 平行的数组；唯一值那边 labels 是 {值: 别名} 的字典 */
  const labels = Array.isArray(draft.labels) ? (draft.labels as string[]) : []
  const aliases = (!Array.isArray(draft.labels) && draft.labels && typeof draft.labels === 'object'
    ? draft.labels : {}) as Record<string, string>

  /** 让下拉、分段值、色块三者始终认同一份断点：
   *  选档重算、手改分段值、切波段、还原都会走到这里，不会出现"下拉写 5 段、下面只画 4 个"。 */
  useEffect(() => {
    if (mode !== 'classes') return
    if (segmentCount < 1) return
    if (segmentCount !== classCount) setClassCount(segmentCount)
    if (colors.length === segmentCount) return
    setDraft((previous) => {
      const old = (previous.colors as string[] | undefined) ?? []
      return {
        ...previous,
        colors: Array.from({ length: segmentCount },
          (_, index) => old[index] ?? CLASS_PALETTE[index % CLASS_PALETTE.length]),
      }
    })
    // 数组每次渲染都是新引用，只认长度；其余依赖都是稳定值
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, segmentCount, colors.length])

  /** 这一段默认写什么：用户清了输入框就回落到区间，而不是留白 */
  const rangeText = (index: number): string =>
    breaks[index] !== undefined && breaks[index + 1] !== undefined
      ? `${fmt(breaks[index])}–${fmt(breaks[index + 1])}`
      : `第 ${index + 1} 段`

  /** 图例条目（值 + 颜色）：填别名时要有"有哪些值"可填，颜色不用改 */
  const liveLegend = expectedLegend ?? previewOf(draft, mode, classes, savedLegend, ramps)
  const valueEntries = (liveLegend.kind === 'entries' ? liveLegend.entries ?? [] : []).slice(0, 32)

  /** 段数变了：用色带的话按新段数重新取色，否则默认暖色阶补/减一格。
   *  段结构一变，旧别名就不对应了，段名回到区间（想再起名就在颜色行里改）。 */
  const splitLast = () => {
    if (breaks.length < 2) return
    const low = breaks[breaks.length - 2]
    const high = breaks[breaks.length - 1]
    const mid = Number(((low + high) / 2).toPrecision(4))
    const nextBreaks = [...breaks.slice(0, -1), mid, high]
    patch({
      ...draft,
      breaks: nextBreaks,
      colors: classColors(nextBreaks.length - 1),
      labels: breakLabels(nextBreaks).map((item) => item.label),
    })
    if (classRamp) void repaintWithRamp(nextBreaks.length - 1)
  }

  const dropLast = () => {
    if (breaks.length <= 2) return
    const nextBreaks = breaks.slice(0, -1)
    patch({
      ...draft,
      breaks: nextBreaks,
      colors: classColors(nextBreaks.length - 1),
      labels: breakLabels(nextBreaks).map((item) => item.label),
    })
    if (classRamp) void repaintWithRamp(nextBreaks.length - 1)
  }

  /** 换色带：只重涂颜色，断点不动（断点是数据的性质，颜色是展示的选择） */
  const pickClassRamp = (name: string) => {
    const segments = Math.max(1, breaks.length - 1)
    if (name === DEFAULT_RAMP) {
      setClassRamp(null)
      patch({ ...draft, colors: classColors(segments) })
      return
    }
    setClassRamp(name)
    void repaintWithRamp(segments, name)
  }

  const repaintWithRamp = async (segments: number, name = classRamp) => {
    if (!name) return
    const picked = await rampColorsFor(name, segments)
    setDraft((previous) => ({ ...previous, colors: picked }))
  }

  const classRampColors = (name: string) =>
    name === DEFAULT_RAMP ? CLASS_PALETTE.slice(0, 5) : colorsOf(name)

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
                    onChange={(event) => {
                      const next = Number(event.target.value)
                      // 换波段 = 另一套值，旧的别名键不再对应，整张丢掉
                      patch(mode === 'unique'
                        ? { ...draft, bidx: [next], labels: {} }
                        : { ...draft, bidx: [next] })
                      if (mode === 'classes') void applyClassify(classMethod, classCount, next)
                    }}>
              {bandOptions.map((value) => <option key={value} value={value}>{value}</option>)}
            </select>
          </div>
        )}

        {mode === 'continuous' && (
          <>
            <div className="mgis-render-row mgis-render-row--top">
              <label htmlFor="mgis-ramp">色带</label>
              <RampPicker id="mgis-ramp" value={String(draft.colormap ?? 'gray')}
                          options={RAMPS} colorsOf={colorsOf}
                          onChange={(name) => set('colormap', name)} />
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
              <div className="mgis-render-row mgis-render-row--top">
                <label htmlFor="mgis-cat">色带</label>
                <RampPicker id="mgis-cat" value={String(draft.colormap ?? 'tab20')}
                            options={CATEGORICAL} colorsOf={colorsOf}
                            onChange={(name) => set('colormap', name)} />
              </div>
            )}

            {/* 一张表管三件事：色块 / 值 / 名字。逐值指定时色块可点，另两种上色
                色块只读——颜色来源归上面那三个选项，别名与来源无关。空名字 = 写值。 */}
            <div className="mgis-render-row mgis-render-row--top">
              <label>值 / 标签</label>
              <div className="mgis-unique-labels">
                {valueEntries.length ? valueEntries.map((entry) => {
                  const custom = !draft.use_file_palette && !draft.colormap
                  const picked = (draft.colors as Record<string, string> | undefined)?.[String(entry.value)]
                  return (
                    <div className="mgis-unique-label" key={entry.value}
                         title={`值 ${entry.value} 在图例上显示的名字`}>
                      {custom ? (
                        <input type="color" value={picked ?? entry.color}
                               onChange={(event) => set('colors', {
                                 ...(draft.colors as Record<string, string>), [String(entry.value)]: event.target.value,
                               })} />
                      ) : (
                        <i style={{ background: entry.color }} />
                      )}
                      <span>{entry.value}</span>
                      <input className="mgis-unique-alias" value={aliases[String(entry.value)] ?? ''}
                             placeholder="别名（可选）"
                             onChange={(event) => {
                               const next = { ...aliases }
                               const text = event.target.value
                               if (text) next[String(entry.value)] = text
                               else delete next[String(entry.value)]
                               patch({ ...draft, labels: next })
                             }} />
                    </div>
                  )
                }) : (
                  <span className="mgis-render-hint">等渲染把取值算出来…</span>
                )}
              </div>
            </div>
          </>
        )}

        {mode === 'classes' && (
          <>
            <div className="mgis-render-row">
              <label htmlFor="mgis-class-method">方法</label>
              <select id="mgis-class-method" value={classMethod} disabled={classBusy}
                      onChange={(event) =>
                        pickClassMethod(event.target.value as typeof classMethod)}>
                {CLASS_METHODS.map((item) => (
                  <option key={item.id} value={item.id}>{item.label}</option>
                ))}
              </select>
              <span className="mgis-render-sep" />
              <label htmlFor="mgis-class-count" className="mgis-render-tight">段数</label>
              <select id="mgis-class-count" value={classCount} disabled={classBusy}
                      onChange={(event) => pickClassCount(Number(event.target.value))}>
                {CLASS_COUNTS.includes(classCount)
                  ? CLASS_COUNTS.map((value) => <option key={value} value={value}>{value}</option>)
                  : [...CLASS_COUNTS, classCount].sort((a, b) => a - b)
                    .map((value) => <option key={value} value={value}>{value}</option>)}
              </select>
              {classBusy && <span className="mgis-render-hint">算断点…</span>}
            </div>

            <div className="mgis-render-row mgis-render-row--top">
              <label htmlFor="mgis-class-ramp">色带</label>
              <RampPicker id="mgis-class-ramp" value={classRamp ?? DEFAULT_RAMP}
                          options={[DEFAULT_RAMP, ...RAMPS]}
                          colorsOf={classRampColors}
                          onChange={pickClassRamp} />
            </div>

            <div className="mgis-render-row mgis-render-row--top">
              <label>分段值</label>
              <textarea rows={2} value={breaks.join(', ')}
                        placeholder="用逗号分隔，必须递增；n 段要 n+1 个值"
                        onChange={(event) => {
                          const next = event.target.value.split(/[,，\s]+/)
                            .filter(Boolean).map(Number)
                          // 断点改了段名也随之重排：旧的别名对不上新的区间了
                          patch({
                            ...draft, breaks: next,
                            labels: next.length >= 2 ? breakLabels(next).map((item) => item.label) : [],
                          })
                        }} />
            </div>
            <div className="mgis-render-row mgis-render-row--top">
              <label>颜色 / 标签</label>
              <div className="mgis-render-colors mgis-render-colors--pairs">
                {Array.from({ length: segmentCount }, (_, index) => {
                  const color = colors[index] ?? CLASS_PALETTE[index % CLASS_PALETTE.length]
                  return (
                  <div className="mgis-class-color" key={index}>
                    <input type="color" value={color}
                           onChange={(event) => {
                             const next = Array.from({ length: segmentCount },
                               (_, slot) => colors[slot] ?? CLASS_PALETTE[slot % CLASS_PALETTE.length])
                             next[index] = event.target.value
                             patch({ ...draft, colors: next })
                           }} />
                    <input className="mgis-class-label" value={labels[index] ?? ''}
                           placeholder={rangeText(index)}
                           title="图例上显示的名字；清空就写区间"
                           onChange={(event) => {
                             const next = Array.from({ length: segmentCount },
                               (_, slot) => labels[slot] ?? '')
                             next[index] = event.target.value
                             patch({ ...draft, labels: next })
                           }} />
                  </div>
                  )
                })}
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
          <input id="mgis-mask" value={maskText} placeholder="1,2,3"
                 title="列出的值当没数据（透明），逗号分隔，不用写等号；留空就不挖。文件自己声明的 nodata 照旧起作用"
                 onChange={(event) => setMaskText(event.target.value)} />
        </div>

        <LegendFields legend={legendDraft} kind={legendKindOf(mode)}
                      preview={expectedLegend ?? previewOf(draft, mode, classes, savedLegend, ramps)}
                      fallbackTitle={serviceName}
                      onChange={setLegendDraft} />
      </div>

      <div className="mgis-render-note">
        nodata 只做等值列表：写 <code>0</code> 或 <code>1,2,3</code>，逗号分隔，不用写等号，留空不挖。
        文件里声明的 nodata 照旧起作用；这里补的是"值合法但其实是空"的那批（比如 0 被画成白色）。
      </div>

      {classError && <div className="mgis-render-error">{classError}</div>}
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
