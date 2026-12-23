"""GEE 只读服务的运行时：算子链 -> ee 对象、mapid、getInfo 与瓦片代理。

这里持有当前后端进程里的 GEE 产物缓存（mapid / 自动拉伸参数 / getInfo），
不落盘、也不 import ee 到模块层；真正使用时才通过 ``session.require_ee()`` 取。
每个缓存键都把「哪个服务（或哪份分享快照）+ 哪一版」算进去，服务更新或快照重拍
不会读到旧的 mapid。
"""
from __future__ import annotations

import base64
import copy
import hashlib
import json
import logging
import re
import threading
import time
from collections import OrderedDict
from typing import Any, Literal

from . import credentials as credentials_mod
from . import session as session_mod
from .operators import (
    LAYER_OPS, METADATA_OPS, OPERATOR_SPECS, REDUCE_OPS, START_TYPE,
    GeeRuntimeError, clip_custom_geometry, filter_bounds_geometry, geojson_bounds,
    layer_config_of,
)

_MAPID_TTL = 3 * 3600
_MAPID_MAX = 64
_AUTO_MAX = 64
_INFO_MAX = 8
_LOG = logging.getLogger(__name__)
BoundsSource = Literal["layer", "image", "aoi", "none"]

_STATE_LOCK = threading.RLock()
_LOCKS: dict[tuple[Any, ...], threading.Lock] = {}
_MAPIDS: OrderedDict[tuple[Any, ...], dict[str, Any]] = OrderedDict()
_AUTOS: OrderedDict[tuple[Any, ...], dict[str, Any]] = OrderedDict()
_INFOS: OrderedDict[tuple[Any, ...], dict[str, Any]] = OrderedDict()

_HTTP_LOCK = threading.Lock()
_HTTP_SESSION: Any = None
_HTTP_PROXY: str | None | object = object()


def clean_error(exc: BaseException) -> str:
    """GEE 异常文本：去掉可能的令牌值，压成一行。"""
    text = " ".join(str(exc).split()) or type(exc).__name__
    text = re.sub(r"(?i)(access_token|refresh_token|authorization)\s*[=:]\s*\S+",
                  r"\1=***", text)
    return text[:600]


