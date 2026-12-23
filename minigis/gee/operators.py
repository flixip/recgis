"""GEE 只读服务的算子注册表、类型推导与配置规范化。

这条链是「数据集 -> 可排序算子 -> 可视化图层 / getInfo 结果」：
- 前端只负责收集 JSON 配置，**类型规则和必需算子检查以这里为准**；
- 这里不 import ee：纯配置校验可以离线测试，真正编译在 ``service_runtime.py``；
- ``image_collection`` 输入必须且只能各出现一次 ``filterDate`` / ``filterBounds`` /
  ``limit``（顺序不限），避免误发对超大集合的请求；
- ``visualize`` / ``autovisualize`` 是旁路出图层算子：不改变后续链的图像表达式，
  只把当前 Image 登记成一个输出图层，允许多个。
"""
from __future__ import annotations

import copy
import math
import re
from collections import Counter
from typing import Any, Final

GEOMETRY_TYPES: Final = frozenset({
    "Point", "MultiPoint", "LineString", "MultiLineString",
    "Polygon", "MultiPolygon", "GeometryCollection",
})
CONTAINER_TYPES: Final = frozenset({"Feature", "FeatureCollection"})
ALL_TYPES: Final = GEOMETRY_TYPES | CONTAINER_TYPES
POLYGON_TYPES: Final = frozenset({"Polygon", "MultiPolygon"})

DATASET_TYPES: Final = ("image_collection", "image")
START_TYPE: Final = {"image_collection": "ImageCollection", "image": "Image"}

# 算子注册表：name 是 GEE 语义名，是前后端共用的唯一线索
# （前端元数据由 scripts/sync_gee_metadata.py 生成，勿手抄）。
# input/output 是静态类型；select / 出图层算子按原类型透传。
OPERATOR_SPECS: dict[str, dict[str, Any]] = {
    "filterDate": {
        "label": "日期筛选", "input": "ImageCollection", "output": "ImageCollection",
        "summary": "按起止日期过滤集合（结束日期不含）",
    },
    "filterBounds": {
        "label": "空间筛选", "input": "ImageCollection", "output": "ImageCollection",
        "summary": "用地图上的矢量范围过滤集合（点/线/面都行）",
    },
    "limit": {
        "label": "数量上限", "input": "ImageCollection", "output": "ImageCollection",
        "summary": "只取前 N 景（默认 500，不排序）",
    },
    "filterMetadata": {
        "label": "属性筛选", "input": "ImageCollection", "output": "ImageCollection",
        "summary": "按影像属性比较过滤",
    },
    "select": {
        "label": "波段选择", "input": ("Image", "ImageCollection"), "output": "SAME",
        "summary": "选出指定波段，保持输入类型不变",
    },
    "median": {
        "label": "中值合成", "input": "ImageCollection", "output": "Image",
        "summary": "逐像元中值 -> 单景 Image",
    },
    "max": {
        "label": "最大值合成", "input": "ImageCollection", "output": "Image",
        "summary": "逐像元最大值 -> 单景 Image",
    },
    "min": {
        "label": "最小值合成", "input": "ImageCollection", "output": "Image",
        "summary": "逐像元最小值 -> 单景 Image",
    },
    "first": {
        "label": "首景", "input": "ImageCollection", "output": "Image",
        "summary": "取集合第一景 -> Image",
    },
    "mean": {
        "label": "均值合成", "input": "ImageCollection", "output": "Image",
        "summary": "逐像元均值 -> 单景 Image",
    },
    "mosaic": {
        "label": "镶嵌", "input": "ImageCollection", "output": "Image",
        "summary": "按场景顺序合成 -> 单景 Image",
    },
    "clip": {
        "label": "裁剪", "input": "Image", "output": "Image",
        "summary": "裁剪到面状范围（默认同影像集合范围）",
    },
    "visualize": {
        "label": "可视化", "input": "Image", "output": "SAME",
        "summary": "旁路产出一个瓦片图层，不改变后续图像",
    },
    "autovisualize": {
        "label": "自动拉伸可视化", "input": "Image", "output": "SAME",
        "summary": "旁路产出一个瓦片图层：AOI 内采样直方图，按 2%–98% 自动拉伸",
    },
}

