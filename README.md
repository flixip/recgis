# recgis 门户网站（GitHub Pages）

`recgis` 的静态展示门户：首屏「左文案 + 右地球」，地球作为长页背景的一部分随页面自然滚动、文案渐隐，下方案例左右交替渐显。所有三维场景均为静态 PNG 图片，无 WebGL / 前端框架依赖，无构建步骤。

## 结构

```
仓库根/
├── index.html                         # 单文件入口（CSS / JS 内联）
├── guide/
│   └── index.html                     # 使用指南（单文件静态页，发布到 /guide/）
├── downloads/                         # 安装包目录（main 只追踪 .gitkeep，gh-pages 追踪最新包）
│   └── recgis_1.0.0_x64-setup.exe     # Windows x64 安装包（约 70.5 MB）
└── assets/
    ├── hero-globe.png                 # 首屏地球主视觉
    └── showcase/screenshots/          # 四个展示案例截图
        ├── 01-xinxiang-crop-2d.png
        ├── 02-xinxiang-terrain-3d.png
        ├── 03-shenzhen-terrain-3d.png
        └── 05-global-routes-3d.png
```

## 使用指南（`guide/`）

- 源码在仓库根 `guide/index.html`，单文件、内联 CSS/JS、无构建步骤，写法和维护约定见 `guide/README.md`。
- 门户顶部导航与页脚已挂「使用指南」→ `guide/`；指南顶部与页脚用相对路径指回门户、截图（`../assets/...`）和安装包（`../downloads/...`）。
- 发布时把 `guide/index.html` 一并同步到 `gh-pages/guide/index.html`（见下方更新步骤），线上地址 `https://<用户名>.github.io/<仓库名>/guide/`。
- `docs/*.md` 是设计/理论/测试基线文档，留在源码仓库，不随门户发布。

`main` 分支的根 `.gitignore` 忽略 `downloads/*.exe`，所以源码仓库不存大二进制；安装包只提交在 `gh-pages` 分支。

## 本地预览

直接双击仓库根 `index.html`，或在仓库根目录起个静态服务：

```powershell
E:\miniconda3\python.exe -m http.server 8765
# 打开 http://127.0.0.1:8765/
```

## 分支与 GitHub Pages

- `main`：正常开发分支，包含完整 recgis 源码与根目录门户（不含安装包）。
- `gh-pages`：本地 orphan 部署分支，只有一个提交；根目录的 `.gitignore` 是 `/*` + `!/index.html` + `!/assets/` + `!/downloads/` + `!/.gitignore` + `!/.nojekyll`，因此**除了门户入口/资源/下载（以及 `.gitignore` / `.nojekyll`）其他全部忽略**，安装包也在 `gh-pages` 里被追踪。
- GitHub 仓库 `Settings → Pages` 选 `Deploy from a branch`，分支选 `gh-pages`、目录选 `/ (root)`，站点地址为 `https://<用户名>.github.io/<仓库名>/`。页面内图片和下载链接都使用相对路径，无需改地址。

### 更新门户 / 换最新安装包

`gh-pages` 始终保持单提交，只放最新安装包；替换旧包用 `commit --amend` + force push，旧包不留在分支历史里：

```powershell
# 在 main 仓库旁建一个 gh-pages 工作区（首次或已添加过可跳过）
git -C E:\github\minigis worktree add E:\github\minigis-gh-pages gh-pages

# 把 main 里的根目录门户与使用指南同步到部署工作区，并替换 downloads 下的最新安装包
# （记得同步更新 index.html 里的文件名 / 版本号 / 大小，或保持旧链接名）
Copy-Item E:\github\minigis\index.html E:\github\minigis-gh-pages\index.html -Force
if (!(Test-Path E:\github\minigis-gh-pages\guide)) { New-Item -ItemType Directory E:\github\minigis-gh-pages\guide | Out-Null }
Copy-Item E:\github\minigis\guide\index.html E:\github\minigis-gh-pages\guide\index.html -Force
git -C E:\github\minigis-gh-pages add -A index.html guide assets downloads
git -C E:\github\minigis-gh-pages commit --amend --no-edit
git -C E:\github\minigis-gh-pages push --force origin gh-pages
```

- 首次推送：在 `E:\github\minigis` 里先 `git push -u origin gh-pages`（同时把 `main` 也推上去）。
- GitHub Pages 站点上限 1 GB、流量软上限 100 GB/月；当前站点（约 9 MB 图片）+ 70.3 MB 安装包约 79 MB。
- 普通 Git 仓库单文件硬上限 100 MiB；**GitHub 网页端上传单文件上限 25 MiB**，所以 70 MB 安装包必须用本地 `git push`，不能用网页拖拽。
- 如果以后要频繁发版本或下载量较大，更推荐把安装包放到 **GitHub Releases**（免费账户单文件上限 2 GB，不占 Pages 配额），再把页面链接改成 Release 资产地址。

页面只从 `https://miaoda.feishu.cn/fonts` 引一个可选字体，加载失败时会回退到系统字体，不影响打开和滚动交互。