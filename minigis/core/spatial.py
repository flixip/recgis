"""矢量编辑的空间底座：保存草稿、STRtree 空间索引、空间查询与空间分析。

路由只负责参数校验与错误翻译，具体几何事都收在这一份，方便测试直接对着
核心函数跑。所有返回 GeoJSON 的坐标一律是 EPSG:4326（RFC 7946 / Leaflet 口径）；
缓冲区距离与分析面积用数据所在位置的 UTM 带算，结果再转回 WGS84。
"""
from __future__ import annotations

from collections import OrderedDict
from dataclasses import dataclass
from datetime import date, datetime
import hashlib
import json
import math
from pathlib import Path
import threading
import time
from typing import Any

import geopandas as gpd
import numpy as np
import pandas as pd
from shapely.geometry import mapping, shape
from shapely.strtree import STRtree

from minigis.catalog.scan import Rule
from minigis.core import vectorslv

QUERY_PREDICATES = ("intersects", "within", "contains")
ANALYSIS_OPS = ("buffer", "clip", "intersect", "union", "difference")
SAVE_SUFFIXES = frozenset({".geojson", ".gpkg", ".shp"})
MAX_ANALYSIS_FEATURES = 20000


# ------------------------------------------------------------------ 纯值转换

def _jsonable(value: Any) -> Any:
    """把 numpy / pandas / NaN 变成 JSON 能直出的值。"""
    if value is None:
        return None
    if isinstance(value, (np.integer,)):
        return int(value)
    if isinstance(value, (np.floating,)):
        return None if (np.isnan(value) or np.isinf(value)) else float(value)
    if isinstance(value, float):
        return None if (math.isnan(value) or math.isinf(value)) else value
    if isinstance(value, (np.bool_, bool)):
        return bool(value)
    if isinstance(value, (pd.Timestamp, datetime, date)):
        return value.isoformat()
    if isinstance(value, (bytes, bytearray)):
        return value.decode("utf-8", "replace")
    if isinstance(value, dict):
        return {str(key): _jsonable(item) for key, item in value.items()}
    if isinstance(value, (list, tuple, np.ndarray)):
        return [_jsonable(item) for item in value]
    try:
        if pd.isna(value):
            return None
    except (TypeError, ValueError):
        pass
    if isinstance(value, (str, int)):
        return value
    return str(value)


def _feature(geometry, properties: dict[str, Any], index: int) -> dict[str, Any]:
    return {
        "type": "Feature",
        "id": index,
        "properties": {key: _jsonable(value) for key, value in properties.items()},
        "geometry": mapping(geometry),
    }


def _feature_collection(features: list[dict[str, Any]]) -> dict[str, Any]:
    return {"type": "FeatureCollection", "features": features}


def _geometry_class(geometry) -> str:
    if geometry is None or geometry.is_empty:
        return "other"
    return vectorslv.GEOMETRY_CLASSES.get(str(geometry.geom_type), "other")


def _bounds_of(gdf: gpd.GeoDataFrame) -> list[float] | None:
    if gdf.empty:
        return None
    minx, miny, maxx, maxy = gdf.total_bounds
    if not all(np.isfinite([minx, miny, maxx, maxy])):
        return None
    return [float(minx), float(miny), float(maxx), float(maxy)]


# ------------------------------------------------------------------ 源加载

def _source_label(source: dict[str, Any]) -> str:
    if source.get("path"):
        return str(Path(source["path"]).expanduser().resolve())
    return "内联要素"


