"""路由共用的基础设施：渲染参数装配、瓦片代理与缓存、边界换算、路径校验。

这里不做业务判断（业务校验在 catalog 与 api/map_rules 里），只把 HTTP 边界
反复要用的东西收在一份。所有状态读取都经 `state` 模块，`gisserver` 上对
`MAPS/SERVICES/CATALOG/SHARES` 的赋值会转发过来。
"""
from __future__ import annotations

import json
import os
import sys
import threading
import urllib.error
import urllib.parse
import urllib.request
from collections import OrderedDict
from functools import lru_cache
from pathlib import Path
from typing import Any, Final

from fastapi import HTTPException
from fastapi.responses import Response

from minigis import render
from minigis.catalog.scan import Rule
from minigis.core import primitives, rasterslv
from minigis.core.rasterslv import detect
from . import state

if getattr(sys, "frozen", False):
    ROOT = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parents[3]))
    # 冻结包把前端产物放在 _MEIPASS/webui/dist；源码树里才是 minigis/webui/dist
    DIST = ROOT / "webui" / "dist"
else:
    ROOT = Path(__file__).resolve().parents[3]          # E:\github\minigis
    # 前端产物：frontend/ 用 pnpm build 生成。只认这一份，不再留旧单页兜底——
    # 两份前端会让人分不清"看到的是哪个版本"。
    DIST = Path(__file__).resolve().parents[2] / "webui" / "dist"
DEMO = Path(os.environ.get("MINIGIS_DEMO") or ROOT / "test_data" / "2019_autumn.cog.tif")
# 表的演示档：catalog 挂上 test_data 时它是第一张能被认出来的表（没有就 404，正常）
DEMO_TABLE = Path(os.environ.get("MINIGIS_DEMO_TABLE") or ROOT / "test_data" / "cities.csv")
TITILER = os.environ.get("TITILER_URL", "http://127.0.0.1:8000").rstrip("/")

# 选文件夹时这些目录不列（Linux 的隐藏目录由前导点统一挡掉）
HIDDEN_DIRS = frozenset({".git", ".svn", ".idea", "__pycache__", "node_modules",
                         "$recycle.bin", "system volume information"})
BROWSE_LIMIT = 300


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


# ------------------------------------------------------------------ catalog 辅助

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
    if state.CATALOG.RULE.kind_of(Path(path).name) != "table":
        raise HTTPException(400, f"不是表格文件：{Path(path).name}（走 /api/raster/info 或 /api/vector/info）")


def _need_vector(path: str) -> None:
    """矢量端点只吃白名单里的矢量后缀：栅格进来直接 400，别让它变成 500。"""
    if not Path(path).exists():
        raise HTTPException(404, f"文件不存在：{path}")
    if state.CATALOG.RULE.kind_of(Path(path).name) != "vector":
        raise HTTPException(400, f"不是矢量文件：{Path(path).name}（走 /api/spec 看栅格）")


def _need_raster(path: str) -> None:
    """栅格属性端点只吃白名单里的栅格后缀；矢量进来 400 并指路。"""
    if not Path(path).exists():
        raise HTTPException(404, f"文件不存在：{path}")
    if state.CATALOG.RULE.kind_of(Path(path).name) != "raster":
        raise HTTPException(400, f"不是栅格文件：{Path(path).name}（矢量走 /api/vector/info）")


def _need_raster_like(path: str) -> None:
    """图例/属性这一类"读像元"的端点：栅格与镶嵌都吃（镶嵌借首源）。"""
    _need_raster_or_mosaic(path, "/api/vector/info")


def _need_raster_or_mosaic(path: str, hint: str) -> None:
    if not Path(path).exists():
        raise HTTPException(404, f"文件不存在：{path}")
    kind = state.CATALOG.RULE.kind_of(Path(path).name)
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


def _need_service(sid: str):
    service = state.SERVICES.get(sid)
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
    if target.name.lower().endswith(".mgterrain"):
        from minigis import terrain

        try:
            terrain.probe(target)                    # 坏地形文件在这里就报，别等三维去拉瓦片
        except terrain.TerrainError as exc:
            raise HTTPException(422, str(exc)) from exc
        return "terrain"
    if target.name.lower().endswith(".mosjson"):
        from minigis.catalog import mosaic as mosaic_index

        try:
            mosaic_index.state(target)           # 坏索引在这里就报，别等前端要瓦片
        except mosaic_index.MosaicError as exc:
            raise HTTPException(422, str(exc)) from exc
        return "mosaic"
    kind = state.CATALOG.RULE.kind_of(target.name)
    if kind == "map":
        raise HTTPException(422, "这是一张地图的工程文件，不是数据；要打开它就点它")
    if kind == "vector":
        state.CATALOG.vector(path)               # 坏文件在这里就报，别等前端要要素
        return "vector"
    if kind == "table":
        state.CATALOG.table(path)                # 读一遍表头：坏 csv / 加密 xlsx 当场报
        return "table"
    if kind != "raster":
        raise HTTPException(400, f"不认识的数据类型：{target.name}")
    inspect_state = state.CATALOG.inspect(path)
    if not inspect_state.ready:
        raise HTTPException(422, f"还不能发布：{inspect_state.advice or '缺少概览层'}")
    return "raster"


