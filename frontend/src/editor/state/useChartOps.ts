import { useState } from 'react'
import { api } from '../../contract/api'
import type { ChartDto, ChartSlotDto, ChartSpecDto, ServiceDto } from '../../contract/types'
import { CHART_SLOT_LABEL } from '../../domain/chart'

interface Input {
  setCharts: (next: ChartDto[] | ((current: ChartDto[]) => ChartDto[])) => void
  notify: (notice: { kind: 'ok' | 'error'; text: string }) => void
}

/**
 * 图表的增删移 + 「添加图表」浮层。
 *
 * 图也进草稿：attach / detach / 换落点都只改这一份，保存才写盘——
 * 和工作台的层同一个节奏。
 */
export function useChartOps({ setCharts, notify }: Input) {
  /** null = 关着；值是这一张要摆进哪一格（左区/右区/图表区） */
  const [pick, setPick] = useState<ChartSlotDto | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)

  const ops = {
    attach: async (service: string, spec: ChartSpecDto, slot: ChartSlotDto) => {
      const id = Math.random().toString(36).slice(2, 10)
      setCharts((current) => [...current, { id, service, spec, slot }])
    },
    detach: async (id: string) => {
      setCharts((current) => current.filter((chart) => chart.id !== id))
    },
    move: async (id: string, slot: ChartSlotDto) => {
      setCharts((current) => current.map((chart) => (
        chart.id === id ? { ...chart, slot } : chart)))
    },
  }

  /** 从图上数据里的表里挑一个，按服务端建议的画法生成一张图表，落点是打开这层的那一格 */
  const add = async (service: ServiceDto, slot: ChartSlotDto) => {
    if (!service.path) return
    setBusyId(service.id)
    try {
      const suggestion = await api.tableSuggest(service.path)
      if (!suggestion.by) {
        notify({ kind: 'error', text: `「${service.name}」没有能当维度的列，去「可视化」里挑` })
        return
      }
      await ops.attach(service.id, {
        by: suggestion.by, measure: suggestion.measure, agg: suggestion.agg,
        series_by: null, kind: suggestion.kind, limit: suggestion.limit, title: '',
        aspect: 4 / 3,
      }, slot)
      setPick(null)
      notify({ kind: 'ok', text: `已把「${service.name}」的图表摆进${CHART_SLOT_LABEL[slot]}` })
    } catch (error) {
      notify({ kind: 'error', text: error instanceof Error ? error.message : '添加图表失败' })
    } finally {
      setBusyId(null)
    }
  }

  return { pick, setPick, busyId, ops, add }
}