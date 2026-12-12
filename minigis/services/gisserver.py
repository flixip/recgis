'''minigis 对外服务：一个路径进，一条瓦片 URL 出；再加上 catalog 的四个动作。

只干 HTTP 与代理这两件事，渲染判断一条都不在这里写：

  GET  /api/quick     用户什么都不填的默认档 —— 借 core.render.RenderHelper.quick_render
  GET  /api/spec      同上，但返回完整三元组（config / query / 图例）+ render_helper 标记
  GET  /api/tiles/{z}/{x}/{y}.png   把 RenderSpec 翻成查询串，代理到 ttserver
  GET  /api/preview   同上，出整幅预览图
  GET  /api/bounds    栅格四角转 WGS84，给前端 fitBounds 用
  GET  /              出 webui/dist 的首页（构建产物，缺了直接报错）

catalog 侧（口径全在 minigis.catalog，这里只翻成 HTTP）：

  GET  /api/catalog           已挂载的目录 + 视图计数
  GET  /api/catalog/browse    目录树（给"选文件夹"用：盘符 / 上一级 / 子目录）
  GET  /api/catalog/view      资源视图（resources + skipped + counts）
  POST /api/catalog/mount     接一个物理文件夹
  POST /api/catalog/unmount   摘掉
  POST /api/catalog/inspect   入图资格（ready / source / advice）
  POST /api/catalog/convert   生成概览 / 转 COG（auto 内部优先）
  POST /api/catalog/delete    删数据集，连带清旁车
  GET  /api/vector            矢量：状态 + 要素页（WGS84 GeoJSON，前 limit 个）
  GET  /api/vector/state      矢量：只给状态（面板选中用，不读几何）

响应里的 render_helper 说明这份 spec 是谁选的：
  "recommend"  服务端按 RenderHelper 的规则替用户选（调用方没给 render）
  "none"       调用方自己给了 render，服务端一条规则都没参与
渲染参数只有一个来源：调用方传 `render`（core.render 的 config JSON），
不传就走 quick_render()。两条线都落到 RenderSpec.to_titiler，没有第三份口径。
'''
from __future__ import annotations

import json
import os
import string
import urllib.error
import urllib.parse
import urllib.request
from functools import lru_cache
from pathlib import Path
from typing import Any

from fastapi import Body, FastAPI, HTTPException, Query
from fastapi.responses import FileResponse, JSONResponse, Response
from starlette.middleware.cors import CORSMiddleware
from starlette.requests import Request

from minigis.catalog import Catalog, ServiceError, ServiceStore, UNSET
from minigis.core import render
from minigis.core.rasterslv import detect

ROOT = Path(__file__).resolve().parents[2]          # E:\github\minigis
# 前端产物：frontend/ 用 pnpm build 生成。只认这一份，不再留旧单页兜底——
# 两份前端会让人分不清"看到的是哪个版本"。
DIST = Path(__file__).resolve().parents[1] / "webui" / "dist"
DEMO = Path(os.environ.get("MINIGIS_DEMO") or ROOT / "test_data" / "2019_autumn.cog.tif")
TITILER = os.environ.get("TITILER_URL", "http://127.0.0.1:8000").rstrip("/")

# 选文件夹时这些目录不列（Linux 的隐藏目录由前导点统一挡掉）
HIDDEN_DIRS = frozenset({".git", ".svn", ".idea", "__pycache__", "node_modules",
                         "$recycle.bin", "system volume information"})
BROWSE_LIMIT = 300

app = FastAPI(title="minigis gisserver")
app.add_middleware(
    CORSMiddleware, allow_origins=["*"], allow_credentials=True,
    allow_methods=["*"], allow_headers=["*"],
)


@app.exception_handler(render.GeoError)
def _bad_render(_req: Request, exc: render.GeoError) -> JSONResponse:
    """契约层拒绝的参数一律 422，别让它变成 500 盖住真正原因。"""
    return JSONResponse({"detail": str(exc)}, status_code=422)


@app.exception_handler(ServiceError)
def _bad_service(_req: Request, exc: ServiceError) -> JSONResponse:
    """服务层的参数问题（外部 URL 缺占位符、渲染形态不对）同样是 422。"""
    return JSONResponse({"detail": str(exc)}, status_code=422)


# ------------------------------------------------------------------ 参数装配

@lru_cache(maxsize=16)
def _auto(path: str) -> render.RenderSpec:
    """默认档：quick_render 要读一遍最粗 ovr，同一文件在一块画布里会被问几百次，缓存住。"""
    return render.RenderHelper.quick_render(path)


