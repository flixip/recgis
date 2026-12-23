"""矢量编辑落盘与空间能力：保存草稿、STRtree 索引、空间查询、空间分析。"""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Body

from minigis.core import spatial as spatial_core
from .common import _catalog_failure

router = APIRouter()


@router.post("/api/vector/save")
def api_vector_save(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    """把编辑草稿/分析结果写成矢量文件；覆盖旧文件必须显式 overwrite=true。"""
    try:
        return spatial_core.save_vector(
            body.get("path", ""),
            body.get("geojson"),
            overwrite=bool(body.get("overwrite", False)),
        )
    except Exception as exc:  # noqa: BLE001
        raise _catalog_failure(exc) from exc


@router.post("/api/spatial/index")
def api_spatial_index(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    """查看/重建一份矢量源的 STRtree 空间索引（文件按 mtime+size 缓存）。"""
    try:
        return spatial_core.index_info(body.get("source"), rebuild=bool(body.get("rebuild", False)))
    except Exception as exc:  # noqa: BLE001
        raise _catalog_failure(exc) from exc


@router.post("/api/spatial/query")
def api_spatial_query(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    """用空间索引查与查询几何满足谓词的要素。"""
    try:
        return spatial_core.query(
            body.get("source"),
            body.get("geometry"),
            predicate=str(body.get("predicate") or "intersects"),
            limit=int(body.get("limit") or 1000),
        )
    except Exception as exc:  # noqa: BLE001
        raise _catalog_failure(exc) from exc


@router.post("/api/spatial/analysis")
def api_spatial_analysis(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    """缓冲区 / 裁剪 / 相交 / 合并 / 差集，返回 WGS84 结果与统计。"""
    try:
        return spatial_core.analysis(
            body.get("source_a"),
            body.get("source_b"),
            str(body.get("op") or ""),
            distance=body.get("distance"),
        )
    except Exception as exc:  # noqa: BLE001
        raise _catalog_failure(exc) from exc