def config_fingerprint(config: dict[str, Any]) -> str:
    payload = json.dumps(config, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha1(payload.encode("utf-8")).hexdigest()[:12]


def _ee() -> Any:
    return session_mod.require_ee()


def _key_lock(key: tuple[Any, ...]) -> threading.Lock:
    with _STATE_LOCK:
        lock = _LOCKS.get(key)
        if lock is None:
            lock = threading.Lock()
            _LOCKS[key] = lock
        return lock


def _cache_get(cache: OrderedDict, key: tuple[Any, ...]) -> Any:
    with _STATE_LOCK:
        value = cache.get(key)
        if value is not None:
            cache.move_to_end(key)
        return value


def _cache_put(cache: OrderedDict, key: tuple[Any, ...], value: Any, limit: int) -> None:
    with _STATE_LOCK:
        cache.pop(key, None)
        cache[key] = value
        cache.move_to_end(key)
        while len(cache) > limit:
            cache.popitem(last=False)


# ------------------------------------------------------------------ 编译

def _ee_geometry(ee: Any, snapshot: dict[str, Any]) -> Any:
    kind = snapshot.get("type")
    if kind == "FeatureCollection":
        return ee.FeatureCollection(snapshot).geometry()
    if kind == "Feature":
        return ee.Feature(snapshot).geometry()
    return ee.Geometry(snapshot)


def compile_chain(ee: Any, config: dict[str, Any]) -> tuple[Any, list[dict[str, Any]]]:
    """按规范配置构造 ee 对象；同时收集每个出图层算子当时的 Image 快照。"""
    dataset_type = config.get("dataset_type")
    if dataset_type not in START_TYPE:
        raise GeeRuntimeError("GEE 服务配置缺少合法的 dataset_type")
    dataset_id = config.get("dataset_id")
    if not dataset_id:
        raise GeeRuntimeError("GEE 服务配置缺少 dataset_id")
    obj: Any = (ee.ImageCollection(dataset_id) if dataset_type == "image_collection"
                else ee.Image(dataset_id))
    outputs: list[dict[str, Any]] = []
    fb_geometry = filter_bounds_geometry(config)
    layer_by_op = {
        int(layer["op_index"]): layer
        for layer in (config.get("layers") or [])
        if isinstance(layer.get("op_index"), int)
    }

    for index, op in enumerate(config.get("operators") or []):
        name = op.get("name")
        params = op.get("params") or {}
        if name == "filterDate":
            obj = obj.filterDate(params["start"], params["end"])
        elif name == "filterBounds":
            obj = obj.filterBounds(_ee_geometry(ee, params["geometry"]))
        elif name == "limit":
            obj = obj.limit(int(params["limit"]))
        elif name == "filterMetadata":
            fn = getattr(ee.Filter, METADATA_OPS[params["op"]])
            obj = obj.filter(fn(params["name"], params["value"]))
        elif name == "select":
            obj = obj.select(list(params["bands"]))
        elif name in REDUCE_OPS:
            obj = getattr(obj, name)()
        elif name == "clip":
            snapshot = (fb_geometry if params.get("mode") == "same"
                        else params.get("geometry"))
            if not isinstance(snapshot, dict):
                raise GeeRuntimeError("clip 缺少可用的空间范围")
            obj = obj.clip(_ee_geometry(ee, snapshot))
        elif name in LAYER_OPS:
            layer = layer_by_op.get(index)
            if layer is None:
                raise GeeRuntimeError(f"第 {index + 1} 个出图层算子缺少图层配置")
            outputs.append({"layer": layer, "image": obj})
        else:
            raise GeeRuntimeError(f"不认识的算子：{name}")
    return obj, outputs


def final_type_of(config: dict[str, Any]) -> str:
    dataset_type = config.get("dataset_type")
    if dataset_type not in START_TYPE:
        return "Image"
    current = START_TYPE[dataset_type]
    for op in config.get("operators") or []:
        spec = OPERATOR_SPECS.get(str(op.get("name") or ""))
        if spec and spec.get("output") != "SAME":
            current = spec["output"]
    return current


# ------------------------------------------------------------------ 影像自身范围

def _image_bounds_detail(image: Any) -> tuple[list[list[float]] | None, str | None]:
    """同 ``_image_bounds``，但把取不到范围的原因带出来，避免静默兜底。"""
    try:
        info = image.geometry().bounds().getInfo()
    except Exception as exc:  # noqa: BLE001
        return None, clean_error(exc)
    bounds = geojson_bounds(info)
    if not _valid_bounds(bounds):
        return None, "影像 footprint 为空或不是有效范围"
    return bounds, None


def _image_bounds(image: Any) -> list[list[float]] | None:
    """输出 Image 自身 footprint 的 WGS84 四至，形状同 Leaflet bounds。

    不能用 filterBounds 的矢量范围代替：筛选只决定选哪些景，最终影像可能只
    盖住其中一小块（例如 5 景 first + clip），取景应贴着真正有数据的范围。
    """
    bounds, _error = _image_bounds_detail(image)
    return bounds


def _bounds_source_of(layer: dict[str, Any]) -> BoundsSource:
    source = layer.get("bounds_source")
    if source in ("layer", "image", "aoi", "none"):
        return source
    return "layer"


def _resolve_bounds(
    layer: dict[str, Any], image: Any, fallback_bounds: Any,
) -> tuple[list[list[float]] | None, BoundsSource, str | None]:
    """按「已有图层范围 → 影像自身 footprint → AOI 兜底 → 无」取范围并标明来源。"""
    existing = layer.get("bounds")
    if _valid_bounds(existing):
        return existing, _bounds_source_of(layer), None
    bounds, error = _image_bounds_detail(image)
    if _valid_bounds(bounds):
        return bounds, "image", None
    if _valid_bounds(fallback_bounds):
        return fallback_bounds, "aoi", error or "影像自身范围为空"
    return None, "none", error or "影像自身范围为空且配置没有 AOI 兜底"


def _log_bounds_fallback(layer_name: str, source: BoundsSource, error: str | None) -> None:
    if source == "aoi":
        _LOG.warning("GEE 图层「%s」取不到影像自身范围，退回 AOI 兜底：%s",
                     layer_name, error or "未知原因")
    elif source == "none":
        _LOG.warning("GEE 图层「%s」取不到影像自身范围且没有 AOI 兜底：%s",
                     layer_name, error or "未知原因")


def resolve_layer_bounds(config: dict[str, Any]) -> dict[str, list[list[float]]]:
    """每个出图层 Image 的实际范围：{layer_id: [[south, west], [north, east]]}。"""
    ee = _ee()
    try:
        _obj, outputs = compile_chain(ee, config)
    except Exception:  # noqa: BLE001
        return {}
    found: dict[str, list[list[float]]] = {}
    for output in outputs:
        layer = output.get("layer") or {}
        layer_id = str(layer.get("id") or "")
        bounds = _image_bounds(output.get("image"))
        if layer_id and bounds:
            found[layer_id] = bounds
    return found


def with_layer_bounds(config: dict[str, Any]) -> dict[str, Any]:
    """发布前给每个出图层补上 Image 自身范围；算不出来的层保持原样（走 AOI 兜底）。"""
    found = resolve_layer_bounds(config)
    if not found:
        return config
    updated = copy.deepcopy(config)
    for layer in updated.get("layers") or []:
        if not isinstance(layer, dict):
            continue
        bounds = found.get(str(layer.get("id") or ""))
        if bounds:
            layer["bounds"] = bounds
            layer["bounds_source"] = "image"
    return updated


def layers_missing_bounds(config: dict[str, Any]) -> bool:
    """老服务没有 layers[].bounds 时需要补算（有出图层才算）。"""
    layers = [layer for layer in (config.get("layers") or [])
              if isinstance(layer, dict) and layer.get("id")]
    return bool(layers) and any(not isinstance(layer.get("bounds"), list) for layer in layers)


# ------------------------------------------------------------------ 自动拉伸（2%–98%）

def _sample_scale(ee: Any, region: Any) -> float | None:
    """按 AOI 跨度估一个采样比例尺：大约 256×256 的采样格网，避免全球图把服务打爆。"""
    try:
        import math

        coords = region.bounds().getInfo()["coordinates"][0]
        lons = [float(p[0]) for p in coords]
        lats = [float(p[1]) for p in coords]
        span_lon = max(lons) - min(lons)
        span_lat = max(lats) - min(lats)
        mid_lat = (max(lats) + min(lats)) / 2.0
        width_m = span_lon * 111320.0 * max(0.05, math.cos(math.radians(mid_lat)))
        height_m = span_lat * 110540.0
        span_m = max(width_m, height_m)
        return max(10.0, min(10000.0, span_m / 256.0))
    except Exception:  # noqa: BLE001
        return None


def _sample_region(ee: Any, image: Any, bands: list[str], region: Any) -> dict[str, Any]:
    scale = _sample_scale(ee, region)
    kwargs: dict[str, Any] = {
        "reducer": ee.Reducer.percentile([2, 98]),
        "geometry": region,
        "bestEffort": True,
        "maxPixels": int(1e8),
        "tileScale": 2,
    }
    if scale is not None:
        kwargs["scale"] = scale
    try:
        result = image.select(bands).reduceRegion(**kwargs).getInfo()
    except Exception as exc:  # noqa: BLE001
        raise GeeRuntimeError(f"autovisualize 采样失败：{clean_error(exc)}") from exc
    if not isinstance(result, dict):
        raise GeeRuntimeError("autovisualize 采样没有返回统计结果")
    return result


def _auto_vis_params(ee: Any, image: Any, layer: dict[str, Any],
                     config: dict[str, Any]) -> dict[str, Any]:
    bands = list(layer.get("bands") or [])
    palette = layer.get("palette") or None
    if not bands:
        try:
            all_bands = image.bandNames().getInfo() or []
        except Exception as exc:  # noqa: BLE001
            raise GeeRuntimeError(f"autovisualize 读取波段名失败：{clean_error(exc)}") from exc
        if not all_bands:
            raise GeeRuntimeError("autovisualize 找不到可用的影像波段")
        if palette:
            if len(all_bands) > 1:
                raise GeeRuntimeError(
                    "autovisualize 使用 palette 时需要明确指定 1 个波段（当前影像有多个波段）")
            bands = [all_bands[0]]
        else:
            bands = list(all_bands[:3])
    if len(bands) > 3:
        raise GeeRuntimeError("autovisualize 最多只能采样 3 个波段")

    snapshot = filter_bounds_geometry(config) or clip_custom_geometry(config)
    if snapshot is not None:
        region = _ee_geometry(ee, snapshot)
    else:
        try:
            region = image.geometry().bounds()
        except Exception as exc:  # noqa: BLE001
            raise GeeRuntimeError(
                f"autovisualize 无法从影像自身取采样范围：{clean_error(exc)}；"
                "请添加 filterBounds（或 clip）指定矢量范围") from exc

    stats = _sample_region(ee, image, bands, region)
    mins: list[float] = []
    maxs: list[float] = []
    for band in bands:
        low = stats.get(f"{band}_p2")
        high = stats.get(f"{band}_p98")
        if not isinstance(low, (int, float)) or not isinstance(high, (int, float)):
            raise GeeRuntimeError(
                f"autovisualize 在采样范围内没有有效像元（波段 {band}）；"
                "检查日期/空间筛选是否为空，或换一个波段")
        low_f, high_f = float(low), float(high)
        if high_f <= low_f:
            pad = max(abs(low_f) * 1e-6, 1e-6)
            low_f, high_f = low_f - pad, high_f + pad
        mins.append(low_f)
        maxs.append(high_f)

    vis: dict[str, Any] = {"bands": bands}
    if len(bands) == 1:
        vis["min"] = mins[0]
        vis["max"] = maxs[0]
    else:
        vis["min"] = mins
        vis["max"] = maxs
    if palette:
        vis["palette"] = list(palette)
    return vis


# ------------------------------------------------------------------ mapid / 瓦片

def _mapid_cache_key(cache_key: tuple[Any, ...], layer_id: str) -> tuple[Any, ...]:
    return ("mapid", *cache_key, layer_id)


def _auto_cache_key(cache_key: tuple[Any, ...], layer_id: str) -> tuple[Any, ...]:
    return ("auto", *cache_key, layer_id)


def _auto_for_layer(ee: Any, image: Any, layer: dict[str, Any], config: dict[str, Any],
                    cache_key: tuple[Any, ...], layer_id: str) -> dict[str, Any]:
    key = _auto_cache_key(cache_key, layer_id)
    cached = _cache_get(_AUTOS, key)
    if cached is not None:
        return dict(cached)
    with _key_lock(key):
        cached = _cache_get(_AUTOS, key)
        if cached is not None:
            return dict(cached)
        vis = _auto_vis_params(ee, image, layer, config)
        _cache_put(_AUTOS, key, vis, _AUTO_MAX)
        return dict(vis)


def _mapid_for_outputs(ee: Any, config: dict[str, Any],
                       outputs: list[dict[str, Any]], layer_id: str,
                       cache_key: tuple[Any, ...]) -> str:
    key = _mapid_cache_key(cache_key, layer_id)
    cached = _cache_get(_MAPIDS, key)
    now = time.time()
    if cached is not None and now - float(cached.get("created_at") or 0) < _MAPID_TTL:
        return cached["url"]
    with _key_lock(key):
        cached = _cache_get(_MAPIDS, key)
        now = time.time()
        if cached is not None and now - float(cached.get("created_at") or 0) < _MAPID_TTL:
            return cached["url"]
        output = next((item for item in outputs if item["layer"].get("id") == layer_id), None)
        if output is None:
            raise GeeRuntimeError(f"这个 GEE 服务里没有图层：{layer_id}")
        image = output["image"]
        layer = output["layer"]
        if layer.get("kind") == "visualize":
            vis = dict(layer.get("vis_params") or {})
        else:
            vis = _auto_for_layer(ee, image, layer, config, cache_key, layer_id)
        try:
            map_id = image.getMapId(vis)
        except Exception as exc:  # noqa: BLE001
            raise GeeRuntimeError(f"GEE 生成图层失败：{clean_error(exc)}") from exc
        fetcher = (map_id.get("tile_fetcher") if isinstance(map_id, dict)
                   else getattr(map_id, "tile_fetcher", None))
        url = (getattr(fetcher, "url_format", None)
               or (fetcher.get("url_format") if isinstance(fetcher, dict) else None))
        if not url:
            raise GeeRuntimeError("GEE 返回的 mapid 缺少瓦片地址模板")
        _cache_put(_MAPIDS, key, {"url": str(url), "created_at": time.time()}, _MAPID_MAX)
        return str(url)


def _invalidate_mapid(cache_key: tuple[Any, ...], layer_id: str) -> None:
    with _STATE_LOCK:
        _MAPIDS.pop(_mapid_cache_key(cache_key, layer_id), None)


def resolve_layer_mapid(config: dict[str, Any], layer_id: str,
                        cache_key: tuple[Any, ...]) -> str:
    """确保某个输出图层有可用的 mapid 模板，返回 url_format。"""
    ee = _ee()
    _obj, outputs = compile_chain(ee, config)
    return _mapid_for_outputs(ee, config, outputs, layer_id, cache_key)


def _http_session() -> Any:
    """连 GEE 瓦片端点的 requests.Session：固定走和 ee 相同的代理。"""
    global _HTTP_SESSION, _HTTP_PROXY
    import requests  # noqa: PLC0415

    proxy, _, _ = credentials_mod.resolve_proxy()
    with _HTTP_LOCK:
        if _HTTP_SESSION is None or _HTTP_PROXY != proxy:
            session = requests.Session()
            session.trust_env = False
            if proxy:
                session.proxies.update({"http": proxy, "https": proxy})
            _HTTP_SESSION = session
            _HTTP_PROXY = proxy
        return _HTTP_SESSION


def fetch_tile(config: dict[str, Any], layer_id: str, z: int, x: int, y: int,
               cache_key: tuple[Any, ...]) -> tuple[bytes, str]:
    """经后端代理取一张 GEE 瓦片；mapid 过期（401/403/404/410）时刷新并重试一次。"""
    import requests  # noqa: PLC0415

    last_error = "GEE 瓦片请求失败"
    for attempt in range(2):
        url_template = resolve_layer_mapid(config, layer_id, cache_key)
        url = (url_template.replace("{z}", str(z)).replace("{x}", str(x))
               .replace("{y}", str(y)))
        try:
            response = _http_session().get(url, timeout=30)
        except requests.RequestException as exc:
            raise GeeRuntimeError(f"连不上 GEE 瓦片服务：{clean_error(exc)}") from exc
        if response.status_code == 200 and response.content:
            media = response.headers.get("content-type") or "image/png"
            return response.content, media
        last_error = f"GEE 瓦片请求失败（HTTP {response.status_code}）"
        if response.status_code in (401, 403, 404, 410) and attempt == 0:
            _invalidate_mapid(cache_key, layer_id)
            continue
        break
    raise GeeRuntimeError(last_error)


# ------------------------------------------------------------------ 预热 / getInfo

def _valid_bounds(bounds: Any) -> bool:
    return (isinstance(bounds, list) and len(bounds) == 2
            and all(isinstance(point, list) and len(point) == 2 for point in bounds))


def freeze_run(config: dict[str, Any], cache_key: tuple[Any, ...], *,
               warm_mapid: bool = True) -> dict[str, Any]:
    """发布 / 重新发布时运行一次并冻结运行记录（落进服务里，之后看与下载都复用）。

    一次 compile_chain 同时拿到：
      - 每个出图层对应多波段源影像的 bands、地图显示波段与自身 bounds；
      - 每个出图层的 mapid 预热（发布时校验渲染参数 / 自动拉伸采样；旧服务补冻结不带）；
      - 算子链最终对象的 getInfo()（无出图层时就是查看弹窗的对象树）。
    """
    ee = _ee()
    try:
        obj, outputs = compile_chain(ee, config)
    except GeeRuntimeError:
        raise
    except Exception as exc:  # noqa: BLE001
        raise GeeRuntimeError(f"GEE 算子链构造失败：{clean_error(exc)}") from exc

    fallback_bounds = config.get("bounds")
    frozen_layers: list[dict[str, Any]] = []
    for output in outputs:
        layer = output["layer"]
        image = output["image"]
        layer_id = str(layer.get("id") or "")
        layer_name = str(layer.get("name") or layer_id)
        if warm_mapid:
            try:
                _mapid_for_outputs(ee, config, outputs, layer_id, cache_key)
            except GeeRuntimeError:
                raise
            except Exception as exc:  # noqa: BLE001
                raise GeeRuntimeError(f"GEE 图层校验失败：{clean_error(exc)}") from exc
        try:
            raw_bands = image.bandNames().getInfo()
            bands = ([str(name) for name in raw_bands]
                     if isinstance(raw_bands, list) else [])
        except Exception as exc:  # noqa: BLE001
            raise GeeRuntimeError(
                f"GEE 读取图层「{layer_name}」波段失败：{clean_error(exc)}") from exc
        bounds, bounds_source, bounds_error = _resolve_bounds(layer, image, fallback_bounds)
        _log_bounds_fallback(layer_name, bounds_source, bounds_error)
        configured = layer.get("bands")
        display_bands = ([str(name) for name in configured]
                         if isinstance(configured, list) and configured else bands[:3])
        frozen_layers.append({
            "id": layer_id,
            "name": layer_name,
            "kind": layer.get("kind"),
            "bands": bands,
            "display_bands": display_bands,
            "bounds": bounds,
            "bounds_source": bounds_source,
            "bounds_error": bounds_error,
        })

    try:
        info = obj.getInfo()
    except Exception as exc:  # noqa: BLE001
        raise GeeRuntimeError(f"GEE getInfo 失败：{clean_error(exc)}") from exc
    return {
        "version": 1,
        "fingerprint": config_fingerprint(config),
        "frozen_at": time.time(),
        "dataset_id": config.get("dataset_id"),
        "result_type": final_type_of(config),
        "info": info,
        "layers": frozen_layers,
    }


def warm(config: dict[str, Any], cache_key: tuple[Any, ...]) -> None:
    """兼容旧入口：发布校验现在统一走 freeze_run 并把记录冻结进服务。"""
    freeze_run(config, cache_key)


def get_info(config: dict[str, Any], cache_key: tuple[Any, ...]) -> dict[str, Any]:
    """最终 ee 对象的 getInfo() 结果（前端按 eerepr 的对象树契约渲染）。"""
    key = ("info", *cache_key)
    cached = _cache_get(_INFOS, key)
    if cached is not None:
        return dict(cached)
    with _key_lock(key):
        cached = _cache_get(_INFOS, key)
        if cached is not None:
            return dict(cached)
        ee = _ee()
        try:
            obj, _outputs = compile_chain(ee, config)
            info = obj.getInfo()
        except GeeRuntimeError:
            raise
        except Exception as exc:  # noqa: BLE001
            raise GeeRuntimeError(f"GEE getInfo 失败：{clean_error(exc)}") from exc
        result = {
            "dataset_id": config.get("dataset_id"),
            "result_type": final_type_of(config),
            "info": info,
        }
        _cache_put(_INFOS, key, result, _INFO_MAX)
        return dict(result)


def _thumb_data_url(image: Any, vis: dict[str, Any],
                    bounds: Any, layer_name: str) -> str:
    """用 ee.Image.getThumbURL 求值出一张预览图，转成 data URL 给弹窗直接展示。"""
    import requests  # noqa: PLC0415

    params = dict(vis)
    params["dimensions"] = 420
    params["format"] = "png"
    if (isinstance(bounds, list) and len(bounds) == 2
            and all(isinstance(point, list) and len(point) == 2 for point in bounds)):
        south, west = bounds[0]
        north, east = bounds[1]
        params["region"] = [float(west), float(south), float(east), float(north)]
    try:
        url = image.getThumbURL(params)
    except Exception as exc:  # noqa: BLE001
        raise GeeRuntimeError(
            f"GEE 生成图层「{layer_name}」预览失败：{clean_error(exc)}") from exc
    if not isinstance(url, str) or not url:
        raise GeeRuntimeError(f"GEE 生成图层「{layer_name}」预览失败：没有返回缩略图地址")
    try:
        response = _http_session().get(url, timeout=90)
    except requests.RequestException as exc:
        raise GeeRuntimeError(
            f"连不上 GEE 预览服务：{clean_error(exc)}") from exc
    if response.status_code != 200 or not response.content:
        raise GeeRuntimeError(
            f"GEE 图层「{layer_name}」预览请求失败（HTTP {response.status_code}）")
    media = response.headers.get("content-type") or "image/png"
    encoded = base64.b64encode(response.content).decode("ascii")
    return f"data:{media};base64,{encoded}"


def run_preview(config: dict[str, Any]) -> dict[str, Any]:
    """发布前按当前链直接求值一次，不落盘服务。

    GEE 是惰性求值：每次调用都重新 compile_chain 再求值，所以参数改了以后
    可以反复运行看到最新结果。有出图层算子时返回每个图层的缩略图；没有时
    返回最终对象的 getInfo() JSON（与已发布服务的 info 视图同一契约）。
    """
    ee = _ee()
    try:
        obj, outputs = compile_chain(ee, config)
    except GeeRuntimeError:
        raise
    except Exception as exc:  # noqa: BLE001
        raise GeeRuntimeError(f"GEE 算子链构造失败：{clean_error(exc)}") from exc

    result_type = final_type_of(config)
    if not outputs:
        try:
            info = obj.getInfo()
        except Exception as exc:  # noqa: BLE001
            raise GeeRuntimeError(f"GEE getInfo 失败：{clean_error(exc)}") from exc
        return {
            "dataset_id": config.get("dataset_id"),
            "result_type": result_type,
            "layers": [],
            "info": info,
        }

    layers: list[dict[str, Any]] = []
    fallback_bounds = config.get("bounds")
    for output in outputs:
        layer = output["layer"]
        image = output["image"]
        layer_id = str(layer.get("id") or "")
        layer_name = str(layer.get("name") or layer_id)
        if layer.get("kind") == "visualize":
            vis = dict(layer.get("vis_params") or {})
        else:
            vis = _auto_vis_params(ee, image, layer, config)
        # 缩略图跟着影像自身范围走；没有 footprint 的层才退回 AOI（来源写回 layers）
        bounds, bounds_source, bounds_error = _resolve_bounds(layer, image, fallback_bounds)
        _log_bounds_fallback(layer_name, bounds_source, bounds_error)
        preview = _thumb_data_url(image, vis, bounds, layer_name)
        layers.append({
            "id": layer_id,
            "name": layer_name,
            "kind": layer.get("kind"),
            "bands": list(layer.get("bands") or []),
            "palette": list(layer.get("palette") or []),
            "preview": preview,
            "bounds_source": bounds_source,
            "bounds_error": bounds_error,
        })
    return {
        "dataset_id": config.get("dataset_id"),
        "result_type": result_type,
        "layers": layers,
        "info": None,
    }


def layer_of(config: dict[str, Any], layer_id: str) -> dict[str, Any]:
    return layer_config_of(config, layer_id)


def layer_bands(config: dict[str, Any], layer_id: str) -> dict[str, Any]:
    """输出图层对应多波段源影像的波段清单 + 地图显示波段（显示不影响下载）。"""
    layer = layer_of(config, layer_id)
    ee = _ee()
    try:
        _obj, outputs = compile_chain(ee, config)
        output = next(
            (item for item in outputs if str(item["layer"].get("id")) == layer_id), None)
        if output is None:
            raise GeeRuntimeError(f"服务里找不到输出图层「{layer_id}」")
        raw = output["image"].bandNames().getInfo()
        bands = [str(name) for name in raw] if isinstance(raw, list) else []
    except GeeRuntimeError:
        raise
    except Exception as exc:  # noqa: BLE001
        raise GeeRuntimeError(f"GEE 读取波段列表失败：{clean_error(exc)}") from exc
    configured = layer.get("bands")
    display = ([str(name) for name in configured]
               if isinstance(configured, list) and configured else bands[:3])
    return {"layer_id": layer_id, "bands": bands, "display_bands": display}