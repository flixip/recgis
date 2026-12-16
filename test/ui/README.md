# UI e2e（旧剧本已归档）

`legacy/` 下是旧工作台时期的 Playwright 剧本，当时界面还有：

- 界面偏好弹窗（`.mgis-prefs`）与角位队列（`.mgis-corner--*`）
- 服务级图例显隐勾选（`#mgis-legend-visible`）
- 工作台左右展示区（showcase）与旧图层/目录形态

这些结构在「展示区归分享页、图上数据窗格、图例按层显隐」等改造后已经不存在；
旧剧本还会在 `fresh` 夹具里清空真实 `.minigis` 注册表，因此默认不收集、不执行。

当前 UI 以用户手测为验收标准；需要回归时优先按当前 DOM 新写剧本，放进 `test/ui/` 根目录
（用 `pytest -m e2e` 显式运行，且务必先备份 `.minigis`）。旧脚本只作历史参考。