"""GEE 图层取景范围：优先用输出影像自身 footprint，不是 filterBounds 的 AOI。"""
from __future__ import annotations

from types import SimpleNamespace

from minigis.catalog.publish import ServiceStore
from minigis.gee import operators as ops
from minigis.gee import service_runtime as rt
from minigis.services.api import maps_api


def _aoi():
    return {
        "type": "Polygon",
        "coordinates": [[[113.6, 34.6], [114.1, 34.6], [114.1, 34.95], [113.6, 34.95], [113.6, 34.6]]],
    }


class _FakeBounds:
    def getInfo(self):
        return {
            "type": "Polygon",
            "coordinates": [[
                [113.7, 34.7], [113.9, 34.7], [113.9, 34.8], [113.7, 34.8], [113.7, 34.7],
            ]],
        }


class _FakeGeometry:
    def bounds(self):
        return _FakeBounds()


class _FakeImage:
    def clip(self, _geometry):
        return self

    def select(self, _bands):
        return self

    def geometry(self):
        return _FakeGeometry()


class _FakeEe:
    def Image(self, _dataset_id):
        return _FakeImage()

    def Geometry(self, snapshot):
        return snapshot


def test_with_layer_bounds_stores_image_footprint_without_mutating_original(monkeypatch):
    monkeypatch.setattr(rt, "_ee", lambda: _FakeEe())
    config = ops.validate_service_config("USGS/SRTMGL1_003", "image", [
        {"name": "clip", "params": {"mode": "custom", "geometry": _aoi()}},
        {"name": "visualize", "params": {"name": "高程", "bands": "elevation"}},
    ])
    assert rt.layers_missing_bounds(config)

    updated = rt.with_layer_bounds(config)

    assert updated["bounds"] == [[34.6, 113.6], [34.95, 114.1]]
    assert updated["layers"][0]["bounds"] == [[34.7, 113.7], [34.8, 113.9]]
    assert config["layers"][0].get("bounds") is None
    assert not rt.layers_missing_bounds(updated)


def test_layer_bounds_prefers_each_layers_own_bounds_and_falls_back_to_aoi():
    service = SimpleNamespace(source="gee", path=None, gee={
        "bounds": [[34.6, 113.6], [34.95, 114.1]],
        "layers": [
            {"id": "layer-1", "bounds": [[34.7, 113.7], [34.8, 113.9]]},
            {"id": "layer-2", "bounds": [[35.0, 114.0], [35.2, 114.3]]},
        ],
    })

    assert maps_api._layer_bounds(service, "layer-1") == [[34.7, 113.7], [34.8, 113.9]]
    assert maps_api._layer_bounds(service, "layer-2") == [[35.0, 114.0], [35.2, 114.3]]
    assert maps_api._layer_bounds(service) == [[34.7, 113.7], [35.2, 114.3]]

    # 老服务没有 layers[].bounds：单层退回 AOI；服务级/混合缺失也退回 AOI
    service.gee["layers"][0].pop("bounds")
    assert maps_api._layer_bounds(service, "layer-1") == [[34.6, 113.6], [34.95, 114.1]]
    assert maps_api._layer_bounds(service) == [[34.6, 113.6], [34.95, 114.1]]


def test_update_gee_layer_bounds_persists_without_bumping_rev(tmp_path):
    store = ServiceStore(tmp_path / "services.json")
    service = store.create_gee({
        "dataset_id": "USGS/SRTMGL1_003",
        "dataset_type": "image",
        "operators": [],
        "layers": [{"id": "layer-1", "name": "高程", "kind": "visualize"}],
        "bounds": [[34.6, 113.6], [34.95, 114.1]],
    })
    updated = store.update_gee_layer_bounds(service.id, {"layer-1": [[34.7, 113.7], [34.8, 113.9]]})

    assert updated is not None
    assert updated.rev == service.rev == 1
    assert updated.gee["layers"][0]["bounds"] == [[34.7, 113.7], [34.8, 113.9]]
    reloaded = store.get(service.id)
    assert reloaded.gee["layers"][0]["bounds"] == [[34.7, 113.7], [34.8, 113.9]]