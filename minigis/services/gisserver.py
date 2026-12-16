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
import time
import urllib.error
import urllib.parse
import urllib.request
from functools import lru_cache
from collections import OrderedDict
from pathlib import Path
import threading
from typing import Any, Final

from fastapi import Body, FastAPI, HTTPException, Query
from fastapi.responses import FileResponse, JSONResponse, Response
from starlette.middleware.cors import CORSMiddleware
from starlette.requests import Request

from minigis.catalog import (
    Catalog, MAP_UNSET, MapDoc, MapError, MapLayer, MapStore, Snapshot,
    ServiceError, ServiceStore, ShareStore, UNSET, parse_chart_spec,
    parse_map_charts, parse_map_layers, parse_map_tables, parse_map_view, raster_brief,
)
from minigis.catalog.scan import Rule
from minigis import render, tools
from minigis.core import primitives, rasterslv
from minigis.core.rasterslv import detect

ROOT = Path(__file__).resolve().parents[2]          # E:\github\minigis
# 前端产物：frontend/ 用 pnpm build 生成。只认这一份，不再留旧单页兜底——
# 两份前端会让人分不清"看到的是哪个版本"。
DIST = Path(__file__).resolve().parents[1] / "webui" / "dist"
DEMO = Path(os.environ.get("MINIGIS_DEMO") or ROOT / "test_data" / "2019_autumn.cog.tif")
# 表的演示档：catalog 挂上 test_data 时它是第一张能被认出来的表（没有就 404，正常）
DEMO_TABLE = Path(os.environ.get("MINIGIS_DEMO_TABLE") or ROOT / "test_data" / "cities.csv")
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


@app.exception_handler(MapError)
def _bad_map(_req: Request, exc: MapError) -> JSONResponse:
    """地图层的参数问题（层里缺 service、view 越界、opacity 不是数）也是 422。"""
    return JSONResponse({"detail": str(exc)}, status_code=422)


# ------------------------------------------------------------------ 参数装配

@lru_cache(maxsize=16)
def _auto(path: str) -> render.RenderSpec:
    """默认档：quick_render 要读一遍最粗 ovr，同一文件在一块画布里会被问几百次，缓存住。"""
    return render.RenderHelper.quick_render(_probe(path))


def _probe(path: str) -> render.QuickProbe:
    """给默认档备料：波段数 / 自带色表 / 最粗 ovr 上的逐波段有效值。

    取数是 IO 的事，规则在 RenderHelper——这里只把两半接起来。
    """
    meta = detect(path)
    take = min(meta.bands_count, 3)
    arr, _factor = rasterslv.sample(path, bidx=tuple(range(1, take + 1)))
    rows = tuple(row[primitives.nodata_mask(row, meta.nodata)] for row in arr)
    return render.QuickProbe(bands=meta.bands_count, rows=rows,
                             palette=bool(meta.palette))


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


@lru_cache(maxsize=64)
def _expr_stats(path: str, expression: str) -> tuple[tuple[float, float] | None, ...]:
    """公式每一段的 p2/p98：算一次缓存住（同一公式在一块画布里会被问上百次）。"""
    return tuple(render.expression.spans(path, expression))


def _row(path: str, expression: str = "") -> dict[str, Any]:
    """给 to_titiler 的兜底统计：只有"没给拉伸"的 spec 才用得上。

    值走 `snapshot()`（采样一次、各处共用），不在这里再读一遍像元。
    `expr` 是公式自己的 p2/p98：表达式出图不能借某个波段的跨度（NDVI 是 -1..1）。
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
    out: dict[str, Any] = {"nodata": snap.meta.nodata, "stats": stats}
    if expression:
        spans = _expr_stats(path, expression)
        out["expr"] = [{"p2": s[0], "p98": s[1]} if s else None for s in spans]
    return out


def _titiler_url(path: str, spec: render.RenderSpec, suffix: str) -> str:
    row = None if spec.base.stretch.spans else _row(path, spec.base.expression)
    params = spec.to_titiler(source=path, row=row)
    return f"{TITILER}{suffix}?" + urllib.parse.urlencode(params)


# 本地服务的瓦片缓存：一块瓦片是 (sid, rev, z, x, y) 的纯函数。
# 浏览器缓存管不到的场合（换 rev 前同 rev 的另一张画布、被丢弃后重发的请求）
# 由这一层兜住——镶嵌一块瓦片要打开几个 GB 的源，重算一次是几百毫秒到几秒。
TILE_TTL: Final = 300                        # 秒；rev 变了 URL 就变，这个值只是兜底
TILE_CACHE_BYTES: Final = 128 * 1024 * 1024


class _TileCache:
    '''按字节预算的 LRU，只装瓦片字节串；线程安全（uvicorn 的线程池会并发进来）。'''

    def __init__(self, limit: int = TILE_CACHE_BYTES) -> None:
        self._limit = limit
        self._bytes = 0
        self._items: OrderedDict[tuple, tuple[bytes, str]] = OrderedDict()
        self._lock = threading.Lock()

    def get(self, key: tuple) -> tuple[bytes, str] | None:
        with self._lock:
            hit = self._items.pop(key, None)
            if hit is None:
                return None
            self._items[key] = hit                       # 命中的挪到队尾
            return hit

    def put(self, key: tuple, body: bytes, media_type: str) -> None:
        if len(body) > self._limit // 8:                 # 一张巨图不配挤掉整柜缓存
            return
        with self._lock:
            old = self._items.pop(key, None)
            if old is not None:
                self._bytes -= len(old[0])
            self._items[key] = (body, media_type)
            self._bytes += len(body)
            while self._bytes > self._limit and self._items:
                _, (gone, _kind) = self._items.popitem(last=False)
                self._bytes -= len(gone)

    def clear(self) -> None:
        with self._lock:
            self._items.clear()
            self._bytes = 0


TILES = _TileCache()


def _tile_response(key: tuple, url: str) -> Response:
    '''先问缓存，没有就去 titiler 要一张，拿到就存（只存成功的响应）。'''
    hit = TILES.get(key)
    if hit is not None:
        body, media = hit
        return Response(content=body, media_type=media,
                        headers={"Cache-Control": f"public, max-age={TILE_TTL}, immutable",
                                 "X-Minigis-Cache": "hit"})
    response = _fetch(url, cache=TILE_TTL)
    TILES.put(key, response.body, response.media_type)
    return response


def _fetch(url: str, *, cache: float | None = None) -> Response:
    """要一张 titiler 的图，原样转给前端。

    `cache` 给秒数时带 Cache-Control：瓦片是 (URL 全参数 + rev) 的纯函数，
    rev 一变 URL 就变，所以同一个 URL 可以放心让浏览器长期复用——
    拖走再拖回来不该重新打开几个 GB 的源。
    """
    try:
        with urllib.request.urlopen(url, timeout=60) as resp:
            headers = {}
            if cache:
                headers["Cache-Control"] = f"public, max-age={int(cache)}, immutable"
            return Response(content=resp.read(),
                            media_type=resp.headers.get_content_type(),
                            headers=headers)
    except urllib.error.HTTPError as exc:
        body = exc.read()[:400].decode("utf-8", "replace")
        raise HTTPException(exc.code, f"titiler 返回 {exc.code}：{body}") from exc
    except urllib.error.URLError as exc:
        raise HTTPException(502, f"连不上 ttserver（{TITILER}）：{exc.reason}") from exc


# ------------------------------------------------------------------ catalog

CATALOG = Catalog()
# 服务注册表：真源之外的另一个真源（服务定义要活过刷新），落 .minigis/services.json
SERVICES = ServiceStore()
# 地图（视图）与分享：只存服务 id，分享 token 的作用域是"一组引用"
MAPS = MapStore()
SHARES = ShareStore()


def _mount_env_roots() -> None:
    """启动时按 MINIGIS_ROOTS 挂目录（os.pathsep 分隔）；坏路径只警告，不拦启动。

    默认空间永远排在最前面：没连任何文件夹时，界面上至少有一个能放东西、能存图的地方。
    它就是个普通目录，用户也可以不往里面放东西——它只是"一定有"。
    """
    try:
        CATALOG.mount(MAPS.ensure_space())
    except OSError as exc:
        print(f"[gisserver] 默认空间挂不上（{MAPS.space}）：{exc}")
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


def _need_table(path: str) -> None:
    """表端点只吃白名单里的表格后缀：别的进来直接 400 并指路。"""
    if not Path(path).exists():
        raise HTTPException(404, f"文件不存在：{path}")
    if CATALOG.RULE.kind_of(Path(path).name) != "table":
        raise HTTPException(400, f"不是表格文件：{Path(path).name}（走 /api/raster/info 或 /api/vector/info）")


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


def _need_raster_like(path: str) -> None:
    """图例/属性这一类"读像元"的端点：栅格与镶嵌都吃（镶嵌借首源）。"""
    _need_raster_or_mosaic(path, "/api/vector/info")


def _need_raster_or_mosaic(path: str, hint: str) -> None:
    if not Path(path).exists():
        raise HTTPException(404, f"文件不存在：{path}")
    kind = CATALOG.RULE.kind_of(Path(path).name)
    if kind not in ("raster", "mosaic"):
        raise HTTPException(400, f"不是栅格文件：{Path(path).name}（{hint}）")


def _raster_source(path: str) -> str:
    """要读像元的端点（spec / 图例 / 预览 / 统计）对镶嵌该打开哪个文件。

    索引本身没有像元，但 build 保证了源同波段、全是 COG——第一块源就是整份
    镶嵌的像元口径。返回的是"读哪里"，不是"这是谁"：路径对外仍是那份 .mosjson。
    """
    if Path(path).suffix.lower() in Rule.MOSAIC:
        first, _count = _mosaic_first(Path(path))
        return str(first)
    return path


@app.get("/api/catalog")
def api_catalog() -> dict[str, Any]:
    """面板启动先打这一枪：有哪些根、各有多少资源。"""
    return {"roots": [r.as_posix() for r in CATALOG.roots],
            "counts": CATALOG.view().counts}


@app.get("/api/catalog/browse")
def api_catalog_browse(path: str | None = None, files: bool = False) -> dict[str, Any]:
    """目录树。选文件夹和选文件共用这一条。

    没给 path 就是"此电脑"：Windows 列盘符，其它系统列 `/`。
    给了 path 必须存在且是目录。`files=false` 只列子目录（选文件夹），
    `files=true` 把白名单里的栅格/矢量也列出来（选数据集）——判据仍是
    Rule.kind_of 那一条，不在这里另立一套后缀表。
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
    data: list[dict[str, Any]] = []
    file_count = 0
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
                file_count += 1
                kind = CATALOG.RULE.kind_of(child.name) if files else None
                if kind is not None and len(data) < BROWSE_LIMIT:
                    data.append({"name": child.name, "path": child.as_posix(),
                                 "type": "file", "kind": kind,
                                 "size": child.stat().st_size})
    except PermissionError as exc:
        raise HTTPException(403, f"没有权限读这个目录：{target}（{exc.strerror}）") from exc

    parent = target.parent.as_posix()
    if parent == target.as_posix():
        parent = None
    return {"path": target.as_posix(), "parent": parent,
            "entries": entries + data,
            "roots": roots, "files": file_count, "truncated": truncated}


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
    kind = CATALOG.RULE.kind_of(Path(path).name)
    if kind == "vector":
        raise HTTPException(400, "矢量不走 inspect（概览那套只对栅格有意义），看 /api/vector/state")
    if kind == "table":
        raise HTTPException(400, "表不走 inspect（没有概览这回事），看 /api/table/state")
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


