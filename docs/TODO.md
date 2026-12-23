# 路线 TODO

更新时间：2026-12-24

主线：以 v1 可发布状态为起点，先对外改名 `recgis`，再引入 GEE 影像数据源，最后接入 myprd 的网格 / 数据集 / 训练能力。主包保持轻量，重依赖可选、隔离。

## 一期：改名 `recgis`（外包装已切换，安装包另行构建）

范围：只改对外产品名与可见品牌；内部 `minigis` 标识保持不动，避免数据迁移和连锁修改。

- [x] 对外包名 / 产品名改为 `recgis`：`productName`、`desktop/package.json`、`frontend/package.json`、Cargo 包名
- [x] 可见品牌与页面标题改为 `recgis`：开始页、工作台侧栏、分享页、插件页、HTML title
- [x] 安装脚本切到 `recgis`：默认安装目录 `Program Files\recgis`、快捷方式、卸载项、输出 `release/recgis_1.0.0_x64-setup.exe`
- [x] 桌面窗口标题与后端启动失败页文案改为 `recgis`
- [x] 浏览器调试确认：开始页 / 工作台已实测标题与品牌为 `recgis`；分享页 / 插件页标题与品牌已随前端构建更新（待有分享 token 时顺手复看）
- [x] 完成一次完整桌面打包（前端构建 + PyInstaller 冻结 + cargo release + NSIS），输出 `release/recgis_1.0.0_x64-setup.exe`；后端冻结新增 GEE 依赖（earthengine-api / geedim / aiohttp / fsspec 等），桌面启动窗口改为按显示器工作区与缩放比取约 3:2、四周留边并居中

内部保持 `minigis` 不动的部分：

- Python 包 `minigis/`、import、CLI `mgis`、API 路由与 `/api/minigis/...`
- `.minigis/` 数据目录、桌面 `%APPDATA%\minigis`（含 `MINIGIS_HOME` / `MINIGIS_PORT` / `MINIGIS_TILES_PORT`）
- 冻结后端名 `minigis-backend.exe` 及 `packaging/minigis-backend.spec`
- Tauri identifier `com.minigis.desktop`、CSS 前缀 `.mgis-`、localStorage / prefs key、事件名 `minigis:viewer`

## 二期：接入 GEE（先讨论怎么引入、引入什么能力）

方向：作为可选影像数据源层接入，服务「影像查询 → 查看 → 下载」，不侵入现有 catalog / 渲染主链路。

