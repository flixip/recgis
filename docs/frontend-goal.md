# 前端最终目的：一个桌面应用，一个 DSH 插件，共用同一套契约

这份文档只回答"我们最终要做成什么、为什么这么切"。具体组件怎么写放到实现文档里。
参照对象是当前工作区的 `dsh-vrms`（deepseek-harness 的 VRMS 插件）——它的地图是
iframe，面板是插件内的 React；我们照这个结构走，但把"面板"这一侧做实。

## 一句话

后端 `minigis`（Python + GDAL）只提供 HTTP 契约；前端是一层 React 组件；这层组件
要能装进两种外壳：

1. **桌面应用**：Tauri（Windows 优先，备选 Electron），自带 Python sidecar。
2. **DSH 插件**：作为 deepseek-harness 的一个插件，面板嵌进宿主侧栏，地图画布用
   iframe 承载。

两种外壳共享的是**接口**，不是代码拷贝：同一份组件包、同一个 `MapClient`、同一套
`RenderSpec` / `Catalog` JSON 形状。

## 为什么前端只能是"契约消费者"

浏览器解不了 COG。一个 159M 像元的 tif 在网页里既不能整体下载，也不能就地解码；
瓦片必须由服务端按 range 读 + 按 spec 渲染。所以前端手里永远只有三样东西：

- 一个可注入的 baseURL；
- 一串端点（`quick` / `spec` / `url` / `bounds` / `tiles/{z}/{x}/{y}`）；
- 一份渲染参数（`RenderSpec`）与它对应的图例数据。

这条约束把"桌面端要不要重写前端"这个问题提前消掉了：只要 baseURL 是外部注入的，
桌面壳和插件壳都不需要改组件。

## 契约（唯一需要长期稳定的东西）

1. **`MapClient`**：`quick(path)` / `spec(path, render)` / `url(path, render)` /
   `bounds(path)` / `tiles(...)`。组件只认它，不认 `fetch` 的地址。
2. **`RenderSpec`**：`mode(continuous|unique|classes|rgb)` + `bands` + `stretch` +
   `palette` + `classes` / `ladder`。这是已经收口的东西，前端不要再造一份。
3. **`Catalog` DTO**：`view`（resources + skipped + counts）、`inspect`（ready /
   source / overviews / is_cog / advice）、`convert`（mode / target / created）、
   `delete`（removed / freed_bytes）。
   **这是当前最大的缺口**：catalog 现在是纯 dataclass，没有 JSON 形状，前端只能猜
   字段名。补 `to_dict()`（或 gisserver 的 response model）必须排在写面板之前。
4. **错误口径**：`GeoError` 一律 422 + 人话；其它 500。前端只需要这两档。

## 桌面形态

选 Tauri 的理由只有两条：包体小一个数量级、Windows 上 WebView2 基本随系统就有；
Electron 的优势是自带 Chromium、渲染一致，代价是 150–250MB 起步。

两种壳共同的真成本不在壳，在 **Python sidecar**：GDAL/rasterio 必须随包带走。

- 目录结构（onedir 比 onefile 好：启动快、可单独打补丁）：
  `app.exe`（Tauri/Electron） + `runtime/minigis/` + `runtime/gdal/*.dll`；
- 启动顺序：壳分配随机端口 → 拉起 `gisserver`（`--port`）→ 轮询 `/healthz` →
  注入 baseURL 给 WebView → 退出时杀子进程；
- 端口不能写死 8001，否则和用户自己开的服务打架；
- 健康检查失败要在界面上说人话（"服务未起来，看 logs"），不要白屏。

`run/ctl.ps1` 已经把这套"起服务 / 端口占用 / 健康检查 / 停服务"的语义写清楚了，
桌面壳的 supervisor 直接照抄它的判据即可。

## 插件形态（照 dsh-vrms 的双半结构）

DSH 插件是**两个半边**，不是"一个网页塞进侧栏"：

**Host 半边**（Node，跑在宿主进程里）

