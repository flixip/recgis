/** 明暗两套主题：只切 <html data-theme>，颜色全在 styles.css 的变量里。
 *
 * 开始页和工作台是两张入口，但共用这一份用户偏好（localStorage），
 * 所以放在 entries / editor 之外，谁都能引，不把编辑层拖进开始页。
 *
 * 默认给暗色——这套东西是长时间盯着影像看的工具，白底刺眼；
 * 用户按过开关就记在 localStorage，之后按他自己的来。
 */
export type Theme = 'light' | 'dark'

const KEY = 'minigis-theme'

export function initialTheme(): Theme {
  try {
    const saved = localStorage.getItem(KEY)
    if (saved === 'light' || saved === 'dark') return saved
  } catch {
    /* 隐私模式下 localStorage 会炸，按默认走 */
  }
  return 'dark'
}

export function applyTheme(theme: Theme): void {
  document.documentElement.dataset.theme = theme
  try {
    localStorage.setItem(KEY, theme)
  } catch {
    /* 记不住就记不住，这一屏照样是用户选的那套 */
  }
}