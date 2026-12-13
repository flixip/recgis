/** 属性表页：一次只读一页，翻页只换数据不动选中。
 *
 * 前端不做切片——服务端已经按 offset/limit 分页；
 * 前端再切一次等于把整份数据 load 进内存，大文件必炸。
 *
 * 吃的是"一页"的最小形状：矢量属性表（/api/vector/table，列带 dtype）
 * 与表资源（/api/table/page，列带 kind）都能喂进来，这里只用到名字。
 */
import { cell } from './format'

export interface PageColumn {
  name: string
  dtype?: string
}

/** 一页表格的最小契约：两种端点共用这一个（字段名由后端对齐，见 model.py） */
export interface PageLike {
  columns: PageColumn[]
  rows: (string | number | boolean | null)[][]
  offset: number
  limit: number
  total: number
  truncated: boolean
}

interface Props {
  table: PageLike | null
  busy: boolean
  onPage: (offset: number) => void
}

export function AttributeTab({ table, busy, onPage }: Props) {
  if (!table) return <div className="mgis-muted">读取中…</div>
  if (table.columns.length === 0) return <div className="mgis-muted">这份数据没有属性字段</div>

  const first = table.rows.length > 0 ? table.offset + 1 : 0
  const last = table.offset + table.rows.length

  return (
    <div className="mgis-attr">
      <div className="mgis-table-wrap mgis-table-wrap--modal">
        <table className="mgis-table">
          <thead>
            <tr>
              {table.columns.map((column) => (
                <th key={column.name} title={column.dtype ? `${column.name} · ${column.dtype}` : column.name}>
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
                disabled={busy || table.offset === 0}
                onClick={() => onPage(Math.max(0, table.offset - table.limit))}>
          上一页
        </button>
        <span>{first}–{last} / {table.total}</span>
        <button className="mgis-btn mgis-btn-sm"
                disabled={busy || !table.truncated}
                onClick={() => onPage(table.offset + table.limit)}>
          下一页
        </button>
      </div>

      <div className="mgis-note">
        每页 {table.limit} 行，按页向服务端要；表格不落盘、不进内存
      </div>    </div>
  )
}
