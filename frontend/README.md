# minigis 工作台（frontend）

React + TypeScript + Vite 的前端壳。只管三件事：目录（catalog）、渲染参数（spec）、瓦片（tiles）。

**只用 pnpm**（npm 会被拦；本仓库也统一 pnpm）。

```bash
pnpm -C frontend install     # 装依赖
pnpm -C frontend dev         # 开发服 5173，/api 代理到 127.0.0.1:8001
pnpm -C frontend build       # tsc --noEmit && vite build → ../minigis/webui/dist
```

安装时 pnpm 会拦下 `esbuild` 的 postinstall（v10 默认策略）。本机实测构建不受影响
（esbuild 的平台二进制是可选依赖，不走脚本）；真遇到 "You installed esbuild for
another platform" 再 `pnpm approve-builds` 放行即可。

`gisserver` 的 `/` 只托管 `minigis/webui/dist/index.html`——旧单页 `webui/index.html` 已删，
没有产物就直接 500 报"缺前端产物"，不做任何回退（两份前端会让人分不清看到的是哪个版本）。

## baseURL 必须可注入

`src/api.ts` 只从两处取地址，代码里不写死端口：

1. `window.__MGIS_BASE__ = 'http://127.0.0.1:<port>'`（桌面壳 / DSH 插件注入）
2. 构建期 `VITE_MGIS_BASE`

开发期两者都没有，走 Vite 的相对路径代理。

## 组件边界

| 组件 | 职责 | 不做什么 |
|---|---|---|
| `MapCanvas` | 一个命令式 Leaflet 实例；栅格走 TileLayer，矢量走 L.geoJSON，按 `layers` 同步 | 不认识服务地址、不转坐标系、不存业务状态 |
| `FolderPicker` | 服务端目录树（盘符/上一级/子目录）→ 选文件夹 | 不手输路径；不碰 mount |
| `CatalogPanel` | 选文件夹 → 视图 → 选中 → 查资格（栅格 CogState / 矢量 VectorState）→ 转化/删除 | 不直接拼 HTTP，全部走 `api` |
| `Legend` | 按 `legend.kind`（ramp/blocks/entries）画 | 不猜渲染语义 |
| `App` | 状态与动作编排 | 不写样式细节 |

样式全部 scoped 在 `.mgis-` 前缀下——以后要嵌进 DSH 侧栏，不能抢宿主全局。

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