def _spec(path: str, raw: str | None) -> tuple[render.RenderSpec, str]:
    """-> (spec, render_helper)。render_helper 只有两个值：

    "recommend"  服务端按 RenderHelper 的规则替用户选（没给 render）
    "none"       调用方自己给了 render，服务端一条规则都没参与
    """
    if raw:
        try:
            return render.parse_render(json.loads(raw), strict=True), "none"
        except json.JSONDecodeError as exc:                            # HTTP 边界不相信调用方
            raise HTTPException(422, f"render 不是合法 JSON：{exc}") from exc
    return _auto(path), "recommend"


def _row(path: str) -> dict[str, Any]:
    """给 to_titiler 的兜底统计：只有"没给拉伸"的 spec 才用得上。

    值走 `snapshot()`（采样一次、各处共用），不在这里再读一遍像元。
    """
    import numpy as np

    from minigis.catalog.info import snapshot

    snap = snapshot(path)
    stats: list[dict[str, Any]] = []
    for index in range(1, snap.bands + 1):
        values = snap.valid(index)
        if not values.size:
            continue
        low, high = (float(v) for v in np.percentile(values, (2, 98)))
        item: dict[str, Any] = {"band": index, "p2": low, "p98": high}
        if np.issubdtype(values.dtype, np.integer) and np.unique(values).size <= 512:
            item["values"] = [int(v) for v in np.unique(values)]
        stats.append(item)
    return {"nodata": snap.meta.nodata, "stats": stats}


def _titiler_url(path: str, spec: render.RenderSpec, suffix: str) -> str:
    row = None if spec.base.stretch.spans else _row(path)
    params = spec.to_titiler(source=path, row=row)
    return f"{TITILER}{suffix}?" + urllib.parse.urlencode(params)


def _fetch(url: str) -> Response:
    try:
        with urllib.request.urlopen(url, timeout=60) as resp:
            return Response(content=resp.read(),
                            media_type=resp.headers.get_content_type())
    except urllib.error.HTTPError as exc:
        body = exc.read()[:400].decode("utf-8", "replace")
        raise HTTPException(exc.code, f"titiler 返回 {exc.code}：{body}") from exc
    except urllib.error.URLError as exc:
        raise HTTPException(502, f"连不上 ttserver（{TITILER}）：{exc.reason}") from exc


def _meta(path: str) -> dict[str, Any]:
    meta = detect(path)
    return {"bands": meta.bands_count, "dtype": "/".join(meta.dtypes),
            "shape": list(meta.shape), "epsg": meta.crs, "nodata": meta.nodata,
            "palette": meta.palette, "ovrs": list(meta.ovrs), "is_cog": meta.is_cog}


def _palette_entries(path: str) -> list[dict[str, Any]]:
    """文件自带色板 -> 图例条目：只报"图上真出现的值"，最多 32 条。

    色板表本身永远是 256 项（rasterio 会补齐），直接摊开会把没用的槽位也画出来；
    所以按抽样里实际出现的值给。抽样会漏极稀疏的类别，图例按"看到的"给，
    不按"理论上有的"给。像元取自 `snapshot()`，和属性面板是同一份抽样。
    """
    from minigis.catalog.info import snapshot

    meta = detect(path)
    if not meta.palette:
        return []
    snap = snapshot(path)
    table = snap.palette()             # {值: '#rrggbb'}，全透明槽位已经跳过
    if not table:
        return []
    try:
        used = {int(value) for value in snap.valid(1)}
    except (OSError, ValueError):
        used = set(table)

    entries: list[dict[str, Any]] = []
    for value in sorted(used):
        color = table.get(value)
        if color is None:
            continue
        entries.append({"value": value, "color": color})
        if len(entries) >= 32:
            break
    return entries


def _ramp_entries(path: str, ramp: str | None) -> list[dict[str, Any]]:
    """唯一值 + 按色带上色 -> 图例条目，颜色从 `unique_rgb` 来。

    瓦片着色走的就是这个函数（见 UniqueRender.to_titiler）：图例要是不从同一处取色，
    就成了"图上按 tab20、图例按默认十色"两套事实。宁可这里多算一遍，
    也不要让两边各写一份取色规则。
    """
    if not ramp:
        return []
    from minigis.catalog.info import snapshot
    from minigis.core import render as render_mod

    snap = snapshot(path)
    values = [int(value) for value in snap.valid(1)]
    if not values:
        return []
    seen = sorted(set(values))
    if len(seen) > render_mod.MAX_UNIQUE:
        return []                       # 值多到不能逐条列，交给连续档去画
    try:
        rgb = render_mod.unique_rgb(seen, ramp)
    except render_mod.GeoError:
        return []                       # 色带名不认识：图例空着，瓦片那边会自己报错
    return [{"value": value, "color": f"#{rgb[value][0]:02x}{rgb[value][1]:02x}{rgb[value][2]:02x}"}
            for value in seen[:32]]


