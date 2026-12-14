import { useCallback, useEffect, useState } from 'react'

/** 顶部条：成功说一声，失败说清楚；5 秒没人碰就自己收。 */
export type Notice = { kind: 'ok' | 'error'; text: string } | null

export function useNotice(): {
  notice: Notice
  notify: (notice: Notice) => void
  clear: () => void
} {
  const [notice, setNotice] = useState<Notice>(null)
  const notify = useCallback((next: Notice) => setNotice(next), [])
  const clear = useCallback(() => setNotice(null), [])

  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(null), 5000)
    return () => window.clearTimeout(timer)
  }, [notice])

  return { notice, notify, clear }
}
