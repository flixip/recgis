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
            return src.tile(*args, **kw)

    data, _ = mosaic_reader(list(reversed(urls)), _one, x, y, z, tilesize=tilesize,
                            pixel_selection=defaults.FirstMethod, **kwargs)
    return data


__all__ = ['FANOUT_LIMIT', 'MosaicError', 'assets', 'load', 'read']
