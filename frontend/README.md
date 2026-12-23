# minigis 工作台（frontend）

React + TypeScript + Vite 的前端壳。只管三件事：目录（catalog）、渲染参数（spec）、瓦片（tiles）。

**只用 pnpm**（npm 会被拦；本仓库也统一 pnpm）。

```bash
pnpm -C frontend install       # 装依赖
pnpm -C frontend dev           # 开发服 5173，/api 代理到 127.0.0.1:8001
pnpm -C frontend build         # 分层检查 + tsc + 开始页/工作台/分享页 → ../minigis/webui/dist
pnpm -C frontend build:dsh     # 分层检查 + tsc + 插件页（embed + plugin）→ frontend/dist-dsh
pnpm -C frontend preview       # 预览默认产物（dist）
pnpm -C frontend preview:dsh   # 预览插件产物（dist-dsh）
```

安装时 pnpm 会拦下 `esbuild` 的 postinstall（v10 默认策略）。本机实测构建不受影响
（esbuild 的平台二进制是可选依赖，不走脚本）；真遇到 "You installed esbuild for
another platform" 再 `pnpm approve-builds` 放行即可。

`gisserver` 的 `/` 只托管 `minigis/webui/dist/start.html`（开始页），工作台走
`/map/{id}`（`index.html`），分享页走 `/s/<token>`（`share.html`）——旧单页
`webui/index.html` 已删，没有产物就直接 500 报"缺前端产物"，不做任何回退
（两份前端会让人分不清看到的是哪个版本）。

## 一份源码、两种构建形态、五个入口

不靠运行期 `if (mode)` 分叉，靠**入口**分：编译期就到不了的代码，运行时也不存在。

默认构建（`pnpm build`，`base: '/'`）：

| 入口 | 产物 | 访问地址 | 能到哪些层 |
|---|---|---|---|
| `start.html` → `entries/start` | `minigis/webui/dist` | gisserver `/` | 到不了 `editor/` |
| `index.html` → `entries/workbench` | 同上 | gisserver `/map/{id}` | 全部（含 `editor/`） |
| `share.html` → `entries/share` | 同上 | gisserver `/s/<token>` | 到不了 `editor/` |

插件构建（`pnpm build:dsh`，`--mode dsh`，`base: './'`）：

| 入口 | 产物 | 谁托管 | 能到哪些层 |
|---|---|---|---|
| `embed.html` → `entries/embed` | `frontend/dist-dsh` | 拷进 dsh 插件 `web-dist`，整页嵌入时用 | 到不了 `editor/` |
| `plugin.html` → `entries/plugin` | 同上 | dsh 侧栏挂 `/api/minigis/plugin`，削弱版工作台 | 到不了 `editor/`（只放行渲染表单几个文件） |

插件页必须 `base: './'`：宿主把页面挂在 `/api/minigis/plugin`，产物按原路径挂在
`/api/minigis/assets/...`；绝对路径 `/assets/...` 会 404。

```
src/
├── contract/  DTO 类型 + api 客户端（三层共用；只有这里知道服务地址）
│              gee_operators.generated.ts 由 scripts/sync_gee_metadata.py 生成，勿手改
├── domain/    纯函数：底图、图层色、图例排版、表、树
├── view/      纯渲染：MapCanvas / Viewer / ZoomPad / ChartCard / Legend / Showcase
├── editor/    工作台专属：App、侧栏、目录面板、属性与渲染编辑器、prefs
└── entries/   start / workbench / share / embed / plugin 五个壳（壳只写"去哪取、取不到怎么说"）
```

**这条线是脚本守的，不是口头约定**：`pnpm check`（`scripts/check-layers.mjs`）从只读入口
（`share` / `embed` / `plugin`）做一次 BFS，闭包里出现 `editor/` 就红（`plugin` 只放行
`RenderEditor` / `RampPicker` / `Legend*` 这几个纯渲染表单文件）；`view/` 反向 import
`editor/` 也红。`build` 与 `build:dsh` 都先跑它。理由很实际——顺手从 `SharedMap` 里 import
一个编辑面板，页面看不出任何变化，只是包变大了，而"隐藏的界面"其实在里面。

`Viewer` 是唯一的地图渲染内核，三个壳都吃它；壳能控制的只有三件事：`header`（顶栏写什么）、
`charts`（`columns` 两列排 / `dock` 角落一个方块点开只看一张 / `none`）、`collapsedLayers`。

插件右栏只有三分之一屏宽，showcase 那套两列在那儿没有位置——所以 embed 用 `dock`：
一个方块按钮，展开一个面板，**只放一张**（作者放 `dock` 落点的那张，没有就取第一张）。
不做切换不做多张，窄栏里"翻图表"比"看地图"还费手。

## baseURL 必须可注入

`src/contract/api.ts` 只从三处取地址，代码里不写死端口：

1. `window.__MGIS_BASE__ = 'http://127.0.0.1:<port>'`（桌面壳 / DSH 插件注入）
2. 够不着 `window` 时用 `setBase(url)`（插件页从 `?base=` 拿，宿主源和 8001 不同源，相对路径打不到）
3. 构建期 `VITE_MGIS_BASE`

开发期三者都没有，走 Vite 的相对路径代理。

## 组件边界

| 组件 | 职责 | 不做什么 |
|---|---|---|
| `view/MapCanvas` | 一个命令式 Leaflet 实例；栅格走 TileLayer，矢量走 L.geoJSON，按 `layers` 同步 | 不认识服务地址、不转坐标系、不存业务状态；leaflet.css 由它自己带 |
| `view/Viewer` | 一份投影 → 一屏只读地图（两列图 / 角落件 / 图层面板） | 不认识服务表、目录、属性接口；不 import `editor/` |
| `editor/FolderPicker` | 服务端目录树（盘符/上一级/子目录）→ 选文件夹 | 不手输路径；不碰 mount |
| `editor/CatalogPanels` | 选文件夹 → 视图 → 选中 → 查资格（栅格 CogState / 矢量 VectorState）→ 转化/删除 | 不直接拼 HTTP，全部走 `api` |
| `view/legend/Legend` | 按 `legend.kind`（ramp/blocks/entries）画 | 不猜渲染语义 |
| `editor/App` | 状态与动作编排 | 不写样式细节 |

样式全部 scoped 在 `.mgis-` 前缀下——嵌进 DSH 侧栏时不能抢宿主全局。

## 主题：只认 `--mgis-*` 变量

`src/styles.css` 顶部是唯一一份 token 表（颜色 / 字号 / 圆角 / 阴影 / 遮罩），组件规则里不写裸色值。
换主题 = 覆盖变量，不碰规则；变量名带 `--mgis-` 前缀，宿主覆盖也不会撞。通常这么用：

```css
/* DSH 侧栏里换个主色 */
.mgis-app { --mgis-accent: #0f9d78; --mgis-accent-hover: #0b8564; --mgis-accent-ring: #34b998; }
```

几档字号的语义：`--mgis-fs-xs`(10) < `--mgis-fs-sm`(11) < `--mgis-fs`(12) < `--mgis-fs-lg`(13)，
密度改造（紧凑/宽松）只动这几个值。

**没进 token、也不该进的两处**：图例颜色来自服务端 `spec.legend`（数据语义，不是主题）；
OSM 底图瓦片的观感由 Leaflet 控制。深色主题还没做——真要加就补一组
`.mgis-app[data-theme="dark"] { --mgis-bg: …; --mgis-surface: … }`，规则一行都不用改。
