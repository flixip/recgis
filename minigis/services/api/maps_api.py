"""地图与分享：文档 CRUD、只读投影、快照与预览取景。"""
from __future__ import annotations

import copy
import time
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Body, HTTPException
from starlette.requests import Request

from minigis import render, terrain as terrain_lib
from minigis.catalog import (
    MAP_UNSET, MapDoc, MapError, MapLayer, Snapshot,
    parse_chart_spec, parse_map_charts, parse_map_dimension, parse_map_layers,
    parse_map_tables, parse_map_terrain, parse_map_view, map_rules,
)
from . import state
from .common import _auto, _fit_view, _mosaic_first, _service_source, _wgs84_bounds

router = APIRouter()


def _chart_table(chart) -> str:
    """图表引用的表服务 -> 真源路径（规则在 catalog.map_rules）。"""
    return map_rules.chart_table_path(chart, state.SERVICES.get)


def _chart_data(chart) -> tuple[dict[str, Any], dict[str, Any] | None]:
    """算一张图的数据。返回 (spec, data|None)：算不出来时 data 里带 error，不炸整张图。"""
    try:
        spec = parse_chart_spec(chart.spec).to_dict()
        made = state.CATALOG.table_chart(_chart_table(chart), chart.spec)
    except MapError as exc:
        return dict(chart.spec), {"error": str(exc)}
    except Exception as exc:                       # noqa: BLE001
        return dict(chart.spec), {"error": str(exc)}
    return spec, made.to_dict()


def _check_new_layers(doc, layers) -> None:
    map_rules.check_new_layers(doc, layers, state.SERVICES.get)


def _check_charts(charts, doc=None) -> None:
    map_rules.check_charts(charts, doc, state.SERVICES.get,
                           lambda path, spec: state.CATALOG.table_chart(path, spec))


def _check_tables(tables, doc=None) -> None:
    map_rules.check_tables(tables, doc, state.SERVICES.get)


def _check_terrain(terrain_id, doc=None, *, dimension: str | None = None) -> None:
    """新绑定的地形服务必须是「DEM 转地形」发布的本地地形服务，且地形文件能读。"""
    map_rules.check_terrain(terrain_id, doc, state.SERVICES.get)
    if not terrain_id or (doc is not None and getattr(doc, "terrain", None) == terrain_id):
        return
    if dimension is not None and dimension != "3d":
        raise HTTPException(422, "地形服务只能加到三维地图：二维地图不支持三维地形")
    service = state.SERVICES.get(terrain_id)
    if service is None or service.path is None:
        return
    try:
        terrain_lib.probe(service.path)
    except terrain_lib.TerrainError as exc:
        raise MapError(str(exc)) from exc


def _need_map(mid: str):
    doc = state.MAPS.get(mid)
    if doc is None:
        raise HTTPException(404, "地图不存在（可能已被删除）")
    return doc


def _need_share(token: str):
    share = state.SHARES.get(token)
    if share is None:
        raise HTTPException(404, "分享链接不存在（可能已撤销）")
    return share


def _shares_of_map(map_id: str) -> list[str]:
    return [share.token for share in state.SHARES.all() if share.map_id == map_id]




def _normalized_bounds(raw: Any) -> list[list[float]] | None:
    """校验并规范成 [[south, west], [north, east]]；不合法就 null。"""
    if not (isinstance(raw, (list, tuple)) and len(raw) == 2):
        return None
    try:
        (south, west), (north, east) = raw
        return [[float(south), float(west)], [float(north), float(east)]]
    except (TypeError, ValueError):
        return None


def _layer_bounds(service, sublayer: str | None = None) -> list[list[float]] | None:
    """给 Leaflet 的 bounds：视野外那几格不发请求。算不出来就 null，不拦渲染。

    GEE 子图层优先用它自己影像 footprint 的四至（发布/补算时存在 layers[].bounds）；
    没有该字段的旧服务才退回配置里的 AOI 范围（filterBounds / clip 几何）。
    服务级调用（单服务预览）取各输出图层范围的并集。
    """
    if service.source == "gee":
        gee = service.gee if isinstance(service.gee, dict) else {}
        layers = [layer for layer in (gee.get("layers") or []) if isinstance(layer, dict)]
        if sublayer:
            layer = next((item for item in layers if item.get("id") == sublayer), None)
            own = _normalized_bounds(layer.get("bounds")) if layer else None
            return own if own is not None else _normalized_bounds(gee.get("bounds"))
        boxes = [_normalized_bounds(layer.get("bounds")) for layer in layers]
        if layers and all(box is not None for box in boxes):
            valid = [box for box in boxes if box is not None]
            return [[min(box[0][0] for box in valid), min(box[0][1] for box in valid)],
                    [max(box[1][0] for box in valid), max(box[1][1] for box in valid)]]
        return _normalized_bounds(gee.get("bounds"))
    if service.path is None:
        return None
    try:
        west, south, east, north = _wgs84_bounds(service.path.as_posix())
    except (HTTPException, OSError, ValueError):
        return None
    return [[south, west], [north, east]]


