"""镶嵌描述的引擎侧：把 (z,x,y) 折成一组 COG，拼出一张 ImageData。

索引格式在 `catalog.mosaic`（生成与校验），这里只管"怎么读"：

  · 高缩放：请求瓦片在 minzoom 层的祖先 -> 那一个 quadkey 的文件列表；
  · 低缩放：请求瓦片在 minzoom 层的后代 -> 若干 quadkey 合并；
    后代多到没意义时（一次摊开上千个键）退化成全量，低缩放本来就要读很多块；
  · 重叠区由 `pixel_selection` 定：默认 last（后加入的压住先加入的），
    与"拼图时后放的那张在上面"一致。rio-tiler 9 没有 LastMethod，
    倒序列 + FirstMethod 就是 last-wins，语义相同。

`rio_tiler.mosaic.mosaic_reader` 是唯一的读法：不相交的块由它按
`TileOutsideBounds` 跳过，拼出来的 ImageData 再交给 titiler 的 render_image
——与单文件出图走同一条上色路径，不存在第二套口径。
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Final

FANOUT_LIMIT: Final = 256      # 低缩放到这个量级还按 quadkey 摊，再大就全量


class MosaicError(ValueError):
    """镶嵌描述读不了/不合规：HTTP 层翻 422，别让它变成 500。"""


def load(path: str | Path) -> dict:
    """读一份 .mosjson，并按"这是不是一份能用的镶嵌描述"校验。

    只认 MosaicJSON 的那几个必需字段（tiles 是 dict、minzoom 是整数），
    别的一律当扩展字段放着——格式是别家定的，多出来的键不该让我们读不了。
    """
    target = Path(path).expanduser()
    if not target.exists():
        raise MosaicError(f"镶嵌描述不存在：{target}")
    try:
        raw = json.loads(target.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise MosaicError(f"{target.name} 不是合法的 JSON：{exc}") from None
    if not isinstance(raw, dict) or not isinstance(raw.get("tiles"), dict):
        raise MosaicError(f"{target.name} 不是镶嵌描述（缺 tiles）")
    try:
        raw["minzoom"] = int(raw.get("minzoom") or 0)
    except (TypeError, ValueError):
        raise MosaicError(f"{target.name} 的 minzoom 不是整数") from None
    return raw


def _tms():
    import morecantile

    return morecantile.tms.get("WebMercatorQuad")


def assets(doc: dict, *, x: int, y: int, z: int, tms: Any | None = None) -> list[str]:
    """这个瓦片该读哪几个文件（按索引顺序；重叠时后面的压前面的）。"""
    tms = tms or _tms()
    from morecantile.models import Tile

    tiles: dict[str, list[str]] = doc.get("tiles") or {}
    minzoom = int(doc.get("minzoom") or 0)

    if z >= minzoom:
        shift = z - minzoom
        key = tms.quadkey(Tile(x=x >> shift, y=y >> shift, z=minzoom))
        return list(tiles.get(key, []))

    span = 2 ** (minzoom - z)
    if span * span > FANOUT_LIMIT:
        seen: list[str] = []
        for bucket in tiles.values():
            for item in bucket:
                if item not in seen:
                    seen.append(item)
        return seen

    merged: list[str] = []
    for dx in range(span):
        for dy in range(span):
            key = tms.quadkey(Tile(x=x * span + dx, y=y * span + dy, z=minzoom))
            for item in tiles.get(key, []):
                if item not in merged:
                    merged.append(item)
    return merged


def _below_overview(src: Any, x: int, y: int, z: int, *, tilesize: int | None = None,
                    **kwargs: Any):
    """请求层级低于源最粗概览时的取图路径：先读小图，再重投影，别铺原生分辨率。

    rio-tiler 的 `Reader.tile` 在 z < dataset.minzoom 时会走 WarpedVRT，并在低缩放
    下把 VRT 按源的原生分辨率铺满整块瓦片。我们的源是 12 波段 float64、约 7k×7k：
    一块 z=4 瓦片会被铺成十万像素见方，GDAL 读满全部波段就能吃掉几个 GB、跑几分钟；
    Cesium 一开局从 z=0 铺地球，几块这种瓦片并发进来，内存直接起飞。

    这里不再把重投影交给 rio-tiler 的虚拟栅格，而是两步都只碰小数组：
      1. 在源自己的 CRS 里按「源在目标瓦片里占多少像素」降采样读一次（rasterio
         会自然走到 COG 概览层）；
      2. 把这张小图 reproject 到 256×256 的目标 WebMercator 瓦片。
    返回值与 `Reader.tile` 同形，掩膜标出源外/空值，后面的 mosaic_reader 不用改。
    """
    import math

    import numpy as np
    from rasterio.enums import Resampling
    from rasterio.transform import from_bounds
    from rasterio.warp import reproject, transform_bounds
    from rio_tiler.errors import TileOutsideBounds
    from rio_tiler.expression import parse_expression
    from rio_tiler.models import BoundingBox, ImageData

    tms = _tms()
    from morecantile.models import Tile

    tile = Tile(x=x, y=y, z=z)
    left, bottom, right, top = tms.xy_bounds(tile)
    size = tilesize or 256
    dst_crs = tms.rasterio_crs
    tile_transform = from_bounds(left, bottom, right, top, size, size)

    src_crs = src.dataset.crs
    try:
        sb = transform_bounds(src_crs, dst_crs, *tuple(src.dataset.bounds), densify_pts=21)
    except Exception:  # noqa: BLE001
        sb = None
    if sb and all(math.isfinite(v) for v in sb):
        if not (sb[2] > left and sb[0] < right and sb[3] > bottom and sb[1] < top):
            raise TileOutsideBounds(f"Tile(x={x}, y={y}, z={z}) is outside bounds")

    # 源在目标瓦片里占多少像素，预览就至少取多大（再大也只是浪费）；上限防止异常值。
    pixel = (right - left) / size
    need = 1024.0
    if sb:
        need = max((sb[2] - sb[0]) / pixel, (sb[3] - sb[1]) / pixel)
    preview = max(16, min(int(math.ceil(need)), 1024)) if math.isfinite(need) else 1024

    read_indexes = parse_expression(kwargs["expression"]) if kwargs.get("expression") else kwargs.get("indexes")
    read_kwargs: dict[str, Any] = {}
    if kwargs.get("nodata") is not None:
        read_kwargs["nodata"] = kwargs["nodata"]
    if kwargs.get("unscale"):
        read_kwargs["unscale"] = True
    resampling = kwargs.get("resampling_method")
    if resampling is not None:
        read_kwargs["resampling_method"] = (resampling.name
                                            if isinstance(resampling, Resampling) else resampling)
    img = src.read(indexes=read_indexes, max_size=preview, **read_kwargs)
    if kwargs.get("expression"):
        img = img.apply_expression(kwargs["expression"])

    method = kwargs.get("reproject_method")
    if isinstance(method, Resampling):
        method = method.name
    resampling_warp = Resampling[method] if method else Resampling.nearest
    arr = img.array.astype("float64", copy=True)
    filled = arr.filled(np.nan)
    dst = np.full((filled.shape[0], size, size), np.nan, dtype=np.float64)
    for index in range(filled.shape[0]):
        reproject(
            source=filled[index], destination=dst[index],
            src_transform=img.transform, src_crs=img.crs or src_crs,
            src_nodata=np.nan, dst_transform=tile_transform, dst_crs=dst_crs,
            dst_nodata=np.nan, resampling=resampling_warp,
        )
    return ImageData(
        np.ma.array(dst, mask=~np.isfinite(dst)),
        assets=[getattr(src, "input", "")],
        bounds=BoundingBox(left, bottom, right, top),
        crs=dst_crs,
    )


def read(doc: dict, *, x: int, y: int, z: int, tilesize: int | None = None,
         **kwargs: Any):
    """拼一块瓦片：返回 ImageData（与单文件 Reader.tile 同形）。

    kwargs 原样透传给 `Reader.tile`（indexes / expression / nodata / resampling…），
    所以渲染层的 `to_titiler` 不需要为镶嵌另写一套参数。
    """
    from rio_tiler.errors import TileOutsideBounds
    from rio_tiler.io import Reader
    from rio_tiler.mosaic import mosaic_reader
    from rio_tiler.mosaic.methods import defaults

    urls = assets(doc, x=x, y=y, z=z)
    if not urls:
        raise TileOutsideBounds(f"Tile(x={x}, y={y}, z={z}) 不在任何一块源里")

    def _one(asset: str, *args: Any, **kw: Any):
        with Reader(asset) as src:
            if args and args[2] < src.minzoom:
                return _below_overview(src, *args, **kw)
            return src.tile(*args, **kw)

    # 低于索引层级的瓦片本来就会走概览降采样；源文件按顺序读，避免一个瓦片里
    # 6 个 COG 同时被打开、再乘上多个并发瓦片请求把内存峰值放大。
    extra = {"threads": 1} if z < int(doc.get("minzoom") or 0) else {}
    data, _ = mosaic_reader(list(reversed(urls)), _one, x, y, z, tilesize=tilesize,
                            pixel_selection=defaults.FirstMethod, **extra, **kwargs)
    return data


__all__ = ['FANOUT_LIMIT', 'MosaicError', 'assets', 'load', 'read']
