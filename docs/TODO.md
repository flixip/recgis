# 路线 TODO

更新时间：2026-12-22

主线：以 v1 可发布状态为起点，先对外改名 `recgis`，再引入 GEE 影像数据源，最后接入 myprd 的网格 / 数据集 / 训练能力。主包保持轻量，重依赖可选、隔离。

## 一期：改名 `recgis`（只改外包装，暂不重新发包）

范围：只改对外产品名与可见品牌；内部 `minigis` 标识保持不动，避免数据迁移和连锁修改。

- [x] 对外包名 / 产品名改为 `recgis`：`productName`、`desktop/package.json`、`frontend/package.json`、Cargo 包名
- [x] 可见品牌与页面标题改为 `recgis`：开始页、工作台侧栏、分享页、插件页、HTML title
- [x] 安装脚本切到 `recgis`：默认安装目录 `Program Files\recgis`、快捷方式、卸载项、输出 `release/recgis_1.0.0_x64-setup.exe`
- [x] 桌面窗口标题与后端启动失败页文案改为 `recgis`
- [x] 浏览器调试确认：开始页 / 工作台已实测标题与品牌为 `recgis`；分享页 / 插件页标题与品牌已随前端构建更新（待有分享 token 时顺手复看）
- [ ] 下次需要发包时再执行完整桌面打包（前端构建 + PyInstaller 冻结 + cargo release + NSIS）；本期不重新发包

内部保持 `minigis` 不动的部分：

- Python 包 `minigis/`、import、CLI `mgis`、API 路由与 `/api/minigis/...`
- `.minigis/` 数据目录、桌面 `%APPDATA%\minigis`（含 `MINIGIS_HOME` / `MINIGIS_PORT` / `MINIGIS_TILES_PORT`）
- 冻结后端名 `minigis-backend.exe` 及 `packaging/minigis-backend.spec`
- Tauri identifier `com.minigis.desktop`、CSS 前缀 `.mgis-`、localStorage / prefs key、事件名 `minigis:viewer`

## 二期：接入 GEE（先讨论怎么引入、引入什么能力）

方向：作为可选影像数据源层接入，服务「影像查询 → 查看 → 下载」，不侵入现有 catalog / 渲染主链路。

- [ ] 先讨论并定方案：首版具体引入哪些能力（AOI / 时间 / 云量筛选、结果预览、按 AOI 下载裁切为 COG）
- [ ] 定接入形态：独立 provider 适配层；`ee` / 认证依赖是放可选环境还是独立进程；代理与网络配置
- [ ] 查询结果列表与缩略图/地图预览
- [ ] 异步导出任务：进度、取消、失败重试、配额/限流提示
- [ ] 下载产物落入本地 catalog，复用现有渲染、镶嵌与分享链路
- [ ] 明确不把远程 GEE 瓦片直接接入 3D 低缩放热路径

## 三期：接入 myprd（网格 / 数据集 / 训练）

方向：补齐生成网格、生成数据集、生成训练能力；myprd 作为安装时可选依赖，不默认塞进主包。

- [ ] 安装 / 下载时可选是否安装 torch 相关依赖（默认不装，保持主安装包轻量）
- [ ] 环境隔离：torch / myprd 放独立可选环境或独立子进程，避免污染主后端依赖
- [ ] 可尝试读取用户已有环境（如 conda / venv / 已有 torch），优先复用，缺失时再引导安装可选依赖
- [ ] 生成网格：规则格网 / 采样格网 / 瓦片索引
- [ ] 生成数据集：栅格/矢量裁剪 chips、掩膜、labels、manifest，产物可回 catalog 预览
- [ ] 生成训练：通过 myprd 桥接或外部 trainer 调用，补齐任务进度与产物管理；是否内置训练界面待讨论