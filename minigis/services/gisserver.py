'''minigis 对外服务入口：装配 FastAPI app、异常处理与路由。

具体路由按域拆在 `minigis.services.api` 下（catalog / maps / tiles / render /
tools / gee / data / pages），共用的渲染、瓦片、范围工具在 `api/common.py`，
领域校验规则在 `minigis.catalog.map_rules`。

状态单例（CATALOG / SERVICES / MAPS / SHARES）实际住在 `api/state.py`；
本模块通过模块属性代理把读写转发过去，所以老写法 `server.MAPS = MapStore(...)`
（测试与脚本大量使用）仍然生效，各路由模块也总能看到替换后的实例。
'''
from __future__ import annotations

import os
import sys
from types import ModuleType
from typing import Any

from fastapi import FastAPI
from fastapi.responses import JSONResponse
from starlette.middleware.cors import CORSMiddleware
from starlette.requests import Request

from minigis import render
from minigis.catalog import MapError, ServiceError
from .api import state
from .api.catalog_api import router as catalog_router
from .api.maps_api import router as maps_router
from .api.tiles_api import router as tiles_router
from .api.render_api import router as render_router
from .api.tools_api import router as tools_router
from .api.gee_api import router as gee_router
from .api.data_api import router as data_router
from .api.spatial_api import router as spatial_router
from .api.terrain_api import router as terrain_router
from .api.pages import router as pages_router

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


def _mount_env_roots() -> None:
    """启动时按 MINIGIS_ROOTS 挂目录（os.pathsep 分隔）；坏路径只警告，不拦启动。

    默认空间永远排在最前面：没连任何文件夹时，界面上至少有一个能放东西、能存图的地方。
    它就是个普通目录，用户也可以不往里面放东西——它只是"一定有"。
    """
    try:
        state.CATALOG.mount(state.MAPS.ensure_space())
    except OSError as exc:
        print(f"[gisserver] 默认空间挂不上（{state.MAPS.space}）：{exc}")
    raw = os.environ.get("MINIGIS_ROOTS", "")
    for item in (part for part in raw.split(os.pathsep) if part):
        try:
            state.CATALOG.mount(item)
        except OSError as exc:
            print(f"[gisserver] 跳过 {item}：{exc}")


_mount_env_roots()

app.include_router(catalog_router)
app.include_router(maps_router)
app.include_router(tiles_router)
app.include_router(render_router)
app.include_router(tools_router)
app.include_router(gee_router)
app.include_router(data_router)
app.include_router(spatial_router)
app.include_router(terrain_router)
app.include_router(pages_router)


# ------------------------------------------------------------------ 兼容层
# 老的 `server.CATALOG / SERVICES / MAPS / SHARES` 读写全部转发到 api.state。
_STATE_NAMES = frozenset({"CATALOG", "SERVICES", "MAPS", "SHARES"})


class _ServerModule(ModuleType):
    def __getattr__(self, name: str) -> Any:
        if name in _STATE_NAMES:
            return getattr(state, name)
        raise AttributeError(f"module {__name__!r} has no attribute {name!r}")

    def __setattr__(self, name: str, value: Any) -> None:
        if name in _STATE_NAMES:
            setattr(state, name, value)
        else:
            super().__setattr__(name, value)

    def __dir__(self) -> list[str]:
        return sorted(set(super().__dir__()) | _STATE_NAMES)


sys.modules[__name__].__class__ = _ServerModule


# 路由处理器与共用工具的重导出：`from minigis.services.gisserver import api_ramps`
# 这类旧引用继续可用（测试和脚本在用）。
from .api.catalog_api import (  # noqa: E402,F401
    api_catalog, api_catalog_browse, api_catalog_cog, api_catalog_convert, api_catalog_delete,
    api_catalog_inspect, api_catalog_mount, api_catalog_unmount, api_catalog_view,
    api_mosaic, api_service_create, api_service_delete, api_service_update,
    api_services,
)
from .api.common import (  # noqa: E402,F401
    BLANK_TILE, DEMO, DEMO_TABLE, DIST, ROOT, TILES, TILE_TTL,
    _auto, _bounds_cached, _catalog_failure, _fetch, _fit_view, _mosaic_first,
    _need_path, _need_service, _probe, _row, _spec, _tile_covers,
    _tile_response, _titiler_url, _wgs84_bounds,
)
from .api.data_api import (  # noqa: E402,F401
    api_chart, api_raster_info, api_table_chart, api_table_page,
    api_table_state, api_table_suggest, api_vector, api_vector_info,
    api_vector_state, api_vector_table,
)
from .api.maps_api import (  # noqa: E402,F401
    api_map_create, api_map_delete, api_map_get, api_map_open, api_map_share,
    api_map_update, api_map_view, api_maps, api_service_preview,
    api_share_delete, api_share_view, api_space, _build_snapshot, _chart_data,
    _chart_table, _check_charts, _check_new_layers, _check_tables,
    _layer_bounds, _live_features, _live_tiles, _project_charts,
    _project_layer, _project_layers, _share_payload, _share_snapshot,
)
from .api.pages import (  # noqa: E402,F401
    asset, cesium_asset, healthz, index, map_page, share_page, share_page_plain,
)
from .api.render_api import (  # noqa: E402,F401
    api_bounds, api_classify, api_classify_methods, api_expression,
    api_legend, api_quick, api_ramps, api_spec, api_url,
)
from .api.tiles_api import (  # noqa: E402,F401
    api_preview, api_service_features, api_service_spec, api_service_tile,
    api_share_features, api_share_tile, api_tile, _snapshot_tile,
)
from .api.tools_api import (  # noqa: E402,F401
    api_tool_check, api_tool_job, api_tool_run, api_tools,
)
from .api.common import _need_publishable, _raster_source, _service_source, _bands_ok, _expr_stats  # noqa: E402,F401


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="127.0.0.1", port=8001)