IC_REQUIRED: Final = ("filterDate", "filterBounds", "limit")
REDUCE_OPS: Final = frozenset({"median", "max", "min", "first", "mean", "mosaic"})
LAYER_OPS: Final = frozenset({"visualize", "autovisualize"})
METADATA_OPS: Final = {
    "equals": "eq", "eq": "eq",
    "not_equals": "neq", "neq": "neq",
    "less_than": "lt", "lt": "lt",
    "greater_than": "gt", "gt": "gt",
    "not_less_than": "gte", "gte": "gte",
    "not_greater_than": "lte", "lte": "lte",
}
# 表单展示用的首选写法（长名，兼容旧配置；同步给前端做下拉选项）。
METADATA_OP_CHOICES: Final = (
    "equals", "not_equals", "less_than", "greater_than",
    "not_less_than", "not_greater_than",
)

_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_INT_RE = re.compile(r"^[+-]?\d+$")
_FLOAT_RE = re.compile(r"^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$")
_LIST_SPLIT_RE = re.compile(r"[,，;；\s]+")


class GeeConfigError(ValueError):
    """GEE 服务配置不合法：API 层翻成 422。"""


class GeeRuntimeError(RuntimeError):
    """GEE 运行时（编译 / mapid / 采样 / 取瓦片）失败。"""


# ------------------------------------------------------------------ 基础小工具

def _clean_text(value: Any, label: str, *, max_len: int = 200,
                required: bool = True) -> str:
    text = "" if value is None else str(value).strip()
    if required and not text:
        raise GeeConfigError(f"{label} 必填")
    if len(text) > max_len:
        raise GeeConfigError(f"{label} 太长（最多 {max_len} 个字符）")
    return text


def _parse_date(value: Any, label: str) -> str:
    text = _clean_text(value, label, max_len=10)
    if not _DATE_RE.match(text):
        raise GeeConfigError(f"{label} 要用 YYYY-MM-DD 格式")
    # 交给 datetime 校验真实日期（2 月 30 日之类）
    from datetime import date  # noqa: PLC0415

    try:
        date.fromisoformat(text)
    except ValueError as exc:
        raise GeeConfigError(f"{label} 不是有效日期：{text}") from exc
    return text


def _parse_positive_int(value: Any, label: str, *, default: int | None = None) -> int:
    if value is None or (isinstance(value, str) and not value.strip()):
        if default is not None:
            return default
        raise GeeConfigError(f"{label} 必填")
    if isinstance(value, bool):
        raise GeeConfigError(f"{label} 要是正整数")
    if isinstance(value, int) and not isinstance(value, bool):
        number = value
    elif isinstance(value, float) and value.is_integer():
        number = int(value)
    elif isinstance(value, str) and _INT_RE.match(value.strip()):
        number = int(value.strip())
    else:
        raise GeeConfigError(f"{label} 要是正整数")
    if number <= 0:
        raise GeeConfigError(f"{label} 必须大于 0")
    if number > 1_000_000:
        raise GeeConfigError(f"{label} 太大（最多 1000000）")
    return number


def _split_list(raw: Any, label: str) -> list[str]:
    if raw is None:
        return []
    if isinstance(raw, (list, tuple)):
        parts = [str(item).strip() for item in raw]
    elif isinstance(raw, str):
        parts = [item for item in _LIST_SPLIT_RE.split(raw.strip()) if item]
    else:
        raise GeeConfigError(f"{label} 要是逗号分隔的字符串或列表")
    return [part for part in parts if part]


def _normalize_bands(raw: Any, label: str) -> list[str] | None:
    bands = _split_list(raw, label)
    if not bands:
        return None
    if len(bands) > 3:
        raise GeeConfigError(f"{label} 最多 3 个波段")
    # 去重但保留顺序
    seen: set[str] = set()
    out: list[str] = []
    for band in bands:
        if band not in seen:
            seen.add(band)
            out.append(band)
    return out


def _normalize_numbers(raw: Any, label: str) -> float | list[float] | None:
    if raw is None or (isinstance(raw, str) and not raw.strip()):
        return None
    if isinstance(raw, (list, tuple)):
        parts = [str(item).strip() for item in raw if str(item).strip()]
    elif isinstance(raw, str):
        parts = [item for item in _LIST_SPLIT_RE.split(raw.strip()) if item]
    elif isinstance(raw, (int, float)) and not isinstance(raw, bool):
        parts = [str(raw)]
    else:
        raise GeeConfigError(f"{label} 要是数字或数字列表")
    if not parts:
        return None
    values: list[float] = []
    for part in parts:
        if not _FLOAT_RE.match(part) and not isinstance(raw, (int, float)):
            raise GeeConfigError(f"{label} 里有不是数字的值：{part}")
        try:
            number = float(part)
        except ValueError as exc:
            raise GeeConfigError(f"{label} 里有不是数字的值：{part}") from exc
        if not math.isfinite(number):
            raise GeeConfigError(f"{label} 不能是 NaN / Inf")
        values.append(number)
    return values[0] if len(values) == 1 else values