def _load_source(source: Any) -> tuple[gpd.GeoDataFrame, str]:
    """把 `{path,layer}` 或 `{geojson}` 统一读成 WGS84 GeoDataFrame。"""
    if not isinstance(source, dict):
        raise ValueError("数据源要写成 {path, layer} 或 {geojson}")
    path = source.get("path")
    if isinstance(path, str) and path.strip():
        target = Path(path).expanduser().resolve()
        if not target.exists():
            raise FileNotFoundError(f"矢量文件不存在：{target}")
        if target.suffix.lower() not in Rule.VECTOR:
            raise ValueError(f"不是矢量文件：{target.name}")
        layer = source.get("layer") or None
        gdf, _total = vectorslv.view(target, layer=layer, limit=None)
        if gdf.crs is None:
            raise ValueError("矢量数据没有坐标系（缺 .prj / crs），无法参与空间计算")
        if gdf.crs.to_epsg() != 4326:
            gdf = gdf.to_crs(4326)
        gdf = gdf.reset_index(drop=True)
        return _clean(gdf), str(target)
    raw = source.get("geojson")
    if isinstance(raw, dict):
        features = raw.get("features") if raw.get("type") == "FeatureCollection" else [raw]
        if not isinstance(features, list):
            raise ValueError("geojson 必须是 FeatureCollection")
        records = []
        for item in features:
            if not isinstance(item, dict) or item.get("type") != "Feature":
                continue
            geometry = item.get("geometry")
            if not isinstance(geometry, dict):
                continue
            records.append({
                **{str(key): value for key, value in (item.get("properties") or {}).items()},
                "geometry": shape(geometry),
            })
        if not records:
            return _clean(gpd.GeoDataFrame({"geometry": []}, geometry="geometry", crs=4326)), "内联要素"
        gdf = gpd.GeoDataFrame(records, geometry="geometry", crs=4326)
        return _clean(gdf), "内联要素"
    raise ValueError("数据源要写成 {path, layer} 或 {geojson}")


def _clean(gdf: gpd.GeoDataFrame) -> gpd.GeoDataFrame:
    """丢掉空几何，把自交/坏几何修成有效几何，保证后续 overlay 不炸。"""
    if gdf.empty:
        return gdf
    gdf = gdf[gdf.geometry.notna() & ~gdf.geometry.is_empty].copy()
    if gdf.empty:
        return gdf
    invalid = ~gdf.geometry.is_valid
    if bool(invalid.any()):
        gdf.loc[invalid, "geometry"] = gdf.loc[invalid, "geometry"].make_valid()
    return gdf.reset_index(drop=True)


def _query_geometry(raw: Any):
    if not isinstance(raw, dict):
        raise ValueError("查询几何必须是 GeoJSON 对象")
    if raw.get("type") == "Feature":
        raw = raw.get("geometry")
    if not isinstance(raw, dict):
        raise ValueError("查询几何缺少 geometry")
    geometry = shape(raw)
    if geometry.is_empty:
        raise ValueError("查询几何是空的")
    if not geometry.is_valid:
        geometry = geometry.buffer(0)
    return geometry


# ------------------------------------------------------------------ STRtree 索引

@dataclass
class _IndexEntry:
    key: tuple[Any, ...]
    geoms: list[Any]
    records: list[dict[str, Any]]
    tree: STRtree | None
    bounds: list[float] | None
    created_at: float
    build_ms: float
    source: str
    cached: bool = False


_CACHE_LIMIT = 16
_CACHE: OrderedDict[tuple[Any, ...], _IndexEntry] = OrderedDict()
_CACHE_LOCK = threading.Lock()


def _file_key(path: Path, layer: str | None) -> tuple[Any, ...]:
    stat = path.stat()
    return ("file", str(path), layer or "", stat.st_mtime_ns, stat.st_size)


def _inline_key(geojson: dict[str, Any]) -> tuple[Any, ...]:
    blob = json.dumps(geojson, ensure_ascii=False, sort_keys=True, default=str)
    digest = hashlib.sha1(blob.encode("utf-8")).hexdigest()
    return ("inline", digest, len(blob))


def _build_entry(source: dict[str, Any], key: tuple[Any, ...], *, cached: bool) -> _IndexEntry:
    started = time.perf_counter()
    gdf, label = _load_source(source)
    geoms = list(gdf.geometry) if not gdf.empty else []
    records: list[dict[str, Any]] = []
    if not gdf.empty:
        columns = [column for column in gdf.columns if column != gdf.geometry.name]
        for index, (_, row) in enumerate(gdf.iterrows()):
            records.append({
                "index": index,
                "properties": {str(column): row[column] for column in columns},
                "geometry": row.geometry,
            })
    tree = STRtree(geoms) if geoms else None
    return _IndexEntry(
        key=key,
        geoms=geoms,
        records=records,
        tree=tree,
        bounds=_bounds_of(gdf),
        created_at=time.time(),
        build_ms=(time.perf_counter() - started) * 1000.0,
        source=label,
        cached=cached,
    )


