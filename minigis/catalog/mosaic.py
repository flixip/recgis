"""镶嵌描述：多个 COG -> 一份 .mosjson（按 quadkey 索引的虚拟栅格）。

这份文件不装像素，只回答"哪个瓦片该找哪几个文件"：

  · `tiles` 的键是 **minzoom 那一层**的 quadkey（MosaicJSON 0.0.3 的约定），
    值是有序的文件列表——重叠区后面压前面；
  · 取瓦片时把请求 (z,x,y) 折到 minzoom 上查祖先（高缩放），
    或摊成后代（低缩放），只打开相交的那几块；
  · minzoom 由**最粗的那个文件**定：它一个瓦片就能覆盖自己，再细的层级
    全是同一个 quadkey，索引不会膨胀。

只吃 COG：不是 COG 的文件不是"读不动"，而是"远程按范围读会整块传输"，
拼一张虚拟栅格反而比逐个发布更慢——所以这里直接拒，并说清楚先转哪一个。
"""
from __future__ import annotations

import json
import math
from pathlib import Path
from typing import Final

from minigis.catalog.cog import check
from minigis.catalog.model import CogState, Mosaic, RasterInfo
from minigis.core.rasterslv import detect
from minigis.render.mosaic import MosaicError, load

MOSAICJSON: Final = "0.0.3"
MAXZOOM: Final = 22
# 索引层的上限：再细的层级全落在同一个 quadkey 下，索引不会更准，
# 只会把一个 10m 的县从几百个键涨到几千个（.mosjson 从十几 KB 涨到几百 KB）。
# 12 层一个瓦片约 9.5km，够把"哪几块相交"筛出来。
MINZOOM_CAP: Final = 12
# Web 墨卡托在赤道上的分辨率（米/像素，z=0）；z 层分辨率 = 它 / 2**z
EQUATOR_RES: Final = 156543.03392804097
MIN_SOURCES: Final = 2


def _bounds_wgs84(path: Path) -> tuple[float, float, float, float]:
    import rasterio
    from rasterio.crs import CRS
    from rasterio.warp import transform_bounds

    with rasterio.open(path) as src:
        if src.crs is None:
            raise MosaicError(f"{path.name} 没有坐标系，拼不了虚拟栅格")
        return tuple(transform_bounds(src.crs, CRS.from_epsg(4326), *src.bounds,
                                     densify_pts=21))       # type: ignore[return-value]


def _resolution(path: Path) -> float:
    """这个文件在地面上一个像素盖多少米（地理坐标系按纬度换算到米）。"""
    meta = detect(path)
    x_res, y_res = meta.get_pixel_size()
    return max(abs(x_res), abs(y_res), 1e-9)


def _zoom_for(res_m: float) -> int:
    """像素分辨率 -> 瓦片层级：z 层一个像素约 EQUATOR_RES / 2**z 米。"""
    zoom = math.ceil(math.log2(EQUATOR_RES / res_m))
    return max(0, min(MAXZOOM, zoom))


def _tms():
    import morecantile

    return morecantile.tms.get("WebMercatorQuad")


