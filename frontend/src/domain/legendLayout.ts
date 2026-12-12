import type { LegendConfigDto } from '../contract/types'

/** 图例怎么排：`columns` 是"沿排布方向的格数"——横向数排、纵向数列。
 *
 * 三处（真图例、预览、表单）都读这一组函数，别各自解释：
 * - 横向 = 排：先往下数满 N 排，再往右开下一列（CSS grid 的 column-flow）；
 * - 纵向 = 列：一列到底，N 列就是 N 条竖列（row-flow）。
 * 于是「排 2」和「列 2」是两回事：前者两排、后者两列。
 */
export const legendAxis = (config: LegendConfigDto): 'rows' | 'columns' =>
  config.direction === 'vertical' ? 'columns' : 'rows'

export const legendCount = (config: LegendConfigDto): number =>
  Math.min(3, Math.max(1, Math.round(config.columns)))

/** 条目网格占几列：横向要按条目数换算（N 排 → 每列 N 个），纵向就是 N 本身 */
export const legendColumns = (config: LegendConfigDto, itemCount: number): number =>
  legendAxis(config) === 'columns' ? legendCount(config) : Math.max(1, Math.ceil(itemCount / legendCount(config)))