def get_index(source: dict[str, Any], *, rebuild: bool = False) -> _IndexEntry:
    """按文件 mtime/size 或内联 geojson 内容取缓存索引；真源变了自动重建。"""
    if not isinstance(source, dict):
        raise ValueError("数据源要写成 {path, layer} 或 {geojson}")
    path = source.get("path")
    if isinstance(path, str) and path.strip():
        target = Path(path).expanduser().resolve()
        if not target.exists():
            raise FileNotFoundError(f"矢量文件不存在：{target}")
        if target.suffix.lower() not in Rule.VECTOR:
            raise ValueError(f"不是矢量文件：{target.name}")
        layer = source.get("layer") or None
        key = _file_key(target, layer)
    elif isinstance(source.get("geojson"), dict):
        key = _inline_key(source["geojson"])
    else:
        raise ValueError("数据源要写成 {path, layer} 或 {geojson}")

    with _CACHE_LOCK:
        existing = _CACHE.get(key)
        if existing is not None and not rebuild:
            existing.cached = True
            _CACHE.move_to_end(key)
            return existing
        if rebuild:
            # 重建同一真源：把它的旧指纹也清掉，避免旧条目占着内存
            stale = [k for k in _CACHE
                     if (k == key if key[0] == "inline" else k[:4] == key[:4])]
            for k in stale:
                _CACHE.pop(k, None)
        entry = _build_entry(source, key, cached=False)
        _CACHE[key] = entry
        _CACHE.move_to_end(key)
        while len(_CACHE) > _CACHE_LIMIT:
            _CACHE.popitem(last=False)
        return entry


def clear_index_cache() -> None:
    """测试与重置用：清空索引缓存。"""
    with _CACHE_LOCK:
        _CACHE.clear()


def index_info(source: dict[str, Any], *, rebuild: bool = False) -> dict[str, Any]:
    entry = get_index(source, rebuild=rebuild)
    counts = {"point": 0, "line": 0, "polygon": 0, "other": 0}
    for geometry in entry.geoms:
        counts[_geometry_class(geometry)] += 1
    return {
        "source": entry.source,
        "index": "STRtree",
        "count": len(entry.geoms),
        "geometry_counts": counts,
        "bounds": entry.bounds,
        "cached": entry.cached,
        "build_ms": round(entry.build_ms, 2),
        "created_at": entry.created_at,
    }


def query(source: dict[str, Any], raw_geometry: Any,
          predicate: str = "intersects", limit: int = 1000) -> dict[str, Any]:
    started = time.perf_counter()
    if predicate not in QUERY_PREDICATES:
        raise ValueError(f"不支持的查询谓词：{predicate}（可选 {'/'.join(QUERY_PREDICATES)}）")
    entry = get_index(source)
    geometry = _query_geometry(raw_geometry)
    cap = max(1, min(int(limit or 1000), 5000))
    matches: list[dict[str, Any]] = []
    total = 0
    if entry.tree is not None:
        # shapely 2 的 predicate 方向是 predicate(树几何, 查询几何)
        hits = entry.tree.query(geometry, predicate=predicate)
        total = len(hits)
        for position in list(hits)[:cap]:
            record = entry.records[int(position)]
            matches.append(_feature(record["geometry"], record["properties"], record["index"]))
    return {
        "predicate": predicate,
        "source": entry.source,
        "source_count": len(entry.geoms),
        "count": total,
        "returned": len(matches),
        "truncated": total > len(matches),
        "matches": _feature_collection(matches),
        "elapsed_ms": round((time.perf_counter() - started) * 1000.0, 2),
    }


# ------------------------------------------------------------------ 空间分析

def _utm_frame(gdf: gpd.GeoDataFrame) -> gpd.GeoDataFrame:
    """把 WGS84 数据投到估算的 UTM 带，距离/面积按米算。"""
    if gdf.empty:
        return gdf
    try:
        crs = gdf.estimate_utm_crs()
    except Exception:  # noqa: BLE001 —— 极点等极端范围估不出来，退回 Web 墨卡托
        crs = "EPSG:3857"
    return gdf.to_crs(crs)