def _ramp_colors(name: str | None, steps: int = 5) -> list[str]:
    """把色带名解析成几个色标：图例画的是渐变条，前端不该自己维护一份色带表。

    `colormap` 只是一个名字（viridis/gray/…），颜色在 rio-tiler 的表里；这里按等距
    抽几档带下去，前端用它画图例和预览，和瓦片真正上色的是同一张表。
    """
    if not name:
        return []
    try:
        from rio_tiler.colormap import cmap
    except ImportError:
        return []
    try:
        table = cmap.get(name)
    except Exception:      # 名字不认识时 rio-tiler 抛的是 InvalidColorMapName，不是 KeyError
        return []
    if not table:
        return []
    keys = sorted(table)
    if len(keys) == 1:
        picks = keys * steps
    else:
        picks = [keys[round(index * (len(keys) - 1) / (steps - 1))] for index in range(steps)]
    return [f"#{rgba[0]:02x}{rgba[1]:02x}{rgba[2]:02x}" for rgba in (table[k] for k in picks)]


def _ramp_list(steps: int = 8) -> list[dict[str, Any]]:
    """全部色带 + 几个色标：前端列下拉时要画色条，不能让前端另抄一份色带表。"""
    try:
        from rio_tiler.colormap import cmap
    except ImportError:
        return []
    ramps = []
    for name in sorted(cmap.list()):
        colors = _ramp_colors(name, steps)
        if colors:
            ramps.append({"name": name, "colors": colors})
    return ramps


def _legend(spec: render.RenderSpec, path: str) -> dict[str, Any]:
    try:
        kind = render.legend_kind(spec)
    except render.GeoError:
        return {"kind": "none"}
    cfg = spec.to_config()
    keep = ("colormap", "colors", "labels", "breaks", "palette", "rescale")
    legend = {"kind": kind, **{k: cfg[k] for k in keep if k in cfg}}
    if kind == "ramp" and "colors" not in cfg:
        # 连续色带只存了名字（viridis…）：把颜色解析出来带下去，图例和预览才画得对
        colors = _ramp_colors(cfg.get("colormap"))
        if colors:
            legend["colors"] = colors
    if kind == "entries" and isinstance(cfg.get("colors"), dict):
        # 逐值指定：config 里是 {值: 色}，图例要的是按值排好的数组——
        # 让前端只认 entries 一种形状，别让它自己去拆 colors。
        pairs: list[tuple[int, str]] = []
        for key, color in (cfg["colors"] or {}).items():
            try:
                pairs.append((int(key), str(color)))
            except (TypeError, ValueError):
                continue
        if pairs:
            legend["entries"] = [{"value": value, "color": color}
                                 for value, color in sorted(pairs)]
    if kind == "entries" and "colors" not in cfg:
        if cfg.get("use_file_palette"):
            # 色板在文件里：图例得从元数据导出，前端不许自己去读 tif
            entries = _palette_entries(path)
        else:
            # 唯一值 + 按色带上色：条目颜色和瓦片一样从 unique_rgb 来
            entries = _ramp_entries(path, cfg.get("colormap"))
        if entries:
            legend["entries"] = entries
    if legend.get("entries"):
        # 起了名的才带 label 这个键（DTO 向后兼容：没别名时形状和以前一模一样）。
        # 值 -> 名字跟着渲染一起下来，前端不用再拿 labels 字典去对键。
        aliases = cfg.get("labels") if isinstance(cfg.get("labels"), dict) else {}
        legend["entries"] = [
            {**entry, **({"label": str(aliases[str(entry["value"])])}
                         if aliases.get(str(entry["value"])) else {})}
            for entry in legend["entries"]
        ]
    return legend


# ------------------------------------------------------------------ catalog

CATALOG = Catalog()
# 服务注册表：真源之外的另一个真源（服务定义要活过刷新），落 .minigis/services.json
SERVICES = ServiceStore()


def _mount_env_roots() -> None:
    """启动时按 MINIGIS_ROOTS 挂目录（os.pathsep 分隔）；坏路径只警告，不拦启动。"""
    raw = os.environ.get("MINIGIS_ROOTS", "")
    for item in (part for part in raw.split(os.pathsep) if part):
        try:
            CATALOG.mount(item)
        except OSError as exc:
            print(f"[gisserver] 跳过 {item}：{exc}")