@app.post("/api/mosaic")
def api_mosaic(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    """镶嵌：一组 COG -> 一份 .mosjson，并当场发布成服务（服务是入图的唯一入口）。

    产物不是像素，是"哪个瓦片找哪几个文件"的索引；渲染参数从第一块继承
    （源文件的波段数在 build 里已经校验过一致），所以发布后它就是一份栅格服务。
    """
    from minigis.catalog import mosaic as mosaic_index

    paths = body.get("paths")
    if not isinstance(paths, list) or not all(isinstance(p, str) and p.strip() for p in paths):
        raise HTTPException(422, "paths 必须是文件路径数组（至少两个 COG）")
    dest = body.get("dest")
    if dest is not None and not isinstance(dest, str):
        raise HTTPException(422, "dest 必须是字符串")
    try:
        made = mosaic_index.build(paths, dest=dest or None,
                                  overwrite=bool(body.get("overwrite", False)))
    except mosaic_index.MosaicError as exc:
        raise HTTPException(422, str(exc)) from exc

    first = made.sources[0].as_posix()
    service = SERVICES.create(path=made.path, kind="mosaic",
                              render_raw=_auto(first).to_config(),
                              name=body.get("name") or made.path.stem)
    return {"mosaic": made.to_dict(), "service": service.to_dict()}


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
    """本地服务指向的真源；文件没了就 404——失效是常态，不在这里做数据完整性兜底。

    镶嵌服务的"真源"是那份 .mosjson（索引），像素在它列的文件里。
    """
    if service.source != "local" or service.path is None:
        raise HTTPException(400, "外部服务没有真源，也没有渲染参数可算")
    if service.kind not in ("raster", "mosaic"):
        raise HTTPException(400, "矢量服务没有渲染参数；要素走 /api/vector")
    if not service.path.exists():
        raise HTTPException(404, f"服务指向的真源不在了：{service.path.as_posix()}")
    return service.path


def _mosaic_first(path: Path) -> tuple[Path, int]:
    """镶嵌的第一块源 + 块数：渲染是从单文件继承的，属性面板也要一个具体文件。"""
    from minigis.catalog import mosaic as mosaic_index

    try:
        made = mosaic_index.state(path)
    except mosaic_index.MosaicError as exc:
        raise HTTPException(422, str(exc)) from exc
    if not made.sources:
        raise HTTPException(422, f"{path.name} 里一块源都没有")
    return made.sources[0], len(made.sources)


def _bands_ok(path: Path, raw: Any) -> None:
    """渲染里点的波段号不能超过文件实际波段数，否则要到出瓦片时才炸。

    表达式也算引用：`(b4-b3)/(b4+b3)` 打在单波段影像上，报错要报在填公式那一刻，
    不是等瓦片请求进来才 500（rio-tiler 那时只会说 band index out of range）。
    """
    if not raw:
        return
    spec = render.parse_render(raw, shape="config", strict=True)
    bands = detect(path).bands_count
    over = [b for b in spec.base.bands if b > bands]
    if spec.base.expression:
        over += [b for b in render.expression.indexes(spec.base.expression) if b > bands]
    if over:
        raise HTTPException(422, f"渲染用了第 {sorted(set(over))} 波段，"
                                f"这份数据只有 {bands} 个波段")


def _need_publishable(path: str) -> str:
    """发布前的门槛：栅格要现在就能出图（有概览或小到不用），矢量要能读。

    返回 kind —— 服务要记住自己是矢量还是栅格，否则前端拿到服务不知道
    该要 spec 还是要要素。
    """
    target = Path(path)
    if not target.exists():
        raise HTTPException(404, f"文件不存在：{path}")
    if target.name.lower().endswith(".mosjson"):
        from minigis.catalog import mosaic as mosaic_index

        try:
            mosaic_index.state(target)           # 坏索引在这里就报，别等前端要瓦片
        except mosaic_index.MosaicError as exc:
            raise HTTPException(422, str(exc)) from exc
        return "mosaic"
    kind = CATALOG.RULE.kind_of(target.name)
    if kind == "map":
        raise HTTPException(422, "这是一张地图的工程文件，不是数据；要打开它就点它")
    if kind == "vector":
        CATALOG.vector(path)                     # 坏文件在这里就报，别等前端要要素
        return "vector"
    if kind == "table":
        CATALOG.table(path)                      # 读一遍表头：坏 csv / 加密 xlsx 当场报
        return "table"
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
        elif kind == "mosaic":
            first, _count = _mosaic_first(Path(path).expanduser())
            render_raw = body.get("render")
            if render_raw:
                _bands_ok(first, render_raw)
            else:
                render_raw = _auto(str(first)).to_config()
        elif kind == "table":
            if body.get("render"):
                raise HTTPException(422, "表服务没有渲染参数（表格不上地图，只当属性表与图表的源）")
            render_raw = None
        elif body.get("render"):
            raise HTTPException(422, "矢量服务没有渲染参数（描边/填充是图层的事）")
        else:
            render_raw = body.get("render")
    else:
        render_raw = body.get("render")
    service = SERVICES.create(path=path if has_path else None,
                              url=url if has_url else None,
                              render_raw=render_raw,
                              kind=kind if has_path else None,
                              name=(body.get("name") or None))
    return service.to_dict()


@app.patch("/api/services/{sid}")
def api_service_update(sid: str, body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    service = _need_service(sid)
    render_raw = UNSET
    if "render" in body and service.source == "external":
        raise HTTPException(422, "外部服务没有渲染参数可改（URL 就是它的全部事实）")
    if "render" in body and service.source == "local":
        if service.kind not in ("raster", "mosaic"):
            raise HTTPException(422, "这个服务没有渲染参数（矢量、表都不上地图渲染那一套）")
        raw = body.get("render")
        if raw is None:
            # 传 null = 回到推荐档：也是当场算成具体值，不存"回头看"的空档
            if service.path is None:
                raise HTTPException(422, "这个服务没有真源，算不出推荐渲染")
            source = _mosaic_first(service.path)[0] if service.kind == "mosaic" else service.path
            raw = _auto(str(source)).to_config()
        source = _mosaic_first(service.path)[0] if (service.kind == "mosaic" and service.path) else service.path
        if source is not None:
            _bands_ok(source, raw)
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


# ------------------------------------------------------------------ 地图与分享
#
# 地图是第四个一等对象：数据（catalog）、服务（service）、地图（maps.json）、分享（shares.json）。
# 一条硬规则：地图只存 service id，不复制 render——服务是唯一真相。
# 分享是**快照**：挂出去那一下把整份观看所需拍进 token 里，之后工作区怎么改都不动它；
# 撤销 = 删 token，快照跟着没。写路由在分享命名空间下根本不存在（POST 会 405，不是 403）。


def _need_map(mid: str):
    doc = MAPS.get(mid)
    if doc is None:
        raise HTTPException(404, "地图不存在（可能已被删除）")
    return doc


def _need_share(token: str):
    share = SHARES.get(token)
    if share is None:
        raise HTTPException(404, "分享链接不存在（可能已撤销）")
    return share


def _shares_of_map(map_id: str) -> list[str]:
    return [share.token for share in SHARES.all() if share.map_id == map_id]


def _check_new_layers(doc, layers) -> None:
    """新加的层必须指向活着的服务，且必须是能上地图的东西。

    表被明确挡在这里，不是忘了：表没有范围，它不占地图上的位置。
    一旦允许它进 layers，前端每处都要判断"这层是不是没有几何"，图表也会
    被绑到图层上——那正是"表不是地理数据"这条口径要避免的事。
    """
    known = {layer.service for layer in (doc.layers if doc else ())}
    for layer in layers:
        if layer.service in known:
            continue
        service = SERVICES.get(layer.service)
        if service is None:
            raise HTTPException(422, f"没有这个服务：{layer.service}（先发布，再放进地图）")
        if service.kind == "table":
            raise HTTPException(422, f"表不是图层：{service.name} 没有范围，不进地图（图表走另一条线）")


def _chart_table(chart) -> str:
    """图表引用的表服务 -> 真源路径。图只能从表来：别的服务没有"列"这件事。"""
    service = SERVICES.get(chart.service)
    if service is None:
        raise HTTPException(422, f"没有这个服务：{chart.service}（先发布，再挂图）")
    if service.kind != "table":
        raise HTTPException(422, f"图只能挂在表服务上：{service.name} 是{service.kind}")
    if service.path is None or service.stale:
        raise HTTPException(422, f"表服务「{service.name}」的真源不在了，图没法出数")
    return service.path.as_posix()


def _chart_data(chart) -> tuple[dict[str, Any], dict[str, Any] | None]:
    """算一张图的数据。返回 (spec, data|None)：算不出来时 data 里带 error，不炸整张图。"""
    try:
        spec = parse_chart_spec(chart.spec).to_dict()
        made = CATALOG.table_chart(_chart_table(chart), chart.spec)
    except HTTPException as exc:
        return dict(chart.spec), {"error": exc.detail}
    except Exception as exc:                       # noqa: BLE001
        return dict(chart.spec), {"error": str(exc)}
    return spec, made.to_dict()


def _check_charts(charts, doc=None) -> None:
    """保存前先算一遍：列不存在的图不该被存进文档（存了也只是每次打开都报错）。

    和 `_check_tables` 一个口径：已经在文档里的图（doc.charts 里的 id）不再重查——
    表服务被删了也不该让旧图存不回去。新加的图必须真的能画出来。
    """
    known = {chart.id for chart in doc.charts} if doc else set()
    for chart in charts:
        if chart.id in known:
            continue
        try:
            CATALOG.table_chart(_chart_table(chart), chart.spec)
        except HTTPException:
            raise
        except Exception as exc:                   # noqa: BLE001
            raise HTTPException(422, f"这张图画不出来：{exc}") from exc


def _check_tables(tables, doc=None) -> None:
    """挂在图上的表（图上数据里的「表」）：新挂上来的必须是活着的表服务。

    表不进 layers（`_check_new_layers` 挡了），挂在文档的 tables 里只做两件事：
    看属性、给图表当数据源。非表服务混进来不行——它画得成一层，不该走这条线。
    已经在文档里的（doc.tables）不再重查：服务删了也不该让旧图存不回去。
    """
    known = set(doc.tables) if doc else set()
    for sid in tables:
        if sid in known:
            continue
        service = SERVICES.get(sid)
        if service is None:
            raise HTTPException(422, f"没有这个服务：{sid}（先发布，再挂到图上）")
        if service.kind != "table":
            raise HTTPException(422, f"只有表服务能挂进图上数据的「表」：{service.name} 是{service.kind}")


def _layer_bounds(service) -> list[list[float]] | None:
    """给 Leaflet 的 bounds：视野外那几格不发请求。算不出来就 null，不拦渲染。"""
    if service.path is None:
        return None
    try:
        west, south, east, north = _wgs84_bounds(service.path.as_posix())
    except (HTTPException, OSError, ValueError):
        return None
    return [[south, west], [north, east]]


@app.get("/api/maps")
def api_maps() -> dict[str, Any]:
    """最近工程。shares 是每张图当前的分享 token（一张图最多一个）。

    这里列的是"最近打开过、且文件还在"的那几张；真源是磁盘上的 *.mapjson，
    要打开不在列表里的文件走 `/api/maps/open`。
    """
    tokens: dict[str, list[str]] = {}
    for share in SHARES.all():
        tokens.setdefault(share.map_id, []).append(share.token)
    return {"maps": [{**doc.to_dict(), "shares": tokens.get(doc.id, [])}
                     for doc in MAPS.all()],
            "home": MAPS.path.parent.as_posix(),
            "space": MAPS.space.as_posix()}


@app.get("/api/space")
def api_space() -> dict[str, Any]:
    """默认空间：没连文件夹时也能放东西、存地图的那个目录（它同时是一个 catalog 根）。"""
    path = MAPS.ensure_space()
    return {"path": path.as_posix(), "mounted": path.resolve() in CATALOG.roots}


@app.post("/api/maps/open")
def api_map_open(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    """按文件打开一张图：文件内容为准，认下来之后进最近工程。"""
    raw = str(body.get("path") or "").strip()
    if not raw:
        raise HTTPException(422, "要指定 path（*.mapjson 的绝对路径）")
    try:
        doc = MAPS.open_path(raw)
    except FileNotFoundError as exc:
        raise HTTPException(404, str(exc)) from exc
    except MapError as exc:
        raise HTTPException(422, str(exc)) from exc
    except (KeyError, TypeError, ValueError) as exc:
        raise HTTPException(422, f"这个工程文件读不出来：{exc}") from exc
    return {**doc.to_dict(), "shares": _shares_of_map(doc.id)}


@app.post("/api/maps")
def api_map_create(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    layers = parse_map_layers(body.get("layers"))
    _check_new_layers(None, layers)
    tables = parse_map_tables(body.get("tables"))
    _check_tables(tables)
    charts = parse_map_charts(body.get("charts"))
    _check_charts(charts)
    # folder 是"存到哪个文件夹"（前端传目录），path 是"就存成这个文件"；
    # 都不给就落默认空间，文件名按地图名起。
    folder = str(body.get("folder") or "").strip()
    raw_path = str(body.get("path") or "").strip()
    target = None
    if raw_path:
        target = Path(raw_path).expanduser()
    elif folder:
        target = Path(folder).expanduser()
        if not target.is_absolute():
            raise HTTPException(422, "folder 要是绝对路径")
        if not target.is_dir():
            raise HTTPException(422, f"没有这个文件夹：{folder}")
    doc = MAPS.create(name=body.get("name"), layers=layers,
                      view=body.get("view"), basemap=body.get("basemap"),
                      basemaps=body.get("basemaps"),
                      tables=tables, charts=charts, layout=body.get("layout"), path=target)
    return {**doc.to_dict(), "shares": []}


@app.get("/api/maps/{mid}")
def api_map_get(mid: str) -> dict[str, Any]:
    doc = _need_map(mid)
    return {**doc.to_dict(), "shares": _shares_of_map(doc.id)}


@app.patch("/api/maps/{mid}")
def api_map_update(mid: str, body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    doc = _need_map(mid)
    layers = MAP_UNSET
    if "layers" in body:
        layers = parse_map_layers(body["layers"])
        _check_new_layers(doc, layers)
    tables = MAP_UNSET
    if "tables" in body:
        tables = parse_map_tables(body["tables"])
        _check_tables(tables, doc)
    charts = MAP_UNSET
    if "charts" in body:
        charts = parse_map_charts(body["charts"])
        _check_charts(charts, doc)
    changed = MAPS.update(
        mid,
        name=body["name"] if "name" in body else MAP_UNSET,
        layers=layers,
        tables=tables,
        charts=charts,
        view=body["view"] if "view" in body else MAP_UNSET,
        basemap=body["basemap"] if "basemap" in body else MAP_UNSET,
        basemaps=body["basemaps"] if "basemaps" in body else MAP_UNSET,
        layout=body["layout"] if "layout" in body else MAP_UNSET,
    )
    return {**changed.to_dict(), "shares": _shares_of_map(changed.id)}


@app.delete("/api/maps/{mid}")
def api_map_delete(mid: str) -> dict[str, Any]:
    if not MAPS.delete(mid):
        raise HTTPException(404, "地图不存在（可能已被删除）")
    tokens = SHARES.delete_by_map(mid)      # 地图没了，链接一并作废
    return {"deleted": True, "id": mid, "shares": tokens}


@app.post("/api/maps/{mid}/share")
def api_map_share(mid: str, request: Request) -> dict[str, Any]:
    """把这张地图挂出去：先要 token（瓦片地址里要拼它），再把这一版拍成快照。

    重复调用 = 用工作区**当前**这一版重拍，token 不变——链接不漂移，内容跟着作者走。
    要撤就是删这条 token：快照住在记录里，一起没。
    """
    doc = _need_map(mid)
    share = SHARES.create(doc.id)
    frozen = SHARES.freeze(share.token, _build_snapshot(share))
    share = frozen or share
    base = str(request.base_url).rstrip("/")
    return {"token": share.token, "map_id": doc.id,
            "url": f"{base}/s/{share.token}", "created_at": share.created_at,
            "took_at": share.snapshot.took_at if share.snapshot else 0}


@app.delete("/api/shares/{token}")
def api_share_delete(token: str) -> dict[str, Any]:
    """撤分享：这条 token 连同它那份快照一起删，链接立刻失效。"""
    share = SHARES.get(token)
    if share is None or not SHARES.delete(token):
        raise HTTPException(404, "分享链接不存在（可能已撤销）")
    return {"deleted": True, "token": token, "map_id": share.map_id,
            "snapshot": share.snapshot is not None}


def _share_legend(service) -> dict[str, Any] | None:
    """只读页的色标：与工作台同一条图例生成路径，但只带色标本身。

    观看者要看到制图人看到的那份色带，所以不能由前端自己按 colormap 猜颜色；
    同时不把 spec 里别的（路径、统计、ovr）带出去——只读页用不上，也不该知道。
    """
    if service.kind == "vector":
        return None
    try:
        path = _service_source(service)
        src = _mosaic_first(path)[0] if service.kind == "mosaic" else path
        spec = (render.parse_render(service.render, strict=True) if service.render
                else _auto(str(src)))
        return render.legend_payload(spec, str(src))
    except Exception:                              # noqa: BLE001
        return None                                # 色标算不出来不该让整张图打不开


def _frozen_tiles(service, path: Path | None) -> dict[str, Any]:
    """这一刻这一层怎么出图：真源 + 那份 render + rev。

    render 存服务自己那份 config（服务发布时就落好了具体值，不会等于"看情况"）。
    快照之后服务改了渲染，观看者那屏**不动**——他要看的是作者拍的那一刻；
    想让别人看到新画法就重拍一次（同一个 token）。
    """
    raw = service.render if isinstance(service.render, dict) else None
    return {"kind": service.kind,
            "path": path.as_posix() if path else None,
            "render": dict(raw) if raw else None,
            "rev": service.rev}


def _project_layer(service, item, *, tiles: str | None,
                   features: str | None) -> dict[str, Any]:
    """一层给观看者看的样子：画成什么样 + 去哪拿瓦片/要素。

    快照和实时视图共用这一份组装，差别只在两个地址指向谁——快照指向 `?rev=` 冻住的
    那一版，实时指向服务当前这一版。字段名不许在两处分叉。
    """
    # 图例显隐按"层"算：层上单独开/关过就听层的，没写过（老文档）才继承服务默认。
    # 投影出去仍用 legend.visible 这一个口径，分享页 / 插件不用知道有两层来源
    legend = dict(service.legend or {})
    if item.legend_visible is not None:
        legend["visible"] = bool(item.legend_visible)
    return {"service": service.id, "name": service.name, "kind": service.kind,
            "source": service.source, "mode": service.mode, "rev": service.rev,
            "visible": item.visible, "opacity": item.opacity,
            "legend": legend, "legend_spec": _share_legend(service),
            "bounds": _layer_bounds(service),
            "tiles": tiles, "features": features}


def _project_layers(doc, *, tiles_for, features_for) -> tuple[list[dict[str, Any]], int]:
    """文档的层 → 观看者的层。服务没了/失效了/是表：记一笔缺失，不报错。

    一个服务坏了不该让整张图打不开——观看者该看到"其余部分 + 有层失效了"。
    """
    layers: list[dict[str, Any]] = []
    missing = 0
    for item in doc.layers:
        service = SERVICES.get(item.service)
        if service is None or service.stale or service.kind == "table":
            missing += 1
            continue
        layers.append(_project_layer(service, item,
                                     tiles=tiles_for(service),
                                     features=features_for(service)))
    return layers, missing


def _project_charts(doc) -> list[dict[str, Any]]:
    """图表：数据在服务端聚合成一份，观看者不碰表。"""
    charts: list[dict[str, Any]] = []
    for chart in doc.charts:
        spec, data = _chart_data(chart)
        service = SERVICES.get(chart.service)
        charts.append({"id": chart.id, "slot": chart.slot,
                       "service": chart.service,
                       "name": service.name if service else "",
                       "spec": spec, "data": data})
    return charts


def _live_tiles(service) -> str | None:
    """实时视图的瓦片：外部服务用它自己的模板（我们本来就不出图），本地走服务路由。"""
    if service.kind == "vector":
        return None
    if service.source == "external" and service.url:
        return service.url
    return (f"/api/services/{service.id}/tiles/{{z}}/{{x}}/{{y}}.png"
            f"?rev={service.rev}")


def _live_features(service) -> str | None:
    if service.kind != "vector":
        return None
    if service.source == "external" and service.url:
        return service.url
    return f"/api/services/{service.id}/features"


def _build_snapshot(share) -> Snapshot:
    """拍一张：这张图此刻的全部观看所需，一次算完，此后只读这份。

    层只认服务的 id 与真源；图的数据在这里算一次——观看者不碰表、不碰 catalog，
    表改了也不会让谁正在讲的这张图变样。
    """
    doc = MAPS.get(share.map_id)
    if doc is None:
        raise HTTPException(404, "这张地图已被删除，分享链接失效")

    token = share.token

    def tiles_for(service):
        if service.kind == "vector":
            return None
        return (f"/api/share/{token}/tiles/{service.id}"
                f"/{{z}}/{{x}}/{{y}}.png?rev={service.rev}")

    def features_for(service):
        return f"/api/share/{token}/features/{service.id}" if service.kind == "vector" else None

    layers, missing = _project_layers(doc, tiles_for=tiles_for, features_for=features_for)

    # 冻结件：服务端自己用（出瓦片要真源 + 那一刻的渲染），不进只读页
    sources: dict[str, dict[str, Any]] = {}
    for item in doc.layers:
        service = SERVICES.get(item.service)
        if service is None or service.stale or service.kind == "table":
            continue
        local = service.source == "local" and service.path is not None
        sources[service.id] = _frozen_tiles(service, service.path if local else None)

    return Snapshot(
        map={"id": doc.id, "name": doc.name,
             "view": doc.view.to_dict(), "basemap": doc.basemap,
             # 布局跟着图走：观看者看到的是发布者当初排的那一版
             # （图层管理器是浮块还是排进右列），不是分享页自己定的默认
             "layout": doc.layout.to_dict()},
        layers=tuple(layers), charts=tuple(_project_charts(doc)), missing=missing,
        sources=sources, took_at=time.time(),
    )


def _share_snapshot(share) -> Snapshot:
    """拿这条链接的快照。老 token（有这个能力之前挂出去的）第一次被读时补拍一份，
    从此也冻住——不然老链接会一直活着，而新链接冻着，同一种东西两种行为。"""
    if share.snapshot is not None:
        return share.snapshot
    made = _build_snapshot(share)
    SHARES.freeze(share.token, made)
    return made


def _share_payload(share) -> dict[str, Any]:
    """只读投影：整份来自快照，一个字段都不现查。"""
    return {"token": share.token, **_share_snapshot(share).view(),
            "allow": {"toggle": True, "opacity": True},
            "created_at": share.created_at}


@app.get("/api/share/{token}")
def api_share_view(token: str) -> dict[str, Any]:
    """只读投影。前端只读页拿这一份就能画出整张图，不需要再问服务表。"""
    return _share_payload(_need_share(token))


@app.get("/api/maps/{mid}/view")
def api_map_view(mid: str) -> dict[str, Any]:
    """实时只读投影：结构与 `/api/share/{token}` 一模一样，但不冻。

    为什么要有它：分享是"给别人看、并且冻结"的东西；自己在右栏看自己的图，要的是
    此刻这一版。插件直接吃这一份，于是既不用先挂分享，也不会看到过期的画面。
    """
    doc = _need_map(mid)
    layers, missing = _project_layers(doc, tiles_for=_live_tiles,
                                      features_for=_live_features)
    return {"live": True, "token": None,
            "map": {"id": doc.id, "name": doc.name, "view": doc.view.to_dict(),
                    "basemap": doc.basemap, "layout": doc.layout.to_dict()},
            "layers": layers, "charts": _project_charts(doc), "missing": missing,
            "allow": {"toggle": True, "opacity": True},
            "created_at": doc.created_at, "updated_at": doc.updated_at}


def _fit_view(bounds: Any, *, width: int = 900, height: int = 600) -> dict[str, Any]:
    """范围 → 相机：让"这一份数据"占满大约一屏。缩放开根号那一步是惯例的留白。"""
    import math

    try:
        (south, west), (north, east) = bounds
    except (TypeError, ValueError):
        return {"center": [34.8, 113.9], "zoom": 6}
    span_lng = max(float(east) - float(west), 1e-6)
    span_lat = max(float(north) - float(south), 1e-6)
    zoom_x = math.log2(360 * width / (256 * span_lng))
    zoom_y = math.log2(180 * height / (256 * span_lat))
    zoom = int(max(2, min(19, round(min(zoom_x, zoom_y) - 0.4))))
    return {"center": [round((south + north) / 2, 6), round((west + east) / 2, 6)],
            "zoom": zoom}


@app.get("/api/services/{sid}/preview")
def api_service_preview(sid: str) -> dict[str, Any]:
    """单个服务的只读投影：开始页点一个服务就地看，不必先存一张图。

    结构和 `/api/maps/{id}/view` 一样，只是"文档"是现攒的：一层、默认底图、
    相机按数据范围摆好。它不落盘、不进最近工程——看完关掉就没了。
    """
    service = SERVICES.get(sid)
    if service is None:
        raise HTTPException(404, "服务不存在")
    if service.kind == "table":
        raise HTTPException(422, "表没有地图可预览")
    if service.stale:
        raise HTTPException(409, "这个服务的真源不在了，先重新发布")

    view = _fit_view(_layer_bounds(service))
    pseudo = MapDoc(
        id=f"preview:{sid}", name=service.name,
        layers=(MapLayer(sid, True, 1.0),),
        view=parse_map_view(view),
        basemap="amap-img",
    )
    layers, missing = _project_layers(pseudo, tiles_for=_live_tiles,
                                      features_for=_live_features)
    return {"live": True, "preview": True, "token": None,
            "map": {"id": pseudo.id, "name": pseudo.name, "view": pseudo.view.to_dict(),
                    "basemap": pseudo.basemap, "layout": pseudo.layout.to_dict()},
            "layers": layers, "charts": [], "missing": missing,
            "allow": {"toggle": True, "opacity": True},
            "created_at": 0.0, "updated_at": 0.0}


def _snapshot_tile(token: str, info: dict[str, Any], z: int, x: int, y: int) -> Response:
    """按快照里那份 render 出一张瓦片：和工作台同一条 titiler 链，只是参数不再现查服务。"""
    raw = info.get("path")
    if not raw:
        raise HTTPException(404, "这一层是外部服务：快照里没有它的瓦片")
    path = Path(raw)
    if not path.exists():
        raise HTTPException(404, f"快照指向的真源不在了：{raw}")
    if not _tile_covers(z, x, y, path.as_posix()):
        return Response(content=BLANK_TILE, media_type="image/png",
                        headers={"Cache-Control": f"public, max-age={TILE_TTL}, immutable",
                                 "X-Minigis-Cache": "blank"})
    config = info.get("render")
    key = ("share", token, z, x, y)
    if info.get("kind") == "mosaic":
        first, _count = _mosaic_first(path)
        spec = (render.parse_render(config, strict=True) if config
                else _auto(str(first)))
        row = None if spec.base.stretch.spans else _row(str(first), spec.base.expression)
        params = spec.to_titiler(source=path.as_posix(), row=row)
        return _tile_response(key, f"{TITILER}/mosaic/tiles/WebMercatorQuad/{z}/{x}/{y}.png?"
                                   + urllib.parse.urlencode(params))
    spec = render.parse_render(config, strict=True) if config else _auto(str(path))
    return _tile_response(
        key, _titiler_url(str(path), spec, f"/tiles/WebMercatorQuad/{z}/{x}/{y}.png"))


@app.get("/api/share/{token}/tiles/{sid}/{z}/{x}/{y}.png")
def api_share_tile(token: str, sid: str, z: int, x: int, y: int) -> Response:
    """分享瓦片：先验 sid 在快照里，再按快照冻住的那份渲染出图。

    token 的作用域是"一组引用"——拿着它读不到快照之外的服务，这是只读的第三道闸。
    """
    snapshot = _share_snapshot(_need_share(token))
    info = snapshot.sources.get(sid)
    if info is None:
        raise HTTPException(404, "这个服务不在这张图里")
    return _snapshot_tile(token, info, z, x, y)


@app.get("/api/share/{token}/features/{sid}")
def api_share_features(token: str, sid: str, layer: str | None = None) -> dict[str, Any]:
    """分享里的矢量层：要素已转 WGS84，与工作台同一条读取路径。"""
    snapshot = _share_snapshot(_need_share(token))
    info = snapshot.sources.get(sid)
    if info is None:
        raise HTTPException(404, "这个服务不在这张图里")
    if info.get("kind") != "vector" or not info.get("path"):
        raise HTTPException(404, "这一层不是矢量服务")
    try:
        return CATALOG.features(Path(str(info["path"])), layer=layer).to_dict()
    except Exception as exc:                       # noqa: BLE001
        raise _catalog_failure(exc) from exc


@app.get("/api/services/{sid}/features")
def api_service_features(sid: str, layer: str | None = None) -> dict[str, Any]:
    """服务级要素：实时视图里矢量层的取数口。

    分享那份走 `/api/share/{token}/features/{sid}`（token 是作用域闸）；这一条是
    "在本机看自己的图"，没有 token 一说，作用域就是这一个服务。
    """
    service = _need_service(sid)
    if service.kind != "vector":
        raise HTTPException(404, "这一层不是矢量服务")
    # 矢量不走 _service_source：那条是"栅格真源"，对矢量会报"没有渲染参数"
    if not service.path:
        raise HTTPException(400, "这一层没有本地真源（外部模板），要素自己取")
    try:
        return CATALOG.features(Path(str(service.path)), layer=layer).to_dict()
    except Exception as exc:                       # noqa: BLE001
        raise _catalog_failure(exc) from exc


@app.get("/api/services/{sid}/spec")
def api_service_spec(sid: str) -> dict[str, Any]:
    """服务自己那份 spec：渲染参数来自服务，不是调用方；没有就退回推荐档。

    镶嵌服务：渲染来自服务，属性/图例借第一块源（源文件的波段数在制作时已校验一致），
    meta 里多给一个 sources 说明"这一份由几块拼的"。
    """
    service = _need_service(sid)
    if service.kind == "table":
        raise HTTPException(400, "表服务没有 spec：它不上地图，看 /api/table/state")
    path = _service_source(service)
    if service.kind == "mosaic":
        first, count = _mosaic_first(path)
        spec = (render.parse_render(service.render, strict=True) if service.render
                else _auto(str(first)))
        return {"service": service.to_dict(), "path": path.as_posix(),
                "sources": count, "first": first.as_posix(),
                "render_helper": "none" if service.render else "recommend",
                "config": spec.to_config(), "query": spec.to_query(),
                "legend": render.legend_payload(spec, str(first)),
                "meta": raster_brief(str(first))}
    spec = (render.parse_render(service.render, strict=True) if service.render
            else _auto(str(path)))
    return {"service": service.to_dict(), "path": path.as_posix(),
            "render_helper": "none" if service.render else "recommend",
            "config": spec.to_config(), "query": spec.to_query(),
            "legend": render.legend_payload(spec, str(path)), "meta": raster_brief(str(path))}


@app.get("/api/services/{sid}/tiles/{z}/{x}/{y}.png")
def api_service_tile(sid: str, z: int, x: int, y: int) -> Response:
    """服务瓦片：rev 只当缓存键，永远按当前渲染出图（旧 rev 的 URL 不会再被请求）。"""
    service = _need_service(sid)
    if service.kind == "table":
        raise HTTPException(400, "表服务没有瓦片：它不是地理数据，不进地图")
    path = _service_source(service)
    if not _tile_covers(z, x, y, path.as_posix()):
        return Response(content=BLANK_TILE, media_type="image/png",
                        headers={"Cache-Control": f"public, max-age={TILE_TTL}, immutable",
                                 "X-Minigis-Cache": "blank"})
    if service.kind == "mosaic":
        first, _count = _mosaic_first(path)
        spec = (render.parse_render(service.render, strict=True) if service.render
                else _auto(str(first)))
        row = None if spec.base.stretch.spans else _row(str(first), spec.base.expression)
        params = spec.to_titiler(source=path.as_posix(), row=row)
        return _tile_response(
            ("mosaic", sid, service.rev, z, x, y),
            f"{TITILER}/mosaic/tiles/WebMercatorQuad/{z}/{x}/{y}.png?"
            + urllib.parse.urlencode(params))
    spec = (render.parse_render(service.render, strict=True) if service.render
            else _auto(str(path)))
    return _tile_response(
        ("raster", sid, service.rev, z, x, y),
        _titiler_url(str(path), spec, f"/tiles/WebMercatorQuad/{z}/{x}/{y}.png"))


@app.get("/api/classify")
def api_classify(path: str | None = None, band: int = 1,
                 method: str = "jenks", classes: int = 5) -> dict[str, Any]:
    """分级断点：等间距 / 分位数 / 自然间断，从抽样像元里算。

    前端只有 p2/p50/p98 几个汇总值，插不出真的自然间断；断点必须回到像元上算。
    像元取自 `snapshot()`：和属性面板、图例同一份抽样，换方法/段数不再重读一遍。
    """
    from minigis.catalog.info import snapshot
    from minigis.render import classify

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
    from minigis.render import classify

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
        colors = render.ramp_colors(name, steps)
        if not colors:
            raise HTTPException(422, f"色带不存在：{name}")
        return {"ramps": [{"name": name, "colors": colors}], "steps": steps}
    return {"ramps": render.ramp_list(steps), "steps": steps}


# ------------------------------------------------------------------ 路由

@app.get("/healthz")
def healthz() -> dict[str, Any]:
    return {"ok": True, "titiler": TITILER, "demo": str(DEMO),
            "roots": [r.as_posix() for r in CATALOG.roots]}


@app.get("/api/spec")
def api_spec(path: str | None = None,
             render_raw: str | None = Query(None, alias="render")) -> dict[str, Any]:
    path = path or str(DEMO)
    source = _raster_source(path)
    spec, helper = _spec(source, render_raw)
    return {"path": path, "render_helper": helper,
            "config": spec.to_config(), "query": spec.to_query(),
            "legend": render.legend_payload(spec, source), "meta": raster_brief(source)}


@app.get("/api/legend")
def api_legend(path: str | None = None,
               render_raw: str | None = Query(None, alias="render")) -> dict[str, Any]:
    """按一份**没保存的** render 算图例内容：表单草稿态的预览走这里。

    前端自己按色带给唯一值分色是错的（要和瓦片同一套规则），所以草稿也回来问一次。
    像元走 snapshot，问多少次都不重读文件。
    """
    path = path or str(DEMO)
    _need_raster_like(path)
    source = _raster_source(path)
    spec, helper = _spec(source, render_raw)
    return {"path": path, "render_helper": helper,
            "config": spec.to_config(), "legend": render.legend_payload(spec, source)}


@app.get("/api/quick")
def api_quick(path: str | None = None) -> dict[str, Any]:
    return api_spec(path, None)


@app.post("/api/expression")
def api_expression(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    """波段表达式：一条公式 -> 一份能直接出图的连续值渲染参数。

    产出的是**渲染参数**（与工具条上的签名一致），不是新文件：读 tile 之后、
    上色之前算一步 band math，源不动。拉伸端点按公式自己的 p2/p98 定——
    借某个波段的跨度去拉 NDVI（-1..1）会整幅压成一片灰，这是这条端点存在的理由。
    """
    path = _need_path(body)
    _need_raster(path)
    formula = body.get("formula")
    if not isinstance(formula, str) or not formula.strip():
        raise HTTPException(422, "formula 必填（如 (b4-b3)/(b4+b3)）")
    ramp = body.get("ramp") or "gray"
    if not isinstance(ramp, str):
        raise HTTPException(422, "ramp 必须是色带名")

    # 段数就是输出波段数：一段连续值、三段 RGB。档位跟着公式走，
    # 不让"公式是 NDVI 三段、档位是连续值"这种半对半错的组合流到出图那一步。
    mode = "rgb" if formula.count(";") == 2 else "continuous"
    raw: dict[str, Any] = {"mode": mode, "expression": formula}
    if mode == "continuous":
        raw["colormap"] = ramp
    _bands_ok(Path(path), raw)                          # 语法 + 引用不越界
    spec = render.parse_render(raw, strict=True)
    spans = [item or (0.0, 1.0)
             for item in render.expression.spans(path, spec.base.expression)]
    if spans:
        raw["rescale"] = ",".join(f"{low:g}:{high:g}" for low, high in spans)
        spec = render.parse_render(raw, strict=True)
    config = spec.to_config()
    return {
        "path": path, "formula": spec.base.expression,
        "bands": detect(path).bands_count,
        "span": [list(item) if item else None for item in spans],
        "render_helper": "none",
        "config": config, "query": spec.to_query(),
        "legend": render.legend_payload(spec, path),
        "preview": "/api/preview?path=" + urllib.parse.quote(path)
                   + "&render=" + urllib.parse.quote(json.dumps(config, ensure_ascii=False)),
    }


# ------------------------------------------------------------------ 工具层
#
# 三个算子（转 COG / 镶嵌 / 表达式）走同一套：check 是"填一个值就问一次"的
# 即时校验（errors 红字阻断、warnings 黄字提醒，都按字段回），run 提交成作业，
# 前端按 id 轮询阶段与真实百分比。校验口径全在 minigis.tools，这里只翻成 HTTP。
#
# 老的 /api/catalog/convert、/api/mosaic、/api/expression 留着：它们是"一步到位"
# 的快捷口（e2e 与脚本在用），工具层不替代，只是把校验与进度补齐。


@app.get("/api/tools")
def api_tools() -> dict[str, Any]:
    return {"tools": tools.catalog()}


@app.post("/api/tools/{tool_id}/check")
def api_tool_check(tool_id: str, body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    tool = tools.get(tool_id)
    if tool is None:
        raise HTTPException(404, f"没有这个工具：{tool_id}")
    return tool.check(body).to_dict()


@app.post("/api/tools/{tool_id}/run")
def api_tool_run(tool_id: str, body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    tool = tools.get(tool_id)
    if tool is None:
        raise HTTPException(404, f"没有这个工具：{tool_id}")
    check = tool.check(body)
    if not check.ok:
        # 前端按钮本来就该是灰的；真发过来只说明两边对不上，把第一条原因说清楚
        raise HTTPException(422, check.errors[0].message)
    return {"job": tools.JOBS.submit(tool, tool.params.from_form(body))}


@app.get("/api/tools/jobs/{job_id}")
def api_tool_job(job_id: str) -> dict[str, Any]:
    job = tools.JOBS.get(job_id)
    if job is None:
        raise HTTPException(404, "作业不存在（作业只活在内存里，服务重启就没了）")
    return {"job": job.to_dict()}


@app.get("/api/url")
def api_url(path: str | None = None,
            render_raw: str | None = Query(None, alias="render")) -> dict[str, Any]:
    path = path or str(DEMO)
    spec, helper = _spec(path, render_raw)
    url = _titiler_url(path, spec, "/tiles/WebMercatorQuad/{z}/{x}/{y}.png")
    return {"render_helper": helper, "titiler_url": url}


@app.get("/api/bounds")
def api_bounds(path: str | None = None) -> dict[str, Any]:
    """数据在 WGS84 下的范围，前端用它把视野摆到数据上。

    镶嵌（.mosjson）不是像素文件、rasterio 打不开，但索引里就写着 bounds；
    没有这一支前端 fit 会失败、停在很低层级，那一屏瓦片全落在扇出最大的一档。
    """
    west, south, east, north = _wgs84_bounds(path or str(DEMO))
    return {"bounds": [[south, west], [north, east]]}


@lru_cache(maxsize=256)
def _bounds_cached(path: str, stamp: tuple[float, int]) -> tuple[float, float, float, float]:
    """(path, mtime, size) -> WGS84 四至；文件换了 key 就换，缓存自然失效。"""
    import rasterio
    from rasterio.crs import CRS
    from rasterio.warp import transform_bounds

    if Path(path).suffix.lower() in Rule.MOSAIC:
        from minigis.catalog import mosaic as mosaic_index

        made = mosaic_index.state(path)
        if not made.bounds:
            raise HTTPException(422, f"{Path(path).name} 里没有 bounds，定位不了")
        return made.bounds                       # type: ignore[return-value]

    with rasterio.open(path) as src:
        return transform_bounds(
            src.crs, CRS.from_epsg(4326), *src.bounds, densify_pts=21)


def _wgs84_bounds(path: str) -> tuple[float, float, float, float]:
    target = Path(path)
    try:
        stat = target.stat()
        stamp = (stat.st_mtime, stat.st_size)
    except OSError as exc:
        raise HTTPException(404, f"读不到 {path}：{exc.strerror or exc}") from exc
    return _bounds_cached(path, stamp)


def _blank_tile() -> bytes:
    """256×256 全透明 PNG：数据压根不在这块瓦片上时用它，别去麻烦 titiler。"""
    from io import BytesIO

    from PIL import Image

    buf = BytesIO()
    Image.new("RGBA", (256, 256), (0, 0, 0, 0)).save(buf, format="PNG")
    return buf.getvalue()


BLANK_TILE: Final = _blank_tile()


def _tile_covers(z: int, x: int, y: int, path: str) -> bool:
    """这块瓦片和数据的四至有没有交集。

    rio-tiler 碰到完全不相交的瓦片是抛 `TileOutsideBounds`（titiler 转成 500），
    前端只会看到一串报错、图层不画；这里提前给一张透明瓦片，
    情况跟"瓦片在数据里但全是空值"长得一样，前端不必区分。
    """
    import morecantile

    try:
        west, south, east, north = _wgs84_bounds(path)
    except HTTPException:
        return True                              # 拿不到范围就按"有"处理，让下游报真错
    tw, ts, te, tn = morecantile.tms.get("WebMercatorQuad").bounds(
        morecantile.Tile(x=x, y=y, z=z))
    return not (te <= west or tw >= east or tn <= south or ts >= north)


@app.get("/api/preview")
def api_preview(path: str | None = None,
                render_raw: str | None = Query(None, alias="render")) -> Response:
    path = path or str(DEMO)
    source = _raster_source(path)
    spec, _helper = _spec(source, render_raw)
    return _fetch(_titiler_url(source, spec, "/preview"))


@app.get("/api/tiles/{z}/{x}/{y}.png")
def api_tile(z: int, x: int, y: int,
             path: str | None = None,
             render_raw: str | None = Query(None, alias="render")) -> Response:
    path = path or str(DEMO)
    if not _tile_covers(z, x, y, path):
        return Response(content=BLANK_TILE, media_type="image/png",
                        headers={"Cache-Control": f"public, max-age={TILE_TTL}, immutable",
                                 "X-Minigis-Cache": "blank"})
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
def api_raster_info(path: str | None = None,
                    expression: str | None = None) -> dict[str, Any]:
    """栅格属性面板：网格/结构 + 每波段抽样统计 + 取值画像。

    带 expression 时是"表达式服务"的属性：波数与统计换成公式结果自己的
    （服务不落文件，用户看到的数据就是那一段），网格与路径照抄源文件。
    统计是抽样（最粗概览或长边约 512 的降采样），响应里带 sample_factor /
    sample_pixels；别把它当全量真值用。
    """
    target = path or str(DEMO)
    _need_raster_like(target)
    try:
        if expression and expression.strip():
            return CATALOG.expression_info(target, expression).to_dict()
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


@app.get("/api/table/state")
def api_table_state(path: str | None = None, sheet: str | None = None) -> dict[str, Any]:
    """表的结构 + 每列摘要：类型、缺失、唯一值数、数值范围。

    表没有坐标系也没有范围——它不是地理数据，不进地图。这一条不是限制，
    是口径：能上地图的东西才有图层，表只有"数据"和"怎么展示"。
    """
    target = path or str(DEMO_TABLE)
    _need_table(target)
    try:
        return CATALOG.table(target, sheet).to_dict()
    except Exception as exc:                       # noqa: BLE001
        raise _catalog_failure(exc) from exc


@app.get("/api/table/page")
def api_table_page(path: str | None = None, sheet: str | None = None,
                   offset: int = 0, limit: int = CATALOG.TABLE_LIMIT) -> dict[str, Any]:
    """表的一页：offset/limit 分页，limit 上限 TABLE_MAX。越界给空页 + total。"""
    target = path or str(DEMO_TABLE)
    _need_table(target)
    try:
        return CATALOG.table_page(target, sheet=sheet,
                                  offset=offset, limit=limit).to_dict()
    except Exception as exc:                       # noqa: BLE001
        raise _catalog_failure(exc) from exc


@app.get("/api/table/suggest")
def api_table_suggest(path: str | None = None, sheet: str | None = None) -> dict[str, Any]:
    """这张表能怎么画：一个能直接用的默认组合 + 维度/度量候选。

    建议只用来"起手"，用户改过之后就以文档里的 spec 为准——不追着数据自动改。
    """
    target = path or str(DEMO_TABLE)
    _need_table(target)
    try:
        return CATALOG.table_suggest(target, sheet).to_dict()
    except Exception as exc:                       # noqa: BLE001
        raise _catalog_failure(exc) from exc


@app.post("/api/table/chart")
def api_table_chart(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    """按 spec 聚合出图的数据：类目 + 系列。

    聚合在服务端算（pandas），前端只画——和属性表分页同一个理由：
    大表不该被拉进浏览器再 groupby。表不进地图，图挂在文档的 charts 上。
    """
    target = str(body.get("path") or DEMO_TABLE)
    sheet = body.get("sheet")
    _need_table(target)
    try:
        return CATALOG.table_chart(target, body.get("spec") or {}, sheet=sheet).to_dict()
    except Exception as exc:                       # noqa: BLE001
        raise _catalog_failure(exc) from exc


@app.post("/api/chart")
def api_chart(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    """按服务出数：给工作台展示区用。

    和分享页走同一个 _chart_data——前端手里只有 service id 和 spec，
    不该为了画一张图再去查服务的 path（那是服务表的事，不是图表的事）。
    算不出来时 data 里带 error，不抛：展示区少一张图，别把整个工作台打红。
    """
    raw = {"service": body.get("service"), "spec": body.get("spec") or {}}
    if not raw["service"]:
        raise HTTPException(422, "要指定 service（表服务 id）")
    try:
        chart = parse_map_charts([raw])[0]
    except Exception as exc:                       # noqa: BLE001
        raise _catalog_failure(exc) from exc
    spec, data = _chart_data(chart)
    return {"spec": spec, "data": data}


@app.get("/")
def index() -> FileResponse:
    """`/` 是**开始页**，不是工作台：先选一张图（或看一个服务），再进地图页。

    工作台从 `/map/{id}` 进——一张图一个地址，刷新、回退、贴给别人都用得上。
    两页是同一份产物里的两个入口（start.html / index.html），服务端只做转发。
    """
    return _page("start.html", "开始页")


@app.get("/map")
@app.get("/map/{mid}")
def map_page(mid: str | None = None) -> FileResponse:
    """工作台：`/map/{id}`。id 由前端自己从 pathname 里取，服务端不注入。"""
    return _page("index.html", "工作台")


@app.get("/assets/{name}")
def asset(name: str) -> FileResponse:
    """Vite 产物的静态托管。名字里不许有路径分隔符，杜绝 ../ 穿越。"""
    if not name or "/" in name or "\\" in name:
        raise HTTPException(404, "unknown asset")
    target = DIST / "assets" / name
    if not target.is_file():
        raise HTTPException(404, "unknown asset")
    return FileResponse(target)


def _page(name: str, what: str) -> FileResponse:
    built = DIST / name
    if not built.exists():
        raise HTTPException(500, f"缺{what}产物：先 `pnpm -C frontend build`（期望 {built}）")
    return FileResponse(built, media_type="text/html")


@app.get("/s/{token}")
def share_page(token: str) -> FileResponse:
    """只读页的正式入口：/s/<token> 出的还是 share.html。

    前端从 pathname 里自己取 token（见 src/share/main.tsx），服务端不往 HTML 里注东西——
    一份产物、一个入口，链接长短不随 token 变。
    """
    return _share_html()


@app.get("/share.html")
def share_page_plain() -> FileResponse:
    """直通：手敲 share.html?token=... 也能看（排查用，不是对外入口）"""
    return _share_html()


def _share_html() -> FileResponse:
    built = DIST / "share.html"
    if not built.exists():
        raise HTTPException(500, f"缺分享页产物：先 `pnpm -C frontend build`（期望 {built}）")
    return FileResponse(built, media_type="text/html")



if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="127.0.0.1", port=int(os.environ.get("PORT", 8001)))

