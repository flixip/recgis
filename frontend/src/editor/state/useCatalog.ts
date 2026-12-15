import { useCallback, useEffect, useState } from 'react'
import { api } from '../../contract/api'
import type { ServiceDto, ViewDto } from '../../contract/types'
import type { Notice } from './notice'

/**
 * 目录与服务的读取面：roots / view / services 三个真源 + 两个刷新。
 *
 * 只读不写：发布、删除这些动作在 App 里串（它们要顺带动图层和提示条），
 * 这里提供「重读一遍」给它们收尾。
 */
export function useCatalog(notify: (notice: Notice) => void) {
  const [roots, setRoots] = useState<string[]>([])
  /** 默认目录：工具输出默认落这儿，服务端启动时挂成第一个根。目录里单独列一条 */
  const [space, setSpace] = useState('')
  const [view, setView] = useState<ViewDto | null>(null)
  const [services, setServices] = useState<ServiceDto[]>([])

  const refresh = useCallback(async () => {
    const next = await api.view()
    setView(next)
    setRoots(next.roots)
  }, [])

  /** 服务列表是另一个真源（落盘），刷新页面/发布之后都要重读 */
  const refreshServices = useCallback(async () => {
    setServices((await api.services()).services)
  }, [])

  useEffect(() => {
    api.catalog()
      .then(({ roots: known }) => {
        setRoots(known)
        if (known.length > 0) return refresh()
      })
      .catch((error: Error) =>
        notify({ kind: 'error', text: `连不上服务：${error.message}` }))
    refreshServices().catch((error: Error) =>
      notify({ kind: 'error', text: `读服务列表失败：${error.message}` }))
    api.space()
      .then((next) => setSpace(next.path))
      .catch(() => {
        // 读不到默认空间就只少那一条：连接文件夹照常
      })
    // 初次加载只跑一次：notify / refresh 都是稳定引用
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return { roots, space, view, services, setServices, refresh, refreshServices }
}
