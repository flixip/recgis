/** 矢量 General 页：基本信息 + 点/线/面构成 + 字段清单。
 *
 * 属性表不在这里——它是另一页，而且是唯一"按页读"的页，
 * 放进 General 会把一次轻量查看变成一次翻表。
 */
import type { VectorInfoDto } from '../../contract/types'
import { boundsText, human, when } from './format'
import { Badges, Row, Section } from './parts'

export function VectorGeneral({ vector }: { vector: VectorInfoDto }) {
  const counts = vector.counts

  return (
    <>
      <Badges items={[
        { text: `${vector.features} 个要素`, tone: 'ok' },
        { text: vector.geometry ?? '未知几何' },
        { text: vector.crs ?? '无坐标系' },
        ...(vector.multi_layer
          ? [{ text: `${vector.layers.length} 层（只看这层）`, tone: 'warn' as const }]
          : []),
      ]} />

      <Section title="基本信息">
        <div className="mgis-kv mgis-kv--wide">
          <Row label="驱动" value={vector.driver ?? '未知'} />
          <Row label="图层" value={vector.layer ?? '—'} />
          <Row label="坐标系" value={vector.crs ?? '未标注'} />
          <Row label="WGS84 范围" value={boundsText(vector.bounds_wgs84)} />
          <Row label="要素" value={`${vector.features} 个`} />
          <Row label="文件" value={`${human(vector.size)} · ${when(vector.mtime)}`} />
        </div>
      </Section>

      <Section title="几何构成" extra={
        counts.truncated ? <em>只数了前 {counts.scanned} 个</em> : undefined
      }>
        <div className="mgis-geom">
          <span><b>{counts.polygon}</b>面</span>
          <span><b>{counts.line}</b>线</span>
          <span><b>{counts.point}</b>点</span>
          {counts.other > 0 && <span><b>{counts.other}</b>其它</span>}
        </div>
      </Section>

      <Section title="字段" extra={<em>{vector.fields.length} 个</em>}>
        {vector.fields.length > 0 ? (
          <div className="mgis-field-chips">
            {vector.fields.map((field) => (
              <span className="mgis-field-chip" key={field.name} title={`${field.name} · ${field.dtype}`}>
                <b>{field.name}</b>
                <em>{field.kind}</em>
              </span>
            ))}
          </div>
        ) : (
          <div className="mgis-muted">这份数据没有属性字段</div>
        )}
      </Section>
    </>
  )
}
