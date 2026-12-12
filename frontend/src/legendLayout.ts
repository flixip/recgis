import type { LegendConfigDto } from './types'

/** 图例最终排几列：纵向恒等于一列；横向至少两列。
 *
 * 为什么横向不许 1 列：横向一列和纵向长得一模一样，那个档位没有意义，切过去
 * 看起来就是"点了没反应"。三处（真图例、预览、表单）都读这一个函数，别各自解释。
 */
export const legendColumns = (config: LegendConfigDto): number =>
  config.direction === 'vertical' ? 1 : Math.max(2, Math.min(3, config.columns))
