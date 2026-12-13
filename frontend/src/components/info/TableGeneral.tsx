/** 表 General 页：结构 + 每列摘要。
 *
 * 这一页最重要的不是数字，是那句口径：**表不是地理数据**。
 * 它没有坐标系、没有范围、不进地图；它要变成图上的东西，得走图表（另一条线）。
 * 现在就把这句话放在最上面，省得用户找半天"为什么加不进地图"。
 *
 * 日期列不猜：csv 里的 "2020-01" 是 text，xlsx 自带的 datetime 才叫 datetime。
 */
import type { ColumnSpecDto, TableStateDto } from '../../contract/types'
import { cell, human, when } from './format'
import { Badges, Row, Section } from './parts'

const KIND_LABEL: Record<ColumnSpecDto['kind'], string> = {
  int: '整数', float: '小数', text: '文本', datetime: '时间', bool: '布尔',
}

function span(column: ColumnSpecDto): string {
  const { min, max, mean, kind } = column
  if (min === null && max === null) return '—'
  if (kind === 'int' || kind === 'float') {
    const range = `${min} – ${max}`
    return mean === null ? range : `${range}（均值 ${Math.round(mean * 100) / 100}）`
  }
  // datetime：两个 isoformat 串一起太长，去 T、截到分钟，和属性表里的读法一致
  if (kind === 'datetime') return `${cell(String(min))} → ${cell(String(max))}`
  return '—'
}

export function TableGeneral({ table }: { table: TableStateDto }) {
  return (
    <>
      <Badges items={[
        { text: `${table.rows} 行 × ${table.columns.length} 列`, tone: 'ok' },
        { text: table.format === 'xlsx' ? 'Excel' : 'CSV' },
        ...(table.multi_sheet
          ? [{ text: `${table.sheets.length} 个 sheet（看「${table.sheet ?? ''}」）`, tone: 'warn' as const }]
          : []),
      ]} />

      <div className="mgis-note">
        表不是地理数据：没有坐标系、没有范围，不进地图。要用它，走图表（下一步）。
      </div>

      <Section title="基本信息">
        <div className="mgis-kv mgis-kv--wide">
          <Row label="格式" value={table.format === 'xlsx' ? 'Excel 工作簿' : 'CSV'} />
          <Row label="工作表" value={table.sheet ?? '—'} />
          <Row label="行" value={`${table.rows} 行`} />
          <Row label="列" value={`${table.columns.length} 列`} />
          <Row label="文件" value={`${human(table.size)} · ${when(table.mtime)}`} />
        </div>
      </Section>

      <Section title="列摘要" extra={<em>按整表算，不是抽样</em>}>
        <div className="mgis-table-wrap mgis-table-wrap--modal">
          <table className="mgis-table">
            <thead>
              <tr>
                <th>列</th>
                <th>类型</th>
                <th>缺失</th>
                <th>唯一值</th>
                <th>范围</th>
              </tr>
            </thead>
            <tbody>
              {table.columns.map((column) => (
                <tr key={column.name}>
                  <td title={column.name}>{column.name}</td>
                  <td>{KIND_LABEL[column.kind] ?? column.kind}</td>
                  <td>{column.missing > 0 ? column.missing : '—'}</td>
                  <td title={column.unique === null ? '超过上限，没数完' : undefined}>
                    {column.unique === null ? '很多' : column.unique}
                  </td>
                  <td title={span(column)}>{span(column)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>
    </>
  )
}
