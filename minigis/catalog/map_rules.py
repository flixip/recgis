"""地图文档里的引用规则：层、表、图表该指向什么。

从 gisserver 下沉到这里：这些是"地图文档能放什么"的领域规则，不该长在
HTTP 路由文件里，也不该抛 HTTPException——统一抛 MapError，由 app 的
异常处理器翻成 422。服务查询与图表出数通过参数传进来，规则本身不持有状态。
"""
from __future__ import annotations

from typing import Any, Callable, Iterable

from .maps import MapError

ServiceLookup = Callable[[str], Any]


def check_new_layers(doc: Any, layers: Iterable[Any], get_service: ServiceLookup) -> None:
    """新加的层必须指向活着的服务，且必须是能上地图的东西。

    表被明确挡在这里，不是忘了：表没有范围，它不占地图上的位置。
    一旦允许它进 layers，前端每处都要判断"这层是不是没有几何"，图表也会
    被绑到图层上——那正是"表不是地理数据"这条口径要避免的事。
    """
    known = {(layer.service, layer.sublayer) for layer in (doc.layers if doc else ())}
    for layer in layers:
        if (layer.service, layer.sublayer) in known:
            continue
        service = get_service(layer.service)
        if service is None:
            raise MapError(f"没有这个服务：{layer.service}（先发布，再放进地图）")
        if service.kind == "table":
            raise MapError(f"表不是图层：{service.name} 没有范围，不进地图（图表走另一条线）")
        if service.kind == "terrain":
            raise MapError(f"地形不是叠加图层：「{service.name}」加入三维地图会直接作为地形，不要放进图层列表")
        if service.source == "gee":
            config = service.gee if isinstance(service.gee, dict) else {}
            sublayers = [item.get("id") for item in (config.get("layers") or [])
                         if isinstance(item, dict)]
            if not sublayers:
                raise MapError(f"「{service.name}」只返回 getInfo 结果，没有可上地图的图层")
            if not layer.sublayer:
                raise MapError(f"GEE 服务「{service.name}」入图要指定输出图层（sublayer）")
            if layer.sublayer not in sublayers:
                raise MapError(f"「{service.name}」没有输出图层：{layer.sublayer}")
        elif layer.sublayer:
            raise MapError("只有 GEE 服务支持子图层（sublayer）")


def check_terrain(terrain: str | None, doc: Any, get_service: ServiceLookup) -> None:
    """三维地形绑定的服务必须是「DEM 转地形」发布的本地地形服务；老文档里已有的引用不重查。"""
    if terrain is None:
        return
    if doc is not None and getattr(doc, "terrain", None) == terrain:
        return
    service = get_service(terrain)
    if service is None:
        raise MapError(f"没有这个服务：{terrain}（地形要绑定已发布的本地地形服务，先做「DEM 转地形」）")
    if service.kind != "terrain" or service.source != "local":
        raise MapError(
            f"地形只支持本地地形服务（用「DEM 转地形」生成）：{service.name} 是 {service.source}/{service.kind}，不是地形服务")
    if service.path is None or service.stale:
        raise MapError(f"地形服务「{service.name}」的地形文件不在了，请重新用 DEM 转地形生成并发布")


def chart_table_path(chart: Any, get_service: ServiceLookup) -> str:
    """图表引用的表服务 -> 真源路径。图只能从表来：别的服务没有"列"这件事。"""
    service = get_service(chart.service)
    if service is None:
        raise MapError(f"没有这个服务：{chart.service}（先发布，再挂图）")
    if service.kind != "table":
        raise MapError(f"图只能挂在表服务上：{service.name} 是{service.kind}")
    if service.path is None or service.stale:
        raise MapError(f"表服务「{service.name}」的真源不在了，图没法出数")
    return service.path.as_posix()


def check_charts(charts: Iterable[Any], doc: Any,
                 get_service: ServiceLookup, draw: Callable[[str, Any], Any]) -> None:
    """保存前先算一遍：列不存在的图不该被存进文档（存了也只是每次打开都报错）。

    和 `check_tables` 一个口径：已经在文档里的图（doc.charts 里的 id）不再重查——
    表服务被删了也不该让旧图存不回去。新加的图必须真的能画出来。
    """
    known = {chart.id for chart in doc.charts} if doc else set()
    for chart in charts:
        if chart.id in known:
            continue
        try:
            draw(chart_table_path(chart, get_service), chart.spec)
        except MapError:
            raise
        except Exception as exc:                   # noqa: BLE001
            raise MapError(f"这张图画不出来：{exc}") from exc


def check_tables(tables: Iterable[str], doc: Any, get_service: ServiceLookup) -> None:
    """挂在图上的表（图上数据里的「表」）：新挂上来的必须是活着的表服务。

    表不进 layers（`check_new_layers` 挡了），挂在文档的 tables 里只做两件事：
    看属性、给图表当数据源。非表服务混进来不行——它画得成一层，不该走这条线。
    已经在文档里的（doc.tables）不再重查：服务删了也不该让旧图存不回去。
    """
    known = set(doc.tables) if doc else set()
    for sid in tables:
        if sid in known:
            continue
        service = get_service(sid)
        if service is None:
            raise MapError(f"没有这个服务：{sid}（先发布，再挂到图上）")
        if service.kind != "table":
            raise MapError(f"只有表服务能挂进图上数据的「表」：{service.name} 是{service.kind}")