def _normalize_palette(raw: Any) -> list[str] | None:
    if raw is None:
        return None
    if isinstance(raw, (list, tuple)):
        parts = [str(item).strip() for item in raw]
    elif isinstance(raw, str):
        text = raw.strip()
        parts = [p.strip() for p in re.split(r"[,，;；\s]+", text)] if text else []
    else:
        raise GeeConfigError("palette 要是逗号分隔的颜色字符串或列表")
    parts = [part for part in parts if part]
    if not parts:
        return None
    if len(parts) < 2:
        raise GeeConfigError("palette 至少需要 2 个颜色")
    if len(parts) > 32:
        raise GeeConfigError("palette 颜色太多（最多 32 个）")
    return parts


def _metadata_value(raw: Any) -> Any:
    """filterMetadata 的 value：布尔 / 数字 / 字符串自动识别。"""
    if isinstance(raw, bool) or isinstance(raw, (int, float)):
        return raw
    text = "" if raw is None else str(raw).strip()
    low = text.lower()
    if low == "true":
        return True
    if low == "false":
        return False
    if _INT_RE.match(text):
        try:
            return int(text)
        except ValueError:
            pass
    if _FLOAT_RE.match(text):
        try:
            value = float(text)
            if math.isfinite(value):
                return value
        except ValueError:
            pass
    return text


# ------------------------------------------------------------------ GeoJSON 快照

def _walk_geometry_types(data: Any, out: set[str]) -> None:
    if not isinstance(data, dict):
        return
    kind = data.get("type")
    if kind == "FeatureCollection":
        for feature in data.get("features") or []:
            _walk_geometry_types(feature, out)
    elif kind == "Feature":
        _walk_geometry_types(data.get("geometry"), out)
    elif kind == "GeometryCollection":
        out.add(kind)
        for geom in data.get("geometries") or []:
            _walk_geometry_types(geom, out)
    elif kind in GEOMETRY_TYPES:
        out.add(kind)


def _has_coordinates(data: Any) -> bool:
    if not isinstance(data, dict):
        return False
    kind = data.get("type")
    if kind == "FeatureCollection":
        return any(_has_coordinates(item) for item in data.get("features") or [])
    if kind == "Feature":
        return _has_coordinates(data.get("geometry"))
    if kind == "GeometryCollection":
        return any(_has_coordinates(item) for item in data.get("geometries") or [])
    coords = data.get("coordinates")
    return isinstance(coords, (list, tuple)) and len(coords) > 0


def _compact_geometry(data: Any) -> dict[str, Any]:
    """只留几何与空 properties，别把整张属性表冻进服务配置。"""
    if not isinstance(data, dict):
        raise GeeConfigError("几何快照要是 GeoJSON 对象")
    kind = data.get("type")
    if kind == "FeatureCollection":
        features = []
        for feature in data.get("features") or []:
            if not isinstance(feature, dict):
                continue
            geometry = feature.get("geometry")
            if isinstance(geometry, dict):
                features.append({"type": "Feature", "properties": {},
                                 "geometry": copy.deepcopy(geometry)})
        return {"type": "FeatureCollection", "features": features}
    if kind == "Feature":
        geometry = data.get("geometry")
        if not isinstance(geometry, dict):
            raise GeeConfigError("Feature 快照缺少 geometry")
        return {"type": "Feature", "properties": {},
                "geometry": copy.deepcopy(geometry)}
    if kind in GEOMETRY_TYPES:
        return copy.deepcopy(data)
    raise GeeConfigError(f"不支持的 GeoJSON 类型：{kind}")


def validate_geometry_snapshot(raw: Any, label: str) -> dict[str, Any]:
    if not isinstance(raw, dict):
        raise GeeConfigError(f"{label} 需要 GeoJSON 几何快照")
    if raw.get("type") not in ALL_TYPES:
        raise GeeConfigError(f"{label} 的 GeoJSON 类型不认识：{raw.get('type')}")
    compact = _compact_geometry(raw)
    types: set[str] = set()
    _walk_geometry_types(compact, types)
    geometry_types = {kind for kind in types if kind in GEOMETRY_TYPES}
    if not geometry_types or not _has_coordinates(compact):
        raise GeeConfigError(f"{label} 没有可用的几何坐标（空图层？）")
    return compact


