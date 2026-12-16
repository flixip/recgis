"""数据属性与出数：矢量要素/属性表、栅格属性、表分页/建议、地图图表取数。"""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Body, HTTPException

from minigis.catalog import parse_map_charts
from . import state
from .common import (
    DEMO, DEMO_TABLE, _catalog_failure, _need_raster_like, _need_table,
    _need_vector,
)
from .maps_api import _chart_data

router = APIRouter()


@router.get("/api/vector/state")
def api_vector_state(path: str | None = None, layer: str | None = None) -> dict[str, Any]:
    """矢量详情：坐标系、字段、层清单、当前层要素数。不读几何，面板选中时用。"""
    target = path or str(DEMO)
    _need_vector(target)
    try:
        return state.CATALOG.vector(target, layer).to_dict()
    except Exception as exc:                       # noqa: BLE001
        raise _catalog_failure(exc) from exc


@router.get("/api/vector")
def api_vector(path: str | None = None,
               layer: str | None = None,
               limit: int = state.CATALOG.VECTOR_LIMIT,
               simplify: float | None = None) -> dict[str, Any]:
    """矢量入图：状态 + 要素页。要素已转 EPSG:4326，前端直接丢给 Leaflet。

    limit 默认 2000（够画一张图），上限 VECTOR_MAX；多出来的部分由
    truncated 说明，不假装给了全量。simplify 是抽稀容差（度）。
    """
    target = path or str(DEMO)
    _need_vector(target)
    try:
        made = state.CATALOG.vector(target, layer)
        page = state.CATALOG.features(target, layer=made.layer, limit=limit, simplify=simplify)
    except Exception as exc:                       # noqa: BLE001
        raise _catalog_failure(exc) from exc
    return {"path": target, "state": made.to_dict(), "features": page.to_dict()}


@router.get("/api/raster/info")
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
            return state.CATALOG.expression_info(target, expression).to_dict()
        return state.CATALOG.raster_info(target).to_dict()
    except Exception as exc:                       # noqa: BLE001
        raise _catalog_failure(exc) from exc


@router.get("/api/vector/info")
def api_vector_info(path: str | None = None, layer: str | None = None) -> dict[str, Any]:
    """矢量属性面板：基本信息 + 点/线/面构成 + 字段表（不读属性行）。"""
    target = path or str(DEMO)
    _need_vector(target)
    try:
        return state.CATALOG.vector_info(target, layer).to_dict()
    except Exception as exc:                       # noqa: BLE001
        raise _catalog_failure(exc) from exc


@router.get("/api/vector/table")
def api_vector_table(path: str | None = None, layer: str | None = None,
                     offset: int = 0, limit: int = state.CATALOG.TABLE_LIMIT) -> dict[str, Any]:
    """属性表一页：不含几何，offset/limit 分页，limit 上限 TABLE_MAX。

    越界翻页给空页 + total，不报错——前端把"最后一页"翻过去是正常操作。
    """
    target = path or str(DEMO)
    _need_vector(target)
    try:
        return state.CATALOG.vector_table(target, layer=layer,
                                    offset=offset, limit=limit).to_dict()
    except Exception as exc:                       # noqa: BLE001
        raise _catalog_failure(exc) from exc


@router.get("/api/table/state")
def api_table_state(path: str | None = None, sheet: str | None = None) -> dict[str, Any]:
    """表的结构 + 每列摘要：类型、缺失、唯一值数、数值范围。

    表没有坐标系也没有范围——它不是地理数据，不进地图。这一条不是限制，
    是口径：能上地图的东西才有图层，表只有"数据"和"怎么展示"。
    """
    target = path or str(DEMO_TABLE)
    _need_table(target)
    try:
        return state.CATALOG.table(target, sheet).to_dict()
    except Exception as exc:                       # noqa: BLE001
        raise _catalog_failure(exc) from exc


@router.get("/api/table/page")
def api_table_page(path: str | None = None, sheet: str | None = None,
                   offset: int = 0, limit: int = state.CATALOG.TABLE_LIMIT) -> dict[str, Any]:
    """表的一页：offset/limit 分页，limit 上限 TABLE_MAX。越界给空页 + total。"""
    target = path or str(DEMO_TABLE)
    _need_table(target)
    try:
        return state.CATALOG.table_page(target, sheet=sheet,
                                  offset=offset, limit=limit).to_dict()
    except Exception as exc:                       # noqa: BLE001
        raise _catalog_failure(exc) from exc


@router.get("/api/table/suggest")
def api_table_suggest(path: str | None = None, sheet: str | None = None) -> dict[str, Any]:
    """这张表能怎么画：一个能直接用的默认组合 + 维度/度量候选。

    建议只用来"起手"，用户改过之后就以文档里的 spec 为准——不追着数据自动改。
    """
    target = path or str(DEMO_TABLE)
    _need_table(target)
    try:
        return state.CATALOG.table_suggest(target, sheet).to_dict()
    except Exception as exc:                       # noqa: BLE001
        raise _catalog_failure(exc) from exc


@router.post("/api/table/chart")
def api_table_chart(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    """按 spec 聚合出图的数据：类目 + 系列。

    聚合在服务端算（pandas），前端只画——和属性表分页同一个理由：
    大表不该被拉进浏览器再 groupby。表不进地图，图挂在文档的 charts 上。
    """
    target = str(body.get("path") or DEMO_TABLE)
    sheet = body.get("sheet")
    _need_table(target)
    try:
        return state.CATALOG.table_chart(target, body.get("spec") or {}, sheet=sheet).to_dict()
    except Exception as exc:                       # noqa: BLE001
        raise _catalog_failure(exc) from exc


@router.post("/api/chart")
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
