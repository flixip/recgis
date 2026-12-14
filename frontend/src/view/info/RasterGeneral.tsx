/** 栅格 General 页：能不能画（CogState）+ 画的是什么（网格/统计/取值分布）。
 *
 * 栅格没有属性表这个概念，所以整个对话框只有这一页——不要为了"对称"
 * 给它造一个空表。
 */
import type { CogStateDto, RasterInfoDto } from '../../contract/types'
import { boundsText, human, num, when } from './format'
import { Badges, Row, Section } from './parts'

export function RasterGeneral({ raster, state }: {
  raster: RasterInfoDto
  state: CogStateDto | null
}) {
  const sampled = raster.sample_factor > 1

  return (
    <>
      <Badges items={[
        // 没有 state 就是"不是从真源进来的"（服务详情）：概览齐不齐已经在发布时
        // 判过了，这里再标一个"缺概览"只会误导
        ...(state ? [{ text: state.ready ? '可入图' : '缺概览', tone: state.ready ? 'ok' as const : 'warn' as const }] : []),
        { text: raster.is_cog ? 'COG' : '非 COG' },
        { text: raster.driver ?? '未知驱动' },
        ...(raster.palette ? [{ text: '调色板' }] : []),
      ]} />
      {state?.advice && <div className="mgis-advice">{state.advice}</div>}

      <Section title="基本信息">
        <div className="mgis-kv mgis-kv--wide">
          <Row label="尺寸" value={`${raster.shape[1]} × ${raster.shape[0]}`} />
          <Row label="波段" value={`${raster.bands} · ${raster.dtypes.join(' / ')}`} />
          <Row label="坐标系" value={raster.crs ?? '未标注'} />
          <Row label="内部分辨率"
               value={`${num(raster.res[0], 6)} × ${num(raster.res[1], 6)}`
                 + ` ${raster.res_unit === 'degree' ? '°' : 'm'}`} />
          <Row label="值域标记" value={raster.nodata === null ? '无 nodata' : String(raster.nodata)} />
          <Row label="WGS84 范围" value={boundsText(raster.bounds_wgs84)} />
          <Row label="结构"
               value={`${raster.tiled
                 ? `分块 ${raster.block_size?.[1] ?? '?'}×${raster.block_size?.[0] ?? '?'}`
                 : '条带'}${raster.compression ? ` · ${raster.compression}` : ''}`
                 + `${raster.layout ? ` · ${raster.layout}` : ''}`} />
          <Row label="概览" value={raster.ovrs.length > 0 ? raster.ovrs.join(' / ') : '无'} />
          <Row label="文件" value={`${human(raster.size)} · ${when(raster.mtime)}`} />
        </div>
      </Section>

      <Section title="统计" extra={<em>{sampled ? `1/${raster.sample_factor} 抽样` : '全图'}</em>}>
        <div className="mgis-table-wrap">
          <table className="mgis-stats">
            <thead>
              <tr>
                <th>波段</th><th>最小</th><th>最大</th><th>均值</th><th>标准差</th>
                <th>P2</th><th>P50</th><th>P98</th><th>唯一值</th><th>有效</th>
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
                  <td>{num(stat.p50)}</td>
                  <td>{num(stat.p98)}</td>
                  <td>{stat.unique === null ? '—' : stat.unique.toLocaleString()}</td>
                  <td>{stat.valid_percent === null ? '—' : `${stat.valid_percent}%`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="mgis-note">
          {raster.sample_pixels.toLocaleString()} 个抽样像元参与统计，nodata 已剔除；
          「有效」= 有效像元占全图比例
        </div>
      </Section>

      {raster.classes.length > 0 && (
        <Section title="取值分布" extra={<em>{raster.classes.length} 类</em>}>
          <div className="mgis-classes mgis-classes--wide">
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
  )
}