_mount_env_roots()


def _catalog_failure(exc: Exception) -> HTTPException:
    """catalog 的异常谱系翻成状态码：冲突 409、没有 404、参数 422、其余 500。"""
    if isinstance(exc, HTTPException):
        return exc                      # _need_path 这些自己抛的，别被二次包装成 500
    if isinstance(exc, FileExistsError):
        return HTTPException(409, str(exc))
    if isinstance(exc, FileNotFoundError):
        return HTTPException(404, str(exc))
    if isinstance(exc, NotADirectoryError):
        return HTTPException(400, str(exc))
    if isinstance(exc, KeyError):
        return HTTPException(404, f"目录未挂载：{exc}")
    if isinstance(exc, ValueError):
        return HTTPException(422, str(exc))
    return HTTPException(500, str(exc))


def _need_path(body: dict[str, Any]) -> str:
    path = body.get("path")
    if not isinstance(path, str) or not path.strip():
        raise HTTPException(422, "path 必填（字符串）")
    return path


def _need_vector(path: str) -> None:
    """矢量端点只吃白名单里的矢量后缀：栅格进来直接 400，别让它变成 500。"""
    if not Path(path).exists():
        raise HTTPException(404, f"文件不存在：{path}")
    if CATALOG.RULE.kind_of(Path(path).name) != "vector":
        raise HTTPException(400, f"不是矢量文件：{Path(path).name}（走 /api/spec 看栅格）")


def _need_raster(path: str) -> None:
    """栅格属性端点只吃白名单里的栅格后缀；矢量进来 400 并指路。"""
    if not Path(path).exists():
        raise HTTPException(404, f"文件不存在：{path}")
    if CATALOG.RULE.kind_of(Path(path).name) != "raster":
        raise HTTPException(400, f"不是栅格文件：{Path(path).name}（矢量走 /api/vector/info）")


@app.get("/api/catalog")
def api_catalog() -> dict[str, Any]:
    """面板启动先打这一枪：有哪些根、各有多少资源。"""
    return {"roots": [r.as_posix() for r in CATALOG.roots],
            "counts": CATALOG.view().counts}


@app.get("/api/catalog/browse")
def api_catalog_browse(path: str | None = None) -> dict[str, Any]:
    """选文件夹用的目录树。

    没给 path 就是"此电脑"：Windows 列盘符，其它系统列 `/`。
    给了 path 必须存在且是目录；只列子目录（选文件夹不需要看文件），
    但会报这个目录里有多少个文件，方便判断"这是不是我要的那层"。
    """
    roots = [r.as_posix() for r in CATALOG.roots]

    if not path:
        if os.name == "nt":
            entries = [{"name": f"{ch}:", "path": f"{ch}:/", "type": "dir", "mounted": False}
                       for ch in string.ascii_uppercase if Path(f"{ch}:\\").exists()]
        else:
            entries = [{"name": "/", "path": "/", "type": "dir", "mounted": False}]
        return {"path": None, "parent": None, "entries": entries, "roots": roots,
                "files": 0, "truncated": False}

    target = Path(path).expanduser()
    if not target.exists():
        raise HTTPException(404, f"目录不存在：{target}")
    if not target.is_dir():
        raise HTTPException(400, f"不是目录：{target}")

    entries: list[dict[str, Any]] = []
    files = 0
    truncated = False
    try:
        for child in sorted(target.iterdir(), key=lambda item: item.name.lower()):
            if child.is_dir():
                if child.name.startswith(".") or child.name.lower() in HIDDEN_DIRS:
                    continue
                if len(entries) >= BROWSE_LIMIT:
                    truncated = True
                    continue
                entries.append({"name": child.name, "path": child.as_posix(),
                                "type": "dir", "mounted": child.as_posix() in roots})
            elif child.is_file():
                files += 1
    except PermissionError as exc:
        raise HTTPException(403, f"没有权限读这个目录：{target}（{exc.strerror}）") from exc

    parent = target.parent.as_posix()
    if parent == target.as_posix():
        parent = None
    return {"path": target.as_posix(), "parent": parent, "entries": entries,
            "roots": roots, "files": files, "truncated": truncated}


@app.get("/api/catalog/view")
def api_catalog_view(root: str | None = None) -> dict[str, Any]:
    try:
        return CATALOG.view(root).to_dict()
    except Exception as exc:                       # noqa: BLE001 — 统一映射，见 _catalog_failure
        raise _catalog_failure(exc) from exc