- `export const name`（必须和 Loader 行 id 一致）+ `export const inject = ['connection']`；
- `apply(ctx)` 里用 `ctx.connection.fetch.register({path, methods, requestBody, fetch})`
  注册**精确路径**路由（不支持通配段），静态产物另走 `webServer`；
- 所有注册都包在 `ctx.effect(...)` 里，卸载时自动回收；
- 鉴权口径与宿主一致：`requestRejection` 不调就是公开接口。

**Client 半边**（浏览器）

- 入口是 `package.json` 的 `exports["./client"]` 指向的**单一文件**；
- 格式是 `window.__ModuleLoader__.load({ id, factory })`，`factory(require)` 里
  `require('react')`、`require('@deepseek-ai/dsh-client-ui-primitives')`；
- `exports.inject = ['slots', 'sidebarRight', 'sidebarRightTabs']`，
  `exports.apply(ctx)` 里注册页签类型与页签体：
  `ctx.sidebarRightTabs.register({id, kind, keepMounted, title, guide})` +
  `ctx.slots.inject('sidebar.right.pane.tab', …)` + `ctx.slots.register({name, key}, Component)`；
- 样式用 `ctx.effect` 装一个 `<style>`，卸载时移除；颜色用宿主 token
  （`var(--dsw-alias-*)`），不写死深色。

对应到我们：面板 = 资源列表 + `inspect` 徽标 + 转化/删除按钮 + 图层与渲染参数；
地图画布 = 一个自包含页面（iframe），只负责画，不负责业务决策。

**交互状态怎么走**：dsh-vrms 的做法值得直接抄——图层状态由 Host 半边持有，
`GET/POST /api/map-service/state` 带 `baseRevision`，冲突返回 409 让调用方重读再合并；
视角用 SSE 下行命令、`POST /reply` 回执（Host 不存 view，避免拖动后回弹）。
我们的图层就是 `(path, RenderSpec)`，比它的描述符更简单。

## 为什么面板不能是 iframe

1. **拿不到 `ctx`**：iframe 里没有 `slots` / `sidebarRightTabs` / `effect`，宿主给的
   生命周期、卸载回收、主题切换全部失效；
2. **状态要双向**：面板要读宿主已有的图层状态、又要写回；iframe 只能自建一套
   postMessage 协议，等于把插件系统当成 HTTP 服务用，冲突合并还得自己再实现一遍；
3. **主题与外观**：宿主 token 在 iframe 外，靠传参数只能做近似；
4. **体积与启动**：每个 iframe 一份运行时，`keepMounted` 的页签越多越糟。

地图画布反过来成立：它只需要画，输入是"若干图层 + 视角"，输出是"用户点了哪里"，
天然适合同源 iframe（`sandbox="allow-scripts allow-same-origin"`）。dsh-vrms 正是
这么做的，并且用 `/page` + `/asset` 两个精确路由托管页面与产物。

## 写死的边界规则

- 地图 iframe **只画不发命令**；命令走 HTTP/SSE，回执走 `reply`。
- 面板必须是宿主内的 React；React 必须来自宿主（`require('react')`），
  **插件里不许自带一份 React**，否则 hooks 双实例、context 断链。
- baseURL 一律可注入，代码里不许出现 `127.0.0.1:8001`。
- 样式 scoped + 前缀（`.mgis-*`），不抢全局、不覆盖宿主 CSS。
- 图层顺序只有一个真源：`layers` 数组（0 在最下）。画布给每层建一个 pane、
  按数组下标写 `zIndex`——Leaflet 的 `tilePane`/`overlayPane` 是写死的两个桶，
  栅格和矢量没法共用一个排序。
- 属性是"看一个东西"的动作，一律走浮层（`Modal` 壳体 + `InfoDialog`），
  不占侧栏：侧栏一旦被属性卡撑开，文件列表就只剩一条缝。浮层里的
  页签按数据本性分（栅格只有 General，矢量才有属性表），别为对称造空页。
- 属性面板的统计是**抽样**算的（按 `sample_factor` 降采样后 `valid`/`total` 仍报全图），
  界面必须标出「1/N 抽样」，不许把抽样值说成全图精确值；矢量属性表按页读
  （`skip_features`/`max_features`），不许一次性把要素全 load 进来再前端切片。