@router.get("/api/maps")
def api_maps() -> dict[str, Any]:
    """最近工程。shares 是每张图当前的分享 token（一张图最多一个）。

    这里列的是"最近打开过、且文件还在"的那几张；真源是磁盘上的 *.mapjson，
    要打开不在列表里的文件走 `/api/maps/open`。
    """
    tokens: dict[str, list[str]] = {}
    for share in state.SHARES.all():
        tokens.setdefault(share.map_id, []).append(share.token)
    return {"maps": [{**doc.to_dict(), "shares": tokens.get(doc.id, [])}
                     for doc in state.MAPS.all()],
            "home": state.MAPS.path.parent.as_posix(),
            "space": state.MAPS.space.as_posix()}


@router.get("/api/space")
def api_space() -> dict[str, Any]:
    """默认空间：没连文件夹时也能放东西、存地图的那个目录（它同时是一个 catalog 根）。"""
    path = state.MAPS.ensure_space()
    return {"path": path.as_posix(), "mounted": path.resolve() in state.CATALOG.roots}


@router.post("/api/maps/open")
def api_map_open(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    """按文件打开一张图：文件内容为准，认下来之后进最近工程。"""
    raw = str(body.get("path") or "").strip()
    if not raw:
        raise HTTPException(422, "要指定 path（*.mapjson 的绝对路径）")
    try:
        doc = state.MAPS.open_path(raw)
    except FileNotFoundError as exc:
        raise HTTPException(404, str(exc)) from exc
    except MapError as exc:
        raise HTTPException(422, str(exc)) from exc
    except (KeyError, TypeError, ValueError) as exc:
        raise HTTPException(422, f"这个工程文件读不出来：{exc}") from exc
    return {**doc.to_dict(), "shares": _shares_of_map(doc.id)}


@router.post("/api/maps")
def api_map_create(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    layers = parse_map_layers(body.get("layers"))
    _check_new_layers(None, layers)
    tables = parse_map_tables(body.get("tables"))
    _check_tables(tables)
    charts = parse_map_charts(body.get("charts"))
    _check_charts(charts)
    terrain_id = parse_map_terrain(body.get("terrain"))
    _check_terrain(terrain_id, dimension=parse_map_dimension(body.get("dimension")))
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
    doc = state.MAPS.create(name=body.get("name"), layers=layers,
                      view=body.get("view"), basemap=body.get("basemap"),
                      basemaps=body.get("basemaps"),
                      dimension=body.get("dimension"), terrain=terrain_id,
                      tables=tables, charts=charts, layout=body.get("layout"), path=target)
    return {**doc.to_dict(), "shares": []}


@router.get("/api/maps/{mid}")
def api_map_get(mid: str) -> dict[str, Any]:
    doc = _need_map(mid)
    return {**doc.to_dict(), "shares": _shares_of_map(doc.id)}


@router.patch("/api/maps/{mid}")
def api_map_update(mid: str, body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    doc = _need_map(mid)
    # 维度是创建时选定的工程属性：允许原样带回，不允许在项目内改掉
    if "dimension" in body and parse_map_dimension(body["dimension"], strict=True) != doc.dimension:
        raise HTTPException(422, "地图维度创建时已确定，不能在项目内修改")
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
    terrain_id: Any = MAP_UNSET
    if "terrain" in body:
        terrain_id = parse_map_terrain(body["terrain"])
        _check_terrain(terrain_id, doc, dimension=doc.dimension)
    changed = state.MAPS.update(
        mid,
        name=body["name"] if "name" in body else MAP_UNSET,
        layers=layers,
        tables=tables,
        charts=charts,
        view=body["view"] if "view" in body else MAP_UNSET,
        basemap=body["basemap"] if "basemap" in body else MAP_UNSET,
        basemaps=body["basemaps"] if "basemaps" in body else MAP_UNSET,
        terrain=terrain_id,
        layout=body["layout"] if "layout" in body else MAP_UNSET,
    )
    return {**changed.to_dict(), "shares": _shares_of_map(changed.id)}


@router.delete("/api/maps/{mid}")
def api_map_delete(mid: str) -> dict[str, Any]:
    if not state.MAPS.delete(mid):
        raise HTTPException(404, "地图不存在（可能已被删除）")
    tokens = state.SHARES.delete_by_map(mid)      # 地图没了，链接一并作废
    return {"deleted": True, "id": mid, "shares": tokens}


@router.post("/api/maps/{mid}/share")
def api_map_share(mid: str, request: Request) -> dict[str, Any]:
    """把这张地图挂出去：先要 token（瓦片地址里要拼它），再把这一版拍成快照。

    重复调用 = 用工作区**当前**这一版重拍，token 不变——链接不漂移，内容跟着作者走。
    要撤就是删这条 token：快照住在记录里，一起没。
    """
    doc = _need_map(mid)
    share = state.SHARES.create(doc.id)
    frozen = state.SHARES.freeze(share.token, _build_snapshot(share))
    share = frozen or share
    base = str(request.base_url).rstrip("/")
    return {"token": share.token, "map_id": doc.id,
            "url": f"{base}/s/{share.token}", "created_at": share.created_at,
            "took_at": share.snapshot.took_at if share.snapshot else 0}


@router.delete("/api/shares/{token}")
def api_share_delete(token: str) -> dict[str, Any]:
    """撤分享：这条 token 连同它那份快照一起删，链接立刻失效。"""
    share = state.SHARES.get(token)
    if share is None or not state.SHARES.delete(token):
        raise HTTPException(404, "分享链接不存在（可能已撤销）")
    return {"deleted": True, "token": token, "map_id": share.map_id,
            "snapshot": share.snapshot is not None}




def _share_legend(service) -> dict[str, Any] | None:
    """只读页的色标：与工作台同一条图例生成路径，但只带色标本身。

    观看者要看到制图人看到的那份色带，所以不能由前端自己按 colormap 猜颜色；
    同时不把 spec 里别的（路径、统计、ovr）带出去——只读页用不上，也不该知道。
    """
    if service.kind == "vector" or service.source == "gee":
        return None
    try:
        path = _service_source(service)
        src = _mosaic_first(path)[0] if service.kind == "mosaic" else path
        spec = (render.parse_render(service.render, strict=True) if service.render
                else _auto(str(src)))
        return render.legend_payload(spec, str(src))
    except Exception:                              # noqa: BLE001
        return None                                # 色标算不出来不该让整张图打不开


def _frozen_tiles(service, path: Path | None,
                  sublayer: str | None = None) -> dict[str, Any]:
    """这一刻这一层怎么出图：真源 + 那份 render + rev；GEE 层冻住整份算子链配置。

    render 存服务自己那份 config（服务发布时就落好了具体值，不会等于"看情况"）。
    快照之后服务改了渲染，观看者那屏**不动**——他要看的是作者拍的那一刻；
    想让别人看到新画法就重拍一次（同一个 token）。
    """
    if service.source == "gee":
        if service.kind == "vector":
            return {"kind": "vector",
                    "path": Path(str(service.path)).as_posix() if service.path else None,
                    "rev": service.rev}
        return {"kind": "gee", "gee": copy.deepcopy(service.gee or {}),
                "sublayer": sublayer, "rev": service.rev}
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
    display_name = service.name
    if item.sublayer and isinstance(service.gee, dict):
        sub = next((layer for layer in (service.gee.get("layers") or [])
                    if layer.get("id") == item.sublayer), None)
        if sub and sub.get("name") and (service.kind != "vector"
                                            or sub["name"] != service.name):
            display_name = f"{service.name} · {sub['name']}"
    return {"service": service.id, "sublayer": item.sublayer,
            "name": display_name, "kind": service.kind,
            "source": service.source, "mode": service.mode, "rev": service.rev,
            "visible": item.visible, "opacity": item.opacity,
            "legend": legend, "legend_spec": _share_legend(service),
            "vector_style": copy.deepcopy(service.vector_style),
            "bounds": _layer_bounds(service, item.sublayer),
            "tiles": tiles, "features": features}


def _project_layers(doc, *, tiles_for, features_for) -> tuple[list[dict[str, Any]], int]:
    """文档的层 → 观看者的层。服务没了/失效了/是表：记一笔缺失，不报错。

    一个服务坏了不该让整张图打不开——观看者该看到"其余部分 + 有层失效了"。
    """
    layers: list[dict[str, Any]] = []
    missing = 0
    for item in doc.layers:
        service = state.SERVICES.get(item.service)
        if service is None or service.stale or service.kind == "table":
            missing += 1
            continue
        if service.source == "gee":
            config = service.gee if isinstance(service.gee, dict) else {}
            valid_ids = {layer.get("id") for layer in (config.get("layers") or [])
                         if isinstance(layer, dict)}
            if not item.sublayer or item.sublayer not in valid_ids:
                missing += 1
                continue
        layers.append(_project_layer(service, item,
                                     tiles=tiles_for(service, item.sublayer),
                                     features=features_for(service)))
    return layers, missing


def _project_charts(doc) -> list[dict[str, Any]]:
    """图表：数据在服务端聚合成一份，观看者不碰表。"""
    charts: list[dict[str, Any]] = []
    for chart in doc.charts:
        spec, data = _chart_data(chart)
        service = state.SERVICES.get(chart.service)
        charts.append({"id": chart.id, "slot": chart.slot,
                       "service": chart.service,
                       "name": service.name if service else "",
                       "spec": spec, "data": data})
    return charts


def _live_tiles(service, sublayer: str | None = None) -> str | None:
    """实时视图的瓦片：外部服务用它自己的模板（我们本来就不出图），本地/GEE 走服务路由。"""
    if service.kind == "vector":
        return None
    if service.source == "gee":
        if not sublayer:
            return None
        return (f"/api/services/{service.id}/layers/{sublayer}/tiles"
                f"/{{z}}/{{x}}/{{y}}.png?rev={service.rev}")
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
    doc = state.MAPS.get(share.map_id)
    if doc is None:
        raise HTTPException(404, "这张地图已被删除，分享链接失效")

    token = share.token

    def tiles_for(service, sublayer: str | None = None):
        if service.kind == "vector":
            return None
        if service.source == "gee":
            if not sublayer:
                return None
            return (f"/api/share/{token}/tiles/{service.id}/{sublayer}"
                    f"/{{z}}/{{x}}/{{y}}.png?rev={service.rev}")
        return (f"/api/share/{token}/tiles/{service.id}"
                f"/{{z}}/{{x}}/{{y}}.png?rev={service.rev}")

    def features_for(service):
        return f"/api/share/{token}/features/{service.id}" if service.kind == "vector" else None

    layers, missing = _project_layers(doc, tiles_for=tiles_for, features_for=features_for)

    # 冻结件：服务端自己用（出瓦片要真源 + 那一刻的渲染），不进只读页
    sources: dict[str, dict[str, Any]] = {}
    for item in doc.layers:
        service = state.SERVICES.get(item.service)
        if service is None or service.stale or service.kind == "table":
            continue
        if service.source == "gee":
            if service.kind == "vector":
                sources[service.id] = _frozen_tiles(service, None)
                continue
            if not item.sublayer:
                continue
            sources[f"{service.id}/{item.sublayer}"] = _frozen_tiles(
                service, None, item.sublayer)
            continue
        local = service.source == "local" and service.path is not None
        sources[service.id] = _frozen_tiles(service, service.path if local else None)

    # 三维地形：把绑定的地形服务产物（.mgterrain）冻进快照，分享页的 layer.json / 瓦片只读这份
    terrain_url: str | None = None
    terrain_service = state.SERVICES.get(doc.terrain) if doc.dimension == "3d" and doc.terrain else None
    if (terrain_service is not None and not terrain_service.stale
            and terrain_service.source == "local" and terrain_service.kind == "terrain"
            and terrain_service.path is not None):
        # CesiumTerrainProvider.fromUrl 自己会拼 /layer.json，这里给地形目录地址（不带 layer.json）
        terrain_url = f"/api/share/{token}/terrain/{terrain_service.id}"
        sources[f"terrain:{terrain_service.id}"] = {
            "kind": "terrain", "path": terrain_service.path.as_posix(),
            "rev": terrain_service.rev,
        }

    return Snapshot(
        map={"id": doc.id, "name": doc.name,
             "view": doc.view.to_dict(), "basemap": doc.basemap,
             "dimension": doc.dimension,
             "terrain": terrain_url,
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
    state.SHARES.freeze(share.token, made)
    return made


def _share_payload(share) -> dict[str, Any]:
    """只读投影：整份来自快照，一个字段都不现查。"""
    return {"token": share.token, **_share_snapshot(share).view(),
            "allow": {"toggle": True, "opacity": True},
            "created_at": share.created_at}


@router.get("/api/share/{token}")
def api_share_view(token: str) -> dict[str, Any]:
    """只读投影。前端只读页拿这一份就能画出整张图，不需要再问服务表。"""
    return _share_payload(_need_share(token))


@router.get("/api/maps/{mid}/view")
def api_map_view(mid: str) -> dict[str, Any]:
    """实时只读投影：结构与 `/api/share/{token}` 一模一样，但不冻。

    为什么要有它：分享是"给别人看、并且冻结"的东西；自己在右栏看自己的图，要的是
    此刻这一版。插件直接吃这一份，于是既不用先挂分享，也不会看到过期的画面。
    """
    doc = _need_map(mid)
    layers, missing = _project_layers(doc, tiles_for=_live_tiles,
                                      features_for=_live_features)
    terrain_url: str | None = None
    if doc.dimension == "3d" and doc.terrain:
        tsvc = state.SERVICES.get(doc.terrain)
        if (tsvc is not None and not tsvc.stale and tsvc.source == "local"
                and tsvc.kind == "terrain" and tsvc.path is not None):
            terrain_url = f"/api/services/{tsvc.id}/terrain"
    return {"live": True, "token": None,
            "map": {"id": doc.id, "name": doc.name, "view": doc.view.to_dict(),
                    "basemap": doc.basemap, "dimension": doc.dimension,
                    "terrain": terrain_url,
                    "layout": doc.layout.to_dict()},
            "layers": layers, "charts": _project_charts(doc), "missing": missing,
            "allow": {"toggle": True, "opacity": True},
            "created_at": doc.created_at, "updated_at": doc.updated_at}


@router.get("/api/services/{sid}/preview")
def api_service_preview(sid: str) -> dict[str, Any]:
    """单个服务的只读投影：开始页点一个服务就地看，不必先存一张图。

    结构和 `/api/maps/{id}/view` 一样，只是"文档"是现攒的：一层、默认底图、
    相机按数据范围摆好。它不落盘、不进最近工程——看完关掉就没了。
    """
    service = state.SERVICES.get(sid)
    if service is None:
        raise HTTPException(404, "服务不存在")
    if service.kind == "table":
        raise HTTPException(422, "表没有地图可预览")
    if service.kind == "terrain":
        raise HTTPException(422, "地形服务不能单独二维预览：加入三维地图后会直接作为地形")
    if service.stale:
        raise HTTPException(409, "这个服务的真源不在了，先重新发布")

    view = _fit_view(_layer_bounds(service))
    if service.source == "gee" and service.kind != "vector":
        config = service.gee if isinstance(service.gee, dict) else {}
        output_layers = [layer for layer in (config.get("layers") or [])
                         if isinstance(layer, dict) and layer.get("id")]
        if not output_layers:
            raise HTTPException(422, "这个 GEE 服务只返回 getInfo 结果，没有可预览的瓦片图层")
        doc_layers = tuple(MapLayer(sid, True, 1.0, None, layer["id"])
                           for layer in output_layers)
    elif service.source == "gee":
        config = service.gee if isinstance(service.gee, dict) else {}
        output_layers = [layer for layer in (config.get("layers") or [])
                         if isinstance(layer, dict) and layer.get("id")]
        doc_layers = tuple(MapLayer(sid, True, 1.0, None, layer["id"])
                           for layer in output_layers[:1]) or (MapLayer(sid, True, 1.0),)
    else:
        doc_layers = (MapLayer(sid, True, 1.0),)
    pseudo = MapDoc(
        id=f"preview:{sid}", name=service.name,
        layers=doc_layers,
        view=parse_map_view(view),
        basemap="amap-img",
    )
    layers, missing = _project_layers(pseudo, tiles_for=_live_tiles,
                                      features_for=_live_features)
    return {"live": True, "preview": True, "token": None,
            "map": {"id": pseudo.id, "name": pseudo.name, "view": pseudo.view.to_dict(),
                    "basemap": pseudo.basemap, "dimension": pseudo.dimension,
                    "terrain": None,
                    "layout": pseudo.layout.to_dict()},
            "layers": layers, "charts": [], "missing": missing,
            "allow": {"toggle": True, "opacity": True},
            "created_at": 0.0, "updated_at": 0.0}