def geometry_types_of(raw: Any) -> set[str]:
    types: set[str] = set()
    _walk_geometry_types(raw, types)
    return types


def _is_polygon_geometry(raw: Any) -> bool:
    types = geometry_types_of(raw)
    return bool(types) and types <= POLYGON_TYPES


def geojson_bounds(raw: Any) -> list[list[float]] | None:
    """GeoJSON 快照的 WGS84 四至，形状同 Leaflet bounds：[[south, west], [north, east]]。"""
    lons: list[float] = []
    lats: list[float] = []

    def walk(value: Any) -> None:
        if isinstance(value, dict):
            kind = value.get("type")
            if kind == "FeatureCollection":
                for item in value.get("features") or []:
                    walk(item)
            elif kind == "Feature":
                walk(value.get("geometry"))
            elif kind == "GeometryCollection":
                for item in value.get("geometries") or []:
                    walk(item)
            elif kind in GEOMETRY_TYPES:
                walk_coords(value.get("coordinates"))
        elif isinstance(value, (list, tuple)):
            walk_coords(value)

    def walk_coords(value: Any) -> None:
        if not isinstance(value, (list, tuple)):
            return
        if len(value) >= 2 and all(isinstance(v, (int, float)) and not isinstance(v, bool)
                                   for v in value[:2]):
            lon, lat = float(value[0]), float(value[1])
            if math.isfinite(lon) and math.isfinite(lat):
                lons.append(lon)
                lats.append(lat)
            return
        for item in value:
            walk_coords(item)

    walk(raw)
    if not lons or not lats:
        return None
    return [[min(lats), min(lons)], [max(lats), max(lons)]]


# ------------------------------------------------------------------ 算子规范化

def validate_dataset_id(raw: Any) -> str:
    dataset_id = _clean_text(raw, "dataset_id", max_len=200)
    if re.search(r"\s", dataset_id):
        raise GeeConfigError("dataset_id 不能包含空白字符")
    return dataset_id


def _normalize_layer_params(name: str, params: dict[str, Any],
                            default_name: str) -> dict[str, Any]:
    layer_name = _clean_text(params.get("name"), "图层名", max_len=80, required=False)
    bands = _normalize_bands(params.get("bands"), f"{OPERATOR_SPECS[name]['label']}的 bands")
    palette = _normalize_palette(params.get("palette"))

    if name == "visualize":
        min_v = _normalize_numbers(params.get("min"), "visualize 的 min")
        max_v = _normalize_numbers(params.get("max"), "visualize 的 max")
        gamma = _normalize_numbers(params.get("gamma"), "visualize 的 gamma")
        if (min_v is None) != (max_v is None):
            raise GeeConfigError("visualize 的 min 和 max 要同时填写，或同时留空")
        if gamma is not None:
            values = gamma if isinstance(gamma, list) else [gamma]
            if any(v <= 0 for v in values):
                raise GeeConfigError("visualize 的 gamma 必须大于 0")
        band_count = len(bands) if bands else None
        for label, value in (("min", min_v), ("max", max_v), ("gamma", gamma)):
            if isinstance(value, list) and band_count and len(value) not in (1, band_count):
                raise GeeConfigError(
                    f"visualize 的 {label} 有 {len(value)} 个数，与 bands（{band_count} 个）对不上")
        if palette and band_count and band_count != 1:
            raise GeeConfigError("palette 只用于单波段：visualize 请只选 1 个 band")
        vis_params: dict[str, Any] = {}
        if bands:
            vis_params["bands"] = bands
        if min_v is not None:
            vis_params["min"] = min_v
        if max_v is not None:
            vis_params["max"] = max_v
        if gamma is not None:
            vis_params["gamma"] = gamma
        if palette:
            vis_params["palette"] = palette
        return {"name": layer_name or default_name, "bands": bands,
                "palette": palette, "vis_params": vis_params}

    # autovisualize：没有 min/max/gamma
    if palette and bands and len(bands) != 1:
        raise GeeConfigError("palette 只用于单波段：autovisualize 请只选 1 个 band")
    return {"name": layer_name or default_name, "bands": bands, "palette": palette}