@app.post("/api/catalog/mount")
def api_catalog_mount(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    try:
        CATALOG.mount(_need_path(body))
    except Exception as exc:                       # noqa: BLE001
        raise _catalog_failure(exc) from exc
    return {"roots": [r.as_posix() for r in CATALOG.roots]}


@app.post("/api/catalog/unmount")
def api_catalog_unmount(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    try:
        CATALOG.unmount(_need_path(body))
    except Exception as exc:                       # noqa: BLE001
        raise _catalog_failure(exc) from exc
    return {"roots": [r.as_posix() for r in CATALOG.roots]}


@app.post("/api/catalog/inspect")
def api_catalog_inspect(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    path = _need_path(body)
    if CATALOG.RULE.kind_of(Path(path).name) == "vector":
        raise HTTPException(400, "矢量不走 inspect（概览那套只对栅格有意义），看 /api/vector/state")
    try:
        return CATALOG.inspect(path).to_dict()
    except Exception as exc:                       # noqa: BLE001
        raise _catalog_failure(exc) from exc


@app.post("/api/catalog/convert")
def api_catalog_convert(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    """生成概览 / 转 COG。可能真要跑几秒（9MB 双线性也就 5s），所以是同步 def，让 FastAPI 丢线程池。"""
    factors = body.get("factors")
    if factors is not None:
        if not isinstance(factors, list) or not all(isinstance(f, int) for f in factors):
            raise HTTPException(422, "factors 必须是整数数组，如 [2, 4, 8]")
        factors = tuple(factors)
    resampling = body.get("resampling")
    if resampling is not None and not isinstance(resampling, str):
        raise HTTPException(422, "resampling 必须是字符串")
    dest = body.get("dest")
    if dest is not None and not isinstance(dest, str):
        raise HTTPException(422, "dest 必须是字符串")
    try:
        result = CATALOG.convert(_need_path(body), mode=body.get("mode", "auto"),
                                 factors=factors, resampling=resampling,
                                 dest=dest, overwrite=bool(body.get("overwrite", False)))
    except Exception as exc:                       # noqa: BLE001
        raise _catalog_failure(exc) from exc
    return result.to_dict()


@app.post("/api/catalog/delete")
def api_catalog_delete(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    path = _need_path(body)
    try:
        result = CATALOG.delete(path, keep_sidecars=bool(body.get("keep_sidecars", False)))
    except Exception as exc:                       # noqa: BLE001
        raise _catalog_failure(exc) from exc
    # 真源没了，指向它的服务就是失效的；走前端的删除顺手级联清掉
    return result.to_dict() | {"services_removed": SERVICES.delete_by_path(path)}


# ------------------------------------------------------------------ 服务层
#
# 服务是入图的唯一入口：图层只认服务 id，不认文件路径。
#   local     真源 + 渲染；属性从真源继承，渲染可改（rev +1）
#   external  粘进来的 XYZ 模板；只读，没有属性，URL 就是全部事实
# 瓦片地址 /api/services/{id}/tiles/...?rev=N 里带 rev 只为破缓存，渲染参数不进 URL。


def _need_service(sid: str):
    service = SERVICES.get(sid)
    if service is None:
        raise HTTPException(404, "服务不存在（可能已被删除）")
    return service


def _service_source(service) -> Path:
    """本地服务指向的真源；文件没了就 404——失效是常态，不在这里做数据完整性兜底。"""
    if service.source != "local" or service.path is None:
        raise HTTPException(400, "外部服务没有真源，也没有渲染参数可算")
    if service.kind != "raster":
        raise HTTPException(400, "矢量服务没有渲染参数；要素走 /api/vector")
    if not service.path.exists():
        raise HTTPException(404, f"服务指向的真源不在了：{service.path.as_posix()}")
    return service.path


def _bands_ok(path: Path, raw: Any) -> None:
    """渲染里点的波段号不能超过文件实际波段数，否则要到出瓦片时才炸。"""
    if not raw:
        return
    spec = render.parse_render(raw, shape="config", strict=True)
    bands = detect(path).bands_count
    over = [b for b in spec.base.bands if b > bands]
    if over:
        raise HTTPException(422, f"渲染用了第 {over} 波段，这份数据只有 {bands} 个波段")


def _need_publishable(path: str) -> str:
    """发布前的门槛：栅格要现在就能出图（有概览或小到不用），矢量要能读。

    返回 kind —— 服务要记住自己是矢量还是栅格，否则前端拿到服务不知道
    该要 spec 还是要要素。
    """
    target = Path(path)
    if not target.exists():
        raise HTTPException(404, f"文件不存在：{path}")
    kind = CATALOG.RULE.kind_of(target.name)
    if kind == "vector":
        CATALOG.vector(path)                     # 坏文件在这里就报，别等前端要要素
        return "vector"
    if kind != "raster":
        raise HTTPException(400, f"不认识的数据类型：{target.name}")
    state = CATALOG.inspect(path)
    if not state.ready:
        raise HTTPException(422, f"还不能发布：{state.advice or '缺少概览层'}")
    return "raster"


@app.get("/api/services")
def api_services(path: str | None = None) -> dict[str, Any]:
    """服务列表。stale=True 表示真源已经不在了（服务还留着，点开才 404）。"""
    items = SERVICES.all()
    if path:
        target = Path(path).expanduser()
        items = [s for s in items if s.path is not None and s.path == target]
    return {"services": [s.to_dict() for s in items],
            "home": SERVICES.path.parent.as_posix()}


@app.post("/api/services")
def api_service_create(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    path = body.get("path")
    url = body.get("url")
    has_path = isinstance(path, str) and path.strip()
    has_url = isinstance(url, str) and url.strip()
    if not has_path and not has_url:
        raise HTTPException(422, "path 或 url 必填：前者从目录发布，后者粘 XYZ 模板")
    if has_path:
        kind = _need_publishable(path)
        if kind == "raster":
            render_raw = body.get("render")
            _bands_ok(Path(path).expanduser(), render_raw)
            # 服务的渲染必须是**具体值**，不能是"到时候再说"：没给就现在算推荐档存下来。
            # 否则 render=None 会让 mode/rev/图例三处都变成"看情况"，服务就不再是自洽的身份。
            if not render_raw:
                render_raw = _auto(str(Path(path).expanduser())).to_config()
        elif body.get("render"):
            raise HTTPException(422, "矢量服务没有渲染参数（描边/填充是图层的事）")
        else:
            render_raw = body.get("render")
    else:
        render_raw = body.get("render")
    service = SERVICES.create(path=path if has_path else None,
                              url=url if has_url else None,
                              render_raw=render_raw,
                              name=(body.get("name") or None))
    return service.to_dict()


@app.patch("/api/services/{sid}")
def api_service_update(sid: str, body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    service = _need_service(sid)
    render_raw = UNSET
    if "render" in body and service.source == "external":
        raise HTTPException(422, "外部服务没有渲染参数可改（URL 就是它的全部事实）")
    if "render" in body and service.source == "local":
        if service.kind != "raster":
            raise HTTPException(422, "矢量服务没有渲染参数")
        raw = body.get("render")
        if raw is None:
            # 传 null = 回到推荐档：也是当场算成具体值，不存"回头看"的空档
            if service.path is None:
                raise HTTPException(422, "这个服务没有真源，算不出推荐渲染")
            raw = _auto(str(service.path)).to_config()
        if service.path is not None:
            _bands_ok(service.path, raw)
        render_raw = raw
    try:
        changed = SERVICES.update(
            sid,
            render_raw=render_raw,
            name=body["name"] if "name" in body else UNSET,
            legend_raw=body["legend"] if "legend" in body else UNSET,
        )
    except KeyError:
        raise HTTPException(404, "服务不存在（可能已被删除）") from None
    return changed.to_dict()


@app.delete("/api/services/{sid}")
def api_service_delete(sid: str) -> dict[str, Any]:
    if not SERVICES.delete(sid):
        raise HTTPException(404, "服务不存在（可能已被删除）")
    return {"deleted": True, "id": sid}


@app.get("/api/services/{sid}/spec")
def api_service_spec(sid: str) -> dict[str, Any]:
    """服务自己那份 spec：渲染参数来自服务，不是调用方；没有就退回推荐档。"""
    service = _need_service(sid)
    path = _service_source(service)
    spec = (render.parse_render(service.render, strict=True) if service.render
            else _auto(str(path)))
    return {"service": service.to_dict(), "path": path.as_posix(),
            "render_helper": "none" if service.render else "recommend",
            "config": spec.to_config(), "query": spec.to_query(),
            "legend": _legend(spec, str(path)), "meta": _meta(str(path))}


@app.get("/api/services/{sid}/tiles/{z}/{x}/{y}.png")
def api_service_tile(sid: str, z: int, x: int, y: int) -> Response:
    """服务瓦片：rev 只当缓存键，永远按当前渲染出图（旧 rev 的 URL 不会再被请求）。"""
    service = _need_service(sid)
    path = _service_source(service)
    spec = (render.parse_render(service.render, strict=True) if service.render
            else _auto(str(path)))
    return _fetch(_titiler_url(str(path), spec, f"/tiles/WebMercatorQuad/{z}/{x}/{y}.png"))


@app.get("/api/classify")
def api_classify(path: str | None = None, band: int = 1,
                 method: str = "jenks", classes: int = 5) -> dict[str, Any]:
    """分级断点：等间距 / 分位数 / 自然间断，从抽样像元里算。

    前端只有 p2/p50/p98 几个汇总值，插不出真的自然间断；断点必须回到像元上算。
    像元取自 `snapshot()`：和属性面板、图例同一份抽样，换方法/段数不再重读一遍。
    """
    from minigis.catalog.info import snapshot
    from minigis.core import classify

    target = path or str(DEMO)
    snap = snapshot(target)
    if band < 1 or band > snap.bands:
        raise HTTPException(422, f"波段 {band} 不存在（这份数据只有 {snap.bands} 个）")
    values = snap.valid(band)
    try:
        breaks = classify.breaks(values, method=method, classes=classes)
    except classify.ClassifyError as exc:
        raise HTTPException(422, str(exc)) from exc
    return {"path": target, "band": band, "method": method,
            "classes": len(breaks) - 1, "breaks": breaks,
            "sampled": int(values.size)}


@app.get("/api/classify/methods")
def api_classify_methods() -> dict[str, Any]:
    from minigis.core import classify

    return {"methods": [{"id": key, "label": classify.METHOD_LABEL[key]}
                        for key in classify.METHODS],
            "min": classify.MIN_CLASSES, "max": classify.MAX_CLASSES}


@app.get("/api/ramps")
def api_ramps(steps: int = 8, name: str | None = None) -> dict[str, Any]:
    """色带清单：名字 + 几个色标。前端拿它画下拉里的色条，不自己维护色带表。

    `name` 给了就只算这一条（分级要按段数取色，别为 5 个色拉回 211 项）。
    """
    steps = max(3, min(256, steps))
    if name:
        colors = _ramp_colors(name, steps)
        if not colors:
            raise HTTPException(422, f"色带不存在：{name}")
        return {"ramps": [{"name": name, "colors": colors}], "steps": steps}
    return {"ramps": _ramp_list(steps), "steps": steps}


# ------------------------------------------------------------------ 路由

@app.get("/healthz")
def healthz() -> dict[str, Any]:
    return {"ok": True, "titiler": TITILER, "demo": str(DEMO),
            "roots": [r.as_posix() for r in CATALOG.roots]}


@app.get("/api/spec")
def api_spec(path: str | None = None,
             render_raw: str | None = Query(None, alias="render")) -> dict[str, Any]:
    path = path or str(DEMO)
    spec, helper = _spec(path, render_raw)
    return {"path": path, "render_helper": helper,
            "config": spec.to_config(), "query": spec.to_query(),
            "legend": _legend(spec, path), "meta": _meta(path)}


@app.get("/api/legend")
def api_legend(path: str | None = None,
               render_raw: str | None = Query(None, alias="render")) -> dict[str, Any]:
    """按一份**没保存的** render 算图例内容：表单草稿态的预览走这里。

    前端自己按色带给唯一值分色是错的（要和瓦片同一套规则），所以草稿也回来问一次。
    像元走 snapshot，问多少次都不重读文件。
    """
    path = path or str(DEMO)
    spec, helper = _spec(path, render_raw)
    _need_raster(path)
    return {"path": path, "render_helper": helper,
            "config": spec.to_config(), "legend": _legend(spec, path)}


@app.get("/api/quick")
def api_quick(path: str | None = None) -> dict[str, Any]:
    return api_spec(path, None)


@app.get("/api/url")
def api_url(path: str | None = None,
            render_raw: str | None = Query(None, alias="render")) -> dict[str, Any]:
    path = path or str(DEMO)
    spec, helper = _spec(path, render_raw)
    url = _titiler_url(path, spec, "/tiles/WebMercatorQuad/{z}/{x}/{y}.png")
    return {"render_helper": helper, "titiler_url": url}


@app.get("/api/bounds")
def api_bounds(path: str | None = None) -> dict[str, Any]:
    import rasterio
    from rasterio.crs import CRS
    from rasterio.warp import transform_bounds

    path = path or str(DEMO)
    with rasterio.open(path) as src:
        west, south, east, north = transform_bounds(
            src.crs, CRS.from_epsg(4326), *src.bounds, densify_pts=21)
    return {"bounds": [[south, west], [north, east]]}


@app.get("/api/preview")
def api_preview(path: str | None = None,
                render_raw: str | None = Query(None, alias="render")) -> Response:
    path = path or str(DEMO)
    spec, _helper = _spec(path, render_raw)
    return _fetch(_titiler_url(path, spec, "/preview"))


@app.get("/api/tiles/{z}/{x}/{y}.png")
def api_tile(z: int, x: int, y: int,
             path: str | None = None,
             render_raw: str | None = Query(None, alias="render")) -> Response:
    path = path or str(DEMO)
    spec, _helper = _spec(path, render_raw)
    suffix = f"/tiles/WebMercatorQuad/{z}/{x}/{y}.png"
    return _fetch(_titiler_url(path, spec, suffix))


@app.get("/api/vector/state")
def api_vector_state(path: str | None = None, layer: str | None = None) -> dict[str, Any]:
    """矢量详情：坐标系、字段、层清单、当前层要素数。不读几何，面板选中时用。"""
    target = path or str(DEMO)
    _need_vector(target)
    try:
        return CATALOG.vector(target, layer).to_dict()
    except Exception as exc:                       # noqa: BLE001
        raise _catalog_failure(exc) from exc


@app.get("/api/vector")
def api_vector(path: str | None = None,
               layer: str | None = None,
               limit: int = CATALOG.VECTOR_LIMIT,
               simplify: float | None = None) -> dict[str, Any]:
    """矢量入图：状态 + 要素页。要素已转 EPSG:4326，前端直接丢给 Leaflet。

    limit 默认 2000（够画一张图），上限 VECTOR_MAX；多出来的部分由
    truncated 说明，不假装给了全量。simplify 是抽稀容差（度）。
    """
    target = path or str(DEMO)
    _need_vector(target)
    try:
        state = CATALOG.vector(target, layer)
        page = CATALOG.features(target, layer=state.layer, limit=limit, simplify=simplify)
    except Exception as exc:                       # noqa: BLE001
        raise _catalog_failure(exc) from exc
    return {"path": target, "state": state.to_dict(), "features": page.to_dict()}


@app.get("/api/raster/info")
def api_raster_info(path: str | None = None) -> dict[str, Any]:
    """栅格属性面板：网格/结构 + 每波段抽样统计 + 取值画像。

    统计是抽样（最粗概览或长边约 512 的降采样），响应里带 sample_factor /
    sample_pixels；别把它当全量真值用。
    """
    target = path or str(DEMO)
    _need_raster(target)
    try:
        return CATALOG.raster_info(target).to_dict()
    except Exception as exc:                       # noqa: BLE001
        raise _catalog_failure(exc) from exc


@app.get("/api/vector/info")
def api_vector_info(path: str | None = None, layer: str | None = None) -> dict[str, Any]:
    """矢量属性面板：基本信息 + 点/线/面构成 + 字段表（不读属性行）。"""
    target = path or str(DEMO)
    _need_vector(target)
    try:
        return CATALOG.vector_info(target, layer).to_dict()
    except Exception as exc:                       # noqa: BLE001
        raise _catalog_failure(exc) from exc


@app.get("/api/vector/table")
def api_vector_table(path: str | None = None, layer: str | None = None,
                     offset: int = 0, limit: int = CATALOG.TABLE_LIMIT) -> dict[str, Any]:
    """属性表一页：不含几何，offset/limit 分页，limit 上限 TABLE_MAX。

    越界翻页给空页 + total，不报错——前端把"最后一页"翻过去是正常操作。
    """
    target = path or str(DEMO)
    _need_vector(target)
    try:
        return CATALOG.vector_table(target, layer=layer,
                                    offset=offset, limit=limit).to_dict()
    except Exception as exc:                       # noqa: BLE001
        raise _catalog_failure(exc) from exc


@app.get("/")
def index() -> FileResponse:
    built = DIST / "index.html"
    if not built.exists():
        raise HTTPException(500, f"缺前端产物：先 `pnpm -C frontend build`（期望 {built}）")
    return FileResponse(built, media_type="text/html")


@app.get("/assets/{name}")
def asset(name: str) -> FileResponse:
    """Vite 产物的静态托管。名字里不许有路径分隔符，杜绝 ../ 穿越。"""
    if not name or "/" in name or "\\" in name:
        raise HTTPException(404, "unknown asset")
    target = DIST / "assets" / name
    if not target.is_file():
        raise HTTPException(404, "unknown asset")
    return FileResponse(target)


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="127.0.0.1", port=int(os.environ.get("PORT", 8001)))