# ------------------------------------------------------------------ 范围与瓦片辅助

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


@lru_cache(maxsize=256)
def _native_bounds_cached(path: str, stamp: tuple[float, int]):
    """(path, mtime, size) -> (原生 CRS, 原生四至)；和 rio-tiler 的 tile_exists 同一份输入。"""
    import rasterio

    with rasterio.open(path) as src:
        return src.crs, tuple(src.bounds)


def _native_bounds(path: str):
    target = Path(path)
    try:
        stat = target.stat()
        stamp = (stat.st_mtime, stat.st_size)
    except OSError as exc:
        raise HTTPException(404, f"读不到 {path}：{exc.strerror or exc}") from exc
    return _native_bounds_cached(path, stamp)


def _normalize_bounds(bounds: tuple[float, float, float, float]) -> tuple[float, float, float, float]:
    """和 rio_tiler.utils.normalize_bounds 一致：统一成 (minx, miny, maxx, maxy)。"""
    return (min(bounds[0], bounds[2]), min(bounds[1], bounds[3]),
            max(bounds[0], bounds[2]), max(bounds[1], bounds[3]))


def _tile_covers(z: int, x: int, y: int, path: str) -> bool:
    """这块瓦片和数据有没有交集——与 rio-tiler 的 tile_exists 同口径。

    rio-tiler 碰到不相交的瓦片会抛 `TileOutsideBounds`（titiler 默认路由不接，
    变成 500）；这里提前判断并给透明瓦片，前端不必区分"越界"和"全空值"。

    栅格必须把 WebMercator 瓦片范围按 densify_pts=21 变换到**数据原生 CRS**，
    再与原生 src.bounds 比较：只看 WGS84 轴对齐包围盒会被投影弯曲骗到
    （UTM 数据的南缘在 WGS84 里是弧线，边界瓦片可能擦着包围盒却没有真实交集）。
    比较式也与 rio-tiler 完全相同（左闭右开的那一组不等号）。
    镶嵌的 bounds 本身是 WGS84 四至，且 mosaic 路由已把 TileOutsideBounds 转 404，
    这一支保留 WGS84 四至判断即可。
    """
    import math

    import morecantile
    from rasterio.warp import transform_bounds

    target = Path(path)
    tms = morecantile.tms.get("WebMercatorQuad")
    tile = morecantile.Tile(x=x, y=y, z=z)

    if target.suffix.lower() not in Rule.MOSAIC:
        try:
            crs, dst_bounds = _native_bounds(path)
        except (HTTPException, OSError):
            return True                          # 拿不到范围就按"有"处理，让下游报真错
        tile_bounds = tuple(tms.xy_bounds(tile))
        if crs is not None and tms.rasterio_crs != crs:
            try:
                tile_bounds = transform_bounds(
                    tms.rasterio_crs, crs, *tile_bounds, densify_pts=21)
            except Exception:                    # noqa: BLE001
                try:                             # 同 rio-tiler：GDAL 首次可能抛错，重试一次
                    tile_bounds = transform_bounds(
                        tms.rasterio_crs, crs, *tile_bounds, densify_pts=21)
                except Exception:                # noqa: BLE001
                    return True                  # 变换不了就别误判为空，交给下游报真错
        if not all(math.isfinite(v) for v in tile_bounds):
            return True                          # 同 rio-tiler：非有限值视为可能有数据
        tb = _normalize_bounds(tile_bounds)      # type: ignore[arg-type]
        db = _normalize_bounds(dst_bounds)       # type: ignore[arg-type]
        return (tb[0] < db[2] and tb[2] > db[0] and tb[3] > db[1] and tb[1] < db[3])

    try:
        west, south, east, north = _wgs84_bounds(path)
    except HTTPException:
        return True
    tw, ts, te, tn = tms.bounds(tile)
    return not (te <= west or tw >= east or tn <= south or ts >= north)