def _count_polygon_area(gdf: gpd.GeoDataFrame) -> float:
    mask = gdf.geometry.geom_type.isin(["Polygon", "MultiPolygon"])
    if not bool(mask.any()):
        return 0.0
    return float(gdf.loc[mask, "geometry"].area.sum())


def _count_line_length(gdf: gpd.GeoDataFrame) -> float:
    mask = gdf.geometry.geom_type.isin(["LineString", "MultiLineString"])
    if not bool(mask.any()):
        return 0.0
    return float(gdf.loc[mask, "geometry"].length.sum())


def _overlay_any(work_a: gpd.GeoDataFrame, work_b: gpd.GeoDataFrame, how: str) -> gpd.GeoDataFrame:
    """对混合几何（点/线/面在一个草稿里）的 A 按几何类型分组做 overlay，再拼回一份。

    geopandas.overlay 要求第一份数据的 geom_type 唯一，草稿里点线面混画很常见，
    这里逐组叠加，保证每一组的属性字段与输出几何口径一致。
    """
    types = work_a.geometry.geom_type.unique()
    groups = [work_a] if len(types) <= 1 else [
        work_a[work_a.geometry.geom_type == geom_type]
        for geom_type in sorted(types)
    ]
    parts: list[gpd.GeoDataFrame] = []
    for group in groups:
        part = gpd.overlay(group, work_b, how=how, keep_geom_type=False)
        if not part.empty:
            parts.append(part)
    if not parts:
        return gpd.GeoDataFrame({"geometry": []}, geometry="geometry", crs=work_a.crs)
    if len(parts) == 1:
        return parts[0].reset_index(drop=True)
    merged = pd.concat(parts, ignore_index=True, sort=False)
    return gpd.GeoDataFrame(merged, geometry="geometry", crs=work_a.crs)


def analysis(source_a: dict[str, Any], source_b: dict[str, Any] | None,
             op: str, distance: float | None = None) -> dict[str, Any]:
    started = time.perf_counter()
    if op not in ANALYSIS_OPS:
        raise ValueError(f"不支持的空间分析算子：{op}（可选 {'/'.join(ANALYSIS_OPS)}）")
    a, label_a = _load_source(source_a)
    if op == "buffer":
        if a.empty:
            raise ValueError("缓冲区分析没有输入要素")
        try:
            meters = float(distance)  # type: ignore[arg-type]
        except (TypeError, ValueError):
            raise ValueError("缓冲区需要填写 distance（单位：米）") from None
        if not math.isfinite(meters) or meters <= 0:
            raise ValueError("缓冲区距离必须是大于 0 的数字（单位：米）")
        work = _utm_frame(a)
        result = work.copy()
        result["geometry"] = work.geometry.buffer(meters)
        result = _clean(result)
        stats_source_b = None
        second_count = None
    else:
        if source_b is None:
            raise ValueError("这个分析需要第二份数据源作为叠加范围")
        b, label_b = _load_source(source_b)
        stats_source_b = label_b
        second_count = len(b)
        if a.empty or b.empty:
            result = gpd.GeoDataFrame({"geometry": []}, geometry="geometry", crs="EPSG:4326")
        else:
            work_a = _utm_frame(a)
            work_b = _utm_frame(b).to_crs(work_a.crs)
            if op == "clip":
                mask = work_b[work_b.geometry.geom_type.isin(["Polygon", "MultiPolygon"])]
                if mask.empty:
                    raise ValueError("裁剪需要面要素作为裁剪范围")
                result = gpd.clip(work_a, mask, keep_geom_type=False)
            else:
                how = {"intersect": "intersection", "union": "union", "difference": "difference"}[op]
                try:
                    result = _overlay_any(work_a, work_b, how)
                except Exception as exc:  # noqa: BLE001
                    raise ValueError(f"空间分析失败：{exc}") from exc
            result = _clean(result)
            if len(result) > MAX_ANALYSIS_FEATURES:
                raise ValueError(
                    f"分析结果超过 {MAX_ANALYSIS_FEATURES} 个要素，先缩小范围再做叠加")

    area_m2 = _count_polygon_area(result) if not result.empty else 0.0
    length_m = _count_line_length(result) if not result.empty else 0.0
    out = result.to_crs(4326) if not result.empty else result
    features: list[dict[str, Any]] = []
    if not out.empty:
        columns = [column for column in out.columns if column != out.geometry.name]
        for index, (_, row) in enumerate(out.iterrows()):
            props = {str(column): row[column] for column in columns}
            features.append(_feature(row.geometry, props, index))
    counts = {"point": 0, "line": 0, "polygon": 0, "other": 0}
    for item in features:
        counts[_geometry_class(shape(item["geometry"]))] += 1
    return {
        "op": op,
        "source_a": label_a,
        "source_b": stats_source_b,
        "input_count": len(a),
        "second_count": second_count,
        "result_count": len(features),
        "geometry_counts": counts,
        "area_m2": round(area_m2, 2) if area_m2 else 0.0,
        "length_m": round(length_m, 2) if length_m else 0.0,
        "elapsed_ms": round((time.perf_counter() - started) * 1000.0, 2),
        "geojson": _feature_collection(features),
    }


