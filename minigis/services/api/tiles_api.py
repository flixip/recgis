"""瓦片、要素、服务 spec 与预览：全部按分享快照或服务定义读取。"""
from __future__ import annotations

from pathlib import Path
from typing import Any
import urllib.parse

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import Response

from minigis import render
from minigis.catalog import raster_brief
from . import state
from .common import (
    BLANK_TILE, DEMO, TILE_TTL, TITILER,
    _auto, _catalog_failure, _fetch, _mosaic_first,
    _need_service, _row, _raster_source, _service_source, _spec,
    _tile_covers, _tile_response, _titiler_url,
)
from .maps_api import _need_share, _share_snapshot

router = APIRouter()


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


@router.get("/api/share/{token}/tiles/{sid}/{z}/{x}/{y}.png")
def api_share_tile(token: str, sid: str, z: int, x: int, y: int) -> Response:
    """分享瓦片：先验 sid 在快照里，再按快照冻住的那份渲染出图。

    token 的作用域是"一组引用"——拿着它读不到快照之外的服务，这是只读的第三道闸。
    """
    snapshot = _share_snapshot(_need_share(token))
    info = snapshot.sources.get(sid)
    if info is None:
        raise HTTPException(404, "这个服务不在这张图里")
    return _snapshot_tile(token, info, z, x, y)


@router.get("/api/share/{token}/features/{sid}")
def api_share_features(token: str, sid: str, layer: str | None = None) -> dict[str, Any]:
    """分享里的矢量层：要素已转 WGS84，与工作台同一条读取路径。"""
    snapshot = _share_snapshot(_need_share(token))
    info = snapshot.sources.get(sid)
    if info is None:
        raise HTTPException(404, "这个服务不在这张图里")
    if info.get("kind") != "vector" or not info.get("path"):
        raise HTTPException(404, "这一层不是矢量服务")
    try:
        return state.CATALOG.features(Path(str(info["path"])), layer=layer).to_dict()
    except Exception as exc:                       # noqa: BLE001
        raise _catalog_failure(exc) from exc


@router.get("/api/services/{sid}/features")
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
        return state.CATALOG.features(Path(str(service.path)), layer=layer).to_dict()
    except Exception as exc:                       # noqa: BLE001
        raise _catalog_failure(exc) from exc


@router.get("/api/services/{sid}/spec")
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


@router.get("/api/services/{sid}/tiles/{z}/{x}/{y}.png")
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


@router.get("/api/preview")
def api_preview(path: str | None = None,
                render_raw: str | None = Query(None, alias="render")) -> Response:
    path = path or str(DEMO)
    source = _raster_source(path)
    spec, _helper = _spec(source, render_raw)
    return _fetch(_titiler_url(source, spec, "/preview"))


@router.get("/api/tiles/{z}/{x}/{y}.png")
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

