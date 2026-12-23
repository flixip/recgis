"""矢量保存 + 空间索引/查询/分析：守住多边形、缓冲距离和覆盖保护几条口径。"""
from __future__ import annotations

from fastapi.testclient import TestClient

import minigis.services.gisserver as server
from minigis.core import spatial as spatial_core

client = TestClient(server.app)


def square(x0: float, y0: float, x1: float, y1: float, name: str = "a") -> dict:
    return {
        "type": "FeatureCollection",
        "features": [{
            "type": "Feature",
            "properties": {"name": name},
            "geometry": {
                "type": "Polygon",
                "coordinates": [[[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]],
            },
        }],
    }


def test_save_geojson_and_overwrite_guard(tmp_path):
    target = tmp_path / "draft.geojson"
    body = {"path": str(target), "geojson": square(114, 34.8, 114.1, 34.9)}
    created = client.post("/api/vector/save", json=body)
    assert created.status_code == 200, created.text
    assert created.json()["feature_count"] == 1
    assert target.exists()

    conflict = client.post("/api/vector/save", json=body)
    assert conflict.status_code == 409
    assert "已存在" in conflict.json()["detail"]

    overwritten = client.post("/api/vector/save", json={**body, "overwrite": True})
    assert overwritten.status_code == 200


def test_save_mixed_geometry_rejects_gpkg_but_allows_geojson(tmp_path):
    mixed = square(114, 34.8, 114.1, 34.9)
    mixed["features"].append({
        "type": "Feature",
        "properties": {"name": "点"},
        "geometry": {"type": "Point", "coordinates": [114.05, 34.85]},
    })
    gpkg = client.post("/api/vector/save", json={"path": str(tmp_path / "mix.gpkg"), "geojson": mixed})
    assert gpkg.status_code == 422
    assert "混合" in gpkg.json()["detail"]
    geojson = client.post("/api/vector/save", json={"path": str(tmp_path / "mix.geojson"), "geojson": mixed})
    assert geojson.status_code == 200


def test_spatial_query_uses_index_and_returns_matches(tmp_path):
    folder = tmp_path / "cat"
    folder.mkdir()
    source = {"geojson": square(114, 34.8, 114.1, 34.9)}
    inside = client.post("/api/spatial/query", json={
        "source": source,
        "geometry": {"type": "Point", "coordinates": [114.05, 34.85]},
    })
    assert inside.status_code == 200, inside.text
    data = inside.json()
    assert data["count"] == 1
    assert data["matches"]["features"][0]["properties"]["name"] == "a"

    outside = client.post("/api/spatial/query", json={
        "source": source,
        "geometry": {"type": "Point", "coordinates": [115, 35]},
    })
    assert outside.json()["count"] == 0

    info1 = client.post("/api/spatial/index", json={"source": source}).json()
    info2 = client.post("/api/spatial/index", json={"source": source}).json()
    assert info1["index"] == "STRtree"
    assert info2["cached"] is True


def test_analysis_buffer_is_metric_and_overlay_counts(tmp_path):
    a = square(114.0, 34.8, 114.1, 34.9)
    b = square(114.05, 34.85, 114.15, 34.95, name="b")
    point = {
        "type": "FeatureCollection",
        "features": [{
            "type": "Feature", "properties": {"name": "p"},
            "geometry": {"type": "Point", "coordinates": [114.05, 34.85]},
        }],
    }
    buffer = client.post("/api/spatial/analysis", json={
        "op": "buffer", "source_a": {"geojson": point}, "distance": 1000,
    })
    assert buffer.status_code == 200, buffer.text
    assert buffer.json()["result_count"] == 1
    # 半径 1km 的圆面积约 3.14 km²
    assert 3.0e6 < buffer.json()["area_m2"] < 3.3e6

    polygon_buffer = client.post("/api/spatial/analysis", json={
        "op": "buffer", "source_a": {"geojson": a}, "distance": 1000,
    })
    assert polygon_buffer.status_code == 200, polygon_buffer.text
    assert polygon_buffer.json()["result_count"] == 1
    assert 1.3e8 < polygon_buffer.json()["area_m2"] < 1.6e8

    for op, expected in (("clip", 1), ("intersect", 1), ("difference", 1), ("union", 3)):
        response = client.post("/api/spatial/analysis", json={
            "op": op, "source_a": {"geojson": a}, "source_b": {"geojson": b},
        })
        assert response.status_code == 200, response.text
        assert response.json()["result_count"] == expected, op

    # 草稿里点、线、面混在一起时，叠加也要按几何类型分组算完
    mixed = {
        "type": "FeatureCollection",
        "features": [
            *a["features"],
            {
                "type": "Feature", "properties": {"name": "line"},
                "geometry": {"type": "LineString",
                             "coordinates": [[114.0, 34.8], [114.1, 34.9]]},
            },
            {
                "type": "Feature", "properties": {"name": "point"},
                "geometry": {"type": "Point", "coordinates": [114.075, 34.875]},
            },
        ],
    }
    mixed_intersect = client.post("/api/spatial/analysis", json={
        "op": "intersect", "source_a": {"geojson": mixed}, "source_b": {"geojson": b},
    })
    assert mixed_intersect.status_code == 200, mixed_intersect.text
    body = mixed_intersect.json()
    assert body["result_count"] == 3
    assert body["geometry_counts"] == {"point": 1, "line": 1, "polygon": 1, "other": 0}

    # 其它叠加算子同样要能吃下混画草稿
    for extra_op in ("clip", "union", "difference"):
        extra = client.post("/api/spatial/analysis", json={
            "op": extra_op, "source_a": {"geojson": mixed}, "source_b": {"geojson": b},
        })
        assert extra.status_code == 200, f"{extra_op}: {extra.text}"

    spatial_core.clear_index_cache()