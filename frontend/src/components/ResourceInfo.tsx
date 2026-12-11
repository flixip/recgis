/** 属性面板：选中的文件"到底长什么样"。
 *
 * 与入图资格（CogState）分开说：上面一行是"能不能画"，下面是"画的是什么"。
 * 栅格给网格/结构 + 每波段抽样统计 + 取值分布；矢量给基本信息 + 点/线/面构成
 * + 属性表（矢量才有属性表，栅格没有这个概念）。
 *
 * 统计口径必须写在界面上：服务端给的是抽样（sample_factor / sample_pixels），
 * 不标清楚，用户会把 mean/std 当全量真值用。
 */
import type { ReactNode } from 'react'
import type {
  CogStateDto, RasterInfoDto, ResourceDto, TableDto, VectorInfoDto,
} from '../types'

interface Props {
  resource: ResourceDto
  raster: RasterInfoDto | null
  vector: VectorInfoDto | null
  table: TableDto | null
  tableBusy: boolean
  state: CogStateDto | null
  loading: boolean
  busy: string | null
  onAdd: () => void
  onConvert: (mode: 'auto' | 'external' | 'internal' | 'cog') => void
  onDelete: () => void
  onPage: (offset: number) => void
}

function human(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`
}

function num(value: number | null | undefined, digits = 2): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  if (Number.isInteger(value)) return String(value)
  if (Math.abs(value) >= 1000) return value.toFixed(0)
  return value.toFixed(digits)
}

function when(seconds: number): string {
  const date = new Date(seconds * 1000)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** WGS84 外接框：地图上看到的就是这四个数，按西/南 → 东/北写 */
function boundsText(bounds: [number, number, number, number] | null): string {
  if (!bounds) return '—'
  const [west, south, east, north] = bounds
  return `${west.toFixed(4)}, ${south.toFixed(4)} → ${east.toFixed(4)}, ${north.toFixed(4)}`
}

function cell(value: string | number | boolean | null): string {
  if (value === null) return '—'
  if (typeof value === 'boolean') return value ? '是' : '否'
  return String(value)
}

function Row({ label, value, title }: { label: string; value: ReactNode; title?: string }) {
  return (
    <div className="mgis-kv-row">
      <span>{label}</span>
      <b title={title}>{value}</b>
    </div>
  )
}

function Section({ title, extra, children }: {
  title: string; extra?: ReactNode; children: ReactNode
}) {
  return (
    <section className="mgis-sec">
      <div className="mgis-sec-head"><span>{title}</span>{extra}</div>
      {children}
    </section>
  )
}

export function ResourceInfo(props: Props) {
  const { resource, raster, vector, table, tableBusy, state, loading, busy } = props

  const matching = raster ?? vector
  const changed = matching?.path === resource.path

  return (
    <section className="mgis-card">
      <div className="mgis-card-title" title={resource.path}>{resource.name}</div>

      {loading && <div className="mgis-muted">读取属性…</div>}

      {raster && changed && (
        <>
          <div className="mgis-badges">
            <span className={`mgis-badge${state?.ready ? ' ok' : ' warn'}`}>
              {state?.ready ? '可入图' : '缺概览'}
            </span>
            <span className="mgis-badge">{raster.is_cog ? 'COG' : '非 COG'}</span>
            <span className="mgis-badge">{raster.driver ?? '未知驱动'}</span>
            {raster.palette && <span className="mgis-badge">调色板</span>}
          </div>
          {state?.advice && <div className="mgis-advice">{state.advice}</div>}

          <Section title="基本信息">
            <div className="mgis-kv">
              <Row label="尺寸" value={`${raster.shape[1]} × ${raster.shape[0]}`} />
              <Row label="波段" value={`${raster.bands} · ${raster.dtypes.join(' / ')}`} />
              <Row label="坐标系" value={raster.crs ?? '未标注'} />
              <Row label="分辨率"
                   value={`${num(raster.res[0], 6)} × ${num(raster.res[1], 6)} ${raster.res_unit === 'degree' ? '°' : 'm'}`} />
              <Row label="值域标记" value={raster.nodata === null ? '无 nodata' : String(raster.nodata)} />
              <Row label="WGS84 范围" value={boundsText(raster.bounds_wgs84)} />
              <Row label="结构"
                   value={`${raster.tiled
                     ? `分块 ${raster.block_size?.[1] ?? '?'}×${raster.block_size?.[0] ?? '?'}`
                     : '条带'}${raster.compression ? ` · ${raster.compression}` : ''}${raster.layout ? ` · ${raster.layout}` : ''}`} />
              <Row label="概览" value={raster.ovrs.length > 0 ? raster.ovrs.join(' / ') : '无'} />
              <Row label="文件" value={`${human(raster.size)} · ${when(raster.mtime)}`} />
            </div>
          </Section>

          <Section title="统计" extra={
            <em>{raster.sample_factor > 1
              ? `1/${raster.sample_factor} 抽样`
              : '全图'}</em>
          }>
            <div className="mgis-table-wrap">
              <table className="mgis-stats">
                <thead>
                  <tr>
                    <th>波段</th><th>最小</th><th>最大</th><th>均值</th><th>标准差</th>
                    <th>P2</th><th>P98</th><th>有效</th>
                  </tr>
                </thead>
                <tbody>
                  {raster.stats.map((stat) => (
                    <tr key={stat.band}>
                      <td>{stat.band}</td>
                      <td>{num(stat.min)}</td>
                      <td>{num(stat.max)}</td>
                      <td>{num(stat.mean)}</td>
                      <td>{num(stat.std)}</td>
                      <td>{num(stat.p2)}</td>
                      <td>{num(stat.p98)}</td>
                      <td>{stat.valid_percent === null ? '—' : `${stat.valid_percent}%`}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="mgis-note">
              {raster.sample_pixels.toLocaleString()} 个抽样像元参与统计，nodata 已剔除
            </div>
          </Section>

          {raster.classes.length > 0 && (
            <Section title="取值分布" extra={<em>{raster.classes.length} 类</em>}>
              <div className="mgis-classes">
                {raster.classes.map((bucket) => (
                  <div className="mgis-class" key={bucket.value}>
                    <i style={{ background: bucket.color ?? 'var(--mgis-line-strong)' }} />
                    <span className="mgis-class-value">{bucket.value}</span>
                    <span className="mgis-class-percent">{bucket.percent}%</span>
                    <span className="mgis-class-count">{bucket.count.toLocaleString()}</span>
                  </div>
                ))}
              </div>
            </Section>
          )}
        </>
      )}

      {vector && changed && (
        <>
          <div className="mgis-badges">
            <span className="mgis-badge ok">{vector.features} 个要素</span>
            <span className="mgis-badge">{vector.geometry ?? '未知几何'}</span>
            <span className="mgis-badge">{vector.crs ?? '无坐标系'}</span>
            {vector.multi_layer && (
              <span className="mgis-badge warn">{vector.layers.length} 层（只看这层）</span>
            )}
          </div>

          <Section title="基本信息">
            <div className="mgis-kv">
              <Row label="驱动" value={vector.driver ?? '未知'} />
              <Row label="图层" value={vector.layer ?? '—'} />
              <Row label="坐标系" value={vector.crs ?? '未标注'} />
              <Row label="WGS84 范围" value={boundsText(vector.bounds_wgs84)} />
              <Row label="字段" value={`${vector.fields.length} 个`} />
              <Row label="文件" value={`${human(vector.size)} · ${when(vector.mtime)}`} />
            </div>
          </Section>

          <Section title="几何构成" extra={
            vector.counts.truncated ? <em>只数了前 {vector.counts.scanned}</em> : undefined
          }>
            <div className="mgis-geom">
              <span><b>{vector.counts.polygon}</b>面</span>
              <span><b>{vector.counts.line}</b>线</span>
              <span><b>{vector.counts.point}</b>点</span>
              {vector.counts.other > 0 && <span><b>{vector.counts.other}</b>其它</span>}
            </div>
          </Section>

          <Section title="属性表" extra={table ? <em>{table.total} 行</em> : undefined}>
            {table && table.columns.length > 0 ? (
              <>
                <div className="mgis-table-wrap mgis-table-wrap--tall">
                  <table className="mgis-table">
                    <thead>
                      <tr>
                        {table.columns.map((column) => (
                          <th key={column.name} title={`${column.name} · ${column.dtype}`}>
                            {column.name}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {table.rows.map((row, index) => (
                        <tr key={table.offset + index}>
                          {row.map((value, column) => (
                            <td key={column} title={cell(value)}>{cell(value)}</td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="mgis-pager">
                  <button className="mgis-btn mgis-btn-sm"
                          disabled={tableBusy || table.offset === 0}
                          onClick={() => props.onPage(Math.max(0, table.offset - table.limit))}>
                    上一页
                  </button>
                  <span>
                    {table.rows.length > 0 ? `${table.offset + 1}–${table.offset + table.rows.length}` : '0'}
                    {' / '}{table.total}
                  </span>
                  <button className="mgis-btn mgis-btn-sm"
                          disabled={tableBusy || !table.truncated}
                          onClick={() => props.onPage(table.offset + table.limit)}>
                    下一页
                  </button>
                </div>
              </>
            ) : (
              <div className="mgis-muted">{table ? '这份数据没有属性字段' : '读取中…'}</div>
            )}
          </Section>

          <div className="mgis-fields" title={vector.fields.map((field) => `${field.name}:${field.dtype}`).join(' / ')}>
            {vector.fields.slice(0, 6).map((field) => `${field.name}:${field.kind}`).join(' · ')}
            {vector.fields.length > 6 && ` …+${vector.fields.length - 6}`}
          </div>
        </>
      )}

      <div className="mgis-actions">
        <button className="mgis-btn mgis-btn-primary"
                disabled={busy === 'add'}
                onClick={props.onAdd}>
          加入地图
        </button>
        {resource.kind === 'raster' && (
          <>
            <button className="mgis-btn" disabled={!state || busy === 'convert'}
                    title="内部优先：已有内嵌就继续内嵌，否则外挂"
                    onClick={() => props.onConvert('auto')}>
              补概览
            </button>
            <button className="mgis-btn" disabled={!state || busy === 'convert'}
                    onClick={() => props.onConvert('cog')}>
              转 COG
            </button>
          </>
        )}
        <button className="mgis-btn mgis-btn-danger" disabled={busy === 'delete'}
                onClick={props.onDelete}>
          删除
        </button>
      </div>
    </section>
  )
}
