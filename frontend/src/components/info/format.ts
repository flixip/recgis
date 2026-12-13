/** 属性面板里那些"怎么读"的小函数：单位、数字、时间、外接框。
 *
 * 只管格式化，不碰 DOM 也不碰请求——放在这里是为了让两个页签
 * （General / 属性表）用同一套步长，不然一边 2 位小数一边 3 位，对比时容易看错。
 */

export function human(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`
}

export function num(value: number | null | undefined, digits = 2): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  if (Number.isInteger(value)) return String(value)
  if (Math.abs(value) >= 1000) return value.toFixed(0)
  return value.toFixed(digits)
}

export function when(seconds: number): string {
  const date = new Date(seconds * 1000)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
    + ` ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** WGS84 外接框：地图上看到的就是这四个数，按西/南 → 东/北写 */
export function boundsText(bounds: [number, number, number, number] | null): string {
  if (!bounds) return '—'
  const [west, south, east, north] = bounds
  return `${west.toFixed(4)}, ${south.toFixed(4)} → ${east.toFixed(4)}, ${north.toFixed(4)}`
}

export function cell(value: string | number | boolean | null): string {
  if (value === null) return '—'
  if (typeof value === 'boolean') return value ? '是' : '否'
  // 后端把 datetime 序列化成 isoformat（'2020-01-01T00:00:00'）；
  // 表里不涉及时区，把 T 换成空格就够了，别另造一种格式
  if (typeof value === 'string') {
    return value.replace(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/, '$1 $2')
  }
  return String(value)
}
