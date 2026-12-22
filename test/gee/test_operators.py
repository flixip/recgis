"""GEE 只读服务算子链：纯配置校验与类型推导（不 import ee）。"""
from __future__ import annotations

import pytest

from minigis.gee import operators as ops
from minigis.gee.service_runtime import final_type_of


def _polygon(lon0=113.6, lat0=34.6, lon1=114.1, lat1=34.95):
    return {
        "type": "Polygon",
        "coordinates": [[[lon0, lat0], [lon1, lat0], [lon1, lat1], [lon0, lat1], [lon0, lat0]]],
    }


def _fc(geometry):
    return {"type": "FeatureCollection", "features": [{"type": "Feature", "geometry": geometry, "properties": {}}]}


def _base_ops():
    return [
        {"name": "filterBounds", "params": {"geometry": _fc(_polygon())}},
        {"name": "filterDate", "params": {"start": "2024-04-01", "end": "2024-05-15"}},
        {"name": "limit", "params": {"limit": 5}},
    ]


def test_ic_requires_three_operators_once_each_any_order():
    config = ops.validate_service_config("COPERNICUS/S2_SR_HARMONIZED", "image_collection",
                                         _base_ops() + [{"name": "median", "params": {}}])
    assert config["dataset_type"] == "image_collection"
    assert [op["name"] for op in config["operators"]] == [
        "filterBounds", "filterDate", "limit", "median"]
    assert config["layers"] == []
    assert config["bounds"] == [[34.6, 113.6], [34.95, 114.1]]

    with pytest.raises(ops.GeeConfigError, match="缺少"):
        ops.validate_service_config("A/B", "image_collection", _base_ops()[:2])
    with pytest.raises(ops.GeeConfigError, match="只能出现一次"):
        ops.validate_service_config("A/B", "image_collection", _base_ops() + [{"name": "limit", "params": {"limit": 10}}])


def test_limit_defaults_to_500_and_filter_metadata_value_parses():
    raw = [
        {"name": "filterDate", "params": {"start": "2024-01-01", "end": "2024-02-01"}},
        {"name": "filterBounds", "params": {"geometry": _polygon()}},
        {"name": "limit", "params": {}},
        {"name": "filterMetadata", "params": {"name": "CLOUDY_PIXEL_PERCENTAGE", "op": "less_than", "value": "20"}},
    ]
    config = ops.validate_service_config("A/B", "image_collection", raw)
    by_name = {op["name"]: op["params"] for op in config["operators"]}
    assert by_name["limit"] == {"limit": 500}
    assert by_name["filterMetadata"]["value"] == 20
    assert by_name["filterMetadata"]["op"] == "less_than"


def test_type_derivation_rejects_collection_ops_on_image():
    raw = _base_ops() + [
        {"name": "median", "params": {}},
        {"name": "max", "params": {}},
    ]
    with pytest.raises(ops.GeeConfigError, match="需要 ImageCollection 输入"):
        ops.validate_service_config("A/B", "image_collection", raw)


def test_visualize_and_autovisualize_are_side_layers_kept_in_chain_order():
    raw = _base_ops() + [
        {"name": "median", "params": {}},
        {"name": "select", "params": {"bands": "B4, B3, B2"}},
        {"name": "visualize", "params": {"name": "真彩色", "bands": "B4, B3, B2",
                                         "min": "0", "max": "4000"}},
        {"name": "autovisualize", "params": {"bands": "B4", "palette": "black, red, yellow, white"}},
        {"name": "clip", "params": {"mode": "same"}},
    ]
    config = ops.validate_service_config("A/B", "image_collection", raw)
    assert [layer["id"] for layer in config["layers"]] == ["layer-1", "layer-2"]
    assert config["layers"][0]["name"] == "真彩色"
    assert config["layers"][0]["vis_params"] == {
        "bands": ["B4", "B3", "B2"], "min": 0.0, "max": 4000.0,
    }
    assert config["layers"][1]["name"] == "自动拉伸 2"
    assert config["layers"][1]["palette"] == ["black", "red", "yellow", "white"]
    assert final_type_of(config) == "Image"