def _normalize_clip_params(params: dict[str, Any]) -> dict[str, Any]:
    raw_mode = str(params.get("mode") or params.get("source") or "same").strip().lower()
    mode = "same" if raw_mode in ("same", "filterbounds", "filter_bounds", "default") else raw_mode
    if mode not in ("same", "custom"):
        raise GeeConfigError("clip 的 mode 只能是 same 或 custom")
    if mode == "same":
        return {"mode": "same"}
    geometry = validate_geometry_snapshot(params.get("geometry"), "clip 的空间范围")
    if not _is_polygon_geometry(geometry):
        types = "、".join(sorted(geometry_types_of(geometry))) or "未知"
        raise GeeConfigError(f"clip 需要面/多面几何，当前选择的是：{types}")
    out: dict[str, Any] = {"mode": "custom", "geometry": geometry}
    vector_id = _clean_text(params.get("vector_service_id"), "clip 的矢量服务 id",
                            max_len=80, required=False)
    vector_name = _clean_text(params.get("vector_name"), "clip 的矢量名",
                              max_len=120, required=False)
    if vector_id:
        out["vector_service_id"] = vector_id
    if vector_name:
        out["vector_name"] = vector_name
    return out


def _normalize_operator(raw: Any, index: int) -> tuple[str, dict[str, Any]]:
    if not isinstance(raw, dict):
        raise GeeConfigError(f"第 {index + 1} 个算子要是 {{name, params}} 对象")
    name = str(raw.get("name") or "").strip()
    if name not in OPERATOR_SPECS:
        raise GeeConfigError(f"不认识的算子：{name or '（空）'}")
    raw_params = raw.get("params")
    params = raw_params if isinstance(raw_params, dict) else {}

    if name == "filterDate":
        start = _parse_date(params.get("start"), "filterDate 的开始日期")
        end = _parse_date(params.get("end"), "filterDate 的结束日期")
        if start >= end:
            raise GeeConfigError("filterDate 的开始日期要早于结束日期（结束日期不含）")
        return name, {"start": start, "end": end}

    if name == "filterBounds":
        geometry = validate_geometry_snapshot(params.get("geometry"), "filterBounds 的空间范围")
        out: dict[str, Any] = {"geometry": geometry,
                               "geometry_types": sorted(geometry_types_of(geometry))}
        vector_id = _clean_text(params.get("vector_service_id"), "filterBounds 的矢量服务 id",
                                max_len=80, required=False)
        vector_name = _clean_text(params.get("vector_name"), "filterBounds 的矢量名",
                                  max_len=120, required=False)
        if vector_id:
            out["vector_service_id"] = vector_id
        if vector_name:
            out["vector_name"] = vector_name
        return name, out

    if name == "limit":
        count = _parse_positive_int(params.get("limit"), "limit", default=500)
        return name, {"limit": count}

    if name == "filterMetadata":
        prop = _clean_text(params.get("name") or params.get("property"), "filterMetadata 的属性名")
        raw_op = str(params.get("op") or "").strip().lower()
        if raw_op not in METADATA_OPS:
            raise GeeConfigError(
                "filterMetadata 的比较方式只能是 equals/not_equals/less_than/"
                "greater_than/not_less_than/not_greater_than")
        if "value" not in params or params.get("value") is None:
            raise GeeConfigError("filterMetadata 的 value 必填")
        return name, {"name": prop, "op": raw_op,
                      "value": _metadata_value(params.get("value"))}

    if name == "select":
        bands = _normalize_bands(params.get("bands"), "select 的 bands")
        if not bands:
            raise GeeConfigError("select 需要至少一个波段名")
        return name, {"bands": bands}

    if name in REDUCE_OPS:
        return name, {}

    if name == "clip":
        return name, _normalize_clip_params(params)

    if name in LAYER_OPS:
        # 占位：图层名在循环里补（需要知道自己第几个输出图层）
        return name, {"_raw": params}

    return name, {}


