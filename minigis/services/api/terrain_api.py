"""DEM 转地形 + 地形服务：候选 DEM 检查、转换发布、quantized-mesh layer.json 与瓦片（含分享快照）。

地形是显式产物：DEM 仍是普通栅格；只有通过「DEM 转地形」生成 `.mgterrain`
文件并发布成 `kind="terrain"` 的地形服务后，才能被加入三维地图当地形。
"""
from __future__ import annotations

from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from minigis import terrain
from minigis.catalog.publish import ServiceError
from minigis.terrain import TerrainError, TerrainUnavailable, TerrainUnsupported

from . import state
from .common import TILE_TTL, _need_service
from .maps_api import _need_share, _share_snapshot

router = APIRouter()


class TerrainConvertBody(BaseModel):
    service: str
    name: str | None = None


def _terrain_source(service) -> tuple[Path, terrain.TerrainMeta]:
    """只有本地地形服务（.mgterrain 产物）能出地形瓦片；DEM 栅格服务不再直接当地形。"""
    if service.source != "local" or service.kind != "terrain":
        raise HTTPException(
            422, "只有「DEM 转地形」生成的本地地形服务才能作为三维地形；DEM 栅格请先用「DEM 转地形」转换")
    if service.stale or service.path is None:
        raise HTTPException(409, "这个地形服务的地形文件不在了，请重新用 DEM 转地形生成并发布")
    path = Path(service.path)
    if not path.exists():
        raise HTTPException(409, f"地形文件不存在：{path.name}")
    if not terrain.is_terrain_file(path):
        raise HTTPException(422, "这个地形服务的文件不是 .mgterrain 地形文件")
    try:
        meta = terrain.probe(path)
    except TerrainError as exc:
        raise HTTPException(422, str(exc)) from exc
    return path, meta


def _probe_payload(service) -> dict[str, Any]:
    """给 DEM 候选列表用：不适合也返回完整原因，不抛错打断整批候选。"""
    base: dict[str, Any] = {
        "service": service.id, "name": service.name, "supported": False, "reason": "",
    }
    if service.source != "local" or service.kind != "raster":
        base["reason"] = "只支持本地单波段栅格 DEM"
        return base
    if service.stale or service.path is None or not Path(service.path).exists():
        base["reason"] = "DEM 真源不在了"
        return base
    try:
        meta = terrain.probe_dem(service.path)
    except TerrainError as exc:
        base["reason"] = str(exc)
        return base
    base.update(meta.to_dict())
    base["supported"] = True
    base["reason"] = ""
    return base


@router.get("/api/terrain/candidates")
def api_terrain_candidates() -> dict[str, Any]:
    """可拿来转地形的本地 DEM 栅格服务清单（不支持的也带原因，前端可提示）。"""
    items: list[dict[str, Any]] = []
    for service in state.SERVICES.all():
        if service.source != "local" or service.kind != "raster":
            continue
        items.append(_probe_payload(service))
    return {"candidates": items}


@router.post("/api/terrain/convert")
def api_terrain_convert(body: TerrainConvertBody) -> dict[str, Any]:
    """DEM 栅格服务 → 自包含 .mgterrain 地形文件 → 独立地形服务。"""
    service = _need_service(body.service)
    if service.source != "local" or service.kind != "raster":
        raise HTTPException(422, "只能选择本地栅格 DEM 服务来转地形（GEE / 外部瓦片 / 矢量 / 既有地形服务不支持）")
    if service.stale or service.path is None:
        raise HTTPException(409, "这个 DEM 服务的真源不在了，先重新发布 DEM")
    try:
        terrain.probe_dem(service.path)
    except TerrainUnsupported as exc:
        raise HTTPException(422, str(exc)) from exc
    except TerrainError as exc:
        raise HTTPException(422, str(exc)) from exc

    base_name = (body.name or "").strip() or f"{service.name} 地形"
    out_dir = state.SERVICES.terrain_dir()
    target = terrain.output_path(out_dir, base_name)
    try:
        meta = terrain.convert_dem(service.path, target)
        published = state.SERVICES.create(
            path=target, kind="terrain", name=base_name[:120], render_raw=None)
    except TerrainError as exc:
        raise HTTPException(422, str(exc)) from exc
    except ServiceError as exc:
        try:
            target.unlink(missing_ok=True)
        except OSError:
            pass
        raise HTTPException(422, str(exc)) from exc
    return {"service": published.to_dict(), "terrain": meta.to_dict(), "file": target.name}


def _tile_response(packed: bytes) -> Response:
    return Response(
        content=packed,
        media_type="application/vnd.quantized-mesh",
        headers={
            "Content-Encoding": "gzip",
            "Cache-Control": f"public, max-age={TILE_TTL}, immutable",
        },
    )


def _serve_tile(meta: terrain.TerrainMeta, z: int, x: int, y: int, *,
                sid: str, rev: int, token: str | None = None) -> Response:
    if z < 0 or z > meta.maxzoom:
        raise HTTPException(404, f"地形瓦片缩放级超出范围（0~{meta.maxzoom}）")
    try:
        packed = terrain.tile_gzip(meta, z, x, y, sid=sid)
    except TerrainUnavailable as exc:
        raise HTTPException(503, str(exc)) from exc
    except TerrainError as exc:
        raise HTTPException(500, f"生成地形瓦片失败：{exc}") from exc
    if packed is None:
        raise HTTPException(404, "这块地形瓦片没有有效高程数据")
    return _tile_response(packed)


@router.get("/api/services/{sid}/terrain/layer.json")
def api_service_terrain_layer(sid: str) -> JSONResponse:
    service = _need_service(sid)
    _path, meta = _terrain_source(service)
    payload = terrain.layer_json(meta, rev=service.rev, name=service.name)
    return JSONResponse(payload, headers={"Cache-Control": "no-cache"})


@router.get("/api/services/{sid}/terrain/{z}/{x}/{y}.terrain")
def api_service_terrain_tile(sid: str, z: int, x: int, y: int) -> Response:
    service = _need_service(sid)
    _path, meta = _terrain_source(service)
    return _serve_tile(meta, z, x, y, sid=sid, rev=service.rev)


# ---------------------------------------------------------------- 分享快照（冻结真源）

def _share_terrain(token: str, sid: str) -> tuple[dict[str, Any], terrain.TerrainMeta]:
    share = _need_share(token)
    snapshot = _share_snapshot(share)
    info = snapshot.sources.get(f"terrain:{sid}")
    if not info or info.get("kind") != "terrain" or not info.get("path"):
        raise HTTPException(404, "这份分享快照没有冻结该地形服务")
    path = Path(str(info["path"]))
    if not path.exists():
        raise HTTPException(409, "分享快照里冻结的地形文件不在了")
    try:
        meta = terrain.probe(path)
    except TerrainError as exc:
        raise HTTPException(422, str(exc)) from exc
    return info, meta


@router.get("/api/share/{token}/terrain/{sid}/layer.json")
def api_share_terrain_layer(token: str, sid: str) -> JSONResponse:
    info, meta = _share_terrain(token, sid)
    payload = terrain.layer_json(meta, rev=int(info.get("rev") or 0))
    return JSONResponse(payload, headers={"Cache-Control": "no-cache"})


@router.get("/api/share/{token}/terrain/{sid}/{z}/{x}/{y}.terrain")
def api_share_terrain_tile(token: str, sid: str, z: int, x: int, y: int) -> Response:
    info, meta = _share_terrain(token, sid)
    return _serve_tile(meta, z, x, y, sid=sid, rev=int(info.get("rev") or 0), token=token)