def test_visualize_validation_and_palette_single_band_only():
    base = _base_ops() + [{"name": "median", "params": {}}]
    with pytest.raises(ops.GeeConfigError, match="min 和 max"):
        ops.validate_service_config("A/B", "image_collection",
                                    base + [{"name": "visualize", "params": {"min": "0"}}])
    with pytest.raises(ops.GeeConfigError, match="只用于单波段"):
        ops.validate_service_config("A/B", "image_collection",
                                    base + [{"name": "visualize", "params": {
                                        "bands": "B4, B3", "palette": "black, white"}}])
    with pytest.raises(ops.GeeConfigError, match="gamma"):
        ops.validate_service_config("A/B", "image_collection",
                                    base + [{"name": "visualize", "params": {"gamma": "0"}}])
    with pytest.raises(ops.GeeConfigError, match="只用于单波段"):
        ops.validate_service_config("A/B", "image_collection",
                                    base + [{"name": "autovisualize", "params": {
                                        "bands": ["B4", "B3"], "palette": ["black", "white"]}}])


def test_clip_same_requires_polygon_filter_bounds():
    point = {"type": "Point", "coordinates": [114.0, 34.8]}
    raw = [
        {"name": "filterDate", "params": {"start": "2024-01-01", "end": "2024-02-01"}},
        {"name": "filterBounds", "params": {"geometry": point}},
        {"name": "limit", "params": {"limit": 5}},
        {"name": "median", "params": {}},
        {"name": "clip", "params": {"mode": "same"}},
    ]
    with pytest.raises(ops.GeeConfigError, match="面/多面"):
        ops.validate_service_config("A/B", "image_collection", raw)
    raw[1]["params"]["geometry"] = _fc(_polygon())
    config = ops.validate_service_config("A/B", "image_collection", raw)
    clip = next(op for op in config["operators"] if op["name"] == "clip")
    assert clip["params"] == {"mode": "same"}
    assert config["bounds"] == [[34.6, 113.6], [34.95, 114.1]]

    with pytest.raises(ops.GeeConfigError, match="没有 filterBounds"):
        ops.validate_service_config("A/B", "image",
                                    [{"name": "clip", "params": {"mode": "same"}}])


def test_clip_custom_requires_polygon_and_snapshots_bounds():
    point = {"type": "Point", "coordinates": [114.0, 34.8]}
    with pytest.raises(ops.GeeConfigError, match="面/多面"):
        ops.validate_service_config("A/B", "image",
                                    [{"name": "clip", "params": {"mode": "custom", "geometry": point}}])
    config = ops.validate_service_config("A/B", "image", [
        {"name": "clip", "params": {"mode": "custom", "geometry": _fc(_polygon()),
                                    "vector_service_id": "v1", "vector_name": "范围"}},
        {"name": "visualize", "params": {"bands": "B4"}},
    ])
    assert config["bounds"] == [[34.6, 113.6], [34.95, 114.1]]
    clip = config["operators"][0]["params"]
    assert clip["mode"] == "custom" and clip["vector_service_id"] == "v1"
    assert len(config["layers"]) == 1
    assert final_type_of(config) == "Image"


def test_image_start_only_accepts_image_operators_and_unknown_rejected():
    with pytest.raises(ops.GeeConfigError, match="需要 ImageCollection 输入"):
        ops.validate_service_config("A/B", "image", [{"name": "filterDate", "params": {
            "start": "2024-01-01", "end": "2024-02-01"}}])
    with pytest.raises(ops.GeeConfigError, match="不认识的算子"):
        ops.validate_service_config("A/B", "image", [{"name": "nope", "params": {}}])
    with pytest.raises(ops.GeeConfigError, match="表格"):
        ops.validate_service_config("A/B", "table", [])