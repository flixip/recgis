# recgis（仓库内包名 `minigis`）

面向本地数据的 GIS 工作台：目录扫描与预览、栅格/矢量/表格服务发布、动态瓦片渲染、
工程文件与只读分享、GEE 影像查询/发布/下载，以及 Tauri 桌面外壳。对外产品名是
`recgis`，内部 Python 包、CLI、路由和数据目录仍叫 `minigis`（见 `docs/TODO.md`）。

## 目录结构

| 路径 | 内容 |
|---|---|
| `minigis/` | 后端 Python 包：`catalog/`（目录/服务/工程/分享）、`core/`（GDAL/rasterio/矢量/表读写）、`render/`（渲染与表达式）、`gee/`（GEE 凭证/会话/索引/算子/资产/下载）、`services/`（gis 8001 + tiles 8000 两个 FastAPI 服务） |
| `frontend/` | React + TypeScript + Vite 前端（开始页 / 工作台 / 分享页 / 插件页），详见 `frontend/README.md` |
| `desktop/` | Tauri 桌面外壳（Rust + NSIS 安装器） |
| `packaging/` | PyInstaller 后端冻结规格与桌面入口 |
| `scripts/` | `check_contract.py`（前后端 DTO 契约门禁）、`sync_gee_metadata.py`（GEE 算子元数据同步到前端） |
| `run/ctl.ps1` | Windows 下 gis / tiles 服务启停脚本（start / stop / restart / status / logs） |
| `test/` | pytest（默认排除 `e2e`）；`test/ui/legacy/` 为浏览器端到端脚本 |
| `docs/` | 设计与理论文档：`rendering-theory.md`、`service-theory.md`、`tile-theory.md`、`project-files.md`、`share-and-cli.md`、`gee-theory.md`、`TODO.md` |
| `index.html` / `assets/` / `downloads/` | 静态展示门户网站（入口在仓库根，GitHub Pages 可直接发布，见 `portal/README.md`） |

## 环境与安装

- Windows（PowerShell），Python 3.12（本机默认 `E:\miniconda3\python.exe`，可用 `MINIGIS_PYTHON` 覆盖）。
- 后端依赖见 `requirements.txt`（核心 + `[GEE]` 可选组），测试依赖见 `requirements-dev.txt`。
  `rasterio` / `geopandas` / `pyogrio` 依赖 GDAL/PROJ，Windows 建议直接用 conda-forge 环境。
- 前端只用 pnpm：`pnpm -C frontend install`。

```powershell
# 后端依赖（已在环境里可跳过）
E:\miniconda3\python.exe -m pip install -r requirements.txt
E:\miniconda3\python.exe -m pip install -r requirements-dev.txt

# 前端依赖与构建（产物写到 minigis/webui/dist，由 gisserver 托管）
pnpm -C frontend install
pnpm -C frontend build
```

## 启动

```powershell
# 先构建前端产物，再启动 8001 的 gis 服务（tiles 8000 按需）
.\run\ctl.ps1 start gis
.\run\ctl.ps1 status
# 打开开始页 http://127.0.0.1:8001/ ，工作台从 /map/{id} 进入
```

前端开发服：先让 gis 服务跑在 8001，再 `pnpm -C frontend dev`，打开 `http://127.0.0.1:5173/`
（`/api` 代理到 8001）。插件产物单独构建：`pnpm -C frontend build:dsh` → `frontend/dist-dsh`。

常用环境变量：`MINIGIS_PYTHON`（ctl 脚本用的解释器）、`MINIGIS_HOME`（数据目录，默认仓库下 `.minigis`）、
`MINIGIS_PORT`（gis 默认 8001）、`MINIGIS_TILES_PORT`（tiles 默认 8000）、`TITILER_URL`（gis 找 tiles 的地址）。

GEE 能力（可选）：在开始页「GEE 凭证」完成连通性检查、OAuth 凭据与项目 ID 配置；需要
`earthengine-api`、`geedim`、`aiohttp`、`requests`。主服务启动不 import `ee`，凭证/会话/索引/下载都在用到时才加载。

## 测试与门禁

```powershell
# 后端：契约检查、GEE 元数据同步、全量测试（默认排除 e2e）
E:\miniconda3\python.exe scripts\check_contract.py
E:\miniconda3\python.exe scripts\sync_gee_metadata.py --check
E:\miniconda3\python.exe -m pytest test -q

# 前端：分层检查、类型检查、单测、构建
pnpm -C frontend check
pnpm -C frontend exec tsc --noEmit
pnpm -C frontend test
pnpm -C frontend build
```

修改后端 `minigis/gee/operators.py` 的算子注册表后，运行
`python scripts/sync_gee_metadata.py` 更新前端生成文件；修改后端 DTO 字段后跑
`scripts/check_contract.py` 检查 `frontend/src/contract/types.ts` 是否对齐。

## 文档

- 渲染 / 服务 / 瓦片 / 工程文件 / 分享：`docs/rendering-theory.md`、`docs/service-theory.md`、
  `docs/tile-theory.md`、`docs/project-files.md`、`docs/share-and-cli.md`
- GEE 接入理论与边界：`docs/gee-theory.md`
- 路线与已完成事项：`docs/TODO.md`