- 客户端产物是单文件（或官方 tsdown 构建产物）；浏览器解析不了相对 import，
  别指望"多文件 + 原生 ESM"能直接跑。
- **真源 / 服务 / 图层三层，谁都不代替谁**：catalog 是数据真源（只有属性，没有渲染，
  不能入图）；服务是"真源 + 一份渲染参数"（落盘、可改、一个真源可发多个），是入图的唯一入口；
  图层只引用服务 id，自己只存显隐/透明度/叠放。所以图层没有文件路径，服务没有显示状态，
  级联只有一条：真源删了 → 服务跟着删 → 引用它的图层下掉。
- 服务的渲染必须是**具体值**：发布时就把推荐档算成 config 存下来，不存"到时候按推荐"。
  否则 `mode`/`rev`/图例三处都得"看情况"，服务也就不再是自洽的身份。改渲染 = bump `rev`，
  URL 里的 `rev` 只是缓存键，不做版本校验。
- 服务名是不带渲染的（`2019_autumn.cog`，不是 `·分级`）：名字是人的标签，渲染是属性，
  改一次渲染名字就打脸了；模式由列表里的标签另行显示。
- 粘进来的 URL 一律是外部服务（只读：没有真源、没有属性、不能改渲染），
  它和"从真源发布"是两种来源，不要试图把外部服务接回 catalog。
- **底图是只读服务的一种，单开一组**（`basemap.ts` 的 `BASEMAPS`，每张 = 若干瓦片模板：
  影像 + 注记）。它和"数据服务"的区别不是"是不是服务"，而是能力上限：不能删、没有属性、
  没有渲染参数、不进 `layers` 数组。所以服务页签里它单独一组（`底图服务`），图层管理器里
  它进**单选块**（radio，同一时刻只有一张，可切"无底图"），数据服务进**多选块**（checkbox）。
  把它的 URL 摆出来，是让"地图上每张瓦片都来自某个服务"这句话成立，而不是留一个画布例外。
- 可视化页签只写**服务**的渲染（`RenderInput` 十键闭集）：切形态 = 整份替换，
  不把上一档的键搬过来；派生量（breaks/palette/rescale）不存，只在新建这一档时用统计预填。
  前端不复刻 `Rule`，非法参数把服务端 422 原文贴在表单下面——两份判据必然分叉。
  唯一的例外是 `mask_cond`：它说的是"哪些像元没数据"，与怎么上色无关，切形态要留着。
- **nodata 只做等值列表，不做区间**：文件声明的 nodata 照旧由 reader 处理，`mask_cond`
  补的是"值合法但其实是空"的那批，写成 `=0` 或 `=1,2,3`。titiler 的 `?nodata=` 只认单值，
  所以走高台算法：`minigis/core/nodata.py` 定语法与判据（gisserver 存规范文本），
  `ttserver` 用 `TilerFactory(process_dependency=ALGORITHMS.dependency)` 注册 `maskcond`，
  在渲染前改 mask，PNG 的 alpha 自然跟随。多波段按"所有波段都命中"才算没数据，与 GDAL 一致。
  区间（`<=0`）不做：它会把"值合法只是很小"的像元一起挖掉，而等值列表能一眼核对。

## 里程碑与验收