def build(paths, *, dest=None, maxzoom: int = MAXZOOM, overwrite: bool = False) -> Mosaic:
    """把一组 COG 折成 .mosjson。产物默认写在源旁边：`<父目录名>.mosjson`。"""
    sources = tuple(Path(p).expanduser() for p in paths)
    if len(sources) < MIN_SOURCES:
        raise MosaicError(f"镶嵌至少 {MIN_SOURCES} 个栅格，收到 {len(sources)} 个")
    missing = [p.name for p in sources if not p.exists()]
    if missing:
        raise MosaicError(f"文件不存在：{', '.join(missing)}")
    if len({p.parent for p in sources}) > 1:
        raise MosaicError("镶嵌的源要在同一个文件夹里（产物也写在那儿）")

    bands: set[int] = set()
    for path in sources:
        item = check(path)
        if not item.is_cog:
            raise MosaicError(f"{path.name} 还不是 COG：先用「转 COG」把它重排成云优化布局")
        bands.add(item.bands)
    if len(bands) > 1:
        raise MosaicError(f"源文件的波段数不一致：{sorted(bands)}（拼一张虚拟栅格先统一波段）")

    zooms = [_zoom_for(_resolution(p)) for p in sources]
    minzoom = min(MINZOOM_CAP, min(zooms))

    tms = _tms()
    tiles: dict[str, list[str]] = {}
    west = south = math.inf
    east = north = -math.inf
    for path in sources:
        left, bottom, right, top = _bounds_wgs84(path)
        west, south = min(west, left), min(south, bottom)
        east, north = max(east, right), max(north, top)
        for tile in tms.tiles(left, bottom, right, top, zooms=[minzoom]):
            key = tms.quadkey(tile)
            bucket = tiles.setdefault(key, [])
            if path.as_posix() not in bucket:
                bucket.append(path.as_posix())

    out = Path(dest).expanduser() if dest is not None else \
        sources[0].parent / f"{sources[0].parent.name or 'mosaic'}.mosjson"
    if out.exists() and not overwrite:
        raise MosaicError(f"{out.name} 已存在；要重做请覆盖")
    out.parent.mkdir(parents=True, exist_ok=True)

    payload = {
        "mosaicjson": MOSAICJSON,
        "name": out.stem,
        "version": "1.0.0",
        "attribution": "minigis",
        "minzoom": minzoom,
        "maxzoom": max(maxzoom, minzoom),
        "bounds": [west, south, east, north],
        "center": [(west + east) / 2, (south + north) / 2, minzoom],
        "tiles": tiles,
    }
    out.write_text(json.dumps(payload, ensure_ascii=False, indent=1), encoding="utf-8")
    return Mosaic(path=out, sources=sources, minzoom=minzoom,
                  maxzoom=payload["maxzoom"], bounds=(west, south, east, north),
                  tiles=len(tiles))


def state(path) -> Mosaic:
    """已存在的 .mosjson -> 值对象（前端要列"这份描述收了几块"）。"""
    target = Path(path).expanduser()
    raw = load(target)
    seen: list[Path] = []
    for bucket in raw["tiles"].values():
        for item in bucket:
            item_path = Path(item)
            if item_path not in seen:
                seen.append(item_path)
    return Mosaic(path=target, sources=tuple(seen),
                  minzoom=int(raw.get("minzoom") or 0),
                  maxzoom=int(raw.get("maxzoom") or MAXZOOM),
                  bounds=tuple(raw["bounds"]) if raw.get("bounds") else None,
                  tiles=len(raw["tiles"]), created=False)


def inspect(path) -> CogState:
    """一份 .mosjson 的"能不能入图"：结构（波段/概览/形状）借第一块源。

    索引本身没有像素，但 build 已经校验过源文件波段一致、全是 COG，
    所以首源的结构就是整份镶嵌的结构；缺源是坏索引，直接报 MosaicError。
    """
    target = Path(path).expanduser()
    made = state(target)
    if not made.sources:
        raise MosaicError(f"{target.name} 里一块源都没有")
    first = check(made.sources[0])
    return CogState(path=target, is_cog=True, overviews=first.overviews,
                    source=first.source, shape=first.shape, bands=first.bands,
                    driver="MosaicJSON")


def info(path) -> RasterInfo:
    """一份 .mosjson 的属性：网格与统计借第一块源，路径/体积/驱动换成索引自己的。

    属性面板要回答"这份数据长什么样"：对镶嵌来说形状、波段、统计都来自源
    （build 保证同波段），而"它本身是个多大的文件、什么驱动"得说索引的实话。
    """
    from dataclasses import replace

    from minigis.catalog.info import raster_info

    target = Path(path).expanduser()
    made = state(target)
    if not made.sources:
        raise MosaicError(f"{target.name} 里一块源都没有")
    base = raster_info(made.sources[0])
    stat = target.stat()
    # 索引自己的 bounds 是全部源的并集（build 时算的），比首源的窄框更该拿去定位
    return replace(base, path=target, size=stat.st_size, mtime=stat.st_mtime,
                   driver="MosaicJSON", compression=None, layout="MosaicJSON",
                   is_cog=True,
                   bounds=made.bounds or base.bounds,
                   bounds_wgs84=made.bounds or base.bounds_wgs84)


__all__ = ['MosaicError', 'build', 'info', 'inspect', 'load', 'state']
