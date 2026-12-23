/** GEE 会话状态轮询：GEE 初始化在后台线程跑，前端按会话状态决定是否继续轮询。
 *
 * 开始页、发布弹窗、下载弹窗共用这一套，避免三处各写一份 timer / 清理逻辑。
 * 轮询只由 `session.state === 'initializing'` 驱动；初始化完成后自动停。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '../contract/api'
import type { GeeSessionDto } from '../contract/types'

export interface GeeSessionPollOptions {
  /** 初始化中轮询间隔（ms），默认 1000 */
  intervalMs?: number
  /** 是否在挂载 / 启用时读取一次；关闭时保留已启动的轮询（开始页离开 GEE 页也继续） */
  enabled?: boolean
  /** 轮询从 initializing 落到终态时回调（初次读取不触发） */
  onSettled?: (session: GeeSessionDto) => void
}

export interface GeeSessionPoll {
  session: GeeSessionDto | null
  /** 首次读取 / 手动重试期间为 true */
  busy: boolean
  /** 读取失败信息；成功读取或外部 update 后清空 */
  error: string | null
  /** 弹窗初次打开 / 重试：置 busy 并重新读取会话状态 */
  reload: () => void
  /** 静默刷新（不打断当前界面；失败保留原状态），返回后自动续上初始化轮询 */
  refresh: () => Promise<void>
  /** 外部写入会话（启动初始化 / 授权后更新）；若为 initializing 会自动开始轮询 */
  update: (next: GeeSessionDto | null) => void
}

export function useGeeSessionPoll(options: GeeSessionPollOptions = {}): GeeSessionPoll {
  const { intervalMs = 1000, enabled = true, onSettled } = options
  const [session, setSession] = useState<GeeSessionDto | null>(null)
  const [busy, setBusy] = useState(enabled)
  const [error, setError] = useState<string | null>(null)
  const [reloadTick, setReloadTick] = useState(0)
  const onSettledRef = useRef(onSettled)

  useEffect(() => {
    onSettledRef.current = onSettled
  }, [onSettled])

  /* 挂载 / 重试 / 首次进入开始页 GEE 栏时读取一次；之后是否轮询看 session.state */
  useEffect(() => {
    if (!enabled) return
    let stopped = false
    setBusy(true)
    setError(null)
    api.geeSessionStatus()
      .then((next) => {
        if (stopped) return
        setSession(next)
        setBusy(false)
      })
      .catch((err: Error) => {
        if (stopped) return
        setBusy(false)
        setError(err.message || '读取 GEE 会话状态失败')
      })
    return () => { stopped = true }
  }, [enabled, reloadTick])

  /* 初始化中：按间隔轮询直到 ready / error；失败则停下，等手动重试或刷新 */
  useEffect(() => {
    if (session?.state !== 'initializing' || busy || error) return
    let stopped = false
    let timer = 0
    const tick = () => {
      timer = window.setTimeout(() => {
        api.geeSessionStatus()
          .then((next) => {
            if (stopped) return
            setSession(next)
            if (next.state === 'initializing') tick()
            else onSettledRef.current?.(next)
          })
          .catch((err: Error) => {
            if (stopped) return
            setError(err.message || '查询 GEE 会话状态失败')
          })
      }, intervalMs)
    }
    tick()
    return () => {
      stopped = true
      window.clearTimeout(timer)
    }
  }, [session?.state, busy, error, intervalMs])

  const reload = useCallback(() => setReloadTick((n) => n + 1), [])

  const refresh = useCallback(async () => {
    try {
      const next = await api.geeSessionStatus()
      setSession(next)
      setError(null)
    } catch {
      /* 会话状态偶尔读不到时保留原样，不打断凭据页 / 弹窗 */
    }
  }, [])

  const update = useCallback((next: GeeSessionDto | null) => {
    setSession(next)
    setBusy(false)
    setError(null)
  }, [])

  return { session, busy, error, reload, refresh, update }
}