# ------------------------------------------------------------------ 矢量保存

def save_vector(path_text: str, geojson: Any, *, overwrite: bool = False) -> dict[str, Any]:
    """把编辑草稿/分析结果写成矢量文件（GeoJSON / GPKG / Shapefile）。"""
    if not isinstance(path_text, str) or not path_text.strip():
        raise ValueError("保存路径不能为空")
    target = Path(path_text).expanduser()
    if not target.is_absolute():
        raise ValueError("保存路径必须是绝对路径")
    target = target.resolve()
    suffix = target.suffix.lower()
    if suffix not in SAVE_SUFFIXES:
        raise ValueError("只支持保存为 .geojson / .gpkg / .shp")
    if not target.parent.exists():
        raise FileNotFoundError(f"保存目录不存在：{target.parent}")
    if not target.parent.is_dir():
        raise ValueError(f"保存位置不是目录：{target.parent}")
    if target.exists() and not overwrite:
        raise FileExistsError(f"文件已存在：{target}（要覆盖请勾选覆盖）")
    if not isinstance(geojson, dict):
        raise ValueError("geojson 必须是 FeatureCollection")
    features = geojson.get("features")
    if not isinstance(features, list) or not features:
        raise ValueError("没有可保存的要素（草稿是空的）")

    records = []
    geometry_classes = set()
    for item in features:
        if not isinstance(item, dict) or item.get("type") != "Feature":
            continue
        geometry = item.get("geometry")
        if not isinstance(geometry, dict):
            continue
        geom = shape(geometry)
        if geom.is_empty:
            continue
        if not geom.is_valid:
            geom = geom.make_valid()
        geometry_classes.add(_geometry_class(geom))
        records.append({
            **{str(key): value for key, value in (item.get("properties") or {}).items()},
            "geometry": geom,
        })
    if not records:
        raise ValueError("没有可保存的有效几何")
    if suffix in {".gpkg", ".shp"} and len(geometry_classes) > 1:
        raise ValueError("GPKG / SHP 的同一图层不支持点、线、面混合；请保存为 .geojson 或按单一几何类型保存")

    gdf = gpd.GeoDataFrame(records, geometry="geometry", crs=4326)
    gdf = _clean(gdf)
    kwargs: dict[str, Any] = {}
    if suffix in {".gpkg", ".shp"}:
        kwargs["promote_to_multi"] = True
    if suffix == ".gpkg":
        kwargs["layer"] = target.stem
    temp: Path | None = None
    try:
        if suffix in {".geojson", ".gpkg"}:
            temp = target.with_name(f".{target.stem}.saving{suffix}")
            vectorslv.save(gdf, str(temp), **kwargs)
            temp.replace(target)
        else:
            vectorslv.save(gdf, str(target), **kwargs)
    except Exception as exc:  # noqa: BLE001
        if temp is not None:
            temp.unlink(missing_ok=True)
        raise ValueError(f"写矢量文件失败：{exc}") from exc

    counts = {"point": 0, "line": 0, "polygon": 0, "other": 0}
    for geom in gdf.geometry:
        counts[_geometry_class(geom)] += 1
    return {
        "path": str(target),
        "format": suffix.lstrip("."),
        "feature_count": len(gdf),
        "geometry_counts": counts,
        "crs": "EPSG:4326",
        "fields": [str(column) for column in gdf.columns if column != "geometry"],
        "bytes": target.stat().st_size,
    }