import type { ChartSlotDto } from '../contract/types'

/** 三个落点在界面上的叫法（和分享页控件、图上数据窗格同一套） */
export const CHART_SLOT_LABEL: Record<ChartSlotDto, string> = {
  left: '左侧展示区', right: '右侧展示区', dock: '图表区',
}