| 阶段 | 内容 | 验收 |
|---|---|---|
| M1 | `MapClient` + `RenderSpec`/`Catalog` 的 JSON 序列化 | 前端不再猜字段；同一份 spec 往返 config/query 不丢语义 |
| M2 | React 壳取代旧单页（Leaflet 包一层 `<MapCanvas>`；`webui/index.html` 已删，`/` 只认 `webui/dist`） | baseURL 改一个常量整页照跑；图例/边界/瓦片行为与旧页面一致 |
| M2.5 | 选文件夹走服务端目录树（`FolderPicker` + `/api/catalog/browse`），不再手输路径 | 点一次按钮能进到盘符/根、逐层下钻、连上目标目录；`path` 留空列盘符 |
| M2.6 | 矢量入图：`/api/vector` 出 WGS84 要素页，`MapCanvas` 用 `L.geoJSON` 叠加 | 选一个 shp/geojson 能直接画在地图上并定位；超过 limit 时明说只画了前 N 个 |
| M2.7 | 图层管理器（不落盘）：`LayerPanel` 管显隐/透明度/叠放顺序，还能粘 XYZ 模板直接加层 | 拖拽或 ↑↓ 换序后 pane 的 zIndex 跟着变；关掉某层它的 pane 清空；`run/ui-smoke.py` 全绿 |
| M2.8 | 属性详情浮层（`InfoDialog`）：General / 属性表 两页签，侧栏只留文件列表 | 点一行开浮层、Esc/点遮罩关；栅格只有 General 一页（它没有属性表）；属性表可翻页（默认 50、上限 500）且换文件回到 General；`run/ui-smoke.py` 全绿 |
| M2.9 | 服务层：`publish`/`ServiceStore` + `/api/services` 一组端点；侧栏改「资源 / 服务」两页签，图层只管服务 | 发布后服务落盘、带具体渲染与 `rev`；同一服务再加 = 原地刷新不重复占层；`×` 只移出图层、服务还在；删服务图上那层一起下掉；`run/ui-smoke.py` 全绿 |
| M2.10 | 可视化页签（`ServiceDialog` + `RenderEditor`）：四形态整份替换、波段/色带/拉伸/逐值/分级；底图升级为常驻服务卡 | 切形态后表单跟着换且旧键不残留；保存后 `rev+1`、瓦片 URL 换、图上按新渲染重画；非法参数贴 422 原文且不动 `rev`；底图卡显示 URL 且点击切显隐；`run/ui-smoke.py` 全绿 |
| M2.11 | 底图与数据服务分组：服务页签两组（`底图服务` / `数据服务`），图层管理器拆单选块（底图，含"无底图"）与多选块（叠加图层）；可视化页签加 `nodata 值`（`maskcond` 算法，只做等值列表） | 换底图 = 旧瓦片撤掉、新瓦片挂上而不是叠两张；选"无底图"瓦片清空；`=0`/`=1,2,3` 能存能画、写 `<=0` 被 422 拒且说明只做等值；`run/ui-smoke.py` 全绿 |
| M2.12 | 侧栏改造：文件树（挂载目录按真实层级展开、SVG 类型图标）、服务并进同一棵树、侧栏可收起（左缘把手）、侧栏自带标题栏、暗色主题（`--mgis-*` 变量收口，暗色默认） | 连文件夹后能逐层展开、点文件开浮层、⤴ 发布；服务组里底图单选/数据服务多选可分；收起后把手能把侧栏拉回、地图重算尺寸不留白；切暗色整页跟着变；`run/ui-smoke.py` 全绿 |
| M2.13 | 图例升级为服务参数：`Service.legend`（visible/title/position/direction/columns/numbers，字段对齐 VRMS 白名单）；图例是渲染的一段——`LegendFields` 排在渲染表单的 nodata 行后、虚线圆角框内左右对半分区（左选项 / 右 canvas 实时预览）；`columns` 是"沿排布方向的格数"：横向数排（2 排默认）、纵向数列，条目谈「排 / 列」、色带谈横竖；纵向条目多到装不下给「还有 n 项 · 展开」、点开画布按内容长高；整页只有一个「应用」一次 PATCH；`LegendStack` 按四角摆放；色带颜色由服务端 `_ramp_colors()` 从 rio-tiler 表里解析 | 图例名/位置改了图上跟着走；关掉就不画；改图例 `rev` 不动、瓦片不重画；`position` 写错被 422 拒；`run/ui-smoke.py` 全绿 |
| M2.14 | 分级断点回到像元上算：`core/classify.py`（equal / quantile / jenks，抽样 2 万、段数 2–12、断点严格递增且首尾=数据 min/max）+ `GET /api/classify`、`/api/classify/methods`；前端「方法」「段数」两个下拉，切形态/换方法/换段数/换波段都重算；色带从原生 datalist 换成 select 并补全（连续 21 个、分类 12 个） | 换方法断点真的变（不是前端插值）；段数改成 4 段色块跟着 4 个；色带下拉有 20+ 候选；断点是严格递增的 n+1 个；`run/ui-smoke.py` 全绿 |
| M2.15 | 色带有了色条：`GET /api/ramps`（rio-tiler 全表 211 项、每项 8 个色标）；前端 `RampPicker` 自己摊色板——原生 `option` 里画不了渐变，所以触发器一条渐变 + 名字，点开是 3 列色板（每格一条渐变 + 名字）；色带表同时用于图例预览（换了色带未应用，预览也跟着换）；分级段数放开到 12 | 每个色带格子都有渐变条；选中后收回并显示名字；`/api/ramps` 拿得到 211 项；12 段画得出来；`run/ui-smoke.py` 全绿 |
| M2.16 | 抽样只做一次：`catalog/info.py` 加 `snapshot()`（按 path+mtime+size 缓存，最多 8 份），属性面板 / `_legend` / `_row` / `/api/classify` / 文件色板图例全吃这一份；`render.unique_rgb()` 成为"值→色"的唯一实现（`unique_colormap` 只是它的 JSON 外壳），唯一值图例的 entries 也从它来；逐值指定的 `colors` 字典在 `_legend` 里转成按值排序的 `entries`；新增 `GET /api/legend?path&render`，表单草稿态的预览回服务端算，前端不再拿十色兜底 | 同一文件连调四个消费者只采样一次、改写文件后失效；唯一值 + tab20 的图例颜色与瓦片 `unique_colormap` 逐值一致；草稿切色带后预览颜色跟着走；`run/ui-smoke.py` 全绿 |
| M2.17 | 分级也能选色带：`/api/ramps?name=&steps=` 单条取色（按段数均匀取，最多 256 步），分级行里多一条 `RampPicker`（首项「默认」= 回到暖色阶）；换色带只重涂颜色、不动断点，换方法/段数/波段时按当前色带重取；`CLASS_PALETTE` 补到 12 色。色带面板收敛：收起只摆 3 个 + 「还有 n 个 · 展开」，点开才全铺（原来是 21 项一次铺满 7 行） | 收起态 3 个 + 展开链接、点开 21 个；分级 12 段选 viridis 后首段是 `#440154`、段数不变颜色条数对得上；`run/ui-smoke.py` 全绿 |
| M2.18 | 图例别名（对齐 VRMS 的 `render.labels`）：唯一值的 labels 从"逐值 colors 的附属"提成独立字段，按色带/文件色板/逐值三种上色都能给值起名，不为了写个名字把颜色冻死；`_legend` 把别名贴到 entries（起了名的才带 `label` 键）；前端唯一值多一行「值 → 别名」表（颜色只读）、分级每段一个段名输入框（清空回落到区间），图例与预览都优先写名字；换波段清别名 | VRMS 那张「色块 / 区间 / 标签」表在 minigis 里成立；别名进 `config.labels` 而不是图例配置；图例条目带 `label`；`run/ui-smoke.py` 全绿 |
| M3 | DSH 插件：Host 路由 + Client 面板 + 图层状态契约 | 侧栏面板能加层、改 render、删层；409 冲突自动重试；卸载无残留 style |
| M4 | 桌面壳（Tauri 优先）：sidecar + 安装包 | 双击即起、端口随机、退出无残留进程；换机器（无 Python）可跑 |

## 已知代价（认了再动手）

- 桌面包体被 GDAL 决定，不因选 Tauri 就变轻；
- 插件侧没法用 Vite 的常规产物，要么走官方构建，要么像 dsh-vrms 那样"源码多文件 +
  构建拼成单文件"（它 `console/tools/build-client.mjs` 就是这个用途，带 `--check` 闸）；
- 两壳并存意味着所有新能力都要问一句"这在 iframe 里成立吗"，答案经常是"不成立，
  放面板"。