- [x] GEE 凭证入口（2026-12-22）：开始页左栏底部仿 Word 加「GEE 凭证」；进入先转圈检查 `earthengine.googleapis.com` 连通性（识别标准代理环境变量 / Windows 系统代理），再按通用路径读取凭据并只展示遮蔽摘要
- [x] 凭证获取：主后端不 import `ee`，用标准库实现官方 localhost + PKCE 浏览器授权，写入 `~/.config/earthengine/credentials`；缺失凭据时提供「启动凭证获取」，支持取消与状态轮询（真实浏览器授权已走通，本机凭据文件已更新为授权写入格式）
- [x] 项目 ID 手填与修改：OAuth 只返回令牌、不返回项目；凭据页显示项目来源，无项目时提示并展开输入框，支持项目编号或粘贴 `projects/xxx`（保存时规范化为裸 ID），写入 Earth Engine 配置文件 `project` 字段；手填项目优先于 ADC 的 `quota_project_id` 与环境变量，重新授权时保留已有 `project`（`POST /api/gee/project`，前端已实测）
- [x] 引擎会话（2026-12-22）：`minigis/gee/session.py` 封装延迟导入 `ee` 并调用 `ee.Initialize(project=...)`，后台线程异步初始化并把会话保留在当前后端进程内（`GET /api/gee/session`、`POST /api/gee/session/init`），供后续 GEE 工具通过 `require_ee()` 复用；项目 ID 或凭据更新时自动失效；`ee` 冷导入时避开 `packages_distributions()` 全量扫描，显式使用系统代理，错误信息脱敏（真实凭据走通初始化与 `ee.Number(1).add(2).getInfo()`）
- [x] GEE 凭证页检查缓存与图标（2026-12-22）：GEE 页只在首次进入且无缓存时自动检查连通性与凭据，结果存 `sessionStorage`，切页 / 刷新 / 再次进入不重复检查，仅「重新检查」主动更新并刷新会话状态；左栏「新建」图标改为地图 SVG
- [x] GEE 数据集索引（2026-12-22）：调研确认 geemap 的 `search_ee_data` 每次联网请求官方与社区两份 GitHub 目录且无缓存，因此不 import geemap；`minigis/gee/dataset_index.py` 手动下载同源目录并归一化过滤（去 folder / bigquery_table，feature_collection 归 table），原子写入 `<MINIGIS_HOME>/gee/datasets.json`（实测 5,282 条、约 4.26 MB），更新失败保留旧索引；`GET /api/gee/dataset-index`、`POST /api/gee/dataset-index/download`；开始页「GEE 凭证」新增「GEE 数据集索引」区块，进入自动查本地、缺索引手动下载 / 更新
- [x] 离线数据集检索（2026-12-22）：`GET /api/gee/dataset-index/search?q=&type=&limit=` 只读本地索引，字段加权 + 多词 + 短语 + 中文意图同义词 + 推荐预设，返回类型 / 来源 / 匹配理由；工作台「数据」页签新增 GEE「检索」按钮，`GeeDatasetDialog` 在缺索引时提示回开始页的「GEE 凭证」下载（支持 `/?pane=gee` 直达），有索引时提供推荐预设、关键词检索、类型筛选、结果详情与复制 ID
- [x] GEE 只读影像服务（2026-12-22）：`minigis/gee/operators.py` 算子注册表与类型推导校验（`filterDate`/`filterBounds`/`limit`/`filterMetadata`/`select`/`median`/`max`/`min`/`first`/`mean`/`mosaic`/`clip`/`visualize`/`autovisualize`），影像集合必需三算子各一次、`limit` 默认 500；`service_runtime.py` 算子链编译、`ee.Initialize` 延迟会话、mapid 缓存、autovisualize 按 AOI 2%–98% 采样自动拉伸、GEE 瓦片经代理取回、`getInfo()` 结果；`POST /api/gee/services` 发布前远程校验，服务落盘 `.minigis/services.json`（`source=gee`、`gee.layers`），`GET /api/services/{sid}/layers/{layer_id}/tiles/{z}/{x}/{y}.png` 与分享快照 GEE 瓦片路由；工作台数据页 GEE「发布服务」与检索结果「发布服务」打开 `GeeServiceDialog`（会话门禁、算子清单排序/级联参数、矢量图层下拉），无出图层链产出 `GeeInfoDialog` 按 eerepr JSON 契约渲染可折叠对象树；GEE 多输出图层按 `服务名 · 图层名` 入图/保存恢复/分享，前端构建、契约检查、后端全量 pytest 与浏览器实测通过
- [x] GEE 发布弹窗数据源算子化（2026-12-23）：`GeeServiceDialog` 左右分区（左表格式算子清单 + 右侧级联参数区），把「影像集合 / 单景影像」做成链首数据源算子；影像集合算子内置数据集 ID、起止日期、空间范围矢量下拉、数量上限（默认 500）4 个必填项，发布时前端展开回 `filterDate/filterBounds/limit` 后端契约；类型推导按源算子输出（ImageCollection / Image）实时校验下游算子，不可用算子置灰并注明原因；删改数据源后保留并恢复上次填写的数据集与筛选值；真实发布链路与 Playwright 实测通过
- [x] GEE 发布弹窗算子下拉级联过滤（2026-12-23）：下拉不再列出不兼容算子并置灰，改为按当前链输出过滤——无数据源只显示影像集合 / 单景影像两个源算子；输出 ImageCollection 只显示入参含 ImageCollection 的算子；输出 Image 只显示入参含 Image 的算子（波段选择、裁剪、visualize、autovisualize）；添加 SAME 类型算子后候选随当前输出实时更新
- [x] GEE 发布弹窗发布前运行（2026-12-23）：新增 `POST /api/gee/run`（与发布同入参，不落盘服务、不创建服务）；`service_runtime.run_preview` 每次重新 `compile_chain` 求值（GEE 惰性求值，可反复运行），有出图层用 `ee.Image.getThumbURL`（dimensions 420、按 bounds 取 region）取 PNG 转 data URL，无出图层返回最终对象 `getInfo()` JSON；发布弹窗底部在「取消 / 发布服务」之间新增「运行」按钮（运行后变「重新运行」），弹窗内「运行结果」区展示图层预览卡片或复用 `GeeReprTree` 展示 getInfo 对象树；修改配置后旧结果保留并提示「配置已变更，再运行一次更新结果」；运行中禁止编辑/发布、显示进度，失败展示 GEE 错误；新增 `test/gee/test_run_preview.py` 覆盖重复求值、缩略图参数、无出图层 getInfo 与错误信息
- [x] GEE 图层取景改用影像自身 bbox（2026-12-23）：发布时按每个输出 `ee.Image` 自身 footprint 计算 `layers[].bounds` 存入服务配置（AOI `gee.bounds` 仅作兜底），地图加入/定位、单服务预览、分享投影按子图层取各自范围；旧版已发布服务在 GEE 会话就绪后读取 `/api/services` 时补算并写回（不升 rev）；`run_preview` 缩略图取景同步用图层自身范围；新增 `test/gee/test_layer_bounds.py` 与真实 GEE / Playwright 实测（原河南省 AOI 服务加入地图直接缩放到影像范围 12.0 级）
- [x] GEE 服务面板复用已发布配置并重新发布（2026-12-23）：已发布 GEE 服务的「更多」直接打开 `GeeServiceDialog` 编辑模式并完整回填数据源 + 算子链 + 已冻结矢量几何（`filterBounds` / 自定义 `clip` 可沿用旧几何，原矢量图层不在当前地图上也能回显），改一个条件即可重新发布，不用重搭算子；新增 `PUT /api/gee/services/{sid}` 更新同一服务 id，配置变化才升 `rev`（仅改名不升），远程预热成功后才替换旧配置，失败不破坏旧服务；重新发布后同步刷新地图上该服务的子图层（新 rev / 新 bounds / 新名称，保留可见性与样式），`LeafletAdapter` 随 `rev` 更新 TileLayer bounds；新增 `test/gee/test_service_update.py`，前端构建、契约检查、全量 pytest、Mock 与真实 GEE Playwright 端到端通过
- [x] GEE 影像下载（2026-12-23）：`minigis/gee/download.py` 薄封装 geedim 2.0（`image.gd.prepareForExport(region, scale, crs)` + `prep.gd.toGeoTIFF`），给 geedim 单例 `AsyncRunner` 注入走系统代理的 aiohttp session，并用 `auto_leave_tqdm` 钩子捕获瓦片 `done/total` 推进度；单活动后台作业固定在一条常驻工作线程执行，`POST /api/gee/downloads` 与 `GET /api/gee/downloads/current` 提供启动与轮询，产物默认落目录第一个根、自动重名加 `_2`、失败清理半成品；工作台数据页 GEE 组新增「下载影像」打开 `GeeDownloadDialog`，下拉选已发布 GEE 服务与输出图层，再单独选下载波段（默认全选源影像全部波段，可清空后按点击顺序勾选子集；`GET /api/gee/services/{sid}/layers/{layer_id}/bands` 返回全部波段与地图显示波段，`POST /api/gee/downloads` 接收 `bands` 并在 geedim 前 `image.select`，作业记录实际波段），明确区分地图显示 3 波段与多波段源影像，填分辨率/坐标系/文件名，范围按图层自身 bounds 取景并预估像元；弹窗内显示进度条（准备/瓦片计数/收尾/完成路径/失败错误），面板可关闭后台继续，右下角保留缩略进度 tip 并可点回面板，完成自动刷新目录；新增 `test/gee/test_download.py` 与 Mock/真实 geedim 多瓦片进度（14 瓦片 8%→100%）及 Playwright 端到端验证
- [x] GEE 已发布服务冻结运行记录（2026-12-23）：发布/重新发布服务时执行一次 `service_runtime.freeze_run`（compile_chain 后按出图层收集全波段、display_bands 与自身 bounds，并对最终对象 `getInfo()` 与可选 mapid 预热），完整记录作为 `Service.gee_run` 持久化到 `.minigis/services.json`，API DTO 只输出 `{frozen_at, result_type, layer_count}` 摘要；`GET /api/services/{sid}/info`、`GET /api/gee/services/{sid}/layers/{layer_id}/bands` 与下载启动的波段/范围都直接读冻结记录（无需 GEE 会话，实测会话 idle 时 getInfo 258ms、bands 12ms；真实下载复用记录范围与波段 3 波段 GeoTIFF 成功），旧服务缺记录时首次访问补冻结一次且不重跑耗时的 mapid 预热；重新发布配置变化则 `rev+1` 并原子替换配置+记录，配置未变只刷新记录；`test/gee/test_run_record.py` 等覆盖冻结、离线读取、失败保护、旧服务补冻结与下载复用，真实 GEE 新建/重新发布小服务冻结链路与浏览器弹窗实测通过
- [x] GEE 项目资产浏览与直接发布（2026-12-23）：`GET /api/gee/assets` 用一次 `listAssets` 分页列出 `projects/<project>/assets`（短名 + 类型徽标 + 完整 ID + 更新时间/大小，不逐项 `getAsset`）；矢量 TABLE 资产发布时冻结本地 GeoJSON 快照（`getInfo` ≤2000 要素，否则 `computeFeatures` 分页到 `VECTOR_MAX`）到 `.minigis/gee-assets/` + `gee_run`，生成 `source="gee", kind="vector"` 服务，入图/刷新/分享复用本地快照，删服务连带清理快照；单景 IMAGE 资产发布为只读 GEE 影像服务（默认 `autovisualize` 图层 + 冻结运行记录）；IMAGE_COLLECTION 走「配置发布」预填数据源，FOLDER 进目录；`GeeAssetsDialog` 固定头尾、资产列表独立滚动并补内容内边距；`test/gee/test_assets.py` 7 项（含分享快照离线读取）与真实 GEE 列表/矢量/栅格发布、浏览器实测通过
- [x] GEE 接入理论整理（2026-12-23）：新增 `docs/gee-theory.md`，说明算子化接入（API 防腐、类型推导级联、即时运行）、包装服务与冻结运行记录、矢量资产本地快照与只读影像服务的取舍、geedim 薄封装与波段/范围分离、会话/代理/错误边界及失败模式清单
- [ ] 后续候选（不阻塞当前阶段）：首版之外更细的 AOI / 时间 / 云量筛选预设
- [ ] 定接入形态：当前 `ee` 在主后端进程内延迟导入，缺包时初始化报错；后续评估是否移入独立可选环境 / 子进程，并把已定型的 GEE 能力包成工具在工作台借道加能力
- [ ] 数据集索引检索结果接入 GEE 工具：选中数据集后的波段 / 时间 / 云量筛选、缩略图或地图预览、加入地图与加入导图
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