def validate_service_config(dataset_id: Any, dataset_type: Any,
                            operators: Any) -> dict[str, Any]:
    """校验并规范化一份 GEE 服务配置；返回可直接落盘的 dict。

    失败抛 ``GeeConfigError``（消息给人看）。
    """
    dataset = validate_dataset_id(dataset_id)
    dtype = str(dataset_type or "").strip().lower()
    if dtype not in DATASET_TYPES:
        if dtype == "table":
            raise GeeConfigError("表格（table）数据集暂不支持发布为 GEE 影像服务")
        raise GeeConfigError("dataset_type 只能是 image_collection 或 image")
    if not isinstance(operators, list):
        raise GeeConfigError("operators 要是数组")
    if len(operators) > 60:
        raise GeeConfigError("算子太多（最多 60 个）")

    current = START_TYPE[dtype]
    normalized_ops: list[dict[str, Any]] = []
    layers: list[dict[str, Any]] = []
    counts: Counter[str] = Counter()
    filter_bounds_geometry: dict[str, Any] | None = None

    for index, raw in enumerate(operators):
        name, params = _normalize_operator(raw, index)
        spec = OPERATOR_SPECS[name]
        allowed_in = spec["input"]
        if isinstance(allowed_in, str):
            allowed_in = (allowed_in,)
        if current not in allowed_in:
            label = spec["label"]
            want = " / ".join(allowed_in)
            raise GeeConfigError(
                f"第 {index + 1} 个算子「{label}」需要 {want} 输入，当前是 {current}")
        if name in LAYER_OPS:
            params = _normalize_layer_params(
                name, params.get("_raw", {}),
                f"{'可视化' if name == 'visualize' else '自动拉伸'} {len(layers) + 1}")
            layer: dict[str, Any] = {
                "id": f"layer-{len(layers) + 1}",
                "name": params["name"],
                "kind": name,
                "op_index": index,
            }
            if params.get("bands"):
                layer["bands"] = params["bands"]
            if params.get("palette"):
                layer["palette"] = params["palette"]
            if name == "visualize":
                layer["vis_params"] = params["vis_params"]
            layers.append(layer)
            normalized_ops.append({"name": name, "params": copy.deepcopy(params)})
            # 出图层算子按原类型透传，不改变后续链
            continue

        counts[name] += 1
        if name == "filterBounds":
            filter_bounds_geometry = params["geometry"]
        normalized_ops.append({"name": name, "params": copy.deepcopy(params)})
        output = spec["output"]
        if output != "SAME":
            current = output

    if dtype == "image_collection":
        missing = [name for name in IC_REQUIRED if counts[name] == 0]
        duplicates = [name for name in IC_REQUIRED if counts[name] > 1]
        if missing:
            raise GeeConfigError(
                "ImageCollection 输入必须先包含 filterDate、filterBounds、limit 三个算子"
                f"（各一次，顺序不限；当前缺少：{'、'.join(missing)}）")
        if duplicates:
            raise GeeConfigError(
                f"{'、'.join(duplicates)} 只能出现一次（顺序不限）")

    # clip 的默认「同 filterBounds」在整条链校验之后才解析：filterBounds 可以排在 clip 后面
    for index, (raw, op) in enumerate(zip(operators, normalized_ops)):
        if op["name"] != "clip":
            continue
        params = op["params"]
        if params.get("mode") == "same":
            if dtype != "image_collection" or filter_bounds_geometry is None:
                raise GeeConfigError(
                    f"第 {index + 1} 个算子「裁剪」选了同 filterBounds，但这条链没有 filterBounds；"
                    "请另选面图层作为 clip 范围")
            if not _is_polygon_geometry(filter_bounds_geometry):
                types = "、".join(sorted(geometry_types_of(filter_bounds_geometry))) or "未知"
                raise GeeConfigError(
                    "「裁剪」需要面/多面几何；当前 filterBounds 选的是"
                    f"{types}，请把 clip 改为另选面图层，或移除 clip")

    bounds_source = filter_bounds_geometry
    if bounds_source is None:
        for op in normalized_ops:
            if op["name"] == "clip" and op["params"].get("mode") == "custom":
                bounds_source = op["params"].get("geometry")
                break
    bounds = geojson_bounds(bounds_source) if bounds_source else None

    return {
        "dataset_id": dataset,
        "dataset_type": dtype,
        "operators": normalized_ops,
        "layers": layers,
        "bounds": bounds,
    }


def layer_config_of(config: dict[str, Any], layer_id: str) -> dict[str, Any]:
    for layer in config.get("layers") or []:
        if layer.get("id") == layer_id:
            return layer
    raise GeeRuntimeError(f"这个 GEE 服务里没有图层：{layer_id}")


def filter_bounds_geometry(config: dict[str, Any]) -> dict[str, Any] | None:
    for op in config.get("operators") or []:
        if op.get("name") == "filterBounds":
            geometry = (op.get("params") or {}).get("geometry")
            if isinstance(geometry, dict):
                return geometry
    return None


def clip_custom_geometry(config: dict[str, Any]) -> dict[str, Any] | None:
    for op in config.get("operators") or []:
        if op.get("name") == "clip":
            params = op.get("params") or {}
            if params.get("mode") == "custom" and isinstance(params.get("geometry"), dict):
                return params["